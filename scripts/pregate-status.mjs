#!/usr/bin/env node
// scripts/pregate-status.mjs — `pnpm run pregate:status` (BI-B1065D41 Phase 2).
//
// The one authoritative answer to "did the gate pass for what I am about to
// push?". It reads the records the gate already wrote — it never runs a gate,
// never claims a lease, and never talks to the portal, so it is safe to call at
// any moment including while another session's gate is mid-run.
//
// Read scripts/lib/pregate-status.mjs for WHY a reader exists at all: the exit
// code, the log tail, and even `^gate passed` each lie in a documented
// direction, and each has been paid for at least once.
//
// Exit code: 0 only when the verdict is PASS for the current HEAD. That makes
// `pnpm run pregate:status && git push` a correct composition — which the raw
// pregate exit code never was. 75 means a gate for HEAD is still working
// (PREFLIGHT / QUEUED / ADMITTED / RUNNING): wait and read again (BI-F039AA83).
// 1 is everything else, including a recorded FAIL.

import { readFileSync } from "node:fs";
import { gitTextOrNull } from "./lib/git.mjs";
import { dirname, resolve as resolvePath } from "node:path";

import {
  createLocalCiSlotManifest,
  LOCAL_CI_SLOT_KEYS,
  resolveLocalCiRootClone,
} from "./lib/local-ci-slot-manifest.mjs";
import {
  applyLiveGate,
  classifySlotRecord,
  exitCodeForVerdict,
  formatStatusReport,
  reconcileSlots,
} from "./lib/pregate-status.mjs";
import { installBrokenPipeTolerance } from "./lib/pregate-console.mjs";
import { PREGATE_LIVE_MARKER_NAME, readLivePregate } from "./lib/pregate-live.mjs";
import { findQueueWaiter } from "./lib/local-queue-observer.mjs";
import { isEntryModule } from "./lib/entry-module.mjs";
import { guardReceiptDirectory, observeGuardReceipt, reconcileGuardReceipt } from "./lib/pregate-preflight-receipt.mjs";

