// Answer-first copy for one business decision a person is asked to answer
// (BI-713DF34D). The person reads one plain sentence, then what answering and
// not answering do and whether it can be undone, then the answer control.
// Record ids, evidence, caller and doctrine stay on the record, under Details.
//
// The sentence comes from the caller's plain-words brief when it gave a usable
// one, marked as the coworker's wording. Otherwise the question's first
// sentence is used if it is short and free of raw ids, and failing that a
// generic sentence says the full wording is under Details. What recording
// does, its scope (matching questions, standing publication) and whether it
// can be undone are the platform's, stated at the button; the caller's brief
// is attributed explanation after the form, never a replacement.

import {
  containsRawId,
  parseProposerApprovalBrief,
  APPROVAL_BRIEF_PARAM,
  type ProposerApprovalBrief,
} from "@/lib/tool-approval-presentation";

export const DECISION_ANSWER_COPY = {
  // The platform's terms, stated at the answer button.
  whenAnswered: "When you record it",
  ifNoAnswer: "If you don't answer",
  undoLabel: "Can it be undone",
  limitLabel: "Limited to",
  answered: "Your answer is recorded as your business's call, attributed to you.",
  unanswered: "Nothing changes; the question stays open and work waiting on it stays on hold.",
  undo: "Only by a new decision.",
  scope: "This question and any open questions asking the same thing.",
  standingScope: "Also every equivalent future question, as published business policy.",
  // The headline and where the rest is.
  fallbackAsk: "Your coworker needs your answer on a business question.",
  fullQuestionBelow: "The full question is under Details.",
  inCoworkerWords: "In your coworker's words; the full question is under Details.",
  coworkerSaysLabel: "Your coworker's summary:",
  details: "Details",
  fullQuestion: "Full question",
  // The answer form.
  chooseLegend: "Your choice",
  recommended: "(recommended)",
  answerPlaceholder: "What should the business do?",
  standingLabel: "Make this the standing answer for equivalent future questions (published as your business policy).",
  recordAnswer: "Record answer",
  recordChoice: "Record:",
  recording: "Recording…",
  recordedOne: "Answer recorded for this item.",
  recordedMany: "Answer recorded for {count} matching items.",
  recordedStanding: "It is now your standing answer for cases like this.",
  risk: "risk:",
  matchingAsks: "{count} matching asks",
  alsoClosesOne: "Answering this also closes {count} other wording",
  alsoClosesMany: "Answering this also closes {count} other wordings",
  waitingHeading: "Waiting on your call",
  waitingIntro: "Business decisions your AI escalated because it had no settled answer.",
} as const;

export type DecisionAnswerRow = { label: string; text: string };

export type DecisionAnswerFirst = {
  /** One plain sentence: what the person is deciding. */
  ask: string;
  /** Where the full wording is, or that the ask is the coworker's wording. */
  note: string | null;
  /** The platform's terms at the answer button; empty when nothing awaits an answer. */
  terms: DecisionAnswerRow[];
  /** The caller's attributed explanation, shown after the answer form; never a replacement for `terms`. */
  coworkerSays: ProposerApprovalBrief | null;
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
  /** True when this decision is open for the reader's answer. */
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
  const note = brief ? copy.inCoworkerWords : askIsWholeQuestion || !whole ? null : copy.fullQuestionBelow;
  const terms: DecisionAnswerRow[] = input.awaitingAnswer
    ? [
      { label: copy.whenAnswered, text: copy.answered },
      { label: copy.ifNoAnswer, text: copy.unanswered },
      { label: copy.undoLabel, text: copy.undo },
      { label: copy.limitLabel, text: copy.scope },
    ]
    : [];
  return { ask, note, terms, coworkerSays: brief, askIsWholeQuestion };
}
