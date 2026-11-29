/**
 * Run records for platform jobs (BI-DDA6E7A3, AC-PR-5).
 *
 * The jobs facade wraps every registered handler with `withRunRecord`, so every
 * job leaves one JobRun row per triggering event saying how it ended (the
 * durable engine's own tables, so no new model).
 * Recording never changes a job's result or error: a failed write is swallowed.
 * A row is written when the handler returns or throws, so no row means the run
 * did not finish or did not happen. It is not proof of either.
 */

import { getErrorMessage } from "@/lib/shared/get-error-message";
import { readPrDeliveryCaseOutcomes, type JobRunView } from "./run-history";

export const RUN_RECORD_RETENTION_DAYS = 30;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
let lastPruneAt = 0;

export type RunOutcome = "completed" | "skipped" | "failed";

export interface RunRecordInput {
  functionKey: string;
  eventId: string;
  scheduledAt: Date;
  outcome: RunOutcome;
  detail?: string | null;
  attempt?: number;
  caseOutcomes?: JobRunView["caseOutcomes"];
}

export async function recordJobRun(input: RunRecordInput): Promise<void> {
  try {
    const { prisma } = await import("@dpf/db");
    const now = new Date();
    const attempt = input.attempt ?? 0;
    const failed = input.outcome === "failed";
    // Reuses the durable-engine tables (no new model). The event is stored already
    // fanned out so the Postgres worker never starts runs from this row.
    await prisma.jobEvent.upsert({
      where: { id: input.eventId },
      create: { id: input.eventId, name: "dpf/job-run-record", ts: input.scheduledAt, fannedOutAt: now },
      update: {},
    });
    const data = {
      status: failed ? ("failed" as const) : ("completed" as const),
      attempt,
      finishedAt: now,
      output: input.outcome === "skipped" ? { skipped: true, reason: input.detail ?? null }
        : input.outcome === "completed" && input.functionKey === "build/pr-delivery-reconcile" && input.caseOutcomes
          ? { caseOutcomes: input.caseOutcomes } : undefined,
      error: failed ? (input.detail?.slice(0, 500) ?? null) : null,
    };
    await prisma.jobRun.upsert({
      where: { functionKey_eventId: { functionKey: input.functionKey, eventId: input.eventId } },
      create: { functionKey: input.functionKey, eventId: input.eventId, event: {}, maxAttempts: attempt + 1, ...data },
      update: data,
    });
    const t = now.getTime();
    if (t - lastPruneAt > PRUNE_INTERVAL_MS) {
      lastPruneAt = t;
      const cutoff = new Date(t - RUN_RECORD_RETENTION_DAYS * 86_400_000);
      await prisma.jobRun.deleteMany({
        where: { status: { in: ["completed", "failed", "cancelled"] }, finishedAt: { lt: cutoff } },
      });
      await prisma.jobEvent.deleteMany({
        where: { fannedOutAt: { not: null }, receivedAt: { lt: cutoff }, runs: { none: {} } },
      });
    }
  } catch {
    // Observability must never break the job it observes.
  }
}

/** How a handler's return value reads as an outcome: the gates return `{ skipped, reason }`. */
export function outcomeOfResult(result: unknown): { outcome: RunOutcome; detail: string | null } {
  if (result && typeof result === "object" && (result as { skipped?: unknown }).skipped === true) {
    const reason = (result as { reason?: unknown }).reason;
    return { outcome: "skipped", detail: typeof reason === "string" ? reason : null };
  }
  return { outcome: "completed", detail: null };
}

type RecordableCtx = { event?: { id?: unknown; ts?: unknown }; attempt?: unknown };

export function withRunRecord<TCtx extends RecordableCtx>(
  functionKey: string,
  handler: (ctx: TCtx) => unknown,
  record: (input: RunRecordInput) => Promise<void> = recordJobRun,
): (ctx: TCtx) => Promise<unknown> {
  return async (ctx) => {
    const eventId = typeof ctx?.event?.id === "string" ? ctx.event.id : null;
    const ts = typeof ctx?.event?.ts === "number" ? new Date(ctx.event.ts) : new Date();
    const attempt = typeof ctx?.attempt === "number" ? ctx.attempt : 0;
    try {
      const result = await handler(ctx);
      if (eventId) {
        const disposition = outcomeOfResult(result);
        const caseOutcomes = disposition.outcome === "completed" && functionKey === "build/pr-delivery-reconcile"
          ? readPrDeliveryCaseOutcomes(result) : undefined;
        await record({
          functionKey, eventId, scheduledAt: ts, attempt, ...disposition,
          ...(caseOutcomes ? { caseOutcomes } : {}),
        });
      }
      return result;
    } catch (error) {
      // Engine control flow (a step pausing the run) is not a failure.
      const controlFlow = error instanceof Error && /interrupt|stepflow/i.test(error.name);
      if (eventId && !controlFlow) {
        await record({
          functionKey,
          eventId,
          scheduledAt: ts,
          attempt,
          outcome: "failed",
          detail: getErrorMessage(error),
        });
      }
      throw error;
    }
  };
}
