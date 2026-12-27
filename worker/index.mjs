import { CONTENT_SECURITY_POLICY, PUBLIC_PWA_PATHS } from "../src/web-shared.mjs";
import { LOGIN_CSS, LOGIN_HTML, LOGIN_JS, OFFLINE_HTML } from "./login-assets.mjs";

const COOKIE_NAME = "__Host-bt_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const textEncoder = new TextEncoder();

/** @param {Uint8Array} bytes */
function toBase64Url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** @param {string} str */
function fromBase64Url(str) {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = (4 - (normalized.length % 4)) % 4;
  const binary = atob(normalized + "=".repeat(pad));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** @param {string} secret */
async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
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
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, textEncoder.encode(payloadB64)));
  return `${payloadB64}.${toBase64Url(sig)}`;
}

/** @param {string | null} cookieValue @param {string} secret */
async function verifySession(cookieValue, secret) {
  if (!cookieValue || !secret) return null;
  const dot = cookieValue.indexOf(".");
  if (dot <= 0) return null;
  const payloadB64 = cookieValue.slice(0, dot);
  const sigB64 = cookieValue.slice(dot + 1);
  try {
    const key = await importHmacKey(secret);
    const sigBytes = fromBase64Url(sigB64);
    const valid = await crypto.subtle.verify("HMAC", key, sigBytes, textEncoder.encode(payloadB64));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadB64)));
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("email" in payload) ||
      typeof payload.email !== "string" ||
      !payload.email ||
      !("exp" in payload) ||
      typeof payload.exp !== "number" ||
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
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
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
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    ...extra,
  };
}

/** @param {unknown} body @param {number} [status] @param {Record<string, string>} [extraHeaders] */
function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: securityHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    }),
  });
}

/** @param {Request} request */
function checkSameOriginPost(request) {
  if (request.headers.get("x-requested-with") !== "trello-trigger") {
    return false;
  }
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const origin = request.headers.get("origin");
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
  headers.set("x-origin-token", env.ORIGIN_SHARED_SECRET);
  return env.VPC_ORIGIN.fetch(`http://trello-trigger.internal${pathnameAndQuery}`, {
    ...init,
    headers,
  });
}

/** @typedef {{ ORIGIN_SHARED_SECRET: string, SESSION_SECRET: string, VPC_ORIGIN: NonNullable<import('../types/internal.d.ts').WorkerEnv["VPC_ORIGIN"]> }} Env */

/** @param {string} body @param {string} type @param {string} cacheControl @param {number} [status] */
function page(body, type, cacheControl, status = 200) {
  return new Response(body, {
    status,
    headers: securityHeaders({ "Content-Type": type, "Cache-Control": cacheControl }),
  });
}

/** Static login assets (strict CSP, zero inline scripts). @param {string} pathname */
function loginAsset(pathname) {
  if (pathname === "/auth/login.css") {
    return page(LOGIN_CSS, "text/css; charset=utf-8", "public, max-age=3600");
  }
  if (pathname === "/auth/login.js") {
    return page(LOGIN_JS, "application/javascript; charset=utf-8", "public, max-age=3600");
  }
  return null;
}

