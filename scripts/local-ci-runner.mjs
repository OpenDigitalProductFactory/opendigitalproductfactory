#!/usr/bin/env node
// local-ci-runner.mjs — Node-native port of scripts/local-ci-runner.sh
// (BI-2272D840). Same non-mutating scratch-worktree contract, but built out
// of Node primitives (spawnSync git/docker, net.connect for the DB port
// probe) instead of POSIX sh + awk/sed/nc. Test fixtures still require a
// native POSIX shell; on Windows the shared adapter supplies verified Git
// for Windows to children without changing the parent process environment.
//
// This file is the canonical implementation on every host.
// scripts/local-ci-runner.sh is a compatibility entry point that delegates
// here so the lease/resource contract has one implementation source.

import { parseArgs as utilParseArgs } from "node:util";
import { scriptArgv } from "./lib/script-argv.mjs";
import { spawnSync } from "node:child_process";
import { runGit } from "./lib/git.mjs";
import { X_OK } from "node:constants";
import { accessSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { delimiter, dirname, join } from "node:path";
import {
  assertLocalCiCleanupTarget,
  createLocalCiSlotManifest,
  localCiSlotEnvironment,
  resolveLocalCiRootClone,
} from "./lib/local-ci-slot-manifest.mjs";
import {
  LOCAL_CI_BASE_FRESHNESS,
  refreshAcceptedBase,
  resolveBaseFreshnessPolicy,
} from "./lib/local-ci-base-freshness.mjs";
import { ensureFullHistory } from "./lib/git-shallow-preflight.mjs";
import { EXIT_CHILD_SIGNAL_DEATH, EXIT_RUNNER_PREREQUISITE_UNAVAILABLE, missingGitObjectIds, sourceObjectPreview } from "./lib/sandbox-freshness.mjs";
import { parseRepositoryPnpmVersion, resolvePinnedPnpmInvocation } from "./lib/pinned-pnpm.mjs";
import { isEntryModule } from "./lib/entry-module.mjs";
import { resolveHostCommandInvocation } from "./lib/host-command-invocation.mjs";
import { guardShellEnv } from "./lib/guard-bash.mjs";
import { GATE_EXIT, sourcePreflightRemedy } from "./lib/gate-exit-classification.mjs";
import { waitForDpf2Reservation } from "./lib/local-convergence-lock.mjs";
import { GuardRuntimeEnvironmentError } from "./lib/load-pinned-guard-typescript.mjs";

function die(message, code = 1) {
  // BI-8304AB09: write BOTH streams so gate-worktree log capture cannot drop the cause.
  const line = `local-ci-runner: ${message}\n`;
  process.stdout.write(line);
  process.stderr.write(line);
  process.exit(code);
}

/**
 * A prerequisite the runner sets up before grading was unavailable — network,
 * Docker or disk. Exit 1 would be recorded as a reasonless `failed` against a
 * SHA nothing graded; this code is recorded as infrastructure and retried.
 * Not for conditions a retry cannot clear (a foreign port owner, bad input).
 */
function dieUnavailable(message) {
  die(message, EXIT_RUNNER_PREREQUISITE_UNAVAILABLE);
}

function git(args, cwd, options) {
  return runGit(args, { cwd: cwd ?? process.cwd(), env: { ...process.env, GIT_NO_LAZY_FETCH: "1" }, ...options });
}

function gitOrEmpty(args, cwd) {
  const result = git(args, cwd);
  return result.status === 0 ? result.stdout.trim() : "";
}

function gitOutput(args, cwd) {
  const result = git(args, cwd);
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `git ${args.join(" ")} failed`).trim());
  }
  return result.stdout;
}

function redactUrl(url) {
  return url.replace(/\/\/.*@/, "//***@");
}

function environmentValue(env, name) {
  const target = name.toLowerCase();
  const entry = Object.entries(env).find(([key]) => key.toLowerCase() === target);
  return entry?.[1] ?? "";
}

function withCanonicalPath(env, pathValue, platform) {
  if (platform !== "win32") return { ...env, PATH: pathValue };
  return Object.fromEntries([
    ...Object.entries(env).filter(([key]) => key.toLowerCase() !== "path"),
    ["PATH", pathValue],
  ]);
}

export function executableOnPath(command, { env = process.env, platform = process.platform } = {}) {
  const extensions = platform === "win32"
    ? (environmentValue(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";")
    : [""];
  for (const entry of environmentValue(env, "PATH").split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(entry, `${command}${extension}`);
      try {
        accessSync(candidate, platform === "win32" ? undefined : X_OK);
        return candidate;
      } catch {
        // Continue through the admitted PATH.
      }
    }
  }
  return "";
}

