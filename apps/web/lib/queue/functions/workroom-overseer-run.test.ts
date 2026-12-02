// BI-8E1486FA — the overseer duty's cycle, writers and drive wiring.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBuildPrDeliveryState } from "@/lib/build/build-pr-delivery-state";
import { createPullRequestObservation } from "@/lib/contributor-change-lanes/pull-request-observation";
import { detectScopeConflicts } from "@/lib/work-capsules/scope-claim-store";
import { releaseWorkCapsuleScope } from "@/lib/work-capsules/scope-release-store";

const store = vi.hoisted(() => ({
  releaseWorkCapsuleScope: vi.fn<(args: Parameters<typeof releaseWorkCapsuleScope>[0]) => Promise<unknown>>(async () => ({})),
  updateWorkCapsuleStatus: vi.fn(async (_args: { capsuleId: string; status: string }) => ({})),
}));
vi.mock("@/lib/work-capsules/work-capsule-store", () => store);
vi.mock("@/lib/work-capsules/activity-events", () => ({ publishRecordedWorkCapsuleActivity: vi.fn() }));
vi.mock("@/lib/portal-context/invalidation", () => ({ revalidatePortalContext: vi.fn() }));

import { buildWorkShapeClaim } from "@/lib/work-management/workroom-shape-claim";
import { EMPTY_OVERSEER_STATE, WORKROOM_OVERSEER_ACTIVITY_KIND, type OverseerRoom } from "@/lib/work-management/workroom-overseer-duty";
import { runWorkroomDriveJob, type WorkroomDriveEffects, type WorkroomDriveRoom } from "./workroom-drive";
import { createOverseerEffects, loadOverseerRooms, overseerAssigneeOf, runDriveOverseer, runOverseerDuty, toOverseerRoom, type OverseerEffects } from "./workroom-overseer-run";

const NOW = new Date("2026-10-27T12:00:00.000Z");
const DAYS_AGO = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

function overseerRoom(over: Partial<OverseerRoom> = {}): OverseerRoom {
  return {
    id: "row-1", capsuleId: "WC-ROOM1", status: "ready", idempotencyKey: null, shapeKey: "delivery-medium",
    itemKey: "BI-ITEM1", itemStatus: "in-progress", itemEffortSize: "medium", leaseExpiresAt: null, merged: null,
    openPullRequest: false, pullRequestNumber: null, authoredHead: true, hold: null, driveAction: null, driveReason: null,
    assigneePrincipalRef: "PRN-OVERSEER", overseer: EMPTY_OVERSEER_STATE, inScan: true, ...over,
  };
}

/** An in-memory estate the effects write back to, so a second cycle reads the first one's writes. */
function estate(rooms: OverseerRoom[]) {
  const byId = new Map(rooms.map((room) => [room.id, room]));
  const trail: Array<{ roomId: string; rule: string; summary: string }> = [];
  const effects: OverseerEffects = {
    close: vi.fn(async (action) => {
      byId.set(action.room.id, { ...action.room, status: "archived" });
      trail.push({ roomId: action.room.id, rule: action.rule, summary: action.summary });
      return true;
    }),
    record: vi.fn(async (action) => {
      byId.set(action.room.id, { ...action.room, overseer: action.next });
      trail.push({ roomId: action.room.id, rule: action.rule, summary: action.summary });
      return true;
    }),
  };
  return { byId, trail, effects, loadRooms: async () => [...byId.values()] };
}

