import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asRecord } from './untrusted.mjs';

/** @param {string} metaUrl @param {string | undefined} argvEntry */
export function isDirectExecution(metaUrl, argvEntry) {
  if (!argvEntry) return false;
  try {
    return (
      fs.realpathSync(argvEntry) === fs.realpathSync(fileURLToPath(metaUrl))
    );
  } catch {
    return path.resolve(argvEntry) === fileURLToPath(metaUrl);
  }
}

export const DEFAULT_MANUAL_PROMPT = [
  "Manual on-demand run triggered by the owner's Trello trigger app.",
  'Run one full trello-coordinator pass now: check the board, act on any requests, delegate or follow up workers, and finish the run.',
  'Owner override for this run: do NOT enable, create, or reschedule the recurring timer — keep the timer disabled (enabled: false).',
].join(' ');

/** @param {string} content @returns {Record<string, string>} */
export function parseDotEnv(content) {
  /** @type {Record<string, string>} */
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/** @param {string} filePath @returns {Record<string, string>} */
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  return parseDotEnv(fs.readFileSync(filePath, 'utf8'));
}

/** @param {string | undefined} [explicitBin] */
export function resolveT3Bin(explicitBin) {
  if (explicitBin) return explicitBin;
  const candidates = [
    '/opt/homebrew/bin/t3',
    '/usr/local/bin/t3',
    path.join(process.env.HOME || '', '.local', 'bin', 't3'),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 't3';
}

/** @param {unknown} value @param {number} fallback */
function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** @param {unknown} value @param {number} fallback */
function parseNonNegativeInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** @param {unknown} value @param {boolean} [fallback] */
function parseBool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

/** @param {unknown} value */
function parseList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** @param {string} dirPath */
function expandHome(dirPath) {
  if (dirPath === '~') return os.homedir();
  if (dirPath.startsWith('~/')) {
    return path.join(os.homedir(), dirPath.slice(2));
  }
  return dirPath;
}

/** @param {unknown} rawTargets @param {{ allowEmpty?: boolean }} [options] */
export function validateTargets(rawTargets, { allowEmpty = true } = {}) {
  if (!Array.isArray(rawTargets)) {
    throw new Error('targets.json must contain a JSON array.');
  }
  if (!allowEmpty && rawTargets.length === 0) {
    throw new Error('targets.json must contain a non-empty JSON array.');
  }
  const seen = new Set();
  return rawTargets.map((rawEntry, index) => {
    if (!rawEntry || typeof rawEntry !== 'object') {
      throw new Error(`Target at index ${index} must be an object.`);
    }
    const entry = asRecord(rawEntry);
    const id = String(entry.id || '').trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) {
      throw new Error(`Invalid target id "${id}" at index ${index}.`);
    }
    if (seen.has(id)) {
      throw new Error(`Duplicate target id "${id}".`);
    }
    seen.add(id);

    const name = String(entry.name || '').trim();
    const projectPath = String(entry.projectPath || '').trim();
    const threadId = String(entry.threadId || '').trim();
    const trelloUrl = String(entry.trelloUrl || '').trim();

    if (!name || !projectPath || !threadId || !trelloUrl) {
      throw new Error(
        `Target "${id}" requires name, projectPath, threadId, and trelloUrl.`
      );
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(trelloUrl);
    } catch {
      throw new Error(`Target "${id}" has an invalid trelloUrl.`);
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error(`Target "${id}" trelloUrl must use http or https.`);
    }

    const logoUrl = String(entry.logoUrl || '').trim();
    if (
      logoUrl &&
      (!/^\/logos\/[a-z0-9][a-z0-9_.-]{0,60}\.(svg|png|webp)$/i.test(logoUrl) ||
        logoUrl.includes('..'))
    ) {
      throw new Error(
        `Target "${id}" logoUrl must be a safe /logos/ filename.`
      );
    }

    return {
      id,
      name,
      logoUrl: logoUrl || null,
      description: String(entry.description || '').trim(),
      trelloUrl: parsedUrl.toString(),
      projectPath: path.resolve(expandHome(projectPath)),
      threadId,
      everyMinutes: parsePositiveInt(entry.everyMinutes, 58),
      prompt: String(entry.prompt || DEFAULT_MANUAL_PROMPT).trim(),
    };
  });
}

/** @param {string} targetsFile @param {{ allowEmpty?: boolean }} [options] */
export function loadTargetsFile(targetsFile, { allowEmpty = true } = {}) {
  if (!fs.existsSync(targetsFile)) {
    throw new Error(
      `Missing targets file at ${targetsFile}. Copy targets.example.json to targets.json and fill in your coordinators.`
    );
  }
  const rawTargets = JSON.parse(fs.readFileSync(targetsFile, 'utf8'));
  return validateTargets(rawTargets, { allowEmpty });
}

