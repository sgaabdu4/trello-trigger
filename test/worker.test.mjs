import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  parseRegisterArgs,
  runRegister,
  runRegisterCli,
} from '../scripts/register-target.mjs';
import { isDirectExecution } from '../src/config.mjs';
import { startApp } from '../src/index.mjs';
import { createT3Client } from '../src/t3.mjs';
import { asRecord } from '../src/untrusted.mjs';
import worker from '../worker/index.mjs';
import { setGlobalProp } from './helpers.mjs';

/** @typedef {import('../types/internal.d.ts').OriginCall} OriginCall */

/** @param {string} pathname @param {unknown} rawBody */
function buildMockOriginResponse(pathname, rawBody) {
  if (pathname === '/internal/auth/request-otp') {
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }
  if (pathname === '/internal/auth/verify-otp') {
    const parsed = asRecord(JSON.parse(String(rawBody || '{}')));
    if (parsed.code === '123456') {
      return new Response(JSON.stringify({ ok: true, email: parsed.email }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Bad code' }), {
      status: 401,
    });
  }
  if (pathname === '/manifest.webmanifest') {
    return new Response('{"name":"Board Check"}', {
      status: 200,
      headers: { 'Content-Type': 'application/manifest+json' },
    });
  }
  return new Response(JSON.stringify({ ok: true, pathname }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** @param {{ offline: boolean }} state @param {OriginCall[]} calls */
function createMockWorkerEnv(state, calls) {
  return {
    ORIGIN_SHARED_SECRET: 'origin-secret-123',
    SESSION_SECRET: 'session-secret-456',
    VPC_ORIGIN: {
      /** @param {string | URL} url @param {RequestInit} [init] */
      async fetch(url, init = {}) {
        if (state.offline) throw new Error('tunnel down');
        const headers = new Headers(init.headers || {});
        calls.push({
          url: String(url),
          method: init.method || 'GET',
          originToken: headers.get('x-origin-token'),
          authEmail: headers.get('x-authenticated-email'),
          contentType: headers.get('content-type'),
          body: init.body || null,
        });
        return buildMockOriginResponse(
          new URL(String(url)).pathname,
          init.body
        );
      },
    },
  };
}

/** @param {string} cookiePair */
function tamperCookieSignature(cookiePair) {
  const lastDot = cookiePair.lastIndexOf('.');
  assert.ok(lastDot > 0, 'Expected signed cookie with dot-separated signature');
  const tail = cookiePair.slice(lastDot + 1);
  const flipped = (tail[0] === 'a' ? 'b' : 'a') + tail.slice(1);
  return `${cookiePair.slice(0, lastDot + 1)}${flipped}`;
}

test('Cloudflare Worker enforces OTP login, signed cookies, CSRF, /internal block, and POST forwarding', async () => {
  /** @type {OriginCall[]} */
  const originCalls = [];
  const originState = { offline: false };
  const env = createMockWorkerEnv(originState, originCalls);

  // Unconfigured Worker returns 503
  const unconfigured = await worker.fetch(
    new Request('https://trigger.example.test/'),
    {}
  );
  assert.equal(unconfigured.status, 503);

  // Static login assets & /login & public PWA manifest
  const cssRes = await worker.fetch(
    new Request('https://trigger.example.test/auth/login.css'),
    env
  );
  assert.equal(cssRes.status, 200);
  const jsRes = await worker.fetch(
    new Request('https://trigger.example.test/auth/login.js'),
    env
  );
  assert.equal(jsRes.status, 200);
  const loginRes = await worker.fetch(
    new Request('https://trigger.example.test/login'),
    env
  );
  assert.equal(loginRes.status, 200);
  const manifestRes = await worker.fetch(
    new Request('https://trigger.example.test/manifest.webmanifest'),
    env
  );
  assert.equal(manifestRes.status, 200);

  // Unauthenticated / redirects to /login and /api/* returns 401
  const redir = await worker.fetch(
    new Request('https://trigger.example.test/'),
    env
  );
  assert.equal(redir.status, 302);
  const apiUnauth = await worker.fetch(
    new Request('https://trigger.example.test/api/status'),
    env
  );
  assert.equal(apiUnauth.status, 401);

  // Request OTP blocked without CSRF header, succeeds with it
  const noCsrfOtp = await worker.fetch(
    new Request('https://trigger.example.test/auth/request-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'owner@example.com' }),
    }),
    env
  );
  assert.equal(noCsrfOtp.status, 403);

  const okOtp = await worker.fetch(
    new Request('https://trigger.example.test/auth/request-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'trello-trigger',
        Origin: 'https://trigger.example.test',
      },
      body: JSON.stringify({ email: 'owner@example.com' }),
    }),
    env
  );
  assert.equal(okOtp.status, 200);

  // Verify wrong OTP fails, right OTP sets __Host-bt_session cookie
  const badVerify = await worker.fetch(
    new Request('https://trigger.example.test/auth/verify-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'trello-trigger',
      },
      body: JSON.stringify({ email: 'owner@example.com', code: '000000' }),
    }),
    env
  );
  assert.equal(badVerify.status, 401);

  const goodVerify = await worker.fetch(
    new Request('https://trigger.example.test/auth/verify-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'trello-trigger',
      },
      body: JSON.stringify({ email: 'owner@example.com', code: '123456' }),
    }),
    env
  );
  assert.equal(goodVerify.status, 200);
  const setCookie = goodVerify.headers.get('set-cookie') || '';
  assert.match(setCookie, /^__Host-bt_session=/);
  const cookiePair = setCookie.split(';')[0];

  // Tampered session signature is rejected with 401 and never forwarded
  const callsBeforeTamper = originCalls.length;
  const tamperedRes = await worker.fetch(
    new Request('https://trigger.example.test/api/status', {
      headers: { Cookie: tamperCookieSignature(cookiePair) },
    }),
    env
  );
  assert.equal(tamperedRes.status, 401);
  assert.equal(originCalls.length, callsBeforeTamper);

  // Signed-in /login redirects to /
  const signedLogin = await worker.fetch(
    new Request('https://trigger.example.test/login', {
      headers: { Cookie: cookiePair },
    }),
    env
  );
  assert.equal(signedLogin.status, 302);

  // Signed-in direct access to /internal/* blocked with 404
  const blockedInternal = await worker.fetch(
    new Request('https://trigger.example.test/internal/auth/verify-otp', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'X-Requested-With': 'trello-trigger',
      },
    }),
    env
  );
  assert.equal(blockedInternal.status, 404);

  // Signed-in POST forwards content-type + JSON body + x-authenticated-email
  const adminPost = await worker.fetch(
    new Request('https://trigger.example.test/api/admin/targets', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'Content-Type': 'application/json',
        'X-Requested-With': 'trello-trigger',
      },
      body: JSON.stringify({ id: 'project-alpha', action: 'enable' }),
    }),
    env
  );
  assert.equal(adminPost.status, 200);
  const lastCall = originCalls[originCalls.length - 1];
  assert.equal(lastCall.originToken, 'origin-secret-123');
  assert.equal(lastCall.authEmail, 'owner@example.com');
  assert.equal(lastCall.contentType, 'application/json');
  assert.match(String(lastCall.body), /project-alpha/);

  // Oversized POST body rejected with 413
  const bigPost = await worker.fetch(
    new Request('https://trigger.example.test/api/admin/targets', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'Content-Type': 'application/json',
        'X-Requested-With': 'trello-trigger',
      },
      body: 'x'.repeat(5000),
    }),
    env
  );
  assert.equal(bigPost.status, 413);

  // Offline origin returns 503 JSON for /api/* and 503 HTML offline page for /
  originState.offline = true;
  const offlineApi = await worker.fetch(
    new Request('https://trigger.example.test/api/status', {
      headers: { Cookie: cookiePair },
    }),
    env
  );
  assert.equal(offlineApi.status, 503);
  const offlineHtml = await worker.fetch(
    new Request('https://trigger.example.test/', {
      headers: { Cookie: cookiePair },
    }),
    env
  );
  assert.equal(offlineHtml.status, 503);

  // Logout clears session cookie
  const logout = await worker.fetch(
    new Request('https://trigger.example.test/auth/logout', {
      method: 'POST',
      headers: { 'X-Requested-With': 'trello-trigger' },
    }),
    env
  );
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);
});

