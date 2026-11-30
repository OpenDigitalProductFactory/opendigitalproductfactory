import { describe, expect, it, vi } from "vitest";

import { decideBuildPrDeliveryAction, executeBuildPrDeliveryAction, initializeAndReconcileBuildPrDelivery } from "./build-pr-delivery-reconciler";
import { projectGithubPrReadiness, type GithubPrObservation } from "./github-pr-readiness";
import { createBuildPrDeliveryState, readBuildPrDeliveryState, writeBuildPrDeliveryState, type BuildPrDeliveryStateV1 } from "./build-pr-delivery-state";

const state = createBuildPrDeliveryState({
  repository: "o/r",
  prNumber: 42,
  prUrl: "https://github.com/o/r/pull/42",
});

describe("decideBuildPrDeliveryAction", () => {
  it("queues an evidence-cleared exact head once", () => {
    expect(decideBuildPrDeliveryAction({
      state: { ...state, queueIntentHeadSha: "abc" },
      readiness: { kind: "ready", headSha: "abc" },
    })).toEqual({ kind: "queue", headSha: "abc" });
    expect(decideBuildPrDeliveryAction({
      state: { ...state, lastActuatedHeadSha: "abc", status: "queued" },
      readiness: { kind: "ready", headSha: "abc" },
    })).toEqual({ kind: "wait", status: "checking", headSha: "abc", reason: "queue-confirmation-missing" });
  });

  it("updates a stale head within budget and escalates when exhausted", () => {
    expect(decideBuildPrDeliveryAction({
      state,
      readiness: { kind: "behind", headSha: "abc" },
    })).toEqual({ kind: "update-branch", headSha: "abc" });
    expect(decideBuildPrDeliveryAction({
      state: { ...state, staleUpdateAttempts: 2 },
      readiness: { kind: "behind", headSha: "abc" },
    })).toEqual({ kind: "escalate", status: "escalated", headSha: "abc", reason: "stale-update-budget-exhausted" });
  });

  it("never auto-edits conflicts and honors closure", () => {
    expect(decideBuildPrDeliveryAction({
      state,
      readiness: { kind: "conflict", headSha: "abc" },
    })).toEqual({ kind: "escalate", status: "escalated", headSha: "abc", reason: "true-merge-conflict" });
    expect(decideBuildPrDeliveryAction({
      state,
      readiness: { kind: "closed", headSha: "abc" },
    })).toEqual({ kind: "escalate", status: "closed", headSha: "abc", reason: "pull-request-closed-unmerged" });
    expect(decideBuildPrDeliveryAction({
      state,
      readiness: { kind: "closed", headSha: "abc" },
      prOnlyCustody: true,
    })).toEqual({ kind: "wait", status: "closed", headSha: "abc", reason: "pull-request-closed-unmerged-closeout" });
  });

  it("keeps merge distinct from governed deployment", () => {
    expect(decideBuildPrDeliveryAction({
      state,
      readiness: { kind: "merged", headSha: "abc" },
    })).toEqual({ kind: "wait", status: "awaiting-release", headSha: "abc", reason: "merged-awaiting-governed-release" });
  });

  it("parks checks and bounds unknown observations", () => {
    expect(decideBuildPrDeliveryAction({
      state,
      readiness: { kind: "checking", headSha: "abc", reason: "checks-pending" },
    })).toEqual({ kind: "wait", status: "checking", headSha: "abc", reason: "checks-pending" });
    // BI-0EDCF2EC: the lifetime observation count is not an unknown streak.
    expect(decideBuildPrDeliveryAction({
      state: { ...state, reconciliationAttempts: 6 },
      readiness: { kind: "unknown", headSha: "abc", reason: "merge-state-unknown" },
    })).toEqual({ kind: "wait", status: "checking", headSha: "abc", reason: "merge-state-unknown" });
  });
});

function observation(overrides: Partial<GithubPrObservation> = {}): GithubPrObservation {
  return {
    nodeId: "PR_node",
    number: 42,
    url: "https://github.com/o/r/pull/42",
    state: "OPEN",
    merged: false,
    headSha: "sha1",
    mergeStateStatus: "CLEAN",
    unresolvedReviewThreads: 0,
    reviewThreadsComplete: true,
    checksComplete: true,
    checks: [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }],
    autoMergeEnabled: false,
    mergeQueueEntry: false,
    ...overrides,
  };
}

