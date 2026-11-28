/**
 * Read side of the job run record (BI-DDA6E7A3, AC-PR-5).
 *
 * Merges the facade's `JobFunctionRun` rows with `JobRun` rows for functions on
 * the Postgres engine. Never infers a run: an empty window is "no record".
 */

export const RUN_HISTORY_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RUN_HISTORY_MAX_LIMIT = 200;

export type JobRunView = {
  runId: string;
  source: "run-record" | "postgres-engine";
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
  /** Earliest run record held for this function, so a caller can tell "before recording began". */
  earliestRecordedAt: Date | null;
  noRecord: boolean;
};

const ENGINE_STATUS: Record<string, JobRunView["outcome"]> = {
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
};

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

  const [records, engineRuns, earliest] = await Promise.all([
    prisma.jobFunctionRun.findMany({
      where: { functionKey: input.functionKey, scheduledAt: { gte: since, lte: until } },
      orderBy: { scheduledAt: "desc" },
      take: limit,
    }),
    prisma.jobRun.findMany({
      where: { functionKey: input.functionKey, createdAt: { gte: since, lte: until } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, createdAt: true, finishedAt: true, status: true, error: true },
    }),
    prisma.jobFunctionRun.findFirst({
      where: { functionKey: input.functionKey },
      orderBy: { scheduledAt: "asc" },
      select: { scheduledAt: true },
    }),
  ]);

  const runs: JobRunView[] = [
    ...records.map((r): JobRunView => ({
      runId: r.eventId,
      source: "run-record",
      scheduledAt: r.scheduledAt,
      finishedAt: r.finishedAt,
      outcome: r.outcome,
      detail: r.detail,
    })),
    ...engineRuns.map((r): JobRunView => ({
      runId: r.id,
      source: "postgres-engine",
      scheduledAt: r.createdAt,
      finishedAt: r.finishedAt,
      outcome: ENGINE_STATUS[r.status] ?? "running",
      detail: r.error,
    })),
  ]
    .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())
    .slice(0, limit);

  return {
    functionKey: input.functionKey,
    since,
    until,
    runs,
    earliestRecordedAt: earliest?.scheduledAt ?? null,
    noRecord: runs.length === 0,
  };
}
