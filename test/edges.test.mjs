import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseRegisterArgs, runRegister } from "../scripts/register-target.mjs";
import { parseSetupArgs, runSetup } from "../scripts/setup.mjs";
import { createCfAccessVerifier } from "../src/auth.mjs";
import { loadConfig, validateTargets } from "../src/config.mjs";
import { discoverBoards } from "../src/discover.mjs";
import { createNotifier } from "../src/notify.mjs";
import { createCoordinatorManager } from "../src/state.mjs";
import { asRecord } from "../src/untrusted.mjs";

const quiet = { info() {}, error() {} };

/** What T3 Code reports of a thread at rest. */
function threadState(over = {}) {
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

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "trello-edges-"));
}

/** @param {string} dir */
function target(dir) {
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

test("Access tokens are refused for each broken part", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k" };
  const now = Date.parse("2026-12-20T18:00:00Z");
  const sec = now / 1000;
  const verifier = createCfAccessVerifier({
    teamDomain: "team.cloudflareaccess.com",
    aud: "aud",
    allowedEmails: ["a@example.com"],
    now: () => now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ keys: [jwk] }) }),
  });
  const good = {
    iss: "https://team.cloudflareaccess.com",
    aud: "aud",
    exp: sec + 300,
    email: "a@example.com",
  };
  /** @param {Record<string, unknown>} payload */
  function token(payload, alg = "RS256", kid = "k", key = privateKey) {
    const part = (/** @type {unknown} */ v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const input = `${part({ alg, kid })}.${part(payload)}`;
    return `${input}.${crypto.sign("RSA-SHA256", Buffer.from(input), key).toString("base64url")}`;
  }
  /** @param {string} jwt */
  async function answer(jwt) {
    const res = await verifier.verifyRequest(
      { headers: { "cf-access-jwt-assertion": jwt } },
      { requireCfAccess: true },
    );
    return res.ok ? res.email : res.error;
  }
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  assert.equal(await answer(token(good)), "a@example.com");
  assert.equal(await answer(token(good, "HS256")), "Unsupported token algorithm.");
  assert.equal(await answer(token(good, "RS256", "k", other)), "Invalid access token signature.");
  assert.equal(await answer(token({ ...good, exp: sec - 60 })), "Access token expired.");
  assert.equal(await answer(token({ ...good, nbf: sec + 60 })), "Access token not yet valid.");
  assert.equal(await answer(token({ ...good, iss: "x" })), "Invalid token issuer.");
  assert.equal(await answer(token({ ...good, email: "" })), "Token missing user email.");
  assert.equal(await answer("rubbish"), "Could not verify Cloudflare Access token.");

  const keyless = createCfAccessVerifier({
    teamDomain: "team.cloudflareaccess.com",
    aud: "aud",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ keys: [{ kid: "x" }, { kid: "y" }] }),
    }),
  });
  const unknown = await keyless.verifyRequest(
    { headers: { "cf-access-jwt-assertion": token(good) } },
    { requireCfAccess: true },
  );
  assert.deepEqual(unknown, { ok: false, statusCode: 401, error: "Unknown signing key." });

  const open = await verifier.verifyRequest({
    headers: { "cf-access-authenticated-user-email": "b@example.com" },
  });
  assert.equal(open.ok, false);
  const headerOnly = createCfAccessVerifier({ allowedEmails: ["a@example.com"] });
  const named = await headerOnly.verifyRequest(
    { headers: { "cf-access-authenticated-user-email": "a@example.com" } },
    { requireCfAccess: true },
  );
  assert.deepEqual(named, { ok: true, email: "a@example.com" });
});

