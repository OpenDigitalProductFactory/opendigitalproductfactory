/**
 * Heartbeat substrate for BI-4ab6be39 (stall detection).
 *
 * Three exports:
 *   - heartbeat(taskRunId): cooperative write of lastHeartbeatAt by long-running
 *     loops. Returns false if the row is no longer in "working" — caller can
 *     treat that as cooperative cancellation.
 *   - markTaskRunWorking(taskRunId): canonical sanctioned entry point for new
 *     code to transition a TaskRun into the working state. Sets lastHeartbeatAt
 *     atomically so the watchdog's "never_started" branch doesn't false-positive
 *     on the gap between transition and first work.
 *   - withHeartbeatTicker(taskRunId, fn): wrapper for opaque long calls that
 *     have no natural emission boundary. Runs fn while emitting heartbeats at
 *     (resolved heartbeatTimeoutSeconds / 3) cadence so three ticks fit inside
 *     a timeout window (one missed = jitter, two missed = suspicious, three
 *     missed trips the watchdog).
 *
 * See docs/superpowers/specs/2026-05-19-build-studio-stall-detection.md §5.6, §6.1.
 */
import { prisma, type Prisma } from "@dpf/db";
import { TASK_LIVE_STATES } from "@/lib/tak/task-states";
import { observeHostClock } from "@/lib/shared/host-suspension";
import { resolveThresholdForTaskRun } from "./threshold-lookup";

export async function heartbeat(taskRunId: string): Promise<boolean> {
  // Best-effort. The heartbeat is observability plumbing — a transient DB
  // hiccup or an incomplete test mock must not crash the long-running loop
  // that called us. Failure is logged and surfaces as "alive=true" so the
  // caller doesn't treat it as a cooperative-cancel signal.
  //
  // Filter accepts both "working" (canonical A2A) and "active" (legacy
  // value still written by deliberation-run.ts and a couple of paths that
  // haven't been migrated). The watchdog uses the same dual-state filter.
  // BI-4FDE4050: a beat is the instant the stale checks measure from, so
  // record the clock relationship here to place any later suspension exactly.
  observeHostClock();
  try {
    const result = await prisma.taskRun.updateMany({
      where: { taskRunId, status: { in: [...TASK_LIVE_STATES] } },
      data: { lastHeartbeatAt: new Date() },
    });
    return result.count > 0;
  } catch (err) {
    // Pass taskRunId as a separate console arg (not interpolated into the
    // format string) to satisfy CodeQL's externally-controlled-format-string
    // rule. console APIs treat the first arg as a format string in some
    // runtimes; keeping it a literal avoids the warning.
    console.warn("[heartbeat] write failed for %s: %s",
      JSON.stringify(taskRunId),
      err instanceof Error ? JSON.stringify(err.message) : JSON.stringify(String(err)));
    return true;
  }
}

/**
 * States a TaskRun can be moved INTO `working` from. Anything else is terminal
 * or parked and stays where it is: a completed run must never be resurrected
 * by a late worker that did not know it was already settled (BI-D208E70C — the
 * async deliberation runner re-marked runs the orchestrator had completed,
 * and 295 of them ended up "stalled" on the live install).
 */
export const TASK_RUN_WORKING_ENTRY_STATES = [
  "submitted",
  "queued",
  "running",
  "active",
  "working",
  "input-required",
  "auth-required",
] as const;

/**
 * Returns whether the row transitioned (or was already working). A false
 * result means the run is terminal or parked and the caller must not treat
 * itself as its owner.
 */
export async function markTaskRunWorking(taskRunId: string): Promise<boolean> {
  const result = await prisma.taskRun.updateMany({
    where: { taskRunId, status: { in: [...TASK_RUN_WORKING_ENTRY_STATES] } },
    data: { status: "working", lastHeartbeatAt: new Date() },
  });
  return result.count > 0;
}

/**
 * Reserve one exact TaskRun generation for work. The compare-and-set
 * and first heartbeat share one write so the watchdog can never observe a new
 * working state without liveness evidence.
 *
 * By default the write restarts startedAt, so the watchdog's wall-clock cap
 * (totalPhaseTimeoutSeconds) bounds this generation rather than the life of
 * the TaskRun. A generation resumed after a capacity wait, an operator retry or
 * a restart otherwise inherits the original submission time. It is then
 * "stalled" for total_timeout on the next watchdog tick, heartbeat() stops
 * matching it, and its still-running worker loses its fence (BI-79141B50).
 * Operator retry already gives its successor run startedAt = now
 * (taskrun-recovery.ts); this gives an in-place generation the same window.
 * A proof-gated continuation with a fixed original wall-clock budget must
 * instead preserve its start while renewing liveness.
 */
export async function reserveTaskRunGenerationWorking(input: {
  taskRunId: string;
  expectedStatus: string;
  updatedAt: Date;
  progressPayload: Prisma.InputJsonValue;
  preserveStartedAt?: true;
}, db: Pick<Prisma.TransactionClient, "taskRun"> = prisma): Promise<boolean> {
  const now = new Date();
  const result = await db.taskRun.updateMany({
    where: {
      taskRunId: input.taskRunId,
      status: input.expectedStatus,
      updatedAt: input.updatedAt,
    },
    data: {
      status: "working",
      ...(input.preserveStartedAt ? {} : { startedAt: now }),
      lastHeartbeatAt: now,
      completedAt: null,
      progressPayload: input.progressPayload,
    },
  });
  return result.count === 1;
}

export async function reserveSubmittedTaskRunWorking(input: {
  taskRunId: string;
  updatedAt: Date;
  progressPayload: Prisma.InputJsonValue;
}): Promise<boolean> {
  return reserveTaskRunGenerationWorking({
    ...input,
    expectedStatus: "submitted",
  });
}

export async function withHeartbeatTicker<T>(
  taskRunId: string,
  fn: () => Promise<T>,
  _intervalMsForTests?: number,
): Promise<T> {
  // Best-effort threshold lookup — same resilience contract as heartbeat().
  // A transient DB hiccup or incomplete test mock must not crash the
  // long-running loop this wraps. Fall back to a safe default (60s tick)
  // so the wrapper still emits heartbeats even when the lookup fails.
  let intervalMs = _intervalMsForTests ?? 60_000;
  if (_intervalMsForTests === undefined) {
    try {
      const threshold = await resolveThresholdForTaskRun(taskRunId);
      intervalMs = Math.floor(threshold.heartbeatTimeoutSeconds * 1000 / 3);
    } catch (err) {
      console.warn(
        "[withHeartbeatTicker] threshold lookup failed for %s using 60s default — %s",
        JSON.stringify(taskRunId),
        err instanceof Error ? JSON.stringify(err.message) : JSON.stringify(String(err)),
      );
    }
  }
  const handle = setInterval(() => {
    void heartbeat(taskRunId);
  }, intervalMs);
  try {
    return await fn();
  } finally {
    clearInterval(handle);
  }
}
