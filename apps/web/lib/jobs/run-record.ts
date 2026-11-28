/**
 * Run records for platform jobs (BI-DDA6E7A3, AC-PR-5).
 *
 * The jobs facade wraps every registered handler with `withRunRecord`, so every
 * job on every engine leaves one row per triggering event saying how it ended.
 * Recording never changes a job's result or error: a failed write is swallowed.
 * A row is written when the handler returns or throws, so no row means the run
 * did not finish or did not happen. It is not proof of either.
 */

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
}

export async function recordJobRun(input: RunRecordInput): Promise<void> {
  try {
    const { prisma } = await import("@dpf/db");
    const data = {
      scheduledAt: input.scheduledAt,
      finishedAt: new Date(),
      outcome: input.outcome,
      detail: input.detail?.slice(0, 500) ?? null,
      attempt: input.attempt ?? 0,
    };
    await prisma.jobFunctionRun.upsert({
      where: { functionKey_eventId: { functionKey: input.functionKey, eventId: input.eventId } },
      create: { functionKey: input.functionKey, eventId: input.eventId, ...data },
      update: data,
    });
    const now = Date.now();
    if (now - lastPruneAt > PRUNE_INTERVAL_MS) {
      lastPruneAt = now;
      await prisma.jobFunctionRun.deleteMany({
        where: { finishedAt: { lt: new Date(now - RUN_RECORD_RETENTION_DAYS * 86_400_000) } },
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
      if (eventId) await record({ functionKey, eventId, scheduledAt: ts, attempt, ...outcomeOfResult(result) });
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
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }
  };
}