export function resolveLocalCiPnpmInvocation(
  hostPnpm,
  args,
  { env = process.env, platform = process.platform } = {},
) {
  return platform === "win32"
    ? resolveHostCommandInvocation(hostPnpm, args, { env, platform })
    : { command: hostPnpm, args };
}

function shellSingleQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

export function preparePinnedPnpmEnvironment({
  packageManager,
  toolchainDir,
  env = process.env,
  platform = process.platform,
  spawnSyncImpl = spawnSync,
}) {
  const expectedVersion = parseRepositoryPnpmVersion(packageManager);
  if (!expectedVersion) throw new Error(`local CI requires packageManager=pnpm@<version>; received ${packageManager || "missing"}`);
  const hostPnpm = executableOnPath("pnpm", { env, platform });
  if (!hostPnpm) throw new Error("local CI could not resolve pnpm on the admitted PATH");
  const runOptions = { encoding: "utf8", env };
  const observedInvocation = resolveLocalCiPnpmInvocation(
    hostPnpm,
    ["--version"],
    { env, platform },
  );
  const observed = spawnSyncImpl(
    observedInvocation.command,
    observedInvocation.args,
    runOptions,
  );
  if (observed.status !== 0) {
    throw new Error(`local CI could not inspect host pnpm: ${(observed.stderr || observed.stdout || "unknown error").trim()}`);
  }
  const actualVersion = observed.stdout.trim();
  if (actualVersion === expectedVersion) {
    return {
      mode: "host-match",
      expectedVersion,
      actualVersion,
      hostPnpm,
      env: withCanonicalPath(env, environmentValue(env, "PATH"), platform),
    };
  }

  const pinnedInvocation = resolvePinnedPnpmInvocation(hostPnpm, actualVersion, expectedVersion, []);
  const pinnedPrefix = pinnedInvocation.args;
  const bootstrapInvocation = resolveLocalCiPnpmInvocation(
    pinnedInvocation.command,
    [...pinnedPrefix, "--version"],
    { env, platform },
  );
  const bootstrap = spawnSyncImpl(
    bootstrapInvocation.command,
    bootstrapInvocation.args,
    runOptions,
  );
  if (bootstrap.status !== 0 || bootstrap.stdout.trim() !== expectedVersion) {
    throw new Error(
      `local CI could not provision repository-pinned pnpm ${expectedVersion}: ` +
      `${(bootstrap.stderr || bootstrap.stdout || "version mismatch").trim()}`,
    );
  }

  mkdirSync(toolchainDir, { recursive: true });
  if (platform === "win32") {
    // Direct Node callers use this entrypoint instead of reparsing a .cmd shim.
    writeFileSync(
      join(toolchainDir, "pnpm.cjs"),
      `const { spawnSync } = require("node:child_process");\n` +
      `const result = spawnSync(${JSON.stringify(bootstrapInvocation.command)}, ` +
      `[...${JSON.stringify(bootstrapInvocation.args.slice(0, -1))}, ...process.argv.slice(2)], ` +
      `{ stdio: "inherit", env: process.env, shell: false });\n` +
      `if (result.error) throw result.error;\nprocess.exit(result.status ?? 1);\n`,
    );
    writeFileSync(
      join(toolchainDir, "pnpm.cmd"),
      `@echo off\r\n"${process.execPath}" "%~dp0pnpm.cjs" %*\r\n`,
    );
  } else {
    const shimPath = join(toolchainDir, "pnpm");
    writeFileSync(
      shimPath,
      `#!/bin/sh\nexec ${shellSingleQuote(hostPnpm)} ${pinnedPrefix.map(shellSingleQuote).join(" ")} "$@"\n`,
    );
    chmodSync(shimPath, 0o755);
  }
  return {
    mode: "pinned-shim",
    expectedVersion,
    actualVersion,
    hostPnpm,
    env: {
      ...withCanonicalPath(
        env,
        `${toolchainDir}${delimiter}${environmentValue(env, "PATH")}`,
        platform,
      ),
      DPF_LOCAL_CI_PINNED_PNPM_VERSION: expectedVersion,
    },
  };
}

