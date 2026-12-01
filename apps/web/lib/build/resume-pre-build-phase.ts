// apps/web/lib/build/resume-pre-build-phase.ts
//
// Auto-resume a Build Studio build that was stranded in a NON-terminal
// pre-build phase (ideate / plan / review) by a restart or a self-upgrade swap
// (BI-9257CF19).
//
// Background:
//   resumeStrandedBuildsOnBoot (apps/web/instrumentation.ts) re-dispatches builds
//   stranded in the `build` phase via the buildExecState step-machine. The
//   pre-build phases are dispatch-driven (fire-and-forget) with no step-machine,
//   so a swap that kills the in-flight dispatch used to leave them flagged-for-
//   operator and otherwise stuck forever ("Stranded in plan phase after a
//   restart/swap"). This module re-fires the CANONICAL generator/reviewer for
//   each pre-build phase so the build resumes automatically — the resume-after
//   half of the self-upgrade quiescence/resume contract.
//
// Idempotency + safety:
//   - The caller only invokes this for builds whose `updatedAt` is older than a
//     staleness cutoff, so a legitimately in-flight build on a still-running
//     portal is never touched.
//   - Each underlying dispatcher carries its own idempotency guard
//     (dispatchIdeateForApprovedBuild skips when a designDoc exists;
//     dispatchPlanForApprovedBuild skips when a buildPlan exists). When the
//     artifact already exists we re-run the phase's REVIEW instead, which is the
//     step that actually advances the phase — and which now reflects current
//     reviewer logic (e.g. the #1976/#1998 chore test-first lenience), so a
//     review that failed pre-fix can pass on resume.
//   - Never throws; returns a structured outcome for BuildActivity logging.
//   - Decompose-gate park (BI-BD4F2D0D): an ideate build whose design PASSED
//     review but is sized `decompose-required` with no override is parked at the
//     Phase-4b decomposition gate, not stranded. The resume path detects this
//     and refuses to re-dispatch ideate / re-run reviewDesignDoc (both just
//     re-fire the gate and loop, burning cloud AI spend). It instead proposes
//     decomposition candidates ONCE so the operator can approve_decomposition or
//     record_decomposition_override, then parks. See isParkedAtDecomposeGate.
//
// There is no session on boot, so the caller passes the build's createdById as
// the actor for the dispatch/review calls.

import { prisma } from "@dpf/db";
import {
  isHappyPathIntakeReady,
  normalizeHappyPathState,
} from "@/lib/feature-build-types";
import { closeOpenBuildPhaseRunsForTerminalBuild } from "@/lib/build/close-terminal-phase-runs";
import { isActiveBuild } from "@/lib/build/wip-cap";

export type ResumePreBuildOutcome =
  | { kind: "resumed"; phase: string; via: string; detail: string }
  /** `quiet`: nothing changed since the last identical refusal; write no activity (BI-6F2872FC). */
  | { kind: "skipped"; phase: string; reason: string; quiet?: boolean }
  | { kind: "failed"; phase: string; error: string };

/**
 * Age-out cap for a build stranded in a NON-terminal PRE-BUILD phase
 * (ideate/plan/review). A build created this long ago that is STILL in a
 * pre-build phase has failed to progress for a week — these phases resolve in
 * minutes-to-hours, not days — so it is aged out to `abandoned` instead of
 * being auto-resumed forever (BI-A009313E). Override with
 * BUILD_STRANDED_ABANDON_MS.
 *
 * Keyed on `createdAt`, NOT `updatedAt` or a TaskRun heartbeat: auto-resume
 * itself writes BuildActivity (and can bump updatedAt / mint fresh heartbeats),
 * so an updatedAt/heartbeat signal is defeated by the very loop we are trying to
 * break — it is exactly why the quiescence dead-phase reaper cannot clear these
 * (they always look "alive"). `createdAt` never moves, so the cap is immune to
 * resume re-heartbeating.
 *
 * Default 7 days: a full week survives the operator being away plus the weekly
 * rate-limit reset (see feedback: idle-is-not-abandoned), so genuinely
 * operator-paused work — e.g. a build correctly parked awaiting a decomposition
 * decision — is never abandoned prematurely. Abandonment is reversible:
 * re-promote the backlog item to retry.
 */
export const STRANDED_ABANDON_MS =
  Number(process.env.BUILD_STRANDED_ABANDON_MS) || 7 * 24 * 60 * 60 * 1000;

/**
 * Pre-build phases that have a canonical generator/reviewer resume path but no
 * `build`-phase step-machine. These are the phases the age-out cap governs; the
 * `build` phase keeps its proven step-machine resume and is intentionally NOT
 * aged out here.
 */
export const RESUMABLE_PRE_BUILD_PHASES = ["ideate", "plan", "review"] as const;

function isResumablePreBuildPhase(phase: string): boolean {
  return (RESUMABLE_PRE_BUILD_PHASES as readonly string[]).includes(phase);
}

/**
 * Non-terminal phases the age-out reaper may retire to `abandoned`: the pre-build
 * phases PLUS `build`. A build stranded in `build` with a null/absent
 * buildExecState has no working step-machine and is not covered by any other
 * reaper, so the cap must reach it too or it orphans forever (BI-B036209D).
 */
const ABANDONABLE_STRANDED_PHASES: readonly string[] = [
  ...RESUMABLE_PRE_BUILD_PHASES,
  "build",
];

function isAbandonableStrandedPhase(phase: string): boolean {
  return ABANDONABLE_STRANDED_PHASES.includes(phase);
}

/**
 * Pure decision: has a pre-build strand outlived the resume cap and should be
 * aged out to `abandoned` instead of resumed again? No DB; unit-tested.
 *
 * Abandonable only when the build is in a resumable pre-build phase
 * (ideate/plan/review — NOT `build`, which resumes via its step-machine), is not
 * an epic-decomposed child (those are coordinated by the parent epic, not reaped
 * here), and was created longer ago than the threshold.
 */
