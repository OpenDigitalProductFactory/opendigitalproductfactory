// One governed, no-write dependency check on the exact PR head. The
// protected-main workflow admits only signed, short-lived DPF reservations.
import { randomUUID } from "node:crypto";
import type { WorkCapsuleActor } from "@/lib/work-capsules/work-capsule-store-types";
import type { ToolResult } from "@/lib/mcp-tool-types";

import { isEligiblePrCustodyRoom, readPrCustodyRecord, repairDispatchDeadline } from "./pr-custody-contract";
import { productionWorkroomRepairDeps, TERMINAL_ROOM_STATUSES, type WorkroomPrCiRepairDeps } from "./pr-custody-repair-runtime";

import { verificationTrustConfigured } from "../../../../scripts/lib/pr-head-verification-admission.mjs";
import { prepareVerificationIssuer, type VerificationIssuer } from "./pr-verification-issuer";

const UNPROVISIONED = "HOLD_PR_VERIFY_DISPATCH_IDENTITY_UNPROVISIONED" as const;
const FULL_SHA = /^[0-9a-f]{40}$/i;

export type PrVerificationDispatchResult =
  | { outcome: "dispatched"; requestId: string }
  | "verification-not-granted"
  | "verification-stale-head"
  | "verification-base-not-main"
  | typeof UNPROVISIONED
  | "verification-authority-changed"
  | "verification-grant-refused"
  | "verification-already-used"
  | "verification-in-flight"
  | "verification-uncertain"
  | "verification-expired"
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
  baseBranch?: string | null;
};

export type PrVerificationDeps =
  Pick<WorkroomPrCiRepairDeps, "readRoomIdentity" | "resolveActor" | "findAdmittedCoordinator" | "claimDispatch" | "recordActivity"> & {
    /** True when this room already recorded a dispatched verification of this head. */
    readDispatchReceipt(roomId: string, headSha: string): Promise<boolean>;
    observePullRequest(): Promise<PrVerificationObservation | null>;
    prepareDispatch(repository: string): Promise<VerificationIssuer | typeof UNPROVISIONED | null>;
    now?(): Date;
  };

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

  const repository = `${input.owner}/${input.repo}`.toLowerCase();
  const matchesRoom = (room: Awaited<ReturnType<PrVerificationDeps["readRoomIdentity"]>>) =>
    Boolean(room && !room.archivedAt && !TERMINAL_ROOM_STATUSES.has(room.status)
      && isEligiblePrCustodyRoom(room) && room.pullRequestNumber === input.prNumber
      && room.pullRequestUrl === input.prUrl && room.repositoryFullName?.toLowerCase() === repository
      && room.headBranch === input.headBranch);
  const room = await deps.readRoomIdentity(input.capsuleId);
  if (!room || !matchesRoom(room)) return "unavailable";
  if (!FULL_SHA.test(input.headSha) || !room.headSha || room.headSha.toLowerCase() !== input.headSha.toLowerCase()) {
    return "verification-stale-head";
  }
  if (room.updatedAt.getTime() !== input.authorizedUpdatedAt.getTime()) return "verification-authority-changed";

  const ownerOf = (snapshot: typeof room) => readPrCustodyRecord(snapshot.workspaceState)?.accountableOwnerPrincipalId;
  const owner = ownerOf(room);
  if (!owner) return "unavailable";
  const grantStands = async (accountableOwner: string) => {
    if (grantor.principalId !== accountableOwner
      && grantor.principalId !== (await deps.findAdmittedCoordinator?.(room.id) ?? null)) return false;
    const actor = await deps.resolveActor(grantor.principalId!);
    return Boolean(actor && actor.userId === grantor.userId);
  };
  if (!await grantStands(owner)) return "verification-grant-refused";

  const headSha = room.headSha.toLowerCase();
  if (await deps.readDispatchReceipt(room.id, headSha)) return "verification-already-used";
  // Resolve dispatch configuration before spending the one reservation. An
  // unprovisioned protected pin never burns a reservation or requests a run.
  const dispatch = await deps.prepareDispatch(repository).catch(() => null);
  if (dispatch === UNPROVISIONED) return UNPROVISIONED;
  if (!dispatch) return "unavailable";

  const observe = async () => {
    const observed = await deps.observePullRequest().catch(() => null);
    return observed?.state === "OPEN" && !observed.merged && observed.number === input.prNumber
      && observed.url === input.prUrl && FULL_SHA.test(observed.baseSha ?? "") ? observed : null;
  };
  const before = await observe();
  if (!before) return "unavailable";
  if (before.baseBranch !== "main") return "verification-base-not-main";
  if (before.headSha.toLowerCase() !== headSha) return "verification-stale-head";
  const baseSha = before.baseSha!.toLowerCase();

  // A clock sample before the reservation write sets a deadline no later than
  // that of the persisted reservation.
  const now = deps.now ?? (() => new Date());
  const expiresAt = +repairDispatchDeadline(now());
  const claim = await deps.claimDispatch?.(room.id, headSha, "verify", false, input.authorizedUpdatedAt);
  if (claim === "authority-changed") return "verification-authority-changed";
  if (claim === "in-flight") return "verification-in-flight";
  if (claim !== true) return "verification-already-used";

  const requestId = randomUUID();
  const record = (summary: string, payload: Record<string, unknown>) => deps.recordActivity({
    roomId: room.id,
    summary,
    payload: { prNumber: input.prNumber, prUrl: input.prUrl, headSha, baseSha, phase: "verify", requestId,
      grantorPrincipalId: grantor.principalId, ...payload },
  });
  const stop = async (outcome: Exclude<PrVerificationDispatchResult, object>, reason: string) => {
    await record(`[verify-not-dispatched head=${headSha}] ${reason}.`, { error: reason });
    return outcome;
  };

  // The reservation is spent. Re-read the PR and custody independently; an
  // unknown or changed observation stops this attempt and can never reopen it.
  const after = await observe();
  if (!after) return stop("unavailable", "pull-request-unavailable");
  if (after.baseBranch !== "main") return stop("verification-base-not-main", "base-branch-not-main");
  if (after.headSha.toLowerCase() !== headSha || after.baseSha?.toLowerCase() !== baseSha) {
    return stop("verification-stale-head", "pull-request-source-changed");
  }
  const current = await deps.readRoomIdentity(input.capsuleId).catch(() => null);
  if (!current || current.id !== room.id || !matchesRoom(current) || current.headSha?.toLowerCase() !== headSha
      || current.updatedAt.getTime() !== input.authorizedUpdatedAt.getTime()) {
    return stop("verification-authority-changed", "room-snapshot-changed");
  }
  const currentOwner = ownerOf(current);
  if (!currentOwner || currentOwner !== owner || !await grantStands(currentOwner).catch(() => false)) {
    return stop("verification-grant-refused", "grant-lapsed");
  }
  if (+now() >= expiresAt) return stop("verification-expired", "reservation-expired");

  let outcome: "accepted" | "refused" | "expired";
  try {
    outcome = await dispatch({ repository, headSha, baseSha, prNumber: input.prNumber, requestId, expiresAt });
  } catch {
    // Never persist a transport error body, credential or admission packet.
    return stop("verification-uncertain", "dispatch-uncertain");
  }
  if (outcome === "expired") return stop("verification-expired", "reservation-expired");
  if (outcome === "refused") return stop("unavailable", "dispatch-refused");
  await record(`[verify-dispatched head=${headSha}] one no-write CI verification of PR #${input.prNumber} requested (${requestId}).`, {});
  return { outcome: "dispatched", requestId };
}