test('service worker skips /api/ and non-GET requests while passing GET assets through', async () => {
  /** @type {Map<string, (event?: Record<string, unknown>) => void>} */
  const listeners = new Map();
  let skipped = false;
  let claimed = false;
  /** @type {string[]} */
  const fetchedUrls = [];

  const restorers = [
    setGlobalProp('self', {
      /** @param {string} name @param {(event?: Record<string, unknown>) => void} fn */
      addEventListener(name, fn) {
        listeners.set(name, fn);
      },
      skipWaiting() {
        skipped = true;
      },
      clients: {
        claim() {
          claimed = true;
          return Promise.resolve();
        },
      },
    }),
    setGlobalProp('fetch', async (/** @type {{ url: string }} */ req) => {
      fetchedUrls.push(req.url);
      return new Response('ok');
    }),
  ];

  try {
    const swModuleUrl = new URL('../public/sw.js', import.meta.url).href;
    await import(swModuleUrl);
    listeners.get('install')?.();
    assert.equal(skipped, true);

    /** @type {Promise<unknown> | null} */
    let waitPromise = null;
    listeners.get('activate')?.({
      /** @param {Promise<unknown>} p */
      waitUntil(p) {
        waitPromise = p;
      },
    });
    await waitPromise;
    assert.equal(claimed, true);

    let apiResponded = false;
    listeners.get('fetch')?.({
      request: {
        url: 'https://trigger.example.test/api/status',
        method: 'GET',
      },
      respondWith() {
        apiResponded = true;
      },
    });
    assert.equal(apiResponded, false);

    let postResponded = false;
    listeners.get('fetch')?.({
      request: {
        url: 'https://trigger.example.test/styles.css',
        method: 'POST',
      },
      respondWith() {
        postResponded = true;
      },
    });
    assert.equal(postResponded, false);

    /** @type {Promise<unknown> | null} */
    let assetPromise = null;
    listeners.get('fetch')?.({
      request: {
        url: 'https://trigger.example.test/styles.css',
        method: 'GET',
      },
      /** @param {Promise<unknown>} p */
      respondWith(p) {
        assetPromise = p;
      },
    });
    await assetPromise;
    assert.deepEqual(fetchedUrls, ['https://trigger.example.test/styles.css']);
  } finally {
    for (const restore of restorers.reverse()) {
      restore();
    }
  }
});

