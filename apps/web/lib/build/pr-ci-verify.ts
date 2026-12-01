// apps/web/lib/build/pr-ci-verify.ts
//
// BI-616132D0: the verification mode of the PR CI repair launch. On
// 2026-12-01 dependency PRs #7262 and #7282 sat red because the only governed
// route was the repair dispatcher, which edits and pushes. This mode lets one
// authenticated grantor diagnose one exact PR head exactly once, without that
// runner's write path.
//
// WWMD DI-57A73554094D (superseding DI-623EEACF1986 after the independent
// review of PR #7296 showed a coding-agent session cannot be made no-write):
// keep the repair launch's fence and run the verification as GitHub Actions,
// not as an agent session. The run is the workflow on the default branch
// (.github/workflows/pull-request-head-verification.yml), which checks out the exact
// head with a read-only token and reports which source policy guards fail on
// the head but not on its base. No agent, thread, sandbox or room write
// credential is involved, so there is nothing that could write.
//
// The fence reuses the repair launch's custody room identity, its room-locked
// reservation (phase "verify", keyed by the head) and its evidence receipts:
//   - path custody never starts it: only an authenticated grantor does, the
//     custody owner or the room's sole admitted coordinator, whose standing
//     must still resolve to the same active person, before the reservation
//     and again after it, just before the dispatch;
//   - the head must be the room's recorded head AND the head GitHub reports
//     for the open pull request now; the room's authorization snapshot must
//     be unchanged;
//   - one reservation per head: a dispatched, refused or uncertain request is
//     recorded once and never retried.
import type { WorkCapsuleActor } from "@/lib/work-capsules/work-capsule-store-types";
import type { ToolResult } from "@/lib/mcp-tool-types";

import { isEligiblePrCustodyRoom, readPrCustodyRecord } from "./pr-custody-contract";
import { productionWorkroomRepairDeps, TERMINAL_ROOM_STATUSES, type WorkroomPrCiRepairDeps } from "./pr-custody-repair-runtime";

const FULL_SHA = /^[0-9a-f]{40}$/i;

export type PrVerificationDispatchResult =
  | "dispatched"
  | "verification-not-granted"
  | "verification-stale-head"
  | "verification-authority-changed"
  | "verification-grant-refused"
  | "verification-already-used"
  | "verification-in-flight"
  | "verification-uncertain"
  | "unavailable";

export type WorkroomPrVerificationInput = {
  capsuleId: string;
  owner: string;
  repo: string;
  prNumber: number;
  prUrl: string;
  headBranch: string;
  /** The exact head the grantor asked to verify. */
  headSha: string;
  /** The room's authorization snapshot read together with that head. */
  authorizedUpdatedAt: Date;
  /** The authenticated caller. Null when nothing but custody asks: that never starts a run. */
  grantor: WorkCapsuleActor | null;
};

/** What GitHub reports for the pull request now. */
export type PrVerificationObservation = {
  state: string;
  merged: boolean;
  number: number;
  url: string;
  headSha: string;
  baseSha?: string | null;
};

export type PrVerificationDeps =
  Pick<WorkroomPrCiRepairDeps, "readRoomIdentity" | "resolveActor" | "findAdmittedCoordinator" | "claimDispatch" | "recordActivity"> & {
    /** True when this room already recorded a dispatched verification of this head. */
    readDispatchReceipt(roomId: string, headSha: string): Promise<boolean>;
    observePullRequest(): Promise<PrVerificationObservation | null>;
    dispatchWorkflow(input: { headSha: string; baseSha: string; prNumber: number; capsuleId: string; requestId: string }): Promise<"accepted" | "refused">;
  };

export function verificationRequestId(capsuleId: string, headSha: string): string {
  return `verify:${capsuleId}:${headSha.toLowerCase()}`;
}

/**
 * Start at most one no-write CI verification for one exact PR head. Every
 * refusal before the reservation starts nothing; after it, the outcome is
 * recorded once and never retried.
 */