/** The origin's response with this Worker's security headers on it. @param {Response} upstream */
function relay(upstream) {
  const headers = new Headers(upstream.headers);
  for (const [k, v] of Object.entries(securityHeaders())) {
    headers.set(k, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

/** Public PWA icons/manifest so Android Home Screen works cleanly. @param {Env} env @param {string} pathname */
async function publicAsset(env, pathname) {
  try {
    return relay(await fetchOrigin(env, pathname, { method: "GET" }));
  } catch {
    return new Response("Offline", { status: 503 });
  }
}

function hostOffline() {
  return jsonResponse({ error: "Host machine is offline. Ask the owner to wake it up." }, 503);
}

/** @param {Request} request @param {Env} env */
async function requestOtp(request, env) {
  try {
    const body = await request.text();
    const clientIp = request.headers.get("cf-connecting-ip") || "unknown";
    const upstream = await fetchOrigin(env, "/internal/auth/request-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": clientIp },
      body,
    });
    const data = await upstream.json().catch(() => ({}));
    return jsonResponse(data, upstream.status);
  } catch {
    return hostOffline();
  }
}

/** The fields of the origin's answer to a code check. @param {unknown} raw */
function readVerdict(raw) {
  const data = raw && typeof raw === "object" ? raw : {};
  return {
    ok: "ok" in data && Boolean(data.ok),
    email: "email" in data && typeof data.email === "string" ? data.email : "",
    error: "error" in data && typeof data.error === "string" ? data.error : "",
  };
}

/** @param {Request} request @param {Env} env */
async function verifyOtp(request, env) {
  try {
    const body = await request.text();
    const upstream = await fetchOrigin(env, "/internal/auth/verify-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    const verdict = readVerdict(await upstream.json().catch(() => ({})));
    if (!upstream.ok || !verdict.ok || !verdict.email) {
      return jsonResponse(
        { error: verdict.error || "Invalid or expired code." },
        upstream.status === 200 ? 401 : upstream.status,
      );
    }
    const token = await signSession(verdict.email, env.SESSION_SECRET);
    const cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
    return jsonResponse({ ok: true }, 200, { "Set-Cookie": cookie });
  } catch {
    return hostOffline();
  }
}

function logout() {
  const expired = `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  return jsonResponse({ ok: true }, 200, { "Set-Cookie": expired });
}

/** The handler of a sign-in POST, if the path is one. @param {string} pathname @returns {((request: Request, env: Env) => Response | Promise<Response>) | undefined} */
function authPostFor(pathname) {
  if (pathname === "/auth/request-otp") return requestOtp;
  if (pathname === "/auth/verify-otp") return verifyOtp;
  if (pathname === "/auth/logout") return logout;
  return undefined;
}

/** The answer to a request without a session. @param {Request} request @param {string} pathname */
function signedOut(request, pathname) {
  if (pathname.startsWith("/api/")) {
    return jsonResponse({ error: "Sign-in required." }, 401);
  }
  return Response.redirect(new URL("/login", request.url).toString(), 302);
}

/** @param {Request} request @param {boolean} signedIn */
function loginPage(request, signedIn) {
  if (signedIn) {
    return Response.redirect(new URL("/", request.url).toString(), 302);
  }
  return page(LOGIN_HTML, "text/html; charset=utf-8", "no-store");
}

/** @param {Request} request @param {string} email */
function forwardHeadersFor(request, email) {
  const headers = new Headers();
  for (const name of ["accept", "content-type", "x-requested-with"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("x-authenticated-email", email);
  return headers;
}

/** Proxy an authenticated request cleanly to the private VPC origin. @param {Request} request @param {Env} env @param {string} email */
async function proxy(request, env, email) {
  const { pathname, search } = new URL(request.url);
  const headers = forwardHeadersFor(request, email);
  const body = request.method === "POST" ? await request.text() : "";
  if (body.length > 4096) {
    return jsonResponse({ error: "Payload too large." }, 413);
  }
  try {
    const upstream = await fetchOrigin(env, `${pathname}${search}`, {
      method: request.method,
      headers,
      ...(body ? { body } : {}),
    });
    return relay(upstream);
  } catch {
    if (pathname.startsWith("/api/")) {
      return jsonResponse({ error: "Host machine is currently offline or asleep." }, 503);
    }
    return page(OFFLINE_HTML, "text/html; charset=utf-8", "no-store", 503);
  }
}

/** Everything behind the sign-in. @param {Request} request @param {Env} env @param {string} pathname */
async function withSession(request, env, pathname) {
  // Verify signed session cookie
  const session = await verifySession(getCookie(request, COOKIE_NAME), env.SESSION_SECRET);
  if (pathname === "/login") return loginPage(request, Boolean(session));
  if (!session) return signedOut(request, pathname);
  // Block direct external access to /internal/*
  if (pathname.startsWith("/internal/")) {
    return jsonResponse({ error: "Not found." }, 404);
  }
  if (request.method === "POST" && !checkSameOriginPost(request)) {
    return jsonResponse({ error: "Invalid request origin." }, 403);
  }
  return proxy(request, env, session.email);
}

export default {
  /** @param {Request} request @param {import('../types/internal.d.ts').WorkerEnv} env */
  async fetch(request, env) {
    if (!env.ORIGIN_SHARED_SECRET || !env.SESSION_SECRET || !env.VPC_ORIGIN) {
      return jsonResponse({ error: "Worker is not configured yet." }, 503);
    }
    const configuredEnv = {
      ORIGIN_SHARED_SECRET: env.ORIGIN_SHARED_SECRET,
      SESSION_SECRET: env.SESSION_SECRET,
      VPC_ORIGIN: env.VPC_ORIGIN,
    };
    const { pathname } = new URL(request.url);
    if (request.method === "GET") {
      const asset = loginAsset(pathname);
      if (asset) return asset;
      if (PUBLIC_PWA_PATHS.has(pathname)) return publicAsset(configuredEnv, pathname);
    }
    const authPost = request.method === "POST" ? authPostFor(pathname) : undefined;
    if (authPost) {
      if (!checkSameOriginPost(request)) {
        return jsonResponse({ error: "Invalid request origin." }, 403);
      }
      return authPost(request, configuredEnv);
    }
    return withSession(request, configuredEnv, pathname);
  },
};
