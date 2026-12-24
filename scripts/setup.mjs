#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTargetsFile, parseDotEnv, resolveT3Bin } from '../src/config.mjs';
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

/** @typedef {import('../types/internal.d.ts').SetupArgs} SetupArgs */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRootDir = path.resolve(__dirname, '..');

/** @param {string[]} argv @returns {SetupArgs} */
export function parseSetupArgs(argv) {
  /** @type {SetupArgs & Record<string, string | boolean | undefined>} */
  const args = { installService: true, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--no-service') {
      args.installService = false;
    } else if (token === '--json') {
      args.json = true;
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

/** @param {string | undefined} filePath @param {string} label */
function readSecretFile(filePath, label) {
  if (!filePath) return '';
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`${label} file not found: ${resolved}`);
  }
  const value = fs.readFileSync(resolved, 'utf8').trim();
  if (!value) {
    throw new Error(`${label} file is empty: ${resolved}`);
  }
  return value;
}

/** @param {unknown} value */
function formatEnvValue(value) {
  const str = String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!str) return '';
  if (/[\s#"'$]/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

/** @param {Record<string, unknown>} entries */
function serializeEnv(entries) {
  const orderedKeys = [
    'HOST',
    'PORT',
    'TARGETS_FILE',
    'T3_BIN',
    'APP_URL',
    'OWNER_NAME',
    'REQUIRE_ORIGIN_TOKEN',
    'ORIGIN_SHARED_SECRET',
    'ALLOWED_EMAILS',
    'ADMIN_EMAILS',
    'SCAN_DIRS',
    'REQUIRE_CF_ACCESS',
    'CF_ACCESS_TEAM_DOMAIN',
    'CF_ACCESS_AUD',
    'COOLDOWN_SECONDS',
    'EMAIL_TO',
    'EMAIL_FROM',
    'RESEND_API_KEY',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASS',
    'POLL_ACTIVE_MS',
    'POLL_WATCHED_IDLE_MS',
    'SETTLE_POLLS',
    'START_TIMEOUT_MS',
  ];
  const seen = new Set();
  const lines = [];
  for (const key of orderedKeys) {
    if (key in entries) {
      seen.add(key);
      lines.push(`${key}=${formatEnvValue(entries[key])}`);
    }
  }
  for (const [key, val] of Object.entries(entries)) {
    if (!seen.has(key)) {
      lines.push(`${key}=${formatEnvValue(val)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** @param {string} filePath @param {string} content */
function writeSecretFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, { mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
}

/** @param {import('../types/internal.d.ts').RunSetupOptions} options */
export async function runSetup({
  args,
  rootDir = defaultRootDir,
  platform = process.platform,
  t3ClientFactory = (t3Bin) => createT3Client({ t3Bin }),
  runServiceScript = (scriptPath) => {
    execFileSync('bash', [scriptPath], { stdio: 'inherit' });
  },
}) {
  const envFile = path.join(rootDir, '.env');
  const publicDir = path.join(rootDir, 'public');
  const existingEnv = fs.existsSync(envFile)
    ? parseDotEnv(fs.readFileSync(envFile, 'utf8'))
    : {};

  const resendApiKey = args['resend-key-file']
    ? readSecretFile(args['resend-key-file'], 'Resend API key')
    : existingEnv.RESEND_API_KEY || '';
  const smtpPass = args['smtp-pass-file']
    ? readSecretFile(args['smtp-pass-file'], 'SMTP password')
    : existingEnv.SMTP_PASS || '';

  const adminEmails = args['admin-emails'] ?? existingEnv.ADMIN_EMAILS ?? '';
  const allowedEmails =
    args['allowed-emails'] ?? existingEnv.ALLOWED_EMAILS ?? adminEmails;
  const emailTo = args['email-to'] ?? existingEnv.EMAIL_TO ?? allowedEmails;

  const originSecret =
    existingEnv.ORIGIN_SHARED_SECRET || crypto.randomBytes(32).toString('hex');
  const generatedOriginSecret = !existingEnv.ORIGIN_SHARED_SECRET;

  /** @type {Record<string, string | undefined>} */
  const mergedEnv = {
    HOST: existingEnv.HOST || '127.0.0.1',
    PORT: args.port || existingEnv.PORT || '4321',
    TARGETS_FILE: existingEnv.TARGETS_FILE || './targets.json',
    ...(args['t3-bin'] || existingEnv.T3_BIN
      ? { T3_BIN: args['t3-bin'] || existingEnv.T3_BIN }
      : {}),
    APP_URL: args['app-url'] ?? existingEnv.APP_URL ?? '',
    OWNER_NAME: args['owner-name'] || existingEnv.OWNER_NAME || 'the owner',
    REQUIRE_ORIGIN_TOKEN: existingEnv.REQUIRE_ORIGIN_TOKEN || 'true',
    ORIGIN_SHARED_SECRET: originSecret,
    ALLOWED_EMAILS: allowedEmails,
    ADMIN_EMAILS: adminEmails,
    SCAN_DIRS:
      args['scan-dirs'] ??
      existingEnv.SCAN_DIRS ??
      (args.project ? path.dirname(path.resolve(args.project)) : ''),
    REQUIRE_CF_ACCESS: existingEnv.REQUIRE_CF_ACCESS || 'false',
    COOLDOWN_SECONDS: existingEnv.COOLDOWN_SECONDS || '60',
    EMAIL_TO: emailTo,
    EMAIL_FROM: args['email-from'] ?? existingEnv.EMAIL_FROM ?? '',
    ...(resendApiKey ? { RESEND_API_KEY: resendApiKey } : {}),
    ...(args['smtp-host'] || existingEnv.SMTP_HOST
      ? { SMTP_HOST: args['smtp-host'] || existingEnv.SMTP_HOST }
      : {}),
    ...(args['smtp-port'] || existingEnv.SMTP_PORT
      ? { SMTP_PORT: args['smtp-port'] || existingEnv.SMTP_PORT }
      : {}),
    ...(args['smtp-user'] || existingEnv.SMTP_USER
      ? { SMTP_USER: args['smtp-user'] || existingEnv.SMTP_USER }
      : {}),
    ...(smtpPass ? { SMTP_PASS: smtpPass } : {}),
    POLL_ACTIVE_MS: existingEnv.POLL_ACTIVE_MS || '6000',
    POLL_WATCHED_IDLE_MS: existingEnv.POLL_WATCHED_IDLE_MS || '60000',
    SETTLE_POLLS: existingEnv.SETTLE_POLLS || '2',
    START_TIMEOUT_MS: existingEnv.START_TIMEOUT_MS || '90000',
  };

  for (const [k, v] of Object.entries(existingEnv)) {
    if (!(k in mergedEnv)) {
      mergedEnv[k] = v;
    }
  }

  writeSecretFileAtomic(envFile, serializeEnv(mergedEnv));

  const targetsFile = path.resolve(
    rootDir,
    mergedEnv.TARGETS_FILE || './targets.json'
  );
  const existingTargets = fs.existsSync(targetsFile)
    ? loadTargetsFile(targetsFile, { allowEmpty: true })
    : [];
  if (!fs.existsSync(targetsFile)) {
    saveTargetsFile(targetsFile, []);
  }

  let registeredTarget = null;
  if (args.project) {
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
      const t3Client = t3ClientFactory(resolveT3Bin(mergedEnv.T3_BIN));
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

    const nextTargets = [...existingTargets.filter((t) => t.id !== id), entry];
    saveTargetsFile(targetsFile, nextTargets);
    registeredTarget = { id, name, trelloUrl, logoUrl };
  }

  let serviceInstalled = false;
  let serviceScript = null;
  if (args.installService) {
    if (platform === 'linux') {
      serviceScript = path.join(rootDir, 'scripts', 'install-systemd.sh');
    } else if (platform === 'darwin') {
      serviceScript = path.join(rootDir, 'scripts', 'install-launchd.sh');
    }
    if (serviceScript && fs.existsSync(serviceScript)) {
      runServiceScript(serviceScript);
      serviceInstalled = true;
    }
  }

  return {
    ok: true,
    appDir: rootDir,
    envFile,
    targetsFile,
    generatedOriginSecret,
    emailConfigured: Boolean(
      emailTo &&
        (resendApiKey ||
          (mergedEnv.SMTP_HOST && mergedEnv.SMTP_USER && smtpPass))
    ),
    registeredTarget,
    serviceInstalled,
    triggerDescriptor: path.join(
      os.homedir(),
      '.config',
      'trello-coordinator',
      'trigger.json'
    ),
  };
}

function usage() {
  return [
    'Usage:',
    '  node scripts/setup.mjs [options]',
    '',
    'Options:',
    '  --project <path>          Register a project repo with trello.json immediately',
    '  --thread <id>             Coordinator thread ID (auto-detected if omitted)',
    '  --board <url>             Override Trello board URL from trello.json',
    '  --name <title>            Override display name',
    '  --id <slug>               Override target slug ID',
    '  --logo <file>             Override auto-detected project logo',
    '  --owner-name <name>       Display name shown when waiting on owner',
    '  --admin-emails <csv>      Owner email(s) allowed to open the Manage sheet',
    '  --allowed-emails <csv>    Allowed sign-in email(s) (defaults to --admin-emails)',
    '  --email-to <csv>          Finish-alert recipients (defaults to --allowed-emails)',
    '  --email-from <header>     Sender header (e.g. "Board Check <noreply@domain.com>")',
    '  --resend-key-file <path>  File containing RESEND_API_KEY (never passed in argv)',
    '  --smtp-host <host>        SMTP hostname (fallback if Resend is unused)',
    '  --smtp-port <port>        SMTP port (default 465)',
    '  --smtp-user <user>        SMTP username',
    '  --smtp-pass-file <path>   File containing SMTP_PASS (never passed in argv)',
    '  --scan-dirs <csv>         Directories scanned by Manage sheet',
    '  --app-url <url>           Deployed Worker URL recorded in trigger.json',
    '  --no-service              Write config & targets without installing systemd/launchd',
    '  --json                    Print machine-readable JSON output',
  ].join('\n');
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseSetupArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    process.exit(0);
  }
  runSetup({ args })
    .then((result) => {
      if (args.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`Configured trello-trigger in ${result.appDir}`);
        if (result.registeredTarget) {
          console.log(
            `Registered board "${result.registeredTarget.name}" (${result.registeredTarget.id})`
          );
        }
        if (result.serviceInstalled) {
          console.log(
            `Background service running; wrote ${result.triggerDescriptor}`
          );
        }
      }
    })
    .catch((err) => {
      console.error(err?.message || String(err));
      process.exit(1);
    });
}
