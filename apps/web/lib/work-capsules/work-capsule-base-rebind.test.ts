// BI-BC3CB9E7 - a Workroom whose stacked base branch merged must be able to
// move its base name and SHA together, in place, without abandon/resume.
// WC-808C63F2: adopt_worktree(baseBranch=main, baseSha=cd483b41...) synchronized
// the SHA but read back the old base name, so the exact-head PR to main was
// skipped as stale. The rebind is fenced on the caller's session, the current
// head and the room's state, and refuses a base the head does not descend from.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/portal-context/invalidation", () => ({ revalidatePortalContext: vi.fn() }));
vi.mock("./capsule-workitem-anchor.server", () => ({ ensureCapsuleWorkItemAnchorNonFatal: vi.fn() }));

import { adoptWorktree } from "./adopt-worktree-handler";
import { adoptWorktreeCapsule, type CapsuleDb } from "./work-capsule-store";
import type { WorkCapsuleActor } from "./work-capsule-store-types";

const repo = "OpenDigitalProductFactory/opendigitalproductfactory";
const PARENT = "b".repeat(40);
const MERGED_MAIN = "c".repeat(40);
const HEAD = "9".repeat(40);
const updatedAt = new Date("2026-12-02T19:00:00.000Z");

const human: WorkCapsuleActor = { userId: "user-1", agentId: "AGT-EXT-CLAUDE", principalId: "HUMAN", agentPrincipalId: "ASSISTANT" };
const stranger: WorkCapsuleActor = { userId: "user-2", agentId: "AGT-EXT-CODEX", principalId: "STRANGER", agentPrincipalId: "OTHER-ASSISTANT" };

function stackedRoom(over: Record<string, unknown> = {}) {
  return {
    id: "row-808", capsuleId: "WC-808C63F2", status: "ready", repositoryFullName: repo,
    headBranch: "fix/stacked-child", baseBranch: "fix/toolchain-origin-fallback", baseSha: PARENT, headSha: HEAD,
    backlogItemId: "BI-8DA00BE3", executorKind: "claude-desktop", executorRef: "session-1",
    leaseHolderPrincipalId: "HUMAN", createdByPrincipalId: "ASSISTANT", requestedByPrincipalId: "HUMAN",
    leaseExpiresAt: new Date(Date.now() + 600_000), worktreePath: "/work/stacked-child",
    pullRequestNumber: null, pullRequestUrl: null, workspaceState: {},
    scopeClaims: [{ workShape: "delivery-small@1.0.0" }], updatedAt, ...over,
  };
}

function database(room: ReturnType<typeof stackedRoom> | null) {
  let current = room;
  const nested = vi.fn(async () => { throw new Error("Unexpected nested Prisma transaction"); });
  const tx = {
    workroom: {
      create: vi.fn(),
      findFirst: vi.fn(async () => current),
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      update: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        expect(db.inTransaction).toBe(true);
        for (const [key, value] of Object.entries(where)) {
          const actual: unknown = (current as Record<string, unknown> | null)?.[key];
          const expected = value != null && typeof value === "object" && "equals" in value ? value.equals : value;
          const matches = value != null && typeof value === "object" && "gt" in value
            ? actual instanceof Date && value.gt instanceof Date && actual > value.gt
            : JSON.stringify(actual) === JSON.stringify(expected);
          if (!matches) {
            throw Object.assign(new Error("Stale update"), { code: "P2025" });
          }
        }
        current = { ...current!, ...data };
        return current;
      }),
    },
    workroomActivity: { create: vi.fn(async () => ({ id: "act" })) },
    principalAlias: { findFirst: vi.fn(async () => null) },
    user: { findFirst: vi.fn(async () => null) },
    workroomParticipant: { findMany: vi.fn(async () => []), create: vi.fn(), update: vi.fn() },
    $transaction: nested,
  };
  const db = {
    ...tx, nested, inTransaction: false,
    moveRoom: (change: Record<string, unknown>) => { current = { ...current!, ...change }; },
    readRoom: () => current,
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => {
      const snapshot = current;
      db.inTransaction = true;
      try { return await fn(tx); }
      catch (err) { current = snapshot; throw err; }
      finally { db.inTransaction = false; }
    }),
  };
  return db;
}

const adoption = {
  title: "Stacked child", objective: "Land the child on main", repositoryFullName: repo,
  headBranch: "fix/stacked-child", worktreePath: "/work/stacked-child", backlogItemId: "BI-8DA00BE3",
  executorKind: "claude-desktop" as const, executorRef: "session-1",
  baseBranch: "main", baseSha: MERGED_MAIN, headSha: HEAD,
};

