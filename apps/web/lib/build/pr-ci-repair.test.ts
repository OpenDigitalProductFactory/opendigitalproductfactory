// BI-085A37EC: a Build Studio PR that goes red on a required check is sent back
// to the build's own repair loop, and the repair lands as a follow-up commit.
// FB-2F2D46D5 / PR #6983 (2026-11-12) was red on Typecheck (mobile) and Unit
// tests (mobile jest) and its repair was only staged for a person.
import { describe, expect, it, vi } from "vitest";

import type { PrRepairPacket } from "./pr-follow-through";
import {
  PR_CI_REPAIR_TOOL,
  PR_FOLLOW_UP_PREFIX,
  PR_FOLLOW_UP_UNCHANGED,
  PR_FOLLOW_UP_UNCHANGED_PREFIX,
} from "./pr-ci-repair-markers";
import {
  buildWorkroomPrRepairPrompt,
  dispatchBuildPrCiRepair,
  dispatchWorkroomPrCiRepair,
  failingLogExcerpt,
  isDependencyBotAuthor,
  isEligiblePrCustodyRoom,
  jobIdFromRunUrl,
  type PrCiRepairDeps,
  type WorkroomPrCiRepairDeps,
  type WorkroomPrRepairRoomIdentity,
} from "./pr-ci-repair";
import { pendingPrFollowUpHead, resolvePrFollowUpSource } from "./pr-ci-follow-up";

const HEAD = "29f7612a3a3f443fed43e3aa8b0e784b2e152021";

function packet(overrides: Partial<PrRepairPacket> = {}): PrRepairPacket {
  return {
    headSha: HEAD,
    failureClass: "post-push-ci-failure",
    attempt: 1,
    bound: 2,
    constraints: [],
    failingChecks: [
      {
        name: "Unit tests (mobile jest)",
        conclusion: "FAILURE",
        class: "defect",
        runUrl: "https://github.com/o/r/actions/runs/43175327549/job/131038076580",
        workflowRunId: 43175327549,
      },
      {
        name: "Policy Guards (recheck)",
        conclusion: "CANCELLED",
        class: "infrastructure",
        runUrl: "https://github.com/o/r/actions/runs/43175329260/job/131038082184",
        workflowRunId: 43175329260,
      },
    ],
    ...overrides,
  };
}

