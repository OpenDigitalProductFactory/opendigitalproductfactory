// BI-616132D0: a stuck dependency PR (#7262, #7282, 2026-12-01) could only be
// acted on by the repair dispatcher, which edits and pushes. These regressions
// pin the narrower verification mode of the same launch: exactly one no-write
// run, bound to the exact head and the caller's current grant, and zero starts
// from path custody alone, a stale head, a foreign or revoked actor, or replay.
import { describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({ db: { workroom: { findUnique: vi.fn() } } }));
vi.mock("@dpf/db", () => ({ prisma: db }));
vi.mock("@/lib/work-capsules/handler-actor", () => ({ workCapsuleActor: async (userId: string) => ({ userId, agentId: null, principalId: `prn-${userId}` }) }));

import { PR_CI_REPAIR_TOOL } from "./pr-ci-repair-markers";
import type { WorkroomPrCiRepairDeps, WorkroomPrRepairRoomIdentity } from "./pr-custody-repair-runtime";
import { buildWorkroomPrVerificationPrompt, dispatchWorkroomPrVerification, verifyPullRequestTool, type WorkroomPrVerificationInput } from "./pr-ci-verify";

const HEAD = "110ff5dc91cfa0ce79e7dc0a9ce6651e4be0df24";
const SNAPSHOT = new Date("2026-12-01T21:00:00Z");
const OWNER = { userId: "u-owner", agentId: "AGT-EXT-CLAUDE", principalId: "prin-owner" };

function custodyRoom(overrides: Partial<WorkroomPrRepairRoomIdentity> = {}): WorkroomPrRepairRoomIdentity {
  return {
    id: "room-7262",
    capsuleId: "WC-PR7262",
    status: "ready",
    archivedAt: null,
    executorKind: "build-studio",
    featureBuildId: null,
    repositoryFullName: "o/r",
    baseBranch: "main",
    headBranch: "dependabot/npm_and_yarn/minor-and-patch",
    headSha: HEAD,
    updatedAt: SNAPSHOT,
    pullRequestNumber: 7262,
    pullRequestUrl: "https://github.com/o/r/pull/7262",
    workspaceState: {
      prCustody: {
        mode: "build-studio-custody",
        recoveryReason: null,
        repositoryFullName: "o/r",
        prNumber: 7262,
        prUrl: "https://github.com/o/r/pull/7262",
        headRepositoryFullName: "o/r",
        headRef: "dependabot/npm_and_yarn/minor-and-patch",
        baseBranch: "main",
        headSha: HEAD,
        isDraft: false,
        authorLogin: "dependabot[bot]",
        authorType: "Bot",
        accountableOwnerPrincipalId: "prin-owner",
        standingRoomCapsuleId: null,
      },
    },
    ...overrides,
  };
}

function deps(overrides: Partial<WorkroomPrCiRepairDeps> = {}): WorkroomPrCiRepairDeps {
  return {
    readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom()),
    readJobLog: vi.fn().mockResolvedValue(null),
    resolveActor: vi.fn(async (principalId: string) =>
      principalId === "prin-owner" ? { userId: "u-owner", agentId: PR_CI_REPAIR_TOOL, principalId } : null),
    findAdmittedCoordinator: vi.fn().mockResolvedValue(null),
    isSessionLive: vi.fn().mockReturnValue(false),
    readAcceptedDispatch: vi.fn().mockResolvedValue(false),
    claimDispatch: vi.fn().mockResolvedValue(true),
    selectProviderAccount: vi.fn().mockResolvedValue({ provider: "codex", connectionId: "conn-codex" }),
    startSession: vi.fn().mockResolvedValue({ success: true, message: "started" }),
    sendTurn: vi.fn().mockResolvedValue({ success: true, message: "sent" }),
    recordActivity: vi.fn().mockResolvedValue("act-1"),
    ...overrides,
  };
}

function input(overrides: Partial<WorkroomPrVerificationInput> = {}): WorkroomPrVerificationInput {
  return {
    capsuleId: "WC-PR7262",
    owner: "o",
    repo: "r",
    prNumber: 7262,
    prUrl: "https://github.com/o/r/pull/7262",
    baseBranch: "main",
    headBranch: "dependabot/npm_and_yarn/minor-and-patch",
    headSha: HEAD,
    authorizedUpdatedAt: SNAPSHOT,
    grantor: OWNER,
    ...overrides,
  };
}

function expectNoStart(d: WorkroomPrCiRepairDeps) {
  expect(d.claimDispatch).not.toHaveBeenCalled();
  expect(d.startSession).not.toHaveBeenCalled();
  expect(d.sendTurn).not.toHaveBeenCalled();
}

