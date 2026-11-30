import type { WorkroomOperatorSummary } from "@/lib/work-capsules/workroom-operator-summary";
import type { MessageKey } from "@dpf/i18n";

/** Display adapter only. No action payload, access decision or mutation is carried. */
export function projectCaseGuidance(summary: WorkroomOperatorSummary,
  t: (key: MessageKey<"workrooms">) => string) {
  const action = summary.action;
  return {
    attentionRequired: summary.group === "attention",
    attentionReason: summary.group === "attention" ? t(summary.label) : null,
    nextAction: action ? `${t(action.actor)}: ${action.detail ?? t(action.instruction)}` : t(summary.nextAction),
  };
}
