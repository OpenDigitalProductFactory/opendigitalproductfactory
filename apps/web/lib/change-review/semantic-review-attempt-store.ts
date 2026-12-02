import { prisma, Prisma } from "@dpf/db";
import { isRecord } from "@/lib/shared/coerce";
import type { AttemptEvidence, ReviewAttempt, ReviewAttemptObserver } from "../routing/request-attempt-observer";

type Member = ReviewAttempt & { evidence: AttemptEvidence; executorRef: string | null };
function members(value: Prisma.JsonValue): Member[] {
  if (value === null) return [];
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("semantic-review-attempt-storage-mismatch");
  const field = value.semanticReviewSettlement;
  if (!field || typeof field !== "object" || Array.isArray(field)
    || field.schemaVersion !== 1 || !Array.isArray(field.attempts)) throw new Error("semantic-review-attempt-storage-mismatch");
  return [...field.attempts] as unknown as Member[];
}

function isExactAttempt(member: Member, attempt: ReviewAttempt) {
  return Object.keys(attempt).every(key => member[key as keyof ReviewAttempt] === attempt[key as keyof ReviewAttempt]);
}

function sameEvidence(a: AttemptEvidence, b: AttemptEvidence) {
  return a.state === b.state && Object.entries(b).every(([key, value]) =>
    (a as unknown as Record<string, unknown>)[key] === value)
    && Object.keys(a).length === Object.keys(b).length;
}

export function reviewAttemptObserver(review: ReviewAttemptObserver["review"], executorRef: string | null,
  fence: (tx: Prisma.TransactionClient) => Promise<void>): ReviewAttemptObserver {
  const write = async (attempt: ReviewAttempt, evidence: AttemptEvidence, bind: boolean) => {
    for (let conflict = 0; conflict < 3; conflict++) {
      const updated = await prisma.$transaction(async tx => {
        if (bind) await fence(tx);
        const row = await tx.taskNode.findUnique({ where: { taskNodeId: review.taskNodeId, nodeType: "review", deliberationRunId: null },
          select: { routeDecision: true, requestContract: true } });
        const contract = row?.requestContract as Record<string, unknown> | null;
        if (!row || contract?.requestDigest !== review.requestDigest || contract?.generation !== review.generation) {
          throw new Error("semantic-review-attempt-binding-mismatch");
        }
        const attempts = members(row.routeDecision);
        const index = attempts.findIndex(a => a.attemptId === attempt.attemptId);
        if (bind) {
          if (index !== -1) throw new Error("semantic-review-attempt-duplicate");
          attempts.push({ ...attempt, evidence, executorRef });
        } else {
          const previous = attempts[index];
          if (!previous || !isExactAttempt(previous, attempt)) throw new Error("semantic-review-attempt-binding-mismatch");
          if (sameEvidence(previous.evidence, evidence)) return true;
          if (previous.evidence.state !== "unknown") throw new Error("semantic-review-attempt-settlement-mismatch");
          attempts[index] = { ...previous, evidence };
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
  return { review, bindAttempt: (attempt, evidence) => write(attempt, evidence, true),
    observeAttempt: (attempt, evidence) => write(attempt, evidence, false) };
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
      executorRef: typeof value.executorRef === "string" ? value.executorRef : null });
    else if (!((proof.state === "completed" && typeof proof.responseId === "string" && proof.responseId.length)
      || (proof.state === "cancelled" && typeof proof.acknowledgementId === "string" && proof.acknowledgementId.length)
      || (proof.state === "not-dispatched" && (proof.reason === "route-unavailable" || proof.reason === "pre-dispatch-refusal")))) valid = false;
  }
  return { settled: valid && unresolved.length === 0, unresolved };
}
