import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { asRecord } from "./untrusted.mjs";

const execFileAsync = promisify(execFile);

const ACTIVE_THREAD_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** @param {string} projectPath */
function resolveGitDir(projectPath) {
  const dotGit = path.join(projectPath, ".git");
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) return dotGit;
    if (stat.isFile()) {
      const text = fs.readFileSync(dotGit, "utf8").trim();
      const match = /^gitdir:\s*(.+)$/.exec(text);
      if (match) {
        const gitDir = path.resolve(projectPath, match[1].trim());
        const commonDirFile = path.join(gitDir, "commondir");
        if (fs.existsSync(commonDirFile)) {
          const rel = fs.readFileSync(commonDirFile, "utf8").trim();
          return path.resolve(gitDir, rel);
        }
        return gitDir;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** @param {string} projectPath @param {number} everyMinutes @param {number} [nowMs] */
export function readCoordinatorLease(projectPath, everyMinutes, nowMs = Date.now()) {
  const gitDir = resolveGitDir(projectPath);
  if (!gitDir) return { live: false, runId: null, startedAt: null };

  const leasePath = path.join(gitDir, "trello-coordinator", "lease");
  try {
    const raw = asRecord(JSON.parse(fs.readFileSync(leasePath, "utf8")));
    const runId = typeof raw.runId === "string" ? raw.runId : null;
    const startedAt = typeof raw.startedAt === "string" ? raw.startedAt : null;
    if (!runId || !startedAt) {
      return { live: false, runId: null, startedAt: null };
    }
    const startedMs = Date.parse(startedAt);
    if (!Number.isFinite(startedMs)) {
      return { live: false, runId: null, startedAt: null };
    }
    const ttlMs = 2 * everyMinutes * 60 * 1000;
    const live = nowMs - startedMs < ttlMs;
    return {
      live,
      runId: live ? runId : null,
      startedAt: live ? startedAt : null,
    };
  } catch {
    return { live: false, runId: null, startedAt: null };
  }
}

/** What the thread has handed to others and still waits for. @param {import('../types/internal.d.ts').ThreadSummary | null | undefined} thread */
function delegatedWork(thread) {
  const pendingTaskCount = Array.isArray(thread?.pendingBackgroundTasks)
    ? thread.pendingBackgroundTasks.length
    : 0;
  const watchedPrCount = Array.isArray(thread?.pullRequests)
    ? thread.pullRequests.filter((pr) => pr && pr.watching === true).length
    : 0;
  const blockedOnThreadWait = Boolean(thread?.blockedOnThreadWait);
  return {
    pendingTaskCount,
    watchedPrCount,
    blockedOnThreadWait,
    any: pendingTaskCount > 0 || blockedOnThreadWait || watchedPrCount > 0,
  };
}

/** @param {import('../types/internal.d.ts').ThreadSummary | null | undefined} thread */
function isWaitingForInput(thread) {
  return Boolean(thread?.waitingForInput) || Number(thread?.pendingRequestCount || 0) > 0;
}

/** @param {import('../types/internal.d.ts').ThreadSummary | null | undefined} thread @param {import('../types/internal.d.ts').CoordinatorLease | null | undefined} lease */
export function summarizeThreadState(thread, lease) {
  const status = String(thread?.status || "unknown");
  const threadRunning = Boolean(thread?.activeRunId) || ACTIVE_THREAD_STATUSES.has(status);
  const delegated = delegatedWork(thread);
  const leaseLive = Boolean(lease?.live);
  const busy = threadRunning || delegated.any || status === "waiting" || leaseLive;

  return {
    status,
    latestRunId: thread?.latestRunId || null,
    updatedAt: thread?.updatedAt || null,
    threadRunning,
    pendingTaskCount: delegated.pendingTaskCount,
    watchedPrCount: delegated.watchedPrCount,
    blockedOnThreadWait: delegated.blockedOnThreadWait,
    waitingForInput: isWaitingForInput(thread),
    leaseLive,
    leaseStartedAt: lease?.startedAt || null,
    busy,
  };
}

/** @param {import('../types/internal.d.ts').T3ClientOptions} options */
export function createT3Client({
  t3Bin,
  execFileImpl = execFileAsync,
  readLeaseImpl = readCoordinatorLease,
  timeoutMs = 30000,
}) {
  const childEnv = {
    ...process.env,
    PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || "/usr/bin:/bin"}`,
  };

  /** @param {string[]} args @param {number} [customTimeoutMs] */
  async function runT3(args, customTimeoutMs = timeoutMs) {
    const { stdout } = await execFileImpl(t3Bin, args, {
      env: childEnv,
      timeout: customTimeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout;
  }

  return {
    /** @param {{ id: string, threadId: string, projectPath: string, everyMinutes: number }} target @param {number} [nowMs] */
    async inspectTarget(target, nowMs = Date.now()) {
      const stdout = await runT3(["thread", "show", "--messages", "0", "--json", target.threadId]);
      const parsed = JSON.parse(stdout);
      /** @type {import('../types/internal.d.ts').ThreadSummary} */
      const thread = asRecord(asRecord(parsed).thread || parsed);
      if (thread.threadId !== target.threadId) {
        throw new Error(`Coordinator thread not found for "${target.id}".`);
      }
      const lease = readLeaseImpl(target.projectPath, target.everyMinutes, nowMs);
      return summarizeThreadState(thread, lease);
    },

    /** @param {string} projectPath @returns {Promise<import('../types/internal.d.ts').ThreadSummary[]>} */
    async listProjectThreads(projectPath) {
      try {
        const stdout = await runT3(["thread", "list", "--project", projectPath, "--json"], 15000);
        const parsed = JSON.parse(stdout);
        const threads = Array.isArray(parsed) ? parsed : asRecord(parsed).threads;
        return Array.isArray(threads) ? threads.filter(Boolean).map(asRecord) : [];
      } catch {
        return [];
      }
    },

    /** @param {{ id: string, threadId: string, prompt?: string }} target */
    async triggerTarget(target) {
      if (!target.prompt) throw new Error("The coordinator prompt is missing.");
      await runT3(["thread", "send", target.threadId, target.prompt]);
    },
  };
}
