import { describe, expect, it, vi } from "vitest";
import { readWorkShapeRoleBindings } from "@/lib/work-management/workroom-shape-claim";
import { rebindStaleAcceptanceVerifier, type RebindVerifierDb } from "./rebind-stale-verifier";

const itemId = "BI-TEST";
const taskId = "workroom-WC-ACC-TEST-acceptance-verification";
const now = new Date("2026-12-01T17:00:00Z");
const input = {
  itemId, fromAgentId: "AGT-102", toAgentId: "AGT-WS-BUILD",
  objective: "Verify this item and record the evidence.",
  requiredWriters: ["record_workroom_evidence", "record_execution_evidence"],
};

function fixture() {
  const claims = [
    { workShape: "acceptance-verification@1.1.0" },
    { workShapeRoleBindings: { "acceptance-verifier": "agent:AGT-102", other: "human:someone" }, recordedAt: "prior" },
    { retained: true },
  ];
  const room = { capsuleId: "WC-ACC-TEST", source: "scheduled-steward", status: "working",
    archivedAt: null, scopeClaims: claims, outcomeAnchor: { id: itemId, kind: "backlog-item" },
    leaseExpiresAt: new Date(now.getTime() - 1000), workspaceState: {} as Record<string, unknown> };
  const task = { agentId: input.fromAgentId, isActive: false, lastStatus: "error", taskRunId: "run", ownerUserId: "owner" };
  const run = { status: "failed", completedAt: now, userId: "owner", currentAgentId: input.fromAgentId,
    progressPayload: { terminalOutcome: "not-dispatched" }, a2aMetadata: { sourceRef: { kind: "scheduled-task", id: taskId } } };
  const agent = { status: "active", archived: false, lifecycleStage: "production",
    toolGrants: [{ grantKey: "workroom_evidence_write" }, { grantKey: "build_evidence" }], toolGrantRevocations: [], executionConfig: { executionType: "in_process" } };
  const db = {
    $queryRaw: vi.fn(async () => [{ id: "room-row", now }]),
    workroom: { findUnique: vi.fn(async () => room), findMany: vi.fn(async () => []), update: vi.fn() },
    scheduledAgentTask: { findUnique: vi.fn(async (): Promise<typeof task | null> => task) },
    taskRun: { findUnique: vi.fn(async () => run) },
    backlogItem: { findUnique: vi.fn(async () => ({ id: "item-row", itemId, claimedByAgentId: null, agentId: null, status: "awaiting-acceptance" })) },
    agent: { findUnique: vi.fn(async ({ where }: { where: { agentId: string } }) => where.agentId === input.toAgentId ? agent : null) },
    principal: { findFirst: vi.fn(async () => ({ id: "principal-new" })) },
    workroomParticipant: { findUnique: vi.fn(async (): Promise<{ lifecycle: string; roles: string[] } | null> => null), create: vi.fn(), updateMany: vi.fn() },
    workroomActivity: { create: vi.fn() },
  };
  return { db, room, task, run, agent, rebind: () => rebindStaleAcceptanceVerifier(db as unknown as RebindVerifierDb, input) };
}

describe("rebindStaleAcceptanceVerifier", () => {
  it("replaces a settled pre-dispatch refusal in place and audits the membership change", async () => {
    const f = fixture();
    expect(await f.rebind()).toBe("rebound");
    const [write] = f.db.workroom.update.mock.calls[0]!;
    expect(write).toEqual({ where: { id: "room-row" }, data: {
      scopeClaims: expect.any(Array), objective: input.objective, lastSyncedAt: now,
    } });
    expect(readWorkShapeRoleBindings(write.data.scopeClaims)).toEqual({
      "acceptance-verifier": "agent:AGT-WS-BUILD", other: "human:someone",
    });
    expect(write.data.scopeClaims[2]).toEqual({ retained: true });
    expect(f.db.workroomParticipant.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      principalId: "principal-new", roles: ["contributor"],
    }) }));
    expect(f.db.workroomParticipant.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ roles: { equals: ["contributor"] }, assignmentSource: "explicit" }),
      data: expect.objectContaining({ lifecycle: "superseded" }),
    }));
    expect(f.db.workroomActivity.create).toHaveBeenCalledTimes(1);
    // The scheduled runner owns task state and the Drive owns retry and receipts.
    expect(write.data).not.toHaveProperty("workspaceState");
    f.room.scopeClaims = write.data.scopeClaims;
    expect(await f.rebind()).toBe("verifier-assignment-changed");
    expect(f.db.workroomActivity.create).toHaveBeenCalledTimes(1);
  });

  it.each(["live lease", "active task", "unknown terminal outcome"] as const)("does not rebind with %s", async (state) => {
    const f = fixture();
    if (state === "live lease") f.room.leaseExpiresAt = now;
    if (state === "active task") f.task.isActive = true;
    if (state === "unknown terminal outcome") f.run.progressPayload.terminalOutcome = "no-governed-work";
    expect(await f.rebind()).toBe("verifier-execution-unsettled");
    expect(f.db.workroom.update).not.toHaveBeenCalled();
    expect(f.db.workroomParticipant.create).not.toHaveBeenCalled();
  });

  it("does not treat a missing task with a dispatch checkpoint as never dispatched", async () => {
    const f = fixture();
    f.db.scheduledAgentTask.findUnique.mockResolvedValue(null);
    f.room.workspaceState = { workroomDispatchCheckpoint: { previous: true } };
    expect(await f.rebind()).toBe("verifier-execution-unsettled");
    expect(f.db.workroom.update).not.toHaveBeenCalled();
  });

  it("declines a former participant rather than overriding room admission", async () => {
    const f = fixture();
    f.db.workroomParticipant.findUnique.mockResolvedValue({ lifecycle: "superseded", roles: ["contributor"] });
    expect(await f.rebind()).toBe("verifier-room-admission-unavailable");
    expect(f.db.workroom.update).not.toHaveBeenCalled();
  });

  it("rechecks the replacement's grants and delivery independence under the fence", async () => {
    const f = fixture();
    f.agent.toolGrants = [];
    expect(await f.rebind()).toBe("verifier-replacement-ineligible");
    const external = fixture();
    external.agent.executionConfig.executionType = "external_cli";
    expect(await external.rebind()).toBe("verifier-replacement-ineligible");
    const delivered = fixture();
    delivered.db.backlogItem.findUnique.mockImplementation(async () => ({
      id: "item-row", itemId, claimedByAgentId: input.toAgentId, agentId: null, status: "awaiting-acceptance",
    }) as never);
    expect(await delivered.rebind()).toBe("verifier-replacement-ineligible");
    expect(delivered.db.workroom.update).not.toHaveBeenCalled();
  });
});
