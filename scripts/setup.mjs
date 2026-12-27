#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTargetsFile, parseDotEnv, readCliArgs, resolveT3Bin } from "../src/config.mjs";
import { registerProject, saveTargetsFile } from "../src/discover.mjs";
import { createT3Client } from "../src/t3.mjs";

/** @typedef {import('../types/internal.d.ts').SetupArgs} SetupArgs */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRootDir = path.resolve(__dirname, "..");

/** @param {string[]} argv @returns {SetupArgs} */
export function parseSetupArgs(argv) {
  /** @type {SetupArgs & Record<string, string | boolean | undefined>} */
  const args = { installService: true, json: false };
  readCliArgs(argv, args, {
    "--help": (found) => {
      found.help = true;
    },
    "-h": (found) => {
      found.help = true;
    },
    "--no-service": (found) => {
      found.installService = false;
    },
    "--json": (found) => {
      found.json = true;
    },
  });
  return args;
}

/** @param {string | undefined} filePath @param {string} label */
function readSecretFile(filePath, label) {
  if (!filePath) return "";
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`${label} file not found: ${resolved}`);
  }
  const value = fs.readFileSync(resolved, "utf8").trim();
  if (!value) {
    throw new Error(`${label} file is empty: ${resolved}`);
  }
  return value;
}

