/**
 * Read side of the job run record (BI-DDA6E7A3, AC-PR-5).
 *
 * Reads `JobRun` rows, written by the facade for every job and by the Postgres
 * engine for functions routed to it. Never infers a run: an empty window is
 * "no record".
 */

export const RUN_HISTORY_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RUN_HISTORY_MAX_LIMIT = 200;

export type JobRunView = {
  runId: string;
  scheduledAt: Date;
  finishedAt: Date | null;
  outcome: "completed" | "skipped" | "failed" | "running" | "cancelled";
  detail: string | null;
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
    return {
      runId: r.id,
      scheduledAt: r.trigger.ts,
      finishedAt: r.finishedAt,
      outcome,
      detail: skip.skipped ? skip.reason : r.error,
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
