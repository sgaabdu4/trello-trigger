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
