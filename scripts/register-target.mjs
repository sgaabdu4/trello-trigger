#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isDirectExecution,
  loadConfig,
  loadTargetsFile,
} from '../src/config.mjs';
import {
  copyProjectLogo,
  findProjectLogo,
  formatDisplayName,
  pickCoordinatorThread,
  readTrelloConfig,
  saveTargetsFile,
  slugifyProjectId,
} from '../src/discover.mjs';
import { createT3Client } from '../src/t3.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRootDir = path.resolve(__dirname, '..');

/** @typedef {import('../types/internal.d.ts').RegisterArgs} RegisterArgs */

/** @param {string[]} argv @returns {RegisterArgs} */
export function parseRegisterArgs(argv) {
  /** @type {RegisterArgs} */
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--remove') {
      args.remove = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token.startsWith('--')) {
      const key = token.slice(2);
      const val = argv[i + 1];
      if (val === undefined || val.startsWith('--')) {
        throw new Error(`Missing value for --${key}`);
      }
      args[key] = val;
      i += 1;
    }
  }
  return args;
}

function signalRunningServer() {
  try {
    const out = execFileSync('pgrep', ['-f', 'trello-trigger/src/index.mjs'], {
      encoding: 'utf8',
    }).trim();
    const pids = out
      .split(/\s+/)
      .map((p) => Number.parseInt(p, 10))
      .filter((p) => Number.isFinite(p) && p !== process.pid);
    for (const pid of pids) {
      process.kill(pid, 'SIGHUP');
    }
    return pids.length > 0;
  } catch {
    return false;
  }
}

/** @param {import('../types/internal.d.ts').RunRegisterOptions} options */
export async function runRegister({
  args,
  rootDir = defaultRootDir,
  env = process.env,
  t3ClientFactory = (t3Bin) => createT3Client({ t3Bin }),
  signalServer = signalRunningServer,
}) {
  const publicDir = path.join(rootDir, 'public');
  const config = loadConfig({ rootDir, env });
  const existing = fs.existsSync(config.targetsFile)
    ? loadTargetsFile(config.targetsFile, { allowEmpty: true })
    : [];

  if (args.remove) {
    const id = String(
      args.id ||
        slugifyProjectId(path.basename(path.resolve(args.project || '')))
    );
    const next = existing.filter(
      (/** @type {{ id: string }} */ t) => t.id !== id
    );
    if (next.length === existing.length) {
      return { ok: true, action: 'noop', id };
    }
    saveTargetsFile(config.targetsFile, next);
    const reloaded = signalServer();
    return { ok: true, action: 'removed', id, hotReloaded: reloaded };
  }

  if (!args.project) {
    throw new Error('Missing required option: --project <repo-path>');
  }
  const projectPath = path.resolve(args.project);
  if (!fs.existsSync(projectPath)) {
    throw new Error(`Project path not found: ${projectPath}`);
  }

  const trello = readTrelloConfig(projectPath);
  const trelloUrl = args.board || trello?.trelloUrl;
  if (!trelloUrl) {
    throw new Error(
      `No Trello board URL found in ${projectPath}/trello.json (pass --board).`
    );
  }

  const dirName = path.basename(projectPath);
  const id = String(args.id || slugifyProjectId(dirName)).trim();
  const name = String(args.name || formatDisplayName(dirName)).trim();
  const everyMinutes = Number.parseInt(
    String(args.every || trello?.everyMinutes || 58),
    10
  );

  let threadId = args.thread ? String(args.thread).trim() : '';
  if (!threadId) {
    const t3Client = t3ClientFactory(config.t3Bin);
    const threads = await t3Client.listProjectThreads(projectPath);
    const picked = pickCoordinatorThread(threads);
    if (!picked?.threadId) {
      throw new Error(
        `No T3 Code coordinator thread found for ${projectPath}. Create one first or pass --thread <threadId>.`
      );
    }
    threadId = picked.threadId;
  }

  const logoSource = args.logo
    ? path.resolve(args.logo)
    : findProjectLogo(projectPath);
  const logoUrl = logoSource
    ? copyProjectLogo({ logoSourcePath: logoSource, targetId: id, publicDir })
    : null;

  const entry = {
    id,
    name,
    ...(logoUrl ? { logoUrl } : {}),
    description: `Check the ${name} Trello board for updates.`,
    trelloUrl,
    projectPath,
    threadId,
    everyMinutes:
      Number.isFinite(everyMinutes) && everyMinutes > 0 ? everyMinutes : 58,
  };

  const next = [
    ...existing.filter((/** @type {{ id: string }} */ t) => t.id !== id),
    entry,
  ];
  saveTargetsFile(config.targetsFile, next);
  const reloaded = signalServer();

  return {
    ok: true,
    action: 'registered',
    id,
    name,
    trelloUrl,
    logoUrl,
    hotReloaded: reloaded,
  };
}

const USAGE_TEXT = [
  'Usage:',
  '  node scripts/register-target.mjs --project <repo-path> [--thread <thread-id>] [--name <title>] [--id <slug>] [--board <url>] [--logo <file>]',
  '  node scripts/register-target.mjs --remove --id <slug>',
].join('\n');

/** @param {string[]} argv @param {{ rootDir?: string, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} [options] @returns {Promise<number>} */
export async function runRegisterCli(
  argv,
  { rootDir = defaultRootDir, env = process.env, log = console.log } = {}
) {
  const args = parseRegisterArgs(argv);
  if (args.help || (!args.project && !args.id)) {
    log(USAGE_TEXT);
    return args.help ? 0 : 1;
  }
  const result = await runRegister({ args, rootDir, env });
  log(
    result.action === 'noop'
      ? `Target "${result.id}" was not registered.`
      : JSON.stringify(result)
  );
  return 0;
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  runRegisterCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exit(code);
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(message);
      process.exit(1);
    });
}
