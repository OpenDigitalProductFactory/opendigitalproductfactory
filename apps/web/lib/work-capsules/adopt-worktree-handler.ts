import { normalizePersistedScope, parseScopeInput } from "./scope-input";
import type { ToolResult } from "@/lib/mcp-tool-types";
import { kickRoomSetup, oweRoomSetup } from "@/lib/workroom-runtime/room-setup-effects.server";

async function syncedUserPrincipalId(userId: string): Promise<string | null> {
  const { syncUserPrincipal } = await import("@/lib/identity/principal-linking");
  return (await syncUserPrincipal(userId))?.id ?? null;
}
import {
  WORK_CAPSULE_EXECUTOR_KINDS,
  isWorkCapsuleExecutorKind,
} from "@/lib/work-capsules";

import {
  adoptionBindingMismatch,
  resolveAdoptionBacklogBinding,
  type BacklogBindingReader,
} from "./adopt-backlog-binding";
import { baseRebindRefusedResult, branchOccupiedResult, invalidScopeResult } from "./mcp-result-errors";
import type { BaseAncestryVerifier } from "./work-capsule-base-rebind";
import { adoptWorktreeCapsule } from "./work-capsule-store";
import type { CapsuleDb, WorkCapsuleActor } from "./work-capsule-store-types";
import { describeRoomOwnership, establishRoomOwnership, resolveRoomOwnershipPrincipals } from "./room-ownership";
import { projectWorkroomIdentityRepair } from "./workroom-recovery-projection";
import { refuseUnlessAdoptionProvisions } from "./worktree-provision-gate";
import { lazyResolverDeps, resolveSourceCommitShas, sourceCommitRefusal, type SourceCommitResolverDeps } from "./source-commit-resolution";

type ToolContext = { agentId?: string; threadId?: string; taskRunId?: string; routeContext?: string } | undefined;

