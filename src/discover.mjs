import fs from 'node:fs';
import path from 'node:path';
import { validateTargets } from './config.mjs';
import { asRecord } from './untrusted.mjs';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.t3',
  '.next',
  '.vinext',
  '.wrangler',
  '.cache',
  'dist',
  'build',
  'coverage',
  'vendor',
]);

const ALLOWED_LOGO_EXTS = new Set(['.svg', '.png', '.webp']);
const MAX_LOGO_BYTES = 512 * 1024;

const LOGO_CANDIDATES = [
  'public/logo.svg',
  'public/logo.png',
  'public/favicon.svg',
  'public/icon.svg',
  'public/icon-192.png',
  'public/favicon.png',
  'assets/logo.svg',
  'assets/logo.png',
  'src/app/icon.svg',
  'src/app/icon.png',
  'app/icon.svg',
  'app/icon.png',
  'web/favicon.png',
];

/** @param {unknown} raw */
export function slugifyProjectId(raw) {
  const slug = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-platform$|-monorepo$|-app$|-web$/, '')
    .slice(0, 36);
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(slug) ? slug : 'project';
}

/** @param {unknown} dirName */
export function formatDisplayName(dirName) {
  return String(dirName || 'Project')
    .replace(/[-_](platform|monorepo|app|web)$/i, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** @param {string} projectPath */
export function findProjectLogo(projectPath) {
  for (const rel of LOGO_CANDIDATES) {
    const full = path.join(projectPath, rel);
    if (isValidLogoFile(full)) return full;
  }

  // Also check one level deep for monorepo web packages (e.g. *-website/public/logo.png)
  let entries;
  try {
    entries = fs.readdirSync(projectPath, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    for (const rel of LOGO_CANDIDATES.slice(0, 6)) {
      const full = path.join(projectPath, entry.name, rel);
      if (isValidLogoFile(full)) return full;
    }
  }
  return null;
}

/** @param {string} filePath */
function isValidLogoFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_LOGO_BYTES) {
      return false;
    }
    const ext = path.extname(filePath).toLowerCase();
    return ALLOWED_LOGO_EXTS.has(ext);
  } catch {
    return false;
  }
}

/** @param {{ logoSourcePath?: string | null, targetId: string, publicDir: string }} options */
export function copyProjectLogo({ logoSourcePath, targetId, publicDir }) {
  if (!logoSourcePath || !isValidLogoFile(logoSourcePath)) return null;
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(targetId)) {
    throw new Error(`Invalid target id "${targetId}" for logo copy.`);
  }
  const ext = path.extname(logoSourcePath).toLowerCase();
  const logosDir = path.join(publicDir, 'logos');
  fs.mkdirSync(logosDir, { recursive: true });
  const destName = `${targetId}${ext}`;
  const destPath = path.join(logosDir, destName);
  fs.copyFileSync(logoSourcePath, destPath);
  return `/logos/${destName}`;
}

/** @param {import('../types/internal.d.ts').ThreadSummary[]} threads */
export function pickCoordinatorThread(threads) {
  if (!Array.isArray(threads)) return null;
  const active = threads.filter((t) => t && !t.archived && !t.parentThreadId);
  const byTitle = active.find((t) =>
    /coordinator/i.test(String(t.title || ''))
  );
  return byTitle || active[0] || null;
}

/** @param {string} projectPath */
export function readTrelloConfig(projectPath) {
  const file = path.join(projectPath, 'trello.json');
  if (!fs.existsSync(file)) return null;
  try {
    const data = asRecord(JSON.parse(fs.readFileSync(file, 'utf8')));
    const board = String(data.board || '').trim();
    if (!board) return null;
    const parsed = new URL(board);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
      return null;
    const everyMinutes = Number.parseInt(
      String(asRecord(data.timing).everyMinutes ?? 58),
      10
    );
    return {
      trelloUrl: parsed.toString(),
      everyMinutes:
        Number.isFinite(everyMinutes) && everyMinutes > 0 ? everyMinutes : 58,
    };
  } catch {
    return null;
  }
}

/** @param {string[] | undefined} scanDirs @param {number} [maxDepth] */
function collectTrelloRepos(scanDirs, maxDepth = 2) {
  /** @type {Set<string>} */
  const found = new Set();

  /** @param {string} dir @param {number} depth */
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name === 'trello.json')) {
      found.add(path.resolve(dir));
      return;
    }
    if (depth === maxDepth) return;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  }

  for (const root of scanDirs || []) {
    if (root && fs.existsSync(root)) {
      walk(path.resolve(root), 0);
    }
  }
  return Array.from(found).sort();
}

/** @param {import('../types/internal.d.ts').DiscoverBoardsOptions} [options] */
export async function discoverBoards({
  scanDirs = [],
  t3Client,
  existingTargets = [],
} = {}) {
  const byPath = new Map(
    existingTargets.map((t) => [path.resolve(t.projectPath), t])
  );
  const byId = new Map(existingTargets.map((t) => [t.id, t]));
  const repoPaths = new Set(collectTrelloRepos(scanDirs));
  for (const t of existingTargets) {
    if (t.projectPath && fs.existsSync(t.projectPath)) {
      repoPaths.add(path.resolve(t.projectPath));
    }
  }

  const results = [];
  for (const projectPath of Array.from(repoPaths).sort()) {
    const existing = byPath.get(projectPath) || null;
    const trello = readTrelloConfig(projectPath);
    if (!trello && !existing) continue;

    const dirName = path.basename(projectPath);
    let id = existing ? existing.id : slugifyProjectId(dirName);
    if (!existing && byId.has(id)) {
      id = slugifyProjectId(dirName.replace(/[^a-z0-9]+/gi, '-'));
    }

    let threadId = existing?.threadId || null;
    let threadTitle = null;
    if (typeof t3Client?.listProjectThreads === 'function') {
      const threads = await t3Client.listProjectThreads(projectPath);
      if (existing) {
        const matched = threads.find(
          (/** @type {{ threadId?: string }} */ t) =>
            t.threadId === existing.threadId
        );
        threadTitle = matched?.title || null;
      } else {
        const picked = pickCoordinatorThread(threads);
        threadId = picked?.threadId || null;
        threadTitle = picked?.title || null;
      }
    }

    const logoSourcePath = findProjectLogo(projectPath);
    results.push({
      id,
      name: existing?.name || formatDisplayName(dirName),
      trelloUrl: existing?.trelloUrl || trello?.trelloUrl || '',
      projectPath,
      threadId,
      threadTitle,
      everyMinutes: existing?.everyMinutes || trello?.everyMinutes || 58,
      logoUrl: existing?.logoUrl || null,
      logoSourcePath,
      enabled: Boolean(existing),
      ready: Boolean((existing?.trelloUrl || trello?.trelloUrl) && threadId),
    });
  }

  return results;
}

/** @param {string} targetsFile @param {Array<Record<string, unknown>>} targets */
export function saveTargetsFile(targetsFile, targets) {
  const validated = validateTargets(targets, { allowEmpty: true });
  const serializable = validated.map((t) => {
    const entry = {
      id: t.id,
      name: t.name,
      ...(t.logoUrl ? { logoUrl: t.logoUrl } : {}),
      description:
        t.description || `Check the ${t.name} Trello board for updates.`,
      trelloUrl: t.trelloUrl,
      projectPath: t.projectPath,
      threadId: t.threadId,
      everyMinutes: t.everyMinutes,
    };
    return entry;
  });

  const dir = path.dirname(targetsFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetsFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(serializable, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, targetsFile);
  return validated;
}
