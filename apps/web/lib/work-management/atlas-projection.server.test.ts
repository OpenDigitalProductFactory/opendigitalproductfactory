import { describe, expect, it, vi } from "vitest";

const loadCapsuleLivenessInventory = vi.fn();
const loadRoomAccountabilityBatch = vi.fn();
vi.mock("@/lib/work-capsules/liveness-inventory", () => ({ loadCapsuleLivenessInventory }));
vi.mock("@/lib/work-management/room-workforce.server", () => ({ loadRoomAccountabilityBatch }));

const { loadAtlasPicture } = await import("./atlas-projection.server");

const owner = { accountability: { state: "resolved", principalId: "P-1", source: "organization-owner", inheritedFrom: [] }, accountableDisplayName: "Mark" };

function inventoryRow(i: number) {
  return {
    id: `row-${i}`, capsuleId: `WC-${i}`, title: `Room ${i}`, status: "working", liveness: "live", isLive: true,
    portfolioRole: null, trueLivenessAt: "2026-11-03T17:00:00.000Z",
    drive: { action: null, reason: null, attentionRecorded: false, stageKey: i === 0 ? "implement" : null },
  };
}

describe("loadAtlasPicture", () => {
  it("carries qualified inventory actions for one selection without another inventory read", async () => {
    const selected = { ...inventoryRow(0), executorKind: "codex-desktop", drive: { action: "attention", reason: "decision", attentionRecorded: true, stageKey: "implement" }, decisions: [{ title: "Recorded question", condition: "Choose the recorded option" }], recovery: { command: "PRIVATE-COMMAND" } };
    loadCapsuleLivenessInventory.mockClear();
    loadCapsuleLivenessInventory.mockResolvedValueOnce({ capsulesAll: [selected, inventoryRow(1)], livenessSummary: {} });
    loadRoomAccountabilityBatch.mockResolvedValueOnce(new Map([["row-0", owner]]));
    const picture = await loadAtlasPicture({} as never, { selectedCapsuleId: "WC-0" });
    expect(picture.rooms[0]).toMatchObject({ action: { actor: "inventory.actor.decisionOwner", instruction: "inventory.action.decision", detail: "Recorded question: Choose the recorded option", decisionRecorded: true }, nextAction: "inventory.nextAction.decision" });
    expect(picture.rooms[1]).not.toHaveProperty("action");
    expect(loadCapsuleLivenessInventory).toHaveBeenCalledTimes(1);
    expect(loadCapsuleLivenessInventory).toHaveBeenCalledWith({}, { where: { archivedAt: null }, take: 2001, portalSummary: true });
    expect(JSON.stringify(picture)).not.toContain("PRIVATE-COMMAND");
  });

  it("reads every open room past the old 200-room cap, through the shared inventory", async () => {
    loadCapsuleLivenessInventory.mockResolvedValueOnce({ capsulesAll: Array.from({ length: 250 }, (_, i) => inventoryRow(i)), livenessSummary: {} });
    loadRoomAccountabilityBatch.mockResolvedValueOnce(new Map([["row-0", owner]]));
    const picture = await loadAtlasPicture({} as never);
    expect(loadCapsuleLivenessInventory).toHaveBeenCalledWith({}, expect.objectContaining({
      where: { archivedAt: null }, take: 2001, portalSummary: true,
    }));
    expect(picture.total).toBe(250);
    expect(picture.truncated).toBe(false);
    expect(picture.rooms[0]).toMatchObject({ capsuleId: "WC-0", owner: "Mark", stage: "implement", portfolio: "unplaced", health: "working" });
  });

  it("reports truncation when more rooms exist than the limit", async () => {
    loadCapsuleLivenessInventory.mockResolvedValueOnce({ capsulesAll: Array.from({ length: 4 }, (_, i) => inventoryRow(i)), livenessSummary: {} });
    loadRoomAccountabilityBatch.mockResolvedValueOnce(new Map());
    const picture = await loadAtlasPicture({} as never, { limit: 3, portfolioRole: "foundational" });
    expect(loadCapsuleLivenessInventory).toHaveBeenLastCalledWith({}, expect.objectContaining({
      where: { archivedAt: null, portfolioRole: "foundational" }, take: 4,
    }));
    expect(picture).toMatchObject({ total: 3, truncated: true });
  });

  it("reads each room's declared shape in one bounded query (BI-3791FDD8)", async () => {
    loadCapsuleLivenessInventory.mockResolvedValueOnce({ capsulesAll: [inventoryRow(0), inventoryRow(1)], livenessSummary: {} });
    loadRoomAccountabilityBatch.mockResolvedValueOnce(new Map());
    const findMany = vi.fn(async () => [{ capsuleId: "WC-0", scopeClaims: [{ workShape: "delivery-small@1.0.0" }] }]);
    const picture = await loadAtlasPicture({ workroom: { findMany } } as never);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({ where: { capsuleId: { in: ["WC-0", "WC-1"] } }, select: { capsuleId: true, scopeClaims: true, outcomeAnchor: true } });
    expect(picture.rooms[0]).toMatchObject({ capsuleId: "WC-0", shape: "delivery-small" });
    expect(picture.rooms[1]).not.toHaveProperty("shape");
  });
});

