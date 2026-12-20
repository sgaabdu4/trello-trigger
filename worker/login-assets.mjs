export const LOGIN_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#F8F7F4" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="Board Check" />
    <title>Sign in · Board Check</title>
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" type="image/svg+xml" href="/icon.svg" />
    <link rel="apple-touch-icon" href="/icon-192.png" />
    <link rel="stylesheet" href="/auth/login.css" />
  </head>
  <body>
    <main class="wrap">
      <section class="card animate-in">
        <div class="brand-row">
          <div class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
              <rect x="3" y="3" width="7.5" height="14" rx="2" fill="currentColor" />
              <rect x="13.5" y="3" width="7.5" height="9.5" rx="2" fill="currentColor" />
              <circle cx="17.25" cy="17.25" r="3.25" fill="#15803D" />
            </svg>
          </div>
          <h1>Board Check</h1>
        </div>

        <form id="email-step" class="step" novalidate>
          <label class="field-label" for="email-input">Email address</label>
          <input
            id="email-input"
            class="text-input"
            type="email"
            autocomplete="email"
            placeholder="name@company.com"
            required
          />
          <button id="send-btn" class="primary-btn" type="submit">
            <span>Send 6-Digit Code</span>
          </button>
        </form>

        <form id="code-step" class="step hidden" novalidate>
          <div class="code-intro">
            <p id="code-sent-text" class="code-note">
              Enter the 6-digit code sent to your inbox.
            </p>
            <button id="change-email-btn" class="text-btn" type="button">
              Change email
            </button>
          </div>

          <div class="otp-grid" id="otp-grid" role="group" aria-label="6-digit verification code">
            <input class="otp-box" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="one-time-code" aria-label="Digit 1" />
            <input class="otp-box" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" aria-label="Digit 2" />
            <input class="otp-box" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" aria-label="Digit 3" />
            <input class="otp-box" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" aria-label="Digit 4" />
            <input class="otp-box" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" aria-label="Digit 5" />
            <input class="otp-box" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" aria-label="Digit 6" />
          </div>

          <button id="verify-btn" class="primary-btn" type="submit">
            <span>Verify &amp; Sign In</span>
          </button>

          <div class="resend-row">
            <button id="resend-btn" class="text-btn" type="button">
              Resend code
            </button>
          </div>
        </form>

        <div id="status-msg" class="status-msg hidden" role="alert"></div>
      </section>
    </main>
    <script type="module" src="/auth/login.js"></script>
  </body>
</html>`;

export const LOGIN_CSS = `:root {
  --bg: #f8f7f4;
  --surface: #ffffff;
  --subtle: #f3f2ee;
  --border: #e6e4dd;
  --border-strong: #d5d2c8;
  --ink: #141413;
  --ink-secondary: #5f5d58;
  --ink-muted: #939088;
  --focus: #1d4ed8;
  --done-fg: #15803d;
  --done-bg: #edfbf2;
  --done-border: #b8ecc9;
  --error-fg: #b91c1c;
  --error-bg: #fef2f2;
  --error-border: #f8c8c8;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
}

*, *::before, *::after { box-sizing: border-box; }
html { color-scheme: light; -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  min-height: 100dvh;
  background-color: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
  display: grid;
  place-items: center;
  padding: 20px;
}

.hidden { display: none !important; }

.wrap { width: 100%; max-width: 420px; }

.card {
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: 22px;
  padding: 28px 26px 24px;
  box-shadow: 0 1px 2px rgba(20, 20, 19, 0.03), 0 14px 36px -22px rgba(20, 20, 19, 0.12);
}

.animate-in {
  opacity: 0;
  transform: translateY(14px);
  animation: fadeUp 480ms var(--ease) forwards;
}

@keyframes fadeUp {
  to { opacity: 1; transform: translateY(0); }
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 13px;
  margin-bottom: 24px;
}

.brand-mark {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background-color: var(--subtle);
  border: 1px solid var(--border);
  color: var(--ink);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 680;
  letter-spacing: -0.025em;
}

.sub {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--ink-secondary);
}

