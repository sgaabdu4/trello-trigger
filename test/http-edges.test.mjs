import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRateLimiter } from "../src/auth.mjs";
import { createNotifier } from "../src/notify.mjs";
import { createOtpManager } from "../src/otp.mjs";
import { createAppServer } from "../src/server.mjs";
import { createCoordinatorManager } from "../src/state.mjs";
import { asRecord } from "../src/untrusted.mjs";
import worker from "../worker/index.mjs";
import { listen } from "./helpers.mjs";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const quiet = { info() {}, error() {} };

/** What T3 Code reports of a thread at rest. */
function threadState(over = {}) {
  return {
    status: "completed",
    latestRunId: "r",
    updatedAt: null,
    threadRunning: false,
    pendingTaskCount: 0,
    watchedPrCount: 0,
    blockedOnThreadWait: false,
    waitingForInput: false,
    leaseLive: false,
    leaseStartedAt: null,
    busy: false,
    ...over,
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "trello-edges-"));
}

/** @param {string} dir */
function target(dir) {
  return {
    id: "alpha",
    name: "Alpha",
    description: "Alpha board",
    trelloUrl: "https://trello.com/b/EXAMPLE1",
    projectPath: path.join(dir, "alpha"),
    threadId: "thread-alpha",
    everyMinutes: 58,
    prompt: "check",
  };
}

