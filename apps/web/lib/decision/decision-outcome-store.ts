// BI-F302B80E slice 1, part 2 — the write side of "was the recommendation followed".
//
// The rules live in decision-outcome.ts and are pure. This module is the thin
// IO shell: load the row, ask the rules, write the two columns the seal
// deliberately leaves mutable.
//
// `chosenOptionId` and `humanOutcome` are the ONLY decision columns absent from
// SEALED_IMMUTABLE_FIELDS (decision-chain.ts). That is not an oversight — they
// are the append-after-the-fact half of the record, and everything the kernel
// committed to at decision time stays frozen. So this write is compatible with
// the trust envelope by construction, and a row sealed months ago can still
// receive its outcome.
//
// One consequence worth stating: `scoredOptions` IS sealed, so historical rows
// that never carried it can never be backfilled. The chosen option is therefore
// validated against `options` — the id list, which every kernel row has carried
// since the ledger existed — rather than against the richer scored set.

import { getErrorMessage } from "@/lib/shared/get-error-message";

import {
  buildRecordedResolution,
  DEFECT_PREVENTION_REVIEW,
  isDefectPreventionQuestion,
  NO_DEFECT_PREVENTION,
  planResolution,
  type DecisionResolver,
  type DecisionOutcomeRecorder,
  type ResolutionOutcome,
  type ResolvableDecisionRow,
} from "./decision-outcome";
import {
  syncDecisionShadowLedger,
  type DecisionShadowLedgerDb,
  type ShadowLedgerSyncOutcome,
} from "./decision-shadow-ledger-bridge";

export type DecisionOutcomeDb = {
  decisionInteraction: {
    findUnique(args: {
      where: { interactionId: string };
      select: Record<string, boolean>;
    }): Promise<Record<string, unknown> | null>;
    update(args: {
      where: { interactionId: string; chosenOptionId?: null };
      data: Record<string, unknown>;
    }): Promise<unknown>;
  };
} & DecisionShadowLedgerDb;

export type RecordDecisionOutcomeInput = {
  db: DecisionOutcomeDb;
  interactionId: string;
  /** The option the actor went with, or null to record it as left unresolved. */
  chosenOptionId: string | null;
  resolvedBy: DecisionResolver;
  rationale: string;
  recorder?: DecisionOutcomeRecorder;
  now?: Date;
};

export type RecordDecisionOutcomeResult =
  | {
      recorded: true;
      disposition: string;
      agreement: boolean | null;
      interactionId: string;
      /**
       * BI-6082C235: the decision's shadow-ledger row, completed with this
       * outcome. A refusal (no coworker, unmapped class) or a failed write is
       * reported here; it never un-records the outcome itself.
       */
      shadowLedger: ShadowLedgerSyncOutcome | { written: false; reason: "not-an-agreement-sample"; detail: string };
    }
  | { recorded: false; reason: "not-found"; detail: string }
  | { recorded: false; reason: "write-failed"; detail: string }
  | { recorded: false; reason: "independent-recorder-required"; detail: string }
  | (Extract<ResolutionOutcome, { accepted: false }> extends infer R
      ? R extends { reason: infer Reason; detail: string }
        ? { recorded: false; reason: Reason; detail: string }
        : never
      : never);

