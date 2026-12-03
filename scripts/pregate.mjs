#!/usr/bin/env node
// pregate.mjs — host-native/Node-first entry point for `pnpm run pregate`
// (BI-2272D840).
//
// Context: BI-C22152E7 hit a Codex Windows worktree where the automatic
// `pnpm run pregate` path (`sh scripts/gate-worktree.sh`) could not run —
// native POSIX `sh` was unavailable and WSL could not cleanly read the
// Windows worktree's `.git` indirection. That is harness friction, not a
// product blocker (docs/testing/pre-pr-gate.md), but the process depended on
// the agent recognizing that doctrine and hand-driving the sandbox lease
// steps manually instead of it just working.
//
// The canonical route is now the Node-native gate on every host; the shell
// entry point remains a compatibility wrapper and can be forced only for
// focused debugging. This keeps lease/fence safety in one implementation.

import { parseArgs as utilParseArgs } from "node:util";
import { scriptArgv } from "./lib/script-argv.mjs";
import { spawnSync } from "node:child_process";
import { runForegroundGate, withForegroundCancellation } from "./lib/foreground-gate-process.mjs";
export { runForegroundGate } from "./lib/foreground-gate-process.mjs";
import { createObservedProcessRunner } from "./lib/local-ci-process-observer.mjs";
import { gitTextOrNull } from "./lib/git.mjs";
import { readFailureEvidenceBinding } from "./lib/semantic-review-gate.mjs";
import { readFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpCall } from "./lib/mcp-client.mjs";
import { resolveMcpCredential } from "./lib/mcp-credential.mjs";
import { readEarlyQuiescenceStatus, quiescenceBlocksWrites, quiescenceWait } from "./lib/gate-quiescence.mjs";

// BI-78B653D5: the interrupted-gate recovery path releases a lease with
// whatever credential the gate itself would use; none configured is "cannot
// release", never a crash.
function resolveMcpCredentialOrNull({ mcpUrl, env = process.env }) {
  try {
    return resolveMcpCredential({ mcpUrl, env }).bearer;
  } catch {
    return null;
  }
}
import { checkHostDiskSpace } from "./lib/disk-space-preflight.mjs";
import { GATE_EXIT } from "./lib/gate-exit-classification.mjs";
import { waitForDpf2Reservation } from "./lib/local-convergence-lock.mjs";
import {
  createLocalCiSlotManifest,
  LOCAL_CI_SLOT_KEYS,
  resolveLocalCiRootClone,
} from "./lib/local-ci-slot-manifest.mjs";
import {
  isRecoverableInterruptedGateState,
  readLocalCiGateState,
  writeLocalCiGateState,
} from "./lib/local-ci-gate-state.mjs";
import {
  releaseDeadLocalQueueObserversForGate,
  releaseLocalQueueObserver,
} from "./lib/local-queue-observer.mjs";
import {
  installBrokenPipeTolerance,
  isVerboseGateConsole,
} from "./lib/pregate-console.mjs";
import { collectSlotVerdicts, livePregateMarkerPath, resolveWorktreeContext } from "./pregate-status.mjs";
import {
  liveGateRefusal,
  readLivePregate,
  removePregateLiveMarker,
  updatePregateLiveStage,
  writePregateLiveMarker,
} from "./lib/pregate-live.mjs";
import { reconcileSlots } from "./lib/pregate-status.mjs";
import { isEntryModule } from "./lib/entry-module.mjs";
import { runWithHostMcpTrust } from "./lib/mcp-host-trust.mjs";

const THIS_FILE = fileURLToPath(import.meta.url);
const SCRIPT_DIR = dirname(THIS_FILE);
export const WINDOWS_WRAPPER_TERMINATED_STATUS = 4294967295;

// BI-A9CF0D69 (plan §3 M5): the wrapper's exit 0 must MEAN "gated and passed".
// Historically a run that gave up while queued could surface exit 0 having
// gated nothing (BI-2C7F51BA), and pregate:status existed to compensate. The
// compensation stays (a SHA-bound record beats any exit code), but the wrapper
// no longer tells the lie: an abandoned admission window, or a zero exit the
// slot records cannot corroborate as PASS-at-HEAD, exits this distinct code.
export const ABANDONED_OR_UNRECORDED_EXIT_CODE = 7;

// Invocations that legitimately exit 0 without writing a PASS record: routing
// probes and evidence replays change nothing about the tree and are exempt
// from record corroboration — the same closed set shouldRunPreflight() exempts.
export function isRecordExemptInvocation(args) {
  return (
    args.includes("--dry-run")
    || args.includes("--finalize-evidence")
    || args.includes("--help")
    || args.includes("-h")
  );
}

// BI-D0C3F242: the host-disk floor guards builds. A routing probe, help or an
// evidence replay builds nothing, so the runner's free disk must not decide it.
export function shouldCheckHostDisk(args) {
  return !isRecordExemptInvocation(args);
}

/** The flag that forces a re-gate of a HEAD that already passed (BI-1669E08A). */
export const FORCE_RERUN_FLAG = "--force-rerun";

/**
 * BI-1669E08A. Should this invocation reuse the PASS already recorded for HEAD
 * instead of starting a second run?
 *
 * A second run of an identical tree cannot add information — its verdict is
 * either the same or wrong — but it can destroy some, because a run takes the
 * record the moment it starts. Both observed erasures on this install ran that
 * way: 2026-09-10 a waiting loop re-invoked pregate and a 0xC0000142 launch
 * failure ate the PASS; 2026-09-12 nothing re-invoked anything at all — the
 * durable-wait detached resumer gated to a PASS and the original queued claim
 * was then also admitted, wrote `running` over it, and died on starvation.
 *
 * Deliberately keyed on the SAME reconciled verdict the exit-honesty rule uses,
 * so "already passed" cannot mean one thing to the wrapper's entry and another
 * to its exit. Anything but PASS runs the gate, and an unreadable record runs it
 * too: corroboration that cannot be read is not corroboration (BI-A9CF0D69).
 *
 * @returns {{ reuse: boolean, reason: string }}
 */
