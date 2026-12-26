import assert from "node:assert/strict";
import test from "node:test";
import { createOtpManager } from "../src/otp.mjs";

test("OTP manager issues single-use 6-digit codes for allowed emails and hides unknown emails", async () => {
  let clock = 1_700_000_000_000;
  /** @type {Array<{ to: string, code: string }>} */
  const sent = [];
  const otp = createOtpManager({
    allowedEmails: ["colleague@example.com"],
    notifier: {
      async sendOtp({ to, code }) {
        sent.push({ to, code });
        return { sent: true };
      },
    },
    now: () => clock,
    logger: { info() {}, error() {} },
  });

  // Unknown email returns generic ok without sending email (anti-enumeration)
  const unknown = await otp.requestCode("hacker@evil.com", "1.2.3.4");
  assert.equal(unknown.ok, true);
  assert.equal(sent.length, 0);

  // Allowed email sends 6-digit code
  const allowed = await otp.requestCode("COLLEAGUE@example.com", "1.2.3.4");
  assert.equal(allowed.ok, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /^\d{6}$/);

  // Wrong code rejected
  const wrong = otp.verifyCode("colleague@example.com", "000000");
  assert.equal(wrong.ok, false);

  // Right code succeeds once
  const right = otp.verifyCode("colleague@example.com", sent[0].code);
  assert.equal(right.ok, true);
  assert.equal(right.email, "colleague@example.com");

  // Reusing same code fails (single-use)
  const replay = otp.verifyCode("colleague@example.com", sent[0].code);
  assert.equal(replay.ok, false);

  // Expired code fails
  await otp.requestCode("colleague@example.com", "1.2.3.4");
  clock += 11 * 60 * 1000;
  const expired = otp.verifyCode("colleague@example.com", sent[1].code);
  assert.equal(expired.ok, false);
});
