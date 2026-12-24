import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { errorText } from './untrusted.mjs';

/** @typedef {import('../types/internal.d.ts').EmailConfig} EmailConfig */
/** @typedef {import('../types/internal.d.ts').EmailContent} EmailContent */
/** @typedef {import('../types/internal.d.ts').SmtpSendParams} SmtpSendParams */
/** @typedef {{ resolve: (line: string) => void, reject: (error: Error) => void }} LineWaiter */

/** @param {number | null | undefined} ms */
function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** @param {unknown} error */
function failureText(error) {
  return error instanceof Error && !error.message
    ? 'Unknown email error'
    : errorText(error);
}

/** @param {string | null | undefined} value */
function sanitizeHeader(value) {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

/** @param {string | null | undefined} value */
function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** @param {string} fromHeader */
function extractAddress(fromHeader) {
  const match = /<([^>]+)>/.exec(fromHeader);
  return (match ? match[1] : fromHeader).trim();
}

/** @param {string} address */
function maskEmail(address) {
  const parts = String(address || '').split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const visible =
    local.length <= 2 ? local[0] || '*' : `${local.slice(0, 2)}***`;
  return `${visible}@${domain}`;
}

/** @param {Omit<EmailContent, 'subject'>} content */
function buildEmailBodies({
  title,
  summary,
  trelloUrl,
  actionLabel = 'Open Trello Board',
}) {
  const textLines = [
    title,
    '',
    summary,
    ...(trelloUrl ? ['', `${actionLabel}: ${trelloUrl}`] : []),
  ];
  const text = textLines.join('\n');

  const safeTitle = escapeHtml(title);
  const safeSummary = escapeHtml(summary);
  const safeUrl = trelloUrl ? escapeHtml(trelloUrl) : '';
  const safeAction = escapeHtml(actionLabel);

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#172b4d;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;border:1px solid #e2e8f0;overflow:hidden;">
      <tr>
        <td style="padding:24px 24px 12px 24px;">
          <h1 style="margin:0;font-size:20px;line-height:1.3;color:#0f172a;">${safeTitle}</h1>
        </td>
      </tr>
      <tr>
        <td style="padding:0 24px 20px 24px;font-size:15px;line-height:1.55;color:#334155;">
          ${safeSummary}
        </td>
      </tr>
      ${
        safeUrl
          ? `<tr>
        <td style="padding:0 24px 26px 24px;">
          <a href="${safeUrl}" style="display:inline-block;background:#0c66e4;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:10px;">${safeAction}</a>
        </td>
      </tr>`
          : ''
      }
    </table>
  </body>
</html>`;

  return { text, html };
}

/** @param {SmtpSendParams & { fetchImpl: NonNullable<import('../types/internal.d.ts').NotifierOptions['fetchImpl']> }} params */
async function sendViaResend({ email, subject, text, html, fetchImpl }) {
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${email.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: sanitizeHeader(email.from),
      to: email.to,
      subject: sanitizeHeader(subject),
      text,
      html,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Resend HTTP ${res.status}${body ? `: ${body.slice(0, 180)}` : ''}`
    );
  }
}

/** @param {net.Socket} socket */
function createLineReader(socket) {
  let buffer = '';
  /** @type {string[]} */
  const lines = [];
  /** @type {LineWaiter[]} */
  const waiters = [];
  /** @type {Error | null} */
  let closedErr = null;

  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    let idx = buffer.indexOf('\r\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const waiter = waiters.shift();
      if (waiter) {
        waiter.resolve(line);
      } else {
        lines.push(line);
      }
      idx = buffer.indexOf('\r\n');
    }
  });
  /** @param {Error} err */
  function rejectWaiters(err) {
    for (const waiter of waiters.splice(0)) waiter.reject(err);
  }
  socket.on('error', (err) => {
    closedErr = err;
    rejectWaiters(err);
  });
  socket.on('close', () => {
    closedErr = closedErr || new Error('SMTP connection closed unexpectedly.');
    rejectWaiters(closedErr);
  });

  /** @returns {Promise<string>} */
  async function nextLine() {
    const line = lines.shift();
    if (line !== undefined) return line;
    if (closedErr) throw closedErr;
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  }

  async function readResponse() {
    const collected = [];
    while (true) {
      const line = await nextLine();
      collected.push(line);
      if (/^\d{3} /.test(line) || line.length < 4) {
        const code = Number.parseInt(line.slice(0, 3), 10);
        return { code, lines: collected };
      }
    }
  }

  return { readResponse };
}

