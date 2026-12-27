import crypto from "node:crypto";
import { asRecord } from "./untrusted.mjs";

/** @typedef {crypto.webcrypto.JsonWebKey & { kid?: unknown }} SigningKey */
/** @typedef {{ ok: false, statusCode: number, error: string }} Refusal */
/** @typedef {{ ok: true, email: string | null } | Refusal} Verdict */

/** @param {string} error @returns {Refusal} */
function refuse(error, statusCode = 401) {
  return { ok: false, statusCode, error };
}

/** @param {string} str */
function base64UrlDecode(str) {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLen), "base64");
}

/** @param {string} token */
function parseJwtParts(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed JWT.");
  }
  const header = asRecord(JSON.parse(base64UrlDecode(parts[0]).toString("utf8")));
  const payload = asRecord(JSON.parse(base64UrlDecode(parts[1]).toString("utf8")));
  const signature = base64UrlDecode(parts[2]);
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "utf8");
  return { header, payload, signature, signingInput };
}

/** @param {import('../types/internal.d.ts').CfAccessVerifierOptions} [options] */
export function createCfAccessVerifier({
  teamDomain,
  aud,
  allowedEmails = [],
  fetchImpl = fetch,
  now = () => Date.now(),
  cacheTtlMs = 10 * 60 * 1000,
} = {}) {
  const cleanDomain = String(teamDomain || "")
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  const expectedIssuer = cleanDomain ? `https://${cleanDomain}` : "";
  const certsUrl = cleanDomain ? `https://${cleanDomain}/cdn-cgi/access/certs` : "";
  const allowedSet = new Set(
    allowedEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean),
  );

  /** @type {SigningKey[] | null} */
  let cachedKeys = null;
  let cachedAtMs = 0;

  async function fetchJwks(force = false) {
    if (!force && cachedKeys && now() - cachedAtMs < cacheTtlMs) {
      return cachedKeys;
    }
    const res = await fetchImpl(certsUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch Cloudflare Access certs (HTTP ${res.status}).`);
    }
    const data = asRecord(await res.json());
    /** @type {SigningKey[]} */
    const keys = Array.isArray(data.keys) ? data.keys.map(asRecord) : [];
    if (keys.length === 0) {
      throw new Error("Cloudflare Access certs response contained no keys.");
    }
    cachedKeys = keys;
    cachedAtMs = now();
    return keys;
  }

  /** @param {SigningKey[]} keys @param {unknown} kid */
  function findKey(keys, kid) {
    if (kid) {
      const exact = keys.find((k) => k.kid === kid);
      if (exact) return exact;
    }
    return keys.length === 1 ? keys[0] : null;
  }

  /** @param {string} email */
  function isEmailAllowed(email) {
    if (allowedSet.size === 0) return true;
    return allowedSet.has(
      String(email || "")
        .trim()
        .toLowerCase(),
    );
  }

  /** @param {string} jwt */
  async function signedPayload(jwt) {
    const { header, payload, signature, signingInput } = parseJwtParts(jwt);
    if (header.alg !== "RS256") {
      return refuse("Unsupported token algorithm.");
    }
    let jwk = findKey(await fetchJwks(false), header.kid);
    if (!jwk) {
      jwk = findKey(await fetchJwks(true), header.kid);
    }
    if (!jwk) {
      return refuse("Unknown signing key.");
    }
    const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    if (!crypto.verify("RSA-SHA256", signingInput, publicKey, signature)) {
      return refuse("Invalid access token signature.");
    }
    return { ok: /** @type {const} */ (true), payload };
  }

  /** The first claim that the token fails, or null. @param {Record<string, unknown>} payload */
  function claimFault(payload) {
    const nowSec = Math.floor(now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= nowSec - 30) {
      return "Access token expired.";
    }
    if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) {
      return "Access token not yet valid.";
    }
    if (payload.iss !== expectedIssuer) {
      return "Invalid token issuer.";
    }
    const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    return audList.includes(aud) ? null : "Invalid token audience.";
  }

  /** Full cryptographic verification of the Access token. @param {string} jwt @param {string} headerEmail @returns {Promise<Verdict>} */
  async function verifyToken(jwt, headerEmail) {
    const signed = await signedPayload(jwt);
    if (!signed.ok) return signed;
    const fault = claimFault(signed.payload);
    if (fault) return refuse(fault);
    const email = String(signed.payload.email || headerEmail || "").trim();
    if (!email) return refuse("Token missing user email.");
    if (!isEmailAllowed(email)) return refuse("Your account is not authorized.", 403);
    return { ok: true, email };
  }

  return {
    jwtEnabled: Boolean(cleanDomain && aud),

    /** @param {Pick<import('node:http').IncomingMessage, 'headers'>} req @param {{ requireCfAccess?: boolean }} [options] @returns {Promise<Verdict>} */
    async verifyRequest(req, { requireCfAccess = false } = {}) {
      const headerEmail = String(req.headers["cf-access-authenticated-user-email"] || "").trim();

      if (!requireCfAccess) {
        if (headerEmail && !isEmailAllowed(headerEmail)) {
          return refuse("Email is not allowed.", 403);
        }
        return { ok: true, email: headerEmail || null };
      }

      if (cleanDomain && aud) {
        const jwt = String(req.headers["cf-access-jwt-assertion"] || "").trim();
        if (!jwt) return refuse("Cloudflare Access authentication is required.");
        try {
          return await verifyToken(jwt, headerEmail);
        } catch {
          return refuse("Could not verify Cloudflare Access token.");
        }
      }

      // Header-only fallback when teamDomain/aud are not yet populated
      if (!headerEmail) return refuse("Cloudflare Access authentication is required.");
      if (!isEmailAllowed(headerEmail)) return refuse("Your account is not authorized.", 403);
      return { ok: true, email: headerEmail };
    },
  };
}

/** @param {{ maxRequests: number, windowMs: number, now?: () => number }} options */
export function createRateLimiter({ maxRequests, windowMs, now = () => Date.now() }) {
  /** @type {Map<string, number[]>} */
  const buckets = new Map();

  /** @param {number} cutoff */
  function pruneStale(cutoff) {
    for (const [k, list] of buckets.entries()) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        buckets.delete(k);
      } else {
        buckets.set(k, kept);
      }
    }
  }

  return {
    /** @param {string} key */
    check(key) {
      const t = now();
      const cutoff = t - windowMs;
      if (buckets.size > 1000) {
        pruneStale(cutoff);
      }
      const existing = (buckets.get(key) || []).filter((ts) => ts > cutoff);
      if (existing.length >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((existing[0] + windowMs - t) / 1000));
        buckets.set(key, existing);
        return { allowed: false, retryAfterSec };
      }
      existing.push(t);
      buckets.set(key, existing);
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}