test('register-target.mjs registers and removes targets and src/index.mjs starts/reloads cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trello-app-'));
  const repoDir = path.join(tmpDir, 'demo-app');
  fs.mkdirSync(path.join(repoDir, 'public'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'public'), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, 'trello.json'),
    JSON.stringify({ board: 'https://trello.com/b/EXAMPLE1' })
  );
  fs.writeFileSync(
    path.join(repoDir, 'public', 'logo.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'
  );
  fs.writeFileSync(path.join(tmpDir, 'targets.json'), '[]\n');

  /** @type {NodeJS.ProcessEnv} */
  const isolatedEnv = {};

  try {
    const reg = await runRegister({
      args: parseRegisterArgs(['--project', repoDir]),
      rootDir: tmpDir,
      env: isolatedEnv,
      t3ClientFactory: () => ({
        async listProjectThreads() {
          return [{ threadId: 'thread-demo-1', title: 'Demo Coordinator' }];
        },
      }),
      signalServer: () => true,
    });
    assert.equal(reg.ok, true);
    assert.equal(reg.id, 'demo');
    assert.equal(reg.logoUrl, '/logos/demo.svg');

    // Start app server on an OS ephemeral port with isolated stub T3 client
    const stubT3Client = createT3Client({
      t3Bin: 't3',
      execFileImpl: async (_bin, args) => {
        const requestedThreadId = args[args.length - 1] || 'thread-demo-1';
        return {
          stdout: JSON.stringify({
            thread: {
              threadId: requestedThreadId,
              status: 'completed',
              latestRunId: `run-${requestedThreadId}`,
              pendingBackgroundTasks:
                requestedThreadId === 'thread-demo-2'
                  ? [{ id: 'bg-1' }, { id: 'bg-2' }]
                  : [],
            },
          }),
        };
      },
      readLeaseImpl: () => ({ live: false, runId: null, startedAt: null }),
    });
    const app = startApp({
      rootDir: tmpDir,
      env: { HOST: '127.0.0.1' },
      port: 0,
      t3Client: stubT3Client,
      registerSignals: false,
      logger: { log() {}, info() {}, error() {} },
    });
    /** @type {Array<() => void>} */
    const cancelWaits = [];
    /** @param {(event: { type: string, data?: { targets?: Array<{ id?: string, activeTaskCount?: number }> } }) => boolean} predicate @param {string} label */
    const waitForManagerEvent = (predicate, label) =>
      new Promise((resolve, reject) => {
        const cancel = () => {
          clearTimeout(timer);
          unsub();
        };
        const timer = setTimeout(() => {
          unsub();
          reject(new Error(`Timed out waiting for manager event: ${label}`));
        }, 2000);
        const unsub = app.manager.subscribe(
          (
            /** @type {{ type: string, data?: { targets?: Array<{ id?: string, activeTaskCount?: number }> } }} */ event
          ) => {
            if (predicate(event)) {
              cancel();
              resolve(undefined);
            }
          }
        );
        cancelWaits.push(cancel);
      });
    try {
      const startupDone = waitForManagerEvent(
        (event) => event.type === 'state',
        'startup state'
      );
      await new Promise((resolve) =>
        app.server.listening
          ? resolve(undefined)
          : app.server.once('listening', () => resolve(undefined))
      );
      await startupDone;
      const addr = app.server.address();
      assert.ok(typeof addr === 'object' && addr && addr.port > 0);
      assert.deepEqual(
        app.manager
          .getSnapshot()
          .targets.map((/** @type {{ id: string }} */ t) => t.id),
        ['demo']
      );

      // Mutate targets.json on disk and verify reloadFromDisk triggers inspection of thread-demo-2
      fs.writeFileSync(
        path.join(tmpDir, 'targets.json'),
        JSON.stringify([
          {
            id: 'reloaded-board',
            name: 'Reloaded Board',
            trelloUrl: 'https://trello.com/b/EXAMPLE2',
            projectPath: repoDir,
            threadId: 'thread-demo-2',
            everyMinutes: 58,
          },
        ])
      );
      const reloadedInspected = waitForManagerEvent((event) => {
        const target = event.data?.targets?.[0];
        return (
          event.type === 'state' &&
          target?.id === 'reloaded-board' &&
          target?.activeTaskCount === 2
        );
      }, 'reloaded-board inspection');
      app.reloadFromDisk();
      assert.deepEqual(
        app.config.targets.map((/** @type {{ id: string }} */ t) => t.id),
        ['reloaded-board']
      );
      assert.deepEqual(
        app.manager
          .getSnapshot()
          .targets.map((/** @type {{ id: string }} */ t) => t.id),
        ['reloaded-board']
      );
      await reloadedInspected;
      assert.equal(app.manager.getSnapshot().targets[0]?.activeTaskCount, 2);
    } finally {
      for (const cancel of cancelWaits) cancel();
      app.manager.stop();
      await new Promise((resolve) =>
        app.server.close(() => resolve(undefined))
      );
    }

    // Restore demo entry and verify removal + noop
    fs.writeFileSync(
      path.join(tmpDir, 'targets.json'),
      JSON.stringify([
        {
          id: 'demo',
          name: 'Demo',
          trelloUrl: 'https://trello.com/b/EXAMPLE1',
          projectPath: repoDir,
          threadId: 'thread-demo-1',
          everyMinutes: 58,
        },
      ])
    );
    const rem = await runRegister({
      args: parseRegisterArgs(['--remove', '--id', 'demo']),
      rootDir: tmpDir,
      env: isolatedEnv,
      signalServer: () => false,
    });
    assert.equal(rem.action, 'removed');

    const noop = await runRegister({
      args: parseRegisterArgs(['--remove', '--id', 'demo']),
      rootDir: tmpDir,
      env: isolatedEnv,
      signalServer: () => false,
    });
    assert.equal(noop.action, 'noop');

    // CLI wrapper prints human-readable noop, help, and rejects missing flag value cleanly
    /** @type {string[]} */
    const cliLines = [];
    const noopCode = await runRegisterCli(['--remove', '--id', 'demo'], {
      rootDir: tmpDir,
      env: isolatedEnv,
      log: (line) => cliLines.push(line),
    });
    assert.equal(noopCode, 0);
    assert.equal(cliLines[0], 'Target "demo" was not registered.');
    const helpCode = await runRegisterCli(['--help'], {
      rootDir: tmpDir,
      env: isolatedEnv,
      log: (line) => cliLines.push(line),
    });
    assert.equal(helpCode, 0);
    await assert.rejects(
      () =>
        runRegisterCli(['--project'], { rootDir: tmpDir, env: isolatedEnv }),
      /Missing value for --project/
    );

    // Symlinked entrypoint matches isDirectExecution
    const realEntry = path.join(tmpDir, 'entry.mjs');
    const linkEntry = path.join(tmpDir, 'entry-link.mjs');
    fs.writeFileSync(realEntry, '// entry\n');
    fs.symlinkSync(realEntry, linkEntry);
    assert.equal(isDirectExecution(`file://${realEntry}`, linkEntry), true);

    // T3 client inspectTarget, listProjectThreads, triggerTarget
    /** @type {string[][]} */
    const calls = [];
    const client = createT3Client({
      t3Bin: 't3',
      execFileImpl: async (_bin, args) => {
        calls.push(args);
        if (args[1] === 'show') {
          return {
            stdout: JSON.stringify({
              thread: {
                threadId: 't-1',
                status: 'completed',
                latestRunId: 'r-1',
              },
            }),
          };
        }
        if (args[1] === 'list') {
          return {
            stdout: JSON.stringify([{ threadId: 't-1', title: 'Demo' }]),
          };
        }
        return { stdout: '' };
      },
      readLeaseImpl: () => ({ live: false, runId: null, startedAt: null }),
    });
    const inspected = await client.inspectTarget({
      id: 'demo',
      threadId: 't-1',
      projectPath: repoDir,
      everyMinutes: 58,
    });
    assert.equal(inspected.busy, false);
    const listed = await client.listProjectThreads(repoDir);
    assert.equal(listed.length, 1);
    await client.triggerTarget({
      id: 'demo',
      threadId: 't-1',
      prompt: 'run',
    });
    assert.equal(calls.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