test("admin and worker routes answer each refusal and each success", async () => {
  const dir = tempDir();
  const targets = [target(dir)];
  const board = {
    ...targets[0],
    threadTitle: "Coordinator",
    logoUrl: null,
    logoSourcePath: null,
    enabled: true,
    ready: true,
  };
  const beta = { ...board, id: "beta", name: "Beta", logoSourcePath: "/x/logo.svg" };
  const unready = { ...board, id: "gamma", name: "Gamma", ready: false, logoSourcePath: null };
  const t3Client = {
    async inspectTarget() {
      throw new Error("offline");
    },
    async triggerTarget() {},
  };
  const config = {
    requireOriginToken: true,
    originSharedSecret: "secret",
    requireCfAccess: false,
    allowedEmails: ["owner@example.com"],
    adminEmails: ["owner@example.com"],
    targetsFile: path.join(dir, "targets.json"),
    scanDirs: [dir],
    targets,
  };
  const manager = createCoordinatorManager({
    targets,
    t3Client,
    notifier: createNotifier(),
    logger: quiet,
  });
  let mailWorks = true;
  let code = "";
  const notifier = createNotifier();
  notifier.sendTest = async () => ({ sent: mailWorks });
  const server = createAppServer({
    config,
    manager,
    notifier,
    publicDir,
    otpManager: createOtpManager({
      allowedEmails: config.allowedEmails,
      notifier: {
        sendOtp: async (message) => {
          code = message.code;
          return { sent: true };
        },
      },
    }),
    discoverBoardsImpl: async () => [board, beta, unready],
    copyLogoImpl: () => "/logos/beta.svg",
    triggerRateLimiter: createRateLimiter({ maxRequests: 0, windowMs: 60000 }),
    testEmailRateLimiter: createRateLimiter({ maxRequests: 2, windowMs: 60000 }),
    logger: quiet,
  });
  const base = await listen(server);
  const token = { "x-origin-token": "secret" };
  const owner = { ...token, "x-authenticated-email": "owner@example.com" };
  const post = { ...owner, "x-requested-with": "trello-trigger" };

  /** @param {string} route @param {number} status @param {RequestInit} [init] */
  async function expect(route, status, init) {
    const res = await fetch(`${base}${route}`, init);
    assert.equal(res.status, status, `${init?.method || "GET"} ${route}`);
    return res;
  }
  /** @param {string} route @param {number} status @param {unknown} body @param {Record<string, string>} [headers] */
  const send = (route, status, body, headers = post) =>
    expect(route, status, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  /** @param {string} action @param {string} id @param {number} status */
  const change = (action, id, status) => send("/api/admin/targets", status, { action, id });

  try {
    await expect("/healthz", 200);
    await expect("/api/status", 401);
    await expect("/api/status", 401, { headers: token });
    await expect("/api/status", 403, {
      headers: { ...token, "x-authenticated-email": "no@example.com" },
    });
    await expect("/icon.svg", 200, { headers: token });
    await expect("/", 200, { headers: owner });
    await expect("/nothing", 404, { headers: owner });

    await send("/internal/auth/request-otp", 401, {}, {});
    await send("/internal/auth/request-otp", 200, { email: "owner@example.com" }, token);
    await send("/internal/auth/request-otp", 400, {}, token);
    await send("/internal/auth/verify-otp", 200, { email: "owner@example.com", code }, token);
    await send("/internal/auth/verify-otp", 401, {}, token);
    await send("/internal/other", 404, {}, token);
    await send("/internal/auth/verify-otp", 400, "{", token);
    await send("/internal/auth/verify-otp", 413, "x".repeat(5000), token);

    const found = await expect("/api/admin/discover", 200, { headers: owner });
    const { boards } = asRecord(await found.json());
    assert.ok(Array.isArray(boards) && boards.length === 3);
    await expect("/api/admin/other", 404, { headers: owner });
    await send("/api/admin/targets", 403, {}, owner);
    await change("enable", "Not Valid", 400);
    await change("rename", "alpha", 400);
    await change("disable", "zzz", 404);
    await change("enable", "zzz", 404);
    await change("enable", "gamma", 400);
    await change("enable", "beta", 200);
    await change("disable", "beta", 200);

    await send("/api/targets/alpha/start", 429, {});
    await send("/api/notify/test", 403, {}, owner);
    await send("/api/notify/test", 400, {});
    notifier.enabled = true;
    await send("/api/notify/test", 200, {});
    mailWorks = false;
    await send("/api/notify/test", 502, {});
    await send("/api/notify/test", 429, {});

    const events = new AbortController();
    const stream = await expect("/api/events", 200, { headers: owner, signal: events.signal });
    events.abort();
    await stream.body?.cancel().catch(() => {});

    const chunks = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5000).fill(97));
        controller.close();
      },
    });
    const chunked = { method: "POST", headers: token, body: chunks, duplex: "half" };
    const big = await fetch(`${base}/internal/auth/verify-otp`, chunked).catch(() => null);
    assert.ok(big === null || big.status === 413);

    const open = new AbortController();
    for (let i = 0; i < 30; i += 1) {
      await expect("/api/events", 200, { headers: owner, signal: open.signal });
    }
    await expect("/api/events", 503, { headers: owner });
    open.abort();

    config.requireOriginToken = false;
    await send("/api/targets/alpha/start", 403, {}, {});
    manager.getSnapshot = () => {
      throw new Error("broken");
    };
    await expect("/api/status", 500);
  } finally {
    manager.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a server without page files answers 404 for the page", async () => {
  const config = { targetsFile: "", requireCfAccess: false, targets: [] };
  const manager = createCoordinatorManager({
    targets: [],
    t3Client: { inspectTarget: async () => threadState(), triggerTarget: async () => {} },
    notifier: createNotifier(),
    logger: quiet,
  });
  const server = createAppServer({
    config,
    manager,
    notifier: createNotifier(),
    publicDir: tempDir(),
    logger: quiet,
  });
  const base = await listen(server);
  try {
    assert.equal((await fetch(`${base}/`)).status, 404);
    assert.equal((await fetch(`${base}/app.js`)).status, 404);
  } finally {
    manager.stop();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the Worker says the host is offline, and hides internal paths from a signed-in user", async () => {
  let offline = false;
  const env = {
    ORIGIN_SHARED_SECRET: "o",
    SESSION_SECRET: "s",
    VPC_ORIGIN: {
      async fetch() {
        if (offline) throw new Error("down");
        return Response.json({ ok: true, email: "a@example.com" });
      },
    },
  };
  /** @param {string} route @param {RequestInit} [init] */
  const call = (route, init) =>
    worker.fetch(new Request(`https://w.example.test${route}`, init), env);
  const headers = {
    "Content-Type": "application/json",
    "X-Requested-With": "trello-trigger",
    Origin: "https://w.example.test",
  };
  const verify = await call("/auth/verify-otp", { method: "POST", headers, body: "{}" });
  const cookie = String(verify.headers.get("set-cookie")).split(";")[0];
  assert.equal((await call("/internal/x", { headers: { Cookie: cookie } })).status, 404);
  assert.equal((await call("/login", { headers: { Cookie: cookie } })).status, 302);
  const forged = await call("/api/x", { method: "POST", headers: { Cookie: cookie } });
  assert.equal(forged.status, 403);
  assert.equal((await call("/auth/logout", { method: "POST", headers })).status, 200);
  offline = true;
  for (const route of ["/auth/request-otp", "/auth/verify-otp"]) {
    const res = await call(route, { method: "POST", headers, body: "{}" });
    assert.equal(res.status, 503, route);
  }
  assert.equal((await call("/manifest.webmanifest")).status, 503);
});
