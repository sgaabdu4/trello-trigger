import fs from "node:fs";
import path from "node:path";
import { validateTargets } from "./config.mjs";
import { asRecord } from "./untrusted.mjs";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".t3",
  ".next",
  ".vinext",
  ".wrangler",
  ".cache",
  "dist",
  "build",
  "coverage",
  "vendor",
]);

const ALLOWED_LOGO_EXTS = new Set([".svg", ".png", ".webp"]);
const MAX_LOGO_BYTES = 512 * 1024;

const LOGO_CANDIDATES = [
  "public/logo.svg",
  "public/logo.png",
  "public/favicon.svg",
  "public/icon.svg",
  "public/icon-192.png",
  "public/favicon.png",
  "assets/logo.svg",
  "assets/logo.png",
  "src/app/icon.svg",
  "src/app/icon.png",
  "app/icon.svg",
  "app/icon.png",
  "web/favicon.png",
];

/** @param {unknown} raw */
export function slugifyProjectId(raw) {
  const slug = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-platform$|-monorepo$|-app$|-web$/, "")
    .slice(0, 36);
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(slug) ? slug : "project";
}

/** @param {unknown} dirName */
export function formatDisplayName(dirName) {
  return String(dirName || "Project")
    .replace(/[-_](platform|monorepo|app|web)$/i, "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** @param {string} projectPath */
function findProjectLogo(projectPath) {
  for (const rel of LOGO_CANDIDATES) {
    const full = path.join(projectPath, rel);
    if (isValidLogoFile(full)) return full;
  }

  return findNestedLogo(projectPath);
}

/** Also check one level deep for monorepo web packages (e.g. *-website/public/logo.png). @param {string} projectPath */
function findNestedLogo(projectPath) {
  let entries;
  try {
    entries = fs.readdirSync(projectPath, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!isWalkable(entry)) continue;
    for (const rel of LOGO_CANDIDATES.slice(0, 6)) {
      const full = path.join(projectPath, entry.name, rel);
      if (isValidLogoFile(full)) return full;
    }
  }
  return null;
}

/** A folder that may hold a project: real, not hidden, not a build or package folder. @param {fs.Dirent} entry */
function isWalkable(entry) {
  return (
    entry.isDirectory() &&
    !entry.isSymbolicLink() &&
    !SKIP_DIRS.has(entry.name) &&
    !entry.name.startsWith(".")
  );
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
  const logosDir = path.join(publicDir, "logos");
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
  const byTitle = active.find((t) => /coordinator/i.test(String(t.title || "")));
  return byTitle || active[0] || null;
}

/** @param {string} projectPath */
function readTrelloConfig(projectPath) {
  const file = path.join(projectPath, "trello.json");
  if (!fs.existsSync(file)) return null;
  try {
    const data = asRecord(JSON.parse(fs.readFileSync(file, "utf8")));
    const board = String(data.board || "").trim();
    if (!board) return null;
    const parsed = new URL(board);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const everyMinutes = Number.parseInt(String(asRecord(data.timing).everyMinutes ?? 58), 10);
    return {
      trelloUrl: parsed.toString(),
      everyMinutes: Number.isFinite(everyMinutes) && everyMinutes > 0 ? everyMinutes : 58,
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
    if (entries.some((e) => e.isFile() && e.name === "trello.json")) {
      found.add(path.resolve(dir));
      return;
    }
    if (depth === maxDepth) return;
    for (const entry of entries) {
      if (!isWalkable(entry)) continue;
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

/** @param {string} dirName @param {Map<string, unknown>} taken */
function freeProjectId(dirName, taken) {
  const id = slugifyProjectId(dirName);
  return taken.has(id) ? slugifyProjectId(dirName.replace(/[^a-z0-9]+/gi, "-")) : id;
}

/** The coordinator thread of a board: the saved one, else the one that looks right. @param {string} projectPath @param {{ threadId: string } | null} existing @param {import('../types/internal.d.ts').DiscoverBoardsOptions["t3Client"]} t3Client */
async function findThread(projectPath, existing, t3Client) {
  const threadId = existing?.threadId || null;
  if (typeof t3Client?.listProjectThreads !== "function") {
    return { threadId, threadTitle: null };
  }
  const threads = await t3Client.listProjectThreads(projectPath);
  if (existing) {
    const matched = threads.find(
      (/** @type {{ threadId?: string }} */ t) => t.threadId === existing.threadId,
    );
    return { threadId, threadTitle: matched?.title || null };
  }
  const picked = pickCoordinatorThread(threads);
  return { threadId: picked?.threadId || null, threadTitle: picked?.title || null };
}

/** What an enabled board keeps from `targets.json`, else what its folder says. @param {string} dirName @param {import('../types/internal.d.ts').TargetEntry | null} existing @param {ReturnType<typeof readTrelloConfig>} trello */
function savedOrFound(dirName, existing, trello) {
  return {
    name: existing?.name || formatDisplayName(dirName),
    trelloUrl: existing?.trelloUrl || trello?.trelloUrl || "",
    everyMinutes: existing?.everyMinutes || trello?.everyMinutes || 58,
    logoUrl: existing?.logoUrl || null,
  };
}

/** @param {{ projectPath: string, existing: import('../types/internal.d.ts').TargetEntry | null, trello: ReturnType<typeof readTrelloConfig>, byId: Map<string, unknown>, t3Client: import('../types/internal.d.ts').DiscoverBoardsOptions["t3Client"] }} board */
async function describeBoard({ projectPath, existing, trello, byId, t3Client }) {
  const dirName = path.basename(projectPath);
  const thread = await findThread(projectPath, existing, t3Client);
  const kept = savedOrFound(dirName, existing, trello);
  return {
    id: existing ? existing.id : freeProjectId(dirName, byId),
    projectPath,
    ...thread,
    ...kept,
    logoSourcePath: findProjectLogo(projectPath),
    enabled: Boolean(existing),
    ready: Boolean(kept.trelloUrl && thread.threadId),
  };
}

/** @param {import('../types/internal.d.ts').DiscoverBoardsOptions} [options] */
export async function discoverBoards({ scanDirs = [], t3Client, existingTargets = [] } = {}) {
  const byPath = new Map(existingTargets.map((t) => [path.resolve(t.projectPath), t]));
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

    results.push(await describeBoard({ projectPath, existing, trello, byId, t3Client }));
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
      description: t.description || `Check the ${t.name} Trello board for updates.`,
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

/**
 * Adds the project of `args.project` to the targets, or replaces its entry, and copies its logo.
 * @param {{ args: Record<string, any>, projectPath: string, existing: Array<Record<string, unknown> & { id: string }>, targetsFile: string, publicDir: string, t3Bin: () => string, t3ClientFactory: (t3Bin: string) => { listProjectThreads: (projectPath: string) => Promise<import('../types/internal.d.ts').ThreadSummary[]> } }} options
 */
export async function registerProject({
  args,
  projectPath,
  existing,
  targetsFile,
  publicDir,
  t3Bin,
  t3ClientFactory,
}) {
  if (!fs.existsSync(projectPath)) {
    throw new Error(`Project path not found: ${projectPath}`);
  }

  const trello = readTrelloConfig(projectPath);
  const trelloUrl = args.board || trello?.trelloUrl;
  if (!trelloUrl) {
    throw new Error(`No Trello board URL found in ${projectPath}/trello.json (pass --board).`);
  }

  const dirName = path.basename(projectPath);
  const id = String(args.id || slugifyProjectId(dirName)).trim();
  const name = String(args.name || formatDisplayName(dirName)).trim();
  const everyMinutes = Number.parseInt(String(args.every || trello?.everyMinutes || 58), 10);

  let threadId = args.thread ? String(args.thread).trim() : "";
  if (!threadId) {
    const threads = await t3ClientFactory(t3Bin()).listProjectThreads(projectPath);
    const picked = pickCoordinatorThread(threads);
    if (!picked?.threadId) {
      throw new Error(
        `No T3 Code coordinator thread found for ${projectPath}. Create one first or pass --thread <threadId>.`,
      );
    }
    threadId = picked.threadId;
  }

  const logoSource = args.logo ? path.resolve(args.logo) : findProjectLogo(projectPath);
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
    everyMinutes: Number.isFinite(everyMinutes) && everyMinutes > 0 ? everyMinutes : 58,
  };

  saveTargetsFile(targetsFile, [...existing.filter((t) => t.id !== id), entry]);
  return { id, name, trelloUrl, logoUrl };
}
