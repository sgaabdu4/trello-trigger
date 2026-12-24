import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { createCfAccessVerifier, createRateLimiter } from './auth.mjs';
import { validateTargets } from './config.mjs';
import {
  copyProjectLogo,
  discoverBoards,
  saveTargetsFile,
} from './discover.mjs';
import { createOtpManager } from './otp.mjs';
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
} from './state.mjs';
import { asRecord } from './untrusted.mjs';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  [
    '/ui/tokens.css',
    { file: 'ui/tokens.css', type: 'text/css; charset=utf-8' },
  ],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  [
    '/app.js',
    { file: 'app.js', type: 'application/javascript; charset=utf-8' },
  ],
  [
    '/manifest.webmanifest',
    {
      file: 'manifest.webmanifest',
      type: 'application/manifest+json; charset=utf-8',
    },
  ],
  ['/sw.js', { file: 'sw.js', type: 'application/javascript; charset=utf-8' }],
  ['/icon.svg', { file: 'icon.svg', type: 'image/svg+xml' }],
  ['/icon-192.png', { file: 'icon-192.png', type: 'image/png' }],
  ['/icon-512.png', { file: 'icon-512.png', type: 'image/png' }],
]);

const PUBLIC_PWA_ASSET_PATHS = new Set([
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/sw.js',
]);

/** @param {ServerResponse} res */
function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  );
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'"
  );
}

/** @param {ServerResponse} res @param {number} statusCode @param {unknown} body @param {Record<string, string>} [extraHeaders] */
function sendJson(res, statusCode, body, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

/** @param {string | string[] | undefined} provided @param {string | undefined} expected */
function timingSafeMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** @param {IncomingMessage} req */
async function readJsonBody(req, maxBytes = 4096) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return asRecord(JSON.parse(raw));
}