.step {
  animation: stepSwap 320ms var(--ease);
}

@keyframes stepSwap {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}

.field-label {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-secondary);
  margin-bottom: 7px;
}

.text-input {
  width: 100%;
  height: 48px;
  padding: 0 14px;
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  background-color: var(--surface);
  color: var(--ink);
  font: inherit;
  font-size: 15px;
  outline: none;
  transition: border-color 180ms ease, box-shadow 180ms ease;
}

.text-input:focus {
  border-color: var(--ink);
  box-shadow: 0 0 0 3px rgba(20, 20, 19, 0.08);
}

.primary-btn {
  margin-top: 14px;
  width: 100%;
  height: 48px;
  border-radius: 12px;
  border: 1px solid var(--ink);
  background-color: var(--ink);
  color: #ffffff;
  font: inherit;
  font-size: 14.5px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 160ms var(--ease), background-color 160ms ease;
}

.primary-btn:hover:not(:disabled) {
  background-color: #292926;
  transform: translateY(-1px);
}

.primary-btn:active:not(:disabled) {
  transform: scale(0.985);
}

.primary-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
  transform: none;
}

.code-intro {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}

.code-note {
  margin: 0;
  font-size: 13.5px;
  color: var(--ink-secondary);
  line-height: 1.4;
}

.otp-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 8px;
}

.otp-box {
  width: 100%;
  height: 54px;
  border-radius: 12px;
  border: 1.5px solid var(--border-strong);
  background-color: var(--subtle);
  color: var(--ink);
  font: inherit;
  font-size: 22px;
  font-weight: 680;
  font-variant-numeric: tabular-nums;
  text-align: center;
  outline: none;
  transition: border-color 160ms ease, background-color 160ms ease, transform 160ms var(--ease);
}

.otp-box:focus {
  background-color: var(--surface);
  border-color: var(--ink);
  transform: translateY(-1px);
}

.resend-row {
  margin-top: 12px;
  text-align: center;
}

.text-btn {
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  font-size: 12.5px;
  font-weight: 580;
  color: var(--ink-secondary);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.text-btn:hover { color: var(--ink); }

.status-msg {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 530;
  animation: stepSwap 240ms var(--ease);
}

.status-msg[data-tone="info"] {
  background-color: var(--done-bg);
  border: 1px solid var(--done-border);
  color: var(--done-fg);
}

.status-msg[data-tone="error"] {
  background-color: var(--error-bg);
  border: 1px solid var(--error-border);
  color: var(--error-fg);
}

.foot {
  margin: 20px 0 0;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--ink-muted);
  text-align: center;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 1ms !important;
    transition-duration: 1ms !important;
  }
}`;

export const LOGIN_JS = `const emailForm = document.getElementById('email-step');
const codeForm = document.getElementById('code-step');
const emailInput = document.getElementById('email-input');
const sendBtn = document.getElementById('send-btn');
const verifyBtn = document.getElementById('verify-btn');
const resendBtn = document.getElementById('resend-btn');
const changeEmailBtn = document.getElementById('change-email-btn');
const codeSentText = document.getElementById('code-sent-text');
const statusMsg = document.getElementById('status-msg');
const otpBoxes = Array.from(document.querySelectorAll('.otp-box'));

let currentEmail = '';

function showStatus(text, tone = 'info') {
  statusMsg.textContent = text;
  statusMsg.dataset.tone = tone;
  statusMsg.classList.remove('hidden');
}

function clearStatus() {
  statusMsg.classList.add('hidden');
}

function getOtpValue() {
  return otpBoxes.map((el) => el.value.trim()).join('');
}

function clearOtpBoxes() {
  for (const box of otpBoxes) box.value = '';
}

