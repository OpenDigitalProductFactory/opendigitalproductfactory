// Answer-first copy for one business decision a person is asked to answer
// (BI-713DF34D). The person reads one plain sentence, then what answering and
// not answering do and whether it can be undone, then the answer control.
// Record ids, evidence, caller and doctrine stay on the record, under Details.
//
// The sentence comes from the caller's plain-words brief when it gave a usable
// one. Otherwise the question's first sentence is used if it is short and free
// of raw ids, and failing that a generic sentence says the full wording is
// under Details. The undo line is the platform's, never the caller's.

import {
  containsRawId,
  parseProposerApprovalBrief,
  APPROVAL_BRIEF_PARAM,
} from "@/lib/tool-approval-presentation";

export const DECISION_ANSWER_COPY = {
  ifYes: "If you say yes",
  ifNo: "If you say no or don't answer",
  whenAnswered: "When you answer",
  ifNoAnswer: "If you don't answer",
  undoLabel: "Can it be undone",
  limitLabel: "Limited to",
  undo: "Only by a new decision.",
  answered: "Your answer is recorded as your business's call and closes this question and any that match it.",
  unanswered: "Nothing changes; the question stays open and work waiting on it stays on hold.",
  fallbackAsk: "Your coworker needs your answer on a business question.",
  fullQuestionBelow: "The full question is under Details.",
  describedByCoworker: "Described by your coworker; the full question is under Details.",
  details: "Details",
  fullQuestion: "Full question",
} as const;

export type DecisionAnswerRow = { label: string; text: string };

export type DecisionAnswerFirst = {
  /** One plain sentence: what the person is deciding. */
  ask: string;
  /** What answering and not answering do; empty when nothing awaits an answer. */
  rows: DecisionAnswerRow[];
  /** Where the full wording is, when the ask is not the whole question. */
  note: string | null;
  /** True when the ask is the whole recorded question, so Details need not repeat it. */
  askIsWholeQuestion: boolean;
};

const ASK_MAX_CHARS = 200;

/** The question's first sentence when it already reads as one plain sentence. */
export function plainAskFromQuestion(question: string): string | null {
  const text = question.trim().replace(/\s+/g, " ");
  if (!text) return null;
  const first = text.match(/^.+?[?.](?=\s|$)/)?.[0] ?? text;
  return first.length <= ASK_MAX_CHARS && !containsRawId(first) ? first : null;
}

export function presentDecisionAnswerFirst(input: {
  question: string;
  outcomePayload: unknown;
  /** True when this decision is waiting for the reader's answer. */
  awaitingAnswer: boolean;
}): DecisionAnswerFirst {
  const copy = DECISION_ANSWER_COPY;
  const payload = input.outcomePayload && typeof input.outcomePayload === "object"
    ? (input.outcomePayload as Record<string, unknown>)
    : {};
  const brief = parseProposerApprovalBrief(payload[APPROVAL_BRIEF_PARAM]);
  const whole = input.question.trim().replace(/\s+/g, " ");
  const derived = brief ? null : plainAskFromQuestion(input.question);
  const ask = brief?.ask ?? derived ?? copy.fallbackAsk;
  const askIsWholeQuestion = !brief && derived !== null && derived === whole;
  const note = brief ? copy.describedByCoworker : askIsWholeQuestion || !whole ? null : copy.fullQuestionBelow;

  if (!input.awaitingAnswer) return { ask, rows: [], note, askIsWholeQuestion };
  const rows: DecisionAnswerRow[] = brief
    ? [
      { label: copy.ifYes, text: brief.ifApproved },
      { label: copy.ifNo, text: brief.ifDeclined },
      { label: copy.undoLabel, text: copy.undo },
      { label: copy.limitLabel, text: brief.limit },
    ]
    : [
      { label: copy.whenAnswered, text: copy.answered },
      { label: copy.ifNoAnswer, text: copy.unanswered },
      { label: copy.undoLabel, text: copy.undo },
    ];
  return { ask, rows, note, askIsWholeQuestion };
}
