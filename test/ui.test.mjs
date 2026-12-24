import assert from 'node:assert/strict';
import test from 'node:test';
import { setGlobalProp } from './helpers.mjs';

/** @typedef {import('../types/internal.d.ts').MockElement} MockElement */

/** @param {string} id @returns {MockElement} */
function makeElement(id) {
  /** @type {Set<string>} */
  const classes = new Set();
  /** @type {Map<string, (event?: Record<string, unknown>) => unknown>} */
  const listeners = new Map();
  return {
    id,
    innerHTML: '',
    textContent: '',
    disabled: false,
    dataset: {},
    classList: {
      add(c) {
        classes.add(c);
      },
      remove(c) {
        classes.delete(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains(c) {
        return classes.has(c);
      },
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    trigger(type, event = {}) {
      const fn = listeners.get(type);
      if (fn) return fn(event);
      return undefined;
    },
    appendChild() {},
    remove() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
}

/** @param {Map<string, MockElement>} elements @param {string} id */
function getEl(elements, id) {
  const el = elements.get(id);
  assert.ok(el, `Missing mock element #${id}`);
  return el;
}

test('public/app.js hydrates boot state, renders cards across phases, and handles owner Manage toggle', async () => {
  /** @type {Map<string, MockElement>} */
  const elements = new Map(
    [
      'cards-grid',
      'connection-pill',
      'connection-label',
      'email-status-text',
      'test-email-btn',
      'test-email-sep',
      'browser-notify-btn',
      'browser-notify-sep',
      'manage-btn',
      'manage-sep',
      'sign-out-btn',
      'sign-out-sep',
      'install-btn',
      'manage-backdrop',
      'manage-list',
      'manage-refresh-btn',
      'manage-close-btn',
      'toast-stack',
      'boot-state',
    ].map((id) => [id, makeElement(id)])
  );

  getEl(elements, 'boot-state').textContent = JSON.stringify({
    ownerName: 'Alex',
    isAdmin: true,
    canSignOut: true,
    notifications: { enabled: true },
    targets: [
      {
        id: 'alpha',
        name: 'Project Alpha',
        logoUrl: '/logos/alpha.svg',
        trelloUrl: 'https://trello.com/b/EXAMPLE1',
        phase: 'idle',
        hostOnline: true,
      },
      {
        id: 'beta',
        name: 'Project Beta',
        logoUrl: null,
        trelloUrl: 'https://trello.com/b/EXAMPLE2',
        phase: 'working',
        startedAt: '2026-12-20T18:00:00.000Z',
        hostOnline: true,
      },
    ],
  });

  /** @type {Map<string, (event: { data: string }) => void>} */
  const esListeners = new Map();
  /** @type {FakeEventSource[]} */
  const eventSources = [];
  class FakeEventSource {
    /** @param {string} url */
    constructor(url) {
      this.url = url;
      /** @type {(() => void) | null} */
      this.onopen = null;
      eventSources.push(this);
    }
    /** @param {string} name @param {(event: { data: string }) => void} fn */
    addEventListener(name, fn) {
      esListeners.set(name, fn);
    }
    close() {}
  }

  class FakeElement {
    closest() {
      return {
        disabled: false,
        dataset: {
          action: 'toggle-board',
          boardId: 'gamma',
          enabled: 'false',
        },
      };
    }
  }

  /** @type {Array<{ url: string, method: string, body: string | null }>} */
  const fetchCalls = [];
  const prevSetTimeout = globalThis.setTimeout;
  const fakeDoc = {
    hidden: false,
    /** @param {string} id */
    getElementById: (id) => elements.get(id) || null,
    /** @param {string} tag */
    createElement: (tag) => makeElement(tag),
    querySelector: () => null,
    /** @param {string} type @param {() => void} fn */
    addEventListener: (type, fn) => docListeners.set(type, fn),
  };
  /** @type {Map<string, () => void>} */
  const docListeners = new Map();

  const restorers = [
    setGlobalProp(
      'setTimeout',
      (/** @type {() => void} */ fn, /** @type {number} */ ms) => {
        if (ms && ms >= 100) return 0;
        return prevSetTimeout(fn, ms);
      }
    ),
    setGlobalProp('document', fakeDoc),
    setGlobalProp('Element', FakeElement),
    setGlobalProp('window', {
      addEventListener() {},
      location: { href: '/' },
      open() {},
    }),
    setGlobalProp('navigator', {}),
    setGlobalProp('EventSource', FakeEventSource),
    setGlobalProp('CSS', { escape: (/** @type {string} */ s) => s }),
    setGlobalProp(
      'fetch',
      async (
        /** @type {string | URL} */ url,
        /** @type {RequestInit} */ init = {}
      ) => {
        const bodyText = typeof init.body === 'string' ? init.body : null;
        fetchCalls.push({
          url: String(url),
          method: init.method || 'GET',
          body: bodyText,
        });
        if (String(url) === '/api/admin/discover') {
          return new Response(
            JSON.stringify({
              boards: [
                {
                  id: 'alpha',
                  name: 'Project Alpha',
                  enabled: true,
                  ready: true,
                },
                {
                  id: 'gamma',
                  name: 'Project Gamma',
                  enabled: false,
                  ready: true,
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (String(url) === '/api/admin/targets') {
          return new Response(
            JSON.stringify({
              ok: true,
              snapshot: {
                targets: [
                  {
                    id: 'alpha',
                    name: 'Project Alpha',
                    trelloUrl: 'https://trello.com/b/EXAMPLE1',
                    phase: 'waiting_owner',
                    hostOnline: true,
                  },
                  {
                    id: 'gamma',
                    name: 'Project Gamma',
                    trelloUrl: 'https://trello.com/b/EXAMPLE3',
                    phase: 'idle',
                    hostOnline: true,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ started: true, target: { name: 'Project Alpha' } }),
          { status: 202 }
        );
      }
    ),
  ];

  try {
    const appModuleUrl = new URL('../public/app.js', import.meta.url).href;
    await import(appModuleUrl);

    const gridEl = getEl(elements, 'cards-grid');
    assert.match(gridEl.innerHTML, /Project Alpha/);
    assert.match(gridEl.innerHTML, /Project Beta/);
    assert.equal(
      getEl(elements, 'manage-btn').classList.contains('hidden'),
      false
    );
    const es = eventSources[0];
    assert.ok(es);
    es.onopen?.();
    assert.equal(getEl(elements, 'connection-label').textContent, 'Live');

    await getEl(elements, 'manage-btn').trigger('click');
    await new Promise((r) => prevSetTimeout(r, 10));
    assert.match(getEl(elements, 'manage-list').innerHTML, /Project Gamma/);

    await getEl(elements, 'manage-list').trigger('click', {
      target: new FakeElement(),
    });
    await new Promise((r) => prevSetTimeout(r, 10));
    assert.match(gridEl.innerHTML, /Waiting on Alex/);
    assert.match(gridEl.innerHTML, /Project Gamma/);

    const toggleCall = fetchCalls.find((c) => c.url === '/api/admin/targets');
    assert.ok(toggleCall);
    assert.equal(toggleCall.method, 'POST');
    assert.deepEqual(JSON.parse(toggleCall.body || '{}'), {
      id: 'gamma',
      action: 'enable',
    });

    const onFinished = esListeners.get('finished');
    assert.ok(onFinished);
    onFinished({
      data: JSON.stringify({
        target: {
          id: 'alpha',
          name: 'Project Alpha',
          trelloUrl: 'https://trello.com/b/EXAMPLE1',
          lastOutcome: 'completed',
          lastDurationMs: 12000,
        },
        snapshot: {
          targets: [
            {
              id: 'alpha',
              name: 'Project Alpha',
              trelloUrl: 'https://trello.com/b/EXAMPLE1',
              phase: 'idle',
              hostOnline: true,
            },
          ],
        },
      }),
    });
    assert.match(gridEl.innerHTML, /Open Trello/);
    assert.ok(fetchCalls.some((c) => c.url === '/api/admin/discover'));
  } finally {
    fakeDoc.hidden = true;
    docListeners.get('visibilitychange')?.();
    for (const restore of restorers.reverse()) {
      restore();
    }
  }
});