async function requestOtp(email) {
  clearStatus();
  sendBtn.disabled = true;
  resendBtn.disabled = true;
  sendBtn.textContent = 'Sending code…';
  try {
    const res = await fetch('/auth/request-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'trello-trigger',
      },
      body: JSON.stringify({ email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showStatus(data.error || 'Could not send code right now.', 'error');
      return false;
    }
    currentEmail = email;
    codeSentText.textContent = 'Code sent to ' + email;
    emailForm.classList.add('hidden');
    codeForm.classList.remove('hidden');
    clearOtpBoxes();
    otpBoxes[0].focus();
    showStatus('If your email is authorized, a 6-digit code is on its way.', 'info');
    return true;
  } catch {
    showStatus('Network error — please try again.', 'error');
    return false;
  } finally {
    sendBtn.disabled = false;
    resendBtn.disabled = false;
    sendBtn.textContent = 'Send 6-Digit Code';
  }
}

async function verifyOtp() {
  const code = getOtpValue();
  if (code.length !== 6) {
    showStatus('Enter all 6 digits from your email.', 'error');
    return;
  }
  clearStatus();
  verifyBtn.disabled = true;
  verifyBtn.textContent = 'Verifying…';
  try {
    const res = await fetch('/auth/verify-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'trello-trigger',
      },
      body: JSON.stringify({ email: currentEmail, code }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showStatus(data.error || 'Invalid or expired code.', 'error');
      clearOtpBoxes();
      otpBoxes[0].focus();
      return;
    }
    window.location.href = '/';
  } catch {
    showStatus('Network error — please try again.', 'error');
  } finally {
    verifyBtn.disabled = false;
    verifyBtn.textContent = 'Verify & Sign In';
  }
}

emailForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const email = emailInput.value.trim().toLowerCase();
  if (!email) {
    showStatus('Enter your email address.', 'error');
    return;
  }
  requestOtp(email);
});

codeForm.addEventListener('submit', (event) => {
  event.preventDefault();
  verifyOtp();
});

resendBtn.addEventListener('click', () => {
  if (currentEmail) requestOtp(currentEmail);
});

changeEmailBtn.addEventListener('click', () => {
  clearStatus();
  codeForm.classList.add('hidden');
  emailForm.classList.remove('hidden');
  emailInput.focus();
});

otpBoxes.forEach((box, idx) => {
  box.addEventListener('input', () => {
    const digits = box.value.replace(/\\D/g, '');
    if (digits.length > 1) {
      digits.slice(0, 6).split('').forEach((d, offset) => {
        if (otpBoxes[idx + offset]) otpBoxes[idx + offset].value = d;
      });
      const next = Math.min(5, idx + digits.length);
      otpBoxes[next].focus();
    } else {
      box.value = digits;
      if (digits && idx < 5) otpBoxes[idx + 1].focus();
    }
    if (getOtpValue().length === 6) verifyOtp();
  });

  box.addEventListener('keydown', (event) => {
    if (event.key === 'Backspace' && !box.value && idx > 0) {
      otpBoxes[idx - 1].focus();
    }
  });

  box.addEventListener('paste', (event) => {
    const pasted = (event.clipboardData || window.clipboardData)
      .getData('text')
      .replace(/\\D/g, '')
      .slice(0, 6);
    if (!pasted) return;
    event.preventDefault();
    pasted.split('').forEach((d, i) => {
      if (otpBoxes[i]) otpBoxes[i].value = d;
    });
    if (pasted.length === 6) verifyOtp();
  });
});

emailInput.focus();`;

export const OFFLINE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#F8F7F4" />
    <title>Host Offline · Board Check</title>
    <link rel="stylesheet" href="/auth/login.css" />
  </head>
  <body>
    <main class="wrap">
      <section class="card animate-in">
        <div class="brand-row">
          <div class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
              <rect x="3" y="3" width="7.5" height="14" rx="2" fill="currentColor" />
              <rect x="13.5" y="3" width="7.5" height="9.5" rx="2" fill="currentColor" />
              <circle cx="17.25" cy="17.25" r="3.25" fill="#B45309" />
            </svg>
          </div>
          <div>
            <h1>Host is offline</h1>
            <p class="sub">The host machine running the coordinators is unreachable right now</p>
          </div>
        </div>
        <p class="code-note">
          Ask the host owner to bring the machine online, then refresh this page.
        </p>
        <p class="foot">Board Check · Private Tunnel</p>
      </section>
    </main>
  </body>
</html>`;