/** Exactly the columns the rules read. Selected explicitly so a schema change surfaces here. */
const ROW_SELECT = {
  interactionId: true,
  recommendedOptionId: true,
  chosenOptionId: true,
  humanOutcome: true,
  options: true,
  autonomous: true,
  // Read only to complete the shadow-ledger row (BI-6082C235).
  agentId: true,
  domainClass: true,
  riskTier: true,
  outcomeType: true,
  rationale: true,
  taskRunId: true,
  subjectKind: true,
  subjectRef: true,
  question: true,
  gateKey: true,
  escalationRoute: true,
  triggeredByUserId: true,
} as const;

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function readOptionIds(value: unknown): string[] {
  // `options` is a Json column defaulting to `[]`. A malformed value yields an
  // empty menu, which makes every named option fail `option-not-offered` — the
  // safe direction: refuse rather than accept an unvalidatable choice.
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

export async function recordDecisionOutcome(
  input: RecordDecisionOutcomeInput,
): Promise<RecordDecisionOutcomeResult> {
  const existing = await input.db.decisionInteraction.findUnique({
    where: { interactionId: input.interactionId },
    select: { ...ROW_SELECT },
  });

  if (!existing) {
    return {
      recorded: false,
      reason: "not-found",
      detail: `No decision found with interactionId ${JSON.stringify(input.interactionId)}.`,
    };
  }

  const row: ResolvableDecisionRow = {
    interactionId: String(existing.interactionId),
    recommendedOptionId:
      typeof existing.recommendedOptionId === "string" ? existing.recommendedOptionId : null,
    chosenOptionId: typeof existing.chosenOptionId === "string" ? existing.chosenOptionId : null,
    humanOutcome: existing.humanOutcome ?? null,
    options: readOptionIds(existing.options),
    autonomous: existing.autonomous === true,
  };

  // A silent owning scope has no kernel pick to compare. The existing
  // independent-review route can still record a scoped exception explicitly,
  // without manufacturing an agreement/override sample or a human ruling.
  if (existing.gateKey === "org-business" && existing.escalationRoute === "independent_review"
    && isDefectPreventionQuestion(existing.question) && input.chosenOptionId === NO_DEFECT_PREVENTION
    && row.options.includes(NO_DEFECT_PREVENTION) && row.humanOutcome === null && row.chosenOptionId === null) {
    const proposer = typeof existing.agentId === "string" ? { kind: "agent", id: existing.agentId }
      : typeof existing.triggeredByUserId === "string" ? { kind: "human", id: existing.triggeredByUserId } : null;
    if (!input.recorder || !proposer || (input.recorder.kind === proposer.kind && input.recorder.id === proposer.id)) {
      return { recorded: false, reason: "independent-recorder-required", detail: "A different authenticated principal must record this independent review." };
    }
    try {
      await input.db.decisionInteraction.update({
        where: { interactionId: row.interactionId, chosenOptionId: null },
        data: { chosenOptionId: NO_DEFECT_PREVENTION, humanOutcome: {
          type: DEFECT_PREVENTION_REVIEW, chosenOptionId: NO_DEFECT_PREVENTION, recorder: input.recorder,
          rationale: input.rationale, resolvedAt: (input.now ?? new Date()).toISOString(),
        } },
      });
      return { recorded: true, disposition: "independent-review", agreement: null, interactionId: row.interactionId,
        shadowLedger: { written: false, reason: "not-an-agreement-sample", detail: "No advisory agreement sample is created." } };
    } catch {
      return { recorded: false, reason: "write-failed", detail: "The independent review could not be recorded." };
    }
  }

  const plan = planResolution(row, {
    chosenOptionId: input.chosenOptionId,
    resolvedBy: input.resolvedBy,
  });

  if (!plan.accepted) {
    return { recorded: false, reason: plan.reason, detail: plan.detail } as RecordDecisionOutcomeResult;
  }

  const resolution = buildRecordedResolution({
    plan,
    // Non-null by the no-recommendation refusal above.
    recommendedOptionId: row.recommendedOptionId as string,
    rationale: input.rationale,
    now: input.now ?? new Date(),
    ...(input.recorder ? { recorder: input.recorder } : {}),
  });

  try {
    await input.db.decisionInteraction.update({
      where: { interactionId: row.interactionId },
      data: {
        chosenOptionId: plan.chosenOptionId,
        humanOutcome: resolution,
      },
    });
  } catch (error) {
    // Fail-closed on the REPORT, not on the caller's work: the actor has
    // already acted. Say the outcome was not recorded rather than implying it
    // was, so the row stays honestly unreported instead of silently wrong.
    return {
      recorded: false,
      reason: "write-failed",
      detail: getErrorMessage(error),
    };
  }

  // The outcome is recorded; the ledger row is a measurement of it, so this
  // runs after the write and its failure is reported rather than thrown.
  const shadowLedger = await syncDecisionShadowLedger(input.db, {
    interactionId: row.interactionId,
    agentId: stringOrNull(existing.agentId),
    domainClass: String(existing.domainClass ?? ""),
    riskTier: String(existing.riskTier ?? ""),
    outcomeType: String(existing.outcomeType ?? ""),
    recommendedOptionId: row.recommendedOptionId,
    options: row.options,
    rationale: stringOrNull(existing.rationale),
    chosenOptionId: plan.chosenOptionId,
    humanOutcome: resolution,
    taskRunId: stringOrNull(existing.taskRunId),
    autonomous: row.autonomous,
    subjectKind: stringOrNull(existing.subjectKind),
    subjectRef: stringOrNull(existing.subjectRef),
  });

  return {
    recorded: true,
    disposition: plan.disposition,
    agreement: plan.agreement,
    interactionId: row.interactionId,
    shadowLedger,
  };
}
