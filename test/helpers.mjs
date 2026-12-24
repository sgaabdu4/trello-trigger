import assert from 'node:assert/strict';
import { asRecord } from '../src/untrusted.mjs';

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
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

/** @param {unknown} list */
export function idsIn(list) {
  assert.ok(Array.isArray(list));
  return list.map((entry) => asRecord(entry).id);
}