export function shouldReuseExistingPass({ args = [], verdictAtHead = "" } = {}) {
  if (isRecordExemptInvocation(args)) {
    return { reuse: false, reason: "record-exempt invocation — it acts on the record rather than reading it" };
  }
  if (args.includes(FORCE_RERUN_FLAG)) {
    return { reuse: false, reason: `${FORCE_RERUN_FLAG} was passed — re-gating a HEAD that already has a verdict` };
  }
  if (verdictAtHead !== "PASS") {
    return {
      reuse: false,
      reason: verdictAtHead
        ? `verdict at HEAD is ${verdictAtHead}, not PASS`
        : "verdict at HEAD is unreadable",
    };
  }
  return { reuse: true, reason: "a passing local-CI gate record already covers this HEAD" };
}

/**
 * BI-25CB699C: a head that only merged origin/main onto a published, passed
 * head (regenerated registry outputs included) takes the reduced tier —
 * derived-artifact freshness, typecheck and affected tests — reusing that
 * PASS for everything else. The reuse is recorded as a published-correction
 * proof (gate-unrun, integration delegated); CI and the merge queue stay
 * authoritative. Any other class, or a forced re-gate, runs the full gate.
 */
export function shouldTakeReducedTier({ args = [], classification = null } = {}) {
  if (isRecordExemptInvocation(args) || args.includes(FORCE_RERUN_FLAG)) return false;
  return classification === "main-refresh";
}

/**
 * Drop the wrapper-only force flag before the gate sees it — gate-worktree.mjs
 * dies on an unknown option, so forwarding it would turn a deliberate re-gate
 * into a crash (BI-1669E08A).
 */
export function stripForceRerunFlag(args = []) {
  return args.filter((arg) => arg !== FORCE_RERUN_FLAG);
}

// Pure exit-code policy so the honesty rules are unit-testable without a gate:
// timedOut (admission window elapsed, nothing gated) and status-0-without-a-
// corroborating-PASS both map to ABANDONED_OR_UNRECORDED_EXIT_CODE; a genuine
// failure keeps its own status; exempt invocations pass a zero through.
export function resolveWrapperExitCode({ status, timedOut, recordExempt, verdictAtHead }) {
  if (timedOut) return ABANDONED_OR_UNRECORDED_EXIT_CODE;
  if (status !== 0) return status ?? 1;
  if (recordExempt) return 0;
  return verdictAtHead === "PASS" ? 0 : ABANDONED_OR_UNRECORDED_EXIT_CODE;
}
// A gate is single-tenant per worktree: run, resume and --finalize-evidence all
// claim the same fence. Taking it while one is mid-flight kills the running
// gate — observed 2026-09-05, where a --finalize-evidence issued on a stale
// pregate:status line (that line had read an OLDER slot's record) killed a gate
// that was exporting its image. The record became blocked_wrapper_exited and
// the lease release failed as nonprod_lease_not_owner.
//
// pregate:status text is not scoped to the slot currently running, so it cannot
// be the thing a caller checks. The build record can: its own metadata says
// whether THIS worktree has a gate in flight. Refuse on that, not on prose.
export function shouldRefuseWhileGateRunning({ args = [], buildRecord = null } = {}) {
  if (args.includes("--help") || args.includes("-h")) return { refuse: false };
  if (buildRecord?.status !== "running") return { refuse: false };
  const slot = buildRecord.slot ? ` in ${buildRecord.slot}` : "";
  const sha = buildRecord.sha ? ` @ ${String(buildRecord.sha).slice(0, 12)}` : "";
  return {
    refuse: true,
    reason:
      `a gate is already running in this worktree${slot}${sha}. Every pregate entry point — run, `
      + "resume and --finalize-evidence — claims the same fence, so this invocation would kill it. "
      + "While a gate runs here the only safe commands are read-only: git, ls, and reading "
      + "dpf-local-ci-output*.log / dpf-local-ci-gate*.json under .git/worktrees/<name>/. "
      + "Use --finalize-evidence only after the running gate prints its own "
      + "\"rerun --finalize-evidence after quiescence clears\" line.",
  };
}

// The gate record is keyed to the SHA captured when the LEASE is claimed, not to
// the code the build actually compiled. Start a gate on a dirty tree and the
// record keys to the base commit while the build gates your uncommitted code;
// the pre-push hook then compares HEAD against that stale key and refuses, so a
// full lease plus Docker build is burned on a record nothing will accept.
// Confirmed 2026-07-29. The hook is right; the fix is to commit first.
export function shouldRefuseDirtyTree({ args = [], porcelain = "" } = {}) {
  if (isRecordExemptInvocation(args)) return { refuse: false };
  const dirty = String(porcelain)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (dirty.length === 0) return { refuse: false };
  return {
    refuse: true,
    reason:
      `the working tree has ${dirty.length} uncommitted change(s). The gate record is keyed to the `
      + "SHA at lease claim, so a gate started now records the BASE commit and the pre-push hook "
      + "will refuse the push even though the build gated your code. Commit first, then run pregate "
      + "— a second run is a full lease and Docker build, and a contended slot can queue for 20 "
      + "minutes. Do not reach for the push override; the hook is correct.",
  };
}

const DEFAULT_LEASE_WAIT_SECONDS = 7200;

// Host-side guard parity preflight (BI-D35433FB): run the deterministic CI
// policy guards before lease admission so a doomed gate never occupies a
// contended local-integration-ci sandbox slot. Routing probes (--dry-run) and
// evidence replays (--finalize-evidence) change nothing about the tree and
// skip it; DPF_SKIP_PREGATE_PREFLIGHT_REASON is the recorded emergency skip.
export function shouldRunPreflight(args, env = process.env) {
  if (isRecordExemptInvocation(args)) return false;
  if (env.DPF_SKIP_PREGATE_PREFLIGHT_REASON) return false;
  return true;
}

export function detectWorkingShell({ cwd = process.cwd(), spawnSyncImpl = spawnSync, env = process.env } = {}) {
  if (env.DPF_PREGATE_FORCE_NODE === "1") return false;
  try {
    const result = spawnSyncImpl("sh", ["-c", "git rev-parse --show-toplevel"], { cwd, encoding: "utf8" });
    return result.status === 0 && !result.error && Boolean(result.stdout && result.stdout.trim());
  } catch {
    return false;
  }
}

export function shouldUseShell({ env = process.env, cwd = process.cwd(), spawnSyncImpl = spawnSync } = {}) {
  if (env.DPF_PREGATE_FORCE_NODE === "1") return false;
  if (env.DPF_PREGATE_FORCE_SH === "1") {
    return detectWorkingShell({ cwd, spawnSyncImpl });
  }
  return false;
}

