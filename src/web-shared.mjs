// Values that the Node origin and the Cloudflare Worker must agree on.

/** Files a browser may fetch without sign-in, so that the app can be installed. */
export const PUBLIC_PWA_PATHS = new Set([
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/sw.js",
]);

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'";