/** @param {string | undefined} rawScanDirs @param {Array<{ projectPath?: string }>} targets */
function resolveScanDirs(rawScanDirs, targets) {
  /** @type {Set<string>} */
  const dirs = new Set();
  for (const dir of parseList(rawScanDirs)) {
    dirs.add(path.resolve(expandHome(dir)));
  }
  if (dirs.size === 0) {
    for (const t of targets) {
      if (t.projectPath) {
        dirs.add(path.dirname(t.projectPath));
      }
    }
    const defaultWorkspaces = path.join(os.homedir(), 'Workspaces');
    if (fs.existsSync(defaultWorkspaces)) {
      dirs.add(defaultWorkspaces);
    }
  }
  return Array.from(dirs);
}

/** @param {{ rootDir?: string, env?: Record<string, string | undefined> }} [options] */
export function loadConfig({
  rootDir = process.cwd(),
  env = process.env,
} = {}) {
  const dotEnv = loadEnvFile(path.join(rootDir, '.env'));
  /** @type {Record<string, string | undefined>} */
  const merged = { ...dotEnv, ...env };

  const targetsFile = path.resolve(
    rootDir,
    merged.TARGETS_FILE || './targets.json'
  );
  const targets = loadTargetsFile(targetsFile, { allowEmpty: true });

  const emailTo = parseList(merged.EMAIL_TO);
  const emailFrom = String(merged.EMAIL_FROM || '').trim();
  const resendApiKey = String(merged.RESEND_API_KEY || '').trim();
  const smtpHost = String(merged.SMTP_HOST || '').trim();
  const smtpPort = parsePositiveInt(merged.SMTP_PORT, 465);
  const smtpUser = String(merged.SMTP_USER || '').trim();
  const smtpPass = String(merged.SMTP_PASS || '').trim();

  let emailProvider = null;
  if (emailTo.length > 0 && resendApiKey) {
    emailProvider = 'resend';
  } else if (emailTo.length > 0 && smtpHost && smtpUser && smtpPass) {
    emailProvider = 'smtp';
  }

  const allowedEmails = parseList(merged.ALLOWED_EMAILS);
  const adminEmails = parseList(merged.ADMIN_EMAILS).map((e) =>
    e.toLowerCase()
  );
  const ownerName =
    String(merged.OWNER_NAME || 'the owner').trim() || 'the owner';

  return {
    rootDir,
    targetsFile,
    scanDirs: resolveScanDirs(merged.SCAN_DIRS, targets),
    appUrl: String(merged.APP_URL || '').trim(),
    ownerName,
    host: merged.HOST || '127.0.0.1',
    port: parsePositiveInt(merged.PORT, 4321),
    t3Bin: resolveT3Bin(merged.T3_BIN),
    requireCfAccess: parseBool(merged.REQUIRE_CF_ACCESS, false),
    cfAccessTeamDomain: String(merged.CF_ACCESS_TEAM_DOMAIN || '').trim(),
    cfAccessAud: String(merged.CF_ACCESS_AUD || '').trim(),
    originSharedSecret: String(merged.ORIGIN_SHARED_SECRET || '').trim(),
    requireOriginToken: parseBool(merged.REQUIRE_ORIGIN_TOKEN, false),
    allowedEmails,
    adminEmails,
    cooldownMs: parseNonNegativeInt(merged.COOLDOWN_SECONDS, 60) * 1000,
    pollActiveMs: parsePositiveInt(merged.POLL_ACTIVE_MS, 6000),
    pollWatchedIdleMs: parsePositiveInt(
      merged.POLL_WATCHED_IDLE_MS ?? merged.POLL_IDLE_MS,
      60000
    ),
    settlePolls: parsePositiveInt(merged.SETTLE_POLLS, 2),
    startTimeoutMs: parsePositiveInt(merged.START_TIMEOUT_MS, 90000),
    email: {
      enabled: Boolean(emailProvider),
      provider: emailProvider,
      to: emailTo,
      from:
        emailFrom ||
        (smtpUser
          ? `Board Check <${smtpUser}>`
          : 'Board Check <onboarding@resend.dev>'),
      resendApiKey,
      smtp: {
        host: smtpHost,
        port: smtpPort,
        user: smtpUser,
        pass: smtpPass,
      },
    },
    targets,
  };
}