function argValue(args, flag) {
  // strict: false keeps the old tolerance: flags pregate does not read are ignored.
  const { values } = utilParseArgs({
    args: scriptArgv(args),
    strict: false,
    allowPositionals: true,
    options: Object.fromEntries(["lease-wait-seconds", "worktree", "branch", "sha"].map((name) => [name, { type: "string" }])),
  });
  const value = values[flag.replace(/^--/, "")];
  return typeof value === "string" ? value : "";
}

function leaseWaitSeconds(args, env) {
  const configured = argValue(args, "--lease-wait-seconds")
    || env.DPF_GATE_LEASE_WAIT_SECONDS
    || String(DEFAULT_LEASE_WAIT_SECONDS);
  const seconds = Number(configured);
  return Number.isFinite(seconds) && seconds >= 0
    ? seconds
    : DEFAULT_LEASE_WAIT_SECONDS;
}

export function createQueuedGateRevivalWindow({
  args = [],
  env = process.env,
  nowMs = Date.now(),
} = {}) {
  return {
    startedAtMs: nowMs,
    deadlineMs: nowMs + leaseWaitSeconds(args, env) * 1000,
  };
}

export function gateArgsForQueuedRevivalWindow({
  args = [],
  window,
  nowMs = Date.now(),
} = {}) {
  const remainingMs = window?.deadlineMs - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;

  const remainingSeconds = String(Math.ceil(remainingMs / 1000));
  const nextArgs = [...args];
  const flagIndex = nextArgs.indexOf("--lease-wait-seconds");
  if (flagIndex >= 0) {
    nextArgs[flagIndex + 1] = remainingSeconds;
  } else {
    nextArgs.push("--lease-wait-seconds", remainingSeconds);
  }
  return nextArgs;
}

function gitText(gitArgs, { cwd, spawnSyncImpl = spawnSync } = {}) {
  const result = spawnSyncImpl("git", gitArgs, { cwd, encoding: "utf8" });
  if (result.error || result.status !== 0) return "";
  return String(result.stdout || "").trim();
}

export function resolvePregateGateContext({
  args = [],
  cwd = process.cwd(),
  spawnSyncImpl = spawnSync,
} = {}) {
  const worktreePath = argValue(args, "--worktree")
    || gitText(["rev-parse", "--show-toplevel"], { cwd, spawnSyncImpl });
  if (!worktreePath) throw new Error("could not resolve worktree path");
  const branch = argValue(args, "--branch")
    || gitText(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: worktreePath, spawnSyncImpl });
  const sha = argValue(args, "--sha")
    || gitText(["rev-parse", "HEAD"], { cwd: worktreePath, spawnSyncImpl });
  const gitCommonDirRaw = gitText(["rev-parse", "--git-common-dir"], { cwd: worktreePath, spawnSyncImpl });
  const statePathRaw = gitText(["rev-parse", "--git-path", "dpf-local-ci-gate.json"], { cwd: worktreePath, spawnSyncImpl });
  if (!branch || branch === "HEAD" || !sha || !gitCommonDirRaw || !statePathRaw) {
    throw new Error("could not resolve local-CI gate git context");
  }
  const gitCommonDir = resolvePath(worktreePath, gitCommonDirRaw);
  const candidateGitDir = dirname(resolvePath(worktreePath, statePathRaw));
  return {
    branch,
    sha,
    worktreePath,
    gitCommonDir,
    rootClone: resolveLocalCiRootClone(gitCommonDir),
    candidateGitDir,
  };
}

export function findRecoverableInterruptedGateStates({
  context,
  readStateImpl = readLocalCiGateState,
} = {}) {
  const found = [];
  for (const slotKey of LOCAL_CI_SLOT_KEYS) {
    const manifest = createLocalCiSlotManifest({
      slotKey,
      rootClone: context.rootClone,
      gitCommonDir: context.gitCommonDir,
      candidateGitDir: context.candidateGitDir,
    });
    const state = readStateImpl(manifest.evidence.state);
    if (isRecoverableInterruptedGateState(state, {
      branch: context.branch,
      sha: context.sha,
    })) {
      found.push({ manifest, state, stateFile: manifest.evidence.state });
    }
  }
  return found;
}