function gitText(args, cwd) {
  return gitTextOrNull(args, { cwd: cwd ?? process.cwd() }) ?? "";
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function worktreeContextFromGit({
  worktreePath,
  gitCommonDirRaw,
  statePathRaw,
  headBranch,
  headSha,
}) {
  const gitCommonDir = resolvePath(worktreePath, gitCommonDirRaw);
  return {
    worktreePath,
    gitCommonDir,
    rootClone: resolveLocalCiRootClone(gitCommonDir),
    candidateGitDir: dirname(resolvePath(worktreePath, statePathRaw)),
    headBranch,
    headSha,
  };
}

export function resolveWorktreeContext(cwd = process.cwd()) {
  const worktreePath = gitText(["rev-parse", "--show-toplevel"], cwd);
  if (!worktreePath) return null;
  const gitCommonDirRaw = gitText(["rev-parse", "--git-common-dir"], worktreePath);
  const statePathRaw = gitText(["rev-parse", "--git-path", "dpf-local-ci-gate.json"], worktreePath);
  if (!gitCommonDirRaw || !statePathRaw) return null;
  return worktreeContextFromGit({
    worktreePath,
    gitCommonDirRaw,
    statePathRaw,
    headBranch: gitText(["rev-parse", "--abbrev-ref", "HEAD"], worktreePath),
    headSha: gitText(["rev-parse", "HEAD"], worktreePath),
  });
}

/**
 * BI-27A37D27: whether any waiter is alive for this claim, read from the same
 * observer registry the gate and its resumer register in. Null when unreadable.
 */
export function readQueueWaiter(context, findWaiterImpl = findQueueWaiter) {
  try {
    return findWaiterImpl({
      directory: process.env.DPF_LOCAL_QUEUE_OBSERVER_DIR
        || resolvePath(context.gitCommonDir, "dpf-local-ci-queue-observers"),
      branch: context.headBranch,
      sha: context.headSha,
    });
  } catch {
    return null;
  }
}

/** The pregate live marker for this worktree (BI-F039AA83) — in the worktree's OWN git dir. */
export function livePregateMarkerPath(context) {
  return resolvePath(context.candidateGitDir, PREGATE_LIVE_MARKER_NAME);
}

/** Read and classify every slot's records for this worktree. */
export function collectSlotVerdicts(context, {
  now = Date.now(), readJsonImpl = readJson, findWaiterImpl = findQueueWaiter,
  queuedWaiter = readQueueWaiter(context, findWaiterImpl),
} = {}) {
  const manifests = new Map(LOCAL_CI_SLOT_KEYS.map((slotKey) => [slotKey, createLocalCiSlotManifest({
    slotKey,
    rootClone: context.rootClone,
    gitCommonDir: context.gitCommonDir,
    candidateGitDir: context.candidateGitDir,
  })]));
  const states = new Map([...manifests].map(([slotKey, manifest]) => [slotKey, readJsonImpl(manifest.evidence.state)]));
  return LOCAL_CI_SLOT_KEYS.map((slotKey) => {
    const manifest = manifests.get(slotKey);
    const state = states.get(slotKey);
    // BI-A9031FF3: re-read the winner a superseded record names, so a pass that
    // was later rewritten (late lease loss) is not reported as a pass.
    const winnerKey = state?.supersededBy?.slotKey;
    const supersedingWinner = winnerKey && states.has(winnerKey) ? (states.get(winnerKey) ?? null) : undefined;
    // No state at all means this slot never ran here — it is absent, not failing.
    // Only slots with a record participate, so an unused slot cannot drag the
    // reconciled verdict down to NO-RECORD while the other slot holds a PASS.
    if (!state) return null;
    return {
      slotKey,
      logFile: manifest.output.log,
      ...(state.diffDigest ? { diffDigest: state.diffDigest } : {}),
      ...classifySlotRecord({
        state,
        metadata: readJsonImpl(manifest.evidence.metadata),
        headSha: context.headSha,
        headBranch: context.headBranch,
        now,
        queuedWaiter,
        supersedingWinner,
      }),
    };
  }).filter(Boolean);
}

export function collectHostPreflightStatus(context, { reconcile = false, directory = guardReceiptDirectory(context.worktreePath) } = {}) {
  const read = reconcile ? reconcileGuardReceipt : observeGuardReceipt;
  const observed = read({ directory, stage: "pregate-preflight" });
  const { receipt, ...projection } = observed;
  return { ...projection, sourceIdentity: receipt?.identity ?? null, startedAt: receipt?.startedAt ?? null,
    lastHeartbeatAt: receipt?.lastHeartbeatAt ?? null, completedAt: receipt?.completedAt ?? null,
    lastProgress: receipt?.observations?.at(-1) ?? null };
}

/**
 * The whole answer for this worktree: the reconciled record verdict, with a
 * gate that is provably still working overlaid as PREFLIGHT / QUEUED /
 * ADMITTED / RUNNING (BI-F039AA83).
 */
export function collectGateStatus(context, {
  now = Date.now(), readJsonImpl = readJson, findWaiterImpl = findQueueWaiter,
  readLiveImpl = readLivePregate,
} = {}) {
  const queuedWaiter = readQueueWaiter(context, findWaiterImpl);
  const slots = collectSlotVerdicts(context, { now, readJsonImpl, findWaiterImpl, queuedWaiter });
  const recorded = slots.length > 0
    ? reconcileSlots(slots)
    : {
      verdict: "NO-RECORD",
      reason: "no gate record for this worktree and no pregate running here",
      slot: null,
    };
  let live = null;
  try {
    live = readLiveImpl({ path: livePregateMarkerPath(context) });
  } catch {
    live = null;
  }
  return applyLiveGate(recorded, {
    live,
    queuedWaiter,
    slots,
    headSha: context.headSha,
    headBranch: context.headBranch,
  });
}

export function projectGateStatus(result, context, hostPreflight) {
  return {
      verdict: result.verdict,
      reason: result.reason,
      headBranch: context.headBranch,
      headSha: context.headSha,
      boundSha: result.boundSha ?? "",
      boundBranch: result.boundBranch ?? "",
      candidateSha: result.candidateSha ?? "",
      staleness: result.staleness ?? "",
      gateStatus: result.gateStatus ?? "",
      testStub: result.testStub === true,
      evidenceId: result.evidenceId ?? "",
      recordedAt: result.recordedAt ?? "",
      slot: result.slot,
      logFile: result.logFile ?? "",
      worktreePath: context.worktreePath,
      ...(hostPreflight ? { hostPreflight } : {}),
      live: result.live ?? null,
      priorVerdict: result.priorVerdict ?? "",
  };
}

function main() {
  installBrokenPipeTolerance();
  const asJson = process.argv.slice(2).includes("--json");

  const context = resolveWorktreeContext();
  if (!context) {
    process.stderr.write("pregate:status: not inside a git worktree (or git is unavailable).\n");
    process.exit(1);
  }

  const hostPreflight = collectHostPreflightStatus(context, { reconcile: process.argv.includes("--reconcile-host-receipt") });
  const result = collectGateStatus(context);

  if (asJson) {
    process.stdout.write(`${JSON.stringify(projectGateStatus(result, context, hostPreflight), null, 2)}\n`);
  } else {
    process.stdout.write(`${formatStatusReport(result, {
      headBranch: context.headBranch,
      headSha: context.headSha,
    }).join("\n")}\n`);
    if (hostPreflight.status !== "absent") process.stdout.write(`Host preflight (separate from gate): ${hostPreflight.status}; receipt ${hostPreflight.receiptPath}; attempt ${hostPreflight.attemptId ?? "unknown"}\nMissing proof: ${hostPreflight.missingProof.join(", ") || "none observed"}\nNext: ${hostPreflight.nextAction}\n`);
  }

  process.exit(exitCodeForVerdict(result.verdict));
}

if (isEntryModule(import.meta.url)) main();