function edge(dependent: number, blocker: number, kind: "depends_on" | "blocks" = "depends_on") {
  const [from, to] = kind === "depends_on" ? [dependent, blocker] : [blocker, dependent];
  return {
    relation: kind, fromWorkroom: { capsuleId: `WC-${from}` }, toWorkroom: { capsuleId: `WC-${to}` },
    holdKind: "source", resolverRef: `WC-${blocker}`, wakeCondition: "child-completion",
  };
}

describe("Atlas dependency observations", () => {
  function fixture(relations: ReturnType<typeof edge>[]) {
    loadCapsuleLivenessInventory.mockResolvedValueOnce({ capsulesAll: [0, 1, 2, 3].map(inventoryRow), livenessSummary: {} });
    loadRoomAccountabilityBatch.mockResolvedValueOnce(new Map());
    return { workroomRelation: { findMany: vi.fn(async () => relations) } };
  }

  it("counts a shared deepest blocker once, even when both directions describe the same hold", async () => {
    const db = fixture([edge(0, 2), edge(0, 2, "blocks"), edge(1, 2, "blocks"), edge(2, 3)]);
    const picture = await loadAtlasPicture(db as never);
    expect(picture).toMatchObject({ dependencySummary: { activeRootCount: 1, cycle: false, complete: true } });
    expect(picture.rooms[0]).toMatchObject({ blockedBy: [{ capsuleId: "WC-2", holdKind: "source", resolverRef: "WC-2", wakeCondition: "child-completion" }], activeRoots: ["WC-3"] });
    expect(picture.rooms[1]).toMatchObject({ activeRoots: ["WC-3"] });
    expect(picture.rooms[2]).toMatchObject({ activeRoots: ["WC-3"] });
  });

  it("flags a reachable cycle without inventing a terminal root or parking its members", async () => {
    const db = fixture([edge(0, 1), edge(1, 2), edge(2, 1, "blocks")]);
    const picture = await loadAtlasPicture(db as never);
    expect(picture).toMatchObject({ dependencySummary: { activeRootCount: 0, cycle: true, complete: true } });
    expect(picture.rooms.slice(0, 3)).toEqual(expect.arrayContaining([0, 1, 2].map(i =>
      expect.objectContaining({ capsuleId: `WC-${i}`, dependencyCycle: true, activeRoots: [] }),
    )));
    expect(loadCapsuleLivenessInventory.mock.lastCall?.[1].parkedCapsuleIds).toBeUndefined();
  });

  it("asks the inventory to leave parked work unexpanded until its blocking edge clears", async () => {
    for (const relations of [[edge(0, 1)], [edge(0, 1)], []]) {
      await loadAtlasPicture(fixture(relations) as never);
      expect(loadCapsuleLivenessInventory.mock.lastCall?.[1].parkedCapsuleIds)
        .toEqual(relations.length ? ["WC-0"] : undefined);
    }
  });
});

it("applies the caller's room scope to both edge endpoints", async () => {
  loadCapsuleLivenessInventory.mockResolvedValueOnce({ capsulesAll: [], livenessSummary: {} });
  loadRoomAccountabilityBatch.mockResolvedValueOnce(new Map());
  const findMany = vi.fn(async () => []);
  const ownerScope = { AND: [{ OR: [{ createdByPrincipalId: "P-visible" }] }] };
  const picture = await loadAtlasPicture({ workroomRelation: { findMany } } as never, { ownerScope });
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
    fromWorkroom: expect.objectContaining(ownerScope), toWorkroom: expect.objectContaining(ownerScope),
  }) }));
  expect(picture.dependencySummary).toMatchObject({ scope: "caller-visible", complete: true, activeRootCount: 0 });
});

it("flags unavailable graph coverage instead of counting unknown roots as zero", async () => {
  loadCapsuleLivenessInventory.mockResolvedValueOnce({ capsulesAll: [inventoryRow(0)], livenessSummary: {} });
  loadRoomAccountabilityBatch.mockResolvedValueOnce(new Map());
  const findMany = vi.fn().mockRejectedValueOnce(new Error("graph unavailable"));
  const picture = await loadAtlasPicture({ workroomRelation: { findMany } } as never);
  expect(picture.dependencySummary).toMatchObject({ complete: false, activeRootCount: null, cycle: null });
  expect(loadCapsuleLivenessInventory.mock.lastCall?.[1].parkedCapsuleIds).toBeUndefined();
});
