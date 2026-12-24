/** @param {unknown} value @returns {Record<string, unknown>} */
export function asRecord(value) {
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** @param {unknown} error */
export function errorText(error) {
  return typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    error.message
    ? String(error.message)
    : String(error);
}
