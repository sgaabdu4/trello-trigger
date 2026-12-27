import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { createCfAccessVerifier, createRateLimiter } from "./auth.mjs";
import { validateTargets } from "./config.mjs";
import { copyProjectLogo, discoverBoards, saveTargetsFile } from "./discover.mjs";
import { createOtpManager } from "./otp.mjs";
import { ConflictError, NotFoundError, ServiceUnavailableError } from "./state.mjs";
import { asRecord } from "./untrusted.mjs";
import { CONTENT_SECURITY_POLICY, PUBLIC_PWA_PATHS } from "./web-shared.mjs";

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {{ req: IncomingMessage, res: ServerResponse, url: URL, pathname: string, actorEmail: string | null, viaWorkerProxy: boolean, actorKey: string }} Visit */
/** @typedef {{ ok: true, email: string | null } | { ok: false, statusCode: number, error: string }} Sender */
/** @typedef {{ ok: true, targets: Array<Record<string, unknown> & { id: string }> } | { ok: false, statusCode: number, error: string }} TargetPlan */

const STATIC_FILES = new Map([
  ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/ui/tokens.css", { file: "ui/tokens.css", type: "text/css; charset=utf-8" }],
  ["/styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
  ["/app.js", { file: "app.js", type: "application/javascript; charset=utf-8" }],
  [
    "/manifest.webmanifest",
    {
      file: "manifest.webmanifest",
      type: "application/manifest+json; charset=utf-8",
    },
  ],
  ["/sw.js", { file: "sw.js", type: "application/javascript; charset=utf-8" }],
  ["/icon.svg", { file: "icon.svg", type: "image/svg+xml" }],
  ["/icon-192.png", { file: "icon-192.png", type: "image/png" }],
  ["/icon-512.png", { file: "icon-512.png", type: "image/png" }],
]);

const LOGO_TYPES = new Map([
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);

/** @param {ServerResponse} res */
function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
}

/** @param {ServerResponse} res @param {number} statusCode @param {unknown} body @param {Record<string, string>} [extraHeaders] */
function sendJson(res, statusCode, body, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

/** @param {string | string[] | undefined} provided @param {string | undefined} expected */
function timingSafeMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), "utf8");
  const b = Buffer.from(String(expected), "utf8");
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
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return asRecord(JSON.parse(raw));
}

/** @param {IncomingMessage} req */
function checkCsrf(req) {
  if (req.headers["x-requested-with"] !== "trello-trigger") {
    return false;
  }
  const secFetchSite = req.headers["sec-fetch-site"];
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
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

/** @param {IncomingMessage} req */
function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
}

/** @param {string} pathname @param {boolean} hasVersion */
function cacheControlFor(pathname, hasVersion) {
  if (pathname === "/sw.js") return "no-cache";
  return hasVersion ? "public, max-age=31536000, immutable" : "public, max-age=3600";
}

