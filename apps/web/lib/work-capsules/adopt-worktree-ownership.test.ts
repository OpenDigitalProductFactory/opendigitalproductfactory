// BI-36FC2981 — adopting a branch for backlog work gives the room its owner, and
// a room adopted without both SHAs is told, at adoption, how to repair it.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/portal-context/invalidation", () => ({ revalidatePortalContext: vi.fn() }));
vi.mock("./capsule-workitem-anchor.server", () => ({ ensureCapsuleWorkItemAnchorNonFatal: vi.fn() }));

import { adoptWorktree, establishNewRoomOwnership } from "./adopt-worktree-handler";
import type { CapsuleDb } from "./work-capsule-store-types";

function database() {
  const db = {
    workroom: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "row-1", capsuleId: "WC-NEW00001", ...data })),
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      update: vi.fn(),
    },
    $queryRaw: vi.fn(async () => [{ id: "row-1" }]),
    workroomActivity: { create: vi.fn(async () => ({ id: "act" })) },
    // No account here was handed over (BI-C66B6076 reads these before appointing).
    principalAlias: { findFirst: vi.fn(async () => null) },
    user: { findFirst: vi.fn(async () => null) },
    workroomParticipant: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const { $transaction: _outer, ...transaction } = db;
      return fn(transaction);
    }),
  };
  return db;
}

const params = {
  title: "Work on BI-X",
  objective: "Deliver BI-X",
  repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
  headBranch: "fix/x",
  worktreePath: "D:/DPF-worktrees/x",
  backlogItemId: "BI-X",
};

const oauthActor = async () => ({ userId: "user-1", agentId: "AGT-EXT-CLAUDE", principalId: "HUMAN", agentPrincipalId: "ASSISTANT" });
const bindingReader = { backlogItem: { findFirst: vi.fn(async () => ({ itemId: "BI-X" })) } };

describe("adopt_worktree for backlog work", () => {
  it.each(["baseSha", "headSha"])("rejects malformed supplied %s before creating or changing a room", async field => {
    for (const value of ["abc123", "", "  ", "z".repeat(40), 123]) {
      const db = database();
      const result = await adoptWorktree({ db: db as unknown as CapsuleDb, userId: "user-1", context: undefined,
        bindingReader, resolveActor: oauthActor, params: { ...params, baseSha: "3".repeat(40), headSha: "1".repeat(40), [field]: value } });
      expect(result.success).toBe(false);
      expect(result.error).toBe("invalid_input");
      expect(result.message).toContain(field);
      expect(db.workroom.create).not.toHaveBeenCalled();
      expect(db.workroom.update).not.toHaveBeenCalled();
      expect(db.workroomParticipant.create).not.toHaveBeenCalled();
    }
  });

  it("BI-DF34D948 stores the expanded full SHA when a short one is supplied", async () => {
    const db = database();
    const full = "7fb295cf3a01e502439c29b858fdcdbe28f4758e";
    const result = await adoptWorktree({ db: db as unknown as CapsuleDb, userId: "user-1", context: undefined, bindingReader,
      resolveActor: oauthActor, params: { ...params, baseSha: "7fb295c", headSha: full },
      resolveCommitDeps: async () => ({ lookupProviderCommit: async () => ({ kind: "found" as const, sha: full }), recordedCandidates: async () => [] }) });
    expect(result.success).toBe(true);
    expect(db.workroom.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ baseSha: full, headSha: full }) }));
  });

  it("makes the person the owner, admits the assistant, and asks for the missing SHAs", async () => {
    const db = database();
    const result = await adoptWorktree({
      db: db as unknown as CapsuleDb, userId: "user-1", context: undefined, bindingReader, resolveActor: oauthActor, params,
    });
    expect(result.success).toBe(true);
    expect(db.workroomParticipant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ principalId: "HUMAN", roles: ["coordinator"] }) });
    expect(db.workroomParticipant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ principalId: "ASSISTANT", roles: ["contributor"] }) });
    expect(result.message).toContain("now owns the room");
    expect(result.data).toMatchObject({
      identityRepair: {
        toolName: "adopt_worktree",
        missingFields: ["baseSha", "headSha"],
        packet: expect.objectContaining({ title: "Work on BI-X", objective: "Deliver BI-X", backlogItemId: "BI-X" }),
      },
    });
  });

  it("asks for nothing when both SHAs are supplied", async () => {
    const db = database();
    const result = await adoptWorktree({
      db: db as unknown as CapsuleDb, userId: "user-1", context: undefined, bindingReader, resolveActor: oauthActor,
      params: { ...params, baseSha: "3".repeat(40), headSha: "1".repeat(40) },
    });
    expect(result.success).toBe(true);
    expect(result.data).not.toHaveProperty("identityRepair");
  });

  it("leaves an unbound adoption unowned, as before", async () => {
    const db = database();
    const { backlogItemId: _omit, ...unbound } = params;
    const result = await adoptWorktree({
      db: db as unknown as CapsuleDb, userId: "user-1", context: undefined, bindingReader, resolveActor: oauthActor, params: unbound,
    });
    expect(result.success).toBe(true);
    expect(db.workroomParticipant.create).not.toHaveBeenCalled();
  });
});

// BI-36FC2981 residual (2026-09-26): create_workroom rooms were born with no
// participants at all (WC-D73AC93B, WC-7BB9B3CD), and the drive's repair never
// reaches a room without a work shape. Create now uses the same helper as adopt.
describe("a created delivery room is born owned", () => {
  it("appoints the person as owner, admits the assistant, and records the create", async () => {
    const db = database();
    const summary = await establishNewRoomOwnership(
      db as unknown as CapsuleDb,
      "row-1",
      { userId: "user-1", agentId: "AGT-EXT-CLAUDE", principalId: "HUMAN", agentPrincipalId: "ASSISTANT" } as never,
      "create",
    );
    expect(db.workroomParticipant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ principalId: "HUMAN", roles: ["coordinator"] }) });
    expect(db.workroomParticipant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ principalId: "ASSISTANT", roles: ["contributor"] }) });
    expect(db.workroomActivity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: "coworker-joined", payload: expect.objectContaining({ source: "create" }) }),
    });
    expect(summary).toContain("now owns the room");
  });
});
