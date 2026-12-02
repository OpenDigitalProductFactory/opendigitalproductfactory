#!/usr/bin/env node
// gate-worktree.mjs — Node-native port of scripts/gate-worktree.sh
// (BI-2272D840). Same local-CI lease/evidence contract, implemented without a
// dependency on a working native `sh`: git info via spawnSync, MCP calls via
// fetch (scripts/lib/mcp-client.mjs), freshness classification via the shared
// scripts/lib/sandbox-freshness.mjs decision core.
//
// This is the canonical implementation on every host. gate-worktree.sh is a
// compatibility entry point that execs this file so lease safety cannot drift
// between POSIX and Windows contributor surfaces.

import { randomBytes } from "node:crypto";
import { ancestorPids, ownedDescendants, sameProcessIdentity } from "./lib/process-identity.mjs";
import { writeExecutionCheckpoint, writeDurableJson, validateExecutionCheckpoint, validatePendingPublication, appendTerminationDecision } from "./lib/gate-execution-checkpoint.mjs";
import { parseArgs as utilParseArgs } from "node:util";
import { scriptArgv } from "./lib/script-argv.mjs";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpCall } from "./lib/mcp-client.mjs";
import { leaseRequestTiming } from "./lib/nonprod-lease-request.mjs";
import { leaseQueueCallOptions } from "./lib/lease-queue-call-options.mjs";
export { leaseQueueCallOptions } from "./lib/lease-queue-call-options.mjs";
import { loadEvidencePolicy } from "./lib/ci-evidence-plan.mjs";
import { resolveMcpCredential } from "./lib/mcp-credential.mjs";
import { readQuiescenceStatus, quiescenceBlocksWrites, quiescenceWait } from "./lib/gate-quiescence.mjs";
import { readFailureEvidenceBinding } from "./lib/semantic-review-gate.mjs";
import { sandboxDecisionForHead } from "./derived-artifacts-gate.mjs";

// BI-46B03CAE — the lease-queue MCP calls cost more than mcpCall's 10s default.
//
// Their latency tracks the number of waiters, not the size of the response: with
// four branches queued on this box, `list_nonprod_environment_leases` measured
// 10166ms and SUCCEEDED — 166ms past the client's deadline. The portal was
// healthy throughout (/api/health ~85ms, 4.5% CPU), so nothing was broken; the
// gate simply stopped listening to an answer that was on its way.
//
// The cost of abandoning it is not one retry. A claim that times out client-side
// after the server created the queued row leaves a gate that does not own the
// lease it just made, so its own cleanup refuses with `nonprod_lease_not_owner`
// (explicitly non-retryable) and the row stays queued. Each failure adds a
// waiter to a single-slot pool, which makes the next listing slower, which
// strands the next row. Left alone it converges on a box where no gate can ever
// claim and every contributor is told the portal timed out.
//
// So these calls get real headroom, tunable without patching source. The global
// default stays at 10s: a health probe should still fail fast.
// The shared resolver carries this existing contract for all lease callers.

/**
 * Describe a failed lease-queue call in the terms the operator has to act on.
 *
 * "timed out after 60000ms" reads as an unreachable portal and sends people to
 * check whether the install is up. When a queue call is what timed out, the
 * portal is usually fine and the queue is merely deep — a different problem
 * with a different response, so say which one it is (BI-46B03CAE).
 */
export function describeLeaseCallFailure(error) {
  const message = error?.message ?? String(error);
  if (!/timed out after/.test(message)) return message;
  return `${message} — the portal may be reachable and merely contended; `
    + "lease-queue calls slow down as waiters accumulate. Raise DPF_GATE_MCP_TIMEOUT_MS "
    + "if this box regularly runs several gates at once";
}
import { summarizeLocalCiOutput } from "./lib/local-ci-failure-summary.mjs";
import { classifyGateOutcome, EXIT_CANDIDATE_MERGE_CONFLICT, EXIT_CHILD_SIGNAL_DEATH, EXIT_SLOT_SUBSTRATE_UNAVAILABLE, EXIT_SOURCE_DRIFT, EXIT_USAGE, EXIT_WAIT_CANCELLED, mergeConflictRemedy, sourceObjectPreview } from "./lib/sandbox-freshness.mjs";
import { SLOT_SUBSTRATE_UNAVAILABLE_STATUS, assessSlotSubstrate, ensureSlotPostgres } from "./lib/local-ci-slot-substrate.mjs";
import { GATE_CLIENT_REVISION } from "./lib/gate-client-revision.mjs";
import { buildIsDelegated, defaultBuildStrategy, metadataMergeConflictForRun } from "./lib/local-integration-ci.mjs";
import { fallbackRecordForUnknownStatus } from "./lib/local-integration-status.mjs";
import {
  createRetryableRelease,
  admittedLeaseTtlMs,
  authoritySafetyMarginMs,
  superviseLeaseRun,
} from "./lib/lease-supervisor.mjs";
import {
  acquireLocalSandboxFence,
  readProcessIdentity,
  heartbeatLocalSandboxFence,
  inspectLocalSandboxFence,
  releaseLocalSandboxFence,
} from "./lib/local-sandbox-fence.mjs";
import {
  createGateObserverIdentity,
  findDeadLocalQueueObservers,
  findQueueWaiter,
  registerLocalQueueObserver,
  replaceLocalQueueObserverLease,
  releaseDeadLocalQueueObserversForGate,
  releaseLocalQueueObserver,
} from "./lib/local-queue-observer.mjs";
import {
  LOCAL_CI_SLOT_KEYS,
  createLocalCiSlotManifest,
  localCiSlotEnvironment,
  resolveLocalCiRootClone,
} from "./lib/local-ci-slot-manifest.mjs";
import { classifyBaseResilience } from "./lib/local-ci-base-freshness.mjs";
import { createPreAdmissionGateIdentity, preAdmissionDisposition, repositorySlugFromRemote, runPreAdmissionDocumentationLane } from "./lib/documentation-evidence-lane.mjs";
import {
  createLocalCiPassEvidenceValidity,
  projectReusedPassMetadata,
  readLocalCiGateState,
  readReusedEvidenceValidity,
  supersedeLosingSlotRecords,
  writeLocalCiGateState,
} from "./lib/local-ci-gate-state.mjs";
import {
  sampleLocalCiHostPressure,
  summarizeLocalCiPressureSamples,
} from "./lib/local-ci-host-pressure.mjs";
import {
  describeDpf2Reservation,
  dpf2ReservationDeadline,
  dpf2ReservationPath,
  DPF2_RESERVATION_POLL_MS,
  dpf2ReservationBlocks,
  inspectDpf2CiReservation,
  waitForDpf2Reservation,
} from "./lib/local-convergence-lock.mjs";
import { GATE_EXIT, sourcePreflightRemedy } from "./lib/gate-exit-classification.mjs";
import { buildAttributionEvidence, resolveAgentIdentity } from "./lib/agent-identity.mjs";
import {
  createGateOutputRelay,
  createRepeatNotice,
  formatGateSummary,
  installBrokenPipeTolerance,
  isVerboseGateConsole,
} from "./lib/pregate-console.mjs";
import { isEntryModule } from "./lib/entry-module.mjs";
import { runWithHostMcpTrust } from "./lib/mcp-host-trust.mjs";
import { spawnDurableWaitResumer } from "./lib/durable-wait-resumer.mjs";
import { decideTerminalClaim, isResumedGateRun, resumeClaimFields, verifyPinnedSource } from "./lib/gate-resume-pin.mjs";

/**
 * Append the gate identity behind one queued claim, for BI-D35B85BF Wanted 2.
 *
 * One JSONL line per queued claim, beside the queue observer records so the
 * same reap clears both. Two lines for one wait with two different claimKeys
 * name the component that moved; a single line is equally informative.
 *
 * Never throws: this is diagnostics, and a gate must not fail because a
 * diagnostic file could not be written.
 */
function recordQueuedClaimIdentity({ directory, branch, sha, claimKey, gateKey = "", supersededLeaseId = "", leaseId, identity }) {
  if (!directory) return;
  try {
    mkdirSync(directory, { recursive: true });
    appendFileSync(
      resolvePath(directory, "queued-claim-identity.jsonl"),
      `${JSON.stringify({
        at: new Date().toISOString(),
        branch,
        sha,
        leaseId,
        claimKey,
        // The key the server actually keyed the claim on, and the queued row
        // it retired for this owner on identity drift (BI-D35B85BF).
        gateKey: gateKey || null,
        supersededLeaseId: supersededLeaseId || null,
        identity: identity ?? null,
      })}\n`,
    );
  } catch { /* diagnostics must never take the gate down */ }
}

const THIS_FILE = fileURLToPath(import.meta.url);
const SCRIPT_DIR = dirname(THIS_FILE);
const LOCAL_CI_ACTIVE_LEASE_TTL_MS = 2 * 60_000;
const DEAD_QUEUE_RECONCILIATION_INTERVAL_MS = 60_000;

const HARD_EXECUTION_PRESSURE_REASONS = new Set([
  "host-memory-low",
  "host-memory-unmeasurable",
  "host-disk-low",
  "host-disk-unmeasurable",
  "docker-unhealthy",
  "slot-fence-unhealthy",
  "evidence-isolation-unproven",
]);

export function executionPressureFenceReason(poolPolicy) {
  const reason = poolPolicy?.rollbackReason;
  return HARD_EXECUTION_PRESSURE_REASONS.has(reason)
    ? `host-capacity-lost:${reason}`
    : null;
}

// BI-D908DA0A: a queued claim and a CLOSED pool look identical on the wire. Both
// come back `admission.status === "queued"`, because a pool whose host rollback
// contracted capacity to 0 has no slot to admit anyone into, so every claim is
// parked. But they are different situations with different responses: behind a
// queue you wait your turn; behind a closed pool the wait is for host memory,
// which no session action frees (BI-D3BF53A9), so position in line means
// nothing. Observed live on
// 2026-09-06: `effectiveCapacity: 0, rollbackReason: host-stage-headroom-low`
// printed as "queued at position 1", which read as contention and cost a full
// misdiagnosis. The policy carries the fact; the gate just never said it.
export function poolClosedReason(poolPolicy) {
  if (!poolPolicy || poolPolicy.effectiveCapacity !== 0) return null;
  return typeof poolPolicy.rollbackReason === "string" && poolPolicy.rollbackReason
    ? poolPolicy.rollbackReason
    : "capacity-zero";
}

const GIB = 1024 ** 3;
const gib = (bytes) => `${(bytes / GIB).toFixed(1)} GiB`;

// BI-D3BF53A9: name the real shortfall. "host-build-headroom-low" alone read as
// "the host is out of memory", and sessions ran host maintenance by hand that
// could not change the figure (page cache already counts as available) and
// wedged the Docker VM (BI-903FB5F9). The numbers make plain that this is the
// admission reserve against what the machine has, which no session can move.
export function describeHeadroomShortfall(headroom) {
  if (
    !headroom
    || ![headroom.availableBytes, headroom.floorBytes, headroom.reserveBytes, headroom.shortfallBytes]
      .every(Number.isFinite)
  ) {
    return null;
  }
  const machine = headroom.measuredOn === "docker-vm" ? "Docker VM" : "host";
  const usable = Math.max(0, headroom.availableBytes - headroom.floorBytes);
  return `${machine} has ${gib(headroom.availableBytes)} available; after the ${gib(headroom.floorBytes)} `
    + `safety floor that leaves ${gib(usable)} against a ${gib(headroom.reserveBytes)} per-slot reserve, `
    + `${gib(headroom.shortfallBytes)} short. Nothing a session does changes this: page cache already `
    + "counts as available, so do not drop caches or run sync; the claim admits by itself when memory frees";
}

/** The one line an operator sees while a claim is parked. Says WHICH kind of wait. */
export function describeQueuedAdmission({ admission, poolPolicy, delayMs }) {
  const position = admission?.queuePosition ?? "?";
  const again = Number.isFinite(delayMs)
    ? `; observing again in ${(delayMs / 1000).toFixed(1)}s...`
    : "";
  const closed = poolClosedReason(poolPolicy);
  if (closed) {
    if (closed === "dpf2-ci-reservation") {
      return `local-CI claim parked at position ${position} for the DPF2 quiet-window reservation${again}`;
    }
    const shortfall = describeHeadroomShortfall(poolPolicy?.headroom);
    return `local-CI pool is CLOSED (${closed}): no slot can admit anyone until the host recovers, `
      + `so this claim is parked at position ${position} behind host pressure, not behind other work`
      + `${shortfall ? `. ${shortfall}` : ""}${again}`;
  }
  // BI-218A4555: the overseer says how long and why, not only where.
  const estimate = Number.isFinite(admission?.estimatedWaitMs)
    ? `, estimated wait about ${Math.max(1, Math.round(admission.estimatedWaitMs / 60_000))} min`
    : "";
  const reason = typeof admission?.queueReason === "string" && admission.queueReason
    ? ` (${admission.queueReason.replace(/\.$/, "")})`
    : "";
  return `local-CI admission queued at position ${position}${estimate}${reason}${again}`;
}

function die(message) {
  process.stderr.write(`gate-worktree: ${message}\n`);
  process.exit(1);
}

