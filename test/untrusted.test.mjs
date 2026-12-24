import assert from 'node:assert/strict';
import test from 'node:test';
import { createNotifier } from '../src/notify.mjs';
import { createT3Client } from '../src/t3.mjs';
import { asRecord, errorText } from '../src/untrusted.mjs';

test('asRecord gives fields only for objects', () => {
  assert.deepEqual(asRecord({ email: 'a@example.com' }), {
    email: 'a@example.com',
  });
  for (const value of [null, undefined, 7, true]) {
    assert.deepEqual(asRecord(value), {});
  }
});

test('errorText reads a message, or the thrown value itself', () => {
  assert.equal(errorText(new Error('Offline.')), 'Offline.');
  assert.equal(
    errorText({ message: 'From another realm.' }),
    'From another realm.'
  );
  assert.equal(errorText('plain text'), 'plain text');
  assert.equal(errorText(null), 'null');
});

test('the T3 client drops empty thread entries and refuses a run without a prompt', async () => {
  /** @type {string[][]} */
  const calls = [];
  const client = createT3Client({
    t3Bin: 't3',
    execFileImpl: async (_file, args) => {
      calls.push(args);
      return { stdout: '{"threads":[null,{"threadId":"thread-1"}]}' };
    },
  });
  assert.deepEqual(await client.listProjectThreads('/project'), [
    { threadId: 'thread-1' },
  ]);
  await assert.rejects(
    () => client.triggerTarget({ id: 'alpha', threadId: 'thread-1' }),
    /prompt is missing/
  );
  assert.equal(calls.length, 1);
});

test('an SMTP setup without a sender is refused before anything is sent', async () => {
  const notifier = createNotifier({
    email: {
      enabled: true,
      provider: 'smtp',
      to: ['colleague@example.com'],
      smtp: { host: 'smtp.example.test', port: 465 },
    },
    logger: { error() {} },
  });
  assert.deepEqual(await notifier.sendTest(), {
    sent: false,
    error: 'SMTP settings are incomplete.',
  });
});

test('an email failure without a message is named as unknown', async () => {
  const notifier = createNotifier({
    email: {
      enabled: true,
      provider: 'resend',
      to: ['colleague@example.com'],
      from: 'noreply@example.com',
    },
    fetchImpl: async () => {
      throw new AggregateError([new Error('ECONNREFUSED')]);
    },
    logger: { error() {} },
  });
  assert.deepEqual(await notifier.sendTest(), {
    sent: false,
    error: 'Unknown email error',
  });
});
