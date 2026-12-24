import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_MANUAL_PROMPT } from '../src/config.mjs';
import { createNotifier } from '../src/notify.mjs';
import { ConflictError, createCoordinatorManager } from '../src/state.mjs';
import { readCoordinatorLease, summarizeThreadState } from '../src/t3.mjs';
import { asRecord } from '../src/untrusted.mjs';

function makeTargets() {
  return [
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
    {
      id: 'project-beta',
      name: 'Project Beta',
      description: 'Project Beta board',
      trelloUrl: 'https://trello.com/b/EXAMPLE2',
      projectPath: '/tmp/project-beta',
      threadId: 'thread-beta',
      everyMinutes: 58,
      prompt: DEFAULT_MANUAL_PROMPT,
    },
  ];
}

test('manual trigger prompt explicitly keeps recurring timer disabled', () => {
  assert.match(DEFAULT_MANUAL_PROMPT, /enabled:\s*false/i);
  assert.match(DEFAULT_MANUAL_PROMPT, /do NOT enable/i);
});

test('summarizeThreadState detects active delegated work and lease even when thread is idle', () => {
  const idleWithWorker = summarizeThreadState(
    {
      status: 'completed',
      latestRunId: 'run-2',
      pendingBackgroundTasks: [{ id: 'bg-1' }],
      pullRequests: [{ watching: false }],
      blockedOnThreadWait: false,
      waitingForInput: false,
    },
    { live: false, runId: null, startedAt: null }
  );
  assert.equal(idleWithWorker.busy, true);
  assert.equal(idleWithWorker.pendingTaskCount, 1);

  const idleWithWatchedPr = summarizeThreadState(
    {
      status: 'completed',
      latestRunId: 'run-2',
      pendingBackgroundTasks: [],
      pullRequests: [{ watching: true }],
      blockedOnThreadWait: false,
      waitingForInput: false,
    },
    { live: false, runId: null, startedAt: null }
  );
  assert.equal(idleWithWatchedPr.busy, true);
  assert.equal(idleWithWatchedPr.watchedPrCount, 1);

  const idleWithLease = summarizeThreadState(
    {
      status: 'completed',
      latestRunId: 'run-2',
      pendingBackgroundTasks: [],
      pullRequests: [],
      blockedOnThreadWait: false,
      waitingForInput: false,
    },
    { live: true, runId: 'abc', startedAt: '2026-12-20T18:00:00.000Z' }
  );
  assert.equal(idleWithLease.busy, true);
  assert.equal(idleWithLease.leaseLive, true);
});

