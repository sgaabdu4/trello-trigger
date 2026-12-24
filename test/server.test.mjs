import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCfAccessVerifier } from '../src/auth.mjs';
import { DEFAULT_MANUAL_PROMPT } from '../src/config.mjs';
import { createNotifier } from '../src/notify.mjs';
import { createAppServer } from '../src/server.mjs';
import { createCoordinatorManager } from '../src/state.mjs';
import { asRecord } from '../src/untrusted.mjs';
import { idsIn, listen } from './helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

/** @param {string | Buffer} buf */
function base64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/** @param {Record<string, unknown>} payload @param {crypto.KeyObject} privateKey @param {string} [kid] */
function signTestJwt(payload, privateKey, kid = 'key-1') {
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const input = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(input), privateKey);
  return `${input}.${base64Url(sig)}`;
}

/** @param {string} file */
function savedIds(file) {
  return idsIn(JSON.parse(fs.readFileSync(file, 'utf8')));
}

test('UI and Worker login assets contain zero gradients and zero inline style attrs (strict CSP)', () => {
  for (const filename of [
    'index.html',
    'styles.css',
    'ui/tokens.css',
    'app.js',
    'icon.svg',
  ]) {
    const content = fs.readFileSync(path.join(publicDir, filename), 'utf8');
    assert.doesNotMatch(
      content,
      /(linear|radial|conic)-gradient\s*\(|<linearGradient|<radialGradient/i,
      `Found forbidden gradient in public/${filename}`
    );
    if (filename === 'index.html' || filename === 'app.js') {
      assert.doesNotMatch(
        content,
        /\bstyle\s*=/i,
        `Found inline style attribute blocked by CSP style-src 'self' in public/${filename}`
      );
    }
  }
  const stylesCss = fs.readFileSync(path.join(publicDir, 'styles.css'), 'utf8');
  const reducedMatch = stylesCss.match(
    /@media \(prefers-reduced-motion: reduce\)\s*\{([^{]+)\{([^}]+)\}\s*\}/
  );
  assert.ok(reducedMatch, 'Expected reduced-motion media query rule');
  const reducedSelectors = new Set(
    reducedMatch[1]
      .split(',')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  );
  const reducedBody = reducedMatch[2];
  assert.match(reducedBody, /animation-duration:\s*1ms\s*;/);
  assert.match(reducedBody, /animation-iteration-count:\s*1\s*;/);
  assert.match(reducedBody, /transition-duration:\s*1ms\s*;/);
  for (const requiredSelector of [
    '.timer-colon',
    '.orbital-spinner',
    '.orbital-spinner circle.arc',
    '.flow-node[data-state="active"]',
    '.flow-steps[data-tone="working"] .flow-node[data-state="active"]',
    '.flow-segment[data-state="active"] .flow-segment-fill',
    '.status-pill[data-tone="working"] .status-dot',
    '.conn-inline[data-state="reconnecting"] .conn-dot',
  ]) {
    assert.ok(
      reducedSelectors.has(requiredSelector),
      `Expected reduced-motion selector list to include exact selector ${requiredSelector}`
    );
  }
  const workerAssets = fs.readFileSync(
    path.join(rootDir, 'worker', 'login-assets.mjs'),
    'utf8'
  );
  assert.doesNotMatch(
    workerAssets,
    /(linear|radial|conic)-gradient\s*\(|<linearGradient|<radialGradient/i,
    'Found forbidden gradient in worker/login-assets.mjs'
  );
  assert.doesNotMatch(
    workerAssets,
    /\bstyle\s*=/i,
    'Found inline style attribute blocked by CSP in worker/login-assets.mjs'
  );
});

test('Cloudflare Access verifier enforces RS256 JWT signature, aud, iss, exp, and email allowlist', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const jwk = {
    ...publicKey.export({ format: 'jwk' }),
    kid: 'key-1',
    use: 'sig',
    alg: 'RS256',
  };

  const fixedNowMs = Date.parse('2026-12-20T18:00:00.000Z');
  const verifier = createCfAccessVerifier({
    teamDomain: 'example-team.cloudflareaccess.com',
    aud: 'aud-123',
    allowedEmails: ['colleague@example.com'],
    now: () => fixedNowMs,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ keys: [jwk] }),
    }),
  });

  const nowSec = Math.floor(fixedNowMs / 1000);
  const validJwt = signTestJwt(
    {
      iss: 'https://example-team.cloudflareaccess.com',
      aud: ['aud-123'],
      email: 'colleague@example.com',
      exp: nowSec + 300,
    },
    privateKey
  );

  // Valid token passes
  const ok = await verifier.verifyRequest(
    { headers: { 'cf-access-jwt-assertion': validJwt } },
    { requireCfAccess: true }
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.email, 'colleague@example.com');

  // Missing token fails with 401
  const missing = await verifier.verifyRequest(
    { headers: {} },
    { requireCfAccess: true }
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.statusCode, 401);

  // Disallowed email fails with 403 even with valid signature
  const otherUserJwt = signTestJwt(
    {
      iss: 'https://example-team.cloudflareaccess.com',
      aud: ['aud-123'],
      email: 'intruder@example.com',
      exp: nowSec + 300,
    },
    privateKey
  );
  const forbidden = await verifier.verifyRequest(
    { headers: { 'cf-access-jwt-assertion': otherUserJwt } },
    { requireCfAccess: true }
  );
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.statusCode, 403);

  // Wrong audience fails with 401
  const badAudJwt = signTestJwt(
    {
      iss: 'https://example-team.cloudflareaccess.com',
      aud: ['other-app'],
      email: 'colleague@example.com',
      exp: nowSec + 300,
    },
    privateKey
  );
  const badAud = await verifier.verifyRequest(
    { headers: { 'cf-access-jwt-assertion': badAudJwt } },
    { requireCfAccess: true }
  );
  assert.equal(badAud.ok, false);
  assert.equal(badAud.statusCode, 401);
});