describe("runOverseerDuty", () => {
  it("acts once per room, names the rule on the trail, and does nothing on the second cycle", async () => {
    const world = estate([
      overseerRoom({ id: "done", capsuleId: "WC-DONE", itemKey: "BI-DONE", itemStatus: "done", merged: true }),
      overseerRoom({ id: "stale", capsuleId: "WC-STALE", itemKey: "BI-STALE", merged: false, leaseExpiresAt: DAYS_AGO(6) }),
      overseerRoom({ id: "quiet", capsuleId: "WC-QUIET", itemKey: "BI-QUIET" }),
    ]);
    const first = await runOverseerDuty({ now: NOW, dryRun: false, loadRooms: world.loadRooms, effects: world.effects, log: () => {} });
    expect(first.fired).toMatchObject({ R1: 1, R3: 1 });
    expect(first.closedRoomIds).toEqual(["done"]);
    expect(world.trail.map((row) => [row.roomId, row.rule])).toEqual([["done", "R1"], ["stale", "R3"]]);
    expect(world.trail.every((row) => row.summary.startsWith(`Overseer ${row.rule}`))).toBe(true);

    const second = await runOverseerDuty({ now: NOW, dryRun: false, loadRooms: world.loadRooms, effects: world.effects, log: () => {} });
    expect(second.fired).toEqual({ R1: 0, R2: 0, R3: 0, R4: 0, R5: 0, R6: 0 });
    expect(second.cleared).toBe(0);
    expect(world.trail).toHaveLength(2);
  });

  it("raises one attention item per room however many cycles see it", async () => {
    const world = estate([overseerRoom({ merged: false, leaseExpiresAt: DAYS_AGO(6) })]);
    for (let cycle = 0; cycle < 4; cycle += 1) {
      await runOverseerDuty({ now: NOW, dryRun: false, loadRooms: world.loadRooms, effects: world.effects, log: () => {} });
    }
    expect(world.effects.record).toHaveBeenCalledTimes(1);
    expect(world.byId.get("row-1")?.overseer.attention?.rule).toBe("R3");
  });

  it("logs the summary and writes nothing on a dry run", async () => {
    const world = estate([overseerRoom({ itemStatus: "done" })]);
    const log = vi.fn();
    const summary = await runOverseerDuty({ now: NOW, dryRun: true, loadRooms: world.loadRooms, effects: world.effects, log });
    expect(summary.fired.R1).toBe(1);
    expect(world.effects.close).not.toHaveBeenCalled();
    expect(summary.closedRoomIds).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[workroom-overseer] dry-run considered=1 R1=1"));
  });

  it("counts a refused or failing writer and goes on to the next room", async () => {
    const world = estate([overseerRoom({ itemStatus: "done" }), overseerRoom({ id: "b", capsuleId: "WC-B", itemKey: "BI-B", itemStatus: "retired" })]);
    world.effects.close = vi.fn().mockRejectedValueOnce(new Error("cas lost")).mockResolvedValueOnce(true);
    const summary = await runOverseerDuty({ now: NOW, dryRun: false, loadRooms: world.loadRooms, effects: world.effects, log: () => {} });
    expect(summary.refused).toBe(1);
    expect(summary.closedRoomIds).toEqual(["b"]);
  });
});

