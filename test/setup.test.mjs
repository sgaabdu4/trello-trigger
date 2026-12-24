import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseSetupArgs, runSetup } from '../scripts/setup.mjs';
import { parseDotEnv } from '../src/config.mjs';

test('setup.mjs writes 0600 .env from secret files, registers board, copies logo, and never leaks secrets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trello-setup-'));
  const appDir = path.join(tmpDir, 'trello-trigger');
  const repoDir = path.join(tmpDir, 'acme-platform');
  const secretFile = path.join(tmpDir, 'resend.secret');

  fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'public'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'public'), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, 'scripts', 'install-systemd.sh'),
    '#!/usr/bin/env bash\n'
  );
  fs.writeFileSync(
    path.join(repoDir, 'trello.json'),
    JSON.stringify({
      board: 'https://trello.com/b/EXAMPLE1',
      timing: { everyMinutes: 45 },
    })
  );
  fs.writeFileSync(
    path.join(repoDir, 'public', 'logo.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24"/></svg>'
  );
  fs.writeFileSync(secretFile, 're_super_secret_key_12345\n', { mode: 0o600 });

  /** @type {string[]} */
  const ranScripts = [];

  try {
    const args = parseSetupArgs([
      '--project',
      repoDir,
      '--owner-name',
      'Alex',
      '--admin-emails',
      'owner@example.com',
      '--allowed-emails',
      'owner@example.com,colleague@example.com',
      '--resend-key-file',
      secretFile,
      '--json',
    ]);

    const result = await runSetup({
      args,
      rootDir: appDir,
      platform: 'linux',
      t3ClientFactory: () => ({
        async listProjectThreads() {
          return [{ threadId: 'thread-acme-1', title: 'Acme Coordinator' }];
        },
      }),
      runServiceScript: (scriptPath) => {
        ranScripts.push(scriptPath);
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.generatedOriginSecret, true);
    assert.equal(result.emailConfigured, true);
    assert.equal(result.serviceInstalled, true);
    assert.equal(result.registeredTarget?.id, 'acme');
    assert.equal(result.registeredTarget?.logoUrl, '/logos/acme.svg');
    assert.equal(ranScripts.length, 1);
    assert.match(ranScripts[0], /install-systemd\.sh$/);

    // Output object must never contain secret values
    const serializedResult = JSON.stringify(result);
    assert.doesNotMatch(serializedResult, /re_super_secret_key_12345/);

    // .env has 0600 permissions, random 64-hex origin secret, and Resend key
    const envPath = path.join(appDir, '.env');
    assert.equal(fs.statSync(envPath).mode & 0o777, 0o600);
    const envData = parseDotEnv(fs.readFileSync(envPath, 'utf8'));
    assert.match(envData.ORIGIN_SHARED_SECRET, /^[0-9a-f]{64}$/);
    assert.equal(envData.RESEND_API_KEY, 're_super_secret_key_12345');
    assert.equal(envData.OWNER_NAME, 'Alex');
    assert.equal(envData.ADMIN_EMAILS, 'owner@example.com');
    assert.equal(
      envData.ALLOWED_EMAILS,
      'owner@example.com,colleague@example.com'
    );

    // Re-running setup preserves existing ORIGIN_SHARED_SECRET
    const second = await runSetup({
      args: parseSetupArgs(['--no-service', '--owner-name', 'Sam']),
      rootDir: appDir,
      platform: 'linux',
    });
    assert.equal(second.generatedOriginSecret, false);
    const envData2 = parseDotEnv(fs.readFileSync(envPath, 'utf8'));
    assert.equal(envData2.ORIGIN_SHARED_SECRET, envData.ORIGIN_SHARED_SECRET);
    assert.equal(envData2.OWNER_NAME, 'Sam');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