test('readCoordinatorLease respects 2x everyMinutes TTL', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trello-lease-'));
  const leaseDir = path.join(tmpDir, '.git', 'trello-coordinator');
  fs.mkdirSync(leaseDir, { recursive: true });
  const startMs = Date.parse('2026-12-20T18:00:00.000Z');
  fs.writeFileSync(
    path.join(leaseDir, 'lease'),
    JSON.stringify({ runId: 'r1', startedAt: '2026-12-20T18:00:00.000Z' })
  );

  // 10 minutes later -> live (TTL is 116m)
  const fresh = readCoordinatorLease(tmpDir, 58, startMs + 10 * 60 * 1000);
  assert.equal(fresh.live, true);
  assert.equal(fresh.runId, 'r1');

  // 120 minutes later -> expired
  const expired = readCoordinatorLease(tmpDir, 58, startMs + 120 * 60 * 1000);
  assert.equal(expired.live, false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('manager handles multi-turn delegated run, debounces completion, notifies once, and enforces cooldown', async () => {
  let clock = Date.parse('2026-12-20T18:00:00.000Z');
  const targets = makeTargets();
  /** @type {Record<string, ReturnType<typeof summarizeThreadState>>} */
  const stateByTarget = {
    'project-alpha': {
      status: 'completed',
      latestRunId: 'run-1',
      updatedAt: '2026-12-20T17:00:00.000Z',
      threadRunning: false,
      pendingTaskCount: 0,
      watchedPrCount: 0,
      blockedOnThreadWait: false,
      waitingForInput: false,
      leaseLive: false,
      leaseStartedAt: null,
      busy: false,
    },
    'project-beta': {
      status: 'completed',
      latestRunId: 'beta-1',
      updatedAt: '2026-12-20T17:00:00.000Z',
      threadRunning: false,
      pendingTaskCount: 0,
      watchedPrCount: 0,
      blockedOnThreadWait: false,
      waitingForInput: false,
      leaseLive: false,
      leaseStartedAt: null,
      busy: false,
    },
  };

  let triggeredCount = 0;
  /** @type {Array<{ target: { id: string } }>} */
  const notifications = [];

  const t3Client = {
    /** @param {{ id: string }} target */
    async inspectTarget(target) {
      return { ...stateByTarget[target.id] };
    },
    /** @param {{ id: string }} target */
    async triggerTarget(target) {
      triggeredCount += 1;
      assert.equal(target.id, 'project-alpha');
    },
  };

  const notifier = {
    enabled: true,
    /** @param {{ target: { id: string } }} payload */
    async notifyFinished(payload) {
      notifications.push(payload);
      return { sent: true };
    },
  };

  const manager = createCoordinatorManager({
    targets,
    t3Client,
    notifier,
    ownerName: 'Alex',
    settlePolls: 2,
    cooldownMs: 60000,
    now: () => clock,
    logger: { info() {}, error() {} },
  });

  // Trigger Project Alpha
  const started = await manager.trigger('project-alpha', {
    requestedBy: 'colleague@example.com',
  });
  assert.equal(started.phase, 'starting');
  assert.equal(triggeredCount, 1);

  // Double-click must be rejected with 409 Conflict
  await assert.rejects(
    () => manager.trigger('project-alpha'),
    (err) => err instanceof ConflictError && err.statusCode === 409
  );

  // Removing a busy target via reloadTargets must fail with 409 Conflict
  assert.throws(
    () => manager.reloadTargets([targets[1]]),
    (err) => err instanceof ConflictError && err.statusCode === 409
  );

  // Coordinator starts checking board
  clock += 5000;
  stateByTarget['project-alpha'].status = 'running';
  stateByTarget['project-alpha'].latestRunId = 'run-2';
  stateByTarget['project-alpha'].threadRunning = true;
  stateByTarget['project-alpha'].leaseLive = true;
  stateByTarget['project-alpha'].busy = true;
  await manager.pollAll({ onlyIds: ['project-alpha'] });
  assert.equal(manager.getSnapshot().targets[0].phase, 'checking');

  // Coordinator spawns a builder worker and finishes Turn 1 (thread idle, worker active!)
  clock += 15000;
  stateByTarget['project-alpha'].status = 'completed';
  stateByTarget['project-alpha'].threadRunning = false;
  stateByTarget['project-alpha'].pendingTaskCount = 1;
  stateByTarget['project-alpha'].busy = true;
  await manager.pollAll({ onlyIds: ['project-alpha'] });
  assert.equal(manager.getSnapshot().targets[0].phase, 'working');
  assert.equal(notifications.length, 0);

  // Worker completes & lease clears -> first settle poll still waits
  clock += 30000;
  stateByTarget['project-alpha'].pendingTaskCount = 0;
  stateByTarget['project-alpha'].leaseLive = false;
  stateByTarget['project-alpha'].busy = false;
  await manager.pollAll({ onlyIds: ['project-alpha'] });
  assert.equal(manager.getSnapshot().targets[0].phase, 'working');
  assert.equal(notifications.length, 0);

  // Second settle poll -> finished & sends exactly 1 email notification!
  clock += 5000;
  await manager.pollAll({ onlyIds: ['project-alpha'] });
  const finishedAlpha = manager.getSnapshot().targets[0];
  assert.equal(finishedAlpha.phase, 'idle');
  assert.equal(finishedAlpha.lastOutcome, 'completed');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].target.id, 'project-alpha');

  // Immediate re-trigger blocked by 60s cooldown
  await assert.rejects(
    () => manager.trigger('project-alpha'),
    (err) => err instanceof ConflictError && /wait \d+s/i.test(err.message)
  );

  // External background wake locks UI without emailing colleagues
  clock += 70000;
  stateByTarget['project-alpha'].status = 'running';
  stateByTarget['project-alpha'].threadRunning = true;
  stateByTarget['project-alpha'].busy = true;
  await manager.pollAll();
  assert.equal(manager.getSnapshot().targets[0].phase, 'checking');

  stateByTarget['project-alpha'].status = 'completed';
  stateByTarget['project-alpha'].threadRunning = false;
  stateByTarget['project-alpha'].busy = false;
  await manager.pollAll({ onlyIds: ['project-alpha'] });
  await manager.pollAll({ onlyIds: ['project-alpha'] });
  assert.equal(manager.getSnapshot().targets[0].phase, 'idle');
  assert.equal(notifications.length, 1); // still only 1 email!

  // Now that Project Alpha is idle, hot-reloading without it succeeds cleanly
  const reloaded = manager.reloadTargets([targets[1]]);
  assert.deepEqual(
    reloaded.targets.map((t) => t.id),
    ['project-beta']
  );

  manager.stop();
});

test('notifier sends Resend email with Trello board link and masks setup info', async () => {
  /** @type {Array<{ url: string, body: Record<string, unknown> }>} */
  const sentRequests = [];
  const notifier = createNotifier({
    ownerName: 'Alex',
    email: {
      enabled: true,
      provider: 'resend',
      to: ['colleague@example.com'],
      from: 'Board Check <noreply@example.com>',
      resendApiKey: 're_test_123',
      smtp: {},
    },
    fetchImpl: async (url, init) => {
      sentRequests.push({
        url,
        body: asRecord(JSON.parse(String(init?.body))),
      });
      return { ok: true, status: 200, text: async () => '{"id":"1"}' };
    },
    logger: { error() {} },
  });

  const info = notifier.getSetupInfo();
  assert.equal(info.enabled, true);
  assert.deepEqual(info.recipientsMasked, ['co***@example.com']);

  const res = await notifier.notifyFinished({
    target: makeTargets()[0],
    durationMs: 74000,
    outcome: 'completed',
  });
  assert.equal(res.sent, true);
  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].url, 'https://api.resend.com/emails');
  assert.match(String(sentRequests[0].body.subject), /Project Alpha finished/);
  assert.match(
    String(sentRequests[0].body.html),
    /https:\/\/trello\.com\/b\/EXAMPLE1/
  );
});
