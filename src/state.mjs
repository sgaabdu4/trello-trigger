import { EventEmitter } from "node:events";
import { errorText } from "./untrusted.mjs";

/** @typedef {import('../types/internal.d.ts').TargetEntry} TargetEntry */
/** @typedef {import('../types/internal.d.ts').RunState} RunState */
/** @typedef {import('../types/internal.d.ts').ManagerEvent} ManagerEvent */
/** @typedef {ReturnType<typeof import('./t3.mjs').summarizeThreadState>} ThreadState */

export class ConflictError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ConflictError";
    this.statusCode = 409;
  }
}

export class NotFoundError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "NotFoundError";
    this.statusCode = 404;
  }
}

export class ServiceUnavailableError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ServiceUnavailableError";
    this.statusCode = 503;
  }
}

/** @param {TargetEntry} target @returns {RunState} */
function createInitialState(target) {
  return {
    target,
    phase: "idle",
    startedAt: null,
    lastCompletedAt: null,
    lastDurationMs: null,
    lastOutcome: null,
    lastUpdatedAt: null,
    cooldownUntil: null,
    activeTaskCount: 0,
    watchedPrCount: 0,
    leaseLive: false,
    hostOnline: true,
    errorMessage: null,
    // Internal run tracking (never sent verbatim to clients)
    _latestRunId: null,
    _baselineRunId: null,
    _sawRunStart: false,
    _notifyOnFinish: false,
    _settleCount: 0,
    _consecutiveErrors: 0,
    _triggerSentAtMs: null,
    _startedBy: null,
  };
}

