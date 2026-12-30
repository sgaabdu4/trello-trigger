import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asRecord } from "../src/untrusted.mjs";

/** @param {string} prop @param {unknown} value */
export function setGlobalProp(prop, value) {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, prop);
  Object.defineProperty(globalThis, prop, {
    value,
    configurable: true,
    writable: true,
  });
  return () => {
    if (prevDesc) {
      Object.defineProperty(globalThis, prop, prevDesc);
    } else {
      Reflect.deleteProperty(globalThis, prop);
    }
  };
}

/** @param {import('node:http').Server} server */
export async function listen(server) {
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

/** @param {unknown} list */
export function idsIn(list) {
  assert.ok(Array.isArray(list));
  return list.map((entry) => asRecord(entry).id);
}

/** What T3 Code reports of a thread at rest. */
export function threadState(over = {}) {
  return {
    status: "completed",
    latestRunId: "r",
    updatedAt: null,
    threadRunning: false,
    pendingTaskCount: 0,
    watchedPrCount: 0,
    blockedOnThreadWait: false,
    waitingForInput: false,
    leaseLive: false,
    leaseStartedAt: null,
    busy: false,
    ...over,
  };
}

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "trello-edges-"));
}

/** @param {string} dir */
export function target(dir) {
  return {
    id: "alpha",
    name: "Alpha",
    description: "Alpha board",
    trelloUrl: "https://trello.com/b/EXAMPLE1",
    projectPath: path.join(dir, "alpha"),
    threadId: "thread-alpha",
    everyMinutes: 58,
    prompt: "check",
  };
}
