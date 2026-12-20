import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectExecution, loadConfig, loadTargetsFile } from './config.mjs';
import { createNotifier } from './notify.mjs';
import { createAppServer } from './server.mjs';
import { createCoordinatorManager } from './state.mjs';
import { createT3Client } from './t3.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRootDir = path.resolve(__dirname, '..');

/** @param {import('../types/internal.d.ts').StartAppOptions} [options] */
export function startApp({
  rootDir = defaultRootDir,
  env = process.env,
  port,
  t3Client: customT3Client,
  registerSignals = true,
  logger = console,
} = {}) {
  const publicDir = path.join(rootDir, 'public');
  const config = loadConfig({ rootDir, env });
  const t3Client = customT3Client || createT3Client({ t3Bin: config.t3Bin });
  const notifier = createNotifier({
    email: config.email,
    ownerName: config.ownerName,
    logger,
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
    logger,
  });

  const server = createAppServer({
    config,
    manager,
    notifier,
    publicDir,
    t3Client,
    logger,
  });

  function reloadFromDisk() {
    try {
      const freshTargets = loadTargetsFile(config.targetsFile, {
        allowEmpty: true,
      });
      server.reloadLogos();
      manager.reloadTargets(freshTargets);
      config.targets = freshTargets;
      logger.log(
        `[trello-trigger] Reloaded targets (${freshTargets.map((/** @type {{ id: string }} */ t) => t.id).join(', ') || 'none'})`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`[trello-trigger] Failed to reload targets: ${message}`);
    }
  }

  const listenPort = typeof port === 'number' ? port : config.port;
  server.listen(listenPort, config.host, () => {
    const address = server.address();
    const activePort =
      typeof address === 'object' && address ? address.port : listenPort;
    logger.log(
      `[trello-trigger] Listening on http://${config.host}:${activePort} ` +
        `(${config.targets.map((/** @type {{ id: string }} */ t) => t.id).join(', ') || 'no boards yet'}; ` +
        `email=${notifier.enabled ? config.email.provider : 'off'}; ` +
        `admin=${config.adminEmails.length > 0 ? 'on' : 'off'})`
    );
    manager.start();
  });

  if (registerSignals) {
    process.on('SIGHUP', reloadFromDisk);
    /** @param {string} signal */
    const shutdown = (signal) => {
      logger.log(`[trello-trigger] Received ${signal}, shutting down...`);
      manager.stop();
      server.close(() => process.exit(0));
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      setTimeout(() => process.exit(1), 2000).unref();
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  }

  return { server, manager, config, reloadFromDisk };
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  startApp();
}
