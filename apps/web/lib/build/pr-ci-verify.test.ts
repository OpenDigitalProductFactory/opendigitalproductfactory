// BI-616132D0: a stuck dependency PR (#7262, #7282, 2026-12-01) could only be
// acted on by the repair dispatcher, which edits and pushes. These regressions
// pin the verification mode of the same launch: exactly one no-write CI run,
// bound to the exact head and the caller's current grant, and zero starts
// from path custody alone, a stale head, a foreign or revoked actor, or replay.
import { describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({ db: { workroom: { findUnique: vi.fn() } } }));
vi.mock("@dpf/db", () => ({ prisma: db }));
vi.mock("@/lib/work-capsules/handler-actor", () => ({ workCapsuleActor: async (userId: string) => ({ userId, agentId: null, principalId: `prn-${userId}` }) }));

import { PR_CI_REPAIR_TOOL } from "./pr-ci-repair-markers";
import type { WorkroomPrRepairRoomIdentity } from "./pr-custody-repair-runtime";
import { dispatchWorkroomPrVerification, verifyPullRequestTool,
  type PrVerificationDeps, type WorkroomPrVerificationInput } from "./pr-ci-verify";

const HEAD = "110ff5dc91cfa0ce79e7dc0a9ce6651e4be0df24";
const BASE = "395eaab5b99c81a360c91ef6f10f191d08124211";
const SNAPSHOT = new Date("2026-12-01T21:00:00Z");
const OWNER = { userId: "u-owner", agentId: "AGT-EXT-CLAUDE", principalId: "prin-owner" };
const PR_URL = "https://github.com/o/r/pull/7262";

function custodyRoom(overrides: Partial<WorkroomPrRepairRoomIdentity> = {}): WorkroomPrRepairRoomIdentity {
  return {
    id: "room-7262", capsuleId: "WC-PR7262", status: "ready", archivedAt: null, executorKind: "build-studio",
    featureBuildId: null, repositoryFullName: "o/r", baseBranch: "main", headBranch: "dependabot/npm_and_yarn/minor-and-patch",
    headSha: HEAD, updatedAt: SNAPSHOT, pullRequestNumber: 7262, pullRequestUrl: PR_URL,
    workspaceState: { prCustody: {
      mode: "build-studio-custody", recoveryReason: null, repositoryFullName: "o/r", prNumber: 7262, prUrl: PR_URL,
      headRepositoryFullName: "o/r", headRef: "dependabot/npm_and_yarn/minor-and-patch", baseBranch: "main", headSha: HEAD,
      isDraft: false, authorLogin: "dependabot[bot]", authorType: "Bot", accountableOwnerPrincipalId: "prin-owner", standingRoomCapsuleId: null,
    } },
    ...overrides,
  };
}

type VerifyTestDeps = PrVerificationDeps & { dispatchWorkflow: Extract<Awaited<ReturnType<PrVerificationDeps["prepareDispatch"]>>, (...args: never[]) => unknown> };
const REQUEST_ID = "ab13a1da-c7e4-4ca2-9803-a20be3344368";
function deps(overrides: Partial<VerifyTestDeps> = {}): VerifyTestDeps {
  const dispatchWorkflow = overrides.dispatchWorkflow ?? vi.fn().mockResolvedValue("accepted");
  return {
    readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom()),
    resolveActor: vi.fn(async (principalId: string) =>
      principalId === "prin-owner" ? { userId: "u-owner", agentId: PR_CI_REPAIR_TOOL, principalId } : null),
    findAdmittedCoordinator: vi.fn().mockResolvedValue(null),
    claimDispatch: vi.fn().mockResolvedValue(true),
    recordActivity: vi.fn().mockResolvedValue("act-1"),
    readDispatchReceipt: vi.fn().mockResolvedValue(false),
    observePullRequest: vi.fn().mockResolvedValue({ state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: HEAD, baseSha: BASE, baseBranch: "main" }),
    dispatchWorkflow,
    prepareDispatch: vi.fn().mockResolvedValue(dispatchWorkflow),
    ...overrides,
  };
}

function input(overrides: Partial<WorkroomPrVerificationInput> = {}): WorkroomPrVerificationInput {
  return { capsuleId: "WC-PR7262", owner: "o", repo: "r", prNumber: 7262, prUrl: PR_URL,
    headBranch: "dependabot/npm_and_yarn/minor-and-patch", headSha: HEAD, authorizedUpdatedAt: SNAPSHOT, grantor: OWNER, ...overrides };
}

function expectNoStart(d: VerifyTestDeps) {
  expect(d.claimDispatch).not.toHaveBeenCalled();
  expect(d.dispatchWorkflow).not.toHaveBeenCalled();
}

