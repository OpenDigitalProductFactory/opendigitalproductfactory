/**
 * Resolve per-TaskRun stall thresholds (BI-4ab6be39 slice B2).
 *
 * Joins TaskRun → FeatureBuild.phase to pick the right row from
 * BuildStudioStallThreshold. Falls back to "default" for TaskRuns without a
 * buildId (coworker / skill / proactive sources).
 *
 * Reads on every call so operator threshold edits at runtime take effect
 * immediately — see Admin > Build Studio > Stall Thresholds (slice G1).
 */
import { prisma, type Prisma } from "@dpf/db";

export interface ResolvedThreshold {
  scope: string;
  heartbeatTimeoutSeconds: number;
  totalPhaseTimeoutSeconds: number;
}

export async function resolveThresholdForTaskRun(
  taskRunId: string,
  db: Pick<Prisma.TransactionClient, "taskRun" | "featureBuild" | "buildStudioStallThreshold"> = prisma,
): Promise<ResolvedThreshold> {
  const tr = await db.taskRun.findUnique({
    where: { taskRunId },
    select: { buildId: true },
  });

  let scope = "default";
  if (tr?.buildId) {
    const fb = await db.featureBuild.findUnique({
      where: { buildId: tr.buildId },
      select: { phase: true },
    });
    if (fb?.phase) scope = `phase.${fb.phase}`;
  }

  const row = await db.buildStudioStallThreshold.findUnique({ where: { scope } });
  if (row) {
    return {
      scope,
      heartbeatTimeoutSeconds: row.heartbeatTimeoutSeconds,
      totalPhaseTimeoutSeconds: row.totalPhaseTimeoutSeconds,
    };
  }

  // Fallback to "default" — seed invariant guarantees this row exists.
  const def = await db.buildStudioStallThreshold.findUnique({ where: { scope: "default" } });
  if (!def) {
    throw new Error(
      "[threshold-lookup] BuildStudioStallThreshold seed missing 'default' row — re-seed required",
    );
  }
  return {
    scope: "default",
    heartbeatTimeoutSeconds: def.heartbeatTimeoutSeconds,
    totalPhaseTimeoutSeconds: def.totalPhaseTimeoutSeconds,
  };
}
