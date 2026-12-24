import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  copyProjectLogo,
  discoverBoards,
  formatDisplayName,
  pickCoordinatorThread,
  saveTargetsFile,
  slugifyProjectId,
} from '../src/discover.mjs';

test('slugifyProjectId and formatDisplayName normalize repo directory names cleanly', () => {
  assert.equal(slugifyProjectId('acme-platform'), 'acme');
  assert.equal(slugifyProjectId('Northstar_App'), 'northstar');
  assert.equal(formatDisplayName('land-survey-platform'), 'Land Survey');
  assert.equal(formatDisplayName('acme_web'), 'Acme');
});

test('pickCoordinatorThread prefers active non-archived coordinator threads', () => {
  const picked = pickCoordinatorThread([
    { threadId: 't-archived', title: 'Acme Coordinator', archived: true },
    { threadId: 't-child', title: 'Acme Coordinator', parentThreadId: 't-1' },
    { threadId: 't-other', title: 'Random Feature' },
    { threadId: 't-coord', title: 'Acme Coordinator' },
  ]);
  assert.equal(picked?.threadId, 't-coord');
});

test('discoverBoards finds trello.json repos, detects logos, copies safely, and writes 0600 targets.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trello-discover-'));
  const repoA = path.join(tmpDir, 'acme-platform');
  const repoB = path.join(tmpDir, 'no-thread-app');
  const publicDir = path.join(tmpDir, 'public');
  fs.mkdirSync(path.join(repoA, 'public'), { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });

  fs.writeFileSync(
    path.join(repoA, 'trello.json'),
    JSON.stringify({
      board: 'https://trello.com/b/EXAMPLE1',
      timing: { everyMinutes: 45 },
    })
  );
  fs.writeFileSync(
    path.join(repoA, 'public', 'logo.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>'
  );
  fs.writeFileSync(
    path.join(repoB, 'trello.json'),
    JSON.stringify({ board: 'https://trello.com/b/EXAMPLE2' })
  );

  const t3Client = {
    /** @param {string} projectPath */
    async listProjectThreads(projectPath) {
      if (projectPath === repoA) {
        return [{ threadId: 'thread-acme', title: 'Acme Coordinator' }];
      }
      return [];
    },
  };

  try {
    const boards = await discoverBoards({
      scanDirs: [tmpDir],
      t3Client,
      existingTargets: [],
    });
    assert.equal(boards.length, 2);

    const acme = boards.find((b) => b.id === 'acme');
    assert.ok(acme);
    assert.equal(acme.name, 'Acme');
    assert.equal(acme.everyMinutes, 45);
    assert.equal(acme.ready, true);
    assert.equal(acme.enabled, false);
    assert.ok(acme.logoSourcePath?.endsWith('logo.svg'));

    const noThread = boards.find((b) => b.id === 'no-thread');
    assert.ok(noThread);
    assert.equal(noThread.ready, false);

    // Copy logo safely
    const logoUrl = copyProjectLogo({
      logoSourcePath: acme.logoSourcePath,
      targetId: acme.id,
      publicDir,
    });
    assert.equal(logoUrl, '/logos/acme.svg');
    assert.equal(
      fs.existsSync(path.join(publicDir, 'logos', 'acme.svg')),
      true
    );

    // Reject path traversal targetId
    assert.throws(() =>
      copyProjectLogo({
        logoSourcePath: acme.logoSourcePath,
        targetId: '../evil',
        publicDir,
      })
    );

    // Save targets.json atomically with 0600 permissions
    const targetsFile = path.join(tmpDir, 'targets.json');
    saveTargetsFile(targetsFile, [
      {
        id: acme.id,
        name: acme.name,
        logoUrl,
        trelloUrl: acme.trelloUrl,
        projectPath: acme.projectPath,
        threadId: acme.threadId,
        everyMinutes: acme.everyMinutes,
      },
    ]);
    const mode = fs.statSync(targetsFile).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