describe("BI-616132D0: one governed no-write verification of a dependency PR", () => {
  it("dispatches exactly one CI verification of the exact head against its base, after reserving it", async () => {
    const d = deps();
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toMatchObject({ outcome: "dispatched" });
    expect(d.claimDispatch).toHaveBeenCalledTimes(1);
    expect(d.claimDispatch).toHaveBeenCalledWith("room-7262", HEAD, "verify", false, SNAPSHOT);
    expect(d.dispatchWorkflow).toHaveBeenCalledTimes(1);
    expect(d.dispatchWorkflow).toHaveBeenCalledWith({ repository: "o/r", headSha: HEAD, baseSha: BASE, prNumber: 7262,
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/), expiresAt: expect.any(Number) });
    expect(vi.mocked(d.prepareDispatch).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(d.claimDispatch!).mock.invocationCallOrder[0]!);
    expect(vi.mocked(d.claimDispatch!).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(d.dispatchWorkflow).mock.invocationCallOrder[0]!);
    expect(d.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      roomId: "room-7262",
      summary: expect.stringContaining(`[verify-dispatched head=${HEAD}]`),
      payload: expect.objectContaining({ phase: "verify", headSha: HEAD, baseSha: BASE, grantorPrincipalId: "prin-owner" }),
    }));
  });

  it("never starts from path custody alone: no authenticated grant means no run", async () => {
    const d = deps();
    await expect(dispatchWorkroomPrVerification(input({ grantor: null }), d)).resolves.toBe("verification-not-granted");
    expectNoStart(d);
    expect(d.readRoomIdentity).not.toHaveBeenCalled();
  });

  it("never starts for a stale head: moved room head, misnamed head, a GitHub head the room has not seen, or a changed snapshot", async () => {
    const moved = deps({ readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom({ headSha: "f".repeat(40) })) });
    await expect(dispatchWorkroomPrVerification(input(), moved)).resolves.toBe("verification-stale-head");
    expectNoStart(moved);

    const named = deps();
    await expect(dispatchWorkroomPrVerification(input({ headSha: "a".repeat(40) }), named)).resolves.toBe("verification-stale-head");
    expectNoStart(named);

    const ahead = deps({ observePullRequest: vi.fn().mockResolvedValue({ state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: "b".repeat(40), baseSha: BASE, baseBranch: "main" }) });
    await expect(dispatchWorkroomPrVerification(input(), ahead)).resolves.toBe("verification-stale-head");
    expectNoStart(ahead);

    const snapshot = deps({ readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom({ updatedAt: new Date("2026-12-01T21:00:01Z") })) });
    await expect(dispatchWorkroomPrVerification(input(), snapshot)).resolves.toBe("verification-authority-changed");
    expectNoStart(snapshot);

    for (const observed of [null, { state: "CLOSED", merged: false, number: 7262, url: PR_URL, headSha: HEAD, baseSha: BASE },
      { state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: HEAD, baseSha: null }]) {
      const unreadable = deps({ observePullRequest: vi.fn().mockResolvedValue(observed) });
      await expect(dispatchWorkroomPrVerification(input(), unreadable)).resolves.toBe("unavailable");
      expectNoStart(unreadable);
    }
  });

  it("never starts for a foreign actor: neither the custody owner nor the room's admitted coordinator", async () => {
    const d = deps();
    await expect(dispatchWorkroomPrVerification(input({ grantor: { userId: "u-other", agentId: "AGT-EXT-CODEX", principalId: "prin-other" } }), d))
      .resolves.toBe("verification-grant-refused");
    expectNoStart(d);
    expect(d.resolveActor).not.toHaveBeenCalled();

    // A principal id that resolves to a different person is not that person's grant.
    const impersonated = deps();
    await expect(dispatchWorkroomPrVerification(input({ grantor: { ...OWNER, userId: "u-other" } }), impersonated))
      .resolves.toBe("verification-grant-refused");
    expectNoStart(impersonated);
  });

  it("never starts for a revoked actor, including one whose standing lapses after the reservation", async () => {
    const revoked = deps({ resolveActor: vi.fn().mockResolvedValue(null) });
    await expect(dispatchWorkroomPrVerification(input(), revoked)).resolves.toBe("verification-grant-refused");
    expectNoStart(revoked);

    const coordinator = { userId: "u-coord", agentId: "AGT-EXT-CLAUDE", principalId: "prin-coord" };
    const demoted = deps({
      findAdmittedCoordinator: vi.fn().mockResolvedValueOnce("prin-coord").mockResolvedValue(null),
      resolveActor: vi.fn(async (principalId: string) => ({ userId: "u-coord", agentId: PR_CI_REPAIR_TOOL, principalId })),
    });
    await expect(dispatchWorkroomPrVerification(input({ grantor: coordinator }), demoted)).resolves.toBe("verification-grant-refused");
    expect(demoted.claimDispatch).toHaveBeenCalledTimes(1);
    expect(demoted.dispatchWorkflow).not.toHaveBeenCalled();
    expect(demoted.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      summary: expect.stringContaining(`[verify-not-dispatched head=${HEAD}]`), payload: expect.objectContaining({ error: "grant-lapsed" }),
    }));
  });

  it("admits the room's sole admitted coordinator as grantor", async () => {
    const coordinator = { userId: "u-coord", agentId: "AGT-EXT-CLAUDE", principalId: "prin-coord" };
    const d = deps({
      findAdmittedCoordinator: vi.fn().mockResolvedValue("prin-coord"),
      resolveActor: vi.fn(async (principalId: string) => ({ userId: principalId === "prin-coord" ? "u-coord" : "u-owner", agentId: PR_CI_REPAIR_TOOL, principalId })),
    });
    await expect(dispatchWorkroomPrVerification(input({ grantor: coordinator }), d)).resolves.toMatchObject({ outcome: "dispatched" });
    expect(d.dispatchWorkflow).toHaveBeenCalledTimes(1);
  });

  it("never starts on replay: a recorded dispatch, a taken reservation or one in flight starts nothing new", async () => {
    const recorded = deps({ readDispatchReceipt: vi.fn().mockResolvedValue(true) });
    await expect(dispatchWorkroomPrVerification(input(), recorded)).resolves.toBe("verification-already-used");
    expectNoStart(recorded);

    for (const [claim, result] of [[false, "verification-already-used"], ["interrupted", "verification-already-used"],
      ["in-flight", "verification-in-flight"], ["authority-changed", "verification-authority-changed"]] as const) {
      const d = deps({ claimDispatch: vi.fn().mockResolvedValue(claim) });
      await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe(result);
      expect(d.dispatchWorkflow).not.toHaveBeenCalled();
    }

    // Two concurrent calls against one reservation store: exactly one dispatch.
    let reserved = false;
    const shared = deps({ claimDispatch: vi.fn(async () => (reserved ? false : (reserved = true))) });
    const results = await Promise.all([dispatchWorkroomPrVerification(input(), shared), dispatchWorkroomPrVerification(input(), shared)]);
    expect(results.map((r) => typeof r === "object" ? r.outcome : r).sort()).toEqual(["dispatched", "verification-already-used"]);
    expect(shared.dispatchWorkflow).toHaveBeenCalledTimes(1);
  });

  it("records a refused or uncertain dispatch once and never retries it", async () => {
    const refused = deps({ dispatchWorkflow: vi.fn().mockResolvedValue("refused") });
    await expect(dispatchWorkroomPrVerification(input(), refused)).resolves.toBe("unavailable");
    expect(refused.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      summary: expect.stringContaining(`[verify-not-dispatched head=${HEAD}]`), payload: expect.objectContaining({ error: "dispatch-refused" }),
    }));

    const uncertain = deps({ dispatchWorkflow: vi.fn().mockRejectedValue(new Error("GitHub workflow dispatch HTTP 502")) });
    await expect(dispatchWorkroomPrVerification(input(), uncertain)).resolves.toBe("verification-uncertain");
    expect(uncertain.dispatchWorkflow).toHaveBeenCalledTimes(1);
    expect(uncertain.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.not.objectContaining({ detail: expect.anything() }),
    }));
  });

  it("re-observes the head and base after reserving before any Actions start", async () => {
    const observe = vi.fn().mockResolvedValue({ state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: HEAD, baseSha: BASE, baseBranch: "main" });
    observe.mockResolvedValueOnce({ state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: HEAD, baseSha: BASE, baseBranch: "main" });
    const d = deps({ observePullRequest: observe, claimDispatch: vi.fn(async () => {
      observe.mockResolvedValue({ state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: "d".repeat(40), baseSha: BASE, baseBranch: "main" });
      return true as const;
    }) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("verification-stale-head");
    expect(observe).toHaveBeenCalledTimes(2);
    expect(d.dispatchWorkflow).not.toHaveBeenCalled();
  });

  it("refuses a non-main target before reserving, even if it has the same base commit", async () => {
    const d = deps({ observePullRequest: vi.fn().mockResolvedValue({
      state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: HEAD, baseSha: BASE, baseBranch: "release",
    }) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("verification-base-not-main");
    expectNoStart(d);
  });

  it("does not dispatch if GitHub retargets an already reserved PR to a non-main branch", async () => {
    const observation = { state: "OPEN", merged: false, number: 7262, url: PR_URL, headSha: HEAD, baseSha: BASE };
    const d = deps({ observePullRequest: vi.fn().mockResolvedValueOnce({ ...observation, baseBranch: "main" })
      .mockResolvedValue({ ...observation, baseBranch: "release" }) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("verification-base-not-main");
    expect(d.claimDispatch).toHaveBeenCalledTimes(1);
    expect(d.dispatchWorkflow).not.toHaveBeenCalled();
  });

  it("denies dispatch when custody changes during the reservation", async () => {
    const freshRoom = custodyRoom();
    const readRoomIdentity = vi.fn().mockResolvedValue(freshRoom);
    const d = deps({ readRoomIdentity, claimDispatch: vi.fn(async () => {
      const state = freshRoom.workspaceState as { prCustody: Record<string, unknown> };
      readRoomIdentity.mockResolvedValue(custodyRoom({ workspaceState: {
        ...state, prCustody: { ...state.prCustody, accountableOwnerPrincipalId: "replacement" },
      } }));
      return true as const;
    }) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("verification-grant-refused");
    expect(d.dispatchWorkflow).not.toHaveBeenCalled();
  });

  it("requires a dedicated issuer before reserving", async () => {
    const d = Object.assign(deps(), { prepareDispatch: vi.fn().mockResolvedValue(null) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("unavailable");
    expect(d.prepareDispatch).toHaveBeenCalledTimes(1);
    expectNoStart(d);
  });

  it("holds an unprovisioned pin without resolving GitHub or allocating a reservation", async () => {
    const d = deps({ prepareDispatch: vi.fn().mockResolvedValue("HOLD_PR_VERIFY_DISPATCH_IDENTITY_UNPROVISIONED") });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("HOLD_PR_VERIFY_DISPATCH_IDENTITY_UNPROVISIONED");
    expect(d.observePullRequest).not.toHaveBeenCalled();
    expectNoStart(d);
  });

  it("does not dispatch once its reservation window has expired", async () => {
    const clock = vi.fn().mockReturnValue(new Date(0));
    const d = Object.assign(deps({ claimDispatch: vi.fn(async () => {
      clock.mockReturnValue(new Date(300_000));
      return true as const;
    }) }), { now: clock });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("verification-expired");
    expect(d.dispatchWorkflow).not.toHaveBeenCalled();
  });

});

describe("drive_workroom_runtime verify-pr (BI-616132D0)", () => {
  const prRoom = { repositoryFullName: "o/r", headBranch: "dependabot/x", pullRequestNumber: 7262, pullRequestUrl: PR_URL, updatedAt: SNAPSHOT };

  it("asks the verification mode for one exact head, with the authenticated caller as grantor", async () => {
    db.workroom.findUnique.mockResolvedValue(prRoom);
    const dispatch = vi.fn(async () => ({ outcome: "dispatched", requestId: REQUEST_ID }) as const);
    const result = await verifyPullRequestTool({ capsuleId: "WC-1", action: "verify-pr", headSha: HEAD, principalId: "spoofed", grantor: "spoofed" }, "u1", undefined, dispatch);
    expect(dispatch).toHaveBeenCalledWith({
      capsuleId: "WC-1", owner: "o", repo: "r", prNumber: 7262, prUrl: PR_URL,
      headBranch: "dependabot/x", headSha: HEAD, authorizedUpdatedAt: SNAPSHOT,
      grantor: { userId: "u1", agentId: null, principalId: "prn-u1" },
    });
    expect(result).toMatchObject({ success: true, data: { outcome: "dispatched", requestId: REQUEST_ID, headSha: HEAD } });
  });

  it("refuses a partial head and a room without a pull request before any dispatch", async () => {
    const dispatch = vi.fn(async () => ({ outcome: "dispatched", requestId: REQUEST_ID }) as const);
    await expect(verifyPullRequestTool({ capsuleId: "WC-1", headSha: "110ff5dc" }, "u1", undefined, dispatch))
      .resolves.toMatchObject({ error: "invalid_input" });
    db.workroom.findUnique.mockResolvedValue({ ...prRoom, pullRequestNumber: null });
    await expect(verifyPullRequestTool({ capsuleId: "WC-1", headSha: HEAD }, "u1", undefined, dispatch))
      .resolves.toMatchObject({ success: false, error: "not_a_pull_request_room" });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("reports a refused verification as a refusal with its reason", async () => {
    db.workroom.findUnique.mockResolvedValue(prRoom);
    const dispatch = vi.fn(async () => "verification-stale-head" as const);
    await expect(verifyPullRequestTool({ capsuleId: "WC-1", headSha: HEAD }, "u1", undefined, dispatch))
      .resolves.toMatchObject({ success: false, error: "verification-stale-head", data: { outcome: "verification-stale-head" } });
  });
});