export async function recoverInterruptedGateState({
  stateFile,
  state,
  branch,
  sha,
  childStatus = null,
  childSignal = "",
  mcpUrl = process.env.DPF_MCP_URL || "http://127.0.0.1:3000/api/mcp/v1",
  bearerToken = resolveMcpCredentialOrNull({ mcpUrl }),
  mcpCallImpl = mcpCall,
  releaseLocalQueueObserverImpl = releaseLocalQueueObserver,
  releaseDeadLocalQueueObserversForGateImpl = releaseDeadLocalQueueObserversForGate,
  queueObserverFallbackDirectory = "",
  writeStateImpl = writeLocalCiGateState,
  now = () => new Date().toISOString(),
} = {}) {
  if (!isRecoverableInterruptedGateState(state, { branch, sha })) {
    return { recovered: false, reason: "state-not-recoverable" };
  }

  let releaseSucceeded = false;
  let releaseError = "";
  if (!bearerToken) {
    releaseError = "no MCP credential configured (client_credentials client or DPF_MCP_BEARER_TOKEN)";
  } else {
    try {
      const response = await mcpCallImpl(
        "release_nonprod_environment_lease",
        { leaseId: state.leaseId },
        { mcpUrl, bearerToken },
      );
      releaseSucceeded = response?.success === true;
      if (!releaseSucceeded) releaseError = JSON.stringify(response);
    } catch (error) {
      releaseError = error instanceof Error ? error.message : String(error);
    }
  }

  const recoveryEvent = {
    type: "pregate_interrupted_gate_recovery",
    at: now(),
    childStatus,
    childSignal: childSignal || "",
    releaseAttempted: Boolean(bearerToken),
    releaseSucceeded,
  };
  if (releaseError) recoveryEvent.releaseError = releaseError;

  let queueObserverReleaseAttempted = false;
  let queueObserverReleaseStatus = "";
  let queueObserverReleaseError = "";
  let queueObserverFallbackReleases = [];
  const queueObserver = state.queueObserver;
  if (
    queueObserver
    && typeof queueObserver.path === "string"
    && typeof queueObserver.token === "string"
  ) {
    queueObserverReleaseAttempted = true;
    try {
      const released = releaseLocalQueueObserverImpl({
        path: queueObserver.path,
        token: queueObserver.token,
      });
      queueObserverReleaseStatus = released?.status || "unknown";
    } catch (error) {
      queueObserverReleaseError = error instanceof Error ? error.message : String(error);
    }
  }
  if (!queueObserverReleaseAttempted && queueObserverFallbackDirectory) {
    try {
      queueObserverFallbackReleases = releaseDeadLocalQueueObserversForGateImpl({
        directory: queueObserverFallbackDirectory,
        branch,
        sha,
      });
      if (queueObserverFallbackReleases.length > 0) {
        queueObserverReleaseAttempted = true;
        queueObserverReleaseStatus = `fallback-released:${queueObserverFallbackReleases.length}`;
      }
    } catch (error) {
      queueObserverReleaseAttempted = true;
      queueObserverReleaseError = error instanceof Error ? error.message : String(error);
    }
  }
  if (queueObserverReleaseAttempted) {
    recoveryEvent.queueObserverReleaseStatus = queueObserverReleaseStatus;
    if (queueObserverFallbackReleases.length > 0) {
      recoveryEvent.queueObserverFallbackReleases = queueObserverFallbackReleases;
    }
    if (queueObserverReleaseError) {
      recoveryEvent.queueObserverReleaseError = queueObserverReleaseError;
    }
  }

  const leaseEvents = [
    ...(Array.isArray(state.leaseEvents) ? state.leaseEvents : []),
    recoveryEvent,
  ];
  // BI-D088D06D: the wrapper exiting before a terminal state is infrastructure
  // — a killed process, a host under pressure, a lost control plane. It is NOT
  // a grade on the diff, and it never graded the diff: the run died before it
  // could. Writing "failed" here made pregate:status report FAIL, which reads as
  // "your code is bad", permanently consumed that SHA's verdict, and forced an
  // amend to a fresh SHA. Measured 2026-09-02: 4 of 5 gated branches needed more
  // than one lease attempt.
  //
  // The queued path already recovers (it rewrites status "queued" and preserves
  // the lease). The running path cannot preserve the lease — the slot must be
  // freed for the next claimant — but it must still tell the truth about cause.
  // `blocked_*` is the vocabulary pregate-status already classifies as
  // INCONCLUSIVE, so this needs no reader change and inherits the honest
  // headline the blocked statuses already earn.
  writeStateImpl(stateFile, {
    branch,
    sha,
    gatePassed: false,
    leaseId: state.leaseId,
    evidenceId: "",
    status: "blocked_wrapper_exited",
    expiresAt: state.expiresAt || "",
    resilience: state.resilience ?? null,
    leaseEvents,
    evidencePending: false,
    recovery: {
      reason: "gate-wrapper-exited-before-terminal-state",
      childStatus,
      childSignal: childSignal || "",
      releaseSucceeded,
      releaseError,
      queueObserverReleaseAttempted,
      queueObserverReleaseStatus,
      queueObserverReleaseError,
      queueObserverFallbackReleases,
    },
  });
  return {
    recovered: true,
    releaseSucceeded,
    releaseError,
    leaseId: state.leaseId,
  };
}

export async function reviveInterruptedQueuedGateState({
  stateFile,
  state,
  branch,
  sha,
  childStatus = null,
  childSignal = "",
  releaseLocalQueueObserverImpl = releaseLocalQueueObserver,
  releaseDeadLocalQueueObserversForGateImpl = releaseDeadLocalQueueObserversForGate,
  queueObserverFallbackDirectory = "",
  writeStateImpl = writeLocalCiGateState,
  now = () => new Date().toISOString(),
} = {}) {
  if (!isRecoverableInterruptedGateState(state, { branch, sha }) || state.status !== "queued") {
    return { revived: false, reason: "state-not-queued-revivable" };
  }
  if (childStatus !== WINDOWS_WRAPPER_TERMINATED_STATUS) {
    return { revived: false, reason: "status-not-wrapper-termination" };
  }

  let queueObserverReleaseAttempted = false;
  let queueObserverReleaseStatus = "";
  let queueObserverReleaseError = "";
  let queueObserverFallbackReleases = [];
  const queueObserver = state.queueObserver;
  if (
    queueObserver
    && typeof queueObserver.path === "string"
    && typeof queueObserver.token === "string"
  ) {
    queueObserverReleaseAttempted = true;
    try {
      const released = releaseLocalQueueObserverImpl({
        path: queueObserver.path,
        token: queueObserver.token,
      });
      queueObserverReleaseStatus = released?.status || "unknown";
    } catch (error) {
      queueObserverReleaseError = error instanceof Error ? error.message : String(error);
    }
  }
  if (!queueObserverReleaseAttempted && queueObserverFallbackDirectory) {
    try {
      queueObserverFallbackReleases = releaseDeadLocalQueueObserversForGateImpl({
        directory: queueObserverFallbackDirectory,
        branch,
        sha,
      });
      if (queueObserverFallbackReleases.length > 0) {
        queueObserverReleaseAttempted = true;
        queueObserverReleaseStatus = `fallback-released:${queueObserverFallbackReleases.length}`;
      }
    } catch (error) {
      queueObserverReleaseAttempted = true;
      queueObserverReleaseError = error instanceof Error ? error.message : String(error);
    }
  }

  const revivalEvent = {
    type: "pregate_interrupted_queue_revival",
    at: now(),
    childStatus,
    childSignal: childSignal || "",
    leasePreserved: true,
    queueObserverReleaseAttempted,
    queueObserverReleaseStatus,
  };
  if (queueObserverFallbackReleases.length > 0) {
    revivalEvent.queueObserverFallbackReleases = queueObserverFallbackReleases;
  }
  if (queueObserverReleaseError) revivalEvent.queueObserverReleaseError = queueObserverReleaseError;

  const leaseEvents = [
    ...(Array.isArray(state.leaseEvents) ? state.leaseEvents : []),
    revivalEvent,
  ];
  writeStateImpl(stateFile, {
    branch,
    sha,
    gatePassed: false,
    leaseId: state.leaseId,
    evidenceId: "",
    status: "queued",
    expiresAt: state.expiresAt || "",
    resilience: state.resilience ?? null,
    leaseEvents,
    evidencePending: false,
    recovery: {
      reason: "queued-gate-wrapper-exited-resuming",
      childStatus,
      childSignal: childSignal || "",
      leasePreserved: true,
      queueObserverReleaseAttempted,
      queueObserverReleaseStatus,
      queueObserverReleaseError,
      queueObserverFallbackReleases,
    },
  });
  return {
    revived: true,
    leaseId: state.leaseId,
    queueObserverReleaseStatus,
    queueObserverReleaseError,
  };
}

