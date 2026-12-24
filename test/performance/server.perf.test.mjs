import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MANUAL_PROMPT } from '../../src/config.mjs';
import { createNotifier } from '../../src/notify.mjs';
import { createAppServer } from '../../src/server.mjs';
import { createCoordinatorManager } from '../../src/state.mjs';
import { asRecord } from '../../src/untrusted.mjs';
import { idsIn } from '../helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '..', '..', 'public');

/** @param {number[]} values */
function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.95) - 1] ?? 0;
}

test('SSR index and /api/status meet p95 latency budget under 50ms', async () => {
  const targets = [
    {
      id: 'project-alpha',
      name: 'Project Alpha',
      description: 'Project Alpha board',
      trelloUrl: 'https://trello.com/b/EXAMPLE1',
      projectPath: '/tmp/project-alpha',
      threadId: 'thread-alpha',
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
    targetsFile: '/tmp/perf-targets.json',
    requireOriginToken: true,
    originSharedSecret: 'perf-test-secret',
    requireCfAccess: false,
    allowedEmails: ['owner@example.com'],
    adminEmails: ['owner@example.com'],
    ownerName: 'Alex',
    targets,
  };
  const notifier = createNotifier({ email: { enabled: false } });
  const manager = createCoordinatorManager({
    targets,
    t3Client,
    notifier,
    logger: { info() {}, error() {} },
  });
  const server = createAppServer({
    config,
    manager,
    notifier,
    publicDir,
    t3Client,
    logger: { info() {}, error() {} },
  });

  await new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(undefined))
  );
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  const headers = {
    'x-origin-token': 'perf-test-secret',
    'x-authenticated-email': 'owner@example.com',
  };

  try {
    await manager.pollAll();
    const primerRes = await fetch(`${baseUrl}/`, { headers });
    assert.equal(primerRes.status, 200);
    const primerHtml = await primerRes.text();
    const tokensLinkMatch = primerHtml.match(
      /href="(\/ui\/tokens\.css\?v=\d+)"/
    );
    assert.ok(tokensLinkMatch, 'Expected linked /ui/tokens.css stylesheet');
    const tokensRes = await fetch(`${baseUrl}${tokensLinkMatch[1]}`, {
      headers,
    });
    assert.equal(tokensRes.status, 200);
    assert.match(tokensRes.headers.get('content-type') || '', /text\/css/);
    const tokensCss = await tokensRes.text();
    assert.match(tokensCss, /--bg:\s*#f8f7f4/i);
    assert.doesNotMatch(primerHtml, /"__BOOT_STATE__"/);
    const bootMatch = primerHtml.match(
      /<script id="boot-state" type="application\/json">([^<]+)<\/script>/
    );
    assert.ok(
      bootMatch,
      'Expected embedded boot-state JSON script in SSR HTML'
    );
    const bootData = asRecord(JSON.parse(bootMatch[1]));
    assert.equal(idsIn(bootData.targets)[0], 'project-alpha');

    const iterations = 40;
    /** @type {number[]} */
    const indexSamplesMs = [];
    /** @type {number[]} */
    const statusSamplesMs = [];
    for (let i = 0; i < iterations; i += 1) {
      const tIndex = performance.now();
      const indexRes = await fetch(`${baseUrl}/`, { headers });
      assert.equal(indexRes.status, 200);
      await indexRes.text();
      indexSamplesMs.push(performance.now() - tIndex);

      const tStatus = performance.now();
      const statusRes = await fetch(`${baseUrl}/api/status`, { headers });
      assert.equal(statusRes.status, 200);
      await statusRes.json();
      statusSamplesMs.push(performance.now() - tStatus);
    }

    const indexP95 = percentile95(indexSamplesMs);
    const statusP95 = percentile95(statusSamplesMs);
    assert.ok(
      indexP95 < 50,
      `Expected p95 SSR index < 50ms, got ${indexP95.toFixed(2)}ms`
    );
    assert.ok(
      statusP95 < 50,
      `Expected p95 /api/status < 50ms, got ${statusP95.toFixed(2)}ms`
    );
  } finally {
    manager.stop();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});
