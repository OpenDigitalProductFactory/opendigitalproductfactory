import type { prisma } from "@dpf/db";
import type { ToolResult } from "@/lib/mcp-tool-types";
import { parseNonprodLeaseWait } from "./durable-wait";
import {
  explainLocalCiObservationHold, LOCAL_CI_ENVIRONMENT, LOCAL_CI_QUEUE_KEY,
  parseLocalCiObservationHold, type LocalCiObservationHold,
} from "./local-ci-observation-hold";

type ObservationLease = {
  leaseId: string;
  taskRunId: string | null;
  status: string;
  expiresAt: Date;
  environmentKey: string;
  claimKey: string | null;
  ownerSessionId: string;
};

async function readObservationHolds(
  db: Pick<typeof prisma, "taskRun">,
  leases: readonly ObservationLease[],
  now = new Date(),
): Promise<Map<string, LocalCiObservationHold>> {
  const byTask = new Map(leases.flatMap(lease =>
    lease.taskRunId && lease.environmentKey === LOCAL_CI_ENVIRONMENT
    && lease.status === "queued" && lease.expiresAt > now
      ? [[lease.taskRunId, lease] as const]
      : [],
  ));
  const holds = new Map<string, LocalCiObservationHold>();
  if (byTask.size === 0) return holds;
  const tasks = await db.taskRun.findMany({
    where: { taskRunId: { in: [...byTask.keys()] }, status: "submitted" },
    select: { taskRunId: true, progressPayload: true },
  });
  for (const task of tasks) {
    const lease = byTask.get(task.taskRunId);
    const wait = parseNonprodLeaseWait(task.progressPayload);
    if (!lease || !wait || (wait.state !== "waiting" && wait.state !== "capacity-available")
      || wait.leaseId !== lease.leaseId || wait.claimKey !== lease.claimKey
      || wait.ownerSessionId !== lease.ownerSessionId || wait.environmentKey !== lease.environmentKey) continue;
    const hold = parseLocalCiObservationHold(wait.observationHold);
    if (hold) holds.set(lease.leaseId, hold);
  }
  return holds;
}

/** Current admission alarm, independent of the hourly queue metrics rollup. */
export async function readLocalCiQueueObservationAlarm() {
  const { prisma } = await import("@dpf/db");
  const now = new Date();
  const leases = await prisma.nonProductionEnvironmentLease.findMany({
    where: { environmentKey: LOCAL_CI_ENVIRONMENT, status: "queued", expiresAt: { gt: now } },
    select: { leaseId: true, taskRunId: true, status: true, expiresAt: true,
      environmentKey: true, claimKey: true, ownerSessionId: true },
  });
  const holds = await readObservationHolds(prisma, leases, now);
  if (holds.size === 0) return null;
  const counts = new Map<LocalCiObservationHold["reason"], {
    kind: LocalCiObservationHold["kind"]; reason: LocalCiObservationHold["reason"]; count: number;
  }>();
  for (const { kind, reason } of holds.values()) {
    const entry = counts.get(reason);
    if (entry) entry.count += 1;
    else counts.set(reason, { kind, reason, count: 1 });
  }
  const observationHolds = [...counts.values()];
  return {
    queueKey: LOCAL_CI_QUEUE_KEY, health: "at-risk" as const, depth: leases.length,
    reasons: observationHolds.map(({ reason, count }) =>
      `Host observation hold for ${count} queued lease(s) (${reason})`),
    observationHolds,
  };
}

export function toolSafeLease(lease: Record<string, unknown>): Record<string, unknown> {
  const { ownerProcessIdentity: _sensitiveProcessIdentity, ...visibleLease } = lease;
  return {
    ...visibleLease,
    expectedMemoryBytes: typeof lease.expectedMemoryBytes === "bigint"
      ? Number(lease.expectedMemoryBytes)
      : lease.expectedMemoryBytes,
  };
}

async function readExactLease(value: unknown): Promise<ToolResult> {
  const leaseId = typeof value === "string" ? value.trim() : "";
  if (!/^NPEL-[A-Za-z0-9-]{1,100}$/.test(leaseId)) {
    return { success: false, error: "invalid_lease_id", message: "Supply one exact lease ID for historical readback.", data: { retryable: false } };
  }
  try {
    const { prisma } = await import("@dpf/db");
    const lease = await prisma.nonProductionEnvironmentLease.findUnique({ where: { leaseId } });
    if (!lease) return { success: false, error: "not_found", message: "The exact reservation could not be found.", data: { retryable: false } };
    if (lease.leaseId !== leaseId) return { success: false, error: "lease_readback_mismatch", message: "The reservation identity could not be verified." };
    const observationHold = (await readObservationHolds(prisma, [lease])).get(leaseId);
    return { success: true, entityId: leaseId, message: "Read the persisted reservation. Its state does not prove command outcome or process cleanup.", data: {
      lease: { ...toolSafeLease(lease as unknown as Record<string, unknown>), ...(observationHold ? { observationHold } : {}) },
    } };
  } catch {
    return { success: false, error: "lease_readback_unavailable", message: "The exact reservation is unavailable; its state remains unknown." };
  }
}

export async function listNonprodEnvironmentLeases(params: Record<string, unknown> = {}): Promise<ToolResult> {
  if (Object.prototype.hasOwnProperty.call(params, "leaseId")) return readExactLease(params.leaseId);
  const {
    listActiveNonprodEnvironmentLeases,
    listQueuedNonprodEnvironmentLeases,
  } = await import("@/lib/nonprod/environment-lease");
  const { readOverseerQueues } = await import("@/lib/nonprod/environment-lease-overseer-view");
  const { prisma } = await import("@dpf/db");
  const [leases, queued, overseer] = await Promise.all([
    listActiveNonprodEnvironmentLeases({}),
    listQueuedNonprodEnvironmentLeases({}),
    // BI-218A4555: who holds, who waits, in what order and why. A failed read
    // leaves the raw lists intact rather than failing the whole call.
    readOverseerQueues().catch(() => null),
  ]);
  const holds = await readObservationHolds(prisma, queued).catch(() => null);
  const queuedView = queued.map((lease) => {
    const observationHold = holds?.get(lease.leaseId);
    return { ...toolSafeLease(lease as unknown as Record<string, unknown>), ...(observationHold ? { observationHold } : {}) };
  });
  const overseerView = overseer?.map(environment => ({
    ...environment,
    queue: environment.queue.map(entry => {
      const observationHold = holds?.get(entry.leaseId);
      return observationHold ? {
        ...entry, observationHold, estimatedWaitMs: null, queueReason: explainLocalCiObservationHold(observationHold),
      } : entry;
    }),
  }));
  return {
    success: true,
    message: `Found ${leases.length} admitted and ${queued.length} queued nonproduction environment lease(s).`
      + (overseer ? " `overseer` lists each queue in policy order with an estimated wait and the reason." : ""),
    data: {
      leases: leases.map((lease) => toolSafeLease(lease as Record<string, unknown>)),
      queued: queuedView,
      ...(overseerView ? { overseer: overseerView } : { overseerUnavailable: true }),
      ...(holds === null ? { observationHoldsUnavailable: true } : {}),
    },
  };
}