describe("reading a room", () => {
  const row = {
    id: "row-1", capsuleId: "WC-ROOM1", title: "t", status: "ready", source: "external-adoption", executorKind: "claude-desktop",
    idempotencyKey: null, scopeClaims: [buildWorkShapeClaim({ key: "delivery-medium", version: "1.0.0" })],
    workspaceState: { workroomDrive: { action: "attention", reason: "role_stage", conformance: { processOverseerPrincipalRef: "PRN-PO" },
      hold: { key: "attention|role_stage|design-note", since: "2026-10-20T00:00:00.000Z", ticks: 9 } } },
    backlogItemId: "row-item", leaseExpiresAt: null, lastSyncedAt: null, updatedAt: NOW, repositoryFullName: "o/r", headBranch: "feat/x",
    headSha: "a".repeat(40), baseSha: "a".repeat(40), pullRequestNumber: null, pullRequestUrl: null, worktreePath: null, featureBuildId: null,
    participants: [{ roles: ["accountable"], principal: { principalId: "PRN-ACC" } }],
  };

  it("maps the item, merge state, hold and overseer", () => {
    const room = toOverseerRoom(row, { id: "row-item", itemId: "BI-ITEM1", status: "done", effortSize: null },
      { deliveredSignal: { merged: true }, pullRequestObservation: null }, true);
    expect(room).toMatchObject({ itemKey: "BI-ITEM1", itemStatus: "done", itemEffortSize: null, merged: true, openPullRequest: false,
      shapeKey: "delivery-medium", driveAction: "attention", assigneePrincipalRef: "PRN-PO", inScan: true });
    expect(room.hold?.ticks).toBe(9);
    // A head equal to the claim-time base is not an authored head (BI-A7797C2C).
    expect(room.authoredHead).toBe(false);
  });

  it("reads an open PR observation as an open pull request", () => {
    const observedAt = NOW;
    expect(toOverseerRoom(row, null, { deliveredSignal: null, pullRequestObservation: { state: "open", observedAt } }, true).openPullRequest).toBe(true);
  });

  it("reads unknown merge state as unknown, never as unmerged", () => {
    expect(toOverseerRoom(row, null, { deliveredSignal: null, pullRequestObservation: null }, true).merged).toBeNull();
  });

  it("falls back from the recorded Process Overseer to the coordinator, then the accountable participant", () => {
    expect(overseerAssigneeOf({ workspaceState: {}, participants: row.participants })).toBe("PRN-ACC");
    expect(overseerAssigneeOf({ workspaceState: {}, participants: [
      { roles: ["accountable"], principal: { principalId: "PRN-ACC" } }, { roles: ["coordinator"], principal: { principalId: "PRN-CO" } },
    ] })).toBe("PRN-CO");
    expect(overseerAssigneeOf({ workspaceState: {}, participants: [] })).toBeNull();
  });
});

