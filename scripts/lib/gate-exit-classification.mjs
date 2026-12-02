// scripts/lib/gate-exit-classification.mjs
//
// BI-22E11EA2 — the one place that says what a pregate exit code MEANS.
//
// `pnpm pregate` exits non-zero for several reasons that are not a verdict
// about the diff, and AGENTS.md §4 is explicit about them: "A gate that could
// not run is not a verdict. Infrastructure failure — a fenced lease, a killed
// child, a starved host — is recorded as inconclusive and re-runs on the same
// SHA. Never a FAIL against the diff."
//
// That rule lived only in prose, so every caller re-derived it in bash. Measured
// in one session: four hand-written retry loops, two of which misclassified —
// one abandoned a gate that had merely lost its slot, another reported a
// self-inflicted lease contention as a broken branch.
//
// The codes come from the scripts that emit them; the names are theirs, not
// ours (pregate.mjs, gate-worktree.mjs, lib/sandbox-freshness.mjs).

export const GATE_EXIT = Object.freeze({
  PASS: 0,
  FAILED: 1,
  SANDBOX_DRIFT: 3,
  EVIDENCE_PENDING: 4,
  CONTROL_PLANE_STARVATION: 5,
  SLOT_SUBSTRATE_UNAVAILABLE: 9,
  MERGE_CONFLICT_WITH_BASE: 10,
  // BI-4BCD269B: pregate refused to run because it was not the sole foreground
  // command. Not a verdict about the diff, and retrying the same wrap fails
  // the same way.
  WRAPPED_INVOCATION: 11,
  SOURCE_OBJECTS_MISSING: 12,
  FOREIGN_SCRATCH: 13,
  ABANDONED_OR_UNRECORDED: 7,
  DURABLE_WAIT: 75,
  WAIT_CANCELLED: 81,
  SOURCE_DRIFT: 82,
  DPF2_RESERVATION_TIMEOUT: 84,
  CHILD_SIGNAL_DEATH: 87,
  HOST_CONNECTION_UNAVAILABLE: 88,
  INTERRUPTED: 130,
});

export function sourcePreflightRemedy(code, reason) {
  if (code === GATE_EXIT.SOURCE_OBJECTS_MISSING) {
    if (reason === "lane-store-not-independent") {
      return "Move this lane to an independent lane store before starting another gate";
    }
    return "Restore the missing objects in the independent lane store before starting another gate";
  }
  if (code === GATE_EXIT.FOREIGN_SCRATCH) {
    return "Set DPF_WORKTREE_BASE to a scratch location owned by this lane; leave the foreign workspace untouched";
  }
  return "";
}

// Exit 1 is the ambiguous one: usually a real gate failure, but the same
// infrastructure class also surfaces there when the lease is lost while waiting
// for the host process fence. Text is the only discriminator available.
const INFRA_TEXT = [
  "lease_lost",
  "lease fenced",
  "process fence held",
  "lease authority lost",
];

/**
 * Classify one pregate invocation.
 *
 * `retry` means "re-run the SAME command on the SAME SHA and it may yet reach a
 * verdict". It is deliberately false for states that need an action first —
 * a drifted sandbox and pending evidence are both non-verdicts, but spinning on
 * them just burns the host.
 *
 * @param {{ code: number|null, output?: string }} input
 * @returns {{ kind: string, retry: boolean, verdict: "pass"|"fail"|"none", summary: string, next?: string }}
 */