export async function reviveInterruptedQueuedGate({
  args = [],
  result,
  cwd = process.cwd(),
  spawnSyncImpl = spawnSync,
  releaseLocalQueueObserverImpl = releaseLocalQueueObserver,
  releaseDeadLocalQueueObserversForGateImpl = releaseDeadLocalQueueObserversForGate,
  writeStateImpl = writeLocalCiGateState,
  stderr = process.stderr,
} = {}) {
  const status = result?.status ?? 1;
  if (
    status !== WINDOWS_WRAPPER_TERMINATED_STATUS
    || args.includes("--dry-run")
    || args.includes("--finalize-evidence")
  ) {
    return { revived: false, reason: "not-a-queued-revival-invocation" };
  }
  let context;
  try {
    context = resolvePregateGateContext({ args, cwd, spawnSyncImpl });
  } catch (error) {
    stderr.write(`pregate: queued gate revival skipped (${error.message}).\n`);
    return { revived: false, reason: "context-unavailable" };
  }

  const candidates = findRecoverableInterruptedGateStates({ context })
    .filter((candidate) => candidate.state.status === "queued");
  for (const candidate of candidates) {
    const revived = await reviveInterruptedQueuedGateState({
      stateFile: candidate.stateFile,
      state: candidate.state,
      branch: context.branch,
      sha: context.sha,
      childStatus: result?.status ?? null,
      childSignal: result?.signal || "",
      releaseLocalQueueObserverImpl,
      releaseDeadLocalQueueObserversForGateImpl,
      queueObserverFallbackDirectory: process.env.DPF_LOCAL_QUEUE_OBSERVER_DIR
        || resolvePath(context.gitCommonDir, "dpf-local-ci-queue-observers"),
      writeStateImpl,
    });
    if (revived.revived) {
      stderr.write(
        `pregate: revived interrupted queued local-CI gate for ${context.branch} @ ${context.sha}; preserved lease ${revived.leaseId}; restarting gate observer.\n`,
      );
      return revived;
    }
  }
  return { revived: false, reason: "no-queued-state" };
}

/**
 * `gate-worktree.mjs` exits with this when authoritative control-plane state
 * parks the gate without running CI. Waiting is not failure and must never be
 * recovered as an interrupted execution.
 */
export const EXIT_DURABLE_CONTROL_PLANE_WAIT = 75;
export const EXIT_DURABLE_QUEUE_WAIT = EXIT_DURABLE_CONTROL_PLANE_WAIT;

export async function recoverInterruptedGate({
  args = [],
  result,
  cwd = process.cwd(),
  env = process.env,
  spawnSyncImpl = spawnSync,
  mcpCallImpl = mcpCall,
  stderr = process.stderr,
} = {}) {
  const status = result?.status ?? 1;
  if (status === 0 || args.includes("--dry-run") || args.includes("--finalize-evidence")) {
    return { recovered: false, reason: "not-a-recoverable-invocation" };
  }
  // BI-465B3D60. Exit 75 is the gate telling us it QUEUED, not that it broke:
  // gate-worktree.mjs exits 75 after printing {status:"queued", code:
  // "local_ci_durable_wait", resumeMode:"durable-task"} because the lease is a
  // durable task that outlives this process and resumes on the next invocation.
  //
  // Recovery fired on any non-zero status, so it treated that as an interrupted
  // run, tried to release a lease this process does not own
  // (nonprod_lease_not_owner, retryable:false), and stamped the state `failed`.
  // `pregate:status` then reported "status failed with NO recorded reason" for a
  // lease that was queued, healthy and heartbeating — the exact category error
  // this item was filed for ("losing a slot is not the same verdict as failing a
  // gate"), reintroduced downstream of the classifier that already handles 75.
  //
  // Reproduced on a five-deep queue, unpiped and with no concurrent reader, on
  // three consecutive invocations while the position advanced 3 -> 2.
  if (status === EXIT_DURABLE_CONTROL_PLANE_WAIT) {
    return { recovered: false, reason: "durable-control-plane-wait" };
  }
  let context;
  try {
    context = resolvePregateGateContext({ args, cwd, spawnSyncImpl });
  } catch (error) {
    stderr.write(`pregate: interrupted gate recovery skipped (${error.message}).\n`);
    return { recovered: false, reason: "context-unavailable" };
  }

  const candidates = findRecoverableInterruptedGateStates({ context });
  for (const candidate of candidates) {
    const recovered = await recoverInterruptedGateState({
      stateFile: candidate.stateFile,
      state: candidate.state,
      branch: context.branch,
      sha: context.sha,
      childStatus: result?.status ?? null,
      childSignal: result?.signal || "",
      mcpUrl: env.DPF_MCP_URL || "http://127.0.0.1:3000/api/mcp/v1",
      bearerToken: resolveMcpCredentialOrNull({ mcpUrl: env.DPF_MCP_URL || "http://127.0.0.1:3000/api/mcp/v1", env }),
      mcpCallImpl,
      queueObserverFallbackDirectory: env.DPF_LOCAL_QUEUE_OBSERVER_DIR
        || resolvePath(context.gitCommonDir, "dpf-local-ci-queue-observers"),
    });
    if (recovered.recovered) {
      const releaseText = recovered.releaseSucceeded
        ? "released the lease"
        : `could not release the lease (${recovered.releaseError || "unknown error"})`;
      // BI-FFCFCCE0: the record this path writes is `blocked_wrapper_exited`,
      // which BI-D088D06D introduced precisely so an interrupted wrapper stops
      // reading as a grade on the diff. This line kept the pre-BI-D088D06D
      // wording and said "failed" anyway — the record told the truth while the
      // one sentence an operator actually reads did not.
      stderr.write(
        `pregate: recovered interrupted local-CI gate for ${context.branch} @ ${context.sha}; ${releaseText}; `
          + "recorded blocked_wrapper_exited: the run was interrupted before it could grade the diff, so this is NOT a verdict on your changes. Re-run pregate on the same SHA.\n",
      );
      return recovered;
    }
  }
  return { recovered: false, reason: "no-running-state" };
}

