// BI-BC3CB9E7 - the other half of WC-808C63F2: until the room's base is
// rebound, the exact-head PR to main is skipped as stale; after the governed
// rebind it binds to the same room. A wrong head or wrong base still does not.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPullRequestObservation } from "@/lib/contributor-change-lanes/pull-request-observation";

const mocks = vi.hoisted(() => ({
  run: vi.fn(), snapshots: vi.fn(), rooms: vi.fn(), roomFindFirst: vi.fn(), roomCreate: vi.fn(), update: vi.fn(),
  journal: vi.fn(), relationCreateMany: vi.fn(), transaction: vi.fn(), storefrontConfig: vi.fn(), organization: vi.fn(),
  platformDevConfig: vi.fn(), principalAlias: vi.fn(), user: vi.fn(), participants: vi.fn(), participantCreate: vi.fn(), participantUpdate: vi.fn(),
}));
vi.mock("@dpf/db", () => ({ prisma: {
  contributorInventorySyncRun: { findUnique: mocks.run },
  contributorInventorySnapshot: { findMany: mocks.snapshots },
  workroom: { findMany: mocks.rooms, findFirst: mocks.roomFindFirst, create: mocks.roomCreate },
  storefrontConfig: { findFirst: mocks.storefrontConfig },
  organization: { findFirst: mocks.organization },
  principalAlias: { findFirst: mocks.principalAlias },
  user: { findFirst: mocks.user },
  platformDevConfig: { findUnique: mocks.platformDevConfig },
  $transaction: mocks.transaction,
} }));
vi.mock("@/lib/portal-context/invalidation", () => ({ revalidatePortalContext: vi.fn() }));
vi.mock("./capsule-workitem-anchor.server", () => ({ ensureCapsuleWorkItemAnchorNonFatal: vi.fn() }));

import { reconcileInventoryPullRequestBindings } from "./pull-request-binding-runtime";
import { adoptWorktreeCapsule, type CapsuleDb } from "./work-capsule-store";

const now = new Date("2026-12-02T20:00:00.000Z");
const repository = "example/platform";
const HEAD = "9".repeat(40);
const MAIN_SHA = "c".repeat(40);
const observation = createPullRequestObservation({
  repositoryFullName: repository, number: 7330, url: `https://github.com/${repository}/pull/7330`,
  title: "Stacked child", headBranch: "fix/stacked-child", headSha: HEAD,
  state: "open", isDraft: false, mergeStateStatus: null, mergeCommitSha: null, mergedAt: null,
  providerUpdatedAt: now.toISOString(), observedAt: now.toISOString(),
});
const openRow = (baseBranch = "main") => ({
  sourceKey: String(observation.number), payload: observation,
  custodySource: { baseBranch, baseSha: MAIN_SHA, headRepositoryFullName: repository, authorLogin: "dev", authorType: "User" },
});
const staleRoom = {
  id: "room-row", capsuleId: "WC-808C63F2", status: "ready", repositoryFullName: repository, headBranch: "fix/stacked-child",
  baseBranch: "fix/toolchain-origin-fallback", baseSha: "b".repeat(40), headSha: HEAD, backlogItemId: "BI-8DA00BE3",
  executorKind: "claude-desktop", executorRef: "session-1", leaseHolderPrincipalId: "HUMAN", createdByPrincipalId: "ASSISTANT",
  worktreePath: "/w", leaseExpiresAt: new Date(Date.now() + 600_000),
  requestedByPrincipalId: "HUMAN", pullRequestNumber: null, pullRequestUrl: null, workspaceState: {}, scopeClaims: [], updatedAt: now,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.run.mockResolvedValue({ completedAt: now, perSourceResult: { "github-pr": { ok: true, snapshotRunId: "retained-run" } } });
  mocks.snapshots.mockResolvedValue([{ payload: observation }]);
  mocks.roomFindFirst.mockResolvedValue(null);
  mocks.update.mockResolvedValue({ count: 1 });
  mocks.relationCreateMany.mockResolvedValue({ count: 1 });
  mocks.storefrontConfig.mockResolvedValue({ archetype: { category: "software-platform" } });
  mocks.organization.mockResolvedValue({ topAccountablePrincipalId: "principal-owner" });
  mocks.principalAlias.mockResolvedValue(null);
  mocks.user.mockResolvedValue(null);
  mocks.participants.mockResolvedValue([]);
  mocks.platformDevConfig.mockResolvedValue({ upstreamRemoteUrl: `https://github.com/${repository}.git` });
  mocks.transaction.mockImplementation(async (fn) => fn({
    workroom: { findFirst: mocks.roomFindFirst, create: mocks.roomCreate, updateMany: mocks.update },
    workroomActivity: { create: mocks.journal },
    workroomRelation: { createMany: mocks.relationCreateMany },
    principalAlias: { findFirst: mocks.principalAlias }, user: { findFirst: mocks.user },
    workroomParticipant: { findMany: mocks.participants, create: mocks.participantCreate, update: mocks.participantUpdate },
  }));
});

/** The room as the governed rebind leaves it, read from the store's own write. */
async function roomAfterRebind() {
  const db = {
    workroom: {
      findFirst: vi.fn(async () => staleRoom), findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null), create: vi.fn(),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...staleRoom, ...data })),
    },
    workroomActivity: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };
  return adoptWorktreeCapsule({
    db: db as unknown as CapsuleDb,
    allowBaseRebind: true,
    input: { title: "t", objective: "o", repositoryFullName: repository, headBranch: "fix/stacked-child", worktreePath: "/w",
      backlogItemId: "BI-8DA00BE3", executorKind: "claude-desktop", executorRef: "session-1", baseBranch: "main", baseSha: MAIN_SHA, headSha: HEAD },
    actor: { userId: "u", agentId: "a", principalId: "HUMAN", agentPrincipalId: "ASSISTANT" },
    verifyBaseAncestry: async () => true,
  });
}

describe("PR binding after a governed base rebind (BI-BC3CB9E7)", () => {
  it("skips the room as stale before the rebind, and binds the same room to the exact-head main PR after it", async () => {
    // Inventory reconciliation only takes over rooms after the writer's lease ends.
    mocks.rooms.mockResolvedValue([{ ...staleRoom, leaseExpiresAt: now }]);
    expect(await reconcileInventoryPullRequestBindings("run", now, { ok: true, rows: [openRow()] })).toMatchObject({ bound: 0 });
    expect(mocks.update).not.toHaveBeenCalled();

    const rebound = await roomAfterRebind();
    expect(rebound).toMatchObject({ capsuleId: "WC-808C63F2", baseBranch: "main", headSha: HEAD });
    mocks.rooms.mockResolvedValue([{ ...rebound, leaseExpiresAt: now }]);
    const result = await reconcileInventoryPullRequestBindings("run", now, { ok: true, rows: [openRow()] });
    expect(result).toMatchObject({ bound: 1 });
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ pullRequestNumber: 7330 }) }));
  });

  it("still refuses a rebound room when the PR head or base differs", async () => {
    const rebound = await roomAfterRebind();
    mocks.rooms.mockResolvedValue([{ ...rebound, headSha: "8".repeat(40), leaseExpiresAt: now }]);
    expect(await reconcileInventoryPullRequestBindings("run", now, { ok: true, rows: [openRow()] })).toMatchObject({ bound: 0 });
    mocks.rooms.mockResolvedValue([{ ...rebound, leaseExpiresAt: now }]);
    expect(await reconcileInventoryPullRequestBindings("run", now, { ok: true, rows: [openRow("release")] })).toMatchObject({ bound: 0 });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