/** @param {ServerResponse} res @param {Buffer} body @param {boolean} gzip @param {string} type @param {string} cacheControl */
function sendBytes(res, body, gzip, type, cacheControl) {
  /** @type {Record<string, string>} */
  const headers = {
    "Content-Type": type,
    "Cache-Control": cacheControl,
    Vary: "Accept-Encoding",
    "Content-Length": String(body.length),
  };
  if (gzip) headers["Content-Encoding"] = "gzip";
  res.writeHead(200, headers);
  res.end(body);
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
    (config.adminEmails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean),
  );
  /** @param {string | null} email */
  function isAdminEmail(email) {
    return Boolean(email && adminEmailSet.has(String(email).trim().toLowerCase()));
  }

  // Preload and pre-gzip static assets once at startup (zero disk I/O per request)
  /** @type {Map<string, { type: string, raw: Buffer, gzip: Buffer | null }>} */
  const assetCache = new Map();
  let indexTemplate = "";
  for (const [route, meta] of STATIC_FILES.entries()) {
    const fullPath = path.join(publicDir, meta.file);
    if (!fs.existsSync(fullPath)) continue;
    const raw = fs.readFileSync(fullPath);
    if (route === "/" || route === "/index.html") {
      indexTemplate = raw.toString("utf8");
      continue;
    }
    const compressible =
      meta.type.startsWith("text/") ||
      meta.type.includes("javascript") ||
      meta.type.includes("json") ||
      meta.type.includes("svg");
    assetCache.set(route, {
      type: meta.type,
      raw,
      gzip: compressible ? zlib.gzipSync(raw, { level: 9 }) : null,
    });
  }

  function reloadLogos() {
    for (const key of Array.from(assetCache.keys())) {
      if (key.startsWith("/logos/")) {
        assetCache.delete(key);
      }
    }
    const logosDir = path.join(publicDir, "logos");
    if (!fs.existsSync(logosDir)) return;
    for (const file of fs.readdirSync(logosDir)) {
      const type = LOGO_TYPES.get(path.extname(file).toLowerCase());
      if (!type) continue;
      const raw = fs.readFileSync(path.join(logosDir, file));
      assetCache.set(`/logos/${file}`, {
        type,
        raw,
        gzip: type === "image/svg+xml" ? zlib.gzipSync(raw, { level: 9 }) : null,
      });
    }
  }

  reloadLogos();

  function syncHeartbeat() {
    if (sseClients.size > 0 && !heartbeat) {
      heartbeat = setInterval(() => {
        for (const client of sseClients) {
          try {
            client.write(": ping\n\n");
          } catch {
            sseClients.delete(client);
          }
        }
        if (sseClients.size === 0) {
          syncHeartbeat();
        }
      }, 20000);
      if (typeof heartbeat.unref === "function") {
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
      ownerName: config.ownerName || "the owner",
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

  /** @returns {ReturnType<typeof manager.getTargets>} */
  function currentTargets() {
    return typeof manager.getTargets === "function" ? manager.getTargets() : config.targets;
  }

  function refreshIfStale() {
    if (typeof manager.refreshIfStale === "function") {
      manager.refreshIfStale(15000).catch(() => {});
    }
  }

  function reportWatchers() {
    if (typeof manager.setWatcherCount === "function") {
      manager.setWatcherCount(sseClients.size);
    }
  }

  /** Sends the refusal and returns true when a POST lacks its same-origin proof. @param {Visit} visit */
  function refusedPost({ req, res, viaWorkerProxy }) {
    if (!viaWorkerProxy && !checkCsrf(req)) {
      sendJson(res, 403, { error: "Invalid request origin or headers." });
      return true;
    }
    if (viaWorkerProxy && req.headers["x-requested-with"] !== "trello-trigger") {
      sendJson(res, 403, { error: "Invalid request headers." });
      return true;
    }
    return false;
  }

  /** @param {ServerResponse} res @param {number} retryAfterSec @param {string} error */
  function sendRateLimited(res, retryAfterSec, error) {
    sendJson(res, 429, { error }, { "Retry-After": String(retryAfterSec) });
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res @param {string} pathname @param {boolean} originTokenValid */
  async function handleInternal(req, res, pathname, originTokenValid) {
    // Internal OTP routes callable ONLY by the Cloudflare Worker with X-Origin-Token
    if (!config.originSharedSecret || !originTokenValid) {
      return sendJson(res, 401, { error: "Unauthorized internal request." });
    }
    if (pathname === "/internal/auth/request-otp" && req.method === "POST") {
      const body = await readJsonBody(req);
      const clientKey = String(req.headers["x-forwarded-for"] || "worker");
      const result = await otpManager.requestCode(String(body.email || ""), clientKey);
      if (!result.ok) {
        return sendJson(res, result.statusCode || 400, { error: result.error });
      }
      return sendJson(res, 200, { ok: true });
    }
    if (pathname === "/internal/auth/verify-otp" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = otpManager.verifyCode(String(body.email || ""), String(body.code || ""));
      if (!result.ok) {
        return sendJson(res, 401, { ok: false, error: result.error });
      }
      return sendJson(res, 200, { ok: true, email: result.email });
    }
    return sendJson(res, 404, { error: "Not found." });
  }

  /** The person behind a request that came through the Worker. @param {IncomingMessage} req @param {string} pathname @returns {Sender} */
  function workerSender(req, pathname) {
    const email = String(req.headers["x-authenticated-email"] || "")
      .trim()
      .toLowerCase();
    const isPublicPwaAsset = req.method === "GET" && PUBLIC_PWA_PATHS.has(pathname);
    if (!isPublicPwaAsset && (config.allowedEmails?.length ?? 0) > 0) {
      if (!email) {
        return { ok: false, statusCode: 401, error: "Sign-in required." };
      }
      if (!otpManager.isAllowedEmail(email)) {
        return { ok: false, statusCode: 403, error: "Your account is not authorized." };
      }
    }
    return { ok: true, email: email || null };
  }

  /** Authenticate via Worker origin token OR Cloudflare Access. @param {IncomingMessage} req @param {string} pathname @param {boolean} originTokenValid @returns {Promise<Sender>} */
  async function identify(req, pathname, originTokenValid) {
    if (originTokenValid) return workerSender(req, pathname);
    if (config.requireOriginToken) {
      return { ok: false, statusCode: 401, error: "Origin authentication required." };
    }
    return authVerifier.verifyRequest(req, { requireCfAccess: config.requireCfAccess });
  }

  /** @param {Visit} visit */
  function serveIndex({ req, res, actorEmail, viaWorkerProxy }) {
    if (!indexTemplate) {
      return sendJson(res, 404, { error: "Not found." });
    }
    refreshIfStale();
    const bootData = buildStatusPayload(actorEmail, viaWorkerProxy);
    const safeJson = JSON.stringify(bootData).replace(/</g, "\\u003c");
    const html = indexTemplate.replace('"__BOOT_STATE__"', safeJson);
    const gzip = acceptsGzip(req);
    const payload = gzip ? zlib.gzipSync(html) : Buffer.from(html, "utf8");
    sendBytes(res, payload, gzip, "text/html; charset=utf-8", "no-store");
  }

  /** @param {Visit} visit */
  function serveStatic(visit) {
    const { req, res, url, pathname } = visit;
    setSecurityHeaders(res);
    if (pathname === "/" || pathname === "/index.html") {
      return serveIndex(visit);
    }
    const cached = assetCache.get(pathname);
    if (!cached) {
      return sendJson(res, 404, { error: "Not found." });
    }
    const compressed = acceptsGzip(req) ? cached.gzip : null;
    sendBytes(
      res,
      compressed ?? cached.raw,
      Boolean(compressed),
      cached.type,
      cacheControlFor(pathname, url.searchParams.has("v")),
    );
  }

  /** @param {Visit} visit */
  function serveEvents({ req, res }) {
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      return sendJson(res, 503, { error: "Too many open live sessions." });
    }
    setSecurityHeaders(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`event: state\ndata: ${JSON.stringify(manager.getSnapshot())}\n\n`);
    sseClients.add(res);
    syncHeartbeat();
    reportWatchers();
    req.on("close", () => {
      sseClients.delete(res);
      syncHeartbeat();
      reportWatchers();
    });
  }

  /** @param {ReturnType<typeof currentTargets>} existingTargets */
  function discover(existingTargets) {
    return discoverBoardsImpl({
      scanDirs: config.scanDirs || [],
      t3Client,
      existingTargets,
    });
  }

  /** @param {ServerResponse} res */
  async function serveDiscovery(res) {
    const discovered = await discover(currentTargets());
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

  /** @param {string} targetId @returns {Promise<TargetPlan>} */
  async function planEnable(targetId) {
    const current = currentTargets();
    const discovered = await discover(current);
    const match = discovered.find((b) => b.id === targetId);
    if (!match) {
      return { ok: false, statusCode: 404, error: "Project not found on host." };
    }
    if (!match.ready || !match.threadId || !match.trelloUrl) {
      return {
        ok: false,
        statusCode: 400,
        error: `Create a coordinator thread in T3 Code for ${match.name} first.`,
      };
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
    return { ok: true, targets: [...current.filter((t) => t.id !== match.id), nextEntry] };
  }

  /** @param {string} targetId @returns {TargetPlan} */
  function planDisable(targetId) {
    const current = currentTargets();
    if (!current.some((t) => t.id === targetId)) {
      return { ok: false, statusCode: 404, error: "Project is not enabled." };
    }
    return { ok: true, targets: current.filter((t) => t.id !== targetId) };
  }

  /** @param {string} action @param {string} targetId @returns {Promise<TargetPlan>} */
  async function planTargets(action, targetId) {
    if (action === "disable") return planDisable(targetId);
    if (action === "enable") return planEnable(targetId);
    return { ok: false, statusCode: 400, error: "Action must be enable or disable." };
  }

  /** @param {Visit} visit */
  async function changeTargets(visit) {
    const { req, res, actorEmail } = visit;
    if (refusedPost(visit)) return;
    const body = await readJsonBody(req);
    const action = String(body.action || "").trim();
    const targetId = String(body.id || "").trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(targetId)) {
      return sendJson(res, 400, { error: "Invalid project id." });
    }
    const plan = await planTargets(action, targetId);
    if (!plan.ok) {
      return sendJson(res, plan.statusCode, { error: plan.error });
    }
    const validated = validateTargets(plan.targets, { allowEmpty: true });
    if (typeof manager.assertCanReloadTargets === "function") {
      manager.assertCanReloadTargets(validated);
    }
    const saved = saveTargetsImpl(config.targetsFile, validated);
    const snapshot = manager.reloadTargets(saved);
    config.targets = saved;
    logger.info(`[admin] ${action}d target "${targetId}" (by ${actorEmail})`);
    return sendJson(res, 200, { ok: true, snapshot });
  }

  /** Owner-only Manage endpoints (403 for non-admin users). @param {Visit} visit */
  async function handleAdmin(visit) {
    const { req, res, pathname, actorEmail } = visit;
    if (!isAdminEmail(actorEmail)) {
      return sendJson(res, 403, { error: "Owner access required." });
    }
    if (pathname === "/api/admin/discover" && req.method === "GET") {
      return serveDiscovery(res);
    }
    if (pathname === "/api/admin/targets" && req.method === "POST") {
      return changeTargets(visit);
    }
    return sendJson(res, 404, { error: "Not found." });
  }

  /** @param {Visit} visit @param {string} targetId */
  async function startRun(visit, targetId) {
    const { res, actorEmail, actorKey } = visit;
    if (refusedPost(visit)) return;
    const limit = triggerRateLimiter.check(actorKey);
    if (!limit.allowed) {
      return sendRateLimited(
        res,
        limit.retryAfterSec,
        `Too many requests. Try again in ${limit.retryAfterSec}s.`,
      );
    }
    const target = await manager.trigger(targetId, { requestedBy: actorEmail || "local" });
    return sendJson(res, 202, { started: true, target });
  }

  /** @param {Visit} visit */
  async function sendTestEmail(visit) {
    const { res, actorKey } = visit;
    if (refusedPost(visit)) return;
    if (!notifier.enabled) {
      return sendJson(res, 400, { error: "Email notifications are not configured yet." });
    }
    const limit = testEmailRateLimiter.check(actorKey);
    if (!limit.allowed) {
      return sendRateLimited(
        res,
        limit.retryAfterSec,
        `Please wait ${limit.retryAfterSec}s before sending another test email.`,
      );
    }
    const result = await notifier.sendTest(currentTargets()[0]?.trelloUrl);
    if (!result.sent) {
      return sendJson(res, 502, { error: result.error || "Failed to send test email." });
    }
    return sendJson(res, 200, { sent: true });
  }

  /** @param {Visit} visit */
  async function route(visit) {
    const { req, res, pathname, actorEmail, viaWorkerProxy } = visit;
    const isGet = req.method === "GET";
    const isPost = req.method === "POST";
    // Static PWA assets & project logos (preloaded in memory + instant embedded boot state)
    if (isGet && (STATIC_FILES.has(pathname) || assetCache.has(pathname))) {
      return serveStatic(visit);
    }
    if (pathname === "/api/status" && isGet) {
      refreshIfStale();
      return sendJson(res, 200, buildStatusPayload(actorEmail, viaWorkerProxy));
    }
    if (pathname === "/api/events" && isGet) return serveEvents(visit);
    if (pathname.startsWith("/api/admin/")) return handleAdmin(visit);
    const startMatch = /^\/api\/targets\/([a-z0-9][a-z0-9_-]{0,39})\/start$/.exec(pathname);
    if (startMatch && isPost) return startRun(visit, startMatch[1]);
    if (pathname === "/api/notify/test" && isPost) return sendTestEmail(visit);
    return sendJson(res, 404, { error: "Not found." });
  }

  /** @param {ServerResponse} res @param {unknown} err */
  function sendFailure(res, err) {
    if (err instanceof Error && err.message === "PAYLOAD_TOO_LARGE") {
      return sendJson(res, 413, { error: "Payload too large." });
    }
    if (err instanceof SyntaxError) {
      return sendJson(res, 400, { error: "Invalid JSON body." });
    }
    if (
      err instanceof ConflictError ||
      err instanceof NotFoundError ||
      err instanceof ServiceUnavailableError
    ) {
      return sendJson(res, err.statusCode, { error: err.message });
    }
    logger.error(`[http] Unhandled error: ${(err instanceof Error && err.stack) || err}`);
    return sendJson(res, 500, { error: "Internal server error." });
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function handle(req, res) {
    const contentLength = Number.parseInt(req.headers["content-length"] || "0", 10);
    if (Number.isFinite(contentLength) && contentLength > 4096) {
      return sendJson(res, 413, { error: "Payload too large." });
    }
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const { pathname } = url;
    if (pathname === "/healthz" && req.method === "GET") {
      return sendJson(res, 200, { ok: true });
    }
    const originTokenValid = timingSafeMatches(
      req.headers["x-origin-token"],
      config.originSharedSecret,
    );
    if (pathname.startsWith("/internal/")) {
      return handleInternal(req, res, pathname, originTokenValid);
    }
    const sender = await identify(req, pathname, originTokenValid);
    if (!sender.ok) {
      return sendJson(res, sender.statusCode, { error: sender.error });
    }
    const actorEmail = sender.email || null;
    return route({
      req,
      res,
      url,
      pathname,
      actorEmail,
      viaWorkerProxy: originTokenValid,
      actorKey: actorEmail || req.socket.remoteAddress || "local",
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (err) {
      sendFailure(res, err);
    }
  });

  server.on("close", () => {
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