export async function runGateWithQueuedRevival({
  args = [],
  useShell = false,
  env = process.env,
  now = () => Date.now(),
  runGateImpl = runForegroundGate,
  signalSource = process,
  reviveInterruptedQueuedGateImpl = reviveInterruptedQueuedGate,
  recoverInterruptedGateImpl = recoverInterruptedGate,
  stderr = process.stderr,
} = {}) {
  let result;
  let queuedRevivals = 0;
  const queueRevivalWindow = createQueuedGateRevivalWindow({
    args,
    env,
    nowMs: now(),
  });
  return withForegroundCancellation(async signal => {
  for (;;) {
    const invocationArgs = queuedRevivals === 0
      ? args
      : gateArgsForQueuedRevivalWindow({
        args,
        window: queueRevivalWindow,
        nowMs: now(),
      });
    if (!invocationArgs) {
      await recoverInterruptedGateImpl({ args, result });
      stderr.write("pregate: original bounded local-CI admission window elapsed; no further queued gate revival will be started.\n");
      return { result, queuedRevivals, timedOut: true };
    }

    if (useShell) {
      stderr.write("pregate: DPF_PREGATE_FORCE_SH=1 set — routing through compatibility shell entry point.\n");
      result = await runGateImpl("sh", [join(SCRIPT_DIR, "gate-worktree.sh"), ...invocationArgs], { env, signal });
    } else {
      stderr.write("pregate: routing through the Node-native gate (scripts/gate-worktree.mjs).\n");
      result = await runGateImpl(process.execPath, [join(SCRIPT_DIR, "gate-worktree.mjs"), ...invocationArgs], { env, signal });
    }

    if (result.error || (result.status ?? 1) === 0) {
      return { result, queuedRevivals, timedOut: false };
    }
    if (!signal.aborted && now() < queueRevivalWindow.deadlineMs) {
      const revived = await reviveInterruptedQueuedGateImpl({ args, result });
      if (revived.revived) {
        queuedRevivals += 1;
        stderr.write(`pregate: queued gate revival ${queuedRevivals}; continuing within the original bounded admission window without losing FIFO position.\n`);
        continue;
      }
    }
    await recoverInterruptedGateImpl({ args, result });
    return { result, queuedRevivals, timedOut: false };
  }
  }, { signalSource });
}

// Thin, failure-tolerant readers for the two safety guards above. Both fail
// OPEN by returning a shape the guard treats as "nothing to refuse on": a guard
// that cannot measure must not block a legitimate gate. The guards themselves
// stay pure so the policy is unit-testable without a git tree.
function readWorktreeBuildRecord() {
  try {
    const path = gitText(["rev-parse", "--git-path", ".build.json"]);
    if (!path) return null;
    return JSON.parse(readFileSync(resolvePath(process.cwd(), path), "utf8"));
  } catch {
    return null;
  }
}

function readWorkingTreePorcelain() {
  return gitTextOrNull(["status", "--porcelain"], { cwd: process.cwd(), trim: false }) ?? "";
}

/**
 * BI-4BCD269B. A pregate that is not the sole foreground command used to run
 * until image-export and then die, leaving status running and no reason.
 * `pnpm run` on Windows often has no TTY, and gate:wait is the sanctioned
 * wrapper, so a bare !isTTY check is not the signal. Help and dry-run do not
 * occupy the pool.
 */
export function wrappedForegroundReason({ stdoutIsTTY, env = process.env, args = [] } = {}) {
  if (args.includes("--help") || args.includes("-h") || args.includes("--dry-run")) return null;
  if (stdoutIsTTY) return null;
  if (env.DPF_PREGATE_ALLOW_CAPTURE === "1") return null;
  if (env.CI === "true" || env.GITHUB_ACTIONS === "true") return null;
  return "pregate is not the sole foreground command: stdout is not a terminal, so this run would be captured or wrapped and can die with no recorded reason. Run `pnpm run pregate` in the foreground, or use `pnpm gate:wait`.";
}

/**
 * BI-F039AA83. Mark this worktree as having a live pregate before any slow
 * stage, so `pregate:status` reports PREFLIGHT instead of NO-RECORD while the
 * guard-parity preflight runs. A pregate that is already live here is not
 * raced: the caller refuses with the pointer this returns.
 *
 * Never throws and never blocks on its own failure — an unwritable marker
 * costs a status reader its precision, not the gate its run.
 *
 * @returns {{ refuse: true, reason: string } | { refuse: false, path: string|null, stage(name: string): void, release(): void }}
 */
export function startPregateLiveMarker({
  resolveContextImpl = resolveWorktreeContext,
  readLiveImpl = readLivePregate,
  writeImpl = writePregateLiveMarker,
  updateImpl = updatePregateLiveStage,
  removeImpl = removePregateLiveMarker,
  pid = process.pid,
} = {}) {
  let context = null;
  try {
    context = resolveContextImpl();
  } catch {
    context = null;
  }
  const path = context ? livePregateMarkerPath(context) : null;
  if (!path) return { refuse: false, path: null, stage() {}, release() {} };
  let existing = null;
  try {
    existing = readLiveImpl({ path });
  } catch {
    existing = null;
  }
  if (existing && existing.pid !== pid) return { refuse: true, reason: liveGateRefusal(existing) };
  writeImpl({ path, branch: context.headBranch, sha: context.headSha, stage: "preflight", pid });
  return {
    refuse: false,
    path,
    stage(name) { updateImpl({ path, stage: name, pid }); },
    release() { removeImpl({ path, pid }); },
  };
}

