"use client";
// BI-9677364B: "Waiting on your call" — unresolved WWWD business decisions,
// answerable inline on the Review & Adjust workspace and, since BI-713DF34D,
// on the decision's own page.
//
// Cognitive-load contract (AGENTS.md §12): one card per open decision, one
// plain-language question, one answer box. BI-713DF34D review: nothing is
// chosen for the owner. When the gate scored options, the owner must pick one
// explicitly (no preselected recommendation) and the button names the choice;
// a standing answer, which publishes business policy, is an explicit opt-in.

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { captureOrgDecisionOutcome } from "@/lib/actions/org-decision-capture";
import { LocalTime } from "@/components/ui/LocalTime";
import { DECISION_ANSWER_COPY as COPY, type DecisionAnswerRow } from "@/lib/decision/decision-answer-first";

export type OpenOrgDecision = {
  interactionId: string;
  /** One plain sentence: what the owner is deciding. */
  question: string;
  /** The recorded wording when it differs from the plain sentence (BI-713DF34D). */
  fullQuestion?: string;
  riskTier: string | null;
  outcomeType: string;
  /** ISO timestamp; rendered in the viewer's timezone via LocalTime. */
  createdAt: string;
  // BI-6DCF772F: the scored option menu (when the gate scored one) and the
  // kernel's recommendation, so the owner picks a structured option.
  scoredOptions?: { id: string; description: string }[] | null;
  recommendedOptionId?: string | null;
  /** Number of unresolved audit occurrences represented by this one work item. */
  occurrenceCount: number;
  /** The other open questions this one answer will close (BI-932C2A81), as
   *  shown to the operator. Only these can close (BI-713DF34D). */
  alsoCloses?: { interactionId: string; question: string }[];
  /** The server's signature over `alsoCloses` for this person and question,
   *  returned with the answer in place of an id list (BI-713DF34D). */
  disclosure?: string | null;
};

/**
 * One open decision's answer. As a list item it states the question first; on
 * the decision's own page (`inline`) the page has already stated it, and the
 * platform's terms (what recording does, scope, undo) sit at the button.
 */
