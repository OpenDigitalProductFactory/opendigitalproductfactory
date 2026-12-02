import type { PrismaClient } from "@dpf/db";
import type { GithubPrObservation } from "./github-pr-readiness";
import { LEGACY_CHANGE_REVIEW_RECEIPT_SCHEMA_VERSION } from "@/lib/change-review/semantic-change-review";
import { readStoredRuntimeSession } from "@/lib/workroom-runtime/supervised-session";

type ReviewDb = Pick<PrismaClient, "taskRun" | "externalEvidenceRecord">;

export type PrAuthorReviewBinding = { headSha: string; baseSha: string; prNumber: number; prUrl: string; updatedAt: string };

export async function hasAuthorReview(db: ReviewDb, roomId: string, capsuleId: string, headSha: string) {
  // A negative or inconclusive receipt still belongs to the review recovery path.
  const receipt = await db.externalEvidenceRecord.findFirst({
    where: { workCapsuleId: roomId, operationType: "semantic-change-review.receipt",
      details: { path: ["sourceHeadSha"], equals: headSha },
      OR: [{ details: { path: ["artifactType"], equals: "code-change" } },
        { details: { path: ["schemaVersion"], equals: LEGACY_CHANGE_REVIEW_RECEIPT_SCHEMA_VERSION } }] }, select: { id: true },
  });
  if (receipt) return true;
  // Includes a submitted request before its first heartbeat, and a terminal request
  // awaiting recovery. Never turn a missing publication into a second review.
  const run = await db.taskRun.findFirst({ where: {
    AND: [{ a2aMetadata: { path: ["gateKind"], equals: "semantic-review" } },
      { a2aMetadata: { path: ["capsuleId"], equals: capsuleId } }],
    artifacts: { some: { parts: { array_contains: [{ kind: "data", data: {
      input: { artifactType: "code-change", identity: { capsuleId, sourceHeadSha: headSha } },
    } }] } } },
  }, select: { id: true } });
  return Boolean(run);
}

type AuthorRoom = {
  id: string; capsuleId: string; workspaceState: unknown; updatedAt: Date;
  baseSha: string | null; headSha: string | null; executorRef: string | null;
  pullRequestNumber: number | null; pullRequestUrl: string | null;
};

export function roomHasAuthorSession(room: Pick<AuthorRoom, "workspaceState" | "executorRef"> & { executorKind: string | null }) {
  const session = readStoredRuntimeSession(room.workspaceState);
  return Boolean(session?.status === "supervised" && session.threadId
    && ([`${session.provider}-desktop`, "dpf-native", "build-studio"].includes(room.executorKind ?? ""))
    && (room.executorRef === session.threadId || room.executorRef === `${room.executorKind}-${session.threadId}`));
}

/** Returns the head requiring room attention, or null when no author handoff is owed. */
export async function requestMissingAuthorReview(db: ReviewDb & Pick<PrismaClient, "workroomActivity" | "workroomEffect">,
  room: AuthorRoom & { executorKind: string | null }, pr: GithubPrObservation): Promise<string | null> {
  const headSha = pr.headSha;
  if (pr.state !== "OPEN" || pr.merged || pr.number !== room.pullRequestNumber || pr.url !== room.pullRequestUrl
    || !/^[a-f0-9]{40}$/.test(headSha) || headSha !== room.headSha) return null;
  if (await hasAuthorReview(db, room.id, room.capsuleId, headSha)) return null;
  const baseSha = room.baseSha;
  if (!baseSha || !/^[a-f0-9]{40}$/.test(baseSha) || baseSha === headSha || !roomHasAuthorSession(room)) return headSha;
  const { workroomRuntimeSupervisor } = await import("@/lib/workroom-runtime/runtime-tools");
  const runtime = workroomRuntimeSupervisor();
  if (!runtime.isLive(room.capsuleId)) return headSha;
  const commandId = `author-review:${headSha}`;
  const receipt = await db.workroomActivity.findFirst({ where: { workCapsuleId: room.id,
    commandScopeKey: `workroom-runtime:${room.capsuleId}`, commandKey: commandId, kind: "command-accepted" }, select: { id: true } });
  if (receipt) {
    // A queued turn may start from a later command that drains the queue.
    // Its payload still identifies the original author request.
    const effect = await db.workroomEffect.findFirst({
      where: { workCapsuleId: room.id, kind: "start_turn", payload: { path: ["commandId"], equals: commandId } },
      orderBy: { sequence: "desc" }, select: { status: true },
    });
    return effect && ["failed", "retired", "cancelled"].includes(effect.status) ? headSha : null;
  }
  const result = await runtime.turn({ capsuleId: room.capsuleId, commandId,
    prAuthorReview: { headSha, baseSha, prNumber: pr.number, prUrl: pr.url, updatedAt: room.updatedAt.toISOString() },
    prompt: `PR #${pr.number} needs your failure analysis. Confirm the Workroom and PR still have head ${headSha}. If no code-change review exists or is in flight, submit review_semantic_change with your failure analysis, verification evidence and artifactSource ${JSON.stringify({ baseSha, headSha })}. Do not change source or open another session.` });
  return result.success ? null : headSha;
}