async function tcpReachable(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function dockerAvailable() {
  const result = spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8" });
  return result.status === 0;
}

export function planPostgresOwnership({
  hasDocker,
  manifestContainerExists,
  manifestContainerUsesPgvector,
  assignedPortReachable,
}) {
  if (!hasDocker) return "unavailable";
  if (manifestContainerExists && !manifestContainerUsesPgvector) return "replace";
  if (manifestContainerExists) return "reuse";
  if (assignedPortReachable) return "foreign-port-conflict";
  return "provision";
}

/**
 * The slot Postgres is gate substrate every worktree on the machine depends on,
 * so it carries the same restart policy as the primary stack (BI-277ECBDB): a
 * host or Docker Desktop restart must not silently remove it. `unless-stopped`
 * still honours a deliberate stop.
 */
export const SLOT_POSTGRES_RESTART_POLICY = "unless-stopped";

export function slotPostgresProvisionArgs(postgres) {
  return [
    "run", "-d", "--name", postgres.container,
    "--restart", SLOT_POSTGRES_RESTART_POLICY,
    "-p", `${postgres.hostPort}:5432`,
    "-v", `${postgres.volume}:/var/lib/postgresql/data`,
    "-e", "POSTGRES_USER=dpf", "-e", "POSTGRES_PASSWORD=dpf_dev",
    "-e", `POSTGRES_DB=${postgres.database}`,
    "pgvector/pgvector:pg16",
  ];
}

/** Reuse brings a container provisioned before the policy existed up to it, then starts it. */
export function slotPostgresReuseCommands(container) {
  return [
    ["update", "--restart", SLOT_POSTGRES_RESTART_POLICY, container],
    ["start", container],
  ];
}

/**
 * Recreate the admitted slot's disposable database before each exact candidate.
 * The container and database identities are derived from the slot manifest; the
 * strict shape check keeps this recovery path away from developer/production DBs.
 */
/** A reset step lost a race with another reset of the same slot. */
const SLOT_RESET_RACE = /already exists|duplicate key value|is being accessed by other users/i;

/** The slot database could not be prepared: a prerequisite, never a verdict. */
export class SlotDatabaseResetError extends Error {}

export function resetOwnedSlotDatabase({
  container,
  database,
  run = spawnSync,
  attempts = 3,
  pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
}) {
  if (!/^dpf-local-ci-postgres-\d+$/.test(container) || !/^dpf_local_ci_\d+$/.test(database)) {
    throw new Error(`refusing non-slot Postgres reset: ${container}/${database}`);
  }
  const commands = [
    ["exec", container, "dropdb", "--if-exists", "--force", "-U", "dpf", database],
    ["exec", container, "createdb", "-U", "dpf", "-O", "dpf", database],
  ];
  // BI-AE87D2BE: drop-then-create is not atomic. Two resets of one slot
  // interleave into "duplicate key value violates unique constraint
  // pg_database_datname_index", which failed gates before any test ran. A race
  // is retried from the drop; any other error, or a race that persists, fails.
  for (let attempt = 1; ; attempt += 1) {
    let raced = false;
    for (const args of commands) {
      const result = run("docker", args, { encoding: "utf8" });
      if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || "unknown Docker error").trim();
        if (!SLOT_RESET_RACE.test(detail) || attempt >= attempts) {
          throw new SlotDatabaseResetError(`could not reset disposable slot database ${database}: ${detail}`);
        }
        raced = true;
        break;
      }
    }
    if (!raced) return;
    pause(250 * attempt);
  }
}