/** @param {unknown} value */
function formatEnvValue(value) {
  const str = String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  if (!str) return "";
  if (/[\s#"'$]/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

/** @param {Record<string, unknown>} entries */
function serializeEnv(entries) {
  const orderedKeys = [
    "HOST",
    "PORT",
    "TARGETS_FILE",
    "T3_BIN",
    "APP_URL",
    "OWNER_NAME",
    "REQUIRE_ORIGIN_TOKEN",
    "ORIGIN_SHARED_SECRET",
    "ALLOWED_EMAILS",
    "ADMIN_EMAILS",
    "SCAN_DIRS",
    "REQUIRE_CF_ACCESS",
    "CF_ACCESS_TEAM_DOMAIN",
    "CF_ACCESS_AUD",
    "COOLDOWN_SECONDS",
    "EMAIL_TO",
    "EMAIL_FROM",
    "RESEND_API_KEY",
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_USER",
    "SMTP_PASS",
    "POLL_ACTIVE_MS",
    "POLL_WATCHED_IDLE_MS",
    "SETTLE_POLLS",
    "START_TIMEOUT_MS",
  ];
  const seen = new Set();
  const lines = [];
  for (const key of orderedKeys) {
    if (key in entries) {
      seen.add(key);
      lines.push(`${key}=${formatEnvValue(entries[key])}`);
    }
  }
  for (const [key, val] of Object.entries(entries)) {
    if (!seen.has(key)) {
      lines.push(`${key}=${formatEnvValue(val)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** @param {string} filePath @param {string} content */
function writeSecretFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, { mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
}

/** Settings with a fixed default: a value already in `.env` wins. */
const KEPT_DEFAULTS = {
  HOST: "127.0.0.1",
  TARGETS_FILE: "./targets.json",
  REQUIRE_ORIGIN_TOKEN: "true",
  REQUIRE_CF_ACCESS: "false",
  COOLDOWN_SECONDS: "60",
  POLL_ACTIVE_MS: "6000",
  POLL_WATCHED_IDLE_MS: "60000",
  SETTLE_POLLS: "2",
  START_TIMEOUT_MS: "90000",
};

/** Settings written only when an option or `.env` gives them. */
const OPTIONAL_SETTINGS = [
  ["T3_BIN", "t3-bin"],
  ["SMTP_HOST", "smtp-host"],
  ["SMTP_PORT", "smtp-port"],
  ["SMTP_USER", "smtp-user"],
];

/** @param {SetupArgs} args @param {Record<string, string | undefined>} existingEnv */
function readRecipients(args, existingEnv) {
  const admins = args["admin-emails"] ?? existingEnv.ADMIN_EMAILS ?? "";
  const allowed = args["allowed-emails"] ?? existingEnv.ALLOWED_EMAILS ?? admins;
  const to = args["email-to"] ?? existingEnv.EMAIL_TO ?? allowed;
  return { ADMIN_EMAILS: admins, ALLOWED_EMAILS: allowed, EMAIL_TO: to };
}

/** A secret from the file of an option, else the one already in `.env`. @param {string | undefined} filePath @param {string | undefined} kept @param {string} label */
function secretSetting(filePath, kept, label) {
  return filePath ? readSecretFile(filePath, label) : kept || "";
}

/** @param {SetupArgs} args @param {Record<string, string | undefined>} existingEnv */
function chosenSettings(args, existingEnv) {
  const projectParent = args.project ? path.dirname(path.resolve(args.project)) : "";
  return {
    PORT: args.port || existingEnv.PORT || "4321",
    APP_URL: args["app-url"] ?? existingEnv.APP_URL ?? "",
    OWNER_NAME: args["owner-name"] || existingEnv.OWNER_NAME || "the owner",
    SCAN_DIRS: args["scan-dirs"] ?? existingEnv.SCAN_DIRS ?? projectParent,
    EMAIL_FROM: args["email-from"] ?? existingEnv.EMAIL_FROM ?? "",
  };
}

/** The content of the new `.env`. Settings that setup does not know are kept. @param {SetupArgs & Record<string, any>} args @param {Record<string, string | undefined>} existingEnv */
function mergeEnv(args, existingEnv) {
  const resendApiKey = secretSetting(
    args["resend-key-file"],
    existingEnv.RESEND_API_KEY,
    "Resend API key",
  );
  const smtpPass = secretSetting(args["smtp-pass-file"], existingEnv.SMTP_PASS, "SMTP password");

  /** @type {Record<string, string | undefined>} */
  const mergedEnv = {
    ...chosenSettings(args, existingEnv),
    ...readRecipients(args, existingEnv),
    ORIGIN_SHARED_SECRET:
      existingEnv.ORIGIN_SHARED_SECRET || crypto.randomBytes(32).toString("hex"),
  };
  for (const [key, fallback] of Object.entries(KEPT_DEFAULTS)) {
    mergedEnv[key] = existingEnv[key] || fallback;
  }
  for (const [key, flag] of OPTIONAL_SETTINGS) {
    const value = args[flag] || existingEnv[key];
    if (value) mergedEnv[key] = value;
  }
  if (resendApiKey) mergedEnv.RESEND_API_KEY = resendApiKey;
  if (smtpPass) mergedEnv.SMTP_PASS = smtpPass;
  for (const [key, value] of Object.entries(existingEnv)) {
    if (!(key in mergedEnv)) mergedEnv[key] = value;
  }
  return mergedEnv;
}

/** @param {Record<string, string | undefined>} env */
function emailIsConfigured(env) {
  const canSend = env.RESEND_API_KEY || (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
  return Boolean(env.EMAIL_TO && canSend);
}

/** The service installer for this kind of host, if the project has one. @param {string} rootDir @param {NodeJS.Platform} platform */
function serviceScriptFor(rootDir, platform) {
  const name = { linux: "install-systemd.sh", darwin: "install-launchd.sh" }[String(platform)];
  if (!name) return null;
  const script = path.join(rootDir, "scripts", name);
  return fs.existsSync(script) ? script : null;
}

/** @param {import('../types/internal.d.ts').RunSetupOptions} options */
export async function runSetup({
  args,
  rootDir = defaultRootDir,
  platform = process.platform,
  t3ClientFactory = (t3Bin) => createT3Client({ t3Bin }),
  runServiceScript = (scriptPath) => {
    execFileSync("bash", [scriptPath], { stdio: "inherit" });
  },
}) {
  const envFile = path.join(rootDir, ".env");
  const existingEnv = fs.existsSync(envFile) ? parseDotEnv(fs.readFileSync(envFile, "utf8")) : {};
  const mergedEnv = mergeEnv(args, existingEnv);
  writeSecretFileAtomic(envFile, serializeEnv(mergedEnv));

  const targetsFile = path.resolve(rootDir, mergedEnv.TARGETS_FILE || "./targets.json");
  const existingTargets = fs.existsSync(targetsFile)
    ? loadTargetsFile(targetsFile, { allowEmpty: true })
    : [];
  if (!fs.existsSync(targetsFile)) {
    saveTargetsFile(targetsFile, []);
  }

  const registeredTarget = args.project
    ? await registerProject({
        args,
        projectPath: path.resolve(args.project),
        existing: existingTargets,
        targetsFile,
        publicDir: path.join(rootDir, "public"),
        t3Bin: () => resolveT3Bin(mergedEnv.T3_BIN),
        t3ClientFactory,
      })
    : null;

  const serviceScript = args.installService ? serviceScriptFor(rootDir, platform) : null;
  if (serviceScript) {
    runServiceScript(serviceScript);
  }

  return {
    ok: true,
    appDir: rootDir,
    envFile,
    targetsFile,
    generatedOriginSecret: !existingEnv.ORIGIN_SHARED_SECRET,
    emailConfigured: emailIsConfigured(mergedEnv),
    registeredTarget,
    serviceInstalled: Boolean(serviceScript),
    triggerDescriptor: path.join(os.homedir(), ".config", "trello-coordinator", "trigger.json"),
  };
}

function usage() {
  return [
    "Usage:",
    "  node scripts/setup.mjs [options]",
    "",
    "Options:",
    "  --project <path>          Register a project repo with trello.json immediately",
    "  --thread <id>             Coordinator thread ID (auto-detected if omitted)",
    "  --board <url>             Override Trello board URL from trello.json",
    "  --name <title>            Override display name",
    "  --id <slug>               Override target slug ID",
    "  --logo <file>             Override auto-detected project logo",
    "  --owner-name <name>       Display name shown when waiting on owner",
    "  --admin-emails <csv>      Owner email(s) allowed to open the Manage sheet",
    "  --allowed-emails <csv>    Allowed sign-in email(s) (defaults to --admin-emails)",
    "  --email-to <csv>          Finish-alert recipients (defaults to --allowed-emails)",
    '  --email-from <header>     Sender header (e.g. "Board Check <noreply@domain.com>")',
    "  --resend-key-file <path>  File containing RESEND_API_KEY (never passed in argv)",
    "  --smtp-host <host>        SMTP hostname (fallback if Resend is unused)",
    "  --smtp-port <port>        SMTP port (default 465)",
    "  --smtp-user <user>        SMTP username",
    "  --smtp-pass-file <path>   File containing SMTP_PASS (never passed in argv)",
    "  --scan-dirs <csv>         Directories scanned by Manage sheet",
    "  --app-url <url>           Deployed Worker URL recorded in trigger.json",
    "  --no-service              Write config & targets without installing systemd/launchd",
    "  --json                    Print machine-readable JSON output",
  ].join("\n");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseSetupArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    process.exit(0);
  }
  runSetup({ args })
    .then((result) => {
      if (args.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`Configured trello-trigger in ${result.appDir}`);
        if (result.registeredTarget) {
          console.log(
            `Registered board "${result.registeredTarget.name}" (${result.registeredTarget.id})`,
          );
        }
        if (result.serviceInstalled) {
          console.log(`Background service running; wrote ${result.triggerDescriptor}`);
        }
      }
    })
    .catch((err) => {
      console.error(err?.message || String(err));
      process.exit(1);
    });
}