describe("the governed writers", () => {
  beforeEach(() => {
    store.releaseWorkCapsuleScope.mockClear();
    store.updateWorkCapsuleStatus.mockClear();
  });

  function fakeDb(current: Record<string, unknown>) {
    const activity: Array<Record<string, unknown>> = [];
    const db = {
      workroom: {
        findUnique: vi.fn(async () => current),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(),
      },
      workroomActivity: { create: vi.fn(async (args: { data: Record<string, unknown> }) => { activity.push(args.data); return { id: `act-${activity.length}` }; }) },
      backlogItem: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    } as Record<string, unknown> & { workroom: { updateMany: ReturnType<typeof vi.fn> } };
    (db as Record<string, unknown>).$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
    return { db, activity };
  }

  it("closes through scope release and the delivered close-out, then writes the rule's trail row", async () => {
    const claim = { kind: "path", value: "apps/web/x.ts", intent: "edit", recordedAt: NOW.toISOString(), recordedByPrincipalId: "PRN-1", releaseEpoch: "00000000-0000-4000-8000-000000000001" };
    const { db, activity } = fakeDb({ id: "row-1", status: "ready", scopeClaims: [claim], updatedAt: NOW });
    const effects = createOverseerEffects(async () => db as never);
    const ok = await effects.close({ kind: "close", rule: "R1", room: overseerRoom({ scopeSnapshot: { scopeClaims: [claim], updatedAt: NOW } }), summary: "Overseer R1: done.", facts: {} }, NOW);
    expect(ok).toBe(true);
    expect(store.releaseWorkCapsuleScope).toHaveBeenCalledWith(expect.objectContaining({ capsuleId: "WC-ROOM1", expectedRoomId: "row-1", claims: [expect.objectContaining({ kind: "path", value: "apps/web/x.ts", releaseEpoch: claim.releaseEpoch })] }));
    expect(store.updateWorkCapsuleStatus).toHaveBeenCalledWith(expect.objectContaining({ capsuleId: "WC-ROOM1", status: "archived", reason: "Overseer R1: done." }));
    expect(activity[0]).toMatchObject({ kind: WORKROOM_OVERSEER_ACTIVITY_KIND, payload: { rule: "R1", action: "close" } });
  });

  it("does not recapture a newer claim when an old close plan executes", async () => {
    const original = { kind: "path", value: "apps/web/x.ts", intent: "edit", recordedAt: NOW.toISOString(), recordedByPrincipalId: "PRN-1", releaseEpoch: "00000000-0000-4000-8000-000000000001" };
    const newer = { ...original, releaseEpoch: "00000000-0000-4000-8000-000000000002" };
    const { db } = fakeDb({ id: "row-1", status: "ready", updatedAt: NOW, scopeClaims: [newer] });
    const room = { ...overseerRoom(), scopeSnapshot: { updatedAt: NOW, scopeClaims: [original] } };
    expect(await createOverseerEffects(async () => db as never).close({ kind: "close", rule: "R1", room, summary: "old close", facts: {} }, NOW)).toBe(false);
    expect(store.releaseWorkCapsuleScope).not.toHaveBeenCalled();
    expect(store.updateWorkCapsuleStatus).not.toHaveBeenCalled();
  });

  it("does not close a room another writer already closed", async () => {
    const { db } = fakeDb({ id: "row-1", status: "archived", scopeClaims: [] });
    const ok = await createOverseerEffects(async () => db as never)
      .close({ kind: "close", rule: "R2", room: overseerRoom(), summary: "s", facts: {} }, NOW);
    expect(ok).toBe(false);
    expect(store.updateWorkCapsuleStatus).not.toHaveBeenCalled();
  });

  it("records overseer state by compare-and-set, keeping the rest of the workspace", async () => {
    const { db, activity } = fakeDb({ status: "ready", updatedAt: NOW, workspaceState: { workroomDrive: { action: "pause" } } });
    const next = { ...EMPTY_OVERSEER_STATE, needsResume: { since: NOW.toISOString(), leaseExpiredAt: NOW.toISOString() } };
    const ok = await createOverseerEffects(async () => db as never)
      .record({ kind: "route", rule: "R3", room: overseerRoom(), summary: "Overseer R3: s", next, facts: {} }, NOW);
    expect(ok).toBe(true);
    expect(db.workroom.updateMany).toHaveBeenCalledWith({ where: { id: "row-1", updatedAt: NOW },
      data: { workspaceState: { workroomDrive: { action: "pause" }, workroomOverseer: next } } });
    expect(activity[0]).toMatchObject({ kind: WORKROOM_OVERSEER_ACTIVITY_KIND, payload: { rule: "R3", action: "route" } });
  });

  it("refuses when the stored overseer state changed since the cycle read it", async () => {
    const stored = { ...EMPTY_OVERSEER_STATE, needsResume: { since: "x", leaseExpiredAt: "y" } };
    const { db } = fakeDb({ status: "ready", updatedAt: NOW, workspaceState: { workroomOverseer: stored } });
    const ok = await createOverseerEffects(async () => db as never)
      .record({ kind: "route", rule: "R3", room: overseerRoom(), summary: "s", next: EMPTY_OVERSEER_STATE, facts: {} }, NOW);
    expect(ok).toBe(false);
    expect(db.workroom.updateMany).not.toHaveBeenCalled();
  });
});