function deps(overrides: Partial<PrCiRepairDeps> = {}): PrCiRepairDeps {
  return {
    phaseOf: vi.fn().mockResolvedValue("ship"),
    readJobLog: vi.fn().mockResolvedValue(
      "setup\nFAIL src/features/visitor/cart.test.ts\n  Cannot find module '@/src/features/visitor/cart'\nTests: 1 failed\n",
    ),
    returnToReview: vi.fn().mockResolvedValue(true),
    routeToRepair: vi.fn().mockResolvedValue("repair-queued"),
    queueReview: vi.fn().mockResolvedValue(undefined),
    record: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("dispatchBuildPrCiRepair", () => {
  it("hands the failing required checks and their logs to the build's repair loop", async () => {
    const d = deps();
    await expect(dispatchBuildPrCiRepair({ buildId: "FB-2F2D46D5", packet: packet() }, d)).resolves.toBe("dispatched");

    expect(d.returnToReview).toHaveBeenCalledWith("FB-2F2D46D5");
    expect(d.readJobLog).toHaveBeenCalledWith(131038076580);
    const [, failure] = vi.mocked(d.routeToRepair).mock.calls[0];
    expect(failure.source).toBe("tests");
    // Only the defect is repaired; the infrastructure check is not code to fix.
    expect(failure.failedGuards).toEqual(["Unit tests (mobile jest)"]);
    const finding = failure.findings?.[0]?.description ?? "";
    expect(finding).toContain("Unit tests (mobile jest)");
    expect(finding).toContain("job/131038076580");
    expect(finding).toContain("Cannot find module '@/src/features/visitor/cart'");
    expect(d.record).toHaveBeenCalledWith("FB-2F2D46D5", expect.stringContaining(`[dispatched head=${HEAD}]`));
    expect(d.queueReview).not.toHaveBeenCalled();
  });

  it("dispatches nothing for a build that is not in ship", async () => {
    const d = deps({ phaseOf: vi.fn().mockResolvedValue("build") });
    await expect(dispatchBuildPrCiRepair({ buildId: "FB-1", packet: packet() }, d)).resolves.toBe("unavailable");
    expect(d.returnToReview).not.toHaveBeenCalled();
    expect(d.routeToRepair).not.toHaveBeenCalled();
  });

  it("dispatches nothing when no failing check is a defect", async () => {
    const d = deps();
    const infraOnly = packet({ failingChecks: packet().failingChecks.filter((c) => c.class !== "defect") });
    await expect(dispatchBuildPrCiRepair({ buildId: "FB-1", packet: infraOnly }, d)).resolves.toBe("unavailable");
    expect(d.returnToReview).not.toHaveBeenCalled();
  });

  it("still repairs when a job log cannot be read, naming the check and its run", async () => {
    const d = deps({ readJobLog: vi.fn().mockRejectedValue(new Error("HTTP 403 rate limit")) });
    await expect(dispatchBuildPrCiRepair({ buildId: "FB-1", packet: packet() }, d)).resolves.toBe("dispatched");
    const [, failure] = vi.mocked(d.routeToRepair).mock.calls[0];
    expect(failure.findings?.[0]?.description).toContain("job/131038076580");
  });

  it("re-verifies instead and reports unavailable when the repair loop does not take it", async () => {
    const d = deps({ routeToRepair: vi.fn().mockResolvedValue("escalated") });
    await expect(dispatchBuildPrCiRepair({ buildId: "FB-1", packet: packet() }, d)).resolves.toBe("unavailable");
    expect(d.queueReview).toHaveBeenCalledWith("FB-1");
    expect(d.record).not.toHaveBeenCalledWith("FB-1", expect.stringContaining("[dispatched"));
  });

  it("reports unavailable when the build cannot leave ship", async () => {
    const d = deps({ returnToReview: vi.fn().mockResolvedValue(false) });
    await expect(dispatchBuildPrCiRepair({ buildId: "FB-1", packet: packet() }, d)).resolves.toBe("unavailable");
    expect(d.routeToRepair).not.toHaveBeenCalled();
  });
});

describe("pendingPrFollowUpHead", () => {
  const dispatched = { tool: PR_CI_REPAIR_TOOL, summary: `[dispatched head=${HEAD}] attempt 1 of 2: Unit tests (mobile jest)` };

  it("is the dispatched head until a follow-up settles it", () => {
    expect(pendingPrFollowUpHead([])).toBeNull();
    expect(pendingPrFollowUpHead([dispatched])).toBe(HEAD);
    expect(pendingPrFollowUpHead([dispatched, { tool: "auto_open_pr", summary: `${PR_FOLLOW_UP_PREFIX} PR #6983 created.` }])).toBeNull();
    expect(pendingPrFollowUpHead([dispatched, { tool: "auto_open_pr", summary: `${PR_FOLLOW_UP_UNCHANGED_PREFIX} x` }])).toBeNull();
  });

  it("stays pending across a refused follow-up attempt and follows the latest dispatch", () => {
    const refused = { tool: "auto_open_pr", summary: "Pull request not opened; a publication guard refused: x" };
    expect(pendingPrFollowUpHead([dispatched, refused])).toBe(HEAD);
    const settled = { tool: "auto_open_pr", summary: `${PR_FOLLOW_UP_PREFIX} done` };
    const second = { tool: PR_CI_REPAIR_TOOL, summary: "[dispatched head=abc123def456] attempt 2 of 2: X" };
    expect(pendingPrFollowUpHead([dispatched, settled, second])).toBe("abc123def456");
  });
});

describe("log reading", () => {
  it("finds the job id in a check run URL", () => {
    expect(jobIdFromRunUrl("https://github.com/o/r/actions/runs/1/job/131038076580")).toBe(131038076580);
    expect(jobIdFromRunUrl("https://probot.github.io/apps/dco/")).toBeNull();
    expect(jobIdFromRunUrl(null)).toBeNull();
  });

  it("keeps the error lines and the tail, bounded", () => {
    const log = [
      ...Array.from({ length: 500 }, (_, i) => `2026-11-12T07:30:00.0000000Z noise ${i}`),
      "2026-11-12T07:30:01.0000000Z error TS2307: Cannot find module './cart'",
      ...Array.from({ length: 100 }, (_, i) => `2026-11-12T07:30:02.0000000Z more ${i}`),
    ].join("\n");
    const excerpt = failingLogExcerpt(log);
    expect(excerpt).toContain("error TS2307: Cannot find module './cart'");
    expect(excerpt).not.toContain("2026-11-12T07:30:01");
    expect(excerpt).toContain("more 99");
    expect(excerpt).not.toContain("noise 10\n");
    expect(excerpt.length).toBeLessThanOrEqual(4000);
  });
});

describe("resolvePrFollowUpSource", () => {
  function github(routes: Record<string, { status: number; body: unknown }>) {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      const hit = Object.entries(routes).find(([suffix]) => url.endsWith(suffix));
      const res = hit?.[1] ?? { status: 404, body: {} };
      return { ok: res.status < 300, status: res.status, json: async () => res.body, text: async () => "" } as Response;
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }

  it("builds on the PR head and restores a path the repaired change no longer touches", async () => {
    const { fetchImpl } = github({
      [`/git/commits/${HEAD}`]: { status: 200, body: { tree: { sha: "head-tree" } } },
      [`/compare/main...${HEAD}`]: {
        status: 200,
        body: {
          merge_base_commit: { sha: "base-1" },
          files: [{ filename: "apps/mobile/a.ts" }, { filename: "apps/mobile/dropped.ts" }, { filename: "apps/mobile/added.ts" }],
        },
      },
      "/contents/apps/mobile/dropped.ts?ref=base-1": { status: 200, body: { sha: "blob-at-base", type: "file" } },
      "/contents/apps/mobile/added.ts?ref=base-1": { status: 404, body: {} },
    });
    const source = await resolvePrFollowUpSource({
      owner: "o", repo: "r", baseBranch: "main", headSha: HEAD, token: "t", fetchImpl,
      diffPaths: ["apps/mobile/a.ts"],
    });
    expect(source).toEqual({
      commitSha: HEAD,
      treeSha: "head-tree",
      restore: [
        { path: "apps/mobile/dropped.ts", sha: "blob-at-base" },
        { path: "apps/mobile/added.ts", sha: null },
      ],
    });
  });

  it("throws rather than guess when the PR head cannot be read", async () => {
    const { fetchImpl } = github({});
    await expect(resolvePrFollowUpSource({
      owner: "o", repo: "r", baseBranch: "main", headSha: HEAD, token: "t", fetchImpl, diffPaths: ["a"],
    })).rejects.toThrow(/could not read/i);
  });
});

it("names the unchanged-repair sentinel the publisher throws", () => {
  expect(PR_FOLLOW_UP_UNCHANGED).toMatch(/changed nothing/);
});

describe("BI-C3EBDCEC VERIFY-PR-2: PR-only Build Studio custody repair dispatch", () => {
  function custodyRoom(overrides: Partial<WorkroomPrRepairRoomIdentity> = {}): WorkroomPrRepairRoomIdentity {
    return {
      id: "room-7184",
      capsuleId: "WC-PR7184",
      status: "ready",
      archivedAt: null,
      executorKind: "build-studio",
      featureBuildId: null,
      repositoryFullName: "o/r",
      baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      headSha: HEAD,
      updatedAt: new Date("2026-11-29T00:00:00Z"),
      pullRequestNumber: 7184,
      pullRequestUrl: "https://github.com/o/r/pull/7184",
      workspaceState: {
        prCustody: {
          mode: "build-studio-custody",
          recoveryReason: null,
          repositoryFullName: "o/r",
          prNumber: 7184,
          prUrl: "https://github.com/o/r/pull/7184",
          headRepositoryFullName: "o/r",
          headRef: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
          baseBranch: "main",
          headSha: HEAD,
          isDraft: false,
          authorLogin: "dependabot[bot]",
          authorType: "Bot",
          accountableOwnerPrincipalId: "prin-owner",
          standingRoomCapsuleId: "WC-STANDING",
        },
      },
      ...overrides,
    };
  }

  function workroomDeps(overrides: Partial<WorkroomPrCiRepairDeps> = {}): WorkroomPrCiRepairDeps {
    return {
      readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom()),
      readJobLog: vi.fn().mockResolvedValue(
        "FAIL SBOM Divergence Guard — duplicate @babel/runtime@7.29.15 alongside 7.29.14\nFAIL Derived Artifact Registry — regenerate disposition matrix\n",
      ),
      resolveActor: vi.fn().mockResolvedValue({ userId: "u-owner", agentId: PR_CI_REPAIR_TOOL, principalId: "prin-owner" }),
      isSessionLive: vi.fn().mockReturnValue(false),
      claimDispatch: vi.fn().mockResolvedValue(true),
      selectProviderAccount: vi.fn().mockResolvedValue({ provider: "codex", connectionId: "conn-codex" }),
      startSession: vi.fn().mockResolvedValue({ success: true, message: "started" }),
      sendTurn: vi.fn().mockResolvedValue({ success: true, message: "sent" }),
      recordActivity: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    };
  }

  function policyGuardPacket(overrides: Partial<PrRepairPacket> = {}): PrRepairPacket {
    return packet({
      failingChecks: [
        {
          name: "Policy Guards (source)",
          conclusion: "FAILURE",
          class: "defect",
          runUrl: "https://github.com/o/r/actions/runs/99/job/9901",
          workflowRunId: 99,
        },
      ],
      constraints: [
        "Push a new DCO-signed commit to the same branch; final main-plus-PR integration belongs to required GitHub checks and the protected merge queue.",
        "Never merge, force-push, dismiss a check or edit required-check configuration.",
      ],
      ...overrides,
    });
  }

  it("checks explicit same-repo Build Studio custody eligibility without granting authority from branch names", () => {
    expect(isEligiblePrCustodyRoom(custodyRoom())).toBe(true);
    expect(isEligiblePrCustodyRoom(custodyRoom({ featureBuildId: "fb-1" }))).toBe(false);
    expect(isEligiblePrCustodyRoom(custodyRoom({ executorKind: "human" }))).toBe(false);
    expect(isEligiblePrCustodyRoom(custodyRoom({
      workspaceState: {
        prCustody: { ...(custodyRoom().workspaceState as { prCustody: Record<string, unknown> }).prCustody, mode: "observe-only", recoveryReason: "fork-pull-request" },
      },
    }))).toBe(false);
    expect(isEligiblePrCustodyRoom(custodyRoom({
      workspaceState: {
        prCustody: { ...(custodyRoom().workspaceState as { prCustody: Record<string, unknown> }).prCustody, headRepositoryFullName: "fork/r" },
      },
    }))).toBe(false);
    expect(isDependencyBotAuthor({ authorLogin: "dependabot[bot]", authorType: "Bot" })).toBe(true);
    expect(isDependencyBotAuthor({ authorLogin: "octocat", authorType: "User" })).toBe(false);
  });

  it("dispatches a bounded dependency-bot repair with lockfile dedup and SBOM budget policy boundaries", async () => {
    const d = workroomDeps();
    const res = await dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184",
      owner: "o",
      repo: "r",
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prNumber: 7184,
      prUrl: "https://github.com/o/r/pull/7184",
      baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner",
      authorLogin: "dependabot[bot]",
      authorType: "Bot",
      packet: policyGuardPacket(),
    }, d);

    expect(res).toBe("dispatched");
    expect(d.readJobLog).toHaveBeenCalledWith(9901);
    expect(d.startSession).toHaveBeenCalledTimes(1);
    const startArg = vi.mocked(d.startSession).mock.calls[0]![0];
    expect(startArg.provider).toBe("codex");
    expect(startArg.connectionId).toBe("conn-codex");
    expect(startArg.prompt).toContain("Policy Guards (source)");
    expect(startArg.prompt).toContain("SBOM Divergence Guard");
    expect(startArg.prompt).toContain("Deduplicate pnpm-lock.yaml cleanly");
    expect(startArg.prompt).toContain("SBOM budget increase");
    expect(startArg.prompt).toContain("git commit -s");
    expect(startArg.prompt).toContain(HEAD);
    expect(d.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      roomId: "room-7184",
      summary: expect.stringContaining(`[dispatched head=${HEAD}]`),
    }));
  });

  it("dispatches coworker-owned custody through the admitted Workroom coordinator", async () => {
    const coworkerPrincipalId = "prin-custody-coworker";
    const coordinatorPrincipalId = "prin-admitted-coordinator";
    const coordinatorUserId = "user-admitted-coordinator";
    const room = custodyRoom();
    const { prCustody } = room.workspaceState as { prCustody: Record<string, unknown> };
    const start = vi.fn(async ({ actor }: { actor: { principalId: string | null; userId: string } }) =>
      actor.principalId === coordinatorPrincipalId && actor.userId === coordinatorUserId
        ? { success: true, message: "admitted" }
        : { success: false, error: "unauthorized", message: "Not admitted to this Workroom" });
    const recordActivity = vi.fn().mockResolvedValue(undefined);
    vi.doMock("@dpf/db", () => {
      const prisma = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
        workroom: {
          findUnique: vi.fn().mockResolvedValue({
            ...room,
            requestedByPrincipalId: coworkerPrincipalId,
            createdByPrincipalId: coworkerPrincipalId,
            leaseHolderPrincipalId: coworkerPrincipalId,
            workspaceState: { prCustody: { ...prCustody, accountableOwnerPrincipalId: coworkerPrincipalId } },
          }),
        },
        workroomParticipant: {
          findMany: vi.fn().mockResolvedValue([
            { id: "participant-coworker", principalId: coworkerPrincipalId, roles: ["contributor"], lifecycle: "active" },
            { id: "participant-coordinator", principalId: coordinatorPrincipalId, roles: ["coordinator"], lifecycle: "active" },
          ]),
        },
        principalAlias: {
          findFirst: vi.fn(async ({ where }: { where: { principalId: string; aliasType: string } }) =>
            where.principalId === coordinatorPrincipalId && where.aliasType === "user"
              ? { aliasValue: coordinatorUserId }
              : null),
        },
        user: { findUnique: vi.fn().mockResolvedValue({ id: coordinatorUserId, isActive: true, workHandedOverAt: null }) },
        aiProviderConnection: {
          findMany: vi.fn().mockResolvedValue([{ status: "active", connectionId: "conn-codex" }]),
        },
        workroomActivity: { create: recordActivity, findFirst: vi.fn().mockResolvedValue(null), createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return { prisma };
    });
    vi.doMock("@/lib/workroom-runtime/runtime-account", () => ({ runtimeAccountDriver: () => "codex" }));
    vi.doMock("@/lib/workroom-runtime/runtime-tools", () => ({ workroomRuntimeSupervisor: () => ({ start }) }));

    try {
      const outcome = await dispatchWorkroomPrCiRepair({
        capsuleId: "WC-PR7184",
        owner: "o",
        repo: "r",
        authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
        prNumber: 7184,
        prUrl: "https://github.com/o/r/pull/7184",
        baseBranch: "main",
        headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
        accountableOwnerPrincipalId: coworkerPrincipalId,
        packet: policyGuardPacket(),
      });

      expect.soft(outcome).toBe("dispatched");
      expect(recordActivity).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          summary: expect.stringContaining(`[dispatched head=${HEAD}]`),
          payload: expect.objectContaining({
            custodyPrincipalId: coworkerPrincipalId,
            runtimeActorPrincipalId: coordinatorPrincipalId,
            identityBasis: "active-workroom-coordinator",
          }),
        }),
      }));
      expect(start).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledWith(expect.objectContaining({
        capsuleId: "WC-PR7184",
        actor: expect.objectContaining({ userId: coordinatorUserId, principalId: coordinatorPrincipalId }),
        prompt: expect.stringContaining(HEAD),
      }));
    } finally {
      vi.doUnmock("@dpf/db");
      vi.doUnmock("@/lib/workroom-runtime/runtime-account");
      vi.doUnmock("@/lib/workroom-runtime/runtime-tools");
    }
  });

  it("refuses dispatch when the PR head moved (stale callback cannot publish)", async () => {
    const d = workroomDeps({
      readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom({ headSha: "f".repeat(40) })),
    });
    const res = await dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184",
      owner: "o",
      repo: "r",
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prNumber: 7184,
      prUrl: "https://github.com/o/r/pull/7184",
      baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner",
      packet: policyGuardPacket(),
    }, d);

    expect(res).toBe("unavailable");
    expect(d.startSession).not.toHaveBeenCalled();
    expect(d.sendTurn).not.toHaveBeenCalled();
  });

  it("refuses dispatch from an old authorization snapshot before any reservation or runtime work", async () => {
    const d = workroomDeps({ readRoomIdentity: vi.fn().mockResolvedValue(custodyRoom({
      updatedAt: new Date("2026-11-29T00:00:01Z"),
    })) });
    const result = await dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184", owner: "o", repo: "r", prNumber: 7184,
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prUrl: "https://github.com/o/r/pull/7184", baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner", packet: policyGuardPacket(),
    }, d);
    expect(result).toBe("repair-authority-changed");
    expect(d.claimDispatch).not.toHaveBeenCalled();
    expect(d.startSession).not.toHaveBeenCalled();
    expect(d.sendTurn).not.toHaveBeenCalled();
  });

  it("reuses a live supervised runtime session via sendTurn instead of opening a second session", async () => {
    const d = workroomDeps({ isSessionLive: vi.fn().mockReturnValue(true) });
    const res = await dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184",
      owner: "o",
      repo: "r",
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prNumber: 7184,
      prUrl: "https://github.com/o/r/pull/7184",
      baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner",
      packet: policyGuardPacket(),
    }, d);

    expect(res).toBe("dispatched");
    expect(d.sendTurn).toHaveBeenCalledTimes(1);
    expect(d.startSession).not.toHaveBeenCalled();
  });

  it("reserves the startup retry once and never attaches it to an already-live runtime", async () => {
    const claimDispatch = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const d = workroomDeps({ claimDispatch });
    const retry = {
      capsuleId: "WC-PR7184", owner: "o", repo: "r", prNumber: 7184,
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prUrl: "https://github.com/o/r/pull/7184", baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner", packet: policyGuardPacket({ startupRetry: true }),
    };
    expect(await dispatchWorkroomPrCiRepair(retry, d)).toBe("dispatched");
    expect(await dispatchWorkroomPrCiRepair(retry, d)).toBe("unavailable");
    vi.mocked(d.isSessionLive).mockReturnValue(true);
    expect(await dispatchWorkroomPrCiRepair(retry, d)).toBe("unavailable");
    expect(claimDispatch).toHaveBeenCalledTimes(2);
    expect(d.startSession).toHaveBeenCalledTimes(1);
    expect(d.sendTurn).not.toHaveBeenCalled();
    expect(claimDispatch).toHaveBeenCalledWith("room-7184", HEAD, "startup-retry", false, expect.any(Date));
  });

  it("defers a competing sweep that sees the local runtime before durable acceptance", async () => {
    const d = workroomDeps({
      isSessionLive: vi.fn().mockReturnValue(true),
      readAcceptedDispatch: vi.fn().mockResolvedValue(false),
      readReservationProgress: vi.fn().mockResolvedValue("in-flight"),
    });
    const outcome = await dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184", owner: "o", repo: "r", prNumber: 7184,
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prUrl: "https://github.com/o/r/pull/7184", baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner", packet: policyGuardPacket({ startupRetry: true }),
    }, d);
    expect(outcome).toBe("repair-dispatch-in-flight");
    expect(d.claimDispatch).not.toHaveBeenCalled();
    expect(d.sendTurn).not.toHaveBeenCalled();
  });

  it("does not duplicate an initial dispatch if its projection write was lost", async () => {
    const claimDispatch = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const d = workroomDeps({ claimDispatch });
    const input = {
      capsuleId: "WC-PR7184", owner: "o", repo: "r", prNumber: 7184,
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prUrl: "https://github.com/o/r/pull/7184", baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner", packet: policyGuardPacket(),
    };
    expect(await dispatchWorkroomPrCiRepair(input, d)).toBe("dispatched");
    vi.mocked(d.isSessionLive).mockReturnValue(true);
    expect(await dispatchWorkroomPrCiRepair(input, d)).toBe("unavailable");
    expect(claimDispatch).toHaveBeenNthCalledWith(1, "room-7184", HEAD, "initial", false, expect.any(Date));
    expect(claimDispatch).toHaveBeenNthCalledWith(2, "room-7184", HEAD, "initial", true, expect.any(Date));
    expect(d.startSession).toHaveBeenCalledTimes(1);
    expect(d.sendTurn).not.toHaveBeenCalled();
  });

  it("recovers an accepted retry after lost projection without reserving or dispatching again", async () => {
    const readAcceptedDispatch = vi.fn().mockResolvedValue(true);
    const d = workroomDeps({ readAcceptedDispatch, isSessionLive: vi.fn().mockReturnValue(true) });
    const outcome = await dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184", owner: "o", repo: "r", prNumber: 7184,
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prUrl: "https://github.com/o/r/pull/7184", baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner", packet: policyGuardPacket({ startupRetry: true }),
    }, d);
    expect(outcome).toBe("dispatched");
    expect(readAcceptedDispatch).toHaveBeenCalledWith("room-7184", "WC-PR7184", `repair-dispatch:startup-retry:${HEAD}`);
    expect(d.claimDispatch).not.toHaveBeenCalled();
    expect(d.startSession).not.toHaveBeenCalled();
    expect(d.sendTurn).not.toHaveBeenCalled();
  });

  it("distinguishes startup failure from an unavailable turn on a live session", async () => {
    const error = { success: false, error: "runtime_unavailable", message: "Worker initialization exited", data: { startupPhase: "before-session-open" } };
    const d = workroomDeps({
      startSession: vi.fn().mockResolvedValue(error),
      sendTurn: vi.fn().mockResolvedValue(error),
    });
    const input = {
      capsuleId: "WC-PR7184", owner: "o", repo: "r", prNumber: 7184,
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prUrl: "https://github.com/o/r/pull/7184", baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner", packet: policyGuardPacket(),
    };
    expect(await dispatchWorkroomPrCiRepair(input, d)).toBe("repair-startup-unavailable");
    vi.mocked(d.startSession).mockResolvedValue({ ...error, data: { startupPhase: "unknown" } });
    expect(await dispatchWorkroomPrCiRepair(input, d)).toBe("unavailable");
    vi.mocked(d.isSessionLive).mockReturnValue(true);
    expect(await dispatchWorkroomPrCiRepair(input, d)).toBe("unavailable");
  });

  it("returns unavailable honestly when no runtime account or owner actor is available", async () => {
    const noAccount = workroomDeps({ selectProviderAccount: vi.fn().mockResolvedValue(null) });
    await expect(dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184",
      owner: "o",
      repo: "r",
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prNumber: 7184,
      prUrl: "https://github.com/o/r/pull/7184",
      baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner",
      packet: policyGuardPacket(),
    }, noAccount)).resolves.toBe("unavailable");
    expect(noAccount.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ reason: "runtime-account-unavailable" }),
    }));

    const noActor = workroomDeps({ resolveActor: vi.fn().mockResolvedValue(null) });
    await expect(dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184",
      owner: "o",
      repo: "r",
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prNumber: 7184,
      prUrl: "https://github.com/o/r/pull/7184",
      baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner",
      packet: policyGuardPacket(),
    }, noActor)).resolves.toBe("repair-identity-unavailable");
    expect(noActor.startSession).not.toHaveBeenCalled();
    expect(noActor.readJobLog).not.toHaveBeenCalled();
    expect(noActor.recordActivity).not.toHaveBeenCalled();
  });

  it("keeps a refused coordinator dispatch refused without trying a second identity", async () => {
    const d = workroomDeps({
      resolveActor: vi.fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ userId: "u-coordinator", agentId: PR_CI_REPAIR_TOOL, principalId: "prin-coordinator" }),
      findAdmittedCoordinator: vi.fn().mockResolvedValue("prin-coordinator"),
      startSession: vi.fn().mockResolvedValue({ success: false, error: "workroom_access_denied", message: "Grant refused" }),
    });
    await expect(dispatchWorkroomPrCiRepair({
      capsuleId: "WC-PR7184",
      owner: "o",
      repo: "r",
      authorizedUpdatedAt: new Date("2026-11-29T00:00:00Z"),
      prNumber: 7184,
      prUrl: "https://github.com/o/r/pull/7184",
      baseBranch: "main",
      headBranch: "dependabot/npm_and_yarn/minor-and-patch-d73a48238d",
      accountableOwnerPrincipalId: "prin-owner",
      packet: policyGuardPacket(),
    }, d)).resolves.toBe("repair-identity-refused");
    expect(d.resolveActor).toHaveBeenCalledTimes(2);
    expect(d.startSession).toHaveBeenCalledTimes(1);
    expect(d.sendTurn).not.toHaveBeenCalled();
  });

  it("omits dependency-bot rules for non-bot PRs while keeping core publication constraints", () => {
    const prompt = buildWorkroomPrRepairPrompt({
      capsuleId: "WC-1",
      repository: "o/r",
      prNumber: 12,
      prUrl: "https://github.com/o/r/pull/12",
      baseBranch: "main",
      headBranch: "feat/example",
      packet: policyGuardPacket(),
      findings: [{ checkName: "Typecheck", conclusion: "FAILURE", runUrl: null, excerpt: "error TS2322" }],
      dependencyBot: false,
    });
    expect(prompt).toContain("error TS2322");
    expect(prompt).toContain("git commit -s");
    expect(prompt).not.toContain("Dependency-bot intent preservation");
  });
});