/** A GitHub fake that records every call and answers each endpoint as GitHub does. */
function githubFake() {
  const calls: Array<{ url: string; method: string; body: string | null }> = [];
  const fetchImpl = vi.fn(async (url: string, init: { method: string; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body ?? null });
    if (url.endsWith("/graphql")) return { ok: true, status: 200, json: async () => ({ data: { enablePullRequestAutoMerge: { pullRequest: { number: 42 } } } }) };
    if (url.endsWith("/rerun-failed-jobs")) return { status: 201 };
    if (url.endsWith("/update-branch")) return { status: 202 };
    return { status: 404 };
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

async function run(input: {
  observed: GithubPrObservation;
  mode?: "off" | "shadow" | "enforce";
  actuationAllowed?: boolean;
  repairAuthority?: "dispatch" | "propose" | "record";
  dispatchRepair?: Parameters<typeof executeBuildPrDeliveryAction>[0]["dispatchRepair"];
  from?: typeof state;
  routeQueueHold?: Parameters<typeof executeBuildPrDeliveryAction>[0]["routeQueueHold"];
  routeConversationHold?: Parameters<typeof executeBuildPrDeliveryAction>[0]["routeConversationHold"];
}) {
  const github = githubFake();
  const outcome = await executeBuildPrDeliveryAction({
    state: input.from ?? state,
    observation: input.observed,
    readiness: projectGithubPrReadiness(input.observed),
    mode: input.mode ?? "enforce",
    token: "t",
    owner: "o",
    repo: "r",
    fetchImpl: github.fetchImpl,
    actuationAllowed: input.actuationAllowed,
    repairAuthority: input.repairAuthority,
    dispatchRepair: input.dispatchRepair,
    routeQueueHold: input.routeQueueHold,
    routeConversationHold: input.routeConversationHold,
  });
  return { ...outcome, calls: github.calls };
}

const redDefect = observation({
  mergeStateStatus: "BLOCKED",
  checks: [{ name: "typecheck", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://x/run/9", workflowRunId: 9 }],
});
const redInfra = observation({
  mergeStateStatus: "BLOCKED",
  checks: [{ name: "build", status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: "https://x/run/5", workflowRunId: 5 }],
});

describe("executeBuildPrDeliveryAction — PR follow-through (BI-88341B5D)", () => {
  it("arms auto-merge through the merge queue when checks are green, and never merges by hand", async () => {
    const outcome = await run({ observed: observation(), from: { ...state, queueIntentHeadSha: "sha1" } });
    expect(outcome.actuated).toBe(true);
    expect(outcome.state.status).toBe("armed");
    expect(outcome.calls).toHaveLength(1);
    expect(outcome.calls[0]?.body).toContain("enablePullRequestAutoMerge");
    expect(outcome.calls[0]?.body).toContain('"expectedHeadOid":"sha1"');
    expect(
      outcome.calls.some((call) => {
        const text = `${call.url} ${call.body ?? ""}`;
        // No direct merge: neither the GraphQL mutation nor a REST URL ending in /merge.
        return /mergePullRequest/.test(text) || /\/merge"?$/.test(text);
      }),
    ).toBe(false);
  });

  it("records one exact-head conversation hold, rechecks it, then observes the same request into the queue", async () => {
    const route = vi.fn(async () => "PIR-review");
    const url = "https://github.com/o/r/pull/42#discussion_r1";
    const seen = observation({
      autoMergeEnabled: true, mergeStateStatus: "BLOCKED", unresolvedReviewThreads: 1,
      unresolvedReviewThreadUrls: [url],
    });
    const first = await run({ observed: seen, routeConversationHold: route });
    expect(first.state.status).toBe("armed");
    expect(first.action).toMatchObject({ kind: "wait", headSha: "sha1", reason: "review-threads-unresolved" });
    expect(first.state.conversationHold).toMatchObject({
      headSha: "sha1", reason: "review-threads-unresolved", count: 1, urls: [url], routeReportId: "PIR-review",
    });
    const persisted = readBuildPrDeliveryState(writeBuildPrDeliveryState({}, first.state))!;
    const unread = await run({ observed: { ...seen, reviewThreadsComplete: false }, from: persisted, routeConversationHold: route });
    expect(unread.state.conversationHold).toEqual(persisted.conversationHold);
    const again = await run({ observed: seen, from: unread.state, routeConversationHold: route });
    expect(route).toHaveBeenCalledTimes(1);
    const resolved = await run({ observed: { ...seen, unresolvedReviewThreads: 0 }, from: again.state, routeConversationHold: route });
    expect(resolved.state.conversationHold).toBeNull();
    expect(resolved.state.status).toBe("armed");
    const queued = await run({ observed: { ...seen, mergeQueueEntry: true }, from: resolved.state, routeConversationHold: route });
    expect(queued.state.status).toBe("queued");
    for (const result of [first, unread, again, resolved, queued]) expect(result.calls).toEqual([]);
  });

  it.each([{ mode: "shadow" }, { actuationAllowed: false }, { repairAuthority: "record" }] as const)(
    "records the armed conversation hold without routing in a restricted room (%o)",
    async (posture) => {
      const route = vi.fn(async () => "PIR-should-not-exist");
      const outcome = await run({
        ...posture, observed: observation({ autoMergeEnabled: true, unresolvedReviewThreads: 1 }),
        routeConversationHold: route,
      });
      expect(outcome.state.conversationHold).toMatchObject({ headSha: "sha1", routeReportId: null });
      expect(route).not.toHaveBeenCalled();
      expect(outcome.calls).toEqual([]);
    },
  );

  it("does not arm a green external PR on readiness alone", async () => {
    const outcome = await run({ observed: observation(), from: state });
    expect(outcome.calls).toEqual([]);
    expect(outcome.action).toMatchObject({ kind: "wait", reason: "queue-intent-required" });
  });

  it("does not reuse explicit queue intent on a different head or override changes requested", async () => {
    const from = { ...state, queueIntentHeadSha: "prior" };
    const moved = await run({ observed: observation(), from });
    expect(moved.calls).toEqual([]);
    const reviewed = await run({ observed: observation({ changesRequested: true }),
      from: { ...from, queueIntentHeadSha: "sha1" } });
    expect(reviewed.calls).toEqual([]);
    expect(reviewed.action).toMatchObject({ kind: "wait", reason: "changes-requested" });
  });

  it("retains a removal for its old head but returns the new head to normal readiness on every tick", async () => {
    const event = { kind: "removed" as const, id: "old-removal", at: "2026-11-25T22:54:08Z",
      reason: "failed_checks", groupHeadSha: "group1", failingChecks: [] };
    const held = await run({ observed: observation({ queueEvent: event }), from: state });
    expect(held.state.status).toBe("removed");
    const newHead = observation({ headSha: "sha2", queueEvent: event });
    const next = await run({ observed: newHead, from: held.state });
    expect(next.action).toMatchObject({ kind: "wait", reason: "queue-intent-required" });
    expect(next.state.queueHold).toBeNull();
    expect((await run({ observed: newHead, from: next.state })).state.queueHold).toBeNull();
    const fresh = await run({ observed: newHead, from: { ...next.state, queueIntentHeadSha: "sha2" } });
    expect(fresh.state.status).toBe("armed");
    expect(fresh.calls).toHaveLength(1);
  });

  it("owns an ejected queue attempt through a named handoff and checks for authorized recovery", async () => {
    const armed = await run({ observed: observation({ autoMergeEnabled: true }) });
    expect(armed.state.status).toBe("armed");
    const enrolled = await run({ observed: observation({ mergeQueueEntry: true }), from: armed.state });
    expect(enrolled.state.status).toBe("queued");
    const routeQueueHold = vi.fn().mockResolvedValue("PIR-queue");
    const removed = observation({
      queueEvent: {
        kind: "removed", id: "event-1", at: "2026-11-25T22:54:08Z", reason: "failed_checks",
        groupHeadSha: "group1",
        failingChecks: [{ name: "UX Route Budget Sweep", conclusion: "FAILURE", url: "https://github.com/o/r/actions/runs/9" }],
      },
    });
    const held = await run({ from: enrolled.state, observed: removed, routeQueueHold });
    expect(held.state.status).toBe("removed");
    expect(held.state.queueHold).toMatchObject({
      headSha: "sha1", eventId: "event-1", groupHeadSha: "group1", owner: "hosted-ci-owner",
      failingChecks: [{ name: "UX Route Budget Sweep" }], routeReportId: "PIR-queue",
    });
    expect(held.state.nextObservationAt).toEqual(expect.any(String));
    expect(held.calls).toEqual([]);
    expect(routeQueueHold).toHaveBeenCalledTimes(1);
    const replay = await run({ from: held.state, observed: removed, routeQueueHold });
    expect(replay.state.queueHold).toEqual(held.state.queueHold);
    expect(replay.calls).toEqual([]);
    expect(routeQueueHold).toHaveBeenCalledTimes(1);
    const staleIntent = await run({ from: replay.state,
      observed: { ...removed, autoMergeEnabled: true, autoMergeEnabledAt: "2026-11-25T22:54:07Z" }, routeQueueHold });
    expect(staleIntent.state.status).toBe("removed");
    const rearmed = await run({ from: replay.state,
      observed: { ...removed, autoMergeEnabled: true, autoMergeEnabledAt: "2026-11-25T22:54:09Z" }, routeQueueHold });
    expect(rearmed.state.status).toBe("armed");
    expect(rearmed.calls).toEqual([]);
    const settled = await run({ from: rearmed.state, observed: observation({ state: "MERGED", merged: true }) });
    expect(settled.state.status).toBe("awaiting-release");
  });

  it("keeps a disarm stopped and retries a failed route without making GitHub writes", async () => {
    const routeQueueHold = vi.fn().mockRejectedValueOnce(new Error("temporary routing failure")).mockResolvedValue("PIR-disarm");
    const observed = observation({
      queueEvent: { kind: "disarmed", id: "disable", at: "2026-11-25T22:27:11Z",
        reason: "disarmed", groupHeadSha: null, failingChecks: [] },
    });
    const failed = await run({ observed, routeQueueHold });
    expect(failed.state.queueHold).toMatchObject({ owner: "workroom-owner", routeReportId: null });
    const next = await run({ observed, from: failed.state, routeQueueHold });
    expect(next.state.queueHold?.routeReportId).toBe("PIR-disarm");
    expect(routeQueueHold).toHaveBeenCalledTimes(2);
    expect([...failed.calls, ...next.calls]).toEqual([]);
    const moved = await run({ observed: observation({ headSha: "sha2" }), from: next.state, routeQueueHold });
    expect(moved.state.queueHold).toMatchObject({ headSha: "sha2", eventId: "disable", routeReportId: "PIR-disarm" });
    expect(moved.calls).toEqual([]);
    const quiet = await run({ observed, repairAuthority: "record", routeQueueHold });
    expect(quiet.state.queueHold?.routeReportId).toBeNull();
    expect(routeQueueHold).toHaveBeenCalledTimes(2);
  });

  it("does not transfer observed arming across a changed head", async () => {
    const armed = observation({ autoMergeEnabled: true, autoMergeEnabledAt: "2026-11-25T23:00:00Z" });
    const old = await run({ observed: armed, from: state });
    const moved = await run({ from: old.state, observed: { ...armed, headSha: "sha2" } });
    expect(moved.state.queueHold?.reason).toBe("armed-for-previous-head");
    expect(moved.calls).toEqual([]);
    const replay = await run({ from: moved.state, observed: { ...armed, headSha: "sha2" } });
    expect(replay.state.queueHold?.reason).toBe("armed-for-previous-head");
    expect(replay.calls).toEqual([]);
  });

  it("dispatches bounded repair for an already-armed PR with failed required checks without false queue-hold or duplicate arming (BI-BE9A160D)", async () => {
    const dispatchRepair = vi.fn(async () => "dispatched" as const);
    const armedPending = observation({
      autoMergeEnabled: true,
      mergeStateStatus: "BLOCKED",
      checks: [{ name: "Merge Readiness", status: "IN_PROGRESS", conclusion: null, required: true }],
    });
    const first = await run({ observed: armedPending, from: state, repairAuthority: "dispatch", dispatchRepair });
    expect(first.state.status).toBe("armed");
    expect(dispatchRepair).not.toHaveBeenCalled();

    const armedRed = observation({
      autoMergeEnabled: true,
      mergeStateStatus: "BLOCKED",
      checks: [
        { name: "Merge Readiness", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://x/run/9/job/1", workflowRunId: 9, required: true },
        { name: "Failure Readiness", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://x/run/10/job/2", workflowRunId: 10, required: false },
      ],
    });
    const repaired = await run({ observed: armedRed, from: first.state, repairAuthority: "dispatch", dispatchRepair });
    expect(repaired.state.status).toBe("armed");
    expect(repaired.state.queueHold ?? null).toBeNull();
    expect(repaired.calls).toEqual([]);
    expect(repaired.actuated).toBe(true);
    expect(dispatchRepair).toHaveBeenCalledTimes(1);
    expect(repaired.followThrough.kind).toBe("repair");
    expect(repaired.state.followThrough.hold).toBe("repairing");
    expect(repaired.state.followThrough.failing.map((c) => c.name)).toEqual(["Merge Readiness"]);
  });

  it("withholds GitHub actuation when the room's boundary does, but still records the state", async () => {
    const outcome = await run({ observed: observation(), from: { ...state, queueIntentHeadSha: "sha1" }, actuationAllowed: false });
    expect(outcome.actuated).toBe(false);
    expect(outcome.calls).toHaveLength(0);
    expect(outcome.state.lastError).toBe("withheld:queue");
  });

  it("re-runs only the failed jobs of an infrastructure failure, once", async () => {
    const first = await run({ observed: redInfra });
    expect(first.followThrough.kind).toBe("rerun-infrastructure");
    expect(first.calls.map((call) => call.url)).toEqual(["https://api.github.com/repos/o/r/actions/runs/5/rerun-failed-jobs"]);
    expect(first.actuated).toBe(true);

    const second = await run({ observed: redInfra, from: first.state });
    expect(second.calls).toHaveLength(0);
    expect(second.followThrough).toEqual(expect.objectContaining({ kind: "attention", target: "platform-operator", reason: "infrastructure-persists" }));
  });

  it("does not count a re-run it did not perform in shadow mode", async () => {
    const outcome = await run({ observed: redInfra, mode: "shadow" });
    expect(outcome.calls).toHaveLength(0);
    expect(outcome.state.followThrough.infraReruns).toBe(null);
    expect(outcome.state.lastError).toBe("withheld:rerun-infrastructure");
  });

  it("dispatches a repair at full proactivity through the injected worker and holds the room as repairing", async () => {
    const dispatchRepair = vi.fn().mockResolvedValue("dispatched");
    const outcome = await run({ observed: redDefect, repairAuthority: "dispatch", dispatchRepair });
    expect(dispatchRepair).toHaveBeenCalledWith(expect.objectContaining({ headSha: "sha1", attempt: 1, bound: 2 }));
    expect(outcome.followThrough).toEqual(expect.objectContaining({ kind: "repair", mode: "dispatch" }));
    expect(outcome.state.followThrough.hold).toBe("repairing");
    expect(outcome.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBe(1);
    expect(outcome.calls).toHaveLength(0);
  });

  it("stages the packet for a person, spending no budget, when no repair worker is available", async () => {
    const outcome = await run({ observed: redDefect, repairAuthority: "dispatch" });
    expect(outcome.followThrough).toEqual(expect.objectContaining({ kind: "repair", mode: "propose" }));
    expect(outcome.state.followThrough.hold).toBe("awaiting-person");
    expect(outcome.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBeUndefined();
    expect(outcome.state.lastError).toBe("repair-worker-unavailable");
    expect(outcome.state.followThrough.attentionKey).toBe("follow-through:repair-propose:sha1");
  });

  it("retries a worker that never started on the same head, then does not dispatch twice", async () => {
    const dispatchRepair = vi.fn().mockResolvedValueOnce("repair-startup-unavailable").mockResolvedValue("dispatched");
    const tick = (from?: typeof state) => run({ from, observed: redDefect, repairAuthority: "dispatch", dispatchRepair });
    const first = await tick();
    expect(first.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBeUndefined();
    const second = await tick(first.state);
    expect(second.actuated).toBe(true);
    expect(second.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBe(1);
    await tick(second.state);
    expect(dispatchRepair).toHaveBeenCalledTimes(2);
  });

  it("stops and names the operator after the startup retry fails", async () => {
    const dispatchRepair = vi.fn().mockResolvedValue("repair-startup-unavailable");
    const tick = (from?: typeof state) => run({ from, observed: redDefect, repairAuthority: "dispatch", dispatchRepair });
    const first = await tick();
    const second = await tick(first.state);
    expect(second.followThrough).toMatchObject({ kind: "attention", target: "platform-operator", reason: "repair-startup-retry-exhausted" });
    await tick(second.state);
    expect(dispatchRepair).toHaveBeenCalledTimes(2);
  });

  it("records a late authority refusal without exhausting or spending the startup retry", async () => {
    const dispatchRepair = vi.fn()
      .mockResolvedValueOnce("repair-startup-unavailable").mockResolvedValue("repair-authority-changed");
    const tick = (from?: typeof state) => run({ from, observed: redDefect, repairAuthority: "dispatch", dispatchRepair });
    const initial = await tick();
    const refused = await tick(initial.state);
    expect(refused.followThrough).toMatchObject({ kind: "hold" });
    expect(refused.state.lastError).toBe("repair-authority-changed");
    expect(refused.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBeUndefined();
    await tick(refused.state);
    expect(dispatchRepair).toHaveBeenCalledTimes(2);
  });

  it("names a missing custody identity once and rechecks it on the same failing head without spending the attempt", async () => {
    const dispatchRepair = vi.fn()
      .mockResolvedValueOnce("repair-identity-unavailable")
      .mockResolvedValueOnce("repair-identity-unavailable")
      .mockResolvedValueOnce("dispatched");
    const tick = (from?: typeof state) => run({ from, observed: redDefect, repairAuthority: "dispatch", dispatchRepair });
    const first = await tick();
    expect(first.followThrough).toMatchObject({ kind: "attention", target: "process-overseer", reason: "repair-identity-unavailable" });
    expect(first.state.status).toBe("checking");
    expect(first.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBeUndefined();
    const second = await tick(first.state);
    expect(second.state.followThrough.attentionKey).toBe(first.state.followThrough.attentionKey);
    expect(second.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBeUndefined();
    const recovered = await tick(second.state);
    expect(recovered.state.followThrough.hold).toBe("repairing");
    expect(recovered.state.followThrough.attentionKey).toBeNull();
    expect(recovered.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBe(1);
    expect(dispatchRepair).toHaveBeenCalledTimes(3);
    expect(recovered.calls).toHaveLength(0);
  });

  it("keeps an explicit custody authority refusal held without restarting the runtime on recheck", async () => {
    const dispatchRepair = vi.fn().mockResolvedValue("repair-identity-refused");
    const first = await run({ observed: redDefect, repairAuthority: "dispatch", dispatchRepair });
    expect(first.followThrough).toMatchObject({ kind: "attention", target: "process-overseer", reason: "repair-identity-refused" });
    const second = await run({ from: first.state, observed: redDefect, repairAuthority: "dispatch", dispatchRepair });
    expect(second.followThrough).toMatchObject({ kind: "hold" });
    expect(second.state.followThrough.attempts.attempts["post-push-ci-failure"]).toBeUndefined();
    expect(second.state.followThrough.attentionKey).toBe(first.state.followThrough.attentionKey);
    expect(dispatchRepair).toHaveBeenCalledTimes(1);
  });

  it("decides the same way whichever client opened the PR: the inputs carry no client identity", async () => {
    // The follow-through record and decision take only the PR observation and
    // the room's boundary. Two rooms with the same PR facts and boundary get the
    // same decision, so a Codex room and a Claude room behave identically.
    const a = await run({ observed: redDefect, repairAuthority: "propose" });
    const b = await run({ observed: redDefect, repairAuthority: "propose" });
    expect(a.followThrough).toEqual(b.followThrough);
    expect(a.state.followThrough).toEqual(b.state.followThrough);
  });
});

// BI-085A37EC: a repaired build republishes onto its open PR. Starting a fresh
// delivery record there would reset the PR's repair budget, so the loop could
// never reach its limit.
describe("initializeAndReconcileBuildPrDelivery keeps the PR's repair budget", () => {
  function db(workspaceState: unknown) {
    let stored = workspaceState;
    const updatedAt = new Date("2026-11-13T00:00:00Z");
    return {
      read: () => stored,
      workroom: {
        findMany: vi.fn(async () => [{ id: "room", workspaceState: stored, updatedAt }]),
        updateMany: vi.fn(async (args: { data: { workspaceState: unknown } }) => {
          stored = args.data.workspaceState;
          return { count: 1 };
        }),
      },
    };
  }

  it("carries the attempts spent on the same PR across a republish", async () => {
    const prior = createBuildPrDeliveryState({ repository: "o/r", prNumber: 42, prUrl: "https://github.com/o/r/pull/42" });
    prior.followThrough.attempts.attempts["post-push-ci-failure"] = 1;
    const fake = db(writeBuildPrDeliveryState({}, prior));
    await initializeAndReconcileBuildPrDelivery({
      db: fake as never, featureBuildId: "fb", owner: "o", repo: "r", prNumber: 42,
      prUrl: "https://github.com/o/r/pull/42", token: "t", eligible: false,
    });
    expect(readBuildPrDeliveryState(fake.read())?.followThrough.attempts.attempts["post-push-ci-failure"]).toBe(1);
  });

  it("persists only a governed exact publication intent and leaves actuation to the worker", async () => {
    const fake = db({});
    const head = "a".repeat(40);
    const fetchImpl = vi.fn(async () => ({
      ok: true, json: async () => ({ data: { repository: { pullRequest: {
        id: "PR_node", number: 42, url: "https://github.com/o/r/pull/42",
        state: "OPEN", headRefOid: head, mergeStateStatus: "CLEAN",
      } } } }),
    }));
    await initializeAndReconcileBuildPrDelivery({
      db: fake as never, featureBuildId: "fb", owner: "o", repo: "r", prNumber: 42,
      prUrl: "https://github.com/o/r/pull/42", token: "t", eligible: true, mode: "enforce",
      publishedHeadSha: head, fetchImpl: fetchImpl as never,
    });
    expect(readBuildPrDeliveryState(fake.read())?.queueIntentHeadSha).toBe(head);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("starts a different PR with a fresh budget", async () => {
    const prior = createBuildPrDeliveryState({ repository: "o/r", prNumber: 41, prUrl: "https://github.com/o/r/pull/41" });
    prior.followThrough.attempts.attempts["post-push-ci-failure"] = 2;
    const fake = db(writeBuildPrDeliveryState({}, prior));
    await initializeAndReconcileBuildPrDelivery({
      db: fake as never, featureBuildId: "fb", owner: "o", repo: "r", prNumber: 42,
      prUrl: "https://github.com/o/r/pull/42", token: "t", eligible: false,
    });
    expect(readBuildPrDeliveryState(fake.read())?.followThrough.attempts.attempts["post-push-ci-failure"]).toBeUndefined();
  });
});

// BI-0EDCF2EC AC-3: PR #6983 (WC-8B8A9D6F) after its 06:18Z republish. Its
// required checks went green while GitHub, recomputing after main moved,
// reported mergeStateStatus UNKNOWN; at 08:02Z the room was stopped for good
// although GitHub later reported UNSTABLE/MERGEABLE.
describe("executeBuildPrDeliveryAction — PR #6983's undecided merge state (BI-0EDCF2EC)", () => {
  const green = (mergeStateStatus: string) => observation({
    mergeStateStatus,
    checks: [
      { name: "Merge Readiness", status: "COMPLETED", conclusion: "SUCCESS", required: true },
      { name: "Failure Readiness", status: "COMPLETED", conclusion: "FAILURE", required: false },
    ],
  });

  it("keeps observing through any run of UNKNOWN and arms the merge queue once GitHub decides", async () => {
    let current: BuildPrDeliveryStateV1 = { ...state, queueIntentHeadSha: "sha1", reconciliationAttempts: 7, lastReadiness: "checking", lastObservedHeadSha: "sha1" };
    const t0 = Date.parse("2026-11-13T08:02:06Z");
    for (let i = 0; i < 12; i++) {
      const outcome = await executeBuildPrDeliveryAction({
        state: current, observation: green("UNKNOWN"), readiness: projectGithubPrReadiness(green("UNKNOWN")),
        mode: "enforce", token: "t", owner: "o", repo: "r", now: new Date(t0 + i * 5 * 60_000),
        fetchImpl: githubFake().fetchImpl,
      });
      expect(outcome.action.kind).toBe("wait");
      expect(outcome.state.status).toBe("checking");
      expect(outcome.state.escalationKey).toBeNull();
      current = outcome.state;
    }
    expect(current.unknownObservations).toBe(12);
    expect(current.nextObservationAt).not.toBeNull();

    const decided = await run({ observed: green("UNSTABLE"), from: current });
    expect(decided.action).toEqual({ kind: "queue", headSha: "sha1" });
    expect(decided.state).toMatchObject({ status: "armed", unknownObservations: 0, nextObservationAt: null });
    expect(decided.calls.some((call) => call.body?.includes("enablePullRequestAutoMerge"))).toBe(true);
  });
});