// BI-B1065D41: every "still waiting" line goes through ONE repeat notice. A
// queued run polled admission ~40 times and printed 40 near-identical lines,
// which is a large slice of a readable budget for a single bit of information.
// The notice prints when the shape changes (the queue position moved, a
// different blocker appeared) and otherwise re-prints periodically so a long
// wait still proves liveness.
const waitNotice = createRepeatNotice({ write: (text) => process.stdout.write(text) });
function waiting(text) {
  waitNotice.notice(text);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * BI-277ECBDB (A): probe every slot's PostgreSQL container before claiming, and
 * start a stopped one, so a dead substrate is refused here instead of being
 * discovered after a slot is granted.
 */
export function observeSlotSubstrate(input) {
  if (process.env.NODE_ENV === "test" && process.env.DPF_LOCAL_CI_SLOT_SUBSTRATE_JSON) {
    return assessSlotSubstrate(JSON.parse(process.env.DPF_LOCAL_CI_SLOT_SUBSTRATE_JSON));
  }
  return assessSlotSubstrate(LOCAL_CI_SLOT_KEYS.map((slotKey) =>
    ensureSlotPostgres(createLocalCiSlotManifest({ ...input, slotKey }).postgres.container)));
}

async function observeLocalCiHostPressure(input) {
  if (
    process.env.NODE_ENV === "test"
    && process.env.DPF_LOCAL_CI_HOST_PRESSURE_JSON
  ) {
    return JSON.parse(process.env.DPF_LOCAL_CI_HOST_PRESSURE_JSON);
  }
  const manifests = LOCAL_CI_SLOT_KEYS.map((slotKey) =>
    createLocalCiSlotManifest({ ...input, slotKey }));
  return sampleLocalCiHostPressure({
    rootPath: input.rootClone,
    dpf2LockPath: dpf2ReservationPath(),
    convergenceLockPaths: manifests.map(
      (manifest) => manifest.dependencies.convergenceLock,
    ),
    fencePaths: manifests.map((manifest) => manifest.fence.path),
    // Phase 2's manifest/cleanup/evidence contract is mechanically tested.
    // A later schema version must earn this assertion again.
    evidenceIsolationHealthy: manifests.every(
      (manifest) => manifest.schemaVersion === 1,
    ),
  });
}

/**
 * BI-5529B5AC: the other slots' state files for this worktree, so a PASS can
 * retire any losing record they hold for the same branch+SHA.
 */
function siblingSlotStateFiles({ currentSlotKey, rootClone, gitCommonDir, candidateGitDir }) {
  return LOCAL_CI_SLOT_KEYS
    .filter((slotKey) => slotKey !== currentSlotKey)
    .map((slotKey) => createLocalCiSlotManifest({
      slotKey,
      rootClone,
      gitCommonDir,
      candidateGitDir,
    }).evidence.state);
}

/**
 * BI-FFCFCCE0. `--finalize-evidence` runs BEFORE admission, so `currentSlotKey`
 * is still the `slot-0` default and slot-0's evidence files carry no suffix.
 * The finalize path therefore read the UNSLOTTED `dpf-local-ci-gate.json` while
 * `pregate:status` reconciles across every `dpf-local-ci-gate-slot-*.json`, and
 * the two disagreed about which record was authoritative: a genuine PASS
 * recorded on slot-1 could not be finalized at all, only refused with
 * `no exact published PASS is available to finalize at ...dpf-local-ci-gate.json`.
 *
 * Resolve the same way the reader does. A pending record wins over a published
 * one: it names the exact run whose publication was deferred.
 *
 * @returns {{ manifest: object, searched: string[], matchedBy: "pending"|"published-pass"|"none" }}
 */
export function resolveFinalizeSlot({ branch, sha, rootClone, gitCommonDir, candidateGitDir, defaultSlotKey }) {
  const manifests = LOCAL_CI_SLOT_KEYS.map((slotKey) => createLocalCiSlotManifest({
    slotKey,
    rootClone,
    gitCommonDir,
    candidateGitDir,
  }));
  const searched = [];
  for (const manifest of manifests) {
    searched.push(manifest.evidence.pending);
    let pending = null;
    try {
      pending = JSON.parse(readFileSync(manifest.evidence.pending, "utf8"));
    } catch {
      // An absent or unreadable pending file simply means this slot is not it.
    }
    if (pending?.branch === branch && pending?.sha === sha) {
      return { manifest, searched, matchedBy: "pending" };
    }
  }
  for (const manifest of manifests) {
    searched.push(manifest.evidence.state);
    const state = readLocalCiGateState(manifest.evidence.state);
    if (
      state?.branch === branch
      && state?.sha === sha
      && state?.gatePassed === true
      && state?.status === "passed"
    ) {
      return { manifest, searched, matchedBy: "published-pass" };
    }
  }
  const fallback = manifests.find((manifest) => manifest.slotKey === defaultSlotKey) ?? manifests[0];
  return { manifest: fallback, searched, matchedBy: "none" };
}

function retryDelayMs({ attempt, pollSeconds, retryAfterSeconds = 0 }) {
  const floorMs = Math.max(10, pollSeconds * 1000);
  const requestedMs = Math.max(0, Number(retryAfterSeconds) * 1000);
  const exponentialMs = Math.min(15_000, floorMs * (2 ** Math.min(attempt, 6)));
  const baseMs = Math.max(requestedMs, exponentialMs);
  const jitterRatio = process.env.DPF_GATE_RETRY_JITTER === "0"
    ? 0
    : (Math.random() * 0.4) - 0.2;
  return Math.max(10, Math.round(baseMs * (1 + jitterRatio)));
}

function isTransientMcpError(error) {
  const text = error instanceof Error ? error.message : String(error);
  return /ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|socket hang up|invalid JSON response|fetch failed/i.test(text);
}

function numberOrDefault(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function defaultProcessScanMs(platform = process.platform) {
  return platform === "win32" ? 5000 : 250;
}

export function defaultDescendantPollMs(platform = process.platform) {
  return platform === "win32" ? 1000 : 250;
}

function git(gitBin, args, cwd) {
  if (
    process.platform === "win32"
    && process.env.DPF_GATE_GIT_BIN
    && !/\.(?:exe|cmd|bat)$/i.test(gitBin)
  ) {
    return spawnSync("sh", [gitBin, ...args], { cwd, encoding: "utf8" });
  }
  return spawnSync(gitBin, args, { cwd, encoding: "utf8" });
}

function gitOrEmpty(gitBin, args, cwd) {
  const result = git(gitBin, args, cwd);
  return result.status === 0 ? result.stdout.trim() : "";
}

// `git rev-parse --git-path` prints a path relative to the invocation's own
// cwd (not necessarily the process's cwd — we always pass `cwd` explicitly
// so this works when --worktree differs from where node was launched).
// Resolve it to absolute immediately so every later fs call is unambiguous
// regardless of the *process's* cwd.
function gitPath(gitBin, cwd, name) {
  const result = gitOrEmpty(gitBin, ["rev-parse", "--git-path", name], cwd);
  if (!result) die(`could not resolve git-path ${name}`);
  return resolvePath(cwd, result);
}

function usage() {
  return `Usage: node scripts/gate-worktree.mjs [options]

Options:
  --branch NAME              Branch to gate (default: current branch)
  --sha SHA                  Commit SHA to gate (default: HEAD)
  --worktree PATH            Worktree path (default: git rev-parse --show-toplevel)
  --remote NAME               Remote used only with --push (default: origin)
  --owner-provider NAME       build-studio|claude|codex|grok|antigravity|coworker
                              (default: detected from the client environment)
  --owner-session-id ID       Client THREAD id, so repeated gates from one
                              thread roll up (default: detected from the client
                              environment)
  --mcp-url URL                MCP endpoint (default: DPF_MCP_URL or local portal)
  --lease-wait-seconds N       Max time to wait for admission (default: 7200)
  --poll-seconds N             Initial queue-observation backoff (default: 10)
  --expires-minutes N          Lease expiry window (default: 2; local-CI cap: 2)
  --push                       Push before claiming the lease (legacy/explicit publication mode)
  --no-push                    Do not push before claiming the lease (default)
  --dry-run                    Print planned actions; skip git push and MCP calls
  --finalize-evidence          Publish pending evidence or attest an exact legacy PASS without rerunning
  --help                       Show this help

Environment:
  DPF_LOCAL_CI_COMMAND        Command to run while holding the local-CI lease.
                              Default: node scripts/local-ci-runner.mjs --candidate <branch>
  DPF_ALLOW_LOCAL_CI_STUB=1   Test-only escape hatch for the Phase 1 stub.
`;
}

function parseArgs(argv) {
  const option = { type: "string" };
  const flags = {
    branch: option,
    sha: option,
    worktree: option,
    remote: option,
    "owner-provider": option,
    "owner-session-id": option,
    "resume-lease-id": option,
    "mcp-url": option,
    "lease-wait-seconds": option,
    "poll-seconds": option,
    "expires-minutes": option,
    push: { type: "boolean" },
    "no-push": { type: "boolean" },
    "dry-run": { type: "boolean" },
    "finalize-evidence": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  };
  // A bare `--` has always been skipped wherever it appears, so it is dropped before
  // parsing. strict: false plus the token check keeps the old `die` for unknown input.
  const { values, tokens } = utilParseArgs({
    args: scriptArgv(argv).filter((arg) => arg !== "--"),
    options: flags,
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const stop = tokens.find((token) => token.kind !== "option" || !Object.hasOwn(flags, token.name) || token.name === "help");
  if (stop?.kind === "option" && stop.name === "help") {
    process.stdout.write(usage());
    process.exit(0); // exit-0: --help prints usage; nothing gated and nothing claimed
  }
  if (stop) die(`unknown option: ${stop.rawName ?? stop.value}`);
  // A value flag given last with nothing after it reads as "" (text) or NaN (number), as before.
  const text = (name, fallback) => (values[name] === undefined ? fallback : typeof values[name] === "string" ? values[name] : "");
  const number = (name, fallback) => (values[name] === undefined ? fallback : Number(typeof values[name] === "string" ? values[name] : undefined));
  // --push and --no-push toggle one setting; the last one given wins.
  const push = tokens.findLast((token) => token.name === "push" || token.name === "no-push");
  const options = {
    branch: text("branch", ""),
    sha: text("sha", ""),
    worktree: text("worktree", ""),
    remote: text("remote", "origin"),
    // BI-3A34D7A9: no provider default. Defaulting to "codex" made every
    // client of every kind record itself as Codex; the identity is resolved
    // from the calling client's own environment below (resolveIdentity), and
    // an unresolvable one is recorded as unattributed rather than guessed.
    ownerProvider: text("owner-provider", process.env.DPF_GATE_OWNER_PROVIDER || ""),
    ownerSessionId: text("owner-session-id", process.env.DPF_GATE_OWNER_SESSION_ID || ""),
    mcpUrl: text("mcp-url", process.env.DPF_MCP_URL || "http://127.0.0.1:3000/api/mcp/v1"),
    leaseWaitSeconds: number("lease-wait-seconds", Number(process.env.DPF_GATE_LEASE_WAIT_SECONDS || 7200)),
    pollSeconds: number("poll-seconds", Number(process.env.DPF_GATE_POLL_SECONDS || 10)),
    expiresMinutes: number("expires-minutes", Number(process.env.DPF_GATE_EXPIRES_MINUTES || 2)),
    pushBranch: push?.name === "push",
    dryRun: values["dry-run"] === true,
    finalizeEvidence: values["finalize-evidence"] === true,
    // Set only by the durable-wait resumer: the lease this run resumes.
    resumeLeaseId: text("resume-lease-id", ""),
  };
  // --mcp-url is the operator naming the endpoint, the same signal
  // DPF_MCP_URL carries. Record it there too so mcpCall's loopback
  // enforcement reads one source of operator intent instead of this
  // file threading a flag through all nine of its call sites.
  if (values["mcp-url"] !== undefined && options.mcpUrl) process.env.DPF_MCP_URL = options.mcpUrl;
  return options;
}

function resolveGateCommand({ branch, allowStub, gitBin }) {
  const explicit = process.env.DPF_LOCAL_CI_COMMAND;
  if (explicit) return { kind: "shell", value: explicit, label: explicit };
  if (!allowStub) {
    const runnerPath = `${SCRIPT_DIR}/local-ci-runner.mjs`;
    if (existsSync(runnerPath)) {
      const value = [process.execPath, runnerPath, "--candidate", branch];
      return { kind: "argv", value, label: `"${process.execPath}" "${runnerPath}" --candidate "${branch}"` };
    }
  }
  return null;
}

export function collectDescendantPids(rootPid, processRows) {
  const root = Number(rootPid);
  if (!Number.isInteger(root) || root <= 0) return [];
  const childrenByParent = new Map();
  for (const row of processRows || []) {
    const pid = Number(row?.pid);
    const parentPid = Number(row?.parentPid);
    if (!Number.isInteger(pid) || !Number.isInteger(parentPid) || pid <= 0) continue;
    const children = childrenByParent.get(parentPid) || [];
    children.push(pid);
    childrenByParent.set(parentPid, children);
  }
  const descendants = [];
  const queue = [...(childrenByParent.get(root) || [])];
  const seen = new Set([root]);
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    descendants.push(pid);
    queue.push(...(childrenByParent.get(pid) || []));
  }
  return descendants;
}

// Inspect the invoked program and its entry point, never shell payload text.
// `ps` does not preserve argv boundaries on POSIX; quoted paths from Windows
// are retained here, and callers with exact argv can provide it directly.
function isLocalCiMutator(row) {
  const argv = Array.isArray(row?.argv) ? row.argv :
    (String(row?.commandLine ?? "").match(/"[^"\n]*"|'[^'\n]*'|[^\s]+/g) ?? [])
      .map((token) => token.replace(/^("|')(.*)\1$/, "$2"));
  const executable = String(argv[0] ?? "").replaceAll("\\", "/").split("/").at(-1).toLowerCase();
  if (/^node(?:\.exe)?$/.test(executable)) {
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      // Inline code has no script entry point. A later runner name is data.
      if (/^(?:-e|-p|--eval|--print)(?:=|$)/.test(arg)) return false;
      if (["-r", "--require", "--import", "--loader", "--experimental-loader"].includes(arg)) { i += 1; continue; }
      if (arg === "--") {
        return /(?:^|[\\/])local-(?:ci-runner|integration-ci)\.mjs$/i.test(argv[i + 1] ?? "");
      }
      if (arg.startsWith("-")) continue;
      return /(?:^|[\\/])local-(?:ci-runner|integration-ci)\.mjs$/i.test(arg);
    }
    return false;
  }
  // Detached Docker builds may outlive the Node parent. Only a build's
  // context identifies a mutator; inspect/log commands mentioning it do not.
  if (/^docker(?:\.exe)?$/.test(executable)
      && (argv[1] === "build" || (argv[1] === "buildx" && argv[2] === "build"))) {
    return /(?:^|[\\/])\.local-ci-runner(?:-[^\\/]+)?[\\/]?$/i.test(argv.at(-1) ?? "");
  }
  return false;
}

export function findLiveLocalCiMutatorPids(processRows, { excludePids = [] } = {}) {
  const rows = Array.isArray(processRows) ? processRows : [];
  const excluded = new Set(
    excludePids
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 0),
  );
  const mutatorPids = new Set();

  for (const row of rows) {
    const pid = Number(row?.pid);
    if (
      !Number.isInteger(pid)
      || pid <= 0
      || excluded.has(pid)
      || !isLocalCiMutator(row)
    ) {
      continue;
    }
    mutatorPids.add(pid);
    for (const descendantPid of collectDescendantPids(pid, rows)) {
      if (!excluded.has(descendantPid)) mutatorPids.add(descendantPid);
    }
  }

  return [...mutatorPids].sort((left, right) => left - right);
}

function commandUsesWorkspace(commandLine, workspace) {
  const command = String(commandLine ?? "").replaceAll("\\", "/").toLowerCase();
  const target = String(workspace ?? "").replaceAll("\\", "/").toLowerCase();
  if (!target) return false;
  const start = command.indexOf(target);
  if (start < 0) return false;
  const next = command[start + target.length] ?? "";
  return next === "" || /[\/\s"']/.test(next);
}

/** The parent chain of `pid` in `processRows`, nearest first; cycle-safe. */
export function collectAncestorPids(pid, processRows) {
  const parentOf = new Map();
  for (const row of processRows || []) {
    const child = Number(row?.pid);
    const parent = Number(row?.parentPid);
    if (Number.isInteger(child) && Number.isInteger(parent) && child > 0 && parent > 0) parentOf.set(child, parent);
  }
  const ancestors = [];
  const seen = new Set([Number(pid)]);
  for (let at = parentOf.get(Number(pid)); at !== undefined && !seen.has(at); at = parentOf.get(at)) {
    seen.add(at);
    ancestors.push(at);
  }
  return ancestors;
}

export function findConflictingLocalCiMutatorPids(
  processRows,
  { currentPid, peerOwners = [] } = {},
) {
  const rows = Array.isArray(processRows) ? processRows : [];
  const peerPids = new Set();
  for (const peer of peerOwners) {
    const pid = Number(peer?.pid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    peerPids.add(pid);
    for (const descendant of collectDescendantPids(pid, rows)) {
      peerPids.add(descendant);
    }
  }
  // An ancestor is blocked on this gate, so it cannot be mutating the sandbox
  // concurrently. Matching is by command line, and a launching shell's `-c`
  // string can name the runner without being one (observed 2026-10-06: the gate
  // waited on its own parents). Excluding an ancestor root also skips its
  // descendants; a genuine runner beneath it still matches as its own root.
  const liveMutators = findLiveLocalCiMutatorPids(rows, {
    excludePids: [currentPid, ...collectAncestorPids(currentPid, rows), ...peerPids],
  });
  const rowByPid = new Map(rows.map((row) => [Number(row?.pid), row]));
  return liveMutators.filter((pid) => {
    const commandLine = rowByPid.get(pid)?.commandLine ?? "";
    return !peerOwners.some((peer) =>
      commandUsesWorkspace(commandLine, peer.workspace));
  });
}

function readLivePeerSlotOwners({
  currentSlotKey,
  rootClone,
  gitCommonDir,
  candidateGitDir,
}) {
  return LOCAL_CI_SLOT_KEYS.flatMap((slotKey) => {
    if (slotKey === currentSlotKey) return [];
    const manifest = createLocalCiSlotManifest({
      slotKey,
      rootClone,
      gitCommonDir,
      candidateGitDir,
    });
    const fence = inspectLocalSandboxFence({ path: manifest.fence.path });
    if (fence.status !== "live") return [];
    return [{
      pid: fence.record.pid,
      workspace: manifest.scratch.workspace,
    }];
  });
}

export function parsePosixProcessRows(stdout, { platform = process.platform, identityForPid = readProcessIdentity } = {}) {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s*(.*)$/))
    .filter(Boolean)
    .map((match) => ({
      pid: Number(match[1]),
      parentPid: Number(match[2]),
      birthTime: platform === "linux" ? identityForPid(Number(match[1])).replace(/^linux:/, "") : String(Date.parse(match[3])),
      commandLine: match[4] || "",
    }));
}

export function parseWindowsProcessRows(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.map((row) => ({
      pid: Number(row.ProcessId),
      parentPid: Number(row.ParentProcessId),
      birthTime: typeof row.BirthTime === "string" && /^\d+$/.test(row.BirthTime) ? row.BirthTime : null,
      commandLine: typeof row.CommandLine === "string" ? row.CommandLine : "",
    }));
  } catch {
    return [];
  }
}

const WINDOWS_PS_ARGS = [
  "-NoProfile",
  "-Command",
  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,@{Name='BirthTime';Expression={[math]::Truncate([decimal]$_.CreationDate.ToUniversalTime().Ticks / 10).ToString('0')}} | ConvertTo-Json -Compress",
];
const POSIX_PS_ARGS = ["-eo", "pid=,ppid=,lstart=,args="];

/**
 * Non-blocking twin of readProcessRows, for the scan that runs WHILE the gate
 * command is building (BI-04AECD8A).
 *
 * The synchronous reader is correct where it is still used — reaping after the
 * child has closed — but it must never run on a timer during the build. `ps`
 * costs ~30-40ms against ~900 processes on an idle host and far more under a
 * build; the scan interval is 250ms. Once a scan outlasts its interval the
 * next tick is already due when the previous returns, so the loop saturates
 * and NOTHING else on it runs — including the lease heartbeat that keeps the
 * run alive. Measured signature: zero heartbeats for 17 minutes, then every
 * starved timer firing at once the moment the scan timer was cleared, and the
 * renewal that finally ran SUCCEEDING. The portal was never refusing; the
 * process simply never got to ask.
 */
function readProcessRowsAsync({ platform = process.platform, spawnImpl = spawn } = {}) {
  const isWindows = platform === "win32";
  const command = isWindows ? "powershell.exe" : "ps";
  const args = isWindows ? WINDOWS_PS_ARGS : POSIX_PS_ARGS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(command, args, { windowsHide: true });
    } catch {
      resolve([]);
      return;
    }
    let stdout = "";
    let settled = false;
    const done = (rows) => {
      if (settled) return;
      settled = true;
      resolve(rows);
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => { stdout += chunk; });
    child.once("error", () => done([]));
    child.once("close", (code) => {
      if (code !== 0 || !stdout) return done([]);
      done(isWindows ? parseWindowsProcessRows(stdout) : parsePosixProcessRows(stdout));
    });
  });
}

export function readProcessRows({ platform = process.platform, spawnSyncImpl = spawnSync } = {}) {
  if (platform === "win32") {
    const result = spawnSyncImpl("powershell.exe", [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,@{Name='BirthTime';Expression={[math]::Truncate([decimal]$_.CreationDate.ToUniversalTime().Ticks / 10).ToString('0')}} | ConvertTo-Json -Compress",
    ], { encoding: "utf8", windowsHide: true });
    if (result.status !== 0 || !result.stdout) return [];
    return parseWindowsProcessRows(result.stdout);
  }

  const result = spawnSyncImpl("ps", POSIX_PS_ARGS, { encoding: "utf8" });
  if (result.status !== 0 || !result.stdout) return [];
  return parsePosixProcessRows(result.stdout);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function terminatePid(pid, identity, { platform = process.platform, spawnSyncImpl = spawnSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (!identity?.birthTime || !/^\d+$/.test(identity.birthTime)) return;
  if (platform === "win32") {
    // Bind a handle before the final identity check; Kill uses that same
    // process object, not a fresh PID lookup. Never let taskkill /T traverse
    // unverified stale parent links outside our observed ownership set.
    const script = `$ErrorActionPreference='Stop'; try { `
      + `$p=[Diagnostics.Process]::GetProcessById(${pid}); $h=$p.Handle; `
      + `$born=[math]::Truncate([decimal]$p.StartTime.ToUniversalTime().Ticks / 10).ToString('0'); `
      + `if ($born -eq '${identity.birthTime}') { $p.Kill() }; $p.Dispose() `
      + `} catch { exit 1 }`;
    spawnSyncImpl("powershell.exe", ["-NoProfile", "-Command", script], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    if (readProcessIdentity(pid) !== `${platform}:${identity.birthTime}`) return;
    process.kill(pid, "SIGTERM");
  } catch {
    // Process already exited.
  }
}

export function createProcessTreeTracker({
  rootPid,
  supervisorPid = process.pid,
  rootIsRunning = () => true,
  listProcessRows = readProcessRows,
  listProcessRowsAsync = null,
  processAlive = isProcessAlive,
  terminate = terminatePid,
  wait = sleep,
  now = () => Date.now(),
  onEvent = () => {},
} = {}) {
  const root = Number(rootPid);
  const remembered = new Map();
  const excluded = new Set([root, supervisorPid]);
  let rootIdentity = null;
  let rootRetired = false;
  let lastRows = [];
  let observationRevision = 0;
  let observationUncertain = false;
  const markUncertain = (reason, revision) => {
    if (revision !== observationRevision) return;
    observationUncertain = true;
    onEvent({ type: "cleanup-observation-unproven", reason });
  };

  const remember = (rows, revision) => {
    // A late async scan must never replace the newer cleanup observation.
    if (revision !== observationRevision) return [];
    lastRows = Array.isArray(rows) ? rows : [];
    if (lastRows.length === 0) markUncertain("process-list-unreadable", revision);
    for (const pid of ancestorPids(supervisorPid, lastRows)) excluded.add(pid);
    const observedRoot = lastRows.find((row) => row.pid === root);
    if (!rootIsRunning()) {
      rootRetired = true;
      if (!rootIdentity) markUncertain("root-never-observed", revision);
    }
    if (rootIdentity && sameProcessIdentity(observedRoot, observedRoot) && !sameProcessIdentity(rootIdentity, observedRoot)) {
      rootRetired = true;
    }
    if (rootRetired) return [];
    if (!observedRoot && rootIdentity) return [];
    if (!sameProcessIdentity(observedRoot, observedRoot)) {
      markUncertain("root-identity-unreadable", revision);
      return [];
    }
    rootIdentity ??= { ...observedRoot };
    const descendants = ownedDescendants(root, lastRows, excluded);
    const ownedParents = new Set([root, ...descendants.map((row) => row.pid)]);
    if (lastRows.some((row) => ownedParents.has(row.parentPid) && !excluded.has(row.pid)
      && !sameProcessIdentity(row, row))) {
      // Remember the proof gap, never the unknown PID as cleanup authority.
      markUncertain("descendant-identity-unreadable", revision);
    }
    for (const row of descendants) {
      if (!remembered.has(row.pid)) remembered.set(row.pid, { ...row });
    }
    return descendants.map((row) => row.pid);
  };

  const stillOurs = (pid) => {
    const row = lastRows.find((entry) => entry.pid === pid);
    if (excluded.has(pid) || !row) return false;
    if (!sameProcessIdentity(row, row)) {
      markUncertain("remembered-identity-unreadable", observationRevision);
      return false;
    }
    const same = sameProcessIdentity(row, remembered.get(pid));
    if (!same) {
      remembered.delete(pid);
      onEvent({ type: "descendant-pid-reused", pid });
    }
    return same;
  };

  const sample = () => {
    const revision = ++observationRevision;
    try { return remember(listProcessRows(), revision); }
    catch (error) { markUncertain("process-list-failed", revision); throw error; }
  };

  /**
   * The same observation without blocking the event loop (BI-04AECD8A). Used
   * for the scan that runs WHILE the build runs; `sample` stays synchronous
   * for reaping after the child has closed, where blocking costs nothing.
   *
   * A caller that injects only a synchronous `listProcessRows` (the tests do)
   * still works — it is awaited as a resolved value.
   */
  const sampleAsync = async () => {
    const revision = ++observationRevision;
    try {
      const rows = listProcessRowsAsync ? await listProcessRowsAsync() : await listProcessRows();
      return remember(rows, revision);
    } catch (error) { markUncertain("process-list-failed", revision); throw error; }
  };

  const liveRememberedDescendants = () =>
    [...remembered.keys()].filter((pid) => pid !== root && processAlive(pid) && stillOurs(pid));
  const cleanupUncertain = () => observationUncertain || [...remembered.entries()].some(([pid, identity]) => {
    if (excluded.has(pid) || !processAlive(pid)) return false;
    const row = lastRows.find((entry) => entry.pid === pid);
    return !row || sameProcessIdentity(row, identity);
  });

  const waitForQuiescence = async ({ graceMs = 5000, pollMs = 250 } = {}) => {
    const deadline = now() + graceMs;
    sample();
    while (liveRememberedDescendants().length > 0 && now() < deadline) {
      await wait(pollMs);
      sample();
    }
    const live = liveRememberedDescendants();
    if (live.length === 0) return [];
    onEvent({ type: "descendants-terminating", identities: live.map((pid) => remembered.get(pid)) });
    for (const pid of live) terminate(pid, remembered.get(pid));
    const terminatedDeadline = now() + Math.max(1000, pollMs * 4);
    while (liveRememberedDescendants().length > 0 && now() < terminatedDeadline) {
      await wait(pollMs);
      sample();
    }
    return live;
  };

  return {
    sample,
    sampleAsync,
    waitForQuiescence,
    liveRememberedDescendants,
    cleanupUncertain,
    rememberedPids: () => [...remembered.keys()],
  };
}

export async function fenceProcessTree({
  platform = process.platform,
  tracker,
  childRunning,
  killTree,
}) {
  // POSIX: one SYNCHRONOUS observation before the kill, deliberately. The
  // periodic scan is async so it cannot starve the heartbeat (BI-04AECD8A),
  // but that leaves a window: a descendant spawned since the last resolved
  // scan is not yet remembered, and once its parent dies it reparents to init
  // and can no longer be reached from the root pid. That is what keeps
  // "remembers descendants before they reparent" true under a fence.
  //
  // Windows: stop the owned child handle promptly, before the slow CIM scan.
  // Remembered descendants are then rechecked individually. Do not expand
  // taskkill /T over parent links which can outlive their original processes.
  if (platform !== "win32" && tracker) {
    try {
      tracker.sample();
    } catch {
      // A failed observation must not block the kill path.
    }
  }
  if (childRunning()) killTree();
  if (tracker) {
    await tracker.waitForQuiescence({ graceMs: 0, pollMs: 50 });
  }
}

export function createGateCommand(commandSpec, { cwd, env, allowStub, fullLogFile, checkpointContext,
  trackerFactory = (options) => process.platform === "win32" ? null : createProcessTreeTracker(options),
}) {
  if (!commandSpec) {
    if (!allowStub) throw new Error("runGateCommand called with no command and no stub allowed");
    const stubOutput = "sandbox checkout/build stub: gate passed (DPF_ALLOW_LOCAL_CI_STUB=1)\n";
    writeFileSync(fullLogFile, stubOutput);
    return {
      run: async () => ({
        label: "sandbox checkout/build stub",
        status: 0,
        output: stubOutput,
      }),
      terminate: async () => {},
    };
  }
  let child = null;
  let tracker = null;
  let trackerTimer = null;
  // Declared HERE, not inside run(): terminate() reads it, and the two are
  // siblings on the returned object. Scoping it to run() made terminate()
  // throw a ReferenceError before it reached the kill, so a fenced descendant
  // survived — caught by "hard host-pressure loss kills the real child
  // process tree before later mutation".
  let scanStopped = false;
  let output = "";
  writeFileSync(fullLogFile, "");
  // BI-B1065D41: the child's transcript is ~28,000 lines. It is persisted in
  // full to fullLogFile (and its tail travels in the evidence record), so
  // mirroring it to stdout bought nothing except unreadability — and the piping
  // habit that unreadability provoked SIGPIPE-killed runs mid-install. stdout
  // now gets a throttled heartbeat; DPF_PREGATE_VERBOSE=1 restores the mirror
  // for anyone debugging the gate itself.
  const relay = createGateOutputRelay({
    write: (text) => process.stdout.write(text),
    verbose: isVerboseGateConsole(),
  });
  const append = (chunk) => {
    const text = String(chunk);
    output = `${output}${text}`.slice(-12000);
    appendFileSync(fullLogFile, text);
    relay.absorb(text);
  };
  return {
    run: () => new Promise((resolve, reject) => {
      const commandStartedAt = Date.now();
      const common = {
        cwd,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      };
      if (process.platform === "win32") {
        appendTerminationDecision(`${checkpointContext.path}.termination.jsonl`, {
          type: "owned-job-close-policy", triggers: ["command-completed", "parent-pipe-eof", "controller-fence"],
          gateKey: checkpointContext.gateKey, leaseId: checkpointContext.leaseId,
          ownerSessionId: checkpointContext.ownerSessionId, at: new Date().toISOString(),
        });
        child = spawn("powershell.exe", ["-NoProfile", "-File", `${SCRIPT_DIR}/lib/run-in-windows-job.ps1`], {
          ...common, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
          env: { ...env, DPF_WINDOWS_JOB_COMMAND: JSON.stringify(commandSpec),
            DPF_GATE_EXECUTION_CONTEXT: JSON.stringify(checkpointContext),
            DPF_GATE_CHECKPOINT_WRITER: `${SCRIPT_DIR}/lib/gate-execution-checkpoint.mjs`,
            DPF_GATE_NODE: process.execPath,
          },
        });
      } else if (commandSpec.kind === "argv") {
        const [command, ...rest] = commandSpec.value;
        child = spawn(command, rest, common);
      } else {
        child = spawn(commandSpec.value, { ...common, shell: true });
      }
      // Windows job membership is the ownership proof. Do not supplement it
      // with a later process-table guess that could adopt a recycled root PID.
      tracker = trackerFactory({
        rootPid: child.pid,
        rootIsRunning: () => child.exitCode === null && child.signalCode === null,
        onEvent: (event) => appendTerminationDecision(`${checkpointContext.path}.termination.jsonl`, {
          ...event, gateKey: checkpointContext.gateKey, leaseId: checkpointContext.leaseId,
          ownerSessionId: checkpointContext.ownerSessionId, at: new Date().toISOString(),
        }),
        listProcessRowsAsync: () => readProcessRowsAsync(),
      });
      // BI-04AECD8A: a self-rescheduling timeout, never setInterval. The next
      // scan is scheduled only once the previous one has RETURNED, so a scan
      // that outlasts its interval can no longer queue behind itself and
      // saturate the loop. Combined with the async reader, the descendant scan
      // can no longer starve the lease heartbeat that keeps this run alive.
      // BI-C5ED24D9: that includes the FIRST scan. It was synchronous and ran
      // right after spawn — on Windows a ~1.6 s CIM query during which the
      // heartbeat could not fire, so a renewal due mid-scan (and any fence it
      // carried) arrived late. It now starts immediately, asynchronously.
      const scanDelayMs = Math.max(
        50,
        numberOrDefault(process.env.DPF_GATE_PROCESS_SCAN_MS, defaultProcessScanMs()),
      );
      scanStopped = false;
      const scheduleScan = (delayMs = scanDelayMs) => {
        trackerTimer = setTimeout(() => {
          Promise.resolve()
            .then(() => tracker.sampleAsync())
            .catch(() => {})
            .finally(() => {
              if (!scanStopped) scheduleScan();
            });
        }, delayMs);
        trackerTimer.unref?.();
      };
      if (tracker) scheduleScan(0);
      child.stdout.on("data", (chunk) => append(chunk));
      child.stderr.on("data", (chunk) => append(chunk));
      child.once("error", reject);
      child.once("close", async (code, signal) => {
        let infrastructureReason = "";
        // A preflight refusal has no completed product execution to attest.
        // Preserve the shared classifier's typed infrastructure outcomes;
        // every product pass/failure still requires a validated checkpoint.
        const requiresProductCheckpoint = classifyGateOutcome({ gateExitCode: code ?? 143 }).productEvidence;
        try {
          // A Windows wrapper can fail before launching the command or writing
          // anything. Its process exit code alone is not a product verdict.
          // POSIX descendants remain owned until the cleanup below.
          if (process.platform !== "win32") writeExecutionCheckpoint(checkpointContext, code ?? 143);
          if (requiresProductCheckpoint) {
            const packet = JSON.parse(readFileSync(checkpointContext.path, "utf8"));
            const validation = validateExecutionCheckpoint(packet, checkpointContext);
            if (!validation.valid || packet.exitCode !== code
              || Date.parse(packet.completedAt) < commandStartedAt
              || Date.parse(packet.metadata?.completedAt) < commandStartedAt) {
              throw new Error(`invalid completion checkpoint: ${validation.reasons.join(", ") || "command outcome or start boundary mismatch"}`);
            }
          }
        } catch (error) {
          append(`gate-worktree: execution checkpoint failed: ${error.message}\n`);
          if (requiresProductCheckpoint) {
            infrastructureReason = "completion checkpoint missing or invalid";
            code = 75;
          }
        }
        scanStopped = true;
        if (trackerTimer) {
          clearTimeout(trackerTimer);
          trackerTimer = null;
        }
        let terminated = [];
        try {
          terminated = tracker ? await tracker.waitForQuiescence({
            graceMs: numberOrDefault(process.env.DPF_GATE_DESCENDANT_GRACE_MS, 5000),
            pollMs: Math.max(50, numberOrDefault(
              process.env.DPF_GATE_DESCENDANT_POLL_MS,
              defaultDescendantPollMs(),
            )),
          }) : [];
          if (tracker?.cleanupUncertain()) infrastructureReason = "descendant cleanup could not be confirmed";
        } catch (error) {
          infrastructureReason = `descendant cleanup failed: ${error.message}`;
        }
        if (infrastructureReason) {
          code = 75;
          append(`gate-worktree: inconclusive: ${infrastructureReason}\n`);
        }
        if (terminated.length > 0) {
          append(
            `gate-worktree: requested termination of ${terminated.length} verified descendant process(es): ${terminated.join(", ")}\n`,
          );
        }
        relay.finish();
        resolve({
          label: commandSpec.label,
          status: code ?? (signal ? 143 : 1),
          infrastructureReason,
          output,
          logLines: relay.stats().lines,
          elapsedMs: relay.stats().elapsedMs,
        });
      });
    }),
    terminate: async () => {
      scanStopped = true;
      if (trackerTimer) {
        clearTimeout(trackerTimer);
        trackerTimer = null;
      }
      await fenceProcessTree({
        tracker,
        childRunning: () => Boolean(child) && child.exitCode === null,
        killTree: () => {
          appendTerminationDecision(`${checkpointContext.path}.termination.jsonl`, {
            type: "owned-command-termination-intent", pid: child.pid,
            gateKey: checkpointContext.gateKey, leaseId: checkpointContext.leaseId,
            ownerSessionId: checkpointContext.ownerSessionId, at: new Date().toISOString(),
          });
          if (process.platform === "win32") {
            child.kill("SIGKILL");
            return;
          }
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill("SIGTERM");
          }
        },
      });
    },
  };
}

// Rebuild a queued gate's key only from metadata produced for this run.
export async function deriveHydratedResumeGateKey({ repository, contentMetadata, sha, leaseId, reviewDiffDigest }) {
  if (!reviewDiffDigest || contentMetadata?.candidateSha !== sha || contentMetadata.runLeaseId !== leaseId) return "";
  try {
    const { deriveGateKey } = await import("../apps/web/lib/gates/gate-run-identity.ts");
    return deriveGateKey(createPreAdmissionGateIdentity({
      repository,
      plan: { headTreeSha: contentMetadata.synthesizedTreeSha, digest: contentMetadata.evidencePlan?.digest },
      toolchainFingerprint: contentMetadata.toolchainFingerprint,
      reviewDiffDigest,
    }));
  } catch {
    return ""; // Unproven integration cannot publish a product verdict.
  }
}

function responseData(response) {
  return response?.data ?? response ?? {};
}

/**
 * Is anything still holding the local-CI slot?
 *
 * Returns `true` when an active `local-integration-ci` lease exists, `false`
 * when the control plane answers and there is none, and `null` when we could
 * not find out.
 *
 * `null` is NOT `false` on purpose. Every "nothing is running" verdict has to
 * come from an answer we actually received, because the caller turns it into a
 * hard stop — and the failure that motivated this (BI-40230C6F) was the portal
 * going down mid-run, which is exactly when an unreachable control plane must
 * NOT be read as "the executor is gone".
 */
export async function hasActiveLocalCiLease({ mcpUrl, bearerToken, call = mcpCall }) {
  let response;
  try {
    response = await call("list_nonprod_environment_leases", {}, { mcpUrl, bearerToken });
  } catch {
    return null;
  }
  if (response?.success !== true) return null;
  const data = responseData(response);
  // A missing `leases` key is NOT the same claim as `leases: []`. Only the latter
  // is the control plane saying nothing holds the slot; the former is a payload we
  // do not understand, and an unreadable answer must not stop the wait.
  if (!Array.isArray(data?.leases)) return null;
  return data.leases.some((lease) =>
    (lease.environmentKey || lease.environment || lease.key) === "local-integration-ci");
}

async function cancelDeadLocalQueueObservers({
  directory,
  mcpUrl,
  bearerToken,
  leaseEvents,
  reportActive = false,
}) {
  let response;
  try {
    response = await mcpCall(
      "list_nonprod_environment_leases",
      {},
      leaseQueueCallOptions(mcpUrl, bearerToken),
    );
  } catch (error) {
    process.stderr.write(
      `gate-worktree: dead-waiter reconciliation unavailable (${describeLeaseCallFailure(error)}); queue remains fail-closed\n`,
    );
    return;
  }
  if (response?.success !== true) return;
  const data = responseData(response);
  if (reportActive) {
    const leases = Array.isArray(data.leases) ? data.leases : [];
    const active = leases.filter((lease) =>
      (lease.environmentKey || lease.environment || lease.key) === "local-integration-ci");
    if (active.length > 0) {
      process.stderr.write(
        `gate-worktree: preflight sees ${active.length} active local-integration-ci lease(s); claim will queue if busy.\n`,
      );
    }
  }
  const queued = Array.isArray(data.queued) ? data.queued : [];
  const dead = findDeadLocalQueueObservers({
    directory,
    queuedLeases: queued,
  });
  for (const candidate of dead) {
    let released;
    try {
      released = await mcpCall(
        "release_nonprod_environment_lease",
        { leaseId: candidate.leaseId },
        { mcpUrl, bearerToken },
      );
    } catch (error) {
      process.stderr.write(
        `gate-worktree: proven-dead queue observer ${candidate.leaseId} could not be cancelled (${error.message}); queue remains authoritative\n`,
      );
      continue;
    }
    if (released?.success !== true) {
      process.stderr.write(
        `gate-worktree: could not cancel proven-dead queue observer ${candidate.leaseId}; queue remains authoritative\n`,
      );
      continue;
    }
    const proofs = Array.isArray(candidate.livenessProofs) && candidate.livenessProofs.length > 0
      ? candidate.livenessProofs
      : [candidate.livenessProof];
    for (const proof of proofs) {
      releaseLocalQueueObserver({
        path: resolvePath(directory, `${proof.observerToken}.json`),
        token: proof.observerToken,
      });
    }
    const event = {
      type: "dead_queue_observer_cancelled",
      leaseId: candidate.leaseId,
      reason: candidate.reason,
      livenessProof: candidate.livenessProof,
      ...(proofs.length > 1 ? { livenessProofs: proofs } : {}),
      at: new Date().toISOString(),
    };
    leaseEvents.push(event);
    const proofText = proofs.length === 1
      ? `pid ${candidate.livenessProof.pid}`
      : `${proofs.length} dead observer records`;
    process.stdout.write(
      `cancelled dead same-host queue observer ${candidate.leaseId} (${candidate.reason}; ${proofText})\n`,
    );
  }

  // BI-2C7F51BA Defect 1 — self-heal the shared observer directory.
  //
  // Every killed gate leaks its record, and nothing on the success path ever
  // swept them: the field directory held 192 records, 185 with dead pids, the
  // oldest six days old. Sweeping here (rather than only in pregate's recovery
  // paths, which are skipped exactly when the worktree path cannot be resolved)
  // means any single crashed run is cleaned up by the NEXT launch on this host.
  //
  // Deliberately unfiltered by branch/sha/session — see the reaper's contract.
  // Records backing a lease the queue still knows about are retained so the
  // reconciliation above keeps its liveness proof.
  const leaseSessions = new Set(
    [...(Array.isArray(data.leases) ? data.leases : []), ...queued]
      .map((lease) => lease?.ownerSessionId)
      .filter((id) => typeof id === "string" && id.length > 0),
  );
  const sweptRecords = releaseDeadLocalQueueObserversForGate({
    directory,
    retainOwnerSessionIds: leaseSessions,
  });
  if (sweptRecords.length > 0) {
    const reasons = [...new Set(sweptRecords.map((entry) => entry.reason))].join(", ");
    // Recorded as a lease event, not just stdout: the cross-session reach is the
    // property most likely to be "tightened" later, and an evidence record makes
    // it auditable after the fact — which session's record was reclaimed, why,
    // and that the sweep left live records alone.
    leaseEvents.push({
      type: "dead_queue_observers_swept",
      count: sweptRecords.length,
      observers: sweptRecords,
      at: new Date().toISOString(),
    });
    process.stdout.write(
      `swept ${sweptRecords.length} leaked local-CI queue observer record(s) (${reasons})\n`,
    );
  }
}


function warnAboutMainFreshness({ gitBin, worktreePath }) {
  if (!gitOrEmpty(gitBin, ["rev-parse", "--verify", "origin/main"], worktreePath)) return;
  const behind = gitOrEmpty(gitBin, ["rev-list", "--count", "HEAD..origin/main"], worktreePath);
  if (behind && behind !== "0") {
    process.stderr.write(`gate-worktree: preflight warning: HEAD is ${behind} commit(s) behind origin/main; local-ci-runner will merge the current base before expensive gates.\n`);
  }
}

function writePendingEvidence(path, { branch, sha, expiresAt, reason, retryAfterSeconds, recordArgs }) {
  mkdirSync(dirname(path), { recursive: true });
  const payload = {
    schema: "dpf-local-ci-pending-evidence/v1",
    branch,
    sha,
    expiresAt,
    reason,
    retryAfterSeconds,
    recordedAt: new Date().toISOString(),
    recordArgs,
  };
  writeDurableJson(path, payload);
}

async function main() {
  // BI-B1065D41: a stray `| head` must DEGRADE, not kill a 20-minute run that is
  // holding a shared lease. Without this, the EPIPE raised when the reader exits
  // is an unhandled stream error and the gate dies mid-install.
  installBrokenPipeTolerance();
  // Pre-admission Git probes may inspect a partial clone too. Only the
  // admitted runner may explicitly fetch the object IDs it verifies are missing.
  process.env.GIT_NO_LAZY_FETCH = "1";
  const options = parseArgs(process.argv.slice(2));
  const gitBin = process.env.DPF_GATE_GIT_BIN || "git";
  const allowStub = process.env.DPF_ALLOW_LOCAL_CI_STUB === "1";

  const worktreePath = options.worktree || gitOrEmpty(gitBin, ["rev-parse", "--show-toplevel"]);
  const branch = options.branch || gitOrEmpty(gitBin, ["rev-parse", "--abbrev-ref", "HEAD"], worktreePath);
  if (branch === "HEAD") die("cannot gate detached HEAD");
  const sha = options.sha || gitOrEmpty(gitBin, ["rev-parse", "HEAD"], worktreePath);
  // BI-3A34D7A9: resolve WHO is gating from the calling client's own
  // environment. The provider is NOT required here — a dry run records nothing,
  // and demanding attribution before any side effect would break every
  // contract test and any bare shell. The requirement lands at the lease claim,
  // which is the first moment a provider is actually written.
  const identity = resolveAgentIdentity({
    env: process.env,
    providerOverride: options.ownerProvider,
    sessionOverride: options.ownerSessionId,
    pid: process.pid,
  });
  for (const warning of identity.warnings) {
    process.stderr.write(`gate-worktree: ${warning}
`);
  }
  const ownerProvider = identity.provider;
  const ownerSessionId = identity.sessionId;
  // Liveness is a SEPARATE concern from identity (#3750 + BI-3A34D7A9). The
  // observer token/pid proves "this waiting process is alive" so a dead waiter
  // can be reconciled out of the queue; the session id says "which thread owns
  // this work". They used to share one field, so the observer was registered
  // only when no session id was supplied — under honest attribution that is
  // almost never, hence unconditional.
  const gateObserverIdentity = createGateObserverIdentity();
  const baseClaimKey = `local-ci:${ownerSessionId}:${sha}`;
  let claimKey = baseClaimKey;
  let preAdmissionGateIdentity = null;
  let preAdmissionReviewBinding = null;
  let gateKey = "";
  let resumeForSourcePreflight = false;
  const deadline = Date.now() + options.leaseWaitSeconds * 1000;
  const commandSpec = resolveGateCommand({ branch, allowStub, gitBin });
  // BI-53B189C8: the stub builds nothing, yet it walks the whole pass path and
  // records "passed". Every record and evidence payload it writes carries
  // testStub, and no push reader (pregate:status, the pre-push hook, the publish
  // guard, pr:health) accepts a record that does.
  const testStubRun = !commandSpec && allowStub;

  if (options.dryRun) {
    process.stdout.write("gate-worktree dry-run\n");
    process.stdout.write(`branch=${branch}\nsha=${sha}\nworktree=${worktreePath}\nremote=${options.remote}\nmcpUrl=${options.mcpUrl}\n`);
    process.stdout.write(`pushBeforeLease=${options.pushBranch}\n`);
    // A dry run should answer "will this be attributable, and to whom?" before
    // the lease is taken, not after the evidence is written.
    process.stdout.write(
      `ownerProvider=${ownerProvider ?? "unresolved"} (${identity.providerSource})\n`
        + `ownerSessionId=${ownerSessionId} (${identity.sessionSource})\n`
        + `rootSessionId=${identity.rootSessionId ?? "none"}\n`
        + `attribution=${identity.attribution}\n`,
    );
    if (commandSpec) {
      process.stdout.write(`localCiCommand=${commandSpec.label}\n`);
    } else if (allowStub) {
      process.stdout.write("localCiCommand=sandbox checkout/build stub (explicitly allowed)\n");
    } else {
      process.stdout.write("localCiCommand=missing; gate would fail before push/lease\n");
    }
    process.stdout.write("would call claim_nonprod_environment_lease and record_local_integration_result only when a real command or explicit stub is configured\n");
    process.exit(0); // exit-0: --dry-run routing probe; changes nothing and records nothing
  }

  // BI-78B653D5: the gate speaks the same authorization server as every other
  // client — a client_credentials client first (self-refreshing, so a long gate
  // never strands on a stale token), the legacy PAT until its retirement
  // horizon, and an actionable refusal naming both when neither is configured.
  let credential;
  try {
    credential = resolveMcpCredential({ mcpUrl: options.mcpUrl });
  } catch (error) {
    die(`cannot claim the local-CI lease: ${error.message}`);
  }
  const bearerToken = credential.bearer;
  process.stdout.write(`[gate-worktree] MCP credential: ${credential.kind} (${credential.source})\n`);

  const candidateGitDir = dirname(gitPath(gitBin, worktreePath, "dpf-local-ci-gate.json"));
  const gitCommonDir = resolvePath(
    worktreePath,
    gitOrEmpty(gitBin, ["rev-parse", "--git-common-dir"], worktreePath),
  );
  const rootClone = resolveLocalCiRootClone(gitCommonDir);
  const queueObserverDirectory = process.env.DPF_LOCAL_QUEUE_OBSERVER_DIR
    || resolvePath(gitCommonDir, "dpf-local-ci-queue-observers");
  let currentSlotKey = process.env.DPF_LOCAL_CI_SLOT_KEY || "slot-0";
  let slotManifest = createLocalCiSlotManifest({
    slotKey: currentSlotKey,
    rootClone,
    gitCommonDir,
    candidateGitDir,
  });
  let stateFile = slotManifest.evidence.state;
  // A PASS for this branch+SHA retires any losing sibling-slot record for the
  // same branch+SHA (BI-5529B5AC). Called only after a passed, non-pending write.
  const retireLosingSiblings = () => supersedeLosingSlotRecords({
    winnerStateFile: stateFile,
    winnerSlotKey: currentSlotKey,
    siblingStateFiles: siblingSlotStateFiles({ currentSlotKey, rootClone, gitCommonDir, candidateGitDir }),
    branch,
    sha,
  });
  let metadataFile = slotManifest.evidence.metadata;
  let pendingEvidenceFile;
  let fullLogFile;
  let freshnessReportFile;
  let localFencePath = process.env.DPF_LOCAL_SANDBOX_FENCE_PATH
    || slotManifest.fence.path;

  const quiescence = await readQuiescenceStatus({
    mcpUrl: options.mcpUrl,
    bearerToken,
  });
  if (quiescenceBlocksWrites(quiescence)) {
    const wait = quiescenceWait(quiescence);
    const { retryAfterSeconds } = wait;
    // A finalize-only invocation may already carry a genuine green gate whose
    // publication was deferred. Never replace that evidence with a wait
    // projection merely because the control plane is currently quiescing.
    if (!options.finalizeEvidence) {
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: false,
        leaseId: "",
        evidenceId: "",
        status: "blocked_quiescence",
        expiresAt: new Date(Date.now() + retryAfterSeconds * 1000).toISOString(),
        resilience: null,
        leaseEvents: [],
        quiescence,
      });
    }
    // Quiescence is already a durable, server-owned state. Keeping this local
    // process alive to poll it creates the very wait traffic and recent-tool
    // signal that the coordinator is trying to drain. Park once, preserve a
    // machine-readable resume hint, and let the caller invoke pregate again
    // after the coordinator's completion event or its normal task wake-up.
    process.stderr.write(JSON.stringify(wait) + "\n");
    process.exit(75);
  }

  if (options.finalizeEvidence) {
    const finalizeSlot = resolveFinalizeSlot({
      branch,
      sha,
      rootClone,
      gitCommonDir,
      candidateGitDir,
      defaultSlotKey: currentSlotKey,
    });
    slotManifest = finalizeSlot.manifest;
    currentSlotKey = slotManifest.slotKey;
    stateFile = slotManifest.evidence.state;
    metadataFile = slotManifest.evidence.metadata;
    pendingEvidenceFile = slotManifest.evidence.pending;
    if (!existsSync(pendingEvidenceFile)) {
      const state = readLocalCiGateState(stateFile);
      let metadata = null;
      try {
        metadata = JSON.parse(readFileSync(metadataFile, "utf8"));
      } catch {
        // The exact metadata check below remains fail-closed.
      }
      if (
        state?.branch !== branch
        || state?.sha !== sha
        || state?.gatePassed !== true
        || state?.status !== "passed"
        || state?.evidencePending === true
        || !state?.evidenceRecordId
        || metadata?.candidateSha !== sha
      ) {
        die(
          `no exact published PASS is available to finalize for ${branch} @ ${sha}; searched `
            + finalizeSlot.searched.join(", "),
        );
      }
      const evidenceValidity = createLocalCiPassEvidenceValidity({
        issuedAt: state.evidenceValidity?.issuedAt || state.recordedAt,
      });
      if (Date.parse(evidenceValidity.expiresAt) <= Date.now()) {
        die(`published local-CI evidence expired at ${evidenceValidity.expiresAt}; re-run pregate`);
      }
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: true,
        leaseId: state.leaseId || "",
        evidenceId: state.evidenceRecordId,
        status: "passed",
        diffDigest: state.diffDigest ?? null,
        expiresAt: evidenceValidity.expiresAt,
        leaseExpiresAt: state.leaseExpiresAt || state.expiresAt || "",
        evidenceValidity,
        resilience: state.resilience ?? null,
        leaseEvents: state.leaseEvents ?? [],
        evidencePending: false,
        testStub: state.testStub === true,
      });
      retireLosingSiblings();
      process.stdout.write(`finalized existing local-CI evidence: ${state.evidenceRecordId}\n`);
      process.exit(0); // exit-0: --finalize-evidence revalidated an already-recorded PASS for this sha
    }
    const pending = JSON.parse(readFileSync(pendingEvidenceFile, "utf8"));
    if (pending.branch !== branch) die(`pending evidence branch mismatch: ${pending.branch} != ${branch}`);
    if (pending.sha !== sha) die(`pending evidence sha mismatch: ${pending.sha} != ${sha}`);
    const evidence = pending.recordArgs?.evidence ?? {};
    let checkpoint;
    try {
      checkpoint = JSON.parse(readFileSync(`${evidence.fullLogFile}.${pending.recordArgs.leaseId}.execution.json`, "utf8"));
    } catch {
      die("pending execution has no durable completion checkpoint; retained material is inconclusive, not a canonical pass");
    }
    const validation = validatePendingPublication(pending, checkpoint, {
      branch, sha, ownerSessionId, provider: ownerProvider,
      leaseId: pending.recordArgs.leaseId, gateKey: pending.recordArgs.gateKey,
      policyVersion: loadEvidencePolicy().policyVersion,
    });
    if (!validation.valid) die(`pending execution recovery refused: ${validation.reasons.join(", ")}`);
    const evidenceValidity = createLocalCiPassEvidenceValidity({ issuedAt: checkpoint.metadata.completedAt });
    const response = await mcpCall(
      "record_local_integration_result",
      pending.recordArgs,
      { mcpUrl: options.mcpUrl, bearerToken },
    );
    if (response?.success !== true || !response.entityId) {
      die(`failed to record pending local-CI evidence: ${JSON.stringify(response)}`);
    }
    const evidenceId = response.entityId || "";
    const pendingState = readLocalCiGateState(stateFile);
    const gatePassed = pending.recordArgs.status === "passed";
    writeState(stateFile, {
      branch,
      sha,
      gatePassed,
      leaseId: evidence.leaseId || "",
      evidenceId,
      status: pending.recordArgs.status,
      diffDigest: evidence.diffDigest ?? null,
      expiresAt: evidenceValidity.expiresAt,
      leaseExpiresAt: pending.expiresAt || evidence.expiresAt || "",
      evidenceValidity,
      resilience: evidence.resilience ?? null,
      leaseEvents: evidence.leaseEvents ?? [],
      evidencePending: false,
      testStub: evidence.testStub === true || pendingState?.testStub === true,
    });
    rmSync(pendingEvidenceFile, { force: true });
    if (gatePassed) retireLosingSiblings();
    process.stdout.write(`recorded pending local-CI evidence: ${evidenceId}\n`);
    process.exit(gatePassed ? 0 : 1); // exit-0: only a validated, canonically published PASS succeeds
  }

  warnAboutMainFreshness({ gitBin, worktreePath });

  if (options.pushBranch) {
    const push = git(gitBin, ["push", options.remote, branch], worktreePath);
    if (push.status !== 0) die(`push failed: ${push.stderr || push.stdout}`);
  }

  if (!ownerProvider) {
    die(
      "cannot attribute this gate to a client. Pass --owner-provider "
        + "<build-studio|claude|codex|grok|antigravity|coworker> or set "
        + "DPF_GATE_OWNER_PROVIDER. (The lease and the evidence record use a "
        + "closed provider vocabulary, so there is no honest default.)",
    );
  }

  // BI-D35B85BF / AC-DW-03: a resumed gate runs the candidate it queued, or
  // nothing. Its resumer pins --sha; a worktree whose HEAD, branch or tree has
  // moved since would build other source, so stop unrun rather than re-point.
  const resumed = isResumedGateRun({ resumeLeaseId: options.resumeLeaseId });
  const stopOnSourceDrift = (reasons) => {
    writeState(stateFile, {
      branch, sha, gatePassed: false, leaseId: options.resumeLeaseId, evidenceId: "",
      status: "blocked_source_drift", expiresAt: "", resilience: null,
      leaseEvents: [{ type: "resume-source-drift", at: new Date().toISOString(), reasons }],
      failureReason: `resumed gate stopped: ${reasons.join(", ")}`,
    });
    process.stderr.write(`${JSON.stringify({
      status: "blocked_source_drift", code: "local_ci_resume_source_drift", reasons,
      pinnedSha: options.sha || null, resumeLeaseId: options.resumeLeaseId || null,
      nextAction: "The worktree no longer holds the queued commit. Commit or restore it, then run pregate again.",
    })}\n`);
    process.exit(EXIT_SOURCE_DRIFT);
  };
  if (resumed && !options.finalizeEvidence) {
    const pinned = verifyPinnedSource({ worktreePath, branch, sha: options.sha });
    if (!pinned.ok) stopOnSourceDrift(pinned.reasons);
  }

  if (!options.finalizeEvidence) {
    const documentationResult = await runPreAdmissionDocumentationLane({
      branch,
      sha,
      worktreePath,
      gitBin,
      ownerProvider,
      ownerSessionId,
      mcpUrl: options.mcpUrl,
      bearerToken,
      stateFile,
      planFile: resolvePath(candidateGitDir, "dpf-pre-admission-evidence-plan.json"),
      plannerPath: resolvePath(SCRIPT_DIR, "ci-evidence-plan.mjs"),
    });
    if (documentationResult.handled) {
      process.stdout.write(
        documentationResult.status === 0
          ? `documentation evidence passed without heavyweight admission: ${documentationResult.evidenceId}\n`
          : `documentation evidence failed without heavyweight admission: ${documentationResult.evidenceId}\n`,
      );
      process.exit(documentationResult.status);
    }
    // BI-45553400 / BI-1F11D17A: a merge conflict used to come back as an empty
    // integration ref, and a resumed gate then stopped as gate-identity-unavailable.
    // Say conflict, for every invocation, before that source-drift check.
    const disposition = preAdmissionDisposition(documentationResult, { resumed });
    if (disposition.action === "conflict") {
      const mergeConflict = disposition.mergeConflict;
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: false,
        leaseId: "",
        evidenceId: "",
        status: "conflict",
        expiresAt: "",
        resilience: null,
        leaseEvents: [{ type: "pre-admission-merge-conflict", at: new Date().toISOString() }],
        failureReason: mergeConflictRemedy(mergeConflict),
        mergeConflict,
      });
      process.stderr.write(`${JSON.stringify({
        status: "conflict",
        code: "local_ci_candidate_merge_conflict",
        mergeConflict,
        nextAction: mergeConflictRemedy(mergeConflict),
      })}\n`);
      process.exit(disposition.exitCode);
    }
    preAdmissionGateIdentity = disposition.gateIdentity ?? null;
    preAdmissionReviewBinding = documentationResult.reviewBinding?.diffDigest ? documentationResult.reviewBinding : null;
    // A missing blob does not invalidate the clean, exact candidate. Read
    // back the existing queued claim rather than computing a replacement key
    // or fetching before the runner has the slot.
    if (disposition.action === "resume-source-preflight") {
      let pinned;
      try {
        const readback = options.resumeLeaseId && await mcpCall(
          "list_nonprod_environment_leases", { leaseId: options.resumeLeaseId },
          leaseQueueCallOptions(options.mcpUrl, bearerToken),
        );
        if (readback?.success === true) pinned = responseData(readback).lease;
      } catch { /* a failed readback grants no claim authority */ }
      if (!pinned || pinned.leaseId !== options.resumeLeaseId || pinned.environmentKey !== "local-integration-ci"
        || pinned.ownerSessionId !== ownerSessionId || pinned.ownerProvider !== ownerProvider
        || pinned.branchName !== branch || pinned.purpose !== `Pre-PR local-CI gate for ${branch} @ ${sha}`
        || typeof pinned.worktreePath !== "string" || resolvePath(pinned.worktreePath) !== resolvePath(worktreePath)
        || typeof pinned.claimKey !== "string" || !pinned.claimKey) {
        process.stderr.write("gate-worktree: the queued claim could not be verified for source hydration; no replacement claim was made.\n");
        process.exit(GATE_EXIT.CONTROL_PLANE_STARVATION);
      }
      claimKey = pinned.claimKey;
      gateKey = /^gate:([0-9a-f]{64})$/.exec(claimKey)?.[1] || "";
      resumeForSourcePreflight = true;
    }
    // Never fall back to the base claim key when the identity is unknown.
    if (disposition.action === "source-drift") stopOnSourceDrift(disposition.reasons);
  }

  // BI-A254A94C: name the files that cost a diff the docs-only lane. A
  // resumed claim already holds a place in line.
  if (!options.finalizeEvidence && !options.resumeLeaseId) {
    const sandbox = sandboxDecisionForHead({
      cwd: worktreePath,
      git: (args) => {
        const result = git(gitBin, args, worktreePath);
        return result.status === 0 ? result.stdout.trim() : null;
      },
    });
    if (sandbox && sandbox.claim) {
      process.stdout.write(`gate-worktree: ${sandbox.message}\n`);
    } else if (sandbox) {
      // BI-78176241: the documentation lane above records every docs-only
      // diff it can verify. Reaching here means it declined this one, and an
      // exit 0 with no record is a pass nobody can read — so gate it fully.
      process.stdout.write("gate-worktree: docs-only diff, but the documentation evidence lane did not record it — running the full gate so this HEAD gets a verdict.\n");
    }
  }

  if (!options.finalizeEvidence && !commandSpec && !allowStub) {
    die("local-CI gate runner is not wired (scripts/local-ci-runner.mjs is missing); refusing to record passing stub evidence. Set DPF_LOCAL_CI_COMMAND to the canonical sandbox command, or use DPF_ALLOW_LOCAL_CI_STUB=1 only in contract tests.");
  }

  const reservation = await waitForDpf2Reservation({ deadline, notice: waiting });
  if (reservation !== "clear") process.exit(GATE_EXIT.DPF2_RESERVATION_TIMEOUT);

  const leaseTtlMs = Math.min(
    options.expiresMinutes * 60_000,
    LOCAL_CI_ACTIVE_LEASE_TTL_MS,
  );
  let expiresAt = "";
  let url = slotManifest.portal.url;

  let leaseId = "";
  let localFenceToken = "";
  let queueObserverPath = "";
  let receivedSignal = "";
  let queuedClaimInterruptedByQuiescence = false;
  let terminalClaimAttemptSequence = 0;
  // A key this process did not queue. One fresh identity, then stop.
  // Walking :rerun-1, :rerun-2, ... replays every earlier cycle's corpse.
  let inheritedTerminalReplacementMinted = false;
  const leaseEvents = [];
  const hostPressureSamples = [];
  let admissionPoolPolicy = null;
  const queueObserverState = () => queueObserverPath
    ? {
      path: queueObserverPath,
      token: gateObserverIdentity.token,
      pid: gateObserverIdentity.pid,
      ownerSessionId,
    }
    : null;
  const signalHandlers = Object.fromEntries(["SIGINT", "SIGTERM"].map((signal) => [
    signal,
    () => {
      receivedSignal = signal;
      leaseEvents.push({ type: "signal", signal, at: new Date().toISOString() });
    },
  ]));
  for (const [signal, handler] of Object.entries(signalHandlers)) process.once(signal, handler);

  // Always register: the observer proves THIS PROCESS is alive, which is what
  // lets a dead waiter be reconciled out of the queue. It records the lease's
  // real owner session id so the reconciler can match without the lease having
  // to encode the token/pid.
  queueObserverPath = registerLocalQueueObserver({
    directory: queueObserverDirectory,
    identity: gateObserverIdentity,
    kind: "gate",
    ownerSessionId,
    branch,
    sha,
  }).path;

  const releaseConfirmedLease = createRetryableRelease(async () => {
    const response = await mcpCall("release_nonprod_environment_lease", {
      leaseId,
      ownerSessionId,
    }, leaseQueueCallOptions(options.mcpUrl, bearerToken));
    if (response?.success !== true) {
      throw new Error(`failed to release local-CI lease: ${JSON.stringify(response)}`);
    }
    if (queueObserverPath) {
      releaseLocalQueueObserver({
        path: queueObserverPath,
        token: gateObserverIdentity.token,
      });
      queueObserverPath = "";
    }
  });
  const releaseLeaseOnce = () => leaseId ? releaseConfirmedLease() : Promise.resolve();

  // BI-3A34D7A9: the admission loop below is the first side effect that writes
  // a provider. The lease and the evidence record share a CLOSED vocabulary with
  // no "unknown" member, so an unresolved provider has no honest value — refuse
  // rather than attribute this run to whichever client is most common. Everything
  // above (--dry-run, the runner-wiring check) stays runnable unattributed.
  const substrate = observeSlotSubstrate({ rootClone, gitCommonDir, candidateGitDir });
  if (substrate.blocked) {
    writeState(stateFile, {
      branch, sha, gatePassed: false, leaseId: "", evidenceId: "",
      status: SLOT_SUBSTRATE_UNAVAILABLE_STATUS, expiresAt: "", resilience: null,
      leaseEvents: [{ type: "slot-substrate-unavailable", at: new Date().toISOString(), probes: substrate.probes }],
      substrate: { container: substrate.container, state: substrate.state, remedy: substrate.remedy },
      failureReason: `slot substrate unavailable: ${substrate.container} is ${substrate.state}`,
    });
    process.stderr.write(`${JSON.stringify({
      status: SLOT_SUBSTRATE_UNAVAILABLE_STATUS,
      code: "local_ci_slot_substrate_unavailable",
      container: substrate.container,
      state: substrate.state,
      probes: substrate.probes,
      nextAction: substrate.remedy,
    })}
`);
    process.exit(EXIT_SLOT_SUBSTRATE_UNAVAILABLE);
  }

  let claimAttempt = 0;
  let nextQueueReconciliationAt = 0;
  for (;;) {
    if (receivedSignal) {
      await releaseLeaseOnce();
      process.exit(130);
    }
    // Reconciliation is a shared-host hygiene sweep, not an admission poll.
    // Run it before the first claim and at a human-scale cadence during long
    // queue waits; the durable claimKey remains the queue authority in between.
    if (Date.now() >= nextQueueReconciliationAt) {
      await cancelDeadLocalQueueObservers({
        directory: queueObserverDirectory,
        mcpUrl: options.mcpUrl,
        bearerToken,
        leaseEvents,
        reportActive: claimAttempt === 0,
      });
      nextQueueReconciliationAt = Date.now() + DEAD_QUEUE_RECONCILIATION_INTERVAL_MS;
    }
    const hostPressure = await observeLocalCiHostPressure({
      rootClone,
      gitCommonDir,
      candidateGitDir,
    });
    hostPressureSamples.push(hostPressure);
    if (hostPressure.dpf2ReservationActive) {
      const reservation = inspectDpf2CiReservation();
      if (dpf2ReservationBlocks(reservation)) waiting(`Waiting for ${describeDpf2Reservation(reservation)}.`);
    }
    const requestTiming = leaseRequestTiming({ now: new Date(), durationMs: leaseTtlMs, deadline });
    expiresAt = requestTiming.expiresAt;
    let claimResponse;
    try {
      claimResponse = await mcpCall("claim_nonprod_environment_lease", {
        environmentKey: "local-integration-ci",
        ownerProvider,
        ownerSessionId,
        claimKey,
        ...(preAdmissionGateIdentity ? { gateIdentity: preAdmissionGateIdentity } : {}),
        ...resumeClaimFields({ heldLeaseId: leaseId, pinnedLeaseId: options.resumeLeaseId }),
        purpose: `Pre-PR local-CI gate for ${branch} @ ${sha}`,
        url,
        ports: [slotManifest.portal.port, slotManifest.postgres.hostPort],
        ...requestTiming,
        worktreePath,
        gateClientRevision: GATE_CLIENT_REVISION,
        branchName: branch,
        slotManifestVersion: slotManifest.schemaVersion,
        // BI-3A14308C: a gate that delegates its production build to the merge
        // queue reserves no builder memory. An older portal ignores the field
        // and keeps reserving, so this is safe to ship before the server.
        productionBuild: buildIsDelegated(defaultBuildStrategy()) ? "delegated" : "local",
        hostPressure,
      }, leaseQueueCallOptions(options.mcpUrl, bearerToken));
    } catch (error) {
      if (!isTransientMcpError(error) || Date.now() >= deadline) throw error;
      const delayMs = retryDelayMs({ attempt: claimAttempt, pollSeconds: options.pollSeconds });
      claimAttempt += 1;
      waiting(`local-CI admission transport unavailable (${error.message}); retrying in ${(delayMs / 1000).toFixed(1)}s...`);
      await sleep(Math.min(delayMs, Math.max(10, deadline - Date.now())));
      continue;
    }

    // The server retires a gate client below its revision floor (BI-69178E02).
    // Not a verdict on the diff, and re-running this same client can only be
    // refused again, so exit with the usage code: no resumer retries it.
    if (claimResponse?.error === "gate_client_upgrade_required") {
      await releaseLeaseOnce();
      process.stderr.write(`gate-worktree: ${claimResponse.message || "this gate client is below the platform's revision floor; rebase onto main and re-run pregate"}\n`);
      process.exit(EXIT_USAGE);
    }
    // BI-D35B85BF / AC-DW-02: the lease this run resumes is running, or is not
    // this owner's. Replacing it is refused; stop unrun rather than queue twice.
    if (claimResponse?.error === "nonprod_resume_lease_active" || claimResponse?.error === "nonprod_resume_not_owner") {
      process.stderr.write(`${JSON.stringify({ status: "cancelled", code: "local_ci_resume_refused", reason: claimResponse.error, resumeLeaseId: options.resumeLeaseId || leaseId || null })}
`);
      process.exit(EXIT_WAIT_CANCELLED);
    }
    const admission = claimResponse?.data?.admission;
    const canonicalLeaseId = claimResponse?.data?.lease?.leaseId || "";
    gateKey = claimResponse?.data?.gateKey || gateKey;
    const supersededLeaseId = claimResponse?.data?.supersededLeaseId || "";
    if (supersededLeaseId) {
      leaseEvents.push({ type: "queued-wait-superseded", at: new Date().toISOString(), supersededLeaseId, gateKey });
    }
    admissionPoolPolicy = claimResponse?.data?.poolPolicy ?? admissionPoolPolicy;
    if (claimResponse?.success === true && admission?.status === "reused") {
      if (resumeForSourcePreflight) {
        process.stderr.write("gate-worktree: the queued claim settled before its source could be verified. No replacement claim was made.\n");
        process.exit(EXIT_SOURCE_DRIFT);
      }
      const evidenceId = admission.evidenceRecordId || claimResponse.entityId || "";
      const passed = admission.resultClass === "pass";
      const expectedDiffDigest = preAdmissionGateIdentity?.reviewDiffDigest;
      if (expectedDiffDigest && admission.reviewDiffDigest !== expectedDiffDigest) {
        die(`local-CI admission cannot confirm the review diff binding of reused evidence ${evidenceId}; use a portal that supports reviewDiffDigest`);
      }
      // BI-03E1139A: a reused PASS is stamped with the EVIDENCE's clock, never
      // the lease's. Evidence validity runs for a day; a pool lease runs for
      // minutes. Writing the lease expiry into the evidence field produced a
      // record born expired — pregate:status read it as STALE and the author was
      // told to re-run a gate that could only ever reuse the same verdict again.
      const reusedValidity = readReusedEvidenceValidity(admission.evidenceValidity);
      // A reuse with no stamp is a server that did not tell us how fresh this
      // verdict is. Absent evidence of freshness is not evidence of freshness,
      // so do the work rather than inventing a window.
      if (passed && !reusedValidity) {
        die(
          `local-CI admission reused evidence ${evidenceId} without a validity stamp; `
            + "refusing to date a verdict this gate cannot vouch for — re-run the gate",
        );
      }
      if (queueObserverPath) {
        releaseLocalQueueObserver({
          path: queueObserverPath,
          token: gateObserverIdentity.token,
        });
        queueObserverPath = "";
      }
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: passed,
        leaseId: canonicalLeaseId,
        evidenceId,
        status: passed ? "passed" : "failed",
        expiresAt: reusedValidity?.expiresAt
          || claimResponse?.data?.lease?.expiresAt
          || expiresAt,
        leaseExpiresAt: claimResponse?.data?.lease?.expiresAt || expiresAt,
        evidenceValidity: reusedValidity,
        diffDigest: expectedDiffDigest ?? null,
        resilience: null,
        leaseEvents: [
          ...leaseEvents,
          { type: "reused", gateKey, evidenceId, at: new Date().toISOString() },
        ],
        evidencePending: false,
        ...(passed ? { onPassWritten: retireLosingSiblings } : {}),
      });
      // BI-C6B2D404: project current HEAD onto the metadata record so
      // pregate:status does not report STALE against the prior candidateSha.
      if (passed && metadataFile) {
        let prior = null;
        try {
          prior = JSON.parse(readFileSync(metadataFile, "utf8"));
        } catch {
          prior = null;
        }
        writeFileSync(
          metadataFile,
          `${JSON.stringify(projectReusedPassMetadata(prior, {
            sha,
            branch,
            evidenceId,
            leaseId: canonicalLeaseId,
          }), null, 2)}\n`,
        );
      }
      process.stdout.write(`reused canonical local-CI ${admission.resultClass} evidence: ${evidenceId}\n`);
      process.exit(passed ? 0 : 1);
    }
    if (claimResponse?.success === true && admission?.status === "subscribed") {
      leaseEvents.push({
        type: "subscribed",
        at: new Date().toISOString(),
        gateKey,
        canonicalLeaseId,
        executionStatus: admission.executionStatus,
      });
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: false,
        leaseId: canonicalLeaseId,
        evidenceId: "",
        status: "subscribed",
        expiresAt: claimResponse?.data?.lease?.expiresAt || expiresAt,
        resilience: null,
        leaseEvents,
        evidencePending: false,
        queueObserver: queueObserverState(),
      });
      if (Date.now() >= deadline) die("local-CI canonical execution observation timed out");
      const delayMs = retryDelayMs({ attempt: claimAttempt, pollSeconds: options.pollSeconds });
      claimAttempt += 1;
      waiting(`local-CI execution is owned by another caller; observing ${canonicalLeaseId} again in ${(delayMs / 1000).toFixed(1)}s...`);
      await sleep(Math.min(delayMs, Math.max(10, deadline - Date.now())));
      continue;
    }
    if (
      claimResponse?.success === true
      && (admission?.status === "admitted" || !admission?.status)
    ) {
      leaseId = canonicalLeaseId || claimResponse.entityId || leaseId;
      const admittedExpiresAt = claimResponse?.data?.lease?.expiresAt;
      if (
        typeof admittedExpiresAt === "string"
        && Number.isFinite(Date.parse(admittedExpiresAt))
      ) {
        expiresAt = admittedExpiresAt;
      }
      const admittedSlotKey = admission?.slotKey || "slot-0";
      currentSlotKey = admittedSlotKey;
      slotManifest = createLocalCiSlotManifest({
        slotKey: admittedSlotKey,
        rootClone,
        gitCommonDir,
        candidateGitDir,
      });
      stateFile = slotManifest.evidence.state;
      metadataFile = slotManifest.evidence.metadata;
      pendingEvidenceFile = slotManifest.evidence.pending;
      fullLogFile = process.env.DPF_LOCAL_CI_OUTPUT_FILE || slotManifest.output.log;
      freshnessReportFile = slotManifest.evidence.freshness;
      localFencePath = process.env.DPF_LOCAL_SANDBOX_FENCE_PATH
        || slotManifest.fence.path;
      url = slotManifest.portal.url;
      leaseEvents.push({
        type: "admitted",
        at: new Date().toISOString(),
        slotKey: slotManifest.slotKey,
        waitAgeMs: admission?.waitAgeMs ?? null,
        expiresAt,
      });
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: false,
        leaseId,
        evidenceId: "",
        status: "admitted",
        expiresAt,
        resilience: null,
        leaseEvents,
        evidencePending: false,
        queueObserver: queueObserverState(),
        admission: {
          queuePosition: admission?.queuePosition ?? null,
          waitAgeMs: admission?.waitAgeMs ?? null,
          poolPolicy: claimResponse?.data?.poolPolicy ?? null,
          // The observation the DECISION was taken on, when the canonical broker
          // contributed one (BI-48F42581). Falling back to our own client sample
          // is honest only when nothing better exists; recording it beside a
          // server-derived rollbackReason is what made records self-contradictory.
          hostPressure: claimResponse?.data?.poolPolicy?.decidedHostPressure ?? hostPressure,
        },
      });
      break;
    }
    if (claimResponse?.success === true && admission?.status === "queued") {
      leaseId = canonicalLeaseId || claimResponse.entityId || leaseId;
      if (queueObserverPath) {
        replaceLocalQueueObserverLease({ path: queueObserverPath, token: gateObserverIdentity.token, leaseId });
      }
      queuedClaimInterruptedByQuiescence = false;
      const closedReason = poolClosedReason(claimResponse?.data?.poolPolicy);
      leaseEvents.push({
        type: "queued",
        at: new Date().toISOString(),
        queuePosition: admission.queuePosition ?? null,
        waitAgeMs: admission.waitAgeMs ?? null,
        estimatedWaitMs: admission.estimatedWaitMs ?? null,
        queueReason: admission.queueReason ?? null,
        expiresAt,
        ...(closedReason ? { poolClosedReason: closedReason } : {}),
      });
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: false,
        leaseId,
        evidenceId: "",
        status: "queued",
        expiresAt,
        resilience: null,
        leaseEvents,
        evidencePending: false,
        queueObserver: queueObserverState(),
        admission: {
          queuePosition: admission.queuePosition ?? null,
          waitAgeMs: admission.waitAgeMs ?? null,
          resumeMode: admission.resumeMode ?? null,
          taskRunId: admission.taskRunId ?? null,
          poolPolicy: claimResponse?.data?.poolPolicy ?? null,
          // The observation the DECISION was taken on, when the canonical broker
          // contributed one (BI-48F42581). Falling back to our own client sample
          // is honest only when nothing better exists; recording it beside a
          // server-derived rollbackReason is what made records self-contradictory.
          hostPressure: claimResponse?.data?.poolPolicy?.decidedHostPressure ?? hostPressure,
        },
      });
      if (admission.resumeMode === "durable-task" && admission.taskRunId) {
        // BI-D35B85BF. Exiting here used to strand the claim outright. The
        // TaskRun projection this lease carries has no reader anywhere, so
        // "durable-task" in practice meant "an AI session may or may not
        // remember to re-run me" - 13 of 41 did. Hand the claim to a detached
        // resumer FIRST and drop this process's observer record second, in that
        // order, so the queued row is never left unbacked between the two.
        // BI-F63D8202: a later pregate must not spawn a second resumer for the
        // same source, consumer and lease. Exclude this process: its observer is still
        // registered, and counting it would skip the first resumer.
        const waiter = findQueueWaiter({
          directory: queueObserverDirectory,
          branch,
          sha,
          kind: "gate",
          leaseId,
          excludePids: [process.pid],
        });
        const resume = waiter.alive
          ? { spawned: false, reason: "waiter-already-alive", pid: null, survivesSession: true }
          : spawnDurableWaitResumer({
            runnerPath: resolvePath(SCRIPT_DIR, "local-ci-durable-wait-resumer.mjs"),
            gateArgv: process.argv,
            observerDirectory: queueObserverDirectory,
            branch,
            sha,
            ownerSessionId,
            // AC-DW-03: the resumer re-runs THIS candidate, owner and lease.
            pin: { branch, sha, worktree: worktreePath, ownerProvider, ownerSessionId, resumeLeaseId: leaseId },
            cwd: worktreePath,
          });
        if (queueObserverPath) {
          releaseLocalQueueObserver({ path: queueObserverPath, token: gateObserverIdentity.token });
          queueObserverPath = "";
        }
        // BI-D35B85BF Wanted 2. A resumed wait was observed minting a SECOND
        // queue row with a different server-derived gate:<hash>, orphaning the
        // first for its full two-hour deadline. The server derives that hash
        // from repository + integrationTreeSha + evidencePlanDigest +
        // toolchainFingerprint, and the two claims are gone by the time anyone
        // looks, so which component moved has never been established.
        //
        // This is deliberately observation, not a fix: if the integration tree
        // genuinely changed, a new key is CORRECT and only the orphaned row is
        // the defect. Appending the identity behind every queued claim makes the
        // next real wait answer the question instead of inviting a guess.
        recordQueuedClaimIdentity({
          directory: queueObserverDirectory,
          branch,
          sha,
          claimKey,
          gateKey,
          supersededLeaseId,
          leaseId,
          identity: preAdmissionGateIdentity,
        });
        process.stderr.write(JSON.stringify({
          status: "queued",
          code: "local_ci_durable_wait",
          leaseId,
          taskRunId: admission.taskRunId,
          claimKey,
          gateIdentity: preAdmissionGateIdentity ?? null,
          queuePosition: admission.queuePosition ?? null,
          resumeMode: "durable-task",
          // Name the owner of the resume outright. A caller reading "caller"
          // knows it must keep polling; one reading "detached-resumer" knows it
          // must not. Leaving that to inference is what BI-D35B85BF "Wanted"
          // item 1 asked to end.
          resumeOwner: resume.spawned || resume.reason === "waiter-already-alive" ? "detached-resumer" : "caller",
          resumerPid: resume.pid,
          // BI-27A37D27: false means the waiter dies with this client session.
          // An already-live waiter is that detached resumer, so the caller
          // must not start polling.
          resumerSurvivesSession: resume.reason === "waiter-already-alive"
            ? true
            : (resume.spawned ? resume.survivesSession !== false : false),
          ...(resume.spawned ? {} : { resumeUnavailableReason: resume.reason }),
          ...(closedReason ? { poolClosedReason: closedReason } : {}),
        }) + "\n");
        process.exit(75);
      }
      if (Date.now() >= deadline) {
        await releaseLeaseOnce();
        die("local-CI admission queue wait timed out");
      }
      const delayMs = retryDelayMs({ attempt: claimAttempt, pollSeconds: options.pollSeconds });
      claimAttempt += 1;
      waiting(describeQueuedAdmission({
        admission,
        poolPolicy: claimResponse?.data?.poolPolicy,
        delayMs,
      }));
      await sleep(Math.min(delayMs, Math.max(10, deadline - Date.now())));
      continue;
    }
    // Rolling-upgrade bridge: the currently deployed portal may still expose
    // the pre-FIFO conflict contract while this exact candidate is waiting to
    // deploy the durable queue. Observe it with the same bounded backoff; once
    // Phase 1 is live, responses use the queued branch above.
    if (claimResponse?.error === "lease_conflict") {
      if (Date.now() >= deadline) {
        die("local-CI admission wait timed out against the legacy conflict API");
      }
      const delayMs = retryDelayMs({
        attempt: claimAttempt,
        pollSeconds: options.pollSeconds,
      });
      claimAttempt += 1;
      waiting(`local-CI portal is on the legacy conflict contract; observing admission again in ${(delayMs / 1000).toFixed(1)}s...`);
      await sleep(Math.min(delayMs, Math.max(10, deadline - Date.now())));
      continue;
    }
    if (claimResponse?.error === "portal_quiescing") {
      if (leaseId) queuedClaimInterruptedByQuiescence = true;
      if (Date.now() >= deadline) die("portal remained quiescing through the local-CI admission deadline");
      const retryAfterSeconds = Number(
        claimResponse?.data?.retryAfterSeconds
          ?? claimResponse?.retryAfterSeconds
          ?? 30,
      );
      const delayMs = retryDelayMs({
        attempt: claimAttempt,
        pollSeconds: options.pollSeconds,
        retryAfterSeconds,
      });
      claimAttempt += 1;
      waiting(`portal is quiescing; preserving queue intent and retrying in ${(delayMs / 1000).toFixed(1)}s...`);
      await sleep(Math.min(delayMs, Math.max(10, deadline - Date.now())));
      continue;
    }
    if (
      claimResponse?.error === "gate_evidence_blocked"
      && claimResponse?.data?.admission?.reason === "missing-evidence"
    ) {
      if (Date.now() >= deadline) {
        die("canonical local-CI executor ended without publishing evidence before the deadline");
      }
      // BI-40230C6F: "finalizing evidence" only means the slot holder has not
      // published yet. It does NOT mean anything is still running. When the
      // executor dies — the portal restarting mid-run is enough — the evidence
      // it owed will never arrive, and this loop used to keep polling a corpse
      // for the whole deadline. Measured: ~30 minutes of "finalizing evidence"
      // after the gate had already logged the observer as proven dead.
      //
      // That is not merely slow. The pool is structurally ONE slot, so a wedged
      // wait blocks every session on the host for the full deadline.
      //
      // Only an explicit `false` stops the wait: `null` means we could not ask,
      // and an unreachable control plane is the very condition that kills the
      // executor, so it must keep waiting rather than fail.
      const slotHeld = await hasActiveLocalCiLease({
        mcpUrl: options.mcpUrl,
        bearerToken,
      });
      if (slotHeld === false) {
        die(
          "canonical local-CI executor is gone and its evidence will never arrive "
            + "(no active local-integration-ci lease). Re-run pregate; this is not a verdict on the diff.",
        );
      }
      const delayMs = retryDelayMs({ attempt: claimAttempt, pollSeconds: options.pollSeconds });
      claimAttempt += 1;
      waiting(`canonical local-CI execution is finalizing evidence; observing again in ${(delayMs / 1000).toFixed(1)}s...`);
      await sleep(Math.min(delayMs, Math.max(10, deadline - Date.now())));
      continue;
    }
    const terminalReason = claimResponse?.data?.reason
      ?? claimResponse?.data?.lease?.reason
      ?? claimResponse?.data?.lease?.status;
    if (
      claimResponse?.error === "lease_terminal"
      && ["released", "cancelled", "expired"].includes(terminalReason)
    ) {
      // AC-DW-01 / AC-DW-05: a cancellation of the lease this run waited on or
      // held is final; only an expired claim interrupted by quiescence gets its
      // queue intent back.
      const terminalDecision = decideTerminalClaim({
        terminalReason,
        resumed,
        heldLeaseId: leaseId || options.resumeLeaseId,
        interruptedByQuiescence: queuedClaimInterruptedByQuiescence,
      });
      if (terminalDecision.action === "stop") {
        const cancelledLeaseId = leaseId || options.resumeLeaseId;
        leaseEvents.push({ type: "wait-cancelled", at: new Date().toISOString(), leaseId: cancelledLeaseId });
        writeState(stateFile, {
          branch, sha, gatePassed: false, leaseId: cancelledLeaseId, evidenceId: "",
          status: "cancelled", expiresAt: "", resilience: null, leaseEvents,
          failureReason: "the queued local-CI claim was cancelled; no replacement was made",
        });
        if (queueObserverPath) {
          releaseLocalQueueObserver({ path: queueObserverPath, token: gateObserverIdentity.token });
          queueObserverPath = "";
        }
        process.stderr.write(`${JSON.stringify({
          status: "cancelled", code: "local_ci_wait_cancelled", leaseId: cancelledLeaseId || null,
          nextAction: "The wait was cancelled and stays cancelled. Run pregate again to queue a new attempt.",
        })}\n`);
        process.exit(EXIT_WAIT_CANCELLED);
      }
      if (resumeForSourcePreflight) {
        process.stderr.write(`gate-worktree: the exact queued claim became ${terminalReason}; no replacement claim was made.\n`);
        process.exit(EXIT_SOURCE_DRIFT);
      }
      if (Date.now() >= deadline) {
        die(`previous local-CI lease claim was already ${terminalReason} at the admission deadline`);
      }
      const priorClaimKey = claimKey;
      // A fresh process starts at local-ci:<session>:<sha>. On lease_terminal
      // it used to mint :rerun-N from the previous key's suffix and continue
      // with no sleep. Every earlier cycle's keys are already terminal, so
      // each restart replayed the whole chain (measured: 20 keys, ~3.5s apart).
      // A key this process did not queue gets one new identity that cannot
      // collide with that chain. If that fresh key is itself terminal, stop.
      const inheritedTerminal = !leaseId && !options.resumeLeaseId;
      if (inheritedTerminal && inheritedTerminalReplacementMinted) {
        const refusedLeaseId = claimResponse?.entityId
          || claimResponse?.data?.lease?.leaseId
          || null;
        leaseEvents.push({
          type: "terminal-chain-refused",
          at: new Date().toISOString(),
          leaseId: refusedLeaseId,
          priorClaimKey,
          terminalReason,
        });
        writeState(stateFile, {
          branch, sha, gatePassed: false, leaseId: refusedLeaseId || "", evidenceId: "",
          status: "cancelled", expiresAt: "", resilience: null, leaseEvents,
          failureReason: "a fresh claim key was already terminal; refusing to walk historical rerun keys",
        });
        if (queueObserverPath) {
          releaseLocalQueueObserver({ path: queueObserverPath, token: gateObserverIdentity.token });
          queueObserverPath = "";
        }
        process.stderr.write(`${JSON.stringify({
          status: "cancelled",
          code: "local_ci_terminal_chain_refused",
          leaseId: refusedLeaseId,
          claimKey: priorClaimKey,
          nextAction: "This candidate's claim keys are already terminal, including one fresh key. Not walking rerun-1, rerun-2, and onward. Run pregate again only for a new candidate.",
        })}\n`);
        process.exit(EXIT_WAIT_CANCELLED);
      }
      const terminalAttemptPrefix = `${baseClaimKey}:rerun-`;
      const priorAttemptText = priorClaimKey.startsWith(terminalAttemptPrefix)
        ? priorClaimKey.slice(terminalAttemptPrefix.length)
        : "";
      const priorAttemptSequence = /^\d+$/.test(priorAttemptText)
        ? Number.parseInt(priorAttemptText, 10)
        : 0;
      terminalClaimAttemptSequence = inheritedTerminal
        ? 1
        : Math.max(
          terminalClaimAttemptSequence,
          Number.isSafeInteger(priorAttemptSequence) ? priorAttemptSequence : 0,
        ) + 1;
      claimKey = inheritedTerminal
        ? `${baseClaimKey}:fresh-${randomBytes(4).toString("hex")}`
        : `${baseClaimKey}:rerun-${terminalClaimAttemptSequence}`;
      if (inheritedTerminal) inheritedTerminalReplacementMinted = true;
      const interruptedByQuiescence = terminalDecision.reestablishQueueIntent;
      leaseEvents.push({
        type: interruptedByQuiescence
          ? "queue-intent-reestablished"
          : "terminal-claim-replaced",
        at: new Date().toISOString(),
        priorLeaseId: leaseId,
        priorClaimKey,
        replacementClaimKey: claimKey,
        terminalReason,
        terminalAttemptSequence: terminalClaimAttemptSequence,
        interruptedByQuiescence,
      });
      leaseId = "";
      queuedClaimInterruptedByQuiescence = false;
      process.stdout.write(interruptedByQuiescence
        ? `queued claim ${terminalReason} during portal quiescence; re-establishing queue intent with terminal attempt ${terminalClaimAttemptSequence}...\n`
        : `previous local-CI lease claim was ${terminalReason}; creating fresh admission attempt ${terminalClaimAttemptSequence}...\n`);
      continue;
    }
    die(`failed to claim local-CI lease: ${JSON.stringify(claimResponse)}`);
  }

  const renewLeaseAuthority = async ({ bindSlot = false } = {}) => {
    const hostPressure = await observeLocalCiHostPressure({
      rootClone,
      gitCommonDir,
      candidateGitDir,
    });
    hostPressureSamples.push(hostPressure);
    const response = await mcpCall("renew_nonprod_environment_lease", {
      leaseId,
      ownerSessionId,
      ttlMinutes: LOCAL_CI_ACTIVE_LEASE_TTL_MS / 60_000,
      hostPressure,
      ...(bindSlot
        ? {
          slotBinding: {
            manifestVersion: slotManifest.schemaVersion,
            slotKey: slotManifest.slotKey,
            url: slotManifest.portal.url,
            ports: [
              slotManifest.portal.port,
              slotManifest.postgres.hostPort,
            ],
            cleanupCommand:
              `node scripts/local-ci-slot-cleanup.mjs --slot-key ${slotManifest.slotKey}`,
          },
        }
        : {}),
    }, leaseQueueCallOptions(options.mcpUrl, bearerToken));
    const renewedExpiresAt = response?.data?.lease?.expiresAt;
    if (
      response?.success === true
      && typeof renewedExpiresAt === "string"
      && Number.isFinite(Date.parse(renewedExpiresAt))
    ) {
      expiresAt = renewedExpiresAt;
    } else if (response?.success === true) {
      // Rolling-upgrade compatibility for a portal that renews successfully
      // but does not yet return the authoritative expiry.
      expiresAt = new Date(Date.now() + leaseTtlMs).toISOString();
    }
    const pressureFenceReason = response?.success === true
      ? executionPressureFenceReason(response?.data?.poolPolicy)
      : null;
    if (pressureFenceReason) {
      return {
        success: false,
        error: pressureFenceReason,
        data: response.data,
      };
    }
    return response;
  };

  const binding = await renewLeaseAuthority({ bindSlot: true });
  if (binding?.success !== true) {
    await releaseLeaseOnce();
    die(`failed to bind admitted local-CI slot before mutation: ${JSON.stringify(binding)}`);
  }
  leaseEvents.push({
    type: "slot_bound",
    at: new Date().toISOString(),
    slotKey: slotManifest.slotKey,
    manifestVersion: slotManifest.schemaVersion,
    expiresAt,
  });

  // Durable remote admission is authoritative. The host-process fence is a
  // second, local safety belt acquired only after this waiter owns and has
  // bound the server-assigned slot.
  let reservationWaitDeadline = null;
  for (;;) {
    if (receivedSignal) {
      await releaseLeaseOnce();
      process.exit(130);
    }
    if (Date.now() >= Date.parse(expiresAt) - authoritySafetyMarginMs(leaseTtlMs)) {
      await releaseLeaseOnce();
      die("local-CI lease authority expired while waiting for the host process fence");
    }
    // Re-observe after admission and on each host-fence retry. Renew this
    // lease in the same loop without starting any slot mutation or child.
    const reservation = inspectDpf2CiReservation();
    const blockedByDpf2 = dpf2ReservationBlocks(reservation);
    reservationWaitDeadline = blockedByDpf2
      ? reservationWaitDeadline ?? dpf2ReservationDeadline()
      : null;
    const fenceDeadline = reservationWaitDeadline ?? deadline;
    const localFence = blockedByDpf2 ? { status: "conflict" } : acquireLocalSandboxFence({
      path: localFencePath,
      ownerSessionId,
      branch,
    });
    if (localFence.status !== "conflict") {
      // The checked-in runner is the shared-sandbox mutator whose mixed-version
      // predecessors must drain before a successor starts. Explicit commands
      // remain fenced by their host record, but may be source-local contract
      // harnesses that neither use nor mutate the convergence sandbox.
      const processRows = commandSpec?.kind === "argv" ? readProcessRows() : [];
      const liveMutatorPids = commandSpec?.kind === "argv"
        ? findConflictingLocalCiMutatorPids(processRows, {
          currentPid: process.pid,
          peerOwners: readLivePeerSlotOwners({
            currentSlotKey: slotManifest.slotKey,
            rootClone,
            gitCommonDir,
            candidateGitDir,
          }),
        })
        : [];
      if (liveMutatorPids.length === 0) {
        localFenceToken = localFence.record.token;
        break;
      }
      releaseLocalSandboxFence({
        path: localFencePath,
        token: localFence.record.token,
      });
      localFence.liveMutatorPids = liveMutatorPids;
    }
    if (Date.now() >= fenceDeadline) {
      await releaseLeaseOnce();
      if (blockedByDpf2) {
        process.stderr.write(`gate-worktree: timed out waiting for ${describeDpf2Reservation(reservation)}; execution unrun.\n`);
        process.exit(GATE_EXIT.DPF2_RESERVATION_TIMEOUT);
      }
      die("local-CI sandbox owner process is still live; timed out waiting");
    }
    let renewal;
    try {
      renewal = await renewLeaseAuthority();
    } catch (error) {
      leaseEvents.push({
        type: "pre_run_heartbeat_uncertain",
        at: new Date().toISOString(),
        reason: error?.message || String(error),
        expiresAt,
      });
      process.stderr.write(
        `gate-worktree: lease heartbeat uncertain while waiting for the host fence (${error.message}); retrying within known authority\n`,
      );
      await sleep(Math.min(options.pollSeconds * 1000, Math.max(10, fenceDeadline - Date.now())));
      continue;
    }
    if (renewal?.success !== true) {
      await releaseLeaseOnce();
      die(`local-CI lease authority lost while waiting for the host process fence: ${JSON.stringify(renewal)}`);
    }
    leaseEvents.push({
      type: "pre_run_heartbeat_renewed",
      at: new Date().toISOString(),
      expiresAt,
    });
    if (blockedByDpf2) {
      waiting(`Waiting for ${describeDpf2Reservation(reservation)} before local-CI execution.`);
    } else if (localFence.liveMutatorPids?.length > 0) {
      waiting(
        `local-CI sandbox still has live mutator processes (${localFence.liveMutatorPids.join(", ")}); retrying after admission...`,
      );
    } else {
      waiting(`local-CI sandbox process fence held by ${localFence.active?.ownerSessionId || "unknown"}; retrying after admission...`);
    }
    await sleep(Math.min(
      blockedByDpf2 ? DPF2_RESERVATION_POLL_MS : options.pollSeconds * 1000,
      Math.max(10, fenceDeadline - Date.now()),
    ));
  }
  try {
    rmSync(freshnessReportFile, { force: true });
    rmSync(slotManifest.evidence.controlPlane, { force: true });
  } catch (error) {
    releaseLocalSandboxFence({ path: localFencePath, token: localFenceToken });
    await releaseLeaseOnce();
    throw error;
  }
  if (receivedSignal) {
    releaseLocalSandboxFence({ path: localFencePath, token: localFenceToken });
    await releaseLeaseOnce();
    process.exit(130);
  }

  process.stdout.write(`local-CI sandbox admitted: ${leaseId}\n`);
  // BI-B1065D41: name the full log BEFORE the long stage, so the detail is one
  // command away for the whole run rather than only after it finishes.
  process.stdout.write(`full log: ${fullLogFile}\n`);
  if (commandSpec) process.stdout.write(`running local-CI command: ${commandSpec.label}\n`);
  else process.stdout.write("sandbox checkout/build stub: gate passed (explicit test-only mode)\n");

  writeState(stateFile, {
    branch,
    sha,
    gatePassed: false,
    leaseId,
    evidenceId: "",
    status: "running",
    expiresAt,
    resilience: null,
    leaseEvents: [
      ...leaseEvents,
      { type: "started", at: new Date().toISOString() },
    ],
    evidencePending: false,
    queueObserver: queueObserverState(),
    testStub: testStubRun,
  });

  // The preflight executes in the shared scratch integration worktree, whose
  // gitdir differs from this candidate worktree's gitdir. Give the descendant
  // process one explicit handoff path so the wrapper reads evidence from the
  // same location the preflight writes.
  const gateCommand = createGateCommand(commandSpec, {
    cwd: worktreePath,
    env: {
      ...process.env,
      ...localCiSlotEnvironment(slotManifest),
      DPF_LOCAL_CI_METADATA_FILE: metadataFile,
      DPF_LOCAL_CI_FRESHNESS_REPORT_FILE: freshnessReportFile,
      DPF_LOCAL_CI_GATE_STATE_FILE: stateFile,
      // Resolve relative overrides once, before children change cwd to scratch.
      DPF2_CI_SLOT_LOCK: dpf2ReservationPath() ?? "",
      DPF_NONPROD_LEASE_ID: leaseId,
      DPF_NONPROD_OWNER_SESSION_ID: ownerSessionId,
    },
    allowStub,
    fullLogFile,
    checkpointContext: {
      path: `${fullLogFile}.${leaseId}.execution.json`,
      metadataFile, artifactFile: slotManifest.evidence.artifact,
      ownerSessionId, provider: ownerProvider, leaseId, gateKey, branch, sha,
    },
  });
  // Replace the queue-stage handlers so a signal also terminates the running
  // descendant tree. The shared receivedSignal state preserves one cleanup.
  for (const [signal, handler] of Object.entries(signalHandlers)) process.removeListener(signal, handler);
  const runSignalHandlers = Object.fromEntries(["SIGINT", "SIGTERM"].map((signal) => [
    signal,
    () => {
      receivedSignal = signal;
      leaseEvents.push({ type: "signal", signal, at: new Date().toISOString() });
      void gateCommand.terminate();
    },
  ]));
  for (const [signal, handler] of Object.entries(runSignalHandlers)) process.once(signal, handler);
  let supervised;
  try {
    const admittedTtlMs = admittedLeaseTtlMs(expiresAt, leaseTtlMs);
    supervised = await superviseLeaseRun({
      ttlMs: admittedTtlMs,
      expiresAt,
      run: gateCommand.run,
      terminate: gateCommand.terminate,
      renew: async () => {
        const localHeartbeat = heartbeatLocalSandboxFence({
          path: localFencePath,
          token: localFenceToken,
        });
        if (localHeartbeat.status !== "renewed") {
          return { success: false, error: "local-process-fence-lost" };
        }
        return renewLeaseAuthority();
      },
      release: async () => {
        try {
          await releaseLeaseOnce();
        } finally {
          releaseLocalSandboxFence({ path: localFencePath, token: localFenceToken });
        }
      },
      onEvent: (event) => leaseEvents.push(event),
    });
  } finally {
    for (const [signal, handler] of Object.entries(runSignalHandlers)) process.removeListener(signal, handler);
  }
  const runResult = supervised.result;
  // BI-ECAE03F7: a fenced run must record WHICH fence fired, or pregate:status
  // reports a reasonless failure against the diff.
  const fenceReason = supervised.status === "fenced" ? String(supervised.reason || "fenced") : "";
  if (supervised.status === "fenced") {
    runResult.status = 75;
    runResult.output = `${runResult.output}\ngate-worktree: lease fenced (${supervised.reason}); child process tree terminated\n`;
    process.stderr.write(`gate-worktree: lease fenced (${supervised.reason}); child process tree terminated\n`);
  }
  if (receivedSignal) {
    runResult.status = EXIT_CHILD_SIGNAL_DEATH;
    runResult.output = `${runResult.output}\ngate-worktree: received ${receivedSignal}; child process tree terminated\n`;
    process.stderr.write(`gate-worktree: received ${receivedSignal}; child process tree terminated\n`);
  }
  if (!commandSpec) process.stdout.write(runResult.output);
  const gateOutput = runResult.output.slice(-12000);
  const failureSummary = summarizeLocalCiOutput(readFileSync(fullLogFile, "utf8"));

  let freshnessReport = null;
  try {
    freshnessReport = JSON.parse(readFileSync(freshnessReportFile, "utf8"));
  } catch {
    // No report produced; the command exit code remains authoritative and the
    // evidence records freshness as unknown.
  }
  let contentMetadata = null;
  try {
    contentMetadata = JSON.parse(readFileSync(metadataFile, "utf8"));
  } catch {
    // no metadata written by this run — evidence.content stays null, matching the sh port.
  }
  const sourceRefused = !runResult.infrastructureReason && Boolean(sourcePreflightRemedy(runResult.status));
  const sourceFacts = contentMetadata?.candidateSha === sha && contentMetadata.runLeaseId === leaseId
    ? contentMetadata.sourcePreflight : null;
  const sourcePreflightStopped = sourceRefused || Boolean(sourceFacts);
  let boundedContent = contentMetadata;
  if (sourceRefused || contentMetadata?.sourcePreflight) {
    boundedContent = sourceFacts ? {
      sourcePreflight: {
        kind: sourceFacts.kind,
        reason: sourceFacts.reason,
        ...sourceObjectPreview(sourceFacts.missingObjectIds),
      },
    } : null;
  }
  let outcome = runResult.infrastructureReason ? {
    status: "blocked_control_plane_starvation", gatePassed: false, productEvidence: false,
    summary: `local-CI supervision is inconclusive: ${runResult.infrastructureReason}. This is infrastructure evidence, not a product verdict.`,
  } : classifyGateOutcome({
    freshnessVerdict: freshnessReport ? freshnessReport.verdict : "",
    gateExitCode: runResult.status,
    // Only this owner's signal handlers establish an observed interruption.
    receivedSignal,
    // BI-FCC1DCB2: the conflicting paths, quoted only from THIS run's metadata.
    mergeConflict: metadataMergeConflictForRun(contentMetadata, { leaseId, sha }),
    // BI-B62A6686: P1001 on prisma migrate deploy is read from this run's log.
    gateOutput,
    missingSourceObjectIds: sourceFacts?.missingObjectIds ?? null,
    sourceMetadataName: basename(metadataFile),
    sourceRefusalReason: sourceFacts?.reason,
  });
  // A resumed partial store can read the pinned candidate's review diff only
  // after the leased runner has hydrated its objects. Use the same binding for
  // the queued-key recheck and for publication.
  const reviewBinding = preAdmissionReviewBinding ?? readFailureEvidenceBinding(sha, worktreePath);
  let queuedIntegrationMismatch = false;
  if (resumeForSourcePreflight && gateKey && outcome.productEvidence && !testStubRun) {
    // Once the slot has hydrated and assembled the exact tree, prove the
    // produced evidence still belongs to the immutable queued key. A moved
    // accepted base can require a new attempt, but is not a changed candidate.
    const actualGateKey = await deriveHydratedResumeGateKey({
      repository: repositorySlugFromRemote(gitOrEmpty(gitBin, ["remote", "get-url", "origin"], worktreePath)),
      contentMetadata, sha, leaseId, reviewDiffDigest: reviewBinding.diffDigest,
    });
    if (actualGateKey !== gateKey) {
      queuedIntegrationMismatch = true;
      outcome = {
        status: "blocked_control_plane_starvation", gatePassed: false, productEvidence: false,
        summary: "The synthesized integration does not match the exact queued gate identity. No product verdict was published. Start a new gate for the current accepted base.",
      };
    }
  }
  const sourceRecovery = sourceFacts?.reason ? { sourcePreflightReason: sourceFacts.reason } : null;
  const freshness = freshnessReport
    ? {
      verdict: freshnessReport.verdict,
      failures: freshnessReport.failures,
      packages: (freshnessReport.packages || []).map((p) => ({ name: p.name, locked: p.lockedVersion, resolved: p.resolvedVersion })),
      convergence: freshnessReport.convergence,
      generatedAt: freshnessReport.generatedAt,
    }
    : { verdict: "unknown", reason: "no freshness report was produced by the gate command" };

  let controlPlaneEvidence = null;
  try {
    controlPlaneEvidence = JSON.parse(
      readFileSync(slotManifest.evidence.controlPlane, "utf8"),
    );
  } catch {
    // A non-build failure may occur before the bounded wrapper writes samples.
  }
  const resilience = classifyBaseResilience(
    contentMetadata,
    options.pushBranch ? "push-before-lease" : "deferred",
  );

  const commandLabel = commandSpec ? commandSpec.label : "sandbox checkout/build stub";
  const evidenceValidity = ["passed", "failed"].includes(outcome.status)
    ? createLocalCiPassEvidenceValidity({ issuedAt: contentMetadata?.completedAt || new Date().toISOString() })
    : null;
  let evidenceArgs = {
    provider: ownerProvider,
    externalSessionId: ownerSessionId,
    routeContext: "/build",
    candidateBranch: branch,
    mode: "single-branch",
    status: outcome.status,
    summary: outcome.summary,
    ...(gateKey ? { gateKey, leaseId } : {}),
    evidence: {
      bi: "BI-166C59F3",
      resilienceBi: "BI-76551B2D",
      freshnessBi: "BI-ECDF9520",
      impactedTestRecommendationBi: "BI-A4EC0EA6",
      phase: 3,
      slotIsolationBi: "BI-4BE30454",
      poolPilotBi: "BI-A4427AB8",
      // BI-3A34D7A9: how this run's client/thread identity was resolved, and
      // the parent thread when the client exposes one. Lives in free-form
      // evidence rather than a lease column: it is descriptive provenance, so
      // it needs no migration and can grow without touching the lease contract.
      originBi: "BI-3A34D7A9",
      origin: buildAttributionEvidence(identity),
      ...(testStubRun ? { testStub: true } : {}),
      slotManifest: {
        schemaVersion: slotManifest.schemaVersion,
        slotKey: slotManifest.slotKey,
        scratchWorkspace: slotManifest.scratch.workspace,
        integrationBranchPrefix: slotManifest.scratch.integrationBranchPrefix,
        fencePath: slotManifest.fence.path,
        composeProject: slotManifest.compose.project,
        portalUrl: slotManifest.portal.url,
        portalPort: slotManifest.portal.port,
        postgresContainer: slotManifest.postgres.container,
        postgresPort: slotManifest.postgres.hostPort,
        postgresDatabase: slotManifest.postgres.database,
        postgresVolume: slotManifest.postgres.volume,
        dependencyStore: slotManifest.dependencies.freshStore,
        artifactPath: slotManifest.evidence.artifact,
        controlPlaneEvidencePath: slotManifest.evidence.controlPlane,
      },
      leaseId,
      leaseEvents,
      leaseSupervisionStatus: supervised.status,
      admissionPoolPolicy,
      hostPressure: summarizeLocalCiPressureSamples(hostPressureSamples),
      branch,
      sha,
      expiresAt,
      evidenceValidity,
      pushBeforeLease: options.pushBranch,
      resilience,
      content: boundedContent,
      controlPlane: controlPlaneEvidence,
      // BI-D3BF53A9: the builder's measured end-of-build cgroup peak, lifted
      // out of the control-plane evidence so calibration can read it without
      // walking samples. The admission-time `builderMemoryUsageBytes` is
      // sampled before any build runs and says nothing about the build.
      builderMemory: controlPlaneEvidence?.builderMemory
        ?? {
          bi: "BI-D3BF53A9",
          status: "unmeasured",
          reason: buildIsDelegated(defaultBuildStrategy())
            ? "production-build-delegated-to-merge-queue"
            : "no-production-build-ran",
          peakBytes: null,
        },
      // BI-3A14308C: say who owns the production build, never imply a local
      // build passed when none ran.
      productionBuild: sourcePreflightStopped ? { status: "unrun" }
        : buildIsDelegated(defaultBuildStrategy())
          ? { owner: "merge-queue", status: "delegated", check: ".github/workflows/ci.yml production build (merge_group)" }
          : { owner: "local-ci", status: "ran" },
      gatePassed: outcome.gatePassed,
      ...reviewBinding,
      completedAt: new Date().toISOString(),
      freshness,
      commands: [commandLabel],
      buildCommand: commandLabel,
      buildExitCode: runResult.status,
      // Source refusal output can contain the full object set. Keep the
      // original log local and submit only the bounded projection.
      output: sourcePreflightStopped ? outcome.summary : gateOutput,
      fullLogFile,
      failureSummary: sourcePreflightStopped ? null : failureSummary,
      impactedTests: {
        recommendationBacklogItem: "BI-A4EC0EA6",
        status: "deferred_to_code_graph_recommender",
        note: "Local-CI records the handoff; graph-backed impacted-test selection remains owned by BI-A4EC0EA6.",
      },
      url,
    },
    failureSummary: sourcePreflightStopped ? null : failureSummary,
  };

  let evidenceResponse;
  // Preserve the exact request before sending it. A lost acknowledgement must
  // replay this same request, not create a second receipt or rerun the build.
  writePendingEvidence(pendingEvidenceFile, {
    branch, sha, expiresAt, reason: "publication_pending", recordArgs: evidenceArgs,
  });
  try {
    evidenceResponse = await mcpCall("record_local_integration_result", evidenceArgs, { mcpUrl: options.mcpUrl, bearerToken });
  } catch (error) {
    evidenceResponse = {
      success: false,
      error: "transport_unavailable",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  // BI-C59AC8AF: generalized from the blocked_sandbox_drift-only version. An
  // installed portal cannot know a status a newer gate emits, and dropping the
  // write is the worst available outcome: the lease releases terminal with no
  // evidence, and because the gate key hashes the integration tree, that tree is
  // then permanently unable to be gated. Record SOMETHING, always — `failed` is
  // the honest floor and the prefix keeps the real class readable.
  if (evidenceResponse?.error === "invalid_status" && evidenceResponse?.success !== true) {
    evidenceArgs = fallbackRecordForUnknownStatus(evidenceArgs);
    process.stdout.write(
      `gate-worktree: portal does not know ${outcome.status} yet; recording as ${evidenceArgs.status} with the original class in the summary\n`,
    );
    writePendingEvidence(pendingEvidenceFile, {
      branch, sha, expiresAt, reason: "publication_pending", recordArgs: evidenceArgs,
    });
    evidenceResponse = await mcpCall("record_local_integration_result", evidenceArgs, { mcpUrl: options.mcpUrl, bearerToken });
  }

  let evidenceId = "";
  if (evidenceResponse?.success === true && evidenceResponse.entityId) {
    evidenceId = evidenceResponse.entityId || "";
  } else {
    const evidenceError = evidenceResponse?.error ?? evidenceResponse?.data?.error ?? "";
    if (outcome.status === "blocked_control_plane_starvation") {
      writePendingEvidence(pendingEvidenceFile, {
        branch,
        sha,
        expiresAt,
        reason: evidenceError || "control_plane_unavailable",
        retryAfterSeconds: 30,
        recordArgs: evidenceArgs,
      });
      const starvationWrite = writeState(stateFile, {
        branch,
        sha,
        gatePassed: false,
        leaseId,
        evidenceId: "",
        status: outcome.status,
        expiresAt,
        resilience,
        leaseEvents,
        evidencePending: true,
        evidencePendingReason: evidenceError || "control_plane_unavailable",
        ...(sourceRefused ? { childExitCode: runResult.status, failureReason: outcome.summary, recovery: sourceRecovery } : {}),
      });
      process.stderr.write("gate-worktree: control-plane starvation evidence is preserved locally and pending portal recovery.\n");
      // BI-FFCFCCE0: the record already held a PASS this gate reached for the
      // same tree, so the starvation was appended as an observation and the
      // verdict stands. Say so, or the exit code reads as a lost pass.
      if (starvationWrite?.preservedPass) {
        process.stderr.write(
          `gate-worktree: the PASS already recorded for ${sha} still stands; this starvation is logged on it as an inconclusive observation, not a verdict.\n`,
        );
      }
      process.exit(queuedIntegrationMismatch ? EXIT_SOURCE_DRIFT : sourceRefused ? runResult.status : 5);
    }
    if (outcome.gatePassed && evidenceError === "portal_quiescing") {
      const retryAfterSeconds = Number(
        evidenceResponse?.data?.retryAfterSeconds
          ?? evidenceResponse?.retryAfterSeconds
          ?? 30,
      );
      writePendingEvidence(pendingEvidenceFile, {
        branch,
        sha,
        expiresAt,
        reason: evidenceError,
        retryAfterSeconds,
        recordArgs: evidenceArgs,
      });
      writeState(stateFile, {
        branch,
        sha,
        gatePassed: true,
        leaseId,
        evidenceId: "",
        status: outcome.status,
        expiresAt,
        resilience,
        leaseEvents,
        evidencePending: true,
        evidencePendingReason: evidenceError,
        testStub: testStubRun,
      });
      process.stderr.write("gate-worktree: local-CI gate passed but evidence recording is pending because the portal is quiescing.\n");
      process.stderr.write(`gate-worktree: the lease is released; rerun pnpm run pregate -- --finalize-evidence --branch "${branch}" --sha "${sha}" --worktree "${worktreePath}" after quiescence clears.\n`);
      process.exit(4);
    }
    writeState(stateFile, {
      branch,
      sha,
      gatePassed: false,
      leaseId,
      evidenceId: "",
      status: outcome.status,
      expiresAt,
      resilience,
      leaseEvents,
      evidencePending: true,
      evidencePendingReason: evidenceError || "publication_unconfirmed",
      failureReason: `Execution ${outcome.status}; canonical publication remains unconfirmed`,
      mergeConflict: outcome.status === "conflict" ? outcome.mergeConflict ?? null : null,
    });
    die(`failed to record local integration evidence: ${JSON.stringify(evidenceResponse)}`);
  }

  const capturedFailureCount = (failureSummary?.failedTests?.length || 0)
    + (failureSummary?.failedChecks?.length || 0);
  const persistedReason = fenceReason
    ? `${outcome.summary || "local-CI gate blocked: the lease was fenced"} (fence reason: ${fenceReason})`
    : outcome.summary
      || (capturedFailureCount === 0 && runResult.status
        ? `no stage failed; child exited ${runResult.status} after the last completed stage`
        : "");
  writeState(stateFile, {
    branch,
    sha,
    gatePassed: outcome.gatePassed,
    leaseId,
    evidenceId,
    status: outcome.status,
    diffDigest: evidenceArgs.evidence.diffDigest ?? null,
    expiresAt: evidenceValidity?.expiresAt || expiresAt,
    leaseExpiresAt: expiresAt,
    evidenceValidity,
    resilience,
    leaseEvents,
    evidencePending: false,
    failureReason: persistedReason,
    failureSummary: sourcePreflightStopped ? null : failureSummary,
    recovery: sourceRecovery,
    mergeConflict: outcome.status === "conflict" ? outcome.mergeConflict ?? null : null,
    childExitCode: runResult.status,
    testStub: testStubRun,
    ...(outcome.gatePassed ? { onPassWritten: retireLosingSiblings } : {}),
  });
  rmSync(pendingEvidenceFile, { force: true });

  // BI-B1065D41 Phase 1: one bounded, stable block closes every run. On a pass
  // its LAST line is still the literal `gate passed` — the documented anchor,
  // load-bearing because the exit code lies in two independent directions (a
  // chained command surfaces someone else's status; a run that gave up while
  // queued exits 0 without gating anything). Failure paths keep their own
  // terminal wording, so the block carries only the supporting facts there.
  const summaryInput = {
    branch,
    sha,
    logFile: fullLogFile,
    logLines: runResult.logLines,
    elapsedMs: runResult.elapsedMs,
    metadataFile: contentMetadata ? metadataFile : "",
    candidateSha: contentMetadata?.candidateSha || "",
    evidenceId,
  };

  if (outcome.gatePassed) {
    if (testStubRun) {
      process.stderr.write(
        "gate-worktree: TEST STUB — DPF_ALLOW_LOCAL_CI_STUB=1 built nothing. This record is marked testStub; no push reader accepts it as evidence.\n",
      );
    }
    process.stdout.write(`${formatGateSummary({ ...summaryInput, verdictLine: "gate passed" }).join("\n")}\n`);
    process.exit(0); // exit-0: gate passed; the PASS record for this sha was written above
  }
  process.stderr.write(
    `${formatGateSummary({ ...summaryInput, verdictLine: "", failureSummary }).join("\n")}\n`,
  );
  if (outcome.status === "blocked_sandbox_drift") {
    process.stderr.write(`gate-worktree: BLOCKED (sandbox drift): ${outcome.summary}\n`);
    process.stderr.write("gate-worktree: this is a sandbox defect, not product build evidence; converge the sandbox and re-run the gate\n");
    process.exit(3);
  }
  if (outcome.status === "blocked_dpf2_reservation") {
    process.stderr.write(`gate-worktree: ${outcome.summary}\n`);
    process.exit(GATE_EXIT.DPF2_RESERVATION_TIMEOUT);
  }
  if (queuedIntegrationMismatch) {
    process.stderr.write(`gate-worktree: ${outcome.summary}\n`);
    process.exit(EXIT_SOURCE_DRIFT);
  }
  if (sourceRefused && outcome.status === "blocked_control_plane_starvation") {
    process.stderr.write(`gate-worktree: ${outcome.summary}\n`);
    process.exit(runResult.status);
  }
  if (outcome.status === "blocked_control_plane_starvation") {
    process.stderr.write(`gate-worktree: BLOCKED (control-plane starvation): ${outcome.summary}\n`);
    process.exit(5);
  }
  if (outcome.status === "conflict") {
    // BI-FCC1DCB2: the author's verdict, with the author's remedy. Not
    // infrastructure, and re-running the gate cannot change it.
    process.stderr.write(`gate-worktree: MERGE CONFLICT with base: ${outcome.summary}\n`);
    process.exit(EXIT_CANDIDATE_MERGE_CONFLICT);
  }
  if (outcome.status === "blocked_child_signal_death") {
    process.stderr.write(`gate-worktree: BLOCKED (child signal death): ${outcome.summary}\n`);
    process.exit(EXIT_CHILD_SIGNAL_DEATH);
  }
  die("gate failed");
}

function writeState(stateFile, {
  branch,
  sha,
  gatePassed,
  leaseId,
  evidenceId,
  status,
  expiresAt,
  leaseExpiresAt = "",
  evidenceValidity = null,
  resilience,
  leaseEvents,
  evidencePending = false,
  evidencePendingReason = "",
  quiescence = null,
  recovery = null,
  queueObserver = null,
  admission = null,
  failureReason = "",
  failureSummary = null,
  mergeConflict = null,
  childExitCode = null,
  testStub = false,
  onPassWritten = null,
  diffDigest = null,
}) {
  const result = writeLocalCiGateState(stateFile, {
    branch,
    sha,
    gatePassed,
    leaseId,
    evidenceId,
    status,
    expiresAt,
    leaseExpiresAt,
    evidenceValidity,
    resilience,
    leaseEvents,
    evidencePending,
    evidencePendingReason,
    quiescence,
    recovery,
    queueObserver,
    admission,
    failureReason,
    failureSummary,
    mergeConflict,
    childExitCode,
    testStub,
    diffDigest,
  });
  // BI-5529B5AC: only a committed, non-pending PASS may retire sibling losers.
  if (typeof onPassWritten === "function" && gatePassed === true && !evidencePending) {
    try {
      onPassWritten();
    } catch (error) {
      process.stderr.write(`gate-worktree: could not retire sibling slot records: ${error?.message || error}
`);
    }
  }
  return result;
}

// A gate that silently skips main() exits 0 — a false "pass" — so the entry
// check must survive symlinked invocation paths (macOS /var tmpdir, symlinked
// checkouts) where argv[1] and import.meta.url spell the same file differently.
if (isEntryModule(import.meta.url)) {
  runWithHostMcpTrust(main).then(code => { if (typeof code === "number") process.exit(code); }).catch((error) => {
    if (error?.hostTrustPrerequisite) {
      process.stderr.write(`gate-worktree: ${error.message}\n`);
      process.exit(88);
    }
    die(error?.stack || String(error));
  });
}