function rebind(db: ReturnType<typeof database>, over: Record<string, unknown> = {}, ancestry: boolean | null = true, actor = human) {
  const verify = vi.fn(async (_base: string, _head: string, _repo: string) => ancestry);
  const call = adoptWorktreeCapsule({ db: db as unknown as CapsuleDb, input: { ...adoption, ...over }, actor, verifyBaseAncestry: verify, allowBaseRebind: true });
  return { call, verify };
}

const handlerParams = {
  title: adoption.title, objective: adoption.objective, repositoryFullName: repo, headBranch: adoption.headBranch,
  worktreePath: adoption.worktreePath, backlogItemId: "BI-8DA00BE3", executorKind: "claude-desktop", sessionRef: "session-1",
  baseBranch: "main", baseSha: MERGED_MAIN, headSha: HEAD,
};
const bindingReader = { backlogItem: { findFirst: vi.fn(async () => ({ itemId: "BI-8DA00BE3" })) } };

describe("governed Workroom base rebind (BI-BC3CB9E7)", () => {
  it("persists base name and SHA together, fenced on the current head, and changes nothing else", async () => {
    const db = database(stackedRoom());
    const { call, verify } = rebind(db);
    const room = await call;

    expect(verify).toHaveBeenCalledWith(MERGED_MAIN, HEAD, repo);
    expect(room).toMatchObject({ baseBranch: "main", baseSha: MERGED_MAIN, headSha: HEAD, capsuleId: "WC-808C63F2" });
    const { where, data } = db.workroom.update.mock.calls[0]![0] as unknown as { where: Record<string, unknown>; data: Record<string, unknown> };
    // Fenced on the head, the old base and the room snapshot.
    expect(where).toMatchObject({
      capsuleId: "WC-808C63F2", headSha: HEAD, baseBranch: "fix/toolchain-origin-fallback", baseSha: PARENT,
      executorRef: "session-1", leaseHolderPrincipalId: "HUMAN", pullRequestNumber: null, updatedAt,
      scopeClaims: { equals: stackedRoom().scopeClaims },
    });
    // Identity, claims, executor, backlog anchor, head and lease are not rewritten.
    for (const key of ["scopeClaims", "executorRef", "executorKind", "backlogItemId", "headSha", "leaseHolderPrincipalId",
      "leaseExpiresAt", "status", "pullRequestNumber", "headBranch", "workspaceState"]) {
      expect(data).not.toHaveProperty(key);
    }
    expect(data).toMatchObject({ baseBranch: "main", baseSha: MERGED_MAIN });
    expect(db.workroomActivity.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      kind: "adopted",
      payload: expect.objectContaining({
        baseRebind: true, baseBranch: "main", previousBaseBranch: "fix/toolchain-origin-fallback",
        baseSha: MERGED_MAIN, previousBaseSha: PARENT,
      }),
    }) }));
  });

  it("refuses, writing nothing, when the head does not descend from the requested base", async () => {
    const db = database(stackedRoom());
    const { call } = rebind(db, {}, false);
    await expect(call).rejects.toMatchObject({ name: "CapsuleBaseRebindRefusedError", reason: "base_not_ancestor" });
    expect(db.workroom.update).not.toHaveBeenCalled();
    expect(db.workroomActivity.create).not.toHaveBeenCalled();
  });

  it("refuses when ancestry cannot be established rather than trusting the caller", async () => {
    const db = database(stackedRoom());
    const { call } = rebind(db, {}, null);
    await expect(call).rejects.toMatchObject({ reason: "ancestry_unverified" });
    expect(db.workroom.update).not.toHaveBeenCalled();
  });

  it("refuses a new base name without its SHA, so name and SHA always move together", async () => {
    const db = database(stackedRoom());
    const { call, verify } = rebind(db, { baseSha: null });
    await expect(call).rejects.toMatchObject({ reason: "base_sha_required" });
    expect(verify).not.toHaveBeenCalled();
    expect(db.workroom.update).not.toHaveBeenCalled();
  });

  it("refuses a caller that is not the room's current session", async () => {
    const db = database(stackedRoom());
    const { call } = rebind(db, { executorRef: "someone-elses-session" });
    await expect(call).rejects.toThrow();
    expect(db.workroom.update).not.toHaveBeenCalled();
  });

  it("refuses an unauthorized principal even with the room's session id", async () => {
    const db = database(stackedRoom());
    const { call } = rebind(db, {}, true, stranger);
    await expect(call).rejects.toThrow("not authorized");
    expect(db.workroom.update).not.toHaveBeenCalled();
  });

  it("refuses to retarget a room whose PR is bound while the head is unchanged", async () => {
    const db = database(stackedRoom({ pullRequestNumber: 7321, pullRequestUrl: `https://github.com/${repo}/pull/7321` }));
    const { call } = rebind(db);
    await expect(call).rejects.toMatchObject({ reason: "pull_request_bound" });
    expect(db.workroom.update).not.toHaveBeenCalled();
  });

  it("refuses a rebind against a different supplied head", async () => {
    const NEWER = "8".repeat(40);
    const db = database(stackedRoom());
    const { call, verify } = rebind(db, { headSha: NEWER });
    await expect(call).rejects.toMatchObject({ reason: "stale_head" });
    expect(verify).not.toHaveBeenCalled();
    expect(db.workroom.update).not.toHaveBeenCalled();
  });

  it("leaves a re-adoption that names the same base alone (no ancestry call, no rebind)", async () => {
    const db = database(stackedRoom({ baseBranch: "main", baseSha: MERGED_MAIN }));
    const { call, verify } = rebind(db);
    await call;
    expect(verify).not.toHaveBeenCalled();
    expect(db.workroom.update).not.toHaveBeenCalled();
  });

  it("is reachable through adopt_worktree and reads back the new base name", async () => {
    const db = database(stackedRoom());
    const verifyBaseAncestry = vi.fn(async (_b: string, _h: string, _r: string) => {
      expect(db.inTransaction).toBe(false);
      return true;
    });
    const result = await adoptWorktree({
      db: db as unknown as CapsuleDb, userId: "user-1", context: undefined,
      bindingReader, resolveActor: async () => human, verifyBaseAncestry, params: handlerParams,
    });
    expect(result).toMatchObject({ success: true, entityId: "WC-808C63F2", data: { capsule: { baseBranch: "main", baseSha: MERGED_MAIN } } });
    expect(verifyBaseAncestry).toHaveBeenCalledWith(MERGED_MAIN, HEAD, repo);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.nested).not.toHaveBeenCalled();
  });

  it.each([
    ["head", { headSha: "8".repeat(40) }],
    ["base SHA", { baseSha: "d".repeat(40) }],
    ["lease holder", { leaseHolderPrincipalId: "new-owner" }],
    ["executor", { executorRef: "next-session" }],
    ["PR binding", { pullRequestNumber: 7331 }],
  ])("refuses a concurrent %s move after the ancestry check", async (_name, change) => {
    const db = database(stackedRoom());
    const result = await adoptWorktree({
      db: db as unknown as CapsuleDb, userId: "user-1", context: undefined,
      bindingReader, resolveActor: async () => human, params: handlerParams,
      verifyBaseAncestry: async () => { db.moveRoom(change); return true; },
    });
    expect(result).toMatchObject({ success: false, error: "base_rebind_refused", data: { reason: "room_changed" } });
    expect(db.readRoom()).toMatchObject({ baseBranch: stackedRoom().baseBranch, ...change });
    expect(db.workroomActivity.create).not.toHaveBeenCalled();
  });

  it("rolls back the base update when its activity cannot be written", async () => {
    const db = database(stackedRoom());
    db.workroomActivity.create.mockRejectedValueOnce(new Error("activity write failed"));
    await expect(rebind(db).call).rejects.toThrow("activity write failed");
    expect(db.readRoom()).toMatchObject({ baseBranch: stackedRoom().baseBranch, baseSha: PARENT });
  });

  it("checks current room action access inside the transaction before writing", async () => {
    const db = database(stackedRoom());
    const authorizeBaseRebind = vi.fn(async () => {
      expect(db.inTransaction).toBe(true);
      return false;
    });
    const result = await adoptWorktree({
      db: db as unknown as CapsuleDb, userId: "user-1", context: undefined,
      bindingReader, resolveActor: async () => human, params: handlerParams,
      authorizeBaseRebind, verifyBaseAncestry: async () => true,
    });
    expect(result).toMatchObject({ success: false, error: "base_rebind_refused", data: { reason: "workroom_action_not_admitted" } });
    expect(authorizeBaseRebind).toHaveBeenCalledWith(expect.anything(), "row-808", human);
    expect(db.workroom.update).not.toHaveBeenCalled();
    expect(db.workroomActivity.create).not.toHaveBeenCalled();
  });

  it("answers a refused rebind through adopt_worktree with the reason and no write", async () => {
    const db = database(stackedRoom());
    const result = await adoptWorktree({
      db: db as unknown as CapsuleDb, userId: "user-1", context: undefined,
      bindingReader, resolveActor: async () => human, verifyBaseAncestry: async () => false, params: handlerParams,
    });
    expect(result).toMatchObject({ success: false, error: "base_rebind_refused", data: { reason: "base_not_ancestor", capsuleId: "WC-808C63F2" } });
    expect(db.workroom.update).not.toHaveBeenCalled();
  });
});
