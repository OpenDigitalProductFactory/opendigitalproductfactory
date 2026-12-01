// apps/web/lib/self-upgrade/cooldown.ts
//
// Backoff after a self-upgrade drain DEFERS or FAILS. Without it, a deferred run
// (active operator/dev session blocked the drain) or a failed swap (e.g. the
// promoter image is missing) re-enters the quiescence drain within seconds — the
// portal cycles draining↔normal every few minutes and refuses new work. A
// settled pre-dispatch deadline refusal is different: a fresh, longer operator
// confirmation can correct that blocker once without reopening automatic retry.
//
// Operator `force` / `dryRun` bypass the cooldown (the operator is asking now).
// A successful swap clears it.
//
// Sibling to last-check.ts (the checkIntervalHours throttle): that gate only
// governs the SCHEDULED poll cadence; this one governs re-attempts after a
// non-success terminal outcome and applies to every trigger source.

import { prisma } from "@dpf/db";
import { currentUpgradeConfirmationMatches } from "./ready-to-swap-window";

const COOLDOWN_CONFIG_KEY = "self_upgrade.cooldownUntil";
export const PRE_SWAP_DEADLINE_REASON = "maintenance-window-too-short-before-swap";

type PreSwapDeadline = { runId: string; quiescenceRunId: string };

function readUntil(value: unknown): Date | null {
  const until = (value as { until?: string } | null)?.until;
  if (typeof until !== "string") return null;
  const deadline = new Date(until);
  return Number.isNaN(+deadline) ? null : deadline;
}

/** Default backoff window (minutes) after a deferred/failed drain. */
export const DEFAULT_COOLDOWN_MINUTES = 30;

/**
 * True when `now` is before the recorded cooldown deadline. Pure +
 * deterministic so the orchestrator gate is unit-testable without IO.
 */
export function isInCooldown(cooldownUntil: Date | null, now: Date): boolean {
  if (!cooldownUntil) return false;
  return now.getTime() < cooldownUntil.getTime();
}

/** The active cooldown deadline, or null if none recorded / malformed. */
export async function getCooldownUntil(): Promise<Date | null> {
  const row = await prisma.platformConfig.findUnique({
    where: { key: COOLDOWN_CONFIG_KEY },
  });
  return readUntil(row?.value);
}

/** Spend only the backoff exception, not approval to drain or swap. The
 * worker already owns this persisted request and still runs every other gate. */
export async function claimConfirmedDeadlineRetry(runId: string, now: Date): Promise<boolean> {
  const row = await prisma.platformConfig.findUnique({ where: { key: COOLDOWN_CONFIG_KEY } });
  const value = row?.value;
  if (!value || typeof value !== "object" || Array.isArray(value) || !isInCooldown(readUntil(value), now)) return false;
  const prior = value.preSwapDeadline;
  if (!prior || typeof prior !== "object" || Array.isArray(prior)
    || typeof prior.runId !== "string" || typeof prior.quiescenceRunId !== "string" || value.retryRunId) return false;

  const [request, predecessor, drain] = await Promise.all([
    prisma.selfUpgradeRun.findUnique({ where: { runId } }),
    prisma.selfUpgradeRun.findUnique({ where: { runId: prior.runId } }),
    prisma.quiescenceRun.findUnique({ where: { runId: prior.quiescenceRunId } }),
  ]);
  if (!request || request.status !== "running" || !request.trigger.startsWith("manual:")
    || (request.dispatchStatus !== "dispatching" && request.dispatchStatus !== "dispatched")
    || request.dryRun || request.requestedForce || request.routine
    || request.confirmedReadyToSwapMaxMs == null || !currentUpgradeConfirmationMatches(request.confirmedReadyToSwapMaxMs)
    || !request.targetSha || !request.targetTag) return false;
  if (predecessor?.status !== "failed" || predecessor.reason !== PRE_SWAP_DEADLINE_REASON || !predecessor.completedAt
    || request.createdAt <= predecessor.completedAt
    || request.targetSha !== predecessor.targetSha || request.targetTag !== predecessor.targetTag) return false;
  if (drain?.trigger !== "self-upgrade" || drain.triggerRefId !== predecessor.runId
    || drain.status !== "failed" || !drain.completedAt || request.createdAt <= drain.completedAt
    || drain.swapStartedAt || drain.swapCompletedAt || drain.abortRequestedAt
    || drain.readyToSwapBudgetMs == null || request.confirmedReadyToSwapMaxMs <= drain.readyToSwapBudgetMs) return false;

  const { getQuiescenceConfig, invalidateQuiescenceCache } = await import("./quiescence");
  invalidateQuiescenceCache();
  const admission = await getQuiescenceConfig();
  if (admission.level !== "normal" || admission.runId !== null) return false;

  // Keep the deadline intact for the rest of the fleet. A concurrent writer
  // or a new failure replacing the cooldown cannot spend this stale read.
  const claimed = await prisma.platformConfig.updateMany({
    where: { key: COOLDOWN_CONFIG_KEY, value: { equals: value } },
    data: { value: { ...value, retryRunId: runId } },
  });
  return claimed.count === 1;
}

/**
 * Record a cooldown deadline `minutes` after `now`. A non-positive `minutes`
 * falls back to {@link DEFAULT_COOLDOWN_MINUTES} so a misconfigured zero can
 * never disable the backoff and reopen the tight re-drain loop.
 */
export async function recordCooldown(now: Date, minutes: number, preSwapDeadline?: PreSwapDeadline): Promise<void> {
  const span = minutes > 0 ? minutes : DEFAULT_COOLDOWN_MINUTES;
  const until = new Date(now.getTime() + span * 60 * 1000).toISOString();
  const value = { until, recordedAt: now.toISOString(), ...(preSwapDeadline ? { preSwapDeadline } : {}) };
  await prisma.platformConfig.upsert({
    where: { key: COOLDOWN_CONFIG_KEY },
    update: { value },
    create: { key: COOLDOWN_CONFIG_KEY, value },
  });
}

/** Clear any recorded cooldown (e.g. after a successful swap). */
export async function clearCooldown(): Promise<void> {
  await prisma.platformConfig.deleteMany({ where: { key: COOLDOWN_CONFIG_KEY } });
}