test("each wrong field of a target is named", () => {
  const good = target("/tmp");
  /** @param {unknown[]} list @param {RegExp} message */
  const refused = (list, message) => assert.throws(() => validateTargets(list), message);
  refused([null], /must be an object/);
  refused([{ ...good, id: "No Id" }], /Invalid target id/);
  refused([good, good], /Duplicate target id/);
  refused([{ ...good, threadId: "" }], /requires name/);
  refused([{ ...good, trelloUrl: "not a url" }], /invalid trelloUrl/);
  refused([{ ...good, trelloUrl: "ftp://x" }], /http or https/);
  refused([{ ...good, logoUrl: "/logos/../x.svg" }], /safe \/logos\//);
});

test("the email provider follows the settings", () => {
  const rootDir = tempDir();
  fs.writeFileSync(path.join(rootDir, "targets.json"), JSON.stringify([target(rootDir)]));
  const provider = (/** @type {Record<string, string>} */ env) =>
    loadConfig({ rootDir, env }).email.provider;
  const smtp = { EMAIL_TO: "a@example.com", SMTP_HOST: "h", SMTP_USER: "u", SMTP_PASS: "p" };
  assert.equal(provider({}), null);
  assert.equal(provider(smtp), "smtp");
  assert.equal(provider({ ...smtp, RESEND_API_KEY: "k" }), "resend");
  assert.equal(provider({ EMAIL_TO: "a@example.com" }), null);
});

test("discovery names the saved thread, and registering says what is missing", async () => {
  const dir = tempDir();
  const project = path.join(dir, "alpha");
  fs.writeFileSync(path.join(dir, "targets.json"), JSON.stringify([target(dir)]));
  fs.mkdirSync(path.join(project, "web", "public"), { recursive: true });
  fs.writeFileSync(path.join(project, "web", "public", "logo.svg"), "<svg/>");
  fs.writeFileSync(path.join(project, "trello.json"), "{}");
  const threads = [{ threadId: "thread-alpha", title: "Alpha Coordinator" }];
  const scan = (/** @type {Array<ReturnType<typeof target>>} */ existingTargets) =>
    discoverBoards({
      scanDirs: [dir],
      existingTargets,
      t3Client: { listProjectThreads: async () => threads },
    });
  const [saved] = await scan([target(dir)]);
  assert.equal(saved.threadTitle, "Alpha Coordinator");
  assert.ok(saved.logoSourcePath?.endsWith("logo.svg"));
  const [unasked] = await discoverBoards({ scanDirs: [dir], existingTargets: [target(dir)] });
  assert.equal(unasked.threadTitle, null);
  threads.length = 0;
  assert.deepEqual(await scan([]), []);

  /** @param {string[]} argv */
  const register = (argv) =>
    runRegister({
      args: parseRegisterArgs(argv),
      rootDir: dir,
      env: {},
      t3ClientFactory: () => ({ listProjectThreads: async () => [] }),
      signalServer: () => false,
    });
  await assert.rejects(register([]), /--project/);
  await assert.rejects(register(["--project", path.join(dir, "none")]), /not found/);
  await assert.rejects(register(["--project", project]), /No Trello board URL/);
  await assert.rejects(
    register(["--project", project, "--board", "https://trello.com/b/X"]),
    /No T3 Code coordinator thread/,
  );
  const logo = path.join(project, "web", "public", "logo.svg");
  const board = ["--board", "https://trello.com/b/X", "--thread", "t", "--logo", logo];
  const added = await register(["--project", project, ...board]);
  assert.equal(added.logoUrl, "/logos/alpha.svg");
  fs.rmSync(path.join(project, "web"), { recursive: true });
  const plain = await register([
    "--project",
    project,
    "--board",
    "https://trello.com/b/X",
    "--thread",
    "t",
  ]);
  assert.equal(plain.logoUrl, null);
  assert.equal((await register(["--remove", "--project", path.join(dir, "zzz")])).action, "noop");
  assert.equal(parseRegisterArgs(["-h"]).help, true);
  assert.equal(parseRegisterArgs(["--help"]).help, true);
});

test("setup reads its flags and writes mail settings without a service on other systems", async () => {
  assert.equal(parseSetupArgs(["-h"]).help, true);
  assert.equal(parseSetupArgs(["--help"]).help, true);
  assert.throws(() => parseSetupArgs(["--port"]), /Missing value for --port/);
  const rootDir = tempDir();
  const key = path.join(rootDir, "pass");
  fs.writeFileSync(key, "word\n", { mode: 0o600 });
  const result = await runSetup({
    args: parseSetupArgs([
      "--smtp-host",
      "h",
      "--smtp-user",
      "u",
      "--smtp-pass-file",
      key,
      "--email-to",
      "a@example.com",
    ]),
    rootDir,
    platform: "win32",
  });
  assert.equal(result.emailConfigured, true);
  assert.equal(result.serviceInstalled, false);

  fs.mkdirSync(path.join(rootDir, "scripts"));
  const mark = path.join(rootDir, "ran");
  fs.writeFileSync(path.join(rootDir, "scripts", "install-systemd.sh"), `touch "${mark}"\n`);
  const installed = await runSetup({ args: parseSetupArgs([]), rootDir, platform: "linux" });
  assert.equal(installed.serviceInstalled, true);
  assert.ok(fs.existsSync(mark));
});

test("a run that never starts is given up, and a code mail goes to its own address", async () => {
  let clock = Date.parse("2026-12-20T18:00:00Z");
  const summary = threadState();
  const manager = createCoordinatorManager({
    targets: [target("/tmp")],
    t3Client: { inspectTarget: async () => summary, triggerTarget: async () => {} },
    notifier: createNotifier(),
    now: () => clock,
    logger: quiet,
  });
  await manager.trigger("alpha");
  clock += 100000;
  await manager.pollAll();
  assert.match(JSON.stringify(manager.getSnapshot()), /did not start within 90s/);
  manager.stop();

  /** @type {unknown[]} */
  const sent = [];
  const notifier = createNotifier({
    email: { enabled: true, provider: "resend", to: ["a@example.com"], from: "x", smtp: {} },
    fetchImpl: async (_url, init) => {
      sent.push(asRecord(JSON.parse(String(init?.body))).to);
      return { ok: true, status: 200, text: async () => "" };
    },
  });
  await notifier.sendOtp({ to: "b@example.com", code: "123456" });
  assert.deepEqual(sent, [["b@example.com"]]);
});

test("work started elsewhere is shown, and three failed looks mark the host offline", async () => {
  const summary = threadState({ status: "running", waitingForInput: true });
  let offline = false;
  const manager = createCoordinatorManager({
    targets: [target("/tmp")],
    t3Client: {
      inspectTarget: async () => {
        if (offline) throw new Error("gone");
        return summary;
      },
      triggerTarget: async () => {},
    },
    notifier: createNotifier(),
    logger: quiet,
  });
  const look = async () => {
    await manager.pollAll();
    return manager.getSnapshot().targets[0];
  };
  assert.equal((await look()).phase, "waiting_owner");
  assert.equal((await look()).phase, "waiting_owner");
  offline = true;
  await look();
  await look();
  assert.equal((await look()).hostOnline, false);
  manager.stop();
});
