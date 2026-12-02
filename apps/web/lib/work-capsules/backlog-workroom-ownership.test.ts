import { describe, expect, it, vi } from "vitest";
import { createPullRequestObservation } from "@/lib/contributor-change-lanes/pull-request-observation";

import {
  BacklogItemAlreadyClaimedError,
  assertBacklogWorkroomClaimAvailable,
  activeWorkroomsByBacklogItem,
  loadBacklogWorkroomOwnership,
  lockBacklogItemForClaim,
} from "./backlog-workroom-ownership";

const now = new Date("2026-08-31T18:00:00.000Z");

function room(overrides: Record<string, unknown> = {}) {
  return {
    capsuleId: "WC-LIVE",
    title: "Live work",
    status: "working",
    source: "external-adoption",
    backlogItemId: "BI-ONE",
    repositoryFullName: "org/repo",
    executorKind: "codex-desktop",
    executorRef: "session-one",
    leaseHolderPrincipalId: "PRN-ONE",
    headBranch: "fix/one",
    worktreePath: "/worktrees/one",
    pullRequestUrl: null,
    pullRequestNumber: null,
    leaseExpiresAt: new Date("2026-08-31T19:00:00.000Z"),
    lastSyncedAt: null,
    updatedAt: now,
    featureBuildId: null,
    ...overrides,
  };
}

const liveSummary = {
  capsuleId: "WC-LIVE", title: "Live work", status: "working", backlogItemId: "BI-ONE",
  repositoryFullName: "org/repo", headBranch: "fix/one",
  worktreePath: "/worktrees/one", executorKind: "codex-desktop", executorRef: "session-one",
  leaseHolderPrincipalId: "PRN-ONE", leaseExpiresAt: "2026-08-31T19:00:00.000Z",
  liveness: "live", isLive: true, livenessReason: "Lease valid.", trueLivenessAt: now.toISOString(),
};