export function isStrandedPreBuildAbandonable(args: {
  phase: string;
  createdAt: Date;
  parentEpicId: string | null;
  now: Date;
  thresholdMs: number;
}): boolean {
  const { phase, createdAt, parentEpicId, now, thresholdMs } = args;
  if (parentEpicId) return false;
  if (!isResumablePreBuildPhase(phase)) return false;
  return now.getTime() - createdAt.getTime() > thresholdMs;
}

/**
 * DB helper: age a stranded pre-build build out to `abandoned` so it leaves the
 * resume candidate set for good — stopping the per-swap re-churn — and its open
 * BuildPhaseRun is closed by quiescence's reconcileTerminalBuildPhaseRuns.
 *
 * Transactional + idempotent: re-checks under the row so a build that just came
 * alive (advanced past the pre-build phase, or was abandoned by a concurrent
 * sweep) between scan and write is left untouched. Returns true iff it abandoned
 * the row. Never throws (best-effort maintenance).
 */
export async function abandonStrandedPreBuild(params: {
  buildId: string;
  phase: string;
  ageMs: number;
  now?: Date;
}): Promise<boolean> {
  const { buildId, phase, ageMs } = params;
  const now = params.now ?? new Date();
  const days = Math.max(1, Math.round(ageMs / 86_400_000));
  try {
    return await prisma.$transaction(async (tx) => {
      const fresh = await tx.featureBuild.findUnique({
        where: { buildId },
        select: { phase: true, abandonedAt: true, waitingOnOwnerSince: true },
      });
      // Already terminal/abandoned, or advanced out of an abandonable strand
      // phase (pre-build or `build`) since the scan — nothing to do. A build
      // parked on an owner answer is waiting, not stranded (BI-B6894001).
      if (!fresh || !isActiveBuild(fresh) || !isAbandonableStrandedPhase(fresh.phase)) {
        return false;
      }
      await tx.featureBuild.update({
        where: { buildId },
        data: {
          phase: "abandoned",
          abandonedAt: now,
          abandonReason:
            `Auto-aged-out: stranded in ${phase} phase for >${days}d with no progress. ` +
            `Capped the perpetual build-resume loop — each portal swap re-resumed it, ` +
            `re-stranding it on the next upgrade (BI-A009313E). Re-promote the backlog item to retry.`,
        },
      });
      await closeOpenBuildPhaseRunsForTerminalBuild(buildId, { db: tx, now });
      await tx.buildActivity.create({
        data: {
          buildId,
          tool: "resumeStrandedBuildsOnBoot",
          summary:
            `Aged out stranded ${phase} build to abandoned (>${days}d old, no progress) — ` +
            `capped the auto-resume loop (BI-A009313E). Re-promote the backlog item to retry.`,
        },
      });
      return true;
    });
  } catch (err) {
    console.warn(`[build-resume] failed to age out stranded build ${buildId}:`, err);
    return false;
  }
}

function hasPlanTasks(buildPlan: unknown): boolean {
  const plan = buildPlan as { tasks?: unknown[] } | null;
  return Array.isArray(plan?.tasks) && plan!.tasks!.length > 0;
}

/** The plan→build gate's wording for a missing research receipt (RESEARCH_REQUIRED). */
export function isResearchReceiptGateBlock(reason: string): boolean {
  return /research behind this design has not been recorded|RESEARCH_REQUIRED/i.test(reason);
}

function hasDesignDoc(designDoc: unknown): boolean {
  return designDoc != null && typeof designDoc === "object" && Object.keys(designDoc as object).length > 0;
}

// ── Review-incomplete backoff (BI-96885B6B) ──────────────────────────────────
//
// A design review that could not be COMPLETED (no reviewer responded — the
// pinned provider was rate-limited, the local model hit its output cap, …)
// says nothing about the design. The fix loop already knows this and leaves the
// build recoverable instead of regenerating (BI-D33F968A). But the periodic
// resume sweep runs every 30 minutes, sees `decision: "fail"` and re-enters the
// loop, which re-runs the reviewer twice more: three model calls per review,
// nine per tick, forever. Live repro FB-FCAC756D: round 167, 170 reviewDesignDoc
// calls in 2.5 days, the local model runner pegged the whole time, and nothing
// between ticks ever changed.
//
// So a review-incomplete strand backs off exponentially. The streak is DERIVED
// from the build's own activity trail (the fix loop's "No reviewer could
// complete" line), not from a new column: the trail is exactly what the loop
// writes, so it cannot drift from what actually happened, and — like the
// age-out cap — it is immune to the resume churn touching `updatedAt`.
//
// 30m → 1h → 2h → 4h → 6h (cap). The 7-day age-out still terminates the strand;
// this only stops it burning inference in between. A completed verdict (pass or
// a real fail) breaks the streak, so a provider that recovers is used at once.

/** Base delay: one resume tick. Doubles per consecutive incomplete outcome. */
export const REVIEW_INCOMPLETE_BACKOFF_BASE_MS = 30 * 60 * 1000;
/** Ceiling so a long provider outage still gets probed a few times a day. */
export const REVIEW_INCOMPLETE_BACKOFF_MAX_MS = 6 * 60 * 60 * 1000;

/** The fix loop's terminal line for an outcome it could not complete (ideate-on-approval.ts). */
const REVIEW_INCOMPLETE_ACTIVITY_RE = /^No reviewer could complete a design review/;
/** The fix loop's intermediate retry line — part of the same attempt, not a new outcome. */
const REVIEW_INCOMPLETE_RETRY_RE = /^Design review could not be completed — re-reviewing/;

