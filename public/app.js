/** @typedef {import('../types/internal.d.ts').TargetView} TargetView */
/** @typedef {import('../types/internal.d.ts').CardView} CardView */
/** @typedef {import('../types/internal.d.ts').PageState} PageState */
/** @typedef {import('../types/internal.d.ts').ServerReply} ServerReply */

/** @typedef {import('../types/internal.d.ts').InstallPromptEvent} InstallPromptEvent */

/** @param {string} id */
function pageElement(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The page has no element "${id}".`);
  return element;
}

/** @param {string} id */
function pageButton(id) {
  const element = pageElement(id);
  if (!("disabled" in element)) throw new Error(`"${id}" is not a button.`);
  return element;
}

/** @param {Event} event @param {string} action */
function clickedButton(event, action) {
  if (!(event.target instanceof Element)) return null;
  const button = event.target.closest("button");
  return button?.dataset.action === action ? button : null;
}

/** @param {unknown} value */
function isNamed(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "name" in value &&
    typeof value.name === "string"
  );
}

/** @param {unknown} value */
function isNamedList(value) {
  return Array.isArray(value) && value.every(isNamed);
}

/** @param {unknown} value @returns {value is ServerReply} */
function isServerReply(value) {
  if (typeof value !== "object" || value === null) return false;
  return (
    (!("targets" in value) || isNamedList(value.targets)) &&
    (!("boards" in value) || isNamedList(value.boards)) &&
    (!("target" in value) || isNamed(value.target)) &&
    (!("snapshot" in value) || isServerReply(value.snapshot))
  );
}

/** @param {string} text */
function parseReply(text) {
  const reply = JSON.parse(text);
  if (!isServerReply(reply)) throw new Error("Unexpected reply.");
  return reply;
}

/** @param {Response} res @returns {Promise<ServerReply>} */
async function readReply(res) {
  try {
    return parseReply(await res.text());
  } catch {
    return {};
  }
}

/** @param {unknown} value @returns {value is typeof AudioContext} */
function isAudioContext(value) {
  return typeof value === "function";
}

/** @param {Event} event @returns {event is InstallPromptEvent} */
function isInstallPrompt(event) {
  return "prompt" in event && typeof event.prompt === "function";
}

const cardsGrid = pageElement("cards-grid");
const connectionPill = pageElement("connection-pill");
const connectionLabel = pageElement("connection-label");
const emailStatusText = pageElement("email-status-text");
const testEmailBtn = pageButton("test-email-btn");
const testEmailSep = pageElement("test-email-sep");
const browserNotifyBtn = pageElement("browser-notify-btn");
const browserNotifySep = pageElement("browser-notify-sep");
const manageBtn = pageElement("manage-btn");
const manageSep = pageElement("manage-sep");
const signOutBtn = pageButton("sign-out-btn");
const signOutSep = pageElement("sign-out-sep");
const installBtn = pageElement("install-btn");
const manageBackdrop = pageElement("manage-backdrop");
const manageList = pageElement("manage-list");
const manageRefreshBtn = pageButton("manage-refresh-btn");
const manageCloseBtn = pageElement("manage-close-btn");
const toastStack = pageElement("toast-stack");

/** @type {PageState} */
const state = {
  targets: [],
  ownerName: "the owner",
  isAdmin: false,
  manageBoards: [],
  manageLoading: false,
  manageBusyIds: new Set(),
  lastRenderedSignature: "",
  pendingStartIds: new Set(),
  justFinishedIds: new Map(),
  notifications: null,
  deferredInstallPrompt: null,
  eventSource: null,
  clockTimer: null,
};

/** @param {string | null | undefined} text */
function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** @param {number} ms */
function formatClockParts(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  if (hrs > 0) {
    return `${hrs}<span class="timer-colon">:</span>${pad(mins)}<span class="timer-colon">:</span>${pad(secs)}`;
  }
  return `${pad(mins)}<span class="timer-colon">:</span>${pad(secs)}`;
}

/** @param {number | null | undefined} ms */
function formatDurationWords(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/** @param {string} message @param {string} [tone] */
function showToast(message, tone = "default") {
  const el = document.createElement("div");
  el.className = "toast";
  el.dataset.tone = tone;
  el.textContent = message;
  toastStack.appendChild(el);
  setTimeout(() => {
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 220);
  }, 3800);
}

function playFinishChime() {
  try {
    const AudioCtx =
      window.AudioContext || ("webkitAudioContext" in window && window.webkitAudioContext);
    if (!isAudioContext(AudioCtx)) return;
    const ctx = new AudioCtx();
    [587.33, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.12;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.36);
    });
  } catch {
    // Ignore autoplay blocks
  }
}

/** @param {TargetView} target */
function sendBrowserNotification(target) {
  if (!("Notification" in window) || Notification.permission !== "granted") {
    return;
  }
  const dur = formatDurationWords(target.lastDurationMs);
  const notification = new Notification(`${target.name} — Done`, {
    body: dur ? `Finished in ${dur}. Open Trello.` : "Finished. Open Trello.",
    icon: "/icon-192.png",
    tag: `trello-trigger-${target.id}`,
  });
  notification.onclick = () => {
    window.open(target.trelloUrl, "_blank", "noopener,noreferrer");
    notification.close();
  };
}

function spinnerSvg() {
  return `<svg class="orbital-spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle class="track" cx="12" cy="12" r="9" stroke-width="2.8"></circle>
    <circle class="arc" cx="12" cy="12" r="9" stroke-width="2.8"></circle>
  </svg>`;
}

function playIconSvg() {
  return `<svg class="play-icon" viewBox="0 0 20 20" width="14" height="14" fill="none" aria-hidden="true">
    <path d="M6 4.75v10.5L15.25 10 6 4.75Z" fill="currentColor"></path>
  </svg>`;
}

function externalIconSvg() {
  return `<svg class="ext-icon" viewBox="0 0 20 20" width="14" height="14" fill="none" aria-hidden="true">
    <path d="M6.5 13.5 14 6m0 0H8.5M14 6v5.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path>
  </svg>`;
}

function checkSvg() {
  return `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true">
    <path class="check-path" d="M4.5 10.5 8.25 14.25 15.5 6.5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></path>
  </svg>`;
}

/** @param {TargetView} target */
function projectLogoHtml(target) {
  if (target.logoUrl) {
    return `<div class="project-logo"><img src="${escapeHtml(target.logoUrl)}?v=1" alt="${escapeHtml(target.name)} logo" width="38" height="38" /></div>`;
  }
  const initial = (target.name || "?").trim().charAt(0).toUpperCase();
  return `<div class="project-logo"><span class="project-logo-fallback">${escapeHtml(initial)}</span></div>`;
}

/** @param {string | undefined} stepState @param {number} num */
function nodeContent(stepState, num) {
  if (stepState === "done") return checkSvg();
  if (stepState === "active") return spinnerSvg();
  return String(num);
}

/** @param {TargetView} target @returns {CardView} */
function getViewModel(target) {
  const isStartingLocally = state.pendingStartIds.has(target.id);
  const phase = isStartingLocally && target.phase === "idle" ? "starting" : target.phase;

  if (!target.hostOnline) {
    return {
      mode: "offline",
      phase: "error",
      tone: "error",
      pillLabel: "Offline",
      showFlow: false,
      busy: false,
      justFinished: false,
    };
  }
  return runViewModel(phase) || restViewModel(target, phase);
}

/** A card with a run under way, or null when nothing runs. @param {string} phase @returns {CardView | null} */
function runViewModel(phase) {
  if (phase === "starting" || phase === "checking") {
    return {
      mode: "running",
      phase,
      tone: "checking",
      pillLabel: phase === "starting" ? "Starting" : "Checking",
      showFlow: true,
      nodes: ["active", "pending", "pending"],
      segments: ["active", "pending"],
      busy: true,
      justFinished: false,
    };
  }

  if (phase === "working") {
    return {
      mode: "running",
      phase,
      tone: "working",
      pillLabel: "Working",
      showFlow: true,
      nodes: ["done", "active", "pending"],
      segments: ["done", "active"],
      busy: true,
      justFinished: false,
    };
  }

  if (phase === "waiting_owner") return waitingViewModel(phase);
  return null;
}

/** @param {string} phase @returns {CardView} */
function waitingViewModel(phase) {
  const ownerLabel =
    state.ownerName && state.ownerName.toLowerCase() !== "the owner"
      ? `Waiting on ${state.ownerName}`
      : "Waiting on owner";
  return {
    mode: "waiting",
    phase,
    tone: "waiting",
    pillLabel: ownerLabel,
    showFlow: true,
    nodes: ["done", "active", "pending"],
    segments: ["done", "pending"],
    busy: false,
    justFinished: false,
  };
}

/** A card at rest: just finished, or idle. @param {TargetView} target @param {string} phase @returns {CardView} */
function restViewModel(target, phase) {
  const idle = phase === "idle";
  const cooldownMs =
    target.cooldownUntil && idle ? Math.max(0, Date.parse(target.cooldownUntil) - Date.now()) : 0;
  const cooldownSec = Math.ceil(cooldownMs / 1000);

  if (state.justFinishedIds.has(target.id) && idle) {
    const problem = target.lastOutcome === "failed" || target.lastOutcome === "interrupted";
    return {
      mode: "done",
      phase: "idle",
      tone: problem ? "working" : "done",
      pillLabel: problem ? "Stopped" : "Done",
      showFlow: true,
      nodes: ["done", "done", "done"],
      segments: ["done", "done"],
      cooldownSec,
      busy: false,
      justFinished: true,
    };
  }

  return {
    mode: "idle",
    phase: "idle",
    tone: "idle",
    pillLabel: "Idle",
    showFlow: false,
    cooldownSec,
    busy: false,
    justFinished: false,
  };
}

/** @param {CardView} vm */
function buildFlowHtml(vm) {
  if (!vm.showFlow || !vm.nodes || !vm.segments) return "";
  const [n1, n2, n3] = vm.nodes;
  const [s1, s2] = vm.segments;

  return `
    <div class="flow-steps" data-tone="${escapeHtml(vm.tone)}">
      <div class="flow-step">
        <div class="flow-node" data-state="${n1}">${nodeContent(n1, 1)}</div>
        <div class="flow-segment" data-state="${s1}" aria-hidden="true"><div class="flow-segment-fill"></div></div>
        <span class="flow-label" data-state="${n1}">Check</span>
      </div>
      <div class="flow-step">
        <div class="flow-node" data-state="${n2}">${nodeContent(n2, 2)}</div>
        <div class="flow-segment" data-state="${s2}" aria-hidden="true"><div class="flow-segment-fill"></div></div>
        <span class="flow-label" data-state="${n2}">Work</span>
      </div>
      <div class="flow-step">
        <div class="flow-node" data-state="${n3}">${nodeContent(n3, 3)}</div>
        <span class="flow-label" data-state="${n3}">Done</span>
      </div>
    </div>
  `;
}

/** @param {TargetView} target @param {CardView} vm */
function buildActionsHtml(target, vm) {
  const { cooldownSec = 0 } = vm;
  if (vm.mode === "running" || vm.mode === "waiting") {
    return `
      <div class="card-actions">
        <a
          class="secondary-btn full"
          href="${escapeHtml(target.trelloUrl)}"
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>Open Trello</span>
          ${externalIconSvg()}
        </a>
      </div>
    `;
  }

  if (vm.mode === "done") {
    return `
      <div class="card-actions">
        <a
          class="primary-btn"
          data-tone="done"
          href="${escapeHtml(target.trelloUrl)}"
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>Open Trello</span>
          ${externalIconSvg()}
        </a>
        <button
          class="secondary-btn"
          type="button"
          data-action="start"
          data-target-id="${escapeHtml(target.id)}"
          ${cooldownSec > 0 ? "disabled" : ""}
        >
          <span data-btn-label-for="${escapeHtml(target.id)}">${
            cooldownSec > 0 ? `Wait ${cooldownSec}s` : "Run again"
          }</span>
        </button>
      </div>
    `;
  }

  const disabled = vm.mode === "offline" || cooldownSec > 0;
  const label =
    vm.mode === "offline"
      ? "Host Offline"
      : cooldownSec > 0
        ? `Wait ${cooldownSec}s`
        : "Start Check";

  return `
    <div class="card-actions">
      <button
        class="primary-btn"
        type="button"
        data-action="start"
        data-target-id="${escapeHtml(target.id)}"
        ${disabled ? "disabled" : ""}
      >
        ${vm.mode === "offline" ? "" : playIconSvg()}
        <span data-btn-label-for="${escapeHtml(target.id)}">${escapeHtml(label)}</span>
      </button>
      <a
        class="secondary-btn"
        href="${escapeHtml(target.trelloUrl)}"
        target="_blank"
        rel="noopener noreferrer"
      >
        <span>Trello</span>
        ${externalIconSvg()}
      </a>
    </div>
  `;
}

/** @param {TargetView} target @param {number} index */
function buildCardHtml(target, index) {
  const vm = getViewModel(target);
  const elapsedMs =
    vm.busy && target.startedAt ? Math.max(0, Date.now() - Date.parse(target.startedAt)) : null;

  const errorBannerHtml = target.errorMessage
    ? `<div class="error-banner">${escapeHtml(target.errorMessage)}</div>`
    : "";

  const delayClass = `delay-${Math.min(index + 1, 3)}`;

  return `
    <article
      class="card animate-in ${delayClass}"
      data-id="${escapeHtml(target.id)}"
      data-phase="${escapeHtml(vm.phase)}"
      data-online="${target.hostOnline ? "true" : "false"}"
      data-just-finished="${vm.justFinished ? "true" : "false"}"
    >
      <div class="card-header">
        <div class="card-title-row">
          ${projectLogoHtml(target)}
          <h2 class="card-name">${escapeHtml(target.name)}</h2>
        </div>
        <div class="header-right">
          ${
            elapsedMs !== null
              ? `<span class="timer-text" data-timer-for="${escapeHtml(target.id)}">${formatClockParts(elapsedMs)}</span>`
              : ""
          }
          <span class="status-pill" data-tone="${escapeHtml(vm.tone)}">
            <span class="status-dot" aria-hidden="true"></span>
            <span>${escapeHtml(vm.pillLabel)}</span>
          </span>
        </div>
      </div>

      ${buildFlowHtml(vm)}
      ${errorBannerHtml}
      ${buildActionsHtml(target, vm)}
    </article>
  `;
}

function syncClockTimer() {
  const needsTick =
    !document.hidden &&
    state.targets.some(
      (t) =>
        t.phase === "starting" ||
        t.phase === "checking" ||
        t.phase === "working" ||
        state.pendingStartIds.has(t.id) ||
        Boolean(t.cooldownUntil),
    );
  if (needsTick && !state.clockTimer) {
    state.clockTimer = setInterval(tickLiveClocks, 1000);
  } else if (!needsTick && state.clockTimer) {
    clearInterval(state.clockTimer);
    state.clockTimer = null;
  }
}

function renderCards({ force = false } = {}) {
  const sig = JSON.stringify({
    targets: state.targets,
    ownerName: state.ownerName,
    isAdmin: state.isAdmin,
    pending: Array.from(state.pendingStartIds),
    finished: Array.from(state.justFinishedIds.keys()),
  });
  if (!force && sig === state.lastRenderedSignature) {
    syncClockTimer();
    return;
  }
  state.lastRenderedSignature = sig;

  if (!state.targets.length) {
    cardsGrid.innerHTML = `
      <article class="card empty-card animate-in delay-1">
        <p class="empty-title">No boards enabled yet</p>
        ${
          state.isAdmin
            ? '<button class="primary-btn" type="button" data-action="open-manage"><span>Add boards</span></button>'
            : ""
        }
      </article>
    `;
    syncClockTimer();
    return;
  }

  const alreadyRendered = cardsGrid.querySelector(".card:not(.empty-card)") !== null;
  cardsGrid.innerHTML = state.targets.map((target, index) => buildCardHtml(target, index)).join("");

  if (alreadyRendered) {
    for (const card of cardsGrid.querySelectorAll(".card")) {
      card.classList.remove("animate-in");
    }
  }

  syncClockTimer();
}

function tickLiveClocks() {
  let needsRerender = false;
  for (const target of state.targets) {
    const timerEl = document.querySelector(`[data-timer-for="${CSS.escape(target.id)}"]`);
    if (timerEl && target.startedAt) {
      const elapsed = Math.max(0, Date.now() - Date.parse(target.startedAt));
      timerEl.innerHTML = formatClockParts(elapsed);
    }
    if (target.cooldownUntil && target.phase === "idle") {
      const leftMs = Date.parse(target.cooldownUntil) - Date.now();
      const labelEl = document.querySelector(`[data-btn-label-for="${CSS.escape(target.id)}"]`);
      if (leftMs <= 0) {
        target.cooldownUntil = null;
        needsRerender = true;
      } else if (labelEl) {
        labelEl.textContent = `Wait ${Math.ceil(leftMs / 1000)}s`;
      }
    }
  }
  if (needsRerender) renderCards();
}

function updateFooterControls() {
  const info = state.notifications;
  if (info?.enabled) {
    emailStatusText.textContent = "Email alerts on";
    testEmailBtn.classList.remove("hidden");
    testEmailSep.classList.remove("hidden");
  } else {
    emailStatusText.textContent = "Email alerts off";
    testEmailBtn.classList.add("hidden");
    testEmailSep.classList.add("hidden");
  }

  const askBrowser = "Notification" in window && Notification.permission === "default";
  browserNotifyBtn.classList.toggle("hidden", !askBrowser);
  browserNotifySep.classList.toggle("hidden", !askBrowser);
}

/** @param {ServerReply} snapshot */
function applySnapshot(snapshot) {
  if (!Array.isArray(snapshot.targets)) return;
  for (const t of snapshot.targets) {
    if (t.phase !== "idle") {
      state.pendingStartIds.delete(t.id);
      state.justFinishedIds.delete(t.id);
    }
  }
  state.targets = snapshot.targets;
  renderCards();
}

/** @param {ServerReply} data */
function applyFullStatusPayload(data) {
  state.ownerName = data.ownerName || "the owner";
  state.isAdmin = Boolean(data.isAdmin);
  state.notifications = data.notifications || null;
  manageBtn.classList.toggle("hidden", !state.isAdmin);
  manageSep.classList.toggle("hidden", !state.isAdmin);
  signOutBtn.classList.toggle("hidden", !data.canSignOut);
  signOutSep.classList.toggle("hidden", !data.canSignOut);
  updateFooterControls();
  applySnapshot(data);
}

function renderManageList() {
  if (state.manageLoading) {
    manageList.innerHTML = '<div class="manage-empty">Scanning host projects…</div>';
    return;
  }
  if (!state.manageBoards.length) {
    manageList.innerHTML =
      '<div class="manage-empty">No projects with trello.json found in SCAN_DIRS.</div>';
    return;
  }
  manageList.innerHTML = state.manageBoards
    .map((board) => {
      const busy = state.manageBusyIds.has(board.id);
      const disabled = busy || (!board.enabled && !board.ready);
      const statusText = board.enabled
        ? "Shown on dashboard"
        : board.ready
          ? "Ready to add"
          : "Needs T3 coordinator thread";
      const btnLabel = busy
        ? "Saving…"
        : board.enabled
          ? "Enabled"
          : board.ready
            ? "Enable"
            : "No thread";
      return `
        <div class="manage-row">
          <div class="manage-meta">
            <span class="manage-name">${escapeHtml(board.name)}</span>
            <span class="manage-status" data-ready="${board.ready ? "true" : "false"}">${escapeHtml(statusText)}</span>
          </div>
          <button
            class="toggle-btn"
            type="button"
            data-action="toggle-board"
            data-board-id="${escapeHtml(board.id)}"
            data-enabled="${board.enabled ? "true" : "false"}"
            ${disabled ? "disabled" : ""}
          >${escapeHtml(btnLabel)}</button>
        </div>
      `;
    })
    .join("");
}

async function loadManageBoards() {
  if (!state.isAdmin) return;
  state.manageLoading = true;
  manageRefreshBtn.disabled = true;
  renderManageList();
  try {
    const res = await fetch("/api/admin/discover", { cache: "no-store" });
    const data = await readReply(res);
    if (!res.ok) {
      showToast(data.error || "Could not scan host projects.", "error");
      state.manageBoards = [];
    } else {
      state.manageBoards = Array.isArray(data.boards) ? data.boards : [];
    }
  } catch {
    showToast("Network error scanning host projects.", "error");
    state.manageBoards = [];
  } finally {
    state.manageLoading = false;
    manageRefreshBtn.disabled = false;
    renderManageList();
  }
}

function openManageSheet() {
  if (!state.isAdmin) return;
  manageBackdrop.classList.remove("hidden");
  loadManageBoards();
}

function closeManageSheet() {
  manageBackdrop.classList.add("hidden");
}

/** @param {string} boardId @param {boolean} currentlyEnabled */
async function handleToggleBoard(boardId, currentlyEnabled) {
  state.manageBusyIds.add(boardId);
  renderManageList();
  try {
    const res = await fetch("/api/admin/targets", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "trello-trigger",
      },
      body: JSON.stringify({
        id: boardId,
        action: currentlyEnabled ? "disable" : "enable",
      }),
    });
    const data = await readReply(res);
    if (!res.ok) {
      showToast(data.error || "Could not update board.", "error");
      return;
    }
    if (data.snapshot) applySnapshot(data.snapshot);
    const board = state.manageBoards.find((b) => b.id === boardId);
    if (board) board.enabled = !currentlyEnabled;
    showToast(
      currentlyEnabled ? "Board hidden from dashboard" : "Board added to dashboard",
      "done",
    );
  } catch {
    showToast("Network error updating board.", "error");
  } finally {
    state.manageBusyIds.delete(boardId);
    renderManageList();
  }
}

function hydrateBootState() {
  const bootEl = document.getElementById("boot-state");
  if (!bootEl) return false;
  try {
    const raw = bootEl.textContent?.trim();
    if (!raw || raw === "__BOOT_STATE__" || raw === '"__BOOT_STATE__"') {
      return false;
    }
    const data = parseReply(raw);
    applyFullStatusPayload(data);
    return true;
  } catch {
    return false;
  }
}

async function fetchInitialStatus() {
  const res = await fetch("/api/status", { cache: "no-store" });
  if (!res.ok) throw new Error(`Status HTTP ${res.status}`);
  const data = parseReply(await res.text());
  applyFullStatusPayload(data);
}

function connectEventStream() {
  if (state.eventSource) state.eventSource.close();
  connectionPill.dataset.state = "connecting";
  connectionLabel.textContent = "Connecting";

  const es = new EventSource("/api/events");
  state.eventSource = es;

  es.onopen = () => {
    connectionPill.dataset.state = "live";
    connectionLabel.textContent = "Live";
  };

  es.addEventListener("state", (evt) => {
    try {
      applySnapshot(parseReply(evt.data));
    } catch {
      // ignore
    }
  });

  es.addEventListener("finished", (evt) => {
    try {
      const payload = parseReply(evt.data);
      if (payload.target?.id) {
        state.justFinishedIds.set(payload.target.id, Date.now());
      }
      if (payload.snapshot) applySnapshot(payload.snapshot);
      if (payload.target) {
        playFinishChime();
        sendBrowserNotification(payload.target);
        showToast(
          `${payload.target.name} finished — open Trello`,
          payload.target.lastOutcome === "failed" ? "error" : "done",
        );
      }
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    connectionPill.dataset.state = "reconnecting";
    connectionLabel.textContent = "Reconnecting";
  };
}

/** @param {string} targetId */
async function handleStartClick(targetId) {
  state.pendingStartIds.add(targetId);
  state.justFinishedIds.delete(targetId);
  renderCards();

  try {
    const res = await fetch(`/api/targets/${encodeURIComponent(targetId)}/start`, {
      method: "POST",
      headers: { "X-Requested-With": "trello-trigger" },
    });
    const body = await readReply(res);
    if (!res.ok) {
      state.pendingStartIds.delete(targetId);
      renderCards();
      showToast(body.error || "Could not start check.", "error");
      return;
    }
    showToast(`${body.target?.name || "Check"} started`);
  } catch {
    state.pendingStartIds.delete(targetId);
    renderCards();
    showToast("Network error — try again.", "error");
  }
}

cardsGrid.addEventListener("click", (event) => {
  if (clickedButton(event, "open-manage")) {
    openManageSheet();
    return;
  }
  const button = clickedButton(event, "start");
  if (!button || button.disabled) return;
  const targetId = button.dataset.targetId;
  if (targetId) handleStartClick(targetId);
});

manageBtn.addEventListener("click", () => {
  openManageSheet();
});

manageRefreshBtn.addEventListener("click", () => {
  loadManageBoards();
});

manageCloseBtn.addEventListener("click", () => {
  closeManageSheet();
});

manageBackdrop.addEventListener("click", (event) => {
  if (event.target === manageBackdrop) {
    closeManageSheet();
  }
});

manageList.addEventListener("click", (event) => {
  const btn = clickedButton(event, "toggle-board");
  if (!btn || btn.disabled) return;
  const boardId = btn.dataset.boardId;
  const currentlyEnabled = btn.dataset.enabled === "true";
  if (boardId) handleToggleBoard(boardId, currentlyEnabled);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !manageBackdrop.classList.contains("hidden")) {
    closeManageSheet();
  }
});

browserNotifyBtn.addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  const result = await Notification.requestPermission();
  updateFooterControls();
  if (result === "granted") showToast("Browser alerts enabled", "done");
});

testEmailBtn.addEventListener("click", async () => {
  testEmailBtn.disabled = true;
  try {
    const res = await fetch("/api/notify/test", {
      method: "POST",
      headers: { "X-Requested-With": "trello-trigger" },
    });
    const body = await readReply(res);
    if (!res.ok) {
      showToast(body.error || "Could not send test email.", "error");
    } else {
      showToast("Test email sent", "done");
    }
  } catch {
    showToast("Network error sending test email.", "error");
  } finally {
    testEmailBtn.disabled = false;
  }
});

window.addEventListener("beforeinstallprompt", (event) => {
  if (!isInstallPrompt(event)) return;
  event.preventDefault();
  state.deferredInstallPrompt = event;
  installBtn.classList.remove("hidden");
});

installBtn.addEventListener("click", async () => {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  state.deferredInstallPrompt = null;
  installBtn.classList.add("hidden");
});

signOutBtn.addEventListener("click", async () => {
  signOutBtn.disabled = true;
  await fetch("/auth/logout", {
    method: "POST",
    headers: { "X-Requested-With": "trello-trigger" },
  }).catch(() => {});
  window.location.href = "/login";
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

document.addEventListener("visibilitychange", () => {
  syncClockTimer();
  if (!document.hidden) {
    tickLiveClocks();
  }
});

// Zero-blank instant first paint from server-embedded boot state
if (hydrateBootState()) {
  connectEventStream();
} else {
  fetchInitialStatus()
    .then(() => connectEventStream())
    .catch(() => {
      connectionPill.dataset.state = "reconnecting";
      connectionLabel.textContent = "Offline";
    });
}