describe("BI-616132D0: one governed no-write verification of a dependency PR", () => {
  it("starts exactly one authorized no-write run bound to the exact head and the verification reservation", async () => {
    const d = deps();
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("dispatched");

    expect(d.claimDispatch).toHaveBeenCalledTimes(1);
    expect(d.claimDispatch).toHaveBeenCalledWith("room-7262", HEAD, "verify", false, SNAPSHOT);
    expect(d.startSession).toHaveBeenCalledTimes(1);
    expect(d.sendTurn).not.toHaveBeenCalled();
    const start = vi.mocked(d.startSession).mock.calls[0]![0];
    expect(start.repairCommandId).toBe(`repair-dispatch:verify:${HEAD}`);
    expect(start.prRepair).toEqual({
      headSha: HEAD, prNumber: 7262, prUrl: "https://github.com/o/r/pull/7262", repositoryFullName: "o/r",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch", accountableOwnerPrincipalId: "prin-owner",
      expectedUpdatedAt: SNAPSHOT.toISOString(), mode: "verify",
    });
    expect(start.actor).toEqual({ userId: "u-owner", agentId: PR_CI_REPAIR_TOOL, principalId: "prin-owner" });
    expect(start.prompt).toContain(HEAD);
    expect(start.prompt).toContain("Do not edit");
    expect(start.prompt).not.toContain("git commit -s");
    expect(d.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      roomId: "room-7262",
      summary: expect.stringContaining(`[verify-dispatched head=${HEAD}]`),
      payload: expect.objectContaining({ phase: "verify", headSha: HEAD, grantorPrincipalId: "prin-owner" }),
    }));
  });

  it("never starts from path custody alone: no authenticated grant means no run", async () => {
    const d = deps();
    await expect(dispatchWorkroomPrVerification(input({ grantor: null }), d)).resolves.toBe("verification-not-granted");
    expectNoStart(d);
    expect(d.readRoomIdentity).not.toHaveBeenCalled();
  });

  it("never starts for a stale head, whether the PR moved or the caller named an old head", async () => {
    const moved = deps({ readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom({ headSha: "f".repeat(40) })) });
    await expect(dispatchWorkroomPrVerification(input(), moved)).resolves.toBe("verification-stale-head");
    expectNoStart(moved);

    const named = deps();
    await expect(dispatchWorkroomPrVerification(input({ headSha: "a".repeat(40) }), named)).resolves.toBe("verification-stale-head");
    expectNoStart(named);

    const snapshot = deps({ readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom({ updatedAt: new Date("2026-12-01T21:00:01Z") })) });
    await expect(dispatchWorkroomPrVerification(input(), snapshot)).resolves.toBe("verification-authority-changed");
    expectNoStart(snapshot);
  });

  it("never starts for a foreign actor: neither the custody owner nor the room's admitted coordinator", async () => {
    const d = deps({ resolveActor: vi.fn().mockResolvedValue({ userId: "u-other", agentId: PR_CI_REPAIR_TOOL, principalId: "prin-other" }) });
    const foreign = { userId: "u-other", agentId: "AGT-EXT-CODEX", principalId: "prin-other" };
    await expect(dispatchWorkroomPrVerification(input({ grantor: foreign }), d)).resolves.toBe("verification-grant-refused");
    expectNoStart(d);
    expect(d.resolveActor).not.toHaveBeenCalled();

    // A principal id that resolves to a different person is not that person's grant.
    const impersonated = deps();
    await expect(dispatchWorkroomPrVerification(input({ grantor: { ...OWNER, userId: "u-other" } }), impersonated))
      .resolves.toBe("verification-grant-refused");
    expectNoStart(impersonated);
  });

  it("never starts for a revoked actor whose standing no longer resolves", async () => {
    const d = deps({ resolveActor: vi.fn().mockResolvedValue(null) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("verification-grant-refused");
    expectNoStart(d);
  });

  it("admits the room's sole admitted coordinator as grantor and runs as that coordinator", async () => {
    const coordinator = { userId: "u-coord", agentId: "AGT-EXT-CLAUDE", principalId: "prin-coord" };
    const d = deps({
      findAdmittedCoordinator: vi.fn().mockResolvedValue("prin-coord"),
      resolveActor: vi.fn(async (principalId: string) => ({ userId: principalId === "prin-coord" ? "u-coord" : "u-owner", agentId: PR_CI_REPAIR_TOOL, principalId })),
    });
    await expect(dispatchWorkroomPrVerification(input({ grantor: coordinator }), d)).resolves.toBe("dispatched");
    const start = vi.mocked(d.startSession).mock.calls[0]![0];
    expect(start.actor.principalId).toBe("prin-coord");
    expect(start.prRepair.accountableOwnerPrincipalId).toBe("prin-owner");
  });

  it("never starts on replay: an accepted run, a taken reservation or a run in flight starts nothing new", async () => {
    const accepted = deps({ readAcceptedDispatch: vi.fn().mockResolvedValue(true) });
    await expect(dispatchWorkroomPrVerification(input(), accepted)).resolves.toBe("verification-already-used");
    expectNoStart(accepted);

    const taken = deps({ claimDispatch: vi.fn().mockResolvedValue(false) });
    await expect(dispatchWorkroomPrVerification(input(), taken)).resolves.toBe("verification-already-used");
    expect(taken.startSession).not.toHaveBeenCalled();

    const inFlight = deps({ claimDispatch: vi.fn().mockResolvedValue("in-flight") });
    await expect(dispatchWorkroomPrVerification(input(), inFlight)).resolves.toBe("verification-in-flight");
    expect(inFlight.startSession).not.toHaveBeenCalled();

    const interrupted = deps({ claimDispatch: vi.fn().mockResolvedValue("interrupted") });
    await expect(dispatchWorkroomPrVerification(input(), interrupted)).resolves.toBe("verification-already-used");
    expect(interrupted.startSession).not.toHaveBeenCalled();

    // Two calls against one reservation store: exactly one start.
    let reserved = false;
    const shared = deps({ claimDispatch: vi.fn(async () => (reserved ? false : (reserved = true))) });
    const results = await Promise.all([dispatchWorkroomPrVerification(input(), shared), dispatchWorkroomPrVerification(input(), shared)]);
    expect(results.sort()).toEqual(["dispatched", "verification-already-used"]);
    expect(shared.startSession).toHaveBeenCalledTimes(1);
  });

  it("does not attach a verification to a live repair session", async () => {
    const d = deps({ isSessionLive: vi.fn().mockReturnValue(true) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("verification-runtime-busy");
    expectNoStart(d);
  });

  it("records an unaccepted start once and never retries it", async () => {
    const d = deps({ startSession: vi.fn().mockResolvedValue({ success: false, error: "runtime_unavailable", message: "no" }) });
    await expect(dispatchWorkroomPrVerification(input(), d)).resolves.toBe("unavailable");
    expect(d.startSession).toHaveBeenCalledTimes(1);
    expect(d.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      summary: expect.stringContaining(`[verify-not-dispatched head=${HEAD}]`),
      payload: expect.objectContaining({ phase: "verify", error: "runtime_unavailable" }),
    }));
  });

  it("briefs a verification run to diagnose without writing", () => {
    const prompt = buildWorkroomPrVerificationPrompt({
      capsuleId: "WC-PR7262", repository: "o/r", prNumber: 7262, prUrl: "https://github.com/o/r/pull/7262",
      baseBranch: "main", headBranch: "dependabot/x", headSha: HEAD, dependencyBot: true,
    });
    expect(prompt).toContain(`exact head SHA ${HEAD}`);
    expect(prompt).toContain("Do not edit");
    expect(prompt).toContain("Do not commit, push");
    expect(prompt).toMatch(/record_workroom_evidence/);
  });
});