/** @param {IncomingMessage} req */
function checkCsrf(req) {
  if (req.headers['x-requested-with'] !== 'trello-trigger') {
    return false;
  }
  const secFetchSite = req.headers['sec-fetch-site'];
  if (
    secFetchSite &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'none'
  ) {
    return false;
  }
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** @param {import('../types/internal.d.ts').AppServerOptions} options @returns {import('../types/internal.d.ts').AppServer} */
export function createAppServer({
  config,
  manager,
  notifier,
  publicDir,
  t3Client = null,
  discoverBoardsImpl = discoverBoards,
  saveTargetsImpl = saveTargetsFile,
  copyLogoImpl = copyProjectLogo,
  otpManager = createOtpManager({
    allowedEmails: config.allowedEmails || [],
    notifier,
  }),
  authVerifier = createCfAccessVerifier({
    teamDomain: config.cfAccessTeamDomain,
    aud: config.cfAccessAud,
    allowedEmails: config.allowedEmails,
  }),
  triggerRateLimiter = createRateLimiter({
    maxRequests: 20,
    windowMs: 15 * 60 * 1000,
  }),
  testEmailRateLimiter = createRateLimiter({
    maxRequests: 3,
    windowMs: 5 * 60 * 1000,
  }),
  logger = console,
}) {
  /** @type {Set<ServerResponse>} */
  const sseClients = new Set();
  const MAX_SSE_CLIENTS = 30;
  /** @type {ReturnType<typeof setInterval> | null} */
  let heartbeat = null;

  const adminEmailSet = new Set(
    (config.adminEmails || [])
      .map((e) => String(e).trim().toLowerCase())
      .filter(Boolean)
  );
  /** @param {string | null} email */
  function isAdminEmail(email) {
    return Boolean(
      email && adminEmailSet.has(String(email).trim().toLowerCase())
    );
  }

  // Preload and pre-gzip static assets once at startup (zero disk I/O per request)
  /** @type {Map<string, { type: string, raw: Buffer, gzip: Buffer | null }>} */
  const assetCache = new Map();
  let indexTemplate = '';
  for (const [route, meta] of STATIC_FILES.entries()) {
    const fullPath = path.join(publicDir, meta.file);
    if (!fs.existsSync(fullPath)) continue;
    const raw = fs.readFileSync(fullPath);
    if (route === '/' || route === '/index.html') {
      indexTemplate = raw.toString('utf8');
      continue;
    }
    const compressible =
      meta.type.startsWith('text/') ||
      meta.type.includes('javascript') ||
      meta.type.includes('json') ||
      meta.type.includes('svg');
    assetCache.set(route, {
      type: meta.type,
      raw,
      gzip: compressible ? zlib.gzipSync(raw, { level: 9 }) : null,
    });
  }

  function reloadLogos() {
    for (const key of Array.from(assetCache.keys())) {
      if (key.startsWith('/logos/')) {
        assetCache.delete(key);
      }
    }
    const logosDir = path.join(publicDir, 'logos');
    if (!fs.existsSync(logosDir)) return;
    for (const file of fs.readdirSync(logosDir)) {
      const ext = path.extname(file).toLowerCase();
      const mime =
        ext === '.svg'
          ? 'image/svg+xml'
          : ext === '.png'
            ? 'image/png'
            : ext === '.webp'
              ? 'image/webp'
              : null;
      if (!mime) continue;
      const raw = fs.readFileSync(path.join(logosDir, file));
      assetCache.set(`/logos/${file}`, {
        type: mime,
        raw,
        gzip:
          mime === 'image/svg+xml' ? zlib.gzipSync(raw, { level: 9 }) : null,
      });
    }
  }

  reloadLogos();

  function syncHeartbeat() {
    if (sseClients.size > 0 && !heartbeat) {
      heartbeat = setInterval(() => {
        for (const client of sseClients) {
          try {
            client.write(': ping\n\n');
          } catch {
            sseClients.delete(client);
          }
        }
        if (sseClients.size === 0) {
          syncHeartbeat();
        }
      }, 20000);
      if (typeof heartbeat.unref === 'function') {
        heartbeat.unref();
      }
    } else if (sseClients.size === 0 && heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  }

  const unsubscribe = manager.subscribe((event) => {
    const frame = `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  });

  /** @param {string | null} actorEmail @param {boolean} viaWorkerProxy */
  function buildStatusPayload(actorEmail, viaWorkerProxy) {
    return {
      ...manager.getSnapshot(),
      ownerName: config.ownerName || 'the owner',
      userEmail: actorEmail,
      isAdmin: isAdminEmail(actorEmail),
      canSignOut: viaWorkerProxy,
      security: {
        cfAccessRequired: config.requireCfAccess,
        jwtVerified: authVerifier.jwtEnabled,
        workerProtected: viaWorkerProxy,
      },
      notifications: notifier.getSetupInfo(),
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const contentLength = Number.parseInt(
        req.headers['content-length'] || '0',
        10
      );
      if (Number.isFinite(contentLength) && contentLength > 4096) {
        return sendJson(res, 413, { error: 'Payload too large.' });
      }

      const url = new URL(
        req.url || '/',
        `http://${req.headers.host || 'localhost'}`
      );
      const { pathname } = url;

      if (pathname === '/healthz' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true });
      }

      const originTokenValid = timingSafeMatches(
        req.headers['x-origin-token'],
        config.originSharedSecret
      );

      // Internal OTP routes callable ONLY by the Cloudflare Worker with X-Origin-Token
      if (pathname.startsWith('/internal/')) {
        if (!config.originSharedSecret || !originTokenValid) {
          return sendJson(res, 401, {
            error: 'Unauthorized internal request.',
          });
        }
        if (
          pathname === '/internal/auth/request-otp' &&
          req.method === 'POST'
        ) {
          const body = await readJsonBody(req);
          const clientKey = String(req.headers['x-forwarded-for'] || 'worker');
          const result = await otpManager.requestCode(
            String(body.email || ''),
            clientKey
          );
          if (!result.ok) {
            return sendJson(res, result.statusCode || 400, {
              error: result.error,
            });
          }
          return sendJson(res, 200, { ok: true });
        }
        if (pathname === '/internal/auth/verify-otp' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const result = otpManager.verifyCode(
            String(body.email || ''),
            String(body.code || '')
          );
          if (!result.ok) {
            return sendJson(res, 401, { ok: false, error: result.error });
          }
          return sendJson(res, 200, { ok: true, email: result.email });
        }
        return sendJson(res, 404, { error: 'Not found.' });
      }

      // Authenticate via Worker origin token OR Cloudflare Access
      let actorEmail = null;
      let viaWorkerProxy = false;
      if (originTokenValid) {
        viaWorkerProxy = true;
        const workerEmail = String(req.headers['x-authenticated-email'] || '')
          .trim()
          .toLowerCase();
        const isPublicPwaAsset =
          req.method === 'GET' && PUBLIC_PWA_ASSET_PATHS.has(pathname);
        if (!isPublicPwaAsset && (config.allowedEmails?.length ?? 0) > 0) {
          if (!workerEmail) {
            return sendJson(res, 401, { error: 'Sign-in required.' });
          }
          if (!otpManager.isAllowedEmail(workerEmail)) {
            return sendJson(res, 403, {
              error: 'Your account is not authorized.',
            });
          }
        }
        actorEmail = workerEmail || null;
      } else if (config.requireOriginToken) {
        return sendJson(res, 401, { error: 'Origin authentication required.' });
      } else {
        const auth = await authVerifier.verifyRequest(req, {
          requireCfAccess: config.requireCfAccess,
        });
        if (!auth.ok) {
          return sendJson(res, auth.statusCode, { error: auth.error });
        }
        actorEmail = auth.email || null;
      }

      const actorKey = actorEmail || req.socket.remoteAddress || 'local';
      const isAdmin = isAdminEmail(actorEmail);

      // Static PWA assets & project logos (preloaded in memory + instant embedded boot state)
      if (
        req.method === 'GET' &&
        (STATIC_FILES.has(pathname) || assetCache.has(pathname))
      ) {
        setSecurityHeaders(res);

        if (pathname === '/' || pathname === '/index.html') {
          if (!indexTemplate) {
            return sendJson(res, 404, { error: 'Not found.' });
          }
          if (typeof manager.refreshIfStale === 'function') {
            manager.refreshIfStale(15000).catch(() => {});
          }
          const bootData = buildStatusPayload(actorEmail, viaWorkerProxy);
          const safeJson = JSON.stringify(bootData).replace(/</g, '\\u003c');
          const html = indexTemplate.replace('"__BOOT_STATE__"', safeJson);
          const acceptsGzip = /\bgzip\b/i.test(
            String(req.headers['accept-encoding'] || '')
          );
          const payload = acceptsGzip
            ? zlib.gzipSync(html)
            : Buffer.from(html, 'utf8');
          /** @type {Record<string, string>} */
          const headers = {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            Vary: 'Accept-Encoding',
            'Content-Length': String(payload.length),
          };
          if (acceptsGzip) headers['Content-Encoding'] = 'gzip';
          res.writeHead(200, headers);
          res.end(payload);
          return;
        }

        const cached = assetCache.get(pathname);
        if (!cached) {
          return sendJson(res, 404, { error: 'Not found.' });
        }
        const hasVersion = url.searchParams.has('v');
        const cacheControl =
          pathname === '/sw.js'
            ? 'no-cache'
            : hasVersion
              ? 'public, max-age=31536000, immutable'
              : 'public, max-age=3600';
        const gzip = /\bgzip\b/i.test(
          String(req.headers['accept-encoding'] || '')
        )
          ? cached.gzip
          : null;
        const body = gzip ?? cached.raw;
        /** @type {Record<string, string>} */
        const headers = {
          'Content-Type': cached.type,
          'Cache-Control': cacheControl,
          Vary: 'Accept-Encoding',
          'Content-Length': String(body.length),
        };
        if (gzip) headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        res.end(body);
        return;
      }

      if (pathname === '/api/status' && req.method === 'GET') {
        if (typeof manager.refreshIfStale === 'function') {
          manager.refreshIfStale(15000).catch(() => {});
        }
        return sendJson(
          res,
          200,
          buildStatusPayload(actorEmail, viaWorkerProxy)
        );
      }

      if (pathname === '/api/events' && req.method === 'GET') {
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          return sendJson(res, 503, { error: 'Too many open live sessions.' });
        }
        setSecurityHeaders(res);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(
          `event: state\ndata: ${JSON.stringify(manager.getSnapshot())}\n\n`
        );
        sseClients.add(res);
        syncHeartbeat();
        if (typeof manager.setWatcherCount === 'function') {
          manager.setWatcherCount(sseClients.size);
        }
        req.on('close', () => {
          sseClients.delete(res);
          syncHeartbeat();
          if (typeof manager.setWatcherCount === 'function') {
            manager.setWatcherCount(sseClients.size);
          }
        });
        return;
      }

      // Owner-only Manage endpoints (403 for non-admin users)
      if (pathname.startsWith('/api/admin/')) {
        if (!isAdmin) {
          return sendJson(res, 403, { error: 'Owner access required.' });
        }
        if (pathname === '/api/admin/discover' && req.method === 'GET') {
          const existing =
            typeof manager.getTargets === 'function'
              ? manager.getTargets()
              : config.targets;
          const discovered = await discoverBoardsImpl({
            scanDirs: config.scanDirs || [],
            t3Client,
            existingTargets: existing,
          });
          return sendJson(res, 200, {
            boards: discovered.map((b) => ({
              id: b.id,
              name: b.name,
              trelloUrl: b.trelloUrl,
              hasThread: Boolean(b.threadId),
              threadTitle: b.threadTitle,
              hasLogo: Boolean(b.logoUrl || b.logoSourcePath),
              enabled: b.enabled,
              ready: b.ready,
            })),
          });
        }
        if (pathname === '/api/admin/targets' && req.method === 'POST') {
          if (!viaWorkerProxy && !checkCsrf(req)) {
            return sendJson(res, 403, {
              error: 'Invalid request origin or headers.',
            });
          }
          if (
            viaWorkerProxy &&
            req.headers['x-requested-with'] !== 'trello-trigger'
          ) {
            return sendJson(res, 403, { error: 'Invalid request headers.' });
          }
          const body = await readJsonBody(req);
          const action = String(body.action || '').trim();
          const targetId = String(body.id || '').trim();
          if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(targetId)) {
            return sendJson(res, 400, { error: 'Invalid project id.' });
          }
          const currentTargets =
            typeof manager.getTargets === 'function'
              ? manager.getTargets()
              : [...config.targets];

          let nextTargets;
          if (action === 'disable') {
            if (!currentTargets.some((t) => t.id === targetId)) {
              return sendJson(res, 404, { error: 'Project is not enabled.' });
            }
            nextTargets = currentTargets.filter((t) => t.id !== targetId);
          } else if (action === 'enable') {
            const discovered = await discoverBoardsImpl({
              scanDirs: config.scanDirs || [],
              t3Client,
              existingTargets: currentTargets,
            });
            const match = discovered.find((b) => b.id === targetId);
            if (!match) {
              return sendJson(res, 404, {
                error: 'Project not found on host.',
              });
            }
            if (!match.ready || !match.threadId || !match.trelloUrl) {
              return sendJson(res, 400, {
                error: `Create a coordinator thread in T3 Code for ${match.name} first.`,
              });
            }
            let logoUrl = match.logoUrl || null;
            if (!logoUrl && match.logoSourcePath) {
              logoUrl = copyLogoImpl({
                logoSourcePath: match.logoSourcePath,
                targetId: match.id,
                publicDir,
              });
              reloadLogos();
            }
            const nextEntry = {
              id: match.id,
              name: match.name,
              logoUrl,
              description: `Check the ${match.name} Trello board for updates.`,
              trelloUrl: match.trelloUrl,
              projectPath: match.projectPath,
              threadId: match.threadId,
              everyMinutes: match.everyMinutes,
            };
            const withoutOld = currentTargets.filter((t) => t.id !== match.id);
            nextTargets = [...withoutOld, nextEntry];
          } else {
            return sendJson(res, 400, {
              error: 'Action must be enable or disable.',
            });
          }

          const validated = validateTargets(nextTargets, { allowEmpty: true });
          if (typeof manager.assertCanReloadTargets === 'function') {
            manager.assertCanReloadTargets(validated);
          }
          const saved = saveTargetsImpl(config.targetsFile, validated);
          const snapshot = manager.reloadTargets(saved);
          config.targets = saved;
          logger.info(
            `[admin] ${action}d target "${targetId}" (by ${actorEmail})`
          );
          return sendJson(res, 200, { ok: true, snapshot });
        }
        return sendJson(res, 404, { error: 'Not found.' });
      }

      const startMatch =
        /^\/api\/targets\/([a-z0-9][a-z0-9_-]{0,39})\/start$/.exec(pathname);
      if (startMatch && req.method === 'POST') {
        if (!viaWorkerProxy && !checkCsrf(req)) {
          return sendJson(res, 403, {
            error: 'Invalid request origin or headers.',
          });
        }
        if (
          viaWorkerProxy &&
          req.headers['x-requested-with'] !== 'trello-trigger'
        ) {
          return sendJson(res, 403, { error: 'Invalid request headers.' });
        }
        const limit = triggerRateLimiter.check(actorKey);
        if (!limit.allowed) {
          return sendJson(
            res,
            429,
            {
              error: `Too many requests. Try again in ${limit.retryAfterSec}s.`,
            },
            { 'Retry-After': String(limit.retryAfterSec) }
          );
        }
        const targetId = startMatch[1];
        const targetState = await manager.trigger(targetId, {
          requestedBy: actorEmail || 'local',
        });
        return sendJson(res, 202, {
          started: true,
          target: targetState,
        });
      }

      if (pathname === '/api/notify/test' && req.method === 'POST') {
        if (!viaWorkerProxy && !checkCsrf(req)) {
          return sendJson(res, 403, {
            error: 'Invalid request origin or headers.',
          });
        }
        if (
          viaWorkerProxy &&
          req.headers['x-requested-with'] !== 'trello-trigger'
        ) {
          return sendJson(res, 403, { error: 'Invalid request headers.' });
        }
        if (!notifier.enabled) {
          return sendJson(res, 400, {
            error: 'Email notifications are not configured yet.',
          });
        }
        const limit = testEmailRateLimiter.check(actorKey);
        if (!limit.allowed) {
          return sendJson(
            res,
            429,
            {
              error: `Please wait ${limit.retryAfterSec}s before sending another test email.`,
            },
            { 'Retry-After': String(limit.retryAfterSec) }
          );
        }
        const currentTargets =
          typeof manager.getTargets === 'function'
            ? manager.getTargets()
            : config.targets;
        const result = await notifier.sendTest(currentTargets[0]?.trelloUrl);
        if (!result.sent) {
          return sendJson(res, 502, {
            error: result.error || 'Failed to send test email.',
          });
        }
        return sendJson(res, 200, { sent: true });
      }

      return sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: 'Payload too large.' });
      }
      if (err instanceof SyntaxError) {
        return sendJson(res, 400, { error: 'Invalid JSON body.' });
      }
      if (
        err instanceof ConflictError ||
        err instanceof NotFoundError ||
        err instanceof ServiceUnavailableError
      ) {
        return sendJson(res, err.statusCode, { error: err.message });
      }
      logger.error(
        `[http] Unhandled error: ${(err instanceof Error && err.stack) || err}`
      );
      return sendJson(res, 500, { error: 'Internal server error.' });
    }
  });

  server.on('close', () => {
    unsubscribe();
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  });

  return Object.assign(server, { reloadLogos });
}
