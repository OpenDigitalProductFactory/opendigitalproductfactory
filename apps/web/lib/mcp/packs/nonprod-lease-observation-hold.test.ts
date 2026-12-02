import { describe, expect, it, vi } from "vitest";

const lease = vi.hoisted(() => ({
  NONPROD_OWNER_PROVIDERS: ["codex"],
  claimNonprodEnvironmentLease: vi.fn(),
  listActiveNonprodEnvironmentLeases: vi.fn(),
  listQueuedNonprodEnvironmentLeases: vi.fn(),
}));
vi.mock("@/lib/nonprod/environment-lease", () => lease);
const overseerView = vi.hoisted(() => ({ readOverseerQueues: vi.fn() }));
vi.mock("@/lib/nonprod/environment-lease-overseer-view", () => overseerView);
const durableWait = vi.hoisted(() => ({
  checkpointNonprodLeaseWait: vi.fn(async () => ({ taskRunId: "TR-NONPROD-1" })),
}));
vi.mock("@/lib/nonprod/durable-wait", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/nonprod/durable-wait")>(),
  ...durableWait,
}));
const cleanup = vi.hoisted(() => ({ readLease: vi.fn(), readLeases: vi.fn(), readWaits: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: {
  nonProductionEnvironmentLease: { findUnique: cleanup.readLease, findMany: cleanup.readLeases },
  taskRun: { findMany: cleanup.readWaits },
} }));

import { nonprodLeasePack } from "./nonprod-lease-pack";
import { readLocalCiQueueObservationAlarm } from "@/lib/nonprod/lease-queries";

describe("local-CI observation holds through the lease tools", () => {
  it("surfaces and checkpoints a measurement hold on a zero-capacity claim, without a wait estimate", async () => {
    const heldLease = { leaseId: "NPEL-HELD", environmentKey: "local-integration-ci", taskRunId: null };
    lease.claimNonprodEnvironmentLease.mockResolvedValueOnce({
      status: "queued", lease: heldLease, queuePosition: 1, waitAgeMs: 0,
      estimatedWaitMs: 0, queueReason: "next in line.",
      poolPolicy: { effectiveCapacity: 0, rollbackReason: "host-observation-unmeasurable" },
    });
    const result = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "local-integration-ci", ownerProvider: "codex", ownerSessionId: "s1",
      claimKey: "fixture-pg-check", purpose: "Focused PostgreSQL verification",
      url: "http://127.0.0.1:15432", ports: [15432],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }, "u1");

    const hold = { kind: "host-observation", reason: "host-observation-unmeasurable", checkedAt: expect.any(String) };
    expect(result).toMatchObject({
      success: true, data: {
        lease: { observationHold: hold },
        admission: { status: "queued", queuePosition: 1, observationHold: hold },
      },
    });
    expect(result.data?.admission).not.toHaveProperty("estimatedWaitMs");
    expect(result.message).toContain("fresh local-CI host sample");
    expect(durableWait.checkpointNonprodLeaseWait).toHaveBeenCalledWith(expect.objectContaining({
      lease: heldLease, observationHold: hold,
    }));
  });

  it("reads a hold for each bound queued lease and never inherits an unrelated lease's hold", async () => {
    const environmentKey = "local-integration-ci";
    const observationHold = { kind: "host-observation", reason: "host-observation-unmeasurable", checkedAt: new Date().toISOString() };
    const rows = [1, 2, 3].map(n => ({
      leaseId: `NPEL-Q${n}`, taskRunId: `TR-Q${n}`, environmentKey, status: "queued",
      expiresAt: new Date(Date.now() + 60_000), claimKey: `claim-${n}`, ownerSessionId: "s1",
    }));
    const tasks = rows.map((row, index) => ({
      taskRunId: row.taskRunId, progressPayload: { nonprodLeaseWait: {
        ...row, schemaVersion: 1, kind: "nonprod-lease-wait", state: "waiting",
        ownerProvider: "codex", waitDeadlineAt: row.expiresAt.toISOString(),
        lastTransitionAt: observationHold.checkedAt, eventConsumed: false,
        leaseId: index === 2 ? "NPEL-OTHER" : row.leaseId, observationHold,
      } },
    }));
    lease.listActiveNonprodEnvironmentLeases.mockResolvedValue([]);
    lease.listQueuedNonprodEnvironmentLeases.mockResolvedValue(rows);
    cleanup.readLease.mockResolvedValueOnce(rows[0]);
    cleanup.readLeases.mockResolvedValueOnce(rows);
    cleanup.readWaits.mockResolvedValue(tasks);
    overseerView.readOverseerQueues.mockResolvedValueOnce([{ environmentKey, queue: rows.map(row => ({
      leaseId: row.leaseId, estimatedWaitMs: 0, queueReason: "next in line.",
    })) }]);

    const list = await nonprodLeasePack.handlers.list_nonprod_environment_leases({}, "u1");
    expect(list.data?.queued).toMatchObject([
      { leaseId: "NPEL-Q1", observationHold }, { leaseId: "NPEL-Q2", observationHold }, { leaseId: "NPEL-Q3" },
    ]);
    expect((list.data!.queued as unknown[])[2]).not.toHaveProperty("observationHold");
    expect(list.data?.overseer).toMatchObject([{ queue: [
      { leaseId: "NPEL-Q1", observationHold, estimatedWaitMs: null },
      { leaseId: "NPEL-Q2", observationHold, estimatedWaitMs: null },
      { leaseId: "NPEL-Q3", estimatedWaitMs: 0 },
    ] }]);
    const exact = await nonprodLeasePack.handlers.list_nonprod_environment_leases({ leaseId: "NPEL-Q1" }, "u1");
    expect(exact.data?.lease).toMatchObject({ observationHold });
    await expect(readLocalCiQueueObservationAlarm()).resolves.toMatchObject({
      queueKey: "compute:nonprod-local-integration-ci", health: "at-risk", depth: 3,
      observationHolds: [{ kind: observationHold.kind, reason: observationHold.reason, count: 2 }],
    });
  });
});
