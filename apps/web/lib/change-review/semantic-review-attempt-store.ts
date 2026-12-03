import { prisma, Prisma } from "@dpf/db";
import { isRecord } from "@/lib/shared/coerce";
import { ReviewDispatchBindingRefused, type AttemptEvidence, type ReviewAttempt, type ReviewAttemptObserver,
  type ReviewCliLaunchRef } from "../routing/request-attempt-observer";

type Member = ReviewAttempt & { evidence: AttemptEvidence; executorRef: string; cliLaunchRef?: ReviewCliLaunchRef };
type StoredMember = Omit<Member, "executorRef"> & { executorRef: string | null }; // Read legacy attempts without upgrading them.
function members(value: Prisma.JsonValue): StoredMember[] {
  if (value === null) return [];
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("semantic-review-attempt-storage-mismatch");
  const field = value.semanticReviewSettlement;
  if (!field || typeof field !== "object" || Array.isArray(field)
    || field.schemaVersion !== 1 || !Array.isArray(field.attempts)) throw new Error("semantic-review-attempt-storage-mismatch");
  return [...field.attempts] as unknown as StoredMember[];
}

function isExactAttempt(member: StoredMember, attempt: ReviewAttempt) {
  return Object.keys(attempt).every(key => member[key as keyof ReviewAttempt] === attempt[key as keyof ReviewAttempt]);
}

function sameEvidence(a: AttemptEvidence, b: AttemptEvidence) {
  return a.state === b.state && Object.entries(b).every(([key, value]) =>
    (a as unknown as Record<string, unknown>)[key] === value)
    && Object.keys(a).length === Object.keys(b).length;
}

export function reviewAttemptObserver(review: ReviewAttemptObserver["review"], executorRef: string,
  fence: (tx: Prisma.TransactionClient) => Promise<void>): ReviewAttemptObserver {
  const write = async (attempt: ReviewAttempt, change: { kind: "bind" | "observe"; evidence: AttemptEvidence }
    | { kind: "cli-launch"; ref: ReviewCliLaunchRef }) => {
    for (let conflict = 0; conflict < 3; conflict++) {
      const updated = await prisma.$transaction(async tx => {
        if (change.kind !== "observe") {
          if (!executorRef?.trim()) throw new ReviewDispatchBindingRefused();
          await fence(tx);
        }
        const row = await tx.taskNode.findUnique({ where: { taskNodeId: review.taskNodeId, nodeType: "review", deliberationRunId: null },
          select: { routeDecision: true, requestContract: true } });
        const contract = row?.requestContract as Record<string, unknown> | null;
        if (!row || contract?.requestDigest !== review.requestDigest || contract?.generation !== review.generation) {
          throw new Error("semantic-review-attempt-binding-mismatch");
        }
        const attempts = members(row.routeDecision);
        const index = attempts.findIndex(a => a.attemptId === attempt.attemptId);
        if (change.kind === "bind") {
          if (index !== -1) throw new Error("semantic-review-attempt-duplicate");
          const member: Member = { ...attempt, evidence: change.evidence, executorRef };
          attempts.push(member);
        } else {
          const previous = attempts[index];
          if (!previous || !isExactAttempt(previous, attempt)) throw new Error("semantic-review-attempt-binding-mismatch");
          if (change.kind === "cli-launch") {
            if (previous.executorRef !== executorRef || previous.evidence.state !== "unknown" || previous.cliLaunchRef) {
              throw new Error("semantic-review-cli-launch-binding-mismatch");
            }
            if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(change.ref.sandboxContainer)
              || !/^codex-conv-[0-9]+-[a-z0-9]{1,4}$/.test(change.ref.runnerSlug)) throw new ReviewDispatchBindingRefused();
            attempts[index] = { ...previous, cliLaunchRef: { sandboxContainer: change.ref.sandboxContainer, runnerSlug: change.ref.runnerSlug } };
          } else {
            if (sameEvidence(previous.evidence, change.evidence)) return true;
            if (previous.evidence.state !== "unknown") throw new Error("semantic-review-attempt-settlement-mismatch");
            attempts[index] = { ...previous, evidence: change.evidence };
          }
        }
        const changed = await tx.taskNode.updateMany({ where: { taskNodeId: review.taskNodeId, nodeType: "review", deliberationRunId: null,
          routeDecision: { equals: row.routeDecision === null ? Prisma.DbNull : row.routeDecision as Prisma.InputJsonValue } },
          data: { routeDecision: { semanticReviewSettlement: { schemaVersion: 1, attempts } } } });
        return changed.count === 1;
      });
      if (updated) return;
    }
    throw new Error("semantic-review-attempt-write-conflict");
  };
  return { review, bindAttempt: (attempt, evidence) => write(attempt, { kind: "bind", evidence }),
    bindCliLaunch: (attempt, ref) => write(attempt, { kind: "cli-launch", ref }),
    observeAttempt: (attempt, evidence) => write(attempt, { kind: "observe", evidence }) };
}

/** New-format membership fails closed. Null means a legacy record, not proof. */
export function boundReviewAttemptCoverage(node: { taskNodeId: string; routeDecision?: unknown; requestContract?: unknown },
  binding: { taskRunId: string; requestDigest: string | null; sourceHeadSha?: string }) {
  if (node.routeDecision == null) return null;
  const route = isRecord(node.routeDecision) ? node.routeDecision.semanticReviewSettlement : null;
  const contract = isRecord(node.requestContract) ? node.requestContract : {};
  const unresolved: { taskNodeId: string; attemptId: string; executorRef: string | null }[] = [];
  const attempts = isRecord(route) && route.schemaVersion === 1 && Array.isArray(route.attempts) ? route.attempts : [];
  const seen = new Set<string>();
  let valid = attempts.length > 0 && !!binding.requestDigest && contract.requestDigest === binding.requestDigest
    && typeof contract.generation === "string";
  for (const value of attempts) {
    if (!isRecord(value) || value.taskNodeId !== node.taskNodeId || value.taskRunId !== binding.taskRunId
      || value.requestDigest !== binding.requestDigest || value.generation !== contract.generation
      || (binding.sourceHeadSha !== undefined && value.sourceHeadSha !== binding.sourceHeadSha)
      || typeof value.attemptId !== "string" || seen.has(value.attemptId)
      || ![value.traceId, value.providerId, value.providerConnectionId, value.modelId].every(v => typeof v === "string" && v.length)
      || !isRecord(value.evidence)) { valid = false; continue; }
    seen.add(value.attemptId);
    const proof = value.evidence;
    if (proof.state === "unknown") unresolved.push({ taskNodeId: node.taskNodeId, attemptId: value.attemptId,
      executorRef: typeof value.executorRef === "string" && value.executorRef.trim() ? value.executorRef : null });
    else if (!((proof.state === "completed" && typeof proof.responseId === "string" && proof.responseId.length)
      || (proof.state === "cancelled" && typeof proof.acknowledgementId === "string" && proof.acknowledgementId.length)
      || (proof.state === "not-dispatched" && (proof.reason === "route-unavailable" || proof.reason === "pre-dispatch-refusal")))) valid = false;
  }
  return { settled: valid && unresolved.length === 0, unresolved };
}