export async function dispatchWorkroomPrVerification(
  input: WorkroomPrVerificationInput,
  deps: PrVerificationDeps = productionVerificationDeps(input),
): Promise<PrVerificationDispatchResult> {
  const grantor = input.grantor;
  if (!grantor?.principalId) return "verification-not-granted";

  const repository = `${input.owner}/${input.repo}`;
  const room = await deps.readRoomIdentity(input.capsuleId);
  if (
    !room
    || room.archivedAt != null
    || TERMINAL_ROOM_STATUSES.has(room.status)
    || !isEligiblePrCustodyRoom(room)
    || room.pullRequestNumber !== input.prNumber
    || room.pullRequestUrl !== input.prUrl
    || room.repositoryFullName?.toLowerCase() !== repository.toLowerCase()
    || room.headBranch !== input.headBranch
  ) {
    return "unavailable";
  }
  if (!FULL_SHA.test(input.headSha) || !room.headSha || room.headSha.toLowerCase() !== input.headSha.toLowerCase()) {
    return "verification-stale-head";
  }
  if (room.updatedAt.getTime() !== input.authorizedUpdatedAt.getTime()) return "verification-authority-changed";

  const accountableOwnerPrincipalId = readPrCustodyRecord(room.workspaceState)?.accountableOwnerPrincipalId;
  if (!accountableOwnerPrincipalId) return "unavailable";
  // The grant is current only while the grantor's own standing resolves to the same person.
  const grantStands = async () => {
    if (grantor.principalId !== accountableOwnerPrincipalId
      && grantor.principalId !== (await deps.findAdmittedCoordinator?.(room.id) ?? null)) return false;
    const actor = await deps.resolveActor(grantor.principalId!);
    return Boolean(actor && actor.userId === grantor.userId);
  };
  if (!await grantStands()) return "verification-grant-refused";

  const headSha = room.headSha.toLowerCase();
  if (await deps.readDispatchReceipt(room.id, headSha)) return "verification-already-used";

  // The room's record is not proof of the pull request's head: read it now.
  const observed = await deps.observePullRequest().catch(() => null);
  if (!observed || observed.state !== "OPEN" || observed.merged
    || observed.number !== input.prNumber || observed.url !== input.prUrl) return "unavailable";
  if (observed.headSha.toLowerCase() !== headSha) return "verification-stale-head";
  const baseSha = observed.baseSha?.toLowerCase() ?? "";
  if (!FULL_SHA.test(baseSha)) return "unavailable";

  const claim = await deps.claimDispatch?.(room.id, headSha, "verify", false, input.authorizedUpdatedAt);
  if (claim === "authority-changed") return "verification-authority-changed";
  if (claim === "in-flight") return "verification-in-flight";
  if (claim !== true) return "verification-already-used";

  const requestId = verificationRequestId(input.capsuleId, headSha);
  const record = (summary: string, payload: Record<string, unknown>) => deps.recordActivity({
    roomId: room.id,
    summary,
    payload: { prNumber: input.prNumber, prUrl: input.prUrl, headSha, baseSha, phase: "verify", requestId,
      grantorPrincipalId: grantor.principalId, ...payload },
  });
  // The reservation is spent from here on: a lapsed grant stops it, and it is not retried.
  if (!await grantStands()) {
    await record(`[verify-not-dispatched head=${headSha}] the grantor's standing lapsed before dispatch.`, { error: "grant-lapsed" });
    return "verification-grant-refused";
  }
  let outcome: "accepted" | "refused" | "uncertain";
  let detail: string | null = null;
  try {
    outcome = await deps.dispatchWorkflow({ headSha, baseSha, prNumber: input.prNumber, capsuleId: input.capsuleId, requestId });
  } catch (error) {
    outcome = "uncertain";
    detail = error instanceof Error ? error.message : "dispatch failed";
  }
  if (outcome !== "accepted") {
    await record(`[verify-not-dispatched head=${headSha}] verification of PR #${input.prNumber} ${outcome === "refused" ? "was refused by GitHub" : "has an uncertain outcome and is not retried"}.`,
      { error: outcome === "refused" ? "dispatch-refused" : "dispatch-uncertain", detail });
    return outcome === "refused" ? "unavailable" : "verification-uncertain";
  }
  await record(`[verify-dispatched head=${headSha}] one no-write CI verification of PR #${input.prNumber} requested (${requestId}).`, {});
  return "dispatched";
}

