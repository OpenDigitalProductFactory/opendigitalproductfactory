/**
 * Read side of the job run record (BI-DDA6E7A3, AC-PR-5).
 *
 * Reads `JobRun` rows, written by the facade for every job and by the Postgres
 * engine for functions routed to it. Never infers a run: an empty window is
 * "no record".
 */

export const RUN_HISTORY_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RUN_HISTORY_MAX_LIMIT = 200;

export type PrDeliveryCaseOutcome = {
  repository: string;
  prNumber: number;
  headSha: string;
} & (
  | { kind: "observation-only" | "unknown"; reason: string }
  | { kind: "repair-accepted"; receiptRef: string }
  | { kind: "held"; reason: string; accountableAction: string; recheck: string }
);

export type JobRunView = {
  runId: string;
  scheduledAt: Date;
  finishedAt: Date | null;
  outcome: "completed" | "skipped" | "failed" | "running" | "cancelled";
  detail: string | null;
  caseOutcomes?: PrDeliveryCaseOutcome[];
};

export type JobRunHistory = {
  functionKey: string;
  since: Date;
  until: Date;
  runs: JobRunView[];
  /** Earliest scheduled time held for this function, so a caller can tell "before recording began". */
  earliestRecordedAt: Date | null;
  noRecord: boolean;
};

function skipReason(output: unknown): { skipped: boolean; reason: string | null } {
  if (output && typeof output === "object" && (output as { skipped?: unknown }).skipped === true) {
    const reason = (output as { reason?: unknown }).reason;
    return { skipped: true, reason: typeof reason === "string" ? reason : null };
  }
  return { skipped: false, reason: null };
}

const code = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9-]{1,96}$/i.test(value);

/** Expose only typed PR metadata for this job, never generic output or Workroom contents. */
export function readPrDeliveryCaseOutcomes(output: unknown): PrDeliveryCaseOutcome[] | undefined {
  const values = (output as { caseOutcomes?: unknown } | null)?.caseOutcomes;
  if (!Array.isArray(values)) return undefined;
  return values.slice(0, 50).flatMap((value): PrDeliveryCaseOutcome[] => {
    if (!value || typeof value !== "object") return [];
    const { repository, prNumber, headSha, kind, reason, receiptRef, accountableAction, recheck } = value;
    if (typeof repository !== "string" || !/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(repository)
      || !Number.isSafeInteger(prNumber) || prNumber <= 0 || typeof headSha !== "string" || !/^[0-9a-f]{40}$/i.test(headSha)) return [];
    const subject = { repository, prNumber, headSha };
    if (kind === "repair-accepted" && code(receiptRef)) return [{ ...subject, kind, receiptRef }];
    if ((kind === "observation-only" || kind === "unknown") && code(reason)) return [{ ...subject, kind, reason }];
    if (kind === "held" && code(reason) && code(accountableAction) && code(recheck)) {
      return [{ ...subject, kind, reason, accountableAction, recheck }];
    }
    return [];
  });
}

export async function readJobRuns(input: {
  functionKey: string;
  since?: Date;
  until?: Date;
  limit?: number;
}): Promise<JobRunHistory> {
  const { prisma } = await import("@dpf/db");
  const until = input.until ?? new Date();
  const since = input.since ?? new Date(until.getTime() - RUN_HISTORY_DEFAULT_WINDOW_MS);
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), RUN_HISTORY_MAX_LIMIT);

  const [rows, earliest] = await Promise.all([
    prisma.jobRun.findMany({
      where: { functionKey: input.functionKey, trigger: { ts: { gte: since, lte: until } } },
      orderBy: { trigger: { ts: "desc" } },
      take: limit,
      select: { id: true, status: true, output: true, error: true, finishedAt: true, trigger: { select: { ts: true } } },
    }),
    prisma.jobRun.findFirst({
      where: { functionKey: input.functionKey },
      orderBy: { trigger: { ts: "asc" } },
      select: { trigger: { select: { ts: true } } },
    }),
  ]);

  const runs = rows.map((r): JobRunView => {
    const skip = skipReason(r.output);
    const outcome: JobRunView["outcome"] = skip.skipped
      ? "skipped"
      : r.status === "completed" || r.status === "failed" || r.status === "cancelled"
        ? r.status
        : "running";
    const caseOutcomes = outcome === "completed" && input.functionKey === "build/pr-delivery-reconcile"
      ? readPrDeliveryCaseOutcomes(r.output) : undefined;
    return {
      runId: r.id,
      scheduledAt: r.trigger.ts,
      finishedAt: r.finishedAt,
      outcome,
      detail: skip.skipped ? skip.reason : r.error,
      ...(caseOutcomes !== undefined ? { caseOutcomes } : {}),
    };
  });

  return {
    functionKey: input.functionKey,
    since,
    until,
    runs,
    earliestRecordedAt: earliest?.trigger.ts ?? null,
    noRecord: runs.length === 0,
  };
}
