import {
  LOGIN_CSS,
  LOGIN_HTML,
  LOGIN_JS,
  OFFLINE_HTML,
} from './login-assets.mjs';

const COOKIE_NAME = '__Host-bt_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const PUBLIC_PWA_PATHS = new Set([
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/sw.js',
]);

const textEncoder = new TextEncoder();

/** @param {Uint8Array} bytes */
function toBase64Url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/** @param {string} str */
function fromBase64Url(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (normalized.length % 4)) % 4;
  const binary = atob(normalized + '='.repeat(pad));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** @param {string} secret */
async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

/** @param {string} email @param {string} secret */
async function signSession(email, secret) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    email,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadB64))
  );
  return `${payloadB64}.${toBase64Url(sig)}`;
}

/** @param {string | null} cookieValue @param {string} secret */
async function verifySession(cookieValue, secret) {
  if (!cookieValue || !secret) return null;
  const dot = cookieValue.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = cookieValue.slice(0, dot);
  const sigB64 = cookieValue.slice(dot + 1);
  try {
    const key = await importHmacKey(secret);
    const sigBytes = fromBase64Url(sigB64);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes,
      textEncoder.encode(payloadB64)
    );
    if (!valid) return null;
    const payload = JSON.parse(
      new TextDecoder().decode(fromBase64Url(payloadB64))
    );
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('email' in payload) ||
      typeof payload.email !== 'string' ||
      !payload.email ||
      !('exp' in payload) ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }
    return { email: payload.email };
  } catch {
    return null;
  }
}

/** @param {Request} request @param {string} name */
function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

/** @param {Record<string, string>} [extra] */
function securityHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy':
      'camera=(), microphone=(), geolocation=(), payment=()',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'",
    ...extra,
  };
}

/** @param {unknown} body @param {number} [status] @param {Record<string, string>} [extraHeaders] */
function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: securityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    }),
  });
}

