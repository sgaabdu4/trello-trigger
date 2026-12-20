import crypto from 'node:crypto';

function base64UrlDecode(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

function parseJwtParts(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT.');
  }
  const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
  const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
  const signature = base64UrlDecode(parts[2]);
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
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
  const cleanDomain = String(teamDomain || '')
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  const expectedIssuer = cleanDomain ? `https://${cleanDomain}` : '';
  const certsUrl = cleanDomain
    ? `https://${cleanDomain}/cdn-cgi/access/certs`
    : '';
  const allowedSet = new Set(
    allowedEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
  );

  let cachedKeys = null;
  let cachedAtMs = 0;

  async function fetchJwks(force = false) {
    if (!force && cachedKeys && now() - cachedAtMs < cacheTtlMs) {
      return cachedKeys;
    }
    const res = await fetchImpl(certsUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      throw new Error(
        `Failed to fetch Cloudflare Access certs (HTTP ${res.status}).`
      );
    }
    const data = await res.json();
    const keys = Array.isArray(data?.keys) ? data.keys : [];
    if (keys.length === 0) {
      throw new Error('Cloudflare Access certs response contained no keys.');
    }
    cachedKeys = keys;
    cachedAtMs = now();
    return keys;
  }

  function findKey(keys, kid) {
    if (kid) {
      const exact = keys.find((k) => k.kid === kid);
      if (exact) return exact;
    }
    return keys.length === 1 ? keys[0] : null;
  }

  function isEmailAllowed(email) {
    if (allowedSet.size === 0) return true;
    return allowedSet.has(
      String(email || '')
        .trim()
        .toLowerCase()
    );
  }

  return {
    jwtEnabled: Boolean(cleanDomain && aud),

    async verifyRequest(req, { requireCfAccess = false } = {}) {
      const headerEmail = String(
        req.headers['cf-access-authenticated-user-email'] || ''
      ).trim();

      if (!requireCfAccess) {
        if (headerEmail && !isEmailAllowed(headerEmail)) {
          return { ok: false, statusCode: 403, error: 'Email is not allowed.' };
        }
        return { ok: true, email: headerEmail || null };
      }

      // Full cryptographic verification when CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD are set
      if (cleanDomain && aud) {
        const jwt = String(req.headers['cf-access-jwt-assertion'] || '').trim();
        if (!jwt) {
          return {
            ok: false,
            statusCode: 401,
            error: 'Cloudflare Access authentication is required.',
          };
        }
        try {
          const { header, payload, signature, signingInput } =
            parseJwtParts(jwt);
          if (header.alg !== 'RS256') {
            return {
              ok: false,
              statusCode: 401,
              error: 'Unsupported token algorithm.',
            };
          }
          let keys = await fetchJwks(false);
          let jwk = findKey(keys, header.kid);
          if (!jwk) {
            keys = await fetchJwks(true);
            jwk = findKey(keys, header.kid);
          }
          if (!jwk) {
            return {
              ok: false,
              statusCode: 401,
              error: 'Unknown signing key.',
            };
          }

          const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
          const validSig = crypto.verify(
            'RSA-SHA256',
            signingInput,
            publicKey,
            signature
          );
          if (!validSig) {
            return {
              ok: false,
              statusCode: 401,
              error: 'Invalid access token signature.',
            };
          }

          const nowSec = Math.floor(now() / 1000);
          if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
            return {
              ok: false,
              statusCode: 401,
              error: 'Access token expired.',
            };
          }
          if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 30) {
            return {
              ok: false,
              statusCode: 401,
              error: 'Access token not yet valid.',
            };
          }
          if (payload.iss !== expectedIssuer) {
            return {
              ok: false,
              statusCode: 401,
              error: 'Invalid token issuer.',
            };
          }
          const audList = Array.isArray(payload.aud)
            ? payload.aud
            : [payload.aud];
          if (!audList.includes(aud)) {
            return {
              ok: false,
              statusCode: 401,
              error: 'Invalid token audience.',
            };
          }

          const email = String(payload.email || headerEmail || '').trim();
          if (!email) {
            return {
              ok: false,
              statusCode: 401,
              error: 'Token missing user email.',
            };
          }
          if (!isEmailAllowed(email)) {
            return {
              ok: false,
              statusCode: 403,
              error: 'Your account is not authorized.',
            };
          }
          return { ok: true, email };
        } catch {
          return {
            ok: false,
            statusCode: 401,
            error: 'Could not verify Cloudflare Access token.',
          };
        }
      }

      // Header-only fallback when teamDomain/aud are not yet populated
      if (!headerEmail) {
        return {
          ok: false,
          statusCode: 401,
          error: 'Cloudflare Access authentication is required.',
        };
      }
      if (!isEmailAllowed(headerEmail)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'Your account is not authorized.',
        };
      }
      return { ok: true, email: headerEmail };
    },
  };
}

export function createRateLimiter({
  maxRequests,
  windowMs,
  now = () => Date.now(),
}) {
  const buckets = new Map();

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
    check(key) {
      const t = now();
      const cutoff = t - windowMs;
      if (buckets.size > 1000) {
        pruneStale(cutoff);
      }
      const existing = (buckets.get(key) || []).filter((ts) => ts > cutoff);
      if (existing.length >= maxRequests) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((existing[0] + windowMs - t) / 1000)
        );
        buckets.set(key, existing);
        return { allowed: false, retryAfterSec };
      }
      existing.push(t);
      buckets.set(key, existing);
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}