// ─── Unchanged plan→build refusals (BI-6F2872FC) ─────────────────────────────
//
// A build whose plan review passed is re-run through plan→build on every
// 10-minute resume tick. When initiative readiness refuses it, nothing about
// the refusal changes until a receipt, baseline, coverage or evidence row lands
// on the item, or the platform itself changes (a deploy restarts this
// process). On the live install 113 such builds wrote ~460k activity rows in a
// month, each tick re-running the full readiness projection for an identical
// verdict. An identical refusal with no new input backs off: 10m → 20m → … →
// 6h, and any new input or a restart makes the next tick due at once.

export const UNCHANGED_REFUSAL_BACKOFF_BASE_MS = 10 * 60 * 1000;
export const UNCHANGED_REFUSAL_BACKOFF_MAX_MS = 6 * 60 * 60 * 1000;
const PROCESS_STARTED_AT = new Date();

/** Count the newest run of identical `phase:gate-blocked` refusals. Rows newest-first. */
export function countUnchangedRefusalStreak(
  rows: ReadonlyArray<{ summary: string | null; createdAt: Date }>,
): { streak: number; lastAt: Date | null } {
  const first = rows[0];
  if (!first?.summary) return { streak: 0, lastAt: null };
  let streak = 0;
  for (const row of rows) {
    if (row.summary !== first.summary) break;
    streak += 1;
  }
  return { streak, lastAt: first.createdAt };
}

/** Pure: is a re-run due? Any input newer than the last refusal makes it due. */
export function unchangedRefusalBackoff(args: {
  streak: number;
  lastAt: Date | null;
  inputsChangedAt: Date | null;
  now: Date;
}): { due: true } | { due: false; nextAt: Date; waitMs: number } {
  const { streak, lastAt, inputsChangedAt, now } = args;
  if (streak <= 0 || !lastAt) return { due: true };
  if (inputsChangedAt && inputsChangedAt.getTime() >= lastAt.getTime()) return { due: true };
  const delayMs = Math.min(UNCHANGED_REFUSAL_BACKOFF_MAX_MS, UNCHANGED_REFUSAL_BACKOFF_BASE_MS * 2 ** (streak - 1));
  const nextAt = new Date(lastAt.getTime() + delayMs);
  if (now.getTime() >= nextAt.getTime()) return { due: true };
  return { due: false, nextAt, waitMs: nextAt.getTime() - now.getTime() };
}

/** The receipt-bearing activity kinds a readiness verdict can change on. */
const READINESS_INPUT_KINDS = [
  "initiative_gate_receipt", "initiative_scope_baseline", "plan_backlog_coverage",
  "initiative_objective_mapping", "evidence", "dependency_disposition",
] as const;

async function unchangedRefusalHold(buildId: string, originatorRowId: string | null) {
  const [refusals, input] = await Promise.all([
    prisma.buildActivity.findMany({
      where: { buildId, tool: "phase:gate-blocked" },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: { summary: true, createdAt: true },
    }),
    originatorRowId
      ? prisma.backlogItemActivity.findFirst({
          where: { backlogItemId: originatorRowId, kind: { in: [...READINESS_INPUT_KINDS] } },
          orderBy: { recordedAt: "desc" },
          select: { recordedAt: true },
        })
      : Promise.resolve(null),
  ]);
  const { streak, lastAt } = countUnchangedRefusalStreak(refusals);
  const inputsChangedAt = [input?.recordedAt ?? null, PROCESS_STARTED_AT]
    .filter((at): at is Date => at instanceof Date)
    .reduce<Date | null>((latest, at) => (!latest || at > latest ? at : latest), null);
  return { streak, ...unchangedRefusalBackoff({ streak, lastAt, inputsChangedAt, now: new Date() }) };
}

export type ReviewIncompleteStreak = { streak: number; lastAt: Date | null };

/**
 * Pure decision: given how many consecutive resume attempts ended review-incomplete
 * and when the last one ended, is the next attempt due yet? Returns the
 * next-eligible instant when it is not. No DB; unit-tested.
 */
export function reviewIncompleteBackoff(args: {
  streak: number;
  lastAt: Date | null;
  now: Date;
  baseMs?: number;
  maxMs?: number;
}): { due: true } | { due: false; nextAt: Date; waitMs: number } {
  const { streak, lastAt, now } = args;
  const baseMs = args.baseMs ?? REVIEW_INCOMPLETE_BACKOFF_BASE_MS;
  const maxMs = args.maxMs ?? REVIEW_INCOMPLETE_BACKOFF_MAX_MS;
  if (streak <= 0 || !lastAt) return { due: true };
  const delayMs = Math.min(maxMs, baseMs * 2 ** (streak - 1));
  const nextAt = new Date(lastAt.getTime() + delayMs);
  if (now.getTime() >= nextAt.getTime()) return { due: true };
  return { due: false, nextAt, waitMs: nextAt.getTime() - now.getTime() };
}

/**
 * Walk the build's design-fix-loop trail newest-first and count consecutive
 * review-incomplete outcomes. Intermediate retry lines belong to the attempt
 * that produced them; any other fix-loop line (a regeneration, a pass, an
 * escalation) ends the streak. Pure over the rows; unit-tested.
 */
export function countReviewIncompleteStreak(
  rows: ReadonlyArray<{ summary: string | null; createdAt: Date }>,
): ReviewIncompleteStreak {
  let streak = 0;
  let lastAt: Date | null = null;
  for (const row of rows) {
    const summary = row.summary ?? "";
    if (REVIEW_INCOMPLETE_ACTIVITY_RE.test(summary)) {
      streak += 1;
      if (!lastAt) lastAt = row.createdAt;
      continue;
    }
    if (REVIEW_INCOMPLETE_RETRY_RE.test(summary)) continue;
    break;
  }
  return { streak, lastAt };
}

/** reviewBuildPlan's own line for a review no reviewer could complete (review-history.ts). */
const PLAN_REVIEW_INCOMPLETE_RE = /^Plan review: fail\. Review incomplete:/;

/**
 * Count the newest run of incomplete plan reviews in reviewBuildPlan's trail
 * (newest first). Any other review outcome ends the streak. Pure; unit-tested.
 */