describe("backlog Workroom ownership", () => {
  it("uses canonical liveness and retains dead rooms as history", async () => {
    const db = {
      workroom: { findMany: vi.fn().mockResolvedValue([
        room(),
        room({ capsuleId: "WC-DEAD", headBranch: "fix/dead", leaseExpiresAt: new Date("2026-08-30T00:00:00.000Z") }), // >24h before now — past the resume grace
      ]) },
      featureBuild: { findMany: vi.fn().mockResolvedValue([]) },
      nonProductionEnvironmentLease: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const ownership = await loadBacklogWorkroomOwnership(db, "BI-ONE", now);

    expect(db.workroom.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { backlogItemId: { in: ["BI-ONE"] }, archivedAt: null },
    }));
    expect(ownership.workrooms).toHaveLength(2);
    expect(ownership.liveWorkrooms.map((entry) => entry.capsuleId)).toEqual(["WC-LIVE"]);
    expect(ownership.liveWorkrooms[0]).toMatchObject({
      title: "Live work",
      status: "working",
      backlogItemId: "BI-ONE",
    });
    expect(ownership.workrooms[1]).toMatchObject({ capsuleId: "WC-DEAD", isLive: false, liveness: "lease-expired" });
  });

  it.each([
    { liveLease: false, changed: "none", held: false },
    { liveLease: true, changed: "none", held: false },
    { liveLease: false, changed: "unbound", held: false },
    { liveLease: false, changed: "head", held: true },
    { liveLease: true, changed: "head-refreshed-unbound", held: true },
    { liveLease: true, changed: "new-edit", held: true },
    { liveLease: false, changed: "fingerprint", held: true },
  ])("admits successors only for an unchanged settled source (%j)", async ({ liveLease, changed, held }) => {
    const headSha = "b".repeat(40);
    const url = "https://github.com/org/repo/pull/8";
    const mergedAt = "2026-08-31T16:00:00.000Z";
    const observation = createPullRequestObservation({
      repositoryFullName: "org/repo", number: 8, url, title: "First slice", headBranch: "fix/one", headSha,
      state: "merged", isDraft: false, mergeStateStatus: null, mergeCommitSha: "c".repeat(40), mergedAt,
      providerUpdatedAt: mergedAt, observedAt: mergedAt,
    });
    const baseline = room({
      headSha: changed === "head" || changed === "head-refreshed-unbound" ? "f".repeat(40) : headSha,
      baseSha: "a".repeat(40), pullRequestUrl: changed.endsWith("unbound") ? null : url,
      pullRequestNumber: changed.endsWith("unbound") ? null : 8,
      scopeClaims: changed === "new-edit" ? [{ kind: "path", value: "new.ts", intent: "edit", recordedAt: now.toISOString(),
        recordedByPrincipalId: "fixture-principal", releaseEpoch: "00000000-0000-4000-8000-000000000001" }] : [],
      workspaceState: { exactMergedPrScope: changed === "fingerprint"
        ? { ...observation, observationFingerprint: "f".repeat(64) } : observation },
      leaseExpiresAt: new Date(+now + (liveLease ? 60_000 : -60_000)),
    });
    const db = { workroom: { findMany: async () => [baseline] }, featureBuild: { findMany: async () => [] } };
    const ownership = await loadBacklogWorkroomOwnership(db, "BI-ONE", now);
    expect(ownership.workrooms[0]).toMatchObject({ status: "working", isLive: held,
      liveness: held ? (liveLease ? "leased-idle" : "paused") : "delivered" });
    const admit = () => assertBacklogWorkroomClaimAvailable({
      backlogItemId: "BI-ONE", liveWorkrooms: ownership.liveWorkrooms, repositoryFullName: "org/repo",
      headBranch: "fix/next", force: false, overrideReason: null,
    });
    if (held) expect(admit).toThrow(BacklogItemAlreadyClaimedError);
    else expect(admit()).toEqual({ overrideConflicts: [] });
  });

  it("groups active ownership by both semantic and row BacklogItem identity", () => {
    const byItem = activeWorkroomsByBacklogItem(
      [
        { id: "row-one", itemId: "BI-ONE" },
        { id: "row-two", itemId: "BI-TWO" },
      ],
      [
        liveSummary,
        { ...liveSummary, capsuleId: "WC-ROW", backlogItemId: "row-two", headBranch: "fix/two" },
        { ...liveSummary, capsuleId: "WC-DEAD", backlogItemId: "BI-ONE", isLive: false },
      ],
    );

    expect(byItem.get("BI-ONE")?.map((room) => room.capsuleId)).toEqual(["WC-LIVE"]);
    expect(byItem.get("BI-TWO")?.map((room) => room.capsuleId)).toEqual(["WC-ROW"]);
  });

  it("refuses a different live Workroom before adoption", () => {
    const live = [liveSummary];

    expect(() => assertBacklogWorkroomClaimAvailable({
      backlogItemId: "BI-ONE",
      liveWorkrooms: live,
      repositoryFullName: "org/repo",
      headBranch: "fix/two",
      force: false,
      overrideReason: null,
    })).toThrow(BacklogItemAlreadyClaimedError);
  });

  it.each([
    { status: "working", minutes: 60, liveness: "live" },
    { status: "ready", minutes: 60, liveness: "leased-idle" },
    { status: "ready", minutes: -1, liveness: "paused" },
  ])("does not treat a $liveness source inquiry as an implementation claim", async ({ status, minutes, liveness }) => {
    const inquiry = room({ capsuleId: "WC-INQUIRY", status,
      headBranch: null, baseSha: null, headSha: null, worktreePath: null,
      scopeClaims: [{ workShape: "source-inquiry@1.0.0" }],
      lastSyncedAt: status === "working" ? now : null,
      leaseExpiresAt: new Date(now.getTime() + minutes * 60_000) });
    const rows = [inquiry];
    const db = { workroom: { findMany: async () => rows }, featureBuild: { findMany: async () => [] } };
    const assertClaim = async () => assertBacklogWorkroomClaimAvailable({
      backlogItemId: "BI-ONE", liveWorkrooms: (await loadBacklogWorkroomOwnership(db, "BI-ONE", now)).liveWorkrooms,
      repositoryFullName: "org/repo", headBranch: "fix/next", force: false, overrideReason: null,
    });
    expect((await loadBacklogWorkroomOwnership(db, "BI-ONE", now)).workrooms[0])
      .toMatchObject({ capsuleId: "WC-INQUIRY", isLive: true, liveness });
    await expect(assertClaim()).resolves.toEqual({ overrideConflicts: [] });

    rows.push(room({ capsuleId: "WC-PAUSED-WRITER", leaseExpiresAt: new Date(now.getTime() - 60_000) }));
    await expect(assertClaim()).rejects.toMatchObject({
      liveWorkrooms: [expect.objectContaining({ capsuleId: "WC-PAUSED-WRITER", liveness: "paused" })],
    });
  });

  it("allows exact Workroom idempotency and reasoned override only", () => {
    const live = [liveSummary];

    expect(assertBacklogWorkroomClaimAvailable({
      backlogItemId: "BI-ONE", liveWorkrooms: live, repositoryFullName: "org/repo",
      headBranch: "fix/one", force: false, overrideReason: null,
    })).toEqual({ overrideConflicts: [] });
    expect(() => assertBacklogWorkroomClaimAvailable({
      backlogItemId: "BI-ONE", liveWorkrooms: live, repositoryFullName: "org/repo",
      headBranch: "fix/two", force: true, overrideReason: null,
    })).toThrow(/overrideReason/);
    expect(assertBacklogWorkroomClaimAvailable({
      backlogItemId: "BI-ONE", liveWorkrooms: live, repositoryFullName: "org/repo",
      headBranch: "fix/two", force: true, overrideReason: "Split independent acceptance lanes.",
    })).toEqual({ overrideConflicts: live });
  });

  it("locks the canonical BacklogItem row before ownership evaluation", async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ id: "row-bi-one" }]);

    await lockBacklogItemForClaim({ $queryRaw: queryRaw }, "row-bi-one");

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(queryRaw.mock.calls[0]?.[0].join(" ")).toContain('FROM "BacklogItem"');
    expect(queryRaw.mock.calls[0]?.[0].join(" ")).toContain("FOR UPDATE");
    expect(queryRaw.mock.calls[0]?.[1]).toBe("row-bi-one");
  });
});

describe("workShape on the ownership summary (BI-D03BE728)", () => {
  it("names the room's delivery shape from its scopeClaims and null when none is declared", async () => {
    const { loadBacklogWorkroomOwnership } = await import("./backlog-workroom-ownership");
    const rows = [
      { capsuleId: "WC-S", title: "t", status: "ready", backlogItemId: "BI-1", scopeClaims: [{ workShape: "delivery-medium@1.0.0", recordedAt: "x", source: "declared" }], leaseExpiresAt: new Date(Date.now() + 60_000), archivedAt: null },
      { capsuleId: "WC-U", title: "t", status: "ready", backlogItemId: "BI-1", scopeClaims: [], leaseExpiresAt: new Date(Date.now() + 60_000), archivedAt: null },
    ];
    const db = { workroom: { findMany: async () => rows }, featureBuild: { findMany: async () => [] } };
    const { workrooms } = await loadBacklogWorkroomOwnership(db as never, "BI-1");
    expect(workrooms.map((room) => [room.capsuleId, room.workShape ?? null])).toEqual([["WC-S", "delivery-medium@1.0.0"], ["WC-U", null]]);
  });
});