async function main() {
  // BI-B1065D41: `pnpm run pregate | head -5` must survive head exiting. Both
  // this wrapper and the gate it spawns need the tolerance — the gate inherits
  // these very file descriptors.
  installBrokenPipeTolerance();
  const args = process.argv.slice(2);
  const wrapped = wrappedForegroundReason({
    stdoutIsTTY: Boolean(process.stdout.isTTY),
    env: process.env,
    args,
  });
  if (wrapped) {
    process.stderr.write(`pregate: ${wrapped}\n`);
    process.exit(GATE_EXIT.WRAPPED_INVOCATION);
  }

  const diskCheck = shouldCheckHostDisk(args) ? checkHostDiskSpace() : { ok: true };
  if (!diskCheck.ok) {
    process.stderr.write(`pregate: ${diskCheck.message}\n`);
    process.exit(1);
  }

  const fenceSafety = shouldRefuseWhileGateRunning({
    args,
    buildRecord: readWorktreeBuildRecord(),
  });
  if (fenceSafety.refuse) {
    process.stderr.write(`pregate: ${fenceSafety.reason}
`);
    process.exit(1);
  }

  const treeSafety = shouldRefuseDirtyTree({ args, porcelain: readWorkingTreePorcelain() });
  if (treeSafety.refuse) {
    process.stderr.write(`pregate: ${treeSafety.reason}
`);
    process.exit(1);
  }

  // BI-1669E08A: check BEFORE the preflight. A tree that already has a passing
  // record for this exact HEAD needs neither the three-minute guard parity run
  // nor a lease; starting either can only cost time and risk the record.
  const reuse = shouldReuseExistingPass({
    args,
    verdictAtHead: readReconciledVerdictAtHead({ requireReviewDigest: true }),
  });
  if (reuse.reuse) {
    process.stdout.write(
      `pregate: ${reuse.reason} — not starting a second run.\n`
        + `pregate: a second run of an identical tree can only repeat or contradict that verdict, and it takes the record the moment it starts.\n`
        + `pregate: read it with  pnpm run pregate:status  — re-gate anyway with  pnpm run pregate -- ${FORCE_RERUN_FLAG}\n`,
    );
    process.exit(0); // exit-0: a PASS record bound to current HEAD already exists; this run reused it and gated nothing
  }

  const liveMarker = isRecordExemptInvocation(args) ? null : startPregateLiveMarker();
  if (liveMarker?.refuse) {
    process.stderr.write(`pregate: ${liveMarker.reason}\n`);
    process.exit(EXIT_DURABLE_QUEUE_WAIT);
  }
  // process.exit runs "exit" listeners synchronously, so every path below clears it.
  if (liveMarker) process.once("exit", () => liveMarker.release());

  if (!isRecordExemptInvocation(args)) {
    const reservation = await waitForDpf2Reservation({
      deadline: createQueuedGateRevivalWindow({ args }).deadlineMs,
      notice: text => process.stdout.write(`pregate: ${text}\n`),
    });
    if (reservation !== "clear") process.exit(GATE_EXIT.DPF2_RESERVATION_TIMEOUT);
  }

  if (!args.includes(FORCE_RERUN_FLAG) && !isRecordExemptInvocation(args)) {
    // The probe only ever narrows work: a checkout without the correction
    // module (or its packaged classifier) runs the full gate as before.
    const correction = await import("./published-correction.mjs").catch(() => null);
    if (correction && shouldTakeReducedTier({ args, classification: correction.reducedTierClassification() })) {
      process.stdout.write("pregate: HEAD only merges origin/main onto a passed published head — running the reduced tier (derived-artifact freshness, typecheck, affected tests); the prior PASS covers the rest.\n");
      liveMarker?.stage("reduced-tier");
      try {
        const result = await correction.verifyPublishedCorrection();
        process.stdout.write(`pregate: reduced tier passed (${result.publicationCorrection.commands.length} command(s)); recorded as ${result.skipReason}. Full integration UNRUN, delegated to protected GitHub checks and the merge queue.\n`);
        process.exit(0); // exit-0: reduced-tier proof recorded for this HEAD; pre-push accepts it, CI stays authoritative
      } catch (error) {
        process.stderr.write(`pregate: reduced tier failed — ${error.message}\npregate: fix the named check; re-gate fully only with  pnpm run pregate -- ${FORCE_RERUN_FLAG}\n`);
        process.exit(1);
      }
    }
  }

  const preflightStatus = await runHostPreflight({ args });
  if (preflightStatus !== 0) process.exit(preflightStatus);

  // BI-78176241: a docs-only diff goes to the gate like any other. Its
  // pre-admission documentation lane verifies the docs without a lease or the
  // sandbox slot and writes the SHA-bound PASS that pregate:status and the
  // publish guard read. Exiting here (BI-A254A94C) left no record, so every
  // docs-only push needed an override.
  liveMarker?.stage("gate");
  const useShell = shouldUseShell();
  const { result, timedOut } = await runGateWithQueuedRevival({ args: stripForceRerunFlag(args), useShell });
  if (result?.error) {
    process.stderr.write(`pregate: failed to launch gate: ${result.error.message}\n`);
    process.exit(1);
  }
  const recordExempt = isRecordExemptInvocation(args);
  const exitCode = resolveWrapperExitCode({
    status: result?.status ?? 1,
    timedOut: Boolean(timedOut),
    recordExempt,
    verdictAtHead: (result?.status ?? 1) === 0 && !recordExempt && !timedOut
      ? readReconciledVerdictAtHead()
      : "",
  });
  if (exitCode === ABANDONED_OR_UNRECORDED_EXIT_CODE) {
    process.stderr.write(
      timedOut
        ? `pregate: admission window elapsed without gating — exiting ${ABANDONED_OR_UNRECORDED_EXIT_CODE}, not 0; nothing was verified (BI-A9CF0D69).\n`
        : `pregate: gate reported 0 but no PASS record exists for current HEAD — treating as did-not-run and exiting ${ABANDONED_OR_UNRECORDED_EXIT_CODE} (BI-A9CF0D69). Read the verdict with: pnpm run pregate:status\n`,
    );
  }
  process.exit(exitCode);
}

