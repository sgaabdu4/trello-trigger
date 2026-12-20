import crypto from 'node:crypto';
import { createRateLimiter } from './auth.mjs';

/** @param {string} salt @param {string} code */
function hashCode(salt, code) {
  return crypto.createHash('sha256').update(`${salt}:${code}`, 'utf8').digest();
}

/** @param {import('../types/internal.d.ts').OtpManagerOptions} options */
export function createOtpManager({
  allowedEmails = [],
  notifier,
  ttlMs = 10 * 60 * 1000,
  maxAttempts = 5,
  now = () => Date.now(),
  logger = console,
}) {
  const allowedSet = new Set(
    allowedEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
  );
  const challenges = new Map();
  const perEmailLimiter = createRateLimiter({
    maxRequests: 5,
    windowMs: 15 * 60 * 1000,
    now,
  });
  const globalLimiter = createRateLimiter({
    maxRequests: 25,
    windowMs: 15 * 60 * 1000,
    now,
  });

  function pruneExpired() {
    const t = now();
    for (const [email, entry] of challenges.entries()) {
      if (entry.expiresAt <= t) {
        challenges.delete(email);
      }
    }
  }

  return {
    /** @param {string} email */
    isAllowedEmail(email) {
      return allowedSet.has(
        String(email || '')
          .trim()
          .toLowerCase()
      );
    },

    /** @param {string} rawEmail @param {string} [clientKey] */
    async requestCode(rawEmail, clientKey = 'unknown') {
      pruneExpired();
      const email = String(rawEmail || '')
        .trim()
        .toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Please enter a valid email address.',
        };
      }

      const globalLimit = globalLimiter.check(clientKey);
      if (!globalLimit.allowed) {
        return {
          ok: false,
          statusCode: 429,
          error: `Too many sign-in requests. Try again in ${globalLimit.retryAfterSec}s.`,
        };
      }

      // Always return a generic success response for unauthorized emails to prevent enumeration
      if (!allowedSet.has(email)) {
        return { ok: true, sent: false };
      }

      const emailLimit = perEmailLimiter.check(email);
      if (!emailLimit.allowed) {
        return {
          ok: false,
          statusCode: 429,
          error: `Please wait ${emailLimit.retryAfterSec}s before requesting another code.`,
        };
      }

      const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      const salt = crypto.randomBytes(16).toString('hex');
      const digest = hashCode(salt, code);

      challenges.set(email, {
        salt,
        digest,
        expiresAt: now() + ttlMs,
        attempts: 0,
      });

      const res = await notifier.sendOtp({ to: email, code });
      if (!res.sent) {
        challenges.delete(email);
        logger.error(
          `[otp] Failed to send OTP email: ${res.error || 'unknown'}`
        );
        return {
          ok: false,
          statusCode: 502,
          error: 'Could not deliver sign-in email right now. Please try again.',
        };
      }
      logger.info(`[otp] Sent 6-digit login code for authorized user`);
      return { ok: true, sent: true };
    },

    /** @param {string} rawEmail @param {string} rawCode */
    verifyCode(rawEmail, rawCode) {
      pruneExpired();
      const email = String(rawEmail || '')
        .trim()
        .toLowerCase();
      const code = String(rawCode || '').replace(/\s+/g, '');
      if (!email || !/^\d{6}$/.test(code)) {
        return { ok: false, error: 'Enter the 6-digit code from your email.' };
      }

      const entry = challenges.get(email);
      if (!entry || entry.expiresAt <= now()) {
        challenges.delete(email);
        return {
          ok: false,
          error: 'That code is invalid or expired. Request a new one.',
        };
      }

      entry.attempts += 1;
      const candidate = hashCode(entry.salt, code);
      const match = crypto.timingSafeEqual(candidate, entry.digest);

      if (!match) {
        if (entry.attempts >= maxAttempts) {
          challenges.delete(email);
          return {
            ok: false,
            error: 'Too many incorrect attempts. Please request a new code.',
          };
        }
        return {
          ok: false,
          error: 'Incorrect code. Please check your email and try again.',
        };
      }

      challenges.delete(email);
      return { ok: true, email };
    },
  };
}