async function resolveDatabaseUrl(env, manifest) {
  if (env.DPF_LOCAL_CI_ALLOW_EXPLICIT_DATABASE_URL === "1") {
    if (env.DPF_LOCAL_CI_TEST_DATABASE_URL) return env.DPF_LOCAL_CI_TEST_DATABASE_URL;
    if (env.DATABASE_URL) return env.DATABASE_URL;
  }

  const hasDocker = dockerAvailable();
  if (!hasDocker) return "";

  // BET-5 (BI-032B49EB): the provisioned Postgres must ship pgvector — recreate
  // a pre-BET-5 alpine-image container onto pgvector rather than reuse it.
  // A listener on the assigned port is not ownership evidence: only the exact
  // manifest container may satisfy this slot.
  let inspect = spawnSync("docker", ["inspect", manifest.postgres.container], { encoding: "utf8" });
  let manifestContainerExists = inspect.status === 0;
  let manifestContainerUsesPgvector = false;
  if (manifestContainerExists) {
    const image = spawnSync("docker", ["inspect", manifest.postgres.container, "--format", "{{.Config.Image}}"], { encoding: "utf8" });
    manifestContainerUsesPgvector = (image.stdout || "").includes("pgvector");
    if (!manifestContainerUsesPgvector) {
      spawnSync("docker", ["rm", "-f", manifest.postgres.container], { encoding: "utf8" });
      manifestContainerExists = false;
    }
  }

  const ownershipPlan = planPostgresOwnership({
    hasDocker,
    manifestContainerExists,
    manifestContainerUsesPgvector,
    assignedPortReachable: await tcpReachable("127.0.0.1", manifest.postgres.hostPort),
  });
  if (ownershipPlan === "foreign-port-conflict") {
    die(
      `${manifest.slotKey} Postgres port ${manifest.postgres.hostPort} is occupied, ` +
      `but manifest container ${manifest.postgres.container} does not exist; refusing foreign database reuse`,
    );
  }
  if (ownershipPlan === "provision") {
    const run = spawnSync("docker", slotPostgresProvisionArgs(manifest.postgres), { encoding: "utf8" });
    if (run.status !== 0) {
      dieUnavailable(`could not provision ${manifest.postgres.container}: ${(run.stderr || run.stdout || "").trim()}`);
    }
  } else {
    const [updatePolicy, startContainer] = slotPostgresReuseCommands(manifest.postgres.container);
    const update = spawnSync("docker", updatePolicy, { encoding: "utf8" });
    if (update.status !== 0) {
      dieUnavailable(`could not set the restart policy of ${manifest.postgres.container}: ${(update.stderr || update.stdout || "").trim()}`);
    }
    const start = spawnSync("docker", startContainer, { encoding: "utf8" });
    if (start.status !== 0) {
      dieUnavailable(`could not start ${manifest.postgres.container}: ${(start.stderr || start.stdout || "").trim()}`);
    }
  }

  for (let tries = 0; tries < 30; tries += 1) {
    const ready = spawnSync("docker", ["exec", manifest.postgres.container, "pg_isready", "-U", "dpf", "-d", manifest.postgres.database], { encoding: "utf8" });
    if (ready.status === 0) {
      resetOwnedSlotDatabase({
        container: manifest.postgres.container,
        database: manifest.postgres.database,
      });
      return manifest.postgres.url;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  // BI-277ECBDB: a container that runs but never accepts connections is
  // substrate failure. Returning "" here let the gate continue against the
  // port-1 placeholder and fail later as if the diff were at fault.
  dieUnavailable(`slot PostgreSQL ${manifest.postgres.container} never became ready (pg_isready failed for 30s)`);
}

export const LOCAL_CI_MISSING_DATABASE_URL = "postgresql://dpf:dpf_dev@127.0.0.1:1/dpf_local_ci_missing_database";

/**
 * Turn a spawnSync result into an exit code that says what happened
 * (BI-F22B4EEE).
 *
 * `result.status ?? 1` was the whole bug. A child killed by a signal reports
 * `status: null`, so the `?? 1` collapsed SIGKILL into exit 1 — the same code a
 * failing test suite produces — and the signal was never read. classifyGateOutcome
 * then recorded "local-CI lease gate failed.", a PRODUCT verdict, for a host that
 * had run out of memory.
 *
 * That is the failure mode the blocked_* statuses exist to prevent, and it is the
 * one that had no code. Observed live: the child died at the vitest ->
 * production-build boundary after 25,447 tests passed, leaving no build receipt
 * and no error text, on a box carrying ten concurrent gate claims.
 *
 * The signal name goes to stderr because the child's own output is inherited and
 * ends mid-stream — without this line there is nothing anywhere saying a signal
 * occurred, which is exactly how five gate runs produced no diagnosable reason.
 */
export function resolveChildExit(result) {
  if (result?.signal) {
    process.stderr.write(
      `local-ci-runner: the build child was killed by ${result.signal} rather than exiting. ` +
      "This is infrastructure evidence, not a product build failure — most often the host " +
      "running out of memory under concurrent gate load. Re-run when the box is quieter.\n",
    );
    return EXIT_CHILD_SIGNAL_DEATH;
  }
  if (typeof result?.status === "number") return result.status;
  // No status and no signal: spawn itself failed. Still not a product verdict,
  // but we cannot claim a signal we did not observe.
  if (result?.error) {
    process.stderr.write(`local-ci-runner: could not run the build child: ${result.error.message}\n`);
  }
  return 1;
}

/**
 * Clear the previous run's per-stage receipts before this run starts
 * (BI-F22B4EEE).
 *
 * `local-integration-ci` reads `${metadataOut}.vitest.json`,
 * `.typecheck.json` and `.build.json` back when it assembles evidence. They
 * were never cleared between runs, so a run could find a PREVIOUS run's
 * receipts and treat their stages as satisfied. Observed live: a "gate" that
 * ran for 32 seconds — guard loop only, no typecheck, no vitest — and still
 * emitted a verdict, with receipts beside it from a different tree saying
 * `passed`.
 *
 * A stage that did not run in THIS run must not be able to leave evidence in
 * it. Removal is best-effort: an absent file is the desired state, and failing
 * the gate because a stale receipt could not be deleted would trade one wrong
 * verdict for another.
 */
export function clearStaleStageReceipts(metadataFile, { rm = rmSync } = {}) {
  const cleared = [];
  // BI-F22B4EEE: the metadata record itself is inherited across runs. A
  // failing or killed run that never rewrote it left the previous run's
  // candidateSha and execution.status in place. Delete it at start so neither
  // field can be quoted as this run's verdict.
  const paths = [
    metadataFile,
    `${metadataFile}.vitest.json`,
    `${metadataFile}.typecheck.json`,
    `${metadataFile}.build.json`,
  ];
  for (const path of paths) {
    try {
      rm(path, { force: true });
      cleared.push(path);
    } catch {
      // Best-effort by design — see above.
    }
  }
  return cleared;
}

export function createLocalIntegrationChildInvocation({
  repoTop,
  candidate,
  baseRef,
  candidateSha,
  baseSha,
  baseFreshness,
  slotKey,
  metadataFile,
  testDatabaseUrl,
  env = process.env,
}) {
  const childEnv = { ...env, GIT_NO_LAZY_FETCH: "1" };
  const args = [
    join(repoTop, "scripts", "local-integration-ci.mjs"),
    "--candidate", candidate,
    "--base-ref", baseRef,
    "--candidate-sha", candidateSha,
    "--base-sha", baseSha,
    "--base-freshness-status", baseFreshness.status,
    "--base-resolved-at", baseFreshness.resolvedAt || "",
    "--base-fetch-mode", baseFreshness.fetchMode || "",
    "--slot-key", slotKey,
    "--metadata-out", metadataFile,
  ];
  if (testDatabaseUrl) {
    args.push("--migrate-deploy");
    childEnv.DATABASE_URL = testDatabaseUrl;
  } else {
    // Do not let a host env var or preserved scratch .env silently become the
    // gate database when the runner did not prove ownership of the slot DB.
    childEnv.DATABASE_URL = LOCAL_CI_MISSING_DATABASE_URL;
  }
  return { args, env: childEnv };
}

function realPathOrEmpty(path) {
  try { return realpathSync(path); } catch { return ""; }
}

function inspectScratchSource(workspace, gitCommonDir, candidateGitDir) {
  const entry = lstatSync(workspace, { throwIfNoEntry: false });
  if (!entry) return { owned: true, exists: false, sha: "" };
  if (!entry.isDirectory() || !existsSync(join(workspace, ".git"))) return { owned: false };
  const scratchTop = gitOrEmpty(["rev-parse", "--show-toplevel"], workspace);
  const scratchCommon = gitOrEmpty(["rev-parse", "--path-format=absolute", "--git-common-dir"], workspace);
  const scratchGitDir = gitOrEmpty(["rev-parse", "--absolute-git-dir"], workspace);
  const common = realPathOrEmpty(gitCommonDir);
  const ownGitDir = scratchGitDir && realPathOrEmpty(scratchGitDir);
  if (!common || !ownGitDir || !scratchTop || !scratchCommon
    || realPathOrEmpty(scratchTop) !== realPathOrEmpty(workspace)
    || realPathOrEmpty(scratchCommon) !== common
    || ownGitDir === common || ownGitDir === realPathOrEmpty(candidateGitDir)) {
    return { owned: false };
  }
  const sha = gitOrEmpty(["rev-parse", "--verify", "HEAD^{commit}"], workspace);
  return sha ? { owned: true, exists: true, sha } : { owned: false };
}

function independentPromisorStore({ root, gitCommonDir, candidateGitDir, repoTop }) {
  // Hydration is never offered through a populated primary checkout, a shared
  // alternate, or Git variables that can redirect object or repository writes.
  const common = realPathOrEmpty(gitCommonDir);
  const objects = join(common, "objects");
  const routed = ["GIT_COMMON_DIR", "GIT_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_QUARANTINE_PATH"].some((key) => process.env[key]);
  return !routed && common && realPathOrEmpty(candidateGitDir) !== common
    && realPathOrEmpty(join(root, ".git")) === common && !existsSync(join(common, "index"))
    && realPathOrEmpty(objects) === objects && !existsSync(join(objects, "info", "alternates"))
    && gitOrEmpty(["config", "--type=bool", "--get", "remote.origin.promisor"], repoTop) === "true";
}

function inspectSourceObjects(repoTop, commits) {
  // --no-walk examines exactly these trees, not every ancestor's blobs.
  // --missing=print enumerates absent objects without doing a promisor fetch.
  const result = git(["rev-list", "--objects", "--no-object-names", "--no-walk", "--missing=print", ...commits], repoTop);
  const missing = result.ok
    ? [...new Set(result.stdout.split(/\r?\n/).flatMap((line) => {
      const id = /^\?([a-f0-9]{64}|[a-f0-9]{40})$/.exec(line)?.[1];
      return id ? [id] : [];
    }))].sort()
    : missingGitObjectIds(result.stderr);
  return { ok: result.ok, missing };
}

function ensureScratchWorkspace(root, workspace, baseSha, refuseLateMissing) {
  mkdirSync(dirname(workspace), { recursive: true });
  const add = git(["-C", root, "worktree", "add", "--detach", workspace, baseSha]);
  if (!add.ok) {
    refuseLateMissing(add);
    const forced = git(["-C", root, "worktree", "add", "--force", "--detach", workspace, baseSha]);
    if (!forced.ok) {
      refuseLateMissing(forced);
      dieUnavailable(`could not create scratch workspace ${workspace}: ${forced.stderr}`);
    }
  }
}

function cleanScratchWorkspace(workspace, baseSha, refuseLateMissing) {
  // Avoid moving whatever branch the previous slot run left checked out.
  const checkout = git(["checkout", "--detach", "--force", "--quiet", baseSha], workspace);
  if (!checkout.ok) {
    refuseLateMissing(checkout);
    dieUnavailable(`could not reset the owned scratch workspace: ${checkout.stderr}`);
  }
  const clean = git(["clean", "-fd", "--quiet", "-e", "node_modules", "-e", ".env"], workspace);
  if (!clean.ok) dieUnavailable(`could not clean the owned scratch workspace: ${clean.stderr}`);
}

async function main() {
  const argv = scriptArgv();
  // strict: false keeps the old tolerance: flags this script does not read are ignored.
  const { values } = utilParseArgs({
    args: argv,
    strict: false,
    allowPositionals: true,
    options: Object.fromEntries(["candidate", "base-ref", "slot-key", "workspace"].map((name) => [name, { type: "string" }])),
  });
  const valueAfter = (flag) => {
    const value = values[flag.replace(/^--/, "")];
    return value === undefined ? "" : typeof value === "string" ? value : undefined;
  };

  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/local-ci-runner.mjs [options]\n\n" +
      "Options:\n" +
      "  --candidate BRANCH   Branch to gate (default: current branch)\n" +
      "  --base-ref REF       Locally available accepted-base ref (default: origin/main)\n" +
      "  --fetch-base         Compatibility alias for the default required online refresh\n" +
      "  --offline-accepted-base  Explicitly use the locally available base without network proof\n" +
      "  --slot-key SLOT      Admitted physical slot (default: DPF_LOCAL_CI_SLOT_KEY or slot-0)\n" +
      "  --workspace PATH     Explicit scratch workspace override (default: admitted manifest)\n" +
      "  --dry-run            Print the resolved workspace + plan; run nothing\n" +
      "  --help               Show this help\n",
    );
    process.exit(0);
  }

  const env = process.env;
  let candidate = valueAfter("--candidate");
  const baseRef = valueAfter("--base-ref") || env.DPF_LOCAL_CI_BASE_REF || "origin/main";
  let baseFreshnessPolicy;
  try {
    baseFreshnessPolicy = resolveBaseFreshnessPolicy({ argv, env, baseRef });
  } catch (error) {
    die(error instanceof Error ? error.message : String(error));
  }
  const slotKey = valueAfter("--slot-key") || env.DPF_LOCAL_CI_SLOT_KEY || "slot-0";
  let workspace = valueAfter("--workspace") || env.DPF_LOCAL_CI_WORKSPACE || "";
  const dryRun = argv.includes("--dry-run");

  if (!candidate) candidate = gitOrEmpty(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (candidate === "HEAD") die("cannot gate a detached HEAD — pass --candidate BRANCH");
  if (candidate === "main") die("gate topic branches, not main");
  if (!baseRef) die("--base-ref cannot be empty");

  const repoTop = gitOrEmpty(["rev-parse", "--show-toplevel"]);
  const gitCommonDir = gitOrEmpty(["rev-parse", "--path-format=absolute", "--git-common-dir"], repoTop);
  const root = resolveLocalCiRootClone(gitCommonDir);
  const candidateGitDir = gitOrEmpty(["rev-parse", "--absolute-git-dir"], repoTop);
  const manifest = createLocalCiSlotManifest({
    slotKey,
    rootClone: root,
    gitCommonDir,
    candidateGitDir,
  });
  if (!workspace) workspace = manifest.scratch.workspace;

  // BI-8304AB09 / BI-AA2201B0: fail loud on shallow clones + clear stale shallow.lock.
  if (!dryRun) {
    const shallow = ensureFullHistory({
      cwd: root,
      fetch: true,
      log: (line) => {
        process.stdout.write(`${line}\n`);
        process.stderr.write(`${line}\n`);
      },
    });
    if (!shallow.ok) {
      die(shallow.message);
    }
  }

  const candidateSha = gitOrEmpty(["-C", repoTop, "rev-parse", "--verify", candidate]);
  const plannedFreshnessStatus = baseFreshnessPolicy.fetchRequired
    ? "pending-admission-refresh"
    : LOCAL_CI_BASE_FRESHNESS.offlineAccepted;
  const localBaseSha = gitOrEmpty(["-C", repoTop, "rev-parse", "--verify", baseRef]);
  let baseFreshness = {
    status: plannedFreshnessStatus,
    baseSha: localBaseSha || null,
    resolvedAt: null,
    fetchMode: null,
    error: null,
  };
  if (!dryRun) {
    baseFreshness = refreshAcceptedBase({
      policy: baseFreshnessPolicy,
      baseRef,
      cwd: repoTop,
      runGit: gitOutput,
      now: () => new Date(),
    });
  }
  const baseSha = baseFreshness.baseSha || "";
  const baseCommitDate = baseSha ? gitOrEmpty(["-C", repoTop, "show", "-s", "--format=%cI", baseSha]) : "";
  const metadataFile = env.DPF_LOCAL_CI_METADATA_FILE || manifest.evidence.metadata;
  // BI-F22B4EEE: a stage that does not run in THIS run must not inherit the
  // previous run's receipt and be counted as satisfied.
  clearStaleStageReceipts(metadataFile);

  if (dryRun) {
    process.stdout.write("local-ci-runner dry-run\n");
    process.stdout.write(
      `candidate=${candidate}\ncandidateSha=${candidateSha || "unresolved"}\nbaseRef=${baseRef}\nbaseSha=${baseSha || "unresolved"}\nbaseCommitDate=${baseCommitDate}\nfetchBase=${baseFreshnessPolicy.fetchRequired ? "1" : "0"}\nslotKey=${manifest.slotKey}\nmanifestVersion=${manifest.schemaVersion}\nroot=${root}\nworkspace=${workspace}\ncomposeProject=${manifest.compose.project}\nportalUrl=${manifest.portal.url}\npostgresContainer=${manifest.postgres.container}\npostgresDatabase=${manifest.postgres.database}\nmetadataFile=${metadataFile}\n`,
    );
    process.stdout.write(`baseFreshnessPolicy=${baseFreshnessPolicy.mode}\nbaseFreshnessStatus=${baseFreshness.status}\n`);
    process.stdout.write(
      `plan=node scripts/local-integration-ci.mjs --candidate ${candidate} --base-ref ${baseRef} --candidate-sha ${candidateSha} --base-sha ${baseSha} --slot-key ${manifest.slotKey} --metadata-out ${metadataFile} --base-freshness-status ${baseFreshness.status} (in workspace)\n`,
    );
    process.exit(0);
  }

  if (!candidateSha) die(`candidate ref not found locally: ${candidate}`);
  if (baseFreshness.status === LOCAL_CI_BASE_FRESHNESS.fetchFailed) {
    mkdirSync(dirname(metadataFile), { recursive: true });
    writeFileSync(metadataFile, `${JSON.stringify({
      schemaVersion: 2,
      candidateRef: candidate,
      candidateSha,
      baseRef,
      fetchBase: true,
      baseFreshness,
      completedAt: new Date().toISOString(),
    }, null, 2)}\n`);
    dieUnavailable(`required origin/main refresh failed: ${baseFreshness.error}`);
  }
  if (!baseSha) die(`accepted base ref not found locally: ${baseRef} (fetch or set DPF_LOCAL_CI_BASE_REF to a local ref)`);

  process.stdout.write(`local-ci-runner: candidate ${candidate} @ ${candidateSha}\n`);
  process.stdout.write(`local-ci-runner: accepted base ${baseRef} @ ${baseSha}${baseCommitDate ? ` (commit date ${baseCommitDate})` : ""}\n`);
  if (baseFreshness.status === LOCAL_CI_BASE_FRESHNESS.offlineAccepted) {
    process.stdout.write("local-ci-runner: explicit offline mode accepted the locally available base ref\n");
  } else {
    process.stdout.write(`local-ci-runner: origin/main refreshed at admission (${baseFreshness.fetchMode})\n`);
  }

  if (await waitForDpf2Reservation() !== "clear") process.exit(GATE_EXIT.DPF2_RESERVATION_TIMEOUT);
  const refuseSource = (code, kind, missingObjectIds = [], why = "", reason = "") => {
    mkdirSync(dirname(metadataFile), { recursive: true });
    writeFileSync(metadataFile, `${JSON.stringify({
      schemaVersion: 3,
      candidateRef: candidate,
      candidateSha,
      baseRef,
      baseSha,
      baseFreshness,
      sourcePreflight: { kind, missingObjectIds, ...(reason ? { reason } : {}) },
      runLeaseId: env.DPF_NONPROD_LEASE_ID || null,
      completedAt: new Date().toISOString(),
    }, null, 2)}\n`);
    const preview = sourceObjectPreview(missingObjectIds);
    const ids = preview.missingObjectCount ? `${preview.missingObjectIds.join(" ")}. ` : "";
    die(`${kind}: ${ids}${why} ${sourcePreflightRemedy(code, reason)}. See ${metadataFile} for the full list.`.trim(), code);
  };
  const scratch = inspectScratchSource(workspace, gitCommonDir, candidateGitDir);
  if (!scratch.owned) {
    refuseSource(GATE_EXIT.FOREIGN_SCRATCH, "local-ci-foreign-scratch", [],
      "The scratch path is not owned by the candidate Git store.");
  }
  try { assertLocalCiCleanupTarget(manifest, workspace); } catch {
    refuseSource(GATE_EXIT.FOREIGN_SCRATCH, "local-ci-foreign-scratch", [],
      "The scratch path is outside this slot's cleanup boundary.");
  }
  const persistentMissing = (ids, why, reason) => refuseSource(
    GATE_EXIT.SOURCE_OBJECTS_MISSING, "local-ci-source-objects-missing", ids, why, reason,
  );
  const refuseLateMissing = (result) => {
    const ids = missingGitObjectIds(result.stderr);
    if (ids.length) persistentMissing(ids, "Git reported missing objects after source preflight.");
  };

  const mergeBases = git(["merge-base", "--all", baseSha, candidateSha], repoTop);
  if (!mergeBases.ok && mergeBases.status !== 1) {
    persistentMissing(missingGitObjectIds(mergeBases.stderr), "Could not inspect the exact merge bases.");
  }
  const commits = [...new Set([baseSha, candidateSha, ...mergeBases.stdout.trim().split(/\s+/), scratch.sha].filter(Boolean))];
  const source = inspectSourceObjects(repoTop, commits);
  if (!source.ok) persistentMissing(source.missing, "Could not enumerate the pinned source trees.");
  if (source.missing.length) {
    if (!baseFreshnessPolicy.fetchRequired) {
      refuseSource(EXIT_RUNNER_PREREQUISITE_UNAVAILABLE, "local-ci-source-objects-unavailable", source.missing,
        "Offline mode cannot hydrate objects. Retry online after confirming the lane store.");
    }
    if (!independentPromisorStore({ root, gitCommonDir, candidateGitDir, repoTop })) {
      persistentMissing(source.missing, "This is not an independent lane store.", "lane-store-not-independent");
    }
    const fetch = git(["fetch", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance",
      "--refmap=", "--filter=blob:none", "origin", "--stdin"], repoTop,
    { input: `${source.missing.join("\n")}\n` });
    if (!fetch.ok) {
      refuseSource(EXIT_RUNNER_PREREQUISITE_UNAVAILABLE, "local-ci-source-objects-unavailable", source.missing,
        "The lane store's promisor fetch failed. Retry once the lane's origin is reachable.");
    }
    const hydrated = inspectSourceObjects(repoTop, commits);
    if (!hydrated.ok || hydrated.missing.length) {
      persistentMissing(hydrated.missing, "The one permitted fetch did not make the pinned source trees readable.");
    }
  }

  if (!scratch.exists) ensureScratchWorkspace(root, workspace, baseSha, refuseLateMissing);
  cleanScratchWorkspace(workspace, baseSha, refuseLateMissing);

  const slotEnv = localCiSlotEnvironment(manifest);
  const packageManager = JSON.parse(readFileSync(join(workspace, "package.json"), "utf8")).packageManager;
  let pnpmToolchain;
  try {
    pnpmToolchain = preparePinnedPnpmEnvironment({
      packageManager,
      toolchainDir: join(workspace, ".dpf-local-ci-toolchain", "bin"),
      env: guardShellEnv({ ...env, ...slotEnv }),
    });
  } catch (error) {
    if (error instanceof GuardRuntimeEnvironmentError) dieUnavailable(error.message);
    die(error instanceof Error ? error.message : String(error));
  }
  process.stdout.write(
    `local-ci-runner: pnpm ${pnpmToolchain.expectedVersion} ` +
    `(${pnpmToolchain.mode}${pnpmToolchain.mode === "pinned-shim" ? `; host was ${pnpmToolchain.actualVersion}` : ""})\n`,
  );
  let testDatabaseUrl;
  try {
    testDatabaseUrl = await resolveDatabaseUrl(env, manifest);
  } catch (error) {
    // Nothing was graded; record a prerequisite, not a failed verdict (BI-AE87D2BE).
    if (!(error instanceof SlotDatabaseResetError)) throw error;
    dieUnavailable(error.message);
  }
  const invocation = createLocalIntegrationChildInvocation({
    repoTop,
    candidate,
    baseRef,
    candidateSha,
    baseSha,
    baseFreshness,
    slotKey: manifest.slotKey,
    metadataFile,
    testDatabaseUrl,
    env: pnpmToolchain.env,
  });
  if (testDatabaseUrl) {
    process.stdout.write(`local-ci-runner: test database ${redactUrl(testDatabaseUrl)}\n`);
  } else {
    process.stderr.write("local-ci-runner: WARNING no test database resolved — running without migrate deploy; Prisma-touching tests will fail loud\n");
  }

  const result = spawnSync(process.execPath, invocation.args, { cwd: workspace, stdio: "inherit", env: invocation.env });
  process.exit(resolveChildExit(result));
}

if (isEntryModule(import.meta.url)) main();