test('HTTP server enforces CSRF, CF Access, rejects unknown targets, and hides internal IDs', async () => {
  const targets = [
    {
      id: 'project-alpha',
      name: 'Project Alpha',
      description: 'Project Alpha board',
      trelloUrl: 'https://trello.com/b/EXAMPLE1',
      projectPath: '/Users/secret/project-alpha',
      threadId: 'secret-thread-id-999',
      everyMinutes: 58,
      prompt: DEFAULT_MANUAL_PROMPT,
    },
  ];
  const t3Client = {
    async inspectTarget() {
      return {
        status: 'completed',
        latestRunId: 'run-1',
        updatedAt: '2026-12-20T18:00:00.000Z',
        threadRunning: false,
        pendingTaskCount: 0,
        watchedPrCount: 0,
        blockedOnThreadWait: false,
        waitingForInput: false,
        leaseLive: false,
        leaseStartedAt: null,
        busy: false,
      };
    },
    async triggerTarget() {},
  };

  const config = {
    targetsFile: '/tmp/test-targets.json',
    requireCfAccess: true,
    cfAccessTeamDomain: '',
    cfAccessAud: '',
    allowedEmails: ['colleague@example.com'],
    adminEmails: [],
    ownerName: 'Alex',
    targets,
  };
  const notifier = createNotifier({ email: { enabled: false } });
  const manager = createCoordinatorManager({
    targets,
    t3Client,
    notifier,
    ownerName: 'Alex',
    logger: { info() {}, error() {} },
  });
  const server = createAppServer({
    config,
    manager,
    notifier,
    publicDir,
    logger: { info() {}, error() {} },
  });

  const baseUrl = await listen(server);

  try {
    // /healthz works without auth
    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);

    // /api/status without CF Access header -> 401
    const unauth = await fetch(`${baseUrl}/api/status`);
    assert.equal(unauth.status, 401);

    // /api/status with wrong email -> 403
    const wrongUser = await fetch(`${baseUrl}/api/status`, {
      headers: { 'cf-access-authenticated-user-email': 'stranger@example.com' },
    });
    assert.equal(wrongUser.status, 403);

    // /api/status with allowed email -> 200 and never leaks threadId or projectPath
    const statusRes = await fetch(`${baseUrl}/api/status`, {
      headers: {
        'cf-access-authenticated-user-email': 'colleague@example.com',
      },
    });
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.doesNotMatch(statusText, /secret-thread-id-999/);
    assert.doesNotMatch(statusText, /\/Users\/secret\/project-alpha/);
    assert.equal(statusRes.headers.get('x-frame-options'), 'DENY');
    const statusJson = asRecord(JSON.parse(statusText));
    assert.equal(statusJson.isAdmin, false);
    assert.equal(statusJson.ownerName, 'Alex');

    // POST without CSRF header -> 403
    const noCsrf = await fetch(`${baseUrl}/api/targets/project-alpha/start`, {
      method: 'POST',
      headers: {
        'cf-access-authenticated-user-email': 'colleague@example.com',
      },
    });
    assert.equal(noCsrf.status, 403);

    // POST to unknown target -> 404
    const unknown = await fetch(`${baseUrl}/api/targets/other/start`, {
      method: 'POST',
      headers: {
        'cf-access-authenticated-user-email': 'colleague@example.com',
        'x-requested-with': 'trello-trigger',
      },
    });
    assert.equal(unknown.status, 404);

    // Valid POST starts target -> 202
    const okStart = await fetch(`${baseUrl}/api/targets/project-alpha/start`, {
      method: 'POST',
      headers: {
        'cf-access-authenticated-user-email': 'colleague@example.com',
        'x-requested-with': 'trello-trigger',
      },
    });
    assert.equal(okStart.status, 202);
  } finally {
    manager.stop();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Owner-only /api/admin routes block non-admins, require CSRF, hot-reload boards, and protect busy targets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trello-admin-'));
  const targetsFile = path.join(tmpDir, 'targets.json');
  const initialTargets = [
    {
      id: 'project-alpha',
      name: 'Project Alpha',
      description: 'Project Alpha board',
      trelloUrl: 'https://trello.com/b/EXAMPLE1',
      projectPath: path.join(tmpDir, 'project-alpha'),
      threadId: 'thread-alpha',
      everyMinutes: 58,
      prompt: DEFAULT_MANUAL_PROMPT,
    },
  ];
  fs.writeFileSync(targetsFile, JSON.stringify(initialTargets, null, 2));

  const discoveredCatalog = [
    {
      id: 'project-alpha',
      name: 'Project Alpha',
      trelloUrl: 'https://trello.com/b/EXAMPLE1',
      projectPath: path.join(tmpDir, 'project-alpha'),
      threadId: 'thread-alpha',
      threadTitle: 'Alpha Coordinator',
      everyMinutes: 58,
      logoUrl: null,
      logoSourcePath: null,
      enabled: true,
      ready: true,
    },
    {
      id: 'project-beta',
      name: 'Project Beta',
      trelloUrl: 'https://trello.com/b/EXAMPLE2',
      projectPath: path.join(tmpDir, 'project-beta'),
      threadId: 'thread-beta',
      threadTitle: 'Beta Coordinator',
      everyMinutes: 58,
      logoUrl: null,
      logoSourcePath: null,
      enabled: false,
      ready: true,
    },
  ];

  const t3Client = {
    async inspectTarget() {
      return {
        status: 'completed',
        latestRunId: 'run-1',
        updatedAt: '2026-12-20T18:00:00.000Z',
        threadRunning: false,
        pendingTaskCount: 0,
        watchedPrCount: 0,
        blockedOnThreadWait: false,
        waitingForInput: false,
        leaseLive: false,
        leaseStartedAt: null,
        busy: false,
      };
    },
    async triggerTarget() {},
  };

  const config = {
    requireOriginToken: true,
    originSharedSecret: 'test-origin-secret',
    requireCfAccess: false,
    allowedEmails: ['owner@example.com', 'colleague@example.com'],
    adminEmails: ['owner@example.com'],
    ownerName: 'Alex',
    targetsFile,
    scanDirs: [tmpDir],
    targets: initialTargets,
  };
  const notifier = createNotifier({ email: { enabled: false } });
  const manager = createCoordinatorManager({
    targets: initialTargets,
    t3Client,
    notifier,
    ownerName: 'Alex',
    logger: { info() {}, error() {} },
  });
  const server = createAppServer({
    config,
    manager,
    notifier,
    publicDir,
    t3Client,
    discoverBoardsImpl: async ({ existingTargets }) => {
      const enabledIds = new Set(existingTargets.map((t) => t.id));
      return discoveredCatalog.map((b) => ({
        ...b,
        enabled: enabledIds.has(b.id),
      }));
    },
    logger: { info() {}, error() {} },
  });

  const baseUrl = await listen(server);

  const workerHeaders = (/** @type {string} */ email) => ({
    'x-origin-token': 'test-origin-secret',
    'x-authenticated-email': email,
  });

  try {
    // Missing x-authenticated-email via Worker on API route -> 401
    const noEmail = await fetch(`${baseUrl}/api/status`, {
      headers: { 'x-origin-token': 'test-origin-secret' },
    });
    assert.equal(noEmail.status, 401);

    // Colleague sees isAdmin=false and gets 403 on admin routes
    const colleagueStatusRes = await fetch(`${baseUrl}/api/status`, {
      headers: workerHeaders('colleague@example.com'),
    });
    const colleagueStatus = asRecord(await colleagueStatusRes.json());
    assert.equal(colleagueStatus.isAdmin, false);

    const colleagueDiscover = await fetch(`${baseUrl}/api/admin/discover`, {
      headers: workerHeaders('colleague@example.com'),
    });
    assert.equal(colleagueDiscover.status, 403);

    const colleagueToggle = await fetch(`${baseUrl}/api/admin/targets`, {
      method: 'POST',
      headers: {
        ...workerHeaders('colleague@example.com'),
        'content-type': 'application/json',
        'x-requested-with': 'trello-trigger',
      },
      body: JSON.stringify({ id: 'project-beta', action: 'enable' }),
    });
    assert.equal(colleagueToggle.status, 403);

    // Owner sees isAdmin=true and discovers boards (without leaking projectPath/threadId)
    const ownerStatusRes = await fetch(`${baseUrl}/api/status`, {
      headers: workerHeaders('owner@example.com'),
    });
    const ownerStatus = asRecord(await ownerStatusRes.json());
    assert.equal(ownerStatus.isAdmin, true);

    const discoverRes = await fetch(`${baseUrl}/api/admin/discover`, {
      headers: workerHeaders('owner@example.com'),
    });
    assert.equal(discoverRes.status, 200);
    const discoverText = await discoverRes.text();
    assert.doesNotMatch(discoverText, /thread-beta/);
    assert.doesNotMatch(
      discoverText,
      new RegExp(tmpDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    );
    const discoverJson = asRecord(JSON.parse(discoverText));
    assert.equal(idsIn(discoverJson.boards).length, 2);

    // Missing CSRF header on admin POST -> 403
    const missingCsrf = await fetch(`${baseUrl}/api/admin/targets`, {
      method: 'POST',
      headers: {
        ...workerHeaders('owner@example.com'),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ id: 'project-beta', action: 'enable' }),
    });
    assert.equal(missingCsrf.status, 403);

    // Enable project-beta -> 200 & persists to targets.json
    const enableRes = await fetch(`${baseUrl}/api/admin/targets`, {
      method: 'POST',
      headers: {
        ...workerHeaders('owner@example.com'),
        'content-type': 'application/json',
        'x-requested-with': 'trello-trigger',
      },
      body: JSON.stringify({ id: 'project-beta', action: 'enable' }),
    });
    assert.equal(enableRes.status, 200);
    const enableBody = asRecord(await enableRes.json());
    assert.deepEqual(idsIn(asRecord(enableBody.snapshot).targets), [
      'project-alpha',
      'project-beta',
    ]);
    const savedOnDisk = savedIds(targetsFile);
    assert.equal(savedOnDisk.length, 2);

    // Start project-alpha, then attempt to disable it -> 409 AND targets.json unchanged on disk!
    const startAlpha = await fetch(
      `${baseUrl}/api/targets/project-alpha/start`,
      {
        method: 'POST',
        headers: {
          ...workerHeaders('owner@example.com'),
          'x-requested-with': 'trello-trigger',
        },
      }
    );
    assert.equal(startAlpha.status, 202);

    const disableBusy = await fetch(`${baseUrl}/api/admin/targets`, {
      method: 'POST',
      headers: {
        ...workerHeaders('owner@example.com'),
        'content-type': 'application/json',
        'x-requested-with': 'trello-trigger',
      },
      body: JSON.stringify({ id: 'project-alpha', action: 'disable' }),
    });
    assert.equal(disableBusy.status, 409);
    const diskStillHasBoth = savedIds(targetsFile);
    assert.equal(diskStillHasBoth.length, 2);

    // Disable idle project-beta -> 200
    const disableIdle = await fetch(`${baseUrl}/api/admin/targets`, {
      method: 'POST',
      headers: {
        ...workerHeaders('owner@example.com'),
        'content-type': 'application/json',
        'x-requested-with': 'trello-trigger',
      },
      body: JSON.stringify({ id: 'project-beta', action: 'disable' }),
    });
    assert.equal(disableIdle.status, 200);
    const diskAfterDisable = savedIds(targetsFile);
    assert.deepEqual(diskAfterDisable, ['project-alpha']);
  } finally {
    manager.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