export async function runHostPreflight({
  args = [], env = process.env, spawnSyncImpl = null,
  runObservedImpl = null,
  readStatusImpl = readEarlyQuiescenceStatus,
  stdout = (text) => process.stdout.write(text),
  stderr = (text) => process.stderr.write(text),
} = {}) {
  if (shouldRunPreflight(args, env)) {
    const quiescence = await readStatusImpl({ args, env, warn: stderr, strictConnection: true });
    if (quiescenceBlocksWrites(quiescence)) {
      // No gate record, lease, observer or pending-evidence mutation on this path.
      stderr(JSON.stringify(quiescenceWait(quiescence)) + "\n");
      return EXIT_DURABLE_QUEUE_WAIT;
    }
    // BI-B1065D41: the guard-parity preflight is loud and, on a passing run,
    // uninteresting — including a TOLERATED GuardRuntimeEnvironmentError that
    // prints `Error:` and a red cross on runs that PASS, which is exactly the
    // text a log-tail reader mistakes for a failure. Capture it and replay it
    // only when it actually fails.
    const verbose = isVerboseGateConsole();
    const preflightArgs = [join(SCRIPT_DIR, "pregate-preflight.mjs")];
    let preflight;
    if (spawnSyncImpl) {
      // Compatibility for injected test executors; normal execution is observed.
      preflight = await spawnSyncImpl(process.execPath, preflightArgs,
        { env, encoding: "utf8", timeout: 60 * 60_000, maxBuffer: 64 * 1024 });
    } else {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      process.once("SIGINT", cancel);
      process.once("SIGTERM", cancel);
      const run = runObservedImpl ?? createObservedProcessRunner({ maxDurationMs: 60 * 60_000,
        sampleHost: () => null, stdout: { write(chunk) {
          for (const line of String(chunk).split(/\r?\n/)) {
            if (verbose || line.startsWith("[pregate-preflight]")) stdout(line + "\n");
          }
        } }, stderr: { write(chunk) { if (verbose) stderr(String(chunk)); } } });
      try {
        const observed = await run({ command: process.execPath, args: preflightArgs,
          env, cwd: process.cwd(), shell: false, signal: controller.signal });
        preflight = { ...observed, stdout: observed.outputTail, stderr: "" };
      } finally {
        process.removeListener("SIGINT", cancel);
        process.removeListener("SIGTERM", cancel);
      }
    }
    const unavailable = preflight.error || preflight.deadlineExceeded || preflight.cancelled || preflight.closeTimedOut;
    if (unavailable) preflight = { ...preflight, status: 88 };
    if (preflight.error || (preflight.status ?? 1) !== 0) {
      if (!verbose) {
        stderr(String(preflight.stdout || ""));
        stderr(String(preflight.stderr || ""));
      }
      // BI-AA2EE621: the preflight process itself being killed or failing to
      // spawn (taskkill /T during an eviction leaves status === null) is a
      // runner failure, not a deterministic guard violation — say so, or the
      // reader audits an innocent guard the loop never even reported on.
      const preflightKilled = Boolean(preflight.error) || preflight.status === null || preflight.status === 88;
      // BI-93EECD80: a retained host receipt also exits 88; it is not host pressure.
      const receiptRetained = preflight.status === 88 && /\(HOST_RECEIPT_RETAINED\)/.test(String(preflight.stdout ?? "") + String(preflight.stderr ?? ""));
      stderr(
        receiptRetained
          ? "pregate: guard parity preflight did not run — a retained host guard receipt blocks this worktree (named above; not host pressure, not a guard violation). Run pnpm run pregate:status -- --reconcile-host-receipt (no lease was claimed).\n"
          : preflightKilled
          ? "pregate: guard parity preflight could not RUN on this host (killed or failed to spawn — host under pressure, not a guard violation) — retry on a quieter host (no lease was claimed).\n"
          : "pregate: guard parity preflight failed — fix the deterministic guard failures above before the sandbox gate runs (no lease was claimed).\n",
      );
      return preflight.status ?? 1;
    }
    if (!verbose) {
      let status;
      const line = String(preflight.stdout ?? "").split(/\r?\n/).findLast(line => line.startsWith("DPF_HOST_PREFLIGHT_RESULT="));
      try { status = JSON.parse(line?.slice("DPF_HOST_PREFLIGHT_RESULT=".length)).status; } catch { /* Missing summary is unproven, never passed. */ }
      stdout(status === "passed" ? "pregate: guard parity preflight passed.\n"
        : "pregate: host preflight inconclusive or partially verified; canonical CI still enforces all applicable checks.\n");
    }
  } else if (env.DPF_SKIP_PREGATE_PREFLIGHT_REASON) {
    stderr(
      `pregate: guard parity preflight SKIPPED — DPF_SKIP_PREGATE_PREFLIGHT_REASON=${env.DPF_SKIP_PREGATE_PREFLIGHT_REASON}\n`,
    );
  }

  return 0;
}

// Read the same SHA-bound slot records pregate:status reads, reduced to the
// reconciled verdict for current HEAD. Failure to read is "", never "PASS" —
// corroboration must fail closed or the honesty rule re-opens the exit-0 hole.
export function readReconciledVerdictAtHead({
  resolveContextImpl = resolveWorktreeContext,
  collectVerdictsImpl = collectSlotVerdicts,
  reconcileImpl = reconcileSlots,
  requireReviewDigest = false,
  readBindingImpl = readFailureEvidenceBinding,
} = {}) {
  try {
    const context = resolveContextImpl();
    if (!context) return "";
    const slots = collectVerdictsImpl(context);
    if (slots.length === 0) return "";
    if (requireReviewDigest && slots.some((slot) => slot.verdict === "PASS")) {
      const { diffDigest } = readBindingImpl(context.headSha, context.worktreePath);
      return reconcileImpl(slots.map((slot) => (
        slot.verdict === "PASS" && (!diffDigest || slot.diffDigest !== diffDigest)
          ? { ...slot, verdict: "STALE" }
          : slot
      )))?.verdict ?? "";
    }
    return reconcileImpl(slots)?.verdict ?? "";
  } catch {
    return "";
  }
}

// Guard against side effects on import (e.g. from tests importing routing
// helpers) — only run when this file is the process entry point. Entry-path
// comparison must survive symlinked invocation spellings (macOS /var tmpdir),
// or the guard silently skips main() and exits 0 (BI-745658D7).
if (isEntryModule(import.meta.url)) {
  runWithHostMcpTrust(main).then(code => { if (typeof code === "number") process.exit(code); }).catch((error) => {
    process.stderr.write(`pregate: ${error?.code ? error.message : error?.stack || String(error)}\n`);
    process.exit(error?.hostTrustPrerequisite ? GATE_EXIT.HOST_CONNECTION_UNAVAILABLE : 1);
  });
}