function stringParam(params: Record<string, unknown>, key: string): string | null {
  const value = params[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}


/**
 * Adopt an existing branch/worktree pair into a Workroom.
 *
 * Lifted out of `mcp-handlers.ts` alongside `claim-backlog-item-handler.ts` when
 * BI-D526F72C gave adoption real argument handling: a resolved backlog binding,
 * a read-back of what was actually stored, and a refusal that names what is
 * occupying the branch.
 */
export async function adoptWorktree(args: {
  params: Record<string, unknown>;
  userId: string;
  context: ToolContext;
  db: CapsuleDb;
  bindingReader: BacklogBindingReader;
  resolveActor: (userId: string, context: ToolContext) => Promise<WorkCapsuleActor>;
  /** Principal.id of a user; used when an agent adopts without OAuth. */
  resolveUserPrincipalId?: (userId: string) => Promise<string | null>;
  /** Test seam; production asks the repository provider and the recorded Workrooms. */
  resolveCommitDeps?: (repositoryFullName: string) => Promise<SourceCommitResolverDeps>;
  verifyBaseAncestry?: BaseAncestryVerifier;
  authorizeBaseRebind?: Parameters<typeof adoptWorktreeCapsule>[0]["authorizeBaseRebind"];
}): Promise<ToolResult> {
  const { params } = args;
  const title = stringParam(params, "title");
  const objective = stringParam(params, "objective");
  const repositoryFullName = stringParam(params, "repositoryFullName");
  const headBranch = stringParam(params, "headBranch");
  const worktreePath = stringParam(params, "worktreePath");
  const executorKind = stringParam(params, "executorKind");

  if (!title || !objective || !repositoryFullName || !headBranch || !worktreePath) {
    return {
      success: false,
      error: "invalid_input",
      message: "title, objective, repositoryFullName, headBranch, and worktreePath are required.",
    };
  }
  // BI-DF34D948: a short SHA is expanded against the repository, not refused.
  const shas = await resolveSourceCommitShas(params, lazyResolverDeps(args.resolveCommitDeps, repositoryFullName));
  if (!shas.ok) return sourceCommitRefusal(shas, { tool: "adopt_worktree", args: params });
  if (executorKind && !isWorkCapsuleExecutorKind(executorKind)) {
    return {
      success: false,
      error: "invalid_executorKind",
      message: `executorKind must be one of: ${WORK_CAPSULE_EXECUTOR_KINDS.join(", ")}.`,
    };
  }
  const validatedExecutorKind = executorKind && isWorkCapsuleExecutorKind(executorKind)
    ? executorKind
    : null;
  try {
    normalizePersistedScope(parseScopeInput(params));
  } catch (error) {
    return invalidScopeResult(error);
  }

  // GPP admission (BI-D1FB8C4D): a read-only room, or a session holding one,
  // cannot bind a worktree. Checked before any write.
  const provisionRefusal = await refuseUnlessAdoptionProvisions(args.db, {
    repositoryFullName,
    headBranch,
    sessionRef: stringParam(params, "sessionRef") ?? null,
    requestedWorkShape: stringParam(params, "workShape") ?? null,
  }, "adopt_worktree");
  if (provisionRefusal) return provisionRefusal;

  const binding = await resolveAdoptionBacklogBinding(args.bindingReader, params);
  if (!binding.bound) return binding.refusal;
  const boundBacklogItemId = binding.backlogItemId;

  let capsule;
  let ownership: string | null = null;
  const actor = await args.resolveActor(args.userId, args.context);
  // BI-C64EDA33 PR 3 (AC-5): the room, its ownership and the anchor it is owed commit together,
  // so a crash can no longer leave a bound room with no owner or no WorkItem anchor.
  // Principals are resolved first: identity sync writes outside the transaction.
  const principals = boundBacklogItemId && args.db.workroomParticipant
    ? await resolveRoomOwnershipPrincipals(actor, args.resolveUserPrincipalId ?? syncedUserPrincipalId)
    : null;
  try {
    capsule = await adoptWorktreeCapsule({
      db: args.db,
      input: {
        title, objective, repositoryFullName, headBranch, worktreePath,
        baseBranch: stringParam(params, "baseBranch"),
        baseSha: shas.data.baseSha,
        headSha: shas.data.headSha,
        executorKind: validatedExecutorKind,
        executorRef: stringParam(params, "sessionRef"),
        backlogItemId: boundBacklogItemId,
        scope: parseScopeInput(params),
      },
      actor,
      allowBaseRebind: true,
      verifyBaseAncestry: args.verifyBaseAncestry,
      authorizeBaseRebind: args.authorizeBaseRebind,
      afterAdoption: async (tx, made) => {
        if (adoptionBindingMismatch({ headBranch, requestedBacklogItemId: boundBacklogItemId, capsule: made })) return;
        if (principals) ownership = await establishNewRoomOwnership(tx, made.id, actor, "adopt", undefined, principals);
        if ("$queryRaw" in tx) {
          await oweRoomSetup(tx as never, { roomRowId: made.id, capsuleId: made.capsuleId, backlogItemId: made.backlogItemId ?? null, title: made.title, source: "adopt" });
        }
      },
    });
  } catch (error) {
    const occupied = branchOccupiedResult(error);
    if (occupied) return occupied;
    const refusal = baseRebindRefusedResult(error);
    if (refusal) return refusal;
    throw error;
  }

  const mismatch = adoptionBindingMismatch({
    headBranch,
    requestedBacklogItemId: boundBacklogItemId,
    capsule,
  });
  if (mismatch) return mismatch;

  // BI-36FC2981: delivery work is born owned, whichever door created the room; the anchor it owes runs now.
  kickRoomSetup();
  // A bound room without both SHAs cannot have a reviewer routed to it. Say so
  // now, with the exact call that repairs it, rather than at review time.
  const identityRepair = boundBacklogItemId
    ? projectWorkroomIdentityRepair(capsule, {
      title, objective, backlogItemId: boundBacklogItemId, baseBranch: capsule.baseBranch ?? "main",
    })
    : null;
  return {
    success: true,
    entityId: capsule.capsuleId,
    message: [
      boundBacklogItemId
        ? `Adopted ${headBranch} as Work Capsule ${capsule.capsuleId}, bound to ${boundBacklogItemId}.`
        : `Adopted ${headBranch} as Work Capsule ${capsule.capsuleId}.`,
      ownership ?? "",
      identityRepair
        ? `Add the full commit SHA for ${identityRepair.missingFields.join(" and ")} with the packet in data.identityRepair before asking for review.`
        : "",
    ].filter(Boolean).join(" "),
    data: { capsule, ...(identityRepair ? { identityRepair } : {}) },
  };
}

/**
 * Appoint the person the work is for as the new room's owner and admit their
 * assistant. Adopt and create both call this: create_workroom rooms were born
 * with no participants at all (WC-D73AC93B, WC-7BB9B3CD on 2026-09-25), and the
 * drive's repair never reaches a room without a work shape.
 */
export async function establishNewRoomOwnership(
  db: CapsuleDb,
  workroomId: string,
  actor: WorkCapsuleActor,
  source: "adopt" | "create",
  resolveUserPrincipalId?: (userId: string) => Promise<string | null>,
  /** Already resolved (outside a transaction this call runs in). */
  resolved?: Awaited<ReturnType<typeof resolveRoomOwnershipPrincipals>>,
): Promise<string | null> {
  const principals = resolved ?? await resolveRoomOwnershipPrincipals(actor, resolveUserPrincipalId ?? syncedUserPrincipalId);
  const outcome = await establishRoomOwnership(db as never, { workroomId, ...principals });
  const summary = describeRoomOwnership(outcome);
  if (summary && (outcome.ownerAppointed || outcome.assistantAdmitted)) {
    await db.workroomActivity.create({
      data: {
        workCapsuleId: workroomId,
        kind: "coworker-joined",
        summary,
        payload: { ...outcome, source },
        recordedById: actor.userId,
        recordedByAgentId: actor.agentId,
      },
    });
  }
  return summary;
}