/** Production wiring: the repair launch's room deps plus the reconciler's GitHub reads and Actions transport. */
export function productionVerificationDeps(target: { owner: string; repo: string; prNumber: number }): PrVerificationDeps {
  const room = productionWorkroomRepairDeps(undefined);
  const db = async () => (await import("@dpf/db")).prisma;
  // Request-local read credential. Never passed to the dispatch transport.
  let readCredential: Promise<string | null> | undefined;
  const token = () => readCredential ??= (async () => {
    const { resolveGithubToken } = await import("@/lib/contributor-change-lanes/github-rest-reader");
    return resolveGithubToken((await db()) as unknown as Parameters<typeof resolveGithubToken>[0]);
  })();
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
      const readToken = await token();
      return readToken ? observeGithubPullRequest({ owner: target.owner, repo: target.repo, prNumber: target.prNumber, token: readToken }) : null;
    },
    async prepareDispatch(repository) {
      if (!verificationTrustConfigured()) return UNPROVISIONED;
      return prepareVerificationIssuer(repository, process.env, await token());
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
  return typeof outcome === "object"
    ? { success: true, message: `One no-write CI verification of PR #${room.pullRequestNumber} at ${headSha} was requested. Find the run named with ${outcome.requestId}.`,
      data: { ...outcome, headSha } }
    : { success: false, error: outcome, message: outcome === "verification-uncertain"
      ? `The dispatch outcome for PR #${room.pullRequestNumber} at ${headSha} is unknown. This reservation will not be retried.`
      : `No verification started for PR #${room.pullRequestNumber} at ${headSha}: ${outcome}.`, data: { outcome, headSha } };
}
