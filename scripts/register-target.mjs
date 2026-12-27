#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectExecution, loadConfig, loadTargetsFile, readCliArgs } from "../src/config.mjs";
import { registerProject, saveTargetsFile, slugifyProjectId } from "../src/discover.mjs";
import { createT3Client } from "../src/t3.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRootDir = path.resolve(__dirname, "..");

/** @typedef {import('../types/internal.d.ts').RegisterArgs} RegisterArgs */

/** @param {string[]} argv @returns {RegisterArgs} */
export function parseRegisterArgs(argv) {
  /** @type {RegisterArgs} */
  const args = {};
  readCliArgs(argv, args, {
    "--remove": (found) => {
      found.remove = true;
    },
    "--help": (found) => {
      found.help = true;
    },
    "-h": (found) => {
      found.help = true;
    },
  });
  return args;
}

function signalRunningServer() {
  try {
    const out = execFileSync("pgrep", ["-f", "trello-trigger/src/index.mjs"], {
      encoding: "utf8",
    }).trim();
    const pids = out
      .split(/\s+/)
      .map((p) => Number.parseInt(p, 10))
      .filter((p) => Number.isFinite(p) && p !== process.pid);
    for (const pid of pids) {
      process.kill(pid, "SIGHUP");
    }
    return pids.length > 0;
  } catch {
    return false;
  }
}

/** @param {RegisterArgs} args @param {Array<{ id: string }>} existing @param {string} targetsFile @param {() => boolean} signalServer */
function removeTarget(args, existing, targetsFile, signalServer) {
  const id = String(args.id || slugifyProjectId(path.basename(path.resolve(args.project || ""))));
  const next = existing.filter((t) => t.id !== id);
  if (next.length === existing.length) {
    return { ok: true, action: "noop", id };
  }
  saveTargetsFile(targetsFile, next);
  return { ok: true, action: "removed", id, hotReloaded: signalServer() };
}

/** @param {import('../types/internal.d.ts').RunRegisterOptions} options @returns {Promise<{ ok: boolean, action: string, id: string, name?: string, trelloUrl?: string, logoUrl?: string | null, hotReloaded?: boolean }>} */
export async function runRegister({
  args,
  rootDir = defaultRootDir,
  env = process.env,
  t3ClientFactory = (t3Bin) => createT3Client({ t3Bin }),
  signalServer = signalRunningServer,
}) {
  const config = loadConfig({ rootDir, env });
  const existing = fs.existsSync(config.targetsFile)
    ? loadTargetsFile(config.targetsFile, { allowEmpty: true })
    : [];

  if (args.remove) {
    return removeTarget(args, existing, config.targetsFile, signalServer);
  }
  if (!args.project) {
    throw new Error("Missing required option: --project <repo-path>");
  }
  const registered = await registerProject({
    args,
    projectPath: path.resolve(args.project),
    existing,
    targetsFile: config.targetsFile,
    publicDir: path.join(rootDir, "public"),
    t3Bin: () => config.t3Bin,
    t3ClientFactory,
  });
  return { ok: true, action: "registered", ...registered, hotReloaded: signalServer() };
}

const USAGE_TEXT = [
  "Usage:",
  "  node scripts/register-target.mjs --project <repo-path> [--thread <thread-id>] [--name <title>] [--id <slug>] [--board <url>] [--logo <file>]",
  "  node scripts/register-target.mjs --remove --id <slug>",
].join("\n");

/** @param {string[]} argv @param {{ rootDir?: string, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} [options] @returns {Promise<number>} */
export async function runRegisterCli(
  argv,
  { rootDir = defaultRootDir, env = process.env, log = console.log } = {},
) {
  const args = parseRegisterArgs(argv);
  if (args.help || (!args.project && !args.id)) {
    log(USAGE_TEXT);
    return args.help ? 0 : 1;
  }
  const result = await runRegister({ args, rootDir, env });
  log(
    result.action === "noop" ? `Target "${result.id}" was not registered.` : JSON.stringify(result),
  );
  return 0;
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  runRegisterCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exit(code);
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(message);
      process.exit(1);
    });
}