export function countPlanReviewIncompleteStreak(
  rows: ReadonlyArray<{ summary: string | null; createdAt: Date }>,
): ReviewIncompleteStreak {
  let streak = 0;
  let lastAt: Date | null = null;
  for (const row of rows) {
    if (!PLAN_REVIEW_INCOMPLETE_RE.test(row.summary ?? "")) break;
    streak += 1;
    lastAt ??= row.createdAt;
  }
  return { streak, lastAt };
}

async function readPlanReviewIncompleteStreak(buildId: string): Promise<ReviewIncompleteStreak> {
  const rows = await prisma.buildActivity.findMany({
    where: { buildId, tool: "reviewBuildPlan" },
    orderBy: { createdAt: "desc" },
    take: 60,
    select: { summary: true, createdAt: true },
  });
  return countPlanReviewIncompleteStreak(rows);
}

async function readReviewIncompleteStreak(buildId: string): Promise<ReviewIncompleteStreak> {
  const rows = await prisma.buildActivity.findMany({
    where: { buildId, tool: "design_fix_loop" },
    orderBy: { createdAt: "desc" },
    take: 60,
    select: { summary: true, createdAt: true },
  });
  return countReviewIncompleteStreak(rows);
}

function formatWait(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

/** Subset of the persisted designReview JSON the decompose-gate guard reads. */
type DesignReviewForGate = {
  decision?: string;
  sizeAssessment?: { decision?: string } | null;
  decompositionOverride?: unknown;
  decompositionCandidates?: { latest?: unknown } | null;
} | null;

/**
 * True when a build's persisted designReview shows it is parked at the Phase-4b
 * `decompose-required` gate: the design PASSED review, the deterministic size
 * assessment is `decompose-required`, and no operator override was recorded.
 * This mirrors the exact gate condition in reviewDesignDoc
 * (apps/web/lib/mcp-tools.ts — `decomposeDecision === "decompose-required" &&
 * !hasOverride`) so the resume path and the gate agree on what "parked" means.
 *
 * Such a build is NOT stranded — it is waiting on a human (`approve_decomposition`
 * or `record_decomposition_override`). Re-dispatching ideate (≈847s of cloud
 * ChatGPT/Codex spend) or re-running reviewDesignDoc on it just regenerates /
 * re-reviews an already-passed design and re-computes the same verdict, re-firing
 * the gate and looping forever (FB-7930340F burned real AI quota this way for
 * ~2 days). Only `decompose-required` blocks the gate; `decompose-recommended`
 * advances to Plan on review, so it is intentionally NOT treated as parked here.
 */
function isParkedAtDecomposeGate(dr: DesignReviewForGate): boolean {
  return (
    dr?.decision === "pass" &&
    dr?.sizeAssessment?.decision === "decompose-required" &&
    dr?.decompositionOverride == null
  );
}

/** True when decomposition candidates have already been proposed for this build. */
function hasDecompositionCandidates(dr: DesignReviewForGate): boolean {
  const latest = dr?.decompositionCandidates?.latest;
  return Array.isArray(latest) && latest.length > 0;
}

/**
 * Re-fire the canonical generator/reviewer for a build stranded in a pre-build
 * phase. Fire-and-forget friendly: awaits internally but never throws.
 *
 * @param buildId  FB-* semantic build id
 * @param phase    the stranded phase — one of ideate | plan | review
 * @param userId   actor for the dispatch/review (build.createdById on boot)
 */
export async function resumePreBuildPhase(params: {
  buildId: string;
  phase: string;
  userId: string;
}): Promise<ResumePreBuildOutcome> {
  const { buildId, phase, userId } = params;

  try {
    if (phase === "review") {
      const { reconcileReviewBuildWorkroomShape } = await import("@/lib/build/heal-build-workroom-shape");
      const shape = await reconcileReviewBuildWorkroomShape({ buildId });
      if (shape.kind === "held") return { kind: "skipped", phase, reason: shape.detail };
      // Review phase = build-review-verification (UX tests + verification gate).
      // Re-queue it; the queue function persists results and fires the
      // ship-on-review-approval follow-on when it passes.
      const { queueBuildReviewVerification } = await import("@/lib/build-review-verification-trigger");
      await queueBuildReviewVerification(buildId);
      return { kind: "resumed", phase, via: "queueBuildReviewVerification", detail: "re-queued review verification" };
    }

    const build = await prisma.featureBuild.findUnique({
      where: { buildId },
      select: {
        title: true,
        designDoc: true,
        buildPlan: true,
        planReview: true,
        designReview: true,
        plan: true,
        originatingBacklogItemId: true,
        parentEpicId: true,
        // BI-0B7C1A9E: author of record for the child's backfilled design
        // artifact, so the minted revision carries real provenance.
        createdById: true,
        waitingOnOwnerSince: true,
      },
    });
    if (!build) {
      return { kind: "failed", phase, error: "build not found" };
    }
    // Parked on an owner answer (BI-B6894001): resuming would re-run the round
    // that needed the answer. Clearing the park is what resumes it.
    if (build.waitingOnOwnerSince) {
      return { kind: "skipped", phase, reason: "waiting on an owner answer", quiet: true };
    }

    // Self-heal (BI-C60EB507): readiness gates a build by the delivery shape
    // bound to its Workroom; a build with no room (decomposition children) or
    // a room with no workShape claim falls to the unshaped gate table and is
    // refused at plan→build with PLAN_REQUIRED — a committed plan document the
    // automated lane never produces. Attach/bind before any phase work.
    // Idempotent: no-op once a shape is bound or when there is no governed
    // subject. Fixed forward at child-creation time in approve-decomposition.ts.
    // BI-454451F1: runs before the ideate branch, which returns on every path —
    // placed after it, an ideate build's room was never shaped, so the design
    // it passed was gated as unshaped work (FB-9E4AA7F8, room WC-ED7E3226).
    if (build.originatingBacklogItemId) {
      try {
        const { healBuildWorkroomShape } = await import("@/lib/build/heal-build-workroom-shape");
        const shapeHeal = await healBuildWorkroomShape({ buildId, userId });
        if (shapeHeal.healed) {
          return { kind: "resumed", phase, via: "healBuildWorkroomShape", detail: shapeHeal.detail };
        }
      } catch (err) {
        console.warn("[resume-pre-build-phase] workroom shape heal failed:", { buildId }, err);
      }
    }

    if (phase === "ideate") {
      // ── Decompose-gate park guard (BI-BD4F2D0D) ──────────────────────────
      // A build whose design PASSED review but whose deterministic size
      // assessment is `decompose-required` (with no operator override) is NOT
      // stranded — it is correctly parked at the Phase-4b decomposition gate,
      // waiting on a human to call approve_decomposition or
      // record_decomposition_override. Resuming it the normal way re-dispatches
      // ideate (≈847s of cloud spend) when the doc is missing, or re-runs
      // reviewDesignDoc when it is present; either way it regenerates /
      // re-reviews an already-passed design, re-computes the same
      // decompose-required verdict, and re-fires the gate — an infinite
      // resume↔gate-block↔stall loop that burned real ChatGPT/Codex quota for
      // ~2 days on FB-7930340F. Recognize the parked state up front: ensure the
      // operator has candidates to act on (propose ONCE, idempotently), then
      // STOP — never re-run expensive pre-build work for a build whose only
      // blocker is a pending human decision.
      const designReviewForGate = build.designReview as DesignReviewForGate;
      if (isParkedAtDecomposeGate(designReviewForGate)) {
        // Governed-backlog autopilot (BI-C4F828B7): rather than park an
        // auto-promoted build here forever (nobody clicks approve on an
        // unattended install → the daily tee-up keeps minting more), resolve
        // the gate autonomously — the same path reviewDesignDoc now takes. This
        // is what actually drains the parked-ideate backlog: the reviewDesignDoc
        // gate only fires for builds flowing through review, but a build that is
        // ALREADY parked is short-circuited here on every resume and never
        // reaches that gate. Operator-driven / non-governed builds fall through
        // to the original propose-once-and-park behavior below.
        let overriddenMonolithic = false;
        const governedConfig = await prisma.platformDevConfig.findUnique({
          where: { id: "singleton" },
          select: { governedBacklogEnabled: true },
        });
        if (
          governedConfig?.governedBacklogEnabled === true &&
          build.originatingBacklogItemId != null
        ) {
          const { autoResolveDecomposeRequiredGate } = await import(
            "@/lib/build/auto-resolve-decompose-gate"
          );
          const auto = await autoResolveDecomposeRequiredGate({
            build: {
              buildId,
              parentEpicId: build.parentEpicId ?? null,
              originatingBacklogItemId: build.originatingBacklogItemId ?? null,
              designReview: build.designReview,
            },
            userId,
            governedBacklogEnabled: true,
          });
          if (auto.action === "decomposed") {
            return {
              kind: "resumed",
              phase,
              via: "autoResolveDecomposeRequiredGate",
              detail: `auto-decomposed into ${auto.childBuildIds.length} child build(s) under Epic ${auto.epicId}`,
            };
          }
          if (auto.action === "already-decomposed") {
            // Duplicate promotion of a BacklogItem whose decomposition Epic
            // already exists (BI-1D0CA7A0). Re-attempting used to raise a raw
            // P2002 here on EVERY restart/swap. Report it and stop; the pre-build
            // age-out cap retires the duplicate build.
            return {
              kind: "skipped",
              phase,
              reason: `backlog item already decomposed into Epic ${
                auto.existingEpicId ?? "(unknown)"
              } — this build duplicates work its children already carry; not re-attempting decomposition.`,
            };
          }
          if (auto.action === "overridden") {
            // Monolithic override recorded — the gate no longer blocks. Fall
            // through to the normal review re-run below, which now advances
            // ideate -> plan.
            overriddenMonolithic = true;
          }
        }
        if (overriddenMonolithic) {
          // Skip the park block; continue to the design-doc / review-rerun path.
        } else if (hasDecompositionCandidates(designReviewForGate)) {
          return {
            kind: "skipped",
            phase,
            reason:
              "design passed review but size=decompose-required and candidates already exist — parked awaiting approve_decomposition or record_decomposition_override (NOT re-dispatching ideate or re-running review).",
          };
        } else {
          // No candidates yet: generate them ONCE so the operator has something
          // to approve. This is the productive alternative to re-ideating — it
          // never throws (propose_build_decomposition returns a structured
          // ToolResult) and is self-idempotent (the branch above short-circuits
          // next time).
          const { executeTool } = await import("@/lib/mcp-tools");
          const result = await executeTool(
            "propose_build_decomposition",
            { buildId },
            userId,
            { featureBuildId: buildId },
          );
          const detail = result.success
            ? `proposed decomposition candidates for operator approval (${
                typeof result.message === "string" ? result.message.slice(0, 120) : "ok"
              })`
            : `propose_build_decomposition produced no candidates (${String(
                result.error ?? result.message ?? "unknown",
              ).slice(0, 120)}) — left parked for operator`;
          return {
            kind: "skipped",
            phase,
            reason: `design passed review but size=decompose-required — ${detail}; parked awaiting approve_decomposition or override (NOT re-dispatching ideate).`,
          };
        }
      }

      if (!hasDesignDoc(build.designDoc)) {
        // No design doc yet — re-dispatch ideate research to generate it. The
        // dispatcher auto-runs reviewDesignDoc, which advances ideate->plan.
        const { dispatchIdeateForApprovedBuild } = await import("@/lib/build/ideate-on-approval");
        const outcome = await dispatchIdeateForApprovedBuild({ buildId, userId });
        return { kind: "resumed", phase, via: "dispatchIdeateForApprovedBuild", detail: outcome.kind };
      }
      // Design doc exists. If its last review FAILED, run the design-review fix
      // loop — regenerate the designDoc with the reviewer's issues fed back,
      // re-review, escalate after N (the loop escalates kind=fix builds whose
      // "Incomplete fix diagnosis" a regen can't fix). Re-reviewing the same
      // rejected doc just re-fails forever (the live ideate jam). Otherwise
      // re-run the review (current reviewer logic may now pass an older verdict).
      const designReviewFailed =
        (build.designReview as { decision?: string } | null)?.decision === "fail";
      if (designReviewFailed) {
        // BI-96885B6B: an INCOMPLETE review (no reviewer responded) is a provider
        // outcome, not a design verdict. Re-entering the fix loop every tick just
        // re-fires the reviewer against the same outage. Back off exponentially,
        // derived from the trail the loop itself writes; a real verdict resets it.
        const reviewIncomplete =
          (build.designReview as { reviewIncomplete?: boolean } | null)?.reviewIncomplete === true;
        if (reviewIncomplete) {
          const { streak, lastAt } = await readReviewIncompleteStreak(buildId);
          const backoff = reviewIncompleteBackoff({ streak, lastAt, now: new Date() });
          if (!backoff.due) {
            return {
              kind: "skipped",
              phase,
              reason:
                `design review could not be completed ${streak}x in a row (no reviewer responded — provider ` +
                `rate-limited or unavailable; the design is not at fault). Backing off: next retry in ` +
                `${formatWait(backoff.waitMs)} (${backoff.nextAt.toISOString()}). Not re-running reviewDesignDoc.`,
            };
          }
        }
        const { dispatchDesignReviewFixLoop } = await import("@/lib/build/ideate-on-approval");
        const outcome = await dispatchDesignReviewFixLoop({ buildId, userId });
        return { kind: "resumed", phase, via: "dispatchDesignReviewFixLoop", detail: outcome.kind };
      }
      // BI-E212CAE2: when review already PASSed and plan.happyPathState is
      // present but still incomplete, re-running reviewDesignDoc cannot clear a
      // STATIC completeness gate — park for the operator instead of looping
      // (burned cloud quota on FB-A500CCE6). If happyPathState is absent, re-run
      // review so auto-intake can populate epic/backlog/goal/taxonomy once.
      const designPassed =
        (build.designReview as { decision?: string } | null)?.decision === "pass";
      if (designPassed) {
        const planRec = (build as { plan?: unknown }).plan as Record<string, unknown> | null | undefined;
        const rawHps = planRec?.happyPathState;
        if (rawHps != null) {
          const happy = normalizeHappyPathState(rawHps);
          if (!isHappyPathIntakeReady(happy)) {
            return {
              kind: "skipped",
              phase,
              reason:
                "design passed review but intake is incomplete (taxonomy/backlog/epic/goal) — parked for operator (NOT re-running reviewDesignDoc; static gate).",
            };
          }
        }
        // BI-9B2E7154: a passed design blocked only by phase readiness is not
        // stranded, and re-reviewing it cannot clear the refusal. Each re-run
        // fed the reviewers the prior round's issues until the verdict drifted to
        // fail on an unchanged document, and the fix loop escalated and abandoned
        // the build (FB-650326BC: passed at 01:36, re-reviewed every ~30 min,
        // abandoned at 17:06). Ask the gate first; re-review only once it would
        // let the build through, since the review is what advances it.
        const { enforceBuildInitiativeReadiness } = await import("@/lib/build/build-entry-gate");
        const readiness = await enforceBuildInitiativeReadiness({
          buildId,
          target: "plan",
          targetPhase: "plan",
          expectedPhase: "ideate",
        });
        if (!readiness.allowed) {
          return {
            kind: "skipped",
            phase,
            reason: `design passed review; parked on phase readiness (NOT re-running reviewDesignDoc): ${readiness.message}`,
          };
        }
      }
      const { executeTool } = await import("@/lib/mcp-tools");
      const result = await executeTool("reviewDesignDoc", { buildId }, userId, { featureBuildId: buildId });
      return {
        kind: "resumed",
        phase,
        via: "executeTool:reviewDesignDoc",
        detail: typeof result.message === "string" ? result.message.slice(0, 160) : "review complete",
      };
    }

    if (phase === "plan") {
      // Self-heal (BI-FF8ABFCB): a decomposition child is created directly in
      // `plan` with no plan.happyPathState.intake, so it hard-blocks at the
      // plan→build gate ("Intake is incomplete") and churns on every resume.
      // Backfill its intake from the superseded parent build before doing any
      // (expensive) plan work, so it can actually advance. Idempotent: no-op
      // once intake is ready or for non-child builds. Fixed forward at
      // child-creation time in approve-decomposition.ts; this heals the builds
      // created before that fix shipped.
      if (build.parentEpicId != null) {
        try {
          const { healDecompositionChildIntake } = await import(
            "@/lib/build/decomposition-child-intake"
          );
          const healed = await healDecompositionChildIntake({
            child: {
              buildId,
              title: (build as { title?: string }).title ?? "",
              parentEpicId: build.parentEpicId,
              originatingBacklogItemId: build.originatingBacklogItemId ?? null,
              plan: build.plan,
            },
          });
          if (healed) {
            return {
              kind: "resumed",
              phase,
              via: "healDecompositionChildIntake",
              detail: "backfilled decomposition child intake from parent; gate unblocked for next dispatch",
            };
          }
        } catch (err) {
          // Non-fatal — fall through to the normal plan resume path.
          console.warn("[resume-pre-build-phase] child intake heal failed:", { buildId }, err);
        }

        // Self-heal (BI-0B7C1A9E): the same gap, one field over. A child's
        // designDoc lives on the column but never as a BuildArtifactRevision,
        // and initiative readiness reads only the revision — so the child
        // blocks on CANONICAL_DESIGN_REQUIRED forever. Mint the artifact from
        // the design it already carries. Idempotent: no-op once an accepted
        // revision exists. Fixed forward at child-creation time in
        // approve-decomposition.ts; this heals children created before it.
        try {
          const { healDecompositionChildDesignArtifact } = await import(
            "@/lib/build/decomposition-child-design-artifact"
          );
          const healed = await healDecompositionChildDesignArtifact({
            child: {
              buildId,
              parentEpicId: build.parentEpicId,
              designDoc: (build as { designDoc?: unknown }).designDoc ?? null,
              createdById: (build as { createdById?: string | null }).createdById ?? null,
            },
          });
          if (healed) {
            return {
              kind: "resumed",
              phase,
              via: "healDecompositionChildDesignArtifact",
              detail: "minted the child's canonical design artifact; readiness can now resolve it",
            };
          }
        } catch (err) {
          console.warn("[resume-pre-build-phase] child design artifact heal failed:", { buildId }, err);
        }
      }
      // BI-3E57890E: an independent reviewer failed the current design. Revise
      // it from the findings (then re-plan) before plan→build retries a refusal.
      if (build.originatingBacklogItemId) {
        const { reviseDesignFromIndependentReview } = await import("@/lib/build/independent-design-review-revision");
        const revised = await reviseDesignFromIndependentReview({ buildId, userId, originatingBacklogItemId: build.originatingBacklogItemId });
        if (revised) return { ...revised, phase };
      }
      if (!hasPlanTasks(build.buildPlan)) {
        // No plan yet — re-dispatch plan generation. The dispatcher auto-runs
        // reviewBuildPlan, which advances plan->build when the gate is satisfied.
        const { dispatchPlanForApprovedBuild } = await import("@/lib/build/plan-on-approval");
        const outcome = await dispatchPlanForApprovedBuild({ buildId, userId });
        // BI-D95E97B1: a typed routing hold is reported as held, not as progress.
        if (outcome.kind === "routing-blocked") {
          return { kind: "skipped", phase, reason: `plan generation held before any provider call: ${outcome.reason}` };
        }
        return { kind: "resumed", phase, via: "dispatchPlanForApprovedBuild", detail: outcome.kind };
      }
      const planReviewIncomplete = (build.planReview as { reviewIncomplete?: boolean } | null)?.reviewIncomplete === true;
      if (planReviewIncomplete) {
        // BI-8925E227: no reviewer returned a usable verdict — an outage, not a
        // verdict on the plan. Keep the plan (never regenerate it for this), back
        // off on the consecutive incomplete reviews, then re-run the review. A
        // permanent skip left these builds in plan forever.
        const { streak, lastAt } = await readPlanReviewIncompleteStreak(buildId);
        const backoff = reviewIncompleteBackoff({ streak, lastAt, now: new Date() });
        if (!backoff.due) {
          return {
            kind: "skipped",
            phase,
            reason:
              `plan review could not be completed ${streak}x in a row (no reviewer returned a usable verdict; the plan is ` +
              `not at fault). Keeping the plan; next retry in ${formatWait(backoff.waitMs)} (${backoff.nextAt.toISOString()}).`,
          };
        }
        // Due: fall through to the review re-run below — the failed-plan
        // regeneration skips an incomplete review.
      }
      // Plan exists. If its last review FAILED, REGENERATE via the fix loop —
      // re-reviewing the same bad plan just re-fails forever (the live jam: a plan
      // that "points at files that do not exist" stays stuck every resume). The
      // forceRegenerate path bypasses the idempotency guard so #2090's bounded
      // fix loop (with a fresh verified-paths search + escalation) repairs it.
      const planReviewFailed =
        (build.buildPlan != null) &&
        !planReviewIncomplete &&
        (build.planReview as { decision?: string } | null)?.decision === "fail";
      if (planReviewFailed) {
        const { dispatchPlanForApprovedBuild } = await import("@/lib/build/plan-on-approval");
        const outcome = await dispatchPlanForApprovedBuild({ buildId, userId, forceRegenerate: true });
        if (outcome.kind === "routing-blocked") {
          return { kind: "skipped", phase, reason: `plan repair held before any provider call: ${outcome.reason}` };
        }
        return { kind: "resumed", phase, via: "dispatchPlanForApprovedBuild:repair", detail: outcome.kind };
      }
      // Reconciler (BI-05208DE5): a complete plan whose review already PASSED is
      // stranded only because the plan→build transition SIDE-EFFECT failed — the
      // WWMD decision already recommends (the stuck builds carried a cached
      // `recommend`, confidence 0.9). Perform the transition DIRECTLY via the
      // shared executor instead of re-running the expensive reviewBuildPlan, which
      // re-mints a plan-review deliberation that stalls (heartbeats once, watchdog
      // reaps it) and floods every 30 min — the loop that wedged self-upgrade.
      // Epic-decomposed children are exempt from the 7-day age-out, so this direct
      // path (with the executor's bounded-retry + escalation) is the only thing
      // that stops them looping forever. See target #2 / BI-8C44DB49 for the
      // orchestrator stall itself.
      const planReviewPassed =
        (build.planReview as { decision?: string } | null)?.decision === "pass";
      if (planReviewPassed) {
        const hold = await unchangedRefusalHold(buildId, build.originatingBacklogItemId ?? null);
        if (!hold.due) {
          return {
            kind: "skipped",
            phase,
            quiet: true,
            reason: `plan → build refused ${hold.streak}x unchanged; next check ${hold.nextAt.toISOString()}`,
          };
        }
        const { performPlanToBuildTransition } = await import("@/lib/build/plan-to-build-transition");
        const outcome = await performPlanToBuildTransition({ buildId, userId });
        switch (outcome.kind) {
          case "advanced":
            return { kind: "resumed", phase, via: "performPlanToBuildTransition", detail: "advanced plan → build" };
          case "escalated":
            return {
              kind: "skipped",
              phase,
              reason: `plan → build transition failed ${outcome.failures}x — escalated to operator; auto-resume paused for this build (${outcome.reason}).`,
            };
          case "transition-failed":
            return {
              kind: "skipped",
              phase,
              reason: `plan → build transition failed (attempt ${outcome.failures}); will retry next cycle (${outcome.reason}).`,
            };
          case "dependency-unsatisfiable":
            // A dead sibling made this build permanently unrunnable; the
            // transition already abandoned it, so it leaves the resume candidate
            // set for good instead of re-queuing the "Waiting on: …" skip forever
            // (BI-7B6D7661). Report as resumed — a terminal action WAS taken.
            return {
              kind: "resumed",
              phase,
              via: "performPlanToBuildTransition",
              detail: `abandoned — dead upstream dependency (${outcome.deadDependencyBuildIds.join(", ") || "unknown"}): ${outcome.reason}`,
            };
          case "gate-blocked": {
            // The research receipt is written when the design review passes.
            // Every build reviewed while the room refused that write
            // (BI-00588B51: the coworker was not a room member) carries a
            // reviewed design and no receipt, and the gate reports exactly
            // that. Re-attest from the design the reviewer already passed, then
            // try the transition once more; anything else stays a skip.
            if (isResearchReceiptGateBlock(outcome.reason) && hasDesignDoc(build.designDoc)) {
              const { attestIdeateResearch } = await import("@/lib/build/record-ideate-research-receipt");
              const research = await attestIdeateResearch(buildId, build.designDoc, userId, null);
              if (!research.recorded) return { kind: "skipped", phase,
                reason: `Research attestation held; no transition retry: ${research.reason}` };
              const retried = await performPlanToBuildTransition({ buildId, userId });
              if (retried.kind === "advanced") {
                return {
                  kind: "resumed",
                  phase,
                  via: "performPlanToBuildTransition",
                  detail: "re-attested the research receipt from the reviewed design, then advanced plan → build",
                };
              }
              return {
                kind: "skipped",
                phase,
                reason: `plan → build ${retried.kind} after re-attesting research: ${(retried as { reason?: string }).reason ?? retried.kind}`,
              };
            }
            // BI-6F2872FC: a plan generated before tasks named the acceptance
            // criteria they satisfy can never be covered. When only the plan
            // lanes refuse the build, regenerate it once through the normal
            // plan dispatch and review; the reviewed plan is then covered.
            const { decidePlanTraceabilityRegeneration, PLAN_TRACEABILITY_REGENERATION_TOOL } = await import(
              "@/lib/build/plan-traceability-regeneration"
            );
            const regeneration = await decidePlanTraceabilityRegeneration({
              buildId,
              originatorRowId: build.originatingBacklogItemId ?? null,
              buildPlan: build.buildPlan,
            });
            if (regeneration.due) {
              // BI-D95E97B1: claim the one-shot BEFORE dispatch, atomically: the check
              // and insert run under a per-build advisory transaction lock, so two
              // overlapping resumes cannot both claim. Release it only on a proven
              // whole-operation non-dispatch; any other outcome keeps it.
              const claim = await prisma.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan-traceability-regeneration:${buildId}`}, 0))`;
                const held = await tx.buildActivity.findFirst({
                  where: { buildId, tool: PLAN_TRACEABILITY_REGENERATION_TOOL }, select: { id: true },
                });
                if (held) return null;
                return tx.buildActivity.create({ data: {
                  buildId,
                  tool: PLAN_TRACEABILITY_REGENERATION_TOOL,
                  summary: "Regenerating the plan so each task names the acceptance criteria it satisfies; the plan gates for this build's shape require that trace.",
                }, select: { id: true } });
              });
              if (!claim) {
                return { kind: "skipped", phase, reason: "another resume already holds the one plan-traceability regeneration" };
              }
              const { dispatchPlanForApprovedBuild } = await import("@/lib/build/plan-on-approval");
              const regenerated = await dispatchPlanForApprovedBuild({ buildId, userId, forceRegenerate: true });
              if (regenerated.kind === "routing-blocked") {
                const released = await prisma.buildActivity.delete({ where: { id: claim.id } }).then(() => true, (error: unknown) => {
                  console.error("[resume-pre-build-phase] could not release the plan-traceability claim after a proven hold:", { buildId }, error);
                  return false;
                });
                return { kind: "skipped", phase, reason: released
                  ? `plan regeneration held before any provider call: ${regenerated.reason}`
                  : `plan regeneration held before any provider call, and its one-shot claim could not be released (it stays spent until an operator removes activity ${claim.id}): ${regenerated.reason}` };
              }
              return { kind: "resumed", phase, via: "dispatchPlanForApprovedBuild:traceability", detail: regenerated.kind };
            }
            return { kind: "skipped", phase, reason: `plan → build ${outcome.kind}: ${outcome.reason}` };
          }
          case "wwmd-withheld":
            return { kind: "skipped", phase, reason: `plan → build ${outcome.kind}: ${outcome.reason}` };
          case "not-ready":
            // Build advanced out of plan (or vanished) between scan and now.
            return { kind: "skipped", phase, reason: `plan → build not-ready: ${outcome.reason}` };
        }
      }

      // No usable verdict yet — re-run the review (current reviewer logic may now
      // pass an older verdict); it auto-advances plan->build on pass.
      const { executeTool } = await import("@/lib/mcp-tools");
      const result = await executeTool("reviewBuildPlan", { buildId }, userId, { featureBuildId: buildId });
      return {
        kind: "resumed",
        phase,
        via: "executeTool:reviewBuildPlan",
        detail: typeof result.message === "string" ? result.message.slice(0, 160) : "review complete",
      };
    }

    return { kind: "skipped", phase, reason: `phase ${phase} is not a resumable pre-build phase` };
  } catch (err) {
    return {
      kind: "failed",
      phase,
      error: String(err instanceof Error ? err.message : err).slice(0, 240),
    };
  }
}