describe("the drive cycle runs the duty first", () => {
  const SHAPE = "obligation-assurance-watch";
  function driveRoom(id: string): WorkroomDriveRoom {
    return {
      id, capsuleId: `WC-${id}`, scopeClaims: [buildWorkShapeClaim({ key: SHAPE, version: "1.0.0" })], workspaceState: {},
      leaseExpiresAt: null, leaseHolderPrincipalId: null, ownerUserId: "user-1", participants: [], currentStageKey: null,
      receipts: [], budgetUsage: [], stopConditionHits: [], reviewDue: false, substrateReachable: true, substrateEmpty: false,
    };
  }
  const effects = () => ({
    persist: vi.fn<WorkroomDriveEffects["persist"]>(async () => {}),
    acquireLease: vi.fn<WorkroomDriveEffects["acquireLease"]>(async () => "acquired"),
    upsertAgentTask: vi.fn<WorkroomDriveEffects["upsertAgentTask"]>(async () => true),
    deactivateAgentTask: vi.fn<WorkroomDriveEffects["deactivateAgentTask"]>(async () => {}),
  });

  it("does not drive a room the overseer closed, and reports the summary", async () => {
    const fx = effects();
    const overseer = vi.fn(async (ids: readonly string[]) => ({
      dryRun: false, considered: ids.length, fired: { R1: 1, R2: 0, R3: 0, R4: 0, R5: 0, R6: 0 }, cleared: 0, refused: 0, closedRoomIds: ["closed"],
    }));
    const result = await runWorkroomDriveJob(NOW, { listRooms: async () => [driveRoom("closed"), driveRoom("open")], effects: fx, overseer });
    expect(overseer).toHaveBeenCalledWith(["closed", "open"], NOW);
    expect(result.scanned).toBe(1);
    expect(fx.persist.mock.calls.map(([call]) => call.roomId)).not.toContain("closed");
    expect(result.overseer?.fired.R1).toBe(1);
  });

  it("skips the duty for caller-supplied rooms unless one is given, and survives a failing duty", async () => {
    const result = await runWorkroomDriveJob(NOW, { listRooms: async () => [driveRoom("a")], effects: effects() });
    // Absent, not null: a tick the duty did not run reads byte-identical to one before it existed (AC-3C-SEQ-IDENTICAL).
    expect("overseer" in result).toBe(false);
    await expect(runDriveOverseer([{ id: "a" }], NOW, async () => { throw new Error("db down"); })).resolves.toBeNull();
  });

  describe("Build Studio custody", () => {
    type Delivery = ReturnType<typeof createBuildPrDeliveryState>;
    function custodyEstate(options: { observed?: "open" | "stale"; itemStatus?: string; itemReopens?: boolean;
      shaped?: boolean; delivery?: Partial<Delivery>; changedOnLock?: boolean; reboundOnLock?: string;
      newerClaim?: boolean; replacedOnLock?: boolean; readClaim?: boolean; unbound?: boolean;
      custodyLost?: boolean; selectorFails?: boolean; providerMerge?: boolean; noDelivery?: boolean } = {}) {
      const claim = { kind: "path", value: "apps/web/example.ts", intent: "edit", recordedAt: new Date(+NOW + (options.newerClaim ? 1 : -120_000)).toISOString(),
        recordedByPrincipalId: "principal-example", releaseEpoch: "00000000-0000-4000-8000-000000000001" };
      const readClaim = { ...claim, value: "apps/web/notes.ts", intent: "read",
        releaseEpoch: "00000000-0000-4000-8000-000000000003" };
      const room = {
        id: "build-room", capsuleId: "WC-BUILD", title: "Build delivery", status: "working", source: "external-adoption",
        executorKind: options.custodyLost ? "codex-desktop" : "build-studio", idempotencyKey: null,
        scopeClaims: [claim, ...(options.readClaim ? [readClaim] : []), ...(options.shaped ? [buildWorkShapeClaim({ key: "delivery-medium", version: "1.0.0" })] : [])],
        backlogItemId: "BI-BUILD",
        leaseExpiresAt: options.providerMerge ? null : DAYS_AGO(6), lastSyncedAt: null, updatedAt: NOW, repositoryFullName: "example/repo",
        headBranch: "fix/example", baseSha: "a".repeat(40), headSha: "b".repeat(40), pullRequestNumber: 8,
        pullRequestUrl: "https://github.com/example/repo/pull/8", worktreePath: null, featureBuildId: null,
        workspaceState: {
          prDelivery: {
            ...createBuildPrDeliveryState({ repository: "example/repo", prNumber: 8, prUrl: "https://github.com/example/repo/pull/8" }),
            status: options.observed === "open" ? "checking" : "awaiting-release",
            lastReadiness: options.observed === "open" ? "checking" : "merged",
            lastObservedHeadSha: (options.observed === "stale" ? "c" : "b").repeat(40),
            ...options.delivery,
          } satisfies Delivery,
        },
      };
      if (options.noDelivery) Reflect.deleteProperty(room.workspaceState, "prDelivery");
      const mergedAt = new Date(+NOW - 60_000).toISOString();
      const observation = createPullRequestObservation({
        repositoryFullName: options.delivery?.repository ?? room.repositoryFullName,
        number: options.delivery?.prNumber ?? room.pullRequestNumber, url: options.delivery?.prUrl ?? room.pullRequestUrl, title: "First slice",
        headBranch: room.headBranch, headSha: options.observed === "stale" ? "c".repeat(40) : room.headSha,
        state: options.observed === "open" ? "open" : "merged", isDraft: false, mergeStateStatus: null,
        mergeCommitSha: options.observed === "open" ? null : "d".repeat(40), mergedAt: options.observed === "open" ? null : mergedAt,
        providerUpdatedAt: mergedAt, observedAt: NOW.toISOString(),
      });
      if (options.unbound) Object.assign(room, { pullRequestNumber: null, pullRequestUrl: null });
      const item = { id: "item-row", itemId: "BI-BUILD", status: options.itemStatus ?? "done", effortSize: "medium" };
      const trail: Array<Record<string, unknown>> = [];
      const raw = vi.fn(async (query: TemplateStringsArray) => {
        const sql = query.join("?");
        if (sql.includes("FOR SHARE")) return [{ ...item }];
        if (sql.includes("FOR UPDATE")) {
          if (options.changedOnLock) room.headSha = "f".repeat(40);
          if (options.replacedOnLock) room.scopeClaims = [{ ...claim, releaseEpoch: "00000000-0000-4000-8000-000000000002" }];
          if (options.reboundOnLock) room.backlogItemId = options.reboundOnLock;
          return [{ id: room.id }];
        }
        // Let a candidate slip through the selection to exercise the room
        // projection and guarded writer as well as the happy path.
        if (options.selectorFails) throw new Error("custody query unavailable");
        return room.status === "working" ? [{ id: room.id }] : [];
      });
      const tx = {
        $queryRaw: raw,
        workroom: {
          findMany: vi.fn(async ({ where }: { where: { id?: { in?: string[] }; capsuleId?: unknown } }) =>
            (where.id?.in?.includes(room.id) || (where.capsuleId && room.status === "working")) ? [{ ...room }] : []),
          findUnique: vi.fn(async () => ({ ...room })),
          update: vi.fn(async ({ data }: { data: Partial<typeof room> }) => Object.assign(room, data)),
        },
        backlogItem: { findMany: vi.fn(async () => [{ ...item }]) },
        contributorInventorySyncRun: { findFirst: vi.fn(async () => options.providerMerge !== false ? { snapshots: [{ payload: observation }] } : null) },
        workroomActivity: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          trail.push(data);
          return { id: "example-activity" };
        }) },
      };
      const db = { ...tx, $transaction: async (write: (client: typeof tx) => Promise<unknown>) => {
        if (options.itemReopens) item.status = "open";
        return write(tx);
      } };
      store.releaseWorkCapsuleScope.mockReset().mockImplementation(releaseWorkCapsuleScope);
      store.updateWorkCapsuleStatus.mockReset().mockImplementation(async ({ status }) => {
        room.status = status;
        return {};
      });
      const fx = effects();
      const tick = (scan: readonly string[] = [], now = NOW) => runWorkroomDriveJob(now, {
        listRooms: async () => [], effects: fx,
        overseer: () => runOverseerDuty({ now, dryRun: false, loadRooms: () => loadOverseerRooms(db as never, scan, now),
          effects: createOverseerEffects(async () => db as never), log: () => {} }),
      });
      const conflicts = () => detectScopeConflicts({ db: db as never, capsuleId: "WC-NEXT", now: NOW,
        claims: [{ kind: "path", value: claim.value, intent: "edit" }] });
      return { room, item, claim, readClaim, trail, raw, fx, tick, conflicts };
    }

    it("releases exact merged custody for a nonterminal multi-slice item and unblocks the next edit", async () => {
      const world = custodyEstate({ itemStatus: "awaiting-acceptance", providerMerge: true, readClaim: true, shaped: true });
      expect(await world.conflicts()).toHaveLength(1);
      const tick = await world.tick();
      expect(await world.conflicts()).toEqual([]);
      expect(world.room.status).toBe("working");
      expect(world.item.status).toBe("awaiting-acceptance");
      expect(world.room.scopeClaims).toEqual([world.readClaim, expect.objectContaining({ workShape: "delivery-medium@1.0.0" })]);
      expect(world.room.workspaceState).toHaveProperty("exactMergedPrScope.headSha", world.room.headSha);
      await world.tick();
      expect(store.releaseWorkCapsuleScope).toHaveBeenCalledOnce();
      expect(tick.overseer?.closedRoomIds).toEqual([]);
      expect(world.trail).toContainEqual(expect.objectContaining({ kind: WORKROOM_OVERSEER_ACTIVITY_KIND,
        payload: expect.objectContaining({ action: "release" }) }));
      expect(world.fx.upsertAgentTask).not.toHaveBeenCalled();
    });

    it("archives a done custody room from verified provider facts without a delivery projection", async () => {
      const world = custodyEstate({ providerMerge: true, noDelivery: true });
      const tick = await world.tick();
      expect(tick.overseer?.closedRoomIds).toEqual([world.room.id]);
      expect(world.room.status).toBe("archived");
      expect(world.room.scopeClaims).toEqual([]);
      expect(world.trail).toContainEqual(expect.objectContaining({ kind: WORKROOM_OVERSEER_ACTIVITY_KIND,
        payload: expect.objectContaining({ action: "close", rule: "R1" }) }));
      expect(world.fx.upsertAgentTask).not.toHaveBeenCalled();
    });

    it("settles fully unbound custody against verified repository/branch and exact authored head", async () => {
      const world = custodyEstate({ unbound: true, itemStatus: "awaiting-acceptance", providerMerge: true, noDelivery: true });
      const result = await world.tick();
      expect(result.overseer?.fired.R6).toBe(1);
      expect(world.room.scopeClaims).toEqual([]);
      expect(world.room.status).toBe("working");
      expect(world.room.workspaceState).toHaveProperty("exactMergedPrScope.headSha", world.room.headSha);
    });

    it("keeps unbound generic R2 closeout when exact provider head proves a squash merge", async () => {
      const world = custodyEstate({ unbound: true, custodyLost: true, shaped: true, itemStatus: "in-progress" });
      const result = await world.tick([world.room.id]);
      expect(result.overseer?.fired).toMatchObject({ R2: 1, R3: 0 });
      expect(world.room.scopeClaims).toEqual([expect.objectContaining({ workShape: "delivery-medium@1.0.0" })]);
      expect(world.room.status).toBe("archived");
    });

    it("discovers and closes exact merged/done custody outside the generic drive, releasing its original claim once", async () => {
      const world = custodyEstate();
      const first = await world.tick();
      expect(first.overseer?.closedRoomIds).toEqual([world.room.id]);
      expect(world.room.status).toBe("archived");
      expect(world.room.scopeClaims).toEqual([]);
      expect(world.trail).toEqual([
        expect.objectContaining({ kind: "scope-released", payload: { released: [expect.objectContaining(world.claim)] } }),
        expect.objectContaining({ kind: WORKROOM_OVERSEER_ACTIVITY_KIND, payload: expect.objectContaining({ rule: "R1", action: "close" }) }),
      ]);
      expect(world.fx.upsertAgentTask).not.toHaveBeenCalled();
      expect(world.fx.acquireLease).not.toHaveBeenCalled();
      expect(first.plans).toEqual([]);

      const repeat = await world.tick([], new Date(NOW.getTime() + 15 * 60_000));
      expect(repeat.overseer?.closedRoomIds).toEqual([]);
      expect(store.releaseWorkCapsuleScope).toHaveBeenCalledTimes(1);
      expect(store.updateWorkCapsuleStatus).toHaveBeenCalledTimes(1);
      expect(world.trail).toHaveLength(2);
    });

    it.each([
      { observed: "open" as const },
      { observed: "stale" as const },
      { providerMerge: false },
      { newerClaim: true },
      { replacedOnLock: true },
      { delivery: { repository: "different/repo" } },
      { delivery: { prNumber: 9 } },
      { delivery: { prUrl: "https://github.com/example/repo/pull/9" } },
    ])("keeps custody unchanged without exact safe merge scope (%j)", async (options) => {
      const world = custodyEstate({ ...options, shaped: true });
      // A previously selected room may have just changed custodians. That
      // cannot turn an ordinary R1, R2 or R3 rule into a Build Studio writer.
      const result = await world.tick([world.room.id]);
      if (!options.replacedOnLock) expect(result.overseer?.fired.R1).toBe(0);
      expect(result.overseer?.closedRoomIds).toEqual([]);
      expect(world.room.status).toBe("working");
      expect(world.room.scopeClaims[0]).toMatchObject({ value: world.claim.value,
        releaseEpoch: options.replacedOnLock ? "00000000-0000-4000-8000-000000000002" : world.claim.releaseEpoch });
      expect(world.trail).toEqual([]);
      expect(world.fx.upsertAgentTask).not.toHaveBeenCalled();
    });

    it("releases the pre-merge edit but does not archive or settle admission while a newer edit remains", async () => {
      const world = custodyEstate();
      const newer = { ...world.claim, value: "apps/web/next.ts", recordedAt: NOW.toISOString(),
        releaseEpoch: "00000000-0000-4000-8000-000000000004" };
      world.room.scopeClaims.push(newer);
      const result = await world.tick();
      expect(result.overseer?.fired.R6).toBe(1);
      expect(result.overseer?.closedRoomIds).toEqual([]);
      expect(world.room.scopeClaims).toEqual([newer]);
      expect(world.room.workspaceState).not.toHaveProperty("exactMergedPrScope");
      expect(world.room.status).toBe("working");
    });

    it("does not close custody when the item reopens between the scan and the writers", async () => {
      const world = custodyEstate({ itemReopens: true });
      const result = await world.tick();
      expect(result.overseer?.refused).toBe(1);
      expect(world.room.scopeClaims).toEqual([world.claim]);
      expect(world.trail).toEqual([]);
    });

    it("locks the item before taking any room lock", async () => {
      const world = custodyEstate();
      await world.tick();
      const locks = world.raw.mock.calls.map(([parts]) => parts.join("?")).filter(sql => /FOR (UPDATE|SHARE)/.test(sql));
      expect(locks[0]).toMatch(/FROM "BacklogItem"[\s\S]*FOR SHARE/);
      expect(locks[1]).toMatch(/FROM "WorkCapsule"[\s\S]*FOR UPDATE/);
    });

    it("rechecks the merge after locking the room, even if updatedAt did not move", async () => {
      const world = custodyEstate({ changedOnLock: true });
      const result = await world.tick();
      expect(result.overseer).toMatchObject({ refused: 1, closedRoomIds: [], fired: { R1: 1 } });
      expect(world.room.updatedAt).toEqual(NOW);
      expect(world.room.scopeClaims).toEqual([world.claim]);
      expect(world.trail).toEqual([]);
    });

    it("keeps the room open if it no longer points to the locked item", async () => {
      const world = custodyEstate({ reboundOnLock: "BI-OTHER" });
      const result = await world.tick();
      expect(result.overseer?.refused).toBe(1);
      expect(world.room.scopeClaims).toEqual([world.claim]);
      expect(world.trail).toEqual([]);
    });

    it("never admits a room to the ordinary duty just because the custody selector read it", async () => {
      const world = custodyEstate({ custodyLost: true, shaped: true, observed: "stale" });
      const result = await world.tick();
      expect(result.overseer).toMatchObject({ considered: 0, closedRoomIds: [] });
      expect(world.trail).toEqual([]);
    });

    it("still runs the ordinary duty when the separate custody query fails", async () => {
      const world = custodyEstate({ custodyLost: true, shaped: true, selectorFails: true, unbound: true });
      const result = await world.tick([world.room.id]);
      expect(result.overseer).toMatchObject({ considered: 1, closedRoomIds: [world.room.id], fired: { R1: 1 } });
    });
  });
});