describe("drive_workroom_runtime verify-pr (BI-616132D0)", () => {
  const prRoom = { repositoryFullName: "o/r", baseBranch: "main", headBranch: "dependabot/x", pullRequestNumber: 7262,
    pullRequestUrl: "https://github.com/o/r/pull/7262", updatedAt: SNAPSHOT };

  it("asks the verification mode for one exact head, with the authenticated caller as grantor", async () => {
    db.workroom.findUnique.mockResolvedValue(prRoom);
    const dispatch = vi.fn(async () => "dispatched" as const);
    const result = await verifyPullRequestTool({ capsuleId: "WC-1", action: "verify-pr", headSha: HEAD, principalId: "spoofed", grantor: "spoofed" }, "u1", undefined, dispatch);
    expect(dispatch).toHaveBeenCalledWith({
      capsuleId: "WC-1", owner: "o", repo: "r", prNumber: 7262, prUrl: "https://github.com/o/r/pull/7262", baseBranch: "main",
      headBranch: "dependabot/x", headSha: HEAD, authorizedUpdatedAt: SNAPSHOT,
      grantor: { userId: "u1", agentId: null, principalId: "prn-u1" },
    });
    expect(result).toMatchObject({ success: true, data: { outcome: "dispatched", headSha: HEAD } });
  });

  it("refuses a partial head and a room without a pull request before any dispatch", async () => {
    const dispatch = vi.fn(async () => "dispatched" as const);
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