/** @param {Request} request */
function checkSameOriginPost(request) {
  if (request.headers.get('x-requested-with') !== 'trello-trigger') {
    return false;
  }
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (
    secFetchSite &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'none'
  ) {
    return false;
  }
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const reqUrl = new URL(request.url);
      if (new URL(origin).origin !== reqUrl.origin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** @param {Required<import('../types/internal.d.ts').WorkerEnv>} env @param {string} pathnameAndQuery @param {RequestInit} [init] */
async function fetchOrigin(env, pathnameAndQuery, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('x-origin-token', env.ORIGIN_SHARED_SECRET);
  return env.VPC_ORIGIN.fetch(
    `http://trello-trigger.internal${pathnameAndQuery}`,
    {
      ...init,
      headers,
    }
  );
}

export default {
  /** @param {Request} request @param {import('../types/internal.d.ts').WorkerEnv} env */
  async fetch(request, env) {
    if (!env.ORIGIN_SHARED_SECRET || !env.SESSION_SECRET || !env.VPC_ORIGIN) {
      return jsonResponse({ error: 'Worker is not configured yet.' }, 503);
    }
    const configuredEnv = {
      ORIGIN_SHARED_SECRET: env.ORIGIN_SHARED_SECRET,
      SESSION_SECRET: env.SESSION_SECRET,
      VPC_ORIGIN: env.VPC_ORIGIN,
    };

    const url = new URL(request.url);
    const { pathname, search } = url;

    // Static login assets (strict CSP, zero inline scripts)
    if (request.method === 'GET' && pathname === '/auth/login.css') {
      return new Response(LOGIN_CSS, {
        status: 200,
        headers: securityHeaders({
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        }),
      });
    }
    if (request.method === 'GET' && pathname === '/auth/login.js') {
      return new Response(LOGIN_JS, {
        status: 200,
        headers: securityHeaders({
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        }),
      });
    }

    // Public PWA icons/manifest so Android Home Screen works cleanly
    if (request.method === 'GET' && PUBLIC_PWA_PATHS.has(pathname)) {
      try {
        const upstream = await fetchOrigin(configuredEnv, pathname, {
          method: 'GET',
        });
        const headers = new Headers(upstream.headers);
        for (const [k, v] of Object.entries(securityHeaders())) {
          headers.set(k, v);
        }
        return new Response(upstream.body, {
          status: upstream.status,
          headers,
        });
      } catch {
        return new Response('Offline', { status: 503 });
      }
    }

    // Auth endpoints
    if (pathname === '/auth/request-otp' && request.method === 'POST') {
      if (!checkSameOriginPost(request)) {
        return jsonResponse({ error: 'Invalid request origin.' }, 403);
      }
      try {
        const body = await request.text();
        const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
        const upstream = await fetchOrigin(
          configuredEnv,
          '/internal/auth/request-otp',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': clientIp,
            },
            body,
          }
        );
        const data = await upstream.json().catch(() => ({}));
        return jsonResponse(data, upstream.status);
      } catch {
        return jsonResponse(
          { error: 'Host machine is offline. Ask the owner to wake it up.' },
          503
        );
      }
    }

    if (pathname === '/auth/verify-otp' && request.method === 'POST') {
      if (!checkSameOriginPost(request)) {
        return jsonResponse({ error: 'Invalid request origin.' }, 403);
      }
      try {
        const body = await request.text();
        const upstream = await fetchOrigin(
          configuredEnv,
          '/internal/auth/verify-otp',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
          }
        );
        const rawData = await upstream.json().catch(() => ({}));
        const data = rawData && typeof rawData === 'object' ? rawData : {};
        const okVal = 'ok' in data && Boolean(data.ok);
        const emailVal =
          'email' in data && typeof data.email === 'string' ? data.email : '';
        const errVal =
          'error' in data && typeof data.error === 'string' ? data.error : '';
        if (!upstream.ok || !okVal || !emailVal) {
          return jsonResponse(
            { error: errVal || 'Invalid or expired code.' },
            upstream.status === 200 ? 401 : upstream.status
          );
        }
        const token = await signSession(emailVal, configuredEnv.SESSION_SECRET);
        const cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
        return jsonResponse({ ok: true }, 200, { 'Set-Cookie': cookie });
      } catch {
        return jsonResponse(
          { error: 'Host machine is offline. Ask the owner to wake it up.' },
          503
        );
      }
    }

    if (pathname === '/auth/logout' && request.method === 'POST') {
      if (!checkSameOriginPost(request)) {
        return jsonResponse({ error: 'Invalid request origin.' }, 403);
      }
      const expired = `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
      return jsonResponse({ ok: true }, 200, { 'Set-Cookie': expired });
    }

    // Verify signed session cookie
    const session = await verifySession(
      getCookie(request, COOKIE_NAME),
      configuredEnv.SESSION_SECRET
    );

    if (pathname === '/login') {
      if (session) {
        return Response.redirect(new URL('/', request.url).toString(), 302);
      }
      return new Response(LOGIN_HTML, {
        status: 200,
        headers: securityHeaders({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        }),
      });
    }

    if (!session) {
      if (pathname.startsWith('/api/')) {
        return jsonResponse({ error: 'Sign-in required.' }, 401);
      }
      return Response.redirect(new URL('/login', request.url).toString(), 302);
    }

    // Block direct external access to /internal/*
    if (pathname.startsWith('/internal/')) {
      return jsonResponse({ error: 'Not found.' }, 404);
    }

    if (request.method === 'POST' && !checkSameOriginPost(request)) {
      return jsonResponse({ error: 'Invalid request origin.' }, 403);
    }

    // Proxy authenticated request cleanly to the private VPC origin
    const forwardHeaders = new Headers();
    const accept = request.headers.get('accept');
    if (accept) forwardHeaders.set('accept', accept);
    const contentType = request.headers.get('content-type');
    if (contentType) forwardHeaders.set('content-type', contentType);
    const xrw = request.headers.get('x-requested-with');
    if (xrw) forwardHeaders.set('x-requested-with', xrw);
    forwardHeaders.set('x-authenticated-email', session.email);

    let forwardBody;
    if (request.method === 'POST') {
      const rawBody = await request.text();
      if (rawBody.length > 4096) {
        return jsonResponse({ error: 'Payload too large.' }, 413);
      }
      if (rawBody.length > 0) {
        forwardBody = rawBody;
      }
    }

    try {
      const upstream = await fetchOrigin(
        configuredEnv,
        `${pathname}${search}`,
        {
          method: request.method,
          headers: forwardHeaders,
          ...(forwardBody !== undefined ? { body: forwardBody } : {}),
        }
      );

      const outHeaders = new Headers(upstream.headers);
      for (const [k, v] of Object.entries(securityHeaders())) {
        outHeaders.set(k, v);
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch {
      if (pathname.startsWith('/api/')) {
        return jsonResponse(
          { error: 'Host machine is currently offline or asleep.' },
          503
        );
      }
      return new Response(OFFLINE_HTML, {
        status: 503,
        headers: securityHeaders({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        }),
      });
    }
  },
};