/** Production wiring: the repair launch's room deps plus the reconciler's GitHub reads and Actions transport. */
export function productionVerificationDeps(target: { owner: string; repo: string; prNumber: number }): PrVerificationDeps {
  const room = productionWorkroomRepairDeps(undefined);
  const db = async () => (await import("@dpf/db")).prisma;
  const token = async () => {
    const { resolveGithubToken } = await import("@/lib/contributor-change-lanes/github-rest-reader");
    const value = await resolveGithubToken((await db()) as unknown as Parameters<typeof resolveGithubToken>[0]);
    if (!value) throw new Error("GitHub credential unavailable");
    return value;
  };
  return {
    readRoomIdentity: room.readRoomIdentity,
    resolveActor: room.resolveActor,
    findAdmittedCoordinator: room.findAdmittedCoordinator,
    claimDispatch: room.claimDispatch,
    recordActivity: room.recordActivity,
    async readDispatchReceipt(roomId, headSha) {
      const receipt = await (await db()).workroomActivity.findFirst({
        where: { workCapsuleId: roomId, kind: "evidence", recordedById: null, recordedByAgentId: null,
          summary: { startsWith: `[verify-dispatched head=${headSha}]` } },
        select: { id: true },
      });
      return Boolean(receipt);
    },
    async observePullRequest() {
      const { observeGithubPullRequest } = await import("./github-pr-readiness");
      return observeGithubPullRequest({ owner: target.owner, repo: target.repo, prNumber: target.prNumber, token: await token() });
    },
    async dispatchWorkflow(input) {
      const { dispatchPrHeadVerificationWorkflow } = await import("./github-pr-readiness");
      return dispatchPrHeadVerificationWorkflow({ owner: target.owner, repo: target.repo, token: await token(), ...input });
    },
  };
}

type ToolContext = { agentId?: string; authSource?: string; apiTokenId?: string } | undefined;

/**
 * drive_workroom_runtime action "verify-pr" (routed here by the work-capsules
 * pack). The grantor is the authenticated caller, never a request field.
 */
export async function verifyPullRequestTool(params: Record<string, unknown>, userId: string, context: ToolContext,
  dispatch: (input: WorkroomPrVerificationInput) => Promise<PrVerificationDispatchResult> = (input) => dispatchWorkroomPrVerification(input)): Promise<ToolResult> {
  const capsuleId = typeof params.capsuleId === "string" ? params.capsuleId.trim() : "";
  const headSha = typeof params.headSha === "string" ? params.headSha.trim() : "";
  if (!capsuleId || !FULL_SHA.test(headSha)) {
    return { success: false, error: "invalid_input", message: "verify-pr needs capsuleId and headSha: the full 40-character commit the pull request is at." };
  }
  const { prisma } = await import("@dpf/db");
  const room = await prisma.workroom.findUnique({ where: { capsuleId }, select: {
    repositoryFullName: true, headBranch: true, pullRequestNumber: true, pullRequestUrl: true, updatedAt: true } });
  const [owner, repo] = room?.repositoryFullName?.split("/") ?? [];
  if (!room || !owner || !repo || !room.pullRequestNumber || !room.pullRequestUrl || !room.headBranch) {
    return { success: false, error: "not_a_pull_request_room", message: `${capsuleId} does not hold a pull request to verify.` };
  }
  const { workCapsuleActor } = await import("@/lib/work-capsules/handler-actor");
  const grantor = await workCapsuleActor(userId, context);
  const outcome = await dispatch({
    capsuleId, owner, repo, prNumber: room.pullRequestNumber, prUrl: room.pullRequestUrl,
    headBranch: room.headBranch, headSha, authorizedUpdatedAt: room.updatedAt, grantor,
  });
  return outcome === "dispatched"
    ? { success: true, message: `One no-write CI verification of PR #${room.pullRequestNumber} at ${headSha} was requested for ${capsuleId}. Its run is named with ${verificationRequestId(capsuleId, headSha)}.`, data: { outcome, headSha } }
    : { success: false, error: outcome, message: `No verification started for PR #${room.pullRequestNumber} at ${headSha}: ${outcome}.`, data: { outcome, headSha } };
}
