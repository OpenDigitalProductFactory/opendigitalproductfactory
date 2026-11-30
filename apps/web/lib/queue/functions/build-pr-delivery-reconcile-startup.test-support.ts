import { expect, it, type Mock } from "vitest";
import { isDeliveryObservationDue } from "@/lib/build/build-pr-delivery-recheck";
import { createBuildPrDeliveryState, writeBuildPrDeliveryState } from "@/lib/build/build-pr-delivery-state";

export function registerLegacyStartupRetryTests({
  mocks, prUrl, prCustody, custodyRoom, redPolicyGuards, runBuildPrDeliveryReconcile,
}: {
  mocks: { findMany: Mock; observe: Mock; activityFindFirst: Mock; dispatchWorkroom: Mock; roomFindUnique: Mock; updateMany: Mock; lockRoom: Mock; createIssue: Mock };
  prUrl: string;
  prCustody: () => Record<string, unknown>;
  custodyRoom: (overrides: Record<string, unknown>) => Record<string, unknown>;
  redPolicyGuards: () => unknown;
  runBuildPrDeliveryReconcile: () => Promise<{ actuated: number }>;
}): void {
  it.each([["proven", true], ["ambiguous", false], ["later-command", false], ["unjudged-later-command", false]])("checks legacy startup evidence (%s)", async (scenario, shouldDispatch) => {
    const delivery = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl: prUrl });
    if (scenario !== "unjudged-later-command") {
      delivery.followThrough.hold = "awaiting-person";
      delivery.followThrough.attentionKey = "follow-through:repair-propose:sha1";
      delivery.followThrough.judgedHeadSha = "sha1";
    }
    const workspaceState = writeBuildPrDeliveryState(prCustody(), delivery);
    const initial = custodyRoom({ workspaceState });
    const runtimeSession = { generation: "accepted-generation", status: "supervised" };
    mocks.findMany.mockResolvedValue([initial]);
    mocks.roomFindUnique.mockResolvedValue({ ...initial, workspaceState: { ...workspaceState, runtimeSession } });
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.activityFindFirst.mockImplementation(async ({ where }) => {
      if (where.kind !== "evidence") {
        return typeof where.sequence?.gt === "number" && String(scenario).endsWith("later-command")
          ? { id: "session-already-accepted" } : null;
      }
      return {
        sequence: 3,
        summary: "[not-dispatched head=sha1] runtime_unavailable: Merge Readiness",
        payload: { prNumber: 7184, headSha: "sha1", prUrl, provider: "codex", error: "runtime_unavailable",
          detail: scenario !== "ambiguous" ? "The codex runtime could not start: initialize: the runtime exited (1)" : "Runtime state is unknown" },
      };
    });
    expect((await runBuildPrDeliveryReconcile()).actuated).toBe(shouldDispatch ? 1 : 0);
    if (shouldDispatch) {
      expect(mocks.dispatchWorkroom).toHaveBeenCalledWith(expect.objectContaining({
        packet: expect.objectContaining({ headSha: "sha1", startupRetry: true }),
      }));
      expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ workspaceState: { equals: { ...workspaceState, runtimeSession } } }),
        data: expect.objectContaining({ workspaceState: expect.objectContaining({ runtimeSession }) }),
      }));
    } else expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
  });
  it("projects an accepted legacy retry on the next sweep after losing the first delivery write", async () => {
    const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
    state.followThrough.hold = "awaiting-person";
    state.followThrough.attentionKey = "follow-through:repair-propose:sha1";
    state.followThrough.judgedHeadSha = "sha1";
    const workspaceState = writeBuildPrDeliveryState(prCustody(), state);
    const initial = custodyRoom({ workspaceState });
    const runtimeSession = { generation: "accepted-generation", status: "supervised" };
    let accepted = false;
    mocks.findMany.mockResolvedValue([initial]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.roomFindUnique.mockResolvedValue({ ...initial, workspaceState: { ...workspaceState, runtimeSession } });
    mocks.activityFindFirst.mockImplementation(async ({ where }) => {
      if (where.commandKey === "repair-dispatch:startup-retry:sha1") return accepted ? {
        payload: { commandType: "workroom-runtime.session.open", result: { reply: { threadId: "thread-existing" } } },
      } : null;
      if (where.kind === "repair-dispatch-reserved") return null;
      if (typeof where.sequence?.gt === "number") return accepted ? { id: "accepted-runtime-command" } : null;
      return { sequence: 3, summary: "[not-dispatched head=sha1] runtime_unavailable: Merge Readiness",
        payload: { prNumber: 7184, headSha: "sha1", prUrl, error: "runtime_unavailable", startupPhase: "before-session-open" } };
    });
    mocks.dispatchWorkroom.mockImplementationOnce(async () => { accepted = true; return "dispatched"; });
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    await runBuildPrDeliveryReconcile();
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState: { ...workspaceState, runtimeSession },
      scopeClaims: [{ workroomPosture: { proactivityLevel: "quiet" }, recordedAt: "2026-11-29T00:00:00Z" }],
    })]);
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany.mock.lastCall?.[0].data.workspaceState.prDelivery.followThrough).toMatchObject({
      hold: "repairing", judgedHeadSha: "sha1", attentionKey: null,
      attempts: { attempts: { "post-push-ci-failure": 1 } },
    });
  });

  it("does not save or route a competing sweep while the reserved retry is opening", async () => {
    const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
    state.followThrough.hold = "awaiting-person";
    state.followThrough.attentionKey = "follow-through:repair-propose:sha1";
    state.followThrough.judgedHeadSha = "sha1";
    const workspaceState = writeBuildPrDeliveryState(prCustody(), state);
    const initial = custodyRoom({ workspaceState });
    let accepted = false;
    mocks.findMany.mockResolvedValue([initial]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.activityFindFirst.mockImplementation(async ({ where }) => {
      if (where.commandKey === "repair-dispatch:startup-retry:sha1") return accepted ? {
        payload: { commandType: "workroom-runtime.session.open", result: { reply: { threadId: "thread-existing" } } },
      } : null;
      if (where.kind === "repair-dispatch-reserved") return String(where.commandScopeKey).endsWith("startup-retry")
        ? { sequence: 4, recordedAt: accepted ? new Date("2020-01-01T00:00:00Z") : new Date() } : null;
      if (typeof where.sequence?.gt === "number") {
        return where.kind === "evidence" ? null : { id: "retry-reservation-already-claimed" };
      }
      return { sequence: 3, summary: "[not-dispatched head=sha1] runtime_unavailable: Merge Readiness",
        payload: { prNumber: 7184, headSha: "sha1", prUrl, error: "runtime_unavailable", startupPhase: "before-session-open" } };
    });
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
    accepted = true;
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(mocks.updateMany.mock.lastCall?.[0].data.workspaceState.prDelivery.followThrough).toMatchObject({
      hold: "repairing", attempts: { attempts: { "post-push-ci-failure": 1 } },
    });
  });

  it.each(["opening-window", "expired-window"])("projects durable initial acceptance with no other evidence (%s)", async window => {
    const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
    const workspaceState = writeBuildPrDeliveryState(prCustody(), state);
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState })]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.activityFindFirst.mockImplementation(async ({ where }) => {
      if (where.kind === "command-accepted" && where.commandKey === "repair-dispatch:initial:sha1") return {
        payload: { commandType: "workroom-runtime.session.open", result: { reply: { threadId: "accepted-initial" } } },
      };
      if (where.kind === "repair-dispatch-reserved" && String(where.commandScopeKey).endsWith(":initial")) {
        return { sequence: 4, recordedAt: window === "expired-window" ? new Date("2020-01-01T00:00:00Z") : new Date() };
      }
      return null;
    });
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(mocks.updateMany.mock.lastCall?.[0].data.workspaceState.prDelivery.followThrough).toMatchObject({
      hold: "repairing", judgedHeadSha: "sha1", attentionKey: null,
      attempts: { attempts: { "post-push-ci-failure": 1 } },
    });
  });

  it.each(["initial", "startup-retry"])("settles a lost %s worker visibly without replay", async phase => {
    const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
    if (phase === "startup-retry") {
      state.followThrough.hold = "awaiting-person";
      state.followThrough.attentionKey = "follow-through:repair-propose:sha1";
      state.followThrough.judgedHeadSha = "sha1";
    }
    const workspaceState = writeBuildPrDeliveryState(prCustody(), state);
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState })]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.activityFindFirst.mockImplementation(async ({ where }) => {
      if (where.kind === "repair-dispatch-reserved" && String(where.commandScopeKey).endsWith(phase)) {
        return { sequence: 4, recordedAt: new Date("2020-01-01T00:00:00Z") };
      }
      return null;
    });
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    const settled = mocks.updateMany.mock.lastCall?.[0].data.workspaceState;
    expect(settled.prDelivery.followThrough).toMatchObject({
      hold: "awaiting-person", judgedHeadSha: "sha1", attentionKey: "follow-through:repair-dispatch-interrupted:sha1",
      attempts: { attempts: {} },
    });
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState: settled })]);
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
  });

  it.each([["CLOSED", "sha1"], ["OPEN", "sha2"]])("lets verified current provider state (%s, %s) invalidate an opening reservation", async (status, headSha) => {
    const original = custodyRoom({ workspaceState: prCustody() });
    mocks.findMany.mockResolvedValue([original]);
    mocks.observe.mockResolvedValue({ ...redPolicyGuards() as object, state: status, headSha });
    mocks.activityFindFirst.mockImplementation(async ({ where }) => where.kind === "repair-dispatch-reserved"
      ? { sequence: 4, recordedAt: new Date() } : null);
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(mocks.updateMany.mock.calls[0]?.[0].data).toMatchObject({ headSha, updatedAt: expect.any(Date) });
  });

  it("records an expired retry without routing or dispatching in a quiet room", async () => {
    const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
    state.followThrough.hold = "awaiting-person";
    state.followThrough.attentionKey = "follow-through:repair-propose:sha1";
    state.followThrough.judgedHeadSha = "sha1";
    const workspaceState = writeBuildPrDeliveryState(prCustody(), state);
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState, scopeClaims: [
      { workroomPosture: { proactivityLevel: "quiet" }, recordedAt: "2026-11-29T00:00:00Z" },
    ] })]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.activityFindFirst.mockImplementation(async ({ where }) => where.kind === "repair-dispatch-reserved" && String(where.commandScopeKey).endsWith("startup-retry")
      ? { sequence: 4, recordedAt: new Date("2020-01-01T00:00:00Z") } : null);
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(mocks.createIssue).not.toHaveBeenCalled();
    expect(mocks.updateMany.mock.lastCall?.[0].data.workspaceState.prDelivery.followThrough.attentionKey)
      .toBe("follow-through:repair-dispatch-interrupted:sha1");
  });

  it.each([["initial", false], ["startup-retry", false], ["initial", true]])(
    "settles an accepted old %s before adopting a new head (previously counted: %s)", async (phase, projected) => {
      const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
      if (projected) {
        state.followThrough.hold = "repairing";
        state.followThrough.judgedHeadSha = "sha1";
        state.followThrough.attempts.attempts["post-push-ci-failure"] = 1;
      }
      const runtimeSession = { status: "supervised", generation: "old-head-worker" };
      const workspaceState = writeBuildPrDeliveryState({ ...prCustody(), runtimeSession }, state);
      mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState })]);
      mocks.observe.mockResolvedValue({ ...(redPolicyGuards() as object), headSha: "sha2" });
      mocks.activityFindFirst.mockImplementation(async ({ where }) => {
        if (where.commandKey !== `repair-dispatch:${phase}:sha1`) return null;
        expect(mocks.lockRoom).toHaveBeenCalledOnce();
        return { payload: { commandType: "workroom-runtime.session.open", result: { reply: { threadId: "started" } } } };
      });
      await runBuildPrDeliveryReconcile();
      const write = mocks.updateMany.mock.lastCall?.[0].data;
      expect(write).toMatchObject({ headSha: "sha2" });
      const savedWorkspace = write.workspaceState ?? workspaceState;
      expect(savedWorkspace).toMatchObject({ runtimeSession, prDelivery: {
        followThrough: { attempts: { attempts: { "post-push-ci-failure": 1 } } },
      } });
      expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
      mocks.findMany.mockResolvedValue([custodyRoom({ headSha: "sha2", workspaceState: savedWorkspace })]);
      await runBuildPrDeliveryReconcile();
      expect(mocks.dispatchWorkroom).toHaveBeenCalledWith(expect.objectContaining({
        packet: expect.objectContaining({ headSha: "sha2", attempt: 2 }),
      }));
    },
  );

  it("keeps a conflict eligible for recheck while recording interrupted repair", async () => {
    const workspaceState = writeBuildPrDeliveryState(prCustody(), createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl }));
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState })]);
    mocks.observe.mockResolvedValue({ ...(redPolicyGuards() as object), mergeStateStatus: "DIRTY" });
    mocks.activityFindFirst.mockImplementation(async ({ where }) => where.kind === "repair-dispatch-reserved"
      && String(where.commandScopeKey).endsWith(":initial") ? { sequence: 4, recordedAt: new Date("2020-01-01T00:00:00Z") } : null);
    await runBuildPrDeliveryReconcile();
    const delivery = mocks.updateMany.mock.lastCall?.[0].data.workspaceState.prDelivery;
    expect(delivery).toMatchObject({
      status: "escalated", lastError: "true-merge-conflict",
      followThrough: { attentionKey: "follow-through:repair-dispatch-interrupted:sha1" },
    });
    expect(isDeliveryObservationDue(delivery, new Date(Date.now() + 31 * 60_000))).toBe(true);
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
  });

  it("checks for reservations while holding the row lock before saving a stale exhaustion decision", async () => {
    const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
    state.followThrough.hold = "awaiting-person";
    state.followThrough.attentionKey = "follow-through:repair-startup-retry-pending:sha1";
    state.followThrough.judgedHeadSha = "sha1";
    const workspaceState = writeBuildPrDeliveryState(prCustody(), state);
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState })]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    let reserved = false;
    mocks.activityFindFirst.mockImplementation(async ({ where }) => {
      if (reserved && where.kind === "repair-dispatch-reserved" && String(where.commandScopeKey).endsWith("startup-retry")) {
        return { sequence: 4, recordedAt: new Date() };
      }
      return null;
    });
    mocks.dispatchWorkroom.mockImplementationOnce(async () => { reserved = true; return "unavailable"; });
    await runBuildPrDeliveryReconcile();
    expect(mocks.dispatchWorkroom).toHaveBeenCalledOnce();
    expect((mocks.lockRoom.mock.calls[0]?.[0] as TemplateStringsArray).join("?")).toContain('FOR UPDATE');
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

}