/** @param {import('../types/internal.d.ts').CoordinatorManagerOptions} options */
export function createCoordinatorManager({
  targets: initialTargets,
  t3Client,
  notifier,
  ownerName = "the owner",
  pollActiveMs = 5000,
  pollWatchedIdleMs = 30000,
  settlePolls = 2,
  startTimeoutMs = 90000,
  cooldownMs = 60000,
  now = () => Date.now(),
  logger = console,
}) {
  const emitter = new EventEmitter();
  let targets = [...initialTargets];
  /** @type {Map<string, TargetEntry>} */
  const targetMap = new Map();
  /** @type {Map<string, RunState>} */
  const stateMap = new Map();
  const triggerLocks = new Set();

  for (const target of targets) {
    targetMap.set(target.id, target);
    stateMap.set(target.id, createInitialState(target));
  }

  /** @type {ReturnType<typeof setTimeout> | null} */
  let pollTimer = null;
  let pollInFlight = false;
  let stopped = false;
  let watcherCount = 0;
  let lastFullPollAtMs = 0;

  /** @param {RunState} s @returns {import('../types/internal.d.ts').TargetView} */
  function toPublicView(s) {
    return {
      id: s.target.id,
      name: s.target.name,
      logoUrl: s.target.logoUrl || null,
      description: s.target.description,
      trelloUrl: s.target.trelloUrl,
      phase: s.phase,
      busy: s.phase === "starting" || s.phase === "checking" || s.phase === "working",
      startedAt: s.startedAt,
      lastCompletedAt: s.lastCompletedAt,
      lastDurationMs: s.lastDurationMs,
      lastOutcome: s.lastOutcome,
      cooldownUntil:
        s.cooldownUntil && s.cooldownUntil > now() ? new Date(s.cooldownUntil).toISOString() : null,
      activeTaskCount: s.activeTaskCount,
      watchedPrCount: s.watchedPrCount,
      hostOnline: s.hostOnline,
      errorMessage: s.errorMessage,
    };
  }

  function getSnapshot() {
    return {
      serverTime: new Date(now()).toISOString(),
      targets: targets.flatMap((t) => {
        const s = stateMap.get(t.id);
        return s ? [toPublicView(s)] : [];
      }),
    };
  }

  function getTargets() {
    return [...targets];
  }

  /** @param {string} [eventType] @param {import('../types/internal.d.ts').ManagerEventData | null} [payload] */
  function emitUpdate(eventType = "state", payload = null) {
    emitter.emit("event", {
      type: eventType,
      data: payload || getSnapshot(),
    });
  }

  function getActiveTargetIds() {
    const ids = [];
    for (const s of stateMap.values()) {
      if (
        s.phase === "starting" ||
        s.phase === "checking" ||
        s.phase === "working" ||
        s.phase === "waiting_owner"
      ) {
        ids.push(s.target.id);
      }
    }
    return ids;
  }

  function scheduleNextPoll() {
    if (stopped) return;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    const activeIds = getActiveTargetIds();
    const anyOfflineOrErrored = Array.from(stateMap.values()).some(
      (s) => !s.hostOnline || s._consecutiveErrors > 0,
    );
    if (activeIds.length > 0) {
      // Only poll active project(s) while work is running
      pollTimer = setTimeout(() => {
        pollAll({ onlyIds: getActiveTargetIds() }).catch((err) => {
          logger.error(`[poll] Unexpected error: ${errorText(err)}`);
        });
      }, pollActiveMs);
    } else if (anyOfflineOrErrored && watcherCount > 0) {
      // Recover quickly from a transient T3 timeout while a user is watching
      pollTimer = setTimeout(() => {
        pollAll().catch((err) => {
          logger.error(`[poll] Unexpected error: ${errorText(err)}`);
        });
      }, 10000);
    } else if (watcherCount > 0 && targets.length > 0) {
      // Gently refresh only while a user has the page open
      pollTimer = setTimeout(() => {
        pollAll().catch((err) => {
          logger.error(`[poll] Unexpected error: ${errorText(err)}`);
        });
      }, pollWatchedIdleMs);
    } else {
      // Zero active runs and zero open tabs -> sleep completely (0% CPU)
      return;
    }
    if (typeof pollTimer.unref === "function") {
      pollTimer.unref();
    }
  }

  /** @param {ThreadState} summary @returns {RunState['phase']} */
  function deriveBusyPhase(summary) {
    if (summary.waitingForInput) return "waiting_owner";
    if (
      summary.status === "waiting" ||
      summary.pendingTaskCount > 0 ||
      summary.watchedPrCount > 0 ||
      summary.blockedOnThreadWait ||
      (summary.leaseLive && !summary.threadRunning)
    ) {
      return "working";
    }
    return "checking";
  }

  /** @param {RunState} s @param {ThreadState} summary */
  function recordSighting(s, summary) {
    s._consecutiveErrors = 0;
    s.hostOnline = true;
    s.errorMessage = null;
    s._latestRunId = summary.latestRunId;
    s.lastUpdatedAt = summary.updatedAt;
    s.activeTaskCount = summary.pendingTaskCount;
    s.watchedPrCount = summary.watchedPrCount;
    s.leaseLive = summary.leaseLive;
  }

  /** @param {RunState} s */
  function forgetRun(s) {
    s._notifyOnFinish = false;
    s._triggerSentAtMs = null;
    s._baselineRunId = null;
  }

  /** A run was asked for and has not been seen yet. @param {RunState} s @param {ThreadState} summary @param {number} currentMs */
  function followStart(s, summary, currentMs) {
    const runIdAdvanced =
      s._baselineRunId !== null &&
      summary.latestRunId !== null &&
      summary.latestRunId !== s._baselineRunId;
    if (summary.busy || runIdAdvanced) {
      s._sawRunStart = true;
      // A run that started and already completed before this poll counts as one idle poll.
      s._settleCount = summary.busy ? 0 : 1;
      s.phase = summary.busy ? deriveBusyPhase(summary) : "checking";
    } else if (s._triggerSentAtMs !== null && currentMs - s._triggerSentAtMs > startTimeoutMs) {
      s.phase = "idle";
      s.startedAt = null;
      forgetRun(s);
      s.errorMessage = `Run did not start within 90s. Try again or check with ${ownerName}.`;
    }
  }

  /** Records the end of a run and tells whoever asked for it. @param {string} id @param {RunState} s @param {ThreadState} summary @param {number} currentMs */
  async function finishRun(id, s, summary, currentMs) {
    const startedMs = s.startedAt ? Date.parse(s.startedAt) : currentMs;
    const durationMs = Number.isFinite(startedMs) ? Math.max(0, currentMs - startedMs) : null;
    const outcome =
      summary.status === "failed" || summary.status === "interrupted"
        ? summary.status
        : "completed";
    const shouldNotify = s._notifyOnFinish;

    s.phase = "idle";
    s.startedAt = null;
    s.lastCompletedAt = new Date(currentMs).toISOString();
    s.lastDurationMs = durationMs;
    s.lastOutcome = outcome;
    s.cooldownUntil = shouldNotify && cooldownMs > 0 ? currentMs + cooldownMs : null;
    s._settleCount = 0;
    s._sawRunStart = false;
    forgetRun(s);

    if (!shouldNotify) return false;
    logger.info(`[run] ${id} finished (${outcome}, ${durationMs ?? 0}ms)`);
    emitUpdate("finished", { target: toPublicView(s), snapshot: getSnapshot() });
    await notifier.notifyFinished({ target: s.target, durationMs, outcome });
    return true;
  }

  /** Returns true when the run ended and its finish was announced. @param {string} id @param {RunState} s @param {ThreadState} summary @param {number} currentMs */
  async function followRun(id, s, summary, currentMs) {
    if (summary.waitingForInput) {
      s.phase = "waiting_owner";
      s._settleCount = 0;
    } else if (summary.busy) {
      s.phase = deriveBusyPhase(summary);
      s._settleCount = 0;
    } else {
      s._settleCount += 1;
      if (s._settleCount >= settlePolls) return finishRun(id, s, summary, currentMs);
    }
    return false;
  }

  /** Detect externally started work so the UI locks the Start button. @param {RunState} s @param {ThreadState} summary @param {number} currentMs */
  function noticeOutsideRun(s, summary, currentMs) {
    if (summary.waitingForInput) {
      s.phase = "waiting_owner";
      s.startedAt =
        summary.leaseStartedAt || summary.updatedAt || new Date(currentMs).toISOString();
      s._notifyOnFinish = false;
    } else if (summary.busy) {
      s.phase = deriveBusyPhase(summary);
      s.startedAt = summary.leaseStartedAt || new Date(currentMs).toISOString();
      s._notifyOnFinish = false;
      s._settleCount = 0;
    }
  }

  /** @param {RunState} s @param {string} id @param {unknown} err */
  function recordInspectFailure(s, id, err) {
    s._consecutiveErrors += 1;
    logger.error(`[t3] Inspect failed for ${id} (${s._consecutiveErrors}/3): ${errorText(err)}`);
    if (s._consecutiveErrors >= 3) {
      s.hostOnline = false;
      s.errorMessage = "T3 Code on the host is offline or unreachable.";
    }
  }

  /** @param {string} id */
  async function reconcileTarget(id) {
    const s = stateMap.get(id);
    if (!s) return false;
    const prevSerialized = JSON.stringify(toPublicView(s));
    const changed = () => JSON.stringify(toPublicView(s)) !== prevSerialized;
    const currentMs = now();

    let summary;
    try {
      summary = await t3Client.inspectTarget(s.target, currentMs);
    } catch (err) {
      recordInspectFailure(s, id, err);
      return changed();
    }

    recordSighting(s, summary);
    if (s.phase === "starting") {
      followStart(s, summary, currentMs);
    } else if (s.phase === "checking" || s.phase === "working" || s.phase === "waiting_owner") {
      if (await followRun(id, s, summary, currentMs)) return true;
    } else {
      noticeOutsideRun(s, summary, currentMs);
    }
    return changed();
  }

  /** @param {{ forceEmit?: boolean, onlyIds?: string[] | null }} [options] */
  async function pollAll({ forceEmit = false, onlyIds = null } = {}) {
    if (pollInFlight) return getSnapshot();
    pollInFlight = true;
    try {
      const targetIds =
        Array.isArray(onlyIds) && onlyIds.length > 0
          ? onlyIds.filter((id) => stateMap.has(id))
          : targets.map((t) => t.id);
      // Run sequentially so we never spawn multiple heavy t3 CLIs at once
      let anyChanged = false;
      for (const id of targetIds) {
        const changed = await reconcileTarget(id);
        if (changed) anyChanged = true;
      }
      if (!onlyIds) {
        lastFullPollAtMs = now();
      }
      if (anyChanged || forceEmit) {
        emitUpdate("state");
      }
      return getSnapshot();
    } finally {
      pollInFlight = false;
      scheduleNextPoll();
    }
  }

  async function refreshIfStale(maxAgeMs = 5000) {
    if (now() - lastFullPollAtMs < maxAgeMs) {
      return getSnapshot();
    }
    return pollAll();
  }

  /** @param {TargetEntry[]} nextTargets */
  function assertCanReloadTargets(nextTargets) {
    const nextIds = new Set(nextTargets.map((t) => t.id));
    for (const [id, s] of stateMap.entries()) {
      if (!nextIds.has(id)) {
        const isBusy =
          triggerLocks.has(id) ||
          s.phase === "starting" ||
          s.phase === "checking" ||
          s.phase === "working";
        if (isBusy) {
          throw new ConflictError(
            `${s.target.name} is currently running and cannot be removed yet.`,
          );
        }
      }
    }
  }

  /** @param {TargetEntry[]} nextTargets */
  function reloadTargets(nextTargets) {
    assertCanReloadTargets(nextTargets);
    const nextIds = new Set(nextTargets.map((t) => t.id));

    const addedIds = [];
    for (const id of Array.from(stateMap.keys())) {
      if (!nextIds.has(id)) {
        stateMap.delete(id);
        targetMap.delete(id);
      }
    }

    targets = [...nextTargets];
    for (const target of targets) {
      targetMap.set(target.id, target);
      const existing = stateMap.get(target.id);
      if (existing) {
        existing.target = target;
      } else {
        stateMap.set(target.id, createInitialState(target));
        addedIds.push(target.id);
      }
    }

    emitUpdate("state");
    if (addedIds.length > 0 && !stopped) {
      pollAll({ onlyIds: addedIds }).catch((err) => {
        logger.error(`[reload] Initial poll for new targets failed: ${errorText(err)}`);
      });
    } else {
      scheduleNextPoll();
    }
    return getSnapshot();
  }

  /** @param {number} count */
  function setWatcherCount(count) {
    const prev = watcherCount;
    watcherCount = Math.max(0, Number(count) || 0);
    if (watcherCount > 0 && prev === 0) {
      refreshIfStale(5000).catch((err) => {
        logger.error(`[poll] Watcher refresh failed: ${errorText(err)}`);
      });
    } else {
      scheduleNextPoll();
    }
  }

  /** @param {string} id @param {{ requestedBy?: string | null }} [options] */
  async function trigger(id, { requestedBy = null } = {}) {
    const target = targetMap.get(id);
    const s = stateMap.get(id);
    if (!target || !s) {
      throw new NotFoundError(`Unknown project "${id}".`);
    }
    if (triggerLocks.has(id)) {
      throw new ConflictError(`${target.name} is already starting.`);
    }

    triggerLocks.add(id);
    try {
      if (s.phase === "starting" || s.phase === "checking" || s.phase === "working") {
        throw new ConflictError(`${target.name} is already running.`);
      }
      if (s.cooldownUntil && s.cooldownUntil > now()) {
        const secs = Math.max(1, Math.ceil((s.cooldownUntil - now()) / 1000));
        throw new ConflictError(
          `${target.name} just finished. Please wait ${secs}s before starting another check.`,
        );
      }

      // Live check right before triggering so we never queue over an active run
      let preCheck;
      try {
        preCheck = await t3Client.inspectTarget(target, now());
      } catch (err) {
        s.hostOnline = false;
        s.errorMessage = "T3 Code on the host is offline or unreachable.";
        emitUpdate("state");
        logger.error(`[trigger] Pre-check failed for ${id}: ${errorText(err)}`);
        throw new ServiceUnavailableError(
          `T3 Code on the host is currently offline. Please check with ${ownerName}.`,
        );
      }

      if (preCheck.busy) {
        s.hostOnline = true;
        s.errorMessage = null;
        s.phase = deriveBusyPhase(preCheck);
        s.startedAt = s.startedAt || preCheck.leaseStartedAt || new Date(now()).toISOString();
        s.activeTaskCount = preCheck.pendingTaskCount;
        s.watchedPrCount = preCheck.watchedPrCount;
        s.leaseLive = preCheck.leaseLive;
        emitUpdate("state");
        throw new ConflictError(`${target.name} is already running.`);
      }

      const startMs = now();
      try {
        await t3Client.triggerTarget(target);
      } catch (err) {
        logger.error(`[trigger] Failed to send to ${id}: ${errorText(err)}`);
        throw new ServiceUnavailableError(
          `Could not start ${target.name}. Please try again or check with ${ownerName}.`,
        );
      }

      s.hostOnline = true;
      s.errorMessage = null;
      s.phase = "starting";
      s.startedAt = new Date(startMs).toISOString();
      s._baselineRunId = preCheck.latestRunId;
      s._latestRunId = preCheck.latestRunId;
      s._sawRunStart = false;
      s._notifyOnFinish = true;
      s._settleCount = 0;
      s._triggerSentAtMs = startMs;
      s._startedBy = requestedBy;

      logger.info(`[trigger] Started ${id}${requestedBy ? ` (by ${requestedBy})` : ""}`);
      emitUpdate("state");
      scheduleNextPoll();
      return toPublicView(s);
    } finally {
      triggerLocks.delete(id);
    }
  }

  function start() {
    stopped = false;
    pollAll({ forceEmit: true }).catch((err) => {
      logger.error(`[startup] Initial poll failed: ${errorText(err)}`);
    });
  }

  function stop() {
    stopped = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  /** @param {(event: ManagerEvent) => void} listener */
  function subscribe(listener) {
    emitter.on("event", listener);
    return () => emitter.off("event", listener);
  }

  return {
    getSnapshot,
    getTargets,
    assertCanReloadTargets,
    reloadTargets,
    pollAll,
    refreshIfStale,
    setWatcherCount,
    trigger,
    start,
    stop,
    subscribe,
  };
}