export function classifyGateExit({ code, output = "" }) {
  // BI-2FFDBE62: spawnSync reports a process that never started as status null.
  // That used to fall through to `gate failed (exit null)`, a product FAIL.
  if (code === null || code === undefined) {
    return {
      kind: "spawn-failed",
      retry: false,
      verdict: "none",
      summary: "pregate did not start (spawn failed; exit null) — infrastructure, not a verdict about the diff",
    };
  }
  const text = String(output);
  switch (code) {
    case GATE_EXIT.PASS:
      return { kind: "pass", retry: false, verdict: "pass", summary: "gate passed" };
    case GATE_EXIT.DURABLE_WAIT:
      return { kind: "queued", retry: true, verdict: "none", summary: "queued behind the shared local-integration-ci lease" };
    case GATE_EXIT.CONTROL_PLANE_STARVATION:
      return { kind: "starved", retry: true, verdict: "none", summary: "lease fenced or control plane starved before the run finished" };
    case GATE_EXIT.CHILD_SIGNAL_DEATH:
      return { kind: "child-signal-death", retry: true, verdict: "none", summary: "the gate's child process was killed — a loaded host, not the diff" };
    case GATE_EXIT.ABANDONED_OR_UNRECORDED:
      return { kind: "did-not-run", retry: true, verdict: "none", summary: "the admission window elapsed without gating — nothing was verified" };
    case GATE_EXIT.SANDBOX_DRIFT:
      return {
        kind: "sandbox-drift", retry: false, verdict: "none",
        summary: "BLOCKED on sandbox drift — a sandbox defect, not build evidence about this diff",
        next: "converge the sandbox, then re-run the gate",
      };
    case GATE_EXIT.EVIDENCE_PENDING:
      return {
        kind: "evidence-pending", retry: false, verdict: "pass",
        summary: "the gate PASSED but evidence recording is pending because the portal is quiescing",
        next: 'pnpm run pregate -- --finalize-evidence --branch <branch> --sha <sha> --worktree <path>',
      };
    case GATE_EXIT.INTERRUPTED:
      return { kind: "interrupted", retry: false, verdict: "none", summary: "interrupted" };
    case GATE_EXIT.DPF2_RESERVATION_TIMEOUT:
      return { kind: "dpf2-reservation", retry: false, verdict: "none",
        summary: "DPF2 quiet-window wait reached its deadline; no gate verdict",
        next: "Resume the gate after DPF2 releases the reservation." };
    case GATE_EXIT.HOST_CONNECTION_UNAVAILABLE:
      return { kind: "host-connection-unavailable", retry: false, verdict: "none",
        summary: "host prerequisites or verified transport unavailable; gate unrun",
        next: "correct the reported host configuration or transport problem, then run the same gate" };
    // BI-D35B85BF: both are final and unrun. Re-running the same command would
    // override a cancellation or test source nobody queued.
    case GATE_EXIT.WAIT_CANCELLED:
      return {
        kind: "cancelled", retry: false, verdict: "none",
        summary: "the queued wait was cancelled, or its lease may not be replaced; nothing ran",
        next: "run pregate again only if the work should still be gated",
      };
    // BI-277ECBDB: the gate refused to claim because no slot's PostgreSQL
    // container can run. Re-running the same command fails the same way.
    case GATE_EXIT.SLOT_SUBSTRATE_UNAVAILABLE:
      return {
        kind: "substrate-unavailable", retry: false, verdict: "none",
        summary: "BLOCKED — slot substrate unavailable: no local-CI slot PostgreSQL container can run, so nothing was claimed",
        next: "read pnpm pregate:status for the container and Docker's refusal; gating again changes nothing until it runs",
      };
    // BI-FCC1DCB2: the candidate does not merge onto origin/main. A verdict
    // about the branch; every retry fails identically until the author merges.
    case GATE_EXIT.MERGE_CONFLICT_WITH_BASE:
      return {
        kind: "merge-conflict-with-base", retry: false, verdict: "fail",
        summary: "the candidate does not merge cleanly onto origin/main — nothing was graded",
        next: "merge origin/main into your branch and resolve the paths pnpm pregate:status names, then gate the new commit",
      };
    case GATE_EXIT.SOURCE_DRIFT:
      return {
        kind: "source-drift", retry: false, verdict: "none",
        summary: "the resumed gate's worktree no longer holds the queued commit; nothing ran",
        next: "commit or restore the work, then run pregate again",
      };
    case GATE_EXIT.SOURCE_OBJECTS_MISSING:
    case GATE_EXIT.FOREIGN_SCRATCH:
      return {
        kind: "source-preflight-blocked", retry: false, verdict: "none",
        summary: "local-CI source preflight stopped before grading",
        next: sourcePreflightRemedy(code),
      };
    case GATE_EXIT.WRAPPED_INVOCATION:
      return {
        kind: "wrapped", retry: false, verdict: "none",
        summary: "pregate stopped because it is not the sole foreground command",
        next: "run pnpm run pregate in the foreground, or use pnpm gate:wait",
      };
    default:
      break;
  }
  if (code === GATE_EXIT.FAILED && INFRA_TEXT.some((m) => text.includes(m))) {
    return {
      kind: "lease-lost", retry: true, verdict: "none",
      summary: "the lease was lost while waiting for the host process fence — infrastructure, not the diff",
    };
  }
  return { kind: "failed", retry: false, verdict: "fail", summary: `gate failed (exit ${code})` };
}
