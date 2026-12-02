// Answer-first copy for one business decision a person is asked to answer
// (BI-713DF34D). The person reads the question, then what answering and not
// answering do and whether it can be undone, then the answer control. Record
// ids, evidence, caller and doctrine stay on the record, under Details.
//
// The headline is always the platform's own question for the record: its
// first sentence when that is short, plain and free of raw ids, and otherwise
// the recorded question itself, shown in full above the answer control. A
// caller's plain-words brief never stands in for it: the brief is attributed
// explanation after the form. What recording does, its scope (matching
// questions, standing publication) and whether it can be undone are the
// platform's, stated at the button.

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
  answered: "Recorded as your business's call, attributed to you.",
  unanswered: "Nothing changes; work waiting on it stays on hold.",
  undo: "Only by a new decision.",
  scope: "This question only.",
  standingScope: "Also equivalent future questions.",
  // The headline and where the rest is.
  recordedAsk: "Your coworker needs your answer on this question, as recorded:",
  recordedLabel: "The question, as recorded:",
  fullQuestionBelow: "The full question is under Details.",
  coworkerSaysLabel: "Your coworker's summary:",
  details: "Details",
  fullQuestion: "Full question",
  // The answer form.
  chooseLegend: "Your choice",
  recommended: "(recommended)",
  answerPlaceholder: "What should the business do?",
  standingLabel: "Make this the standing answer for equivalent future questions, published as your business policy.",
  recordAnswer: "Record answer",
  recordChoice: "Record:",
  recording: "Recording…",
  recordedOne: "Answer recorded for this item.",
  recordedMany: "Answer recorded for {count} matching items.",
  recordedStanding: "It is now your standing answer for cases like this.",
  notClosedOne: "1 other question shown here was not closed: it was already answered or withdrawn, or no longer asks the same thing.",
  notClosedMany: "{count} other questions shown here were not closed: they were already answered or withdrawn, or no longer ask the same thing.",
  listRefused: "Only this question was closed: the list of other questions shown with it had expired or could not be checked. Reload to see what is still open.",
  risk: "risk:",
  matchingAsks: "{count} matching asks",
  alsoClosesOne: "Answering this also closes {count} other wording",
  alsoClosesMany: "Answering this also closes {count} other wordings",
  waitingHeading: "Waiting on your call",
  waitingIntro: "Business decisions your AI escalated because it had no settled answer.",
} as const;

export type DecisionAnswerRow = { label: string; text: string };

/**
 * What a person reads before answering, bounded where the decision is
 * recorded (evaluate_org_business_decision), so the answer page's arrival
 * budget holds for every decision recorded since: a plain first sentence of at
 * most `maxAskWords`, and at most `maxOptions` options of `maxOptionWords`.
 */
export const OWNER_ANSWER_LIMITS = { maxAskWords: 25, maxOptions: 4, maxOptionWords: 12 } as const;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Why these options cannot be put to a person as they are, or null when they can. */
export function ownerAnswerOptionsProblem(options: readonly string[]): string | null {
  if (options.length > OWNER_ANSWER_LIMITS.maxOptions) {
    return `options: give at most ${OWNER_ANSWER_LIMITS.maxOptions}, so a person can weigh them at a glance; it has ${options.length}.`;
  }
  const long = options.findIndex((option) => wordCount(option) > OWNER_ANSWER_LIMITS.maxOptionWords);
  return long === -1 ? null
    : `options[${long}] must be ${OWNER_ANSWER_LIMITS.maxOptionWords} words or fewer; put detail in question, after its first sentence.`;
}

export type DecisionAnswerFirst = {
  /** The headline: the question's own plain first sentence, or the platform's lead-in to the recorded question. */
  ask: string;
  /** Where the full wording is, when only its first sentence heads the page. */
  note: string | null;
  /** The recorded question, shown in full above the answer control when it has no plain first sentence. */
  recordedQuestion: string | null;
  /** The platform's terms at the answer button; empty when nothing awaits an answer. */
  terms: DecisionAnswerRow[];
  /** The caller's attributed explanation, shown after the answer form; never a replacement for `ask` or `terms`. */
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
  return first.length <= ASK_MAX_CHARS && wordCount(first) <= OWNER_ANSWER_LIMITS.maxAskWords && !containsRawId(first)
    ? first : null;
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
  const derived = plainAskFromQuestion(input.question);
  const recordedQuestion = derived === null && whole ? input.question.trim() : null;
  const askIsWholeQuestion = derived !== null && derived === whole;
  const note = derived !== null && !askIsWholeQuestion ? copy.fullQuestionBelow : null;
  const terms: DecisionAnswerRow[] = input.awaitingAnswer
    ? [
      { label: copy.whenAnswered, text: copy.answered },
      { label: copy.ifNoAnswer, text: copy.unanswered },
      { label: copy.undoLabel, text: copy.undo },
      { label: copy.limitLabel, text: copy.scope },
    ]
    : [];
  const ask = derived ?? (input.awaitingAnswer ? copy.recordedAsk : copy.recordedLabel);
  return { ask, note, recordedQuestion, terms, coworkerSays: brief, askIsWholeQuestion };
}
