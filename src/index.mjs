import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadTargetsFile } from './config.mjs';
import { createNotifier } from './notify.mjs';
import { createAppServer } from './server.mjs';
import { createCoordinatorManager } from './state.mjs';
import { createT3Client } from './t3.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

const config = loadConfig({ rootDir });
const t3Client = createT3Client({ t3Bin: config.t3Bin });
const notifier = createNotifier({
  email: config.email,
  ownerName: config.ownerName,
});
const manager = createCoordinatorManager({
  targets: config.targets,
  t3Client,
  notifier,
  ownerName: config.ownerName,
  pollActiveMs: config.pollActiveMs,
  pollWatchedIdleMs: config.pollWatchedIdleMs,
  settlePolls: config.settlePolls,
  startTimeoutMs: config.startTimeoutMs,
  cooldownMs: config.cooldownMs,
});

const server = createAppServer({
  config,
  manager,
  notifier,
  publicDir,
  t3Client,
});

server.listen(config.port, config.host, () => {
  console.log(
    `[trello-trigger] Listening on http://${config.host}:${config.port} ` +
      `(${config.targets.map((t) => t.id).join(', ') || 'no boards yet'}; ` +
      `email=${notifier.enabled ? config.email.provider : 'off'}; ` +
      `admin=${config.adminEmails.length > 0 ? 'on' : 'off'})`
  );
  manager.start();
});

// Hot-reload targets.json & public/logos/* on SIGHUP (used by scripts/register-target.mjs)
process.on('SIGHUP', () => {
  try {
    const freshTargets = loadTargetsFile(config.targetsFile, { allowEmpty: true });
    server.reloadLogos();
    manager.reloadTargets(freshTargets);
    config.targets = freshTargets;
    console.log(
      `[trello-trigger] Reloaded targets (${freshTargets.map((t) => t.id).join(', ') || 'none'})`
    );
  } catch (err) {
    console.error(`[trello-trigger] Failed to reload targets: ${err?.message || err}`);
  }
});

function shutdown(signal) {
  console.log(`[trello-trigger] Received ${signal}, shutting down...`);
  manager.stop();
  server.close(() => process.exit(0));
  if (typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  }
  setTimeout(() => process.exit(1), 2000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