export function CaptureCard({ decision, inline = false, terms = [] }: {
  decision: OpenOrgDecision;
  inline?: boolean;
  /** Platform-stated terms shown directly above the button (BI-713DF34D). */
  terms?: DecisionAnswerRow[];
}) {
  const Shell = inline ? "div" : "li";
  const router = useRouter();
  const [answer, setAnswer] = useState("");
  const [chosenOptionId, setChosenOptionId] = useState("");
  const [makeStanding, setMakeStanding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<null | {
    standing: boolean;
    resolvedCount: number;
    notClosedCount: number;
    listRefused: boolean;
    warning?: string;
  }>(null);
  const [pending, startTransition] = useTransition();
  const receipt = useRef<HTMLDivElement>(null);
  const options = decision.scoredOptions ?? [];
  const chosen = options.find((option) => option.id === chosenOptionId);
  const ready = answer.trim().length > 0 && (options.length === 0 || chosen !== undefined);

  useEffect(() => {
    if (done) receipt.current?.focus();
  }, [done]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await captureOrgDecisionOutcome({
        interactionId: decision.interactionId,
        answer,
        makeStanding,
        chosenOptionId: chosen?.id,
        disclosure: decision.disclosure ?? null,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDone({
        standing: result.standingPromoted === true,
        resolvedCount: result.resolvedCount,
        notClosedCount: result.notClosedCount ?? 0,
        // Shown others could not close: the signed list was refused, or none was issued.
        listRefused: (decision.alsoCloses?.length ?? 0) > 0 && (Boolean(result.disclosureRefused) || !decision.disclosure),
        warning: result.warning,
      });
      router.refresh();
    });
  }

  if (done) {
    return (
      <Shell className="rounded-md border border-[var(--dpf-border)] bg-[var(--dpf-surface-1)] p-3">
        <div ref={receipt} role="status" aria-live="polite" tabIndex={-1} className="outline-none">
          <p className="text-sm text-[var(--dpf-success)]">
            {done.resolvedCount === 1 ? COPY.recordedOne : COPY.recordedMany.replace("{count}", String(done.resolvedCount))}
            {done.standing ? ` ${COPY.recordedStanding}` : ""}
          </p>
          {done.listRefused && (
            <p className="mt-1 text-xs text-[var(--dpf-muted)]">{COPY.listRefused}</p>
          )}
          {done.notClosedCount > 0 && (
            <p className="mt-1 text-xs text-[var(--dpf-muted)]">
              {done.notClosedCount === 1 ? COPY.notClosedOne : COPY.notClosedMany.replace("{count}", String(done.notClosedCount))}
            </p>
          )}
          {done.warning && <p className="mt-1 text-xs text-[var(--dpf-warning)]">{done.warning}</p>}
        </div>
      </Shell>
    );
  }

  return (
    <Shell className="rounded-md border border-[var(--dpf-border)] bg-[var(--dpf-surface-1)] p-3">
      {!inline && <div className="flex items-center gap-2 flex-wrap mb-2">
        <span className="text-sm font-medium text-[var(--dpf-text)] min-w-0 flex-1">
          {decision.question}
        </span>
        {decision.riskTier && (
          <span className="text-xs text-[var(--dpf-muted)] shrink-0">{COPY.risk} {decision.riskTier}</span>
        )}
        {decision.occurrenceCount > 1 && (
          <span className="text-xs text-[var(--dpf-muted)] shrink-0">
            {COPY.matchingAsks.replace("{count}", String(decision.occurrenceCount))}
          </span>
        )}
        <LocalTime value={decision.createdAt} mode="date" className="text-xs text-[var(--dpf-muted)] shrink-0" />
      </div>}
      {!inline && decision.fullQuestion && (
        <details className="mb-2">
          <summary className="cursor-pointer text-xs text-[var(--dpf-muted)]">{COPY.fullQuestion}</summary>
          <p className="mt-1 text-xs text-[var(--dpf-muted)] whitespace-pre-wrap">{decision.fullQuestion}</p>
        </details>
      )}
      {decision.alsoCloses && decision.alsoCloses.length > 0 && (
        <details className="mb-2">
          <summary className="cursor-pointer text-xs text-[var(--dpf-muted)]">
            {(decision.alsoCloses.length === 1 ? COPY.alsoClosesOne : COPY.alsoClosesMany)
              .replace("{count}", String(decision.alsoCloses.length))}
          </summary>
          <ul className="mt-1 ml-4 list-disc text-xs text-[var(--dpf-muted)]">
            {decision.alsoCloses.map((other) => (
              <li key={other.interactionId}>{other.question}</li>
            ))}
          </ul>
        </details>
      )}
      <form onSubmit={onSubmit}>
        {options.length > 0 && (
          <fieldset className="grid gap-1.5 text-sm text-[var(--dpf-text)] mb-2">
            <legend className="font-medium mb-1">{COPY.chooseLegend}</legend>
            {options.map((option) => (
              <label key={option.id} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`chosen-${decision.interactionId}`}
                  value={option.id}
                  checked={chosenOptionId === option.id}
                  onChange={() => setChosenOptionId(option.id)}
                  className="accent-[var(--dpf-accent)]"
                />
                <span>{option.description}</span>
                {decision.recommendedOptionId === option.id && (
                  <span className="text-[var(--dpf-muted)]">{COPY.recommended}</span>
                )}
              </label>
            ))}
          </fieldset>
        )}
        <label className="sr-only" htmlFor={`answer-${decision.interactionId}`}>
          {COPY.answerPlaceholder}
        </label>
        <textarea
          id={`answer-${decision.interactionId}`}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          rows={2}
          placeholder={COPY.answerPlaceholder}
          className="w-full rounded-md border border-[var(--dpf-border)] bg-[var(--dpf-surface-2)] px-3 py-2 text-sm text-[var(--dpf-text)] mb-2"
        />
        <label className="mb-2 flex items-start gap-1.5 text-xs text-[var(--dpf-text)]">
          <input
            type="checkbox"
            checked={makeStanding}
            onChange={(e) => setMakeStanding(e.target.checked)}
            className="mt-0.5"
          />
          <span>{COPY.standingLabel}</span>
        </label>
        {terms.length > 0 && (
          <dl className="mb-2 grid gap-1 text-sm">
            {terms.map((line) => (
              <div key={line.label} className="grid gap-x-3 sm:grid-cols-[11rem_minmax(0,1fr)]">
                <dt className="text-[var(--dpf-muted)]">{line.label}</dt>
                <dd className="min-w-0 text-[var(--dpf-text)]">
                  {line.text}
                  {line.label === COPY.limitLabel && makeStanding ? ` ${COPY.standingScope}` : ""}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {error && (
          <p className="text-xs text-[var(--dpf-error)] mb-2" role="alert">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={pending || !ready}
          className="rounded-md border border-[var(--dpf-accent)] bg-[var(--dpf-accent-soft)] px-3 py-1.5 text-sm font-medium text-[var(--dpf-accent)] hover:opacity-90 disabled:opacity-50"
        >
          {pending ? COPY.recording : chosen ? `${COPY.recordChoice} ${chosen.description}` : COPY.recordAnswer}
        </button>
      </form>
    </Shell>
  );
}

export function OrgDecisionCaptureList({ decisions }: { decisions: OpenOrgDecision[] }) {
  if (decisions.length === 0) return null;
  return (
    <section className="mb-8">
      <h2 className="text-lg font-semibold text-[var(--dpf-text)] mb-1">{COPY.waitingHeading}</h2>
      <p className="text-xs text-[var(--dpf-muted)] mb-3">{COPY.waitingIntro}</p>
      <ul className="flex flex-col gap-2">
        {decisions.map((d) => (
          <CaptureCard key={d.interactionId} decision={d} />
        ))}
      </ul>
    </section>
  );
}