/** @param {string} message */
function dotStuff(message) {
  return message.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

/** @param {EmailConfig} email */
function smtpRoute({ smtp, from, to }) {
  if (!smtp?.port || !from || !to) {
    throw new Error('SMTP settings are incomplete.');
  }
  return { ...smtp, port: smtp.port, from, to };
}

/** @param {SmtpSendParams} params */
async function sendViaSmtp({ email, subject, text, html }) {
  const { host, port, user, pass, from, to } = smtpRoute(email);
  const implicitTls = port === 465;

  /** @type {net.Socket} */
  let socket = await new Promise((resolve, reject) => {
    const sock = implicitTls
      ? tls.connect({ host, port, servername: host, timeout: 15000 })
      : net.connect({ host, port, timeout: 15000 });
    sock.once(implicitTls ? 'secureConnect' : 'connect', () => resolve(sock));
    sock.once('error', reject);
    sock.once('timeout', () => {
      sock.destroy(new Error('SMTP connection timed out.'));
    });
  });

  let reader = createLineReader(socket);
  /** @param {string} expectedPrefix @param {string} label */
  const expect = async (expectedPrefix, label) => {
    const res = await reader.readResponse();
    if (!String(res.code).startsWith(expectedPrefix)) {
      throw new Error(
        `SMTP ${label} failed (${res.code}): ${res.lines.join(' | ')}`
      );
    }
    return res;
  };
  /** @param {string} line @param {string} expectedPrefix @param {string} label */
  const command = async (line, expectedPrefix, label) => {
    socket.write(`${line}\r\n`);
    return expect(expectedPrefix, label);
  };

  try {
    await expect('2', 'greeting');
    const ehlo = await command('EHLO trello-trigger.local', '2', 'EHLO');

    if (!implicitTls) {
      const supportsStartTls = ehlo.lines.some((l) => /STARTTLS/i.test(l));
      if (!supportsStartTls) {
        throw new Error('SMTP server does not advertise STARTTLS.');
      }
      await command('STARTTLS', '2', 'STARTTLS');
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.removeAllListeners('close');
      socket = await new Promise((resolve, reject) => {
        const tlsSock = tls.connect({ socket, servername: host });
        tlsSock.once('secureConnect', () => resolve(tlsSock));
        tlsSock.once('error', reject);
      });
      reader = createLineReader(socket);
      await command('EHLO trello-trigger.local', '2', 'EHLO (TLS)');
    }

    const authPlain = Buffer.from(
      `\u0000${user}\u0000${pass}`,
      'utf8'
    ).toString('base64');
    await command(`AUTH PLAIN ${authPlain}`, '2', 'AUTH PLAIN');

    const envelopeFrom = extractAddress(from);
    await command(`MAIL FROM:<${envelopeFrom}>`, '2', 'MAIL FROM');
    for (const recipient of to) {
      await command(`RCPT TO:<${extractAddress(recipient)}>`, '2', 'RCPT TO');
    }
    await command('DATA', '3', 'DATA');

    const boundary = `b_${crypto.randomBytes(12).toString('hex')}`;
    const rawMime = [
      `From: ${sanitizeHeader(from)}`,
      `To: ${to.map(sanitizeHeader).join(', ')}`,
      `Subject: ${sanitizeHeader(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@trello-trigger.local>`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      html,
      '',
      `--${boundary}--`,
      '',
    ].join('\r\n');

    socket.write(`${dotStuff(rawMime)}\r\n.\r\n`);
    await expect('2', 'message body');
    await command('QUIT', '2', 'QUIT').catch(() => {});
  } finally {
    socket.end();
  }
}

/** @param {import('../types/internal.d.ts').NotifierOptions} [options] */
export function createNotifier({
  email,
  ownerName = 'the owner',
  fetchImpl = fetch,
  smtpSendImpl = sendViaSmtp,
  logger = console,
} = {}) {
  const enabled = Boolean(email?.enabled && email.provider && email.to?.length);

  /** @param {EmailContent} content @returns {Promise<{ sent: boolean, reason?: string, error?: string }>} */
  async function sendEmail({
    subject,
    title,
    summary,
    trelloUrl,
    actionLabel,
  }) {
    if (!enabled || !email) {
      return { sent: false, reason: 'disabled' };
    }
    const { text, html } = buildEmailBodies({
      title,
      summary,
      trelloUrl,
      actionLabel,
    });

    let lastError;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        if (email.provider === 'resend') {
          await sendViaResend({ email, subject, text, html, fetchImpl });
        } else if (email.provider === 'smtp') {
          await smtpSendImpl({ email, subject, text, html });
        } else {
          throw new Error(`Unsupported email provider: ${email.provider}`);
        }
        return { sent: true };
      } catch (err) {
        lastError = err;
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 750));
        }
      }
    }

    logger.error(
      `[notify] Failed to send email via ${email.provider}: ${errorText(lastError)}`
    );
    return { sent: false, error: failureText(lastError) };
  }

  return {
    enabled,

    getSetupInfo() {
      if (!enabled || !email) {
        return {
          enabled: false,
          channel: 'email',
          provider: null,
          recipientsMasked: [],
        };
      }
      return {
        enabled: true,
        channel: 'email',
        provider: email.provider,
        recipientsMasked: (email.to || []).map(maskEmail),
      };
    },

    /** @param {{ target: { id: string, name: string, trelloUrl: string }, durationMs: number | null, outcome?: string }} run */
    async notifyFinished({ target, durationMs, outcome = 'completed' }) {
      const durationText = formatDuration(durationMs);
      const isProblem = outcome === 'failed' || outcome === 'interrupted';
      const title = isProblem
        ? `${target.name} — Run stopped`
        : `${target.name} — Finished`;
      const subject = isProblem
        ? `[Action] ${target.name} stopped early`
        : `${target.name} finished — check Trello`;
      const summary = isProblem
        ? `${target.name} stopped early${durationText ? ` after ${durationText}` : ''}. Open the Trello board or message ${ownerName} to check.`
        : `${target.name} finished running${durationText ? ` in ${durationText}` : ''}. You can open the Trello board now to see any updates.`;

      return sendEmail({
        subject,
        title,
        summary,
        trelloUrl: target.trelloUrl,
        actionLabel: `Open ${target.name} Trello Board`,
      });
    },

    /** @param {EmailContent & { to: string }} message @returns {Promise<{ sent: boolean, reason?: string, error?: string }>} */
    async sendEmailTo({ to, subject, title, summary, trelloUrl, actionLabel }) {
      if (!enabled || !email) {
        return { sent: false, reason: 'disabled' };
      }
      const { text, html } = buildEmailBodies({
        title,
        summary,
        trelloUrl,
        actionLabel,
      });
      const recipientEmail = { ...email, to: [to] };

      let lastError;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          if (email.provider === 'resend') {
            await sendViaResend({
              email: recipientEmail,
              subject,
              text,
              html,
              fetchImpl,
            });
          } else if (email.provider === 'smtp') {
            await smtpSendImpl({ email: recipientEmail, subject, text, html });
          } else {
            throw new Error(`Unsupported email provider: ${email.provider}`);
          }
          return { sent: true };
        } catch (err) {
          lastError = err;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 750));
          }
        }
      }
      logger.error(
        `[notify] Failed to send email via ${email.provider}: ${errorText(lastError)}`
      );
      return {
        sent: false,
        error: failureText(lastError),
      };
    },

    /** @param {{ to: string, code: string }} message */
    async sendOtp({ to, code }) {
      const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
      return this.sendEmailTo({
        to,
        subject: `${code} is your Board Check sign-in code`,
        title: `Sign-in code: ${spaced}`,
        summary:
          'Enter this 6-digit code in Board Check to sign in. It expires in 10 minutes. If you did not request this, you can safely ignore this email.',
      });
    },

    /** @param {string | null} [firstTrelloUrl] */
    async sendTest(firstTrelloUrl) {
      return sendEmail({
        subject: 'Board Check — Email notifications are ready',
        title: 'Email notifications are working',
        summary:
          'You will get an email like this whenever a board check finishes so you know when to check Trello.',
        trelloUrl: firstTrelloUrl || undefined,
        actionLabel: 'Open Trello Board',
      });
    },
  };
}
