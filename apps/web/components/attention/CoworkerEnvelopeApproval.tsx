"use client";

// The owner-facing decision surface for one proposed CoworkerActionEnvelope
// (BI-7CB2CCDE, decision-first copy BI-F95B0795).
//
// Deliberately NOT CoworkerProposalActions: that component settles an
// AgentActionProposal through the proposal server actions. An envelope is a
// different record with its own state machine, its own delegating-user rule and
// its own expiry, so it gets its own component and posts only to the
// authenticated envelope endpoints in lib/coworker/envelope-routes.
//
// The primary block is the proposed decision and the human authorization to
// record it. Identity plumbing lives under Technical detail.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/Button";
import { Surface } from "@/components/ui/Surface";
import { StatusBadge } from "@/components/ui/report-kit";
import { EnvelopeDecisionButtons } from "./EnvelopeDecisionButtons";
import { OnBehalfDecision, decidedOnBehalfText } from "./OnBehalfDecision";
import type { AttentionEnvelopeApproval } from "@/lib/attention/types";
import type { OwnerAttentionEntry } from "@/lib/attention/owner-projection";
import { envelopeInboxRoute, envelopeResultRoute, envelopeStandingRulingRoute, envelopeStatusRoute } from "@/lib/coworker/envelope-routes";
import { SOURCE_CATALOG } from "@dpf/i18n";
import { useMessagesContext } from "@/lib/i18n/messages-context";
import { envelopePrimaryDecision } from "@/lib/attention/envelope-answer-first";

const COPY = SOURCE_CATALOG.approvals.card;
const EXPIRED = SOURCE_CATALOG.approvals.expiredUnanswered;

type Outcome = "authorized" | "declined" | "settled";

/** How long a decision may stay unanswered before the card checks what was saved. */
const DECISION_TIMEOUT_MS = 30_000;
const STATUS_TIMEOUT_MS = 10_000;

/** The recorded outcome the status route returns (approval-outcome projection). */
type RecordedOutcome = { state: string; label: string; nextAction: string; inboxHref: string };

/** What the approve endpoint reports about running the approved request. */
type Execution = { status: "executed" | "failed" | "not-run"; message: string };

export function CoworkerEnvelopeApproval({
  approval,
  technicalDetail,
  builderLinks,
  tags,
  byline,
}: {
  approval: AttentionEnvelopeApproval;
  technicalDetail?: ReactNode;
  builderLinks?: Array<{ label: string; href: string }>;
  /** Impact tags from the owner projection, shown beside the posture badge. */
  tags?: OwnerAttentionEntry["card"]["tags"];
  /** AI attribution, shown after the control (BI-713DF34D). */
  byline?: string;
}) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [execution, setExecution] = useState<Execution | null>(null);
  const [pending, setPending] = useState(false);
  const [recorded, setRecorded] = useState<RecordedOutcome | null>(null);
  const [reraised, setReraised] = useState(false);
  // The decision may or may not have been saved, and the card cannot tell.
  const [unknown, setUnknown] = useState(false);
  // BI-7BCC87BB: who decided for whom, when an admin decided on the owner's behalf.
  const [onBehalfNote, setOnBehalfNote] = useState<string | null>(null);
  // BI-E5631708: the owner's "don't ask again" choice, and what became of it.
  const [makeStanding, setMakeStanding] = useState(false);
  const [standingNote, setStandingNote] = useState<string | null>(null);
  const [standingRecorded, setStandingRecorded] = useState(false);
  const decision = approval.decision;
  // Handover and admission (BI-6AE64074) both read as "what changes / what stays".
  const plainChange = decision.kind === "handover" ? decision.handover
    : decision.kind === "admission" ? decision.admission : undefined;
  const { locale } = useMessagesContext();
  const primary = envelopePrimaryDecision(decision, locale);

  // BI-F4EB23C1: a decision that never answered is reconciled against what the
  // server recorded. The card never sends the decision again on its own.
  async function reconcile() {
    try {
      const response = await fetch(envelopeStatusRoute(approval.envelopeId), {
        method: "GET", signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      const body = response.ok ? (await response.json().catch(() => null)) as { outcome?: RecordedOutcome } | null : null;
      const saved = body?.outcome;
      if (!saved) throw new Error("status unavailable");
      if (saved.state === "waiting") {
        setError(COPY.notReached);
        return;
      }
      setRecorded(saved);
      setOutcome("settled");
      router.refresh();
    } catch {
      setUnknown(true);
    }
  }

  async function decide(choice: "approve" | "decline", onBehalfReason?: string) {
    // One in-flight decision per card. A second press while the first is open
    // would race the state machine into a 409 it never needed to see.
    if (pending || outcome || unknown) return;
    setPending(true);
    setError(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DECISION_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await fetch(
          choice === "approve" ? approval.approveHref : approval.declineHref,
          {
            method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
            ...(onBehalfReason !== undefined
              ? { body: JSON.stringify({ onBehalf: true, reason: onBehalfReason }) }
              : choice === "approve" && makeStanding && approval.standingRulingOffered
                ? { body: JSON.stringify({ makeStanding: true }) }
                : {}),
          },
        );
      } catch {
        // No answer, or the connection dropped: the decision may have been
        // saved. Find out instead of claiming either way.
        await reconcile();
        return;
      }
      if (response.ok) {
        const body = (await response.json().catch(() => null)) as {
          execution?: Execution; outcomeWarning?: string;
          onBehalf?: { by: string; onBehalfOf: string; reason: string };
          standing?: { recorded: boolean; message?: string };
        } | null;
        if (body?.execution) setExecution(body.execution);
        setOutcome(choice === "approve" ? "authorized" : "declined");
        if (body?.outcomeWarning) {
          setError(body.outcomeWarning);
          return;
        }
        // BI-E5631708: keep the card so the owner sees the ruling and can undo
        // it, or reads why this approval could not be made standing.
        if (body?.standing) {
          setStandingRecorded(body.standing.recorded);
          setStandingNote(body.standing.recorded ? COPY.standingRecorded : body.standing.message ?? null);
          return;
        }
        // The admin's inbox holds no result for someone else's request: keep this card, settled.
        if (body?.onBehalf) {
          setOnBehalfNote(decidedOnBehalfText(body.onBehalf));
          return;
        }
        router.replace(envelopeResultRoute(approval.envelopeId));
        router.refresh();
        return;
      }
      // 409 means the state machine already settled this envelope — someone
      // else, another tab, or an earlier retry got there first. That is the
      // idempotent outcome, not a failure to report.
      if (response.status === 409) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (body?.error && /expired/i.test(body.error)) {
          setExecution({ status: "not-run", message: body.error });
        }
        setOutcome("settled");
        router.replace(envelopeResultRoute(approval.envelopeId));
        router.refresh();
        return;
      }
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? "That decision could not be saved. Please try again.");
    } finally {
      clearTimeout(timer);
      setPending(false);
    }
  }

  // BI-E5631708: "ask me again" withdraws the ruling just made.
  async function withdrawStanding() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(envelopeStandingRulingRoute(approval.envelopeId), {
        method: "DELETE", signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error("not withdrawn");
      setStandingRecorded(false);
      setStandingNote(COPY.standingUndone);
    } catch {
      setError(COPY.standingUndoFailed);
    } finally {
      setPending(false);
    }
  }

  // BI-0012E6CA: put a request nobody answered back in front of this person.
  // The server re-checks the delegate, the lapse and the stored binding; the
  // coworker's call still runs through the full authority gate if approved.
  async function askAgain() {
    if (pending || reraised || !approval.reraiseHref) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(approval.reraiseHref, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(DECISION_TIMEOUT_MS),
      });
      // Refusals use the canonical API error body ({ code, message }).
      const body = (await response.json().catch(() => null)) as { envelope?: { id?: string }; message?: string } | null;
      if (!response.ok || !body?.envelope?.id) {
        setError(body?.message ?? EXPIRED.askFailed);
        return;
      }
      setReraised(true);
      router.replace(envelopeInboxRoute(body.envelope.id));
      router.refresh();
    } catch {
      setError(EXPIRED.askFailed);
    } finally {
      setPending(false);
    }
  }

  const concreteTarget = isConcreteTarget(decision.target) ? decision.target : null;
  const recordedWhy =
    decision.whyAPerson && decision.whyAPerson !== "No reason was recorded for asking a person."
      ? decision.whyAPerson
      : null;

  const heading = approval.expiredUnanswered ? EXPIRED.label : primary.title;
  const control = approval.expiredUnanswered ? (
      <div className="space-y-2">
        <p className="text-xs text-[var(--dpf-text)]" role="note">
          {reraised ? EXPIRED.asked : EXPIRED.explanation}
        </p>
        {reraised ? null : (
          <Button size="sm" variant="secondary" disabled={pending || !approval.reraiseHref} onClick={() => void askAgain()}>
            {pending ? EXPIRED.asking : EXPIRED.askAgain}
          </Button>
        )}
      </div>
    ) : outcome ? (
      <div className="space-y-1" role="status">
        <p className="text-xs font-semibold text-[var(--dpf-text)]">
          {recorded ? `${recorded.label}. ${recorded.nextAction}` : outcomeMessage(outcome, execution)}
        </p>
        {onBehalfNote ? <p className="text-xs text-[var(--dpf-muted)]">{onBehalfNote}</p> : null}
        {standingNote ? <p className="text-xs text-[var(--dpf-muted)]">{standingNote}</p> : null}
        {standingRecorded ? (
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => void withdrawStanding()}>
            {COPY.standingUndo}
          </Button>
        ) : null}
      </div>
    ) : unknown ? (
      <div role="alert" className="space-y-1 text-xs text-[var(--dpf-error)]">
        <p>{COPY.unknownResult}</p>
        <a className="font-semibold text-[var(--dpf-accent)] hover:opacity-80" href={envelopeResultRoute(approval.envelopeId)}>
          {COPY.unknownLink}
        </a>
      </div>
    ) : approval.actionable && approval.onBehalf ? (
      <OnBehalfDecision
        ownerLabel={approval.onBehalf.ownerLabel}
        pending={pending}
        onDecide={(choice, reason) => void decide(choice, reason)}
      />
    ) : approval.actionable ? (
      <div className="space-y-2">
      {approval.standingRulingOffered ? (
        <label className="flex items-start gap-2 text-dpf-body text-dpf-text">
          <input
            type="checkbox"
            className="mt-1 accent-[var(--dpf-accent)]"
            checked={makeStanding}
            disabled={pending}
            onChange={(event) => setMakeStanding(event.target.checked)}
          />
          <span>
            {COPY.standingChoice}
            <span className="block text-dpf-caption text-dpf-muted">{approval.manifestActionId === "manage_provider_account" ? COPY.providerStandingHint : COPY.standingHint}</span>
          </span>
        </label>
      ) : null}
      <EnvelopeDecisionButtons
        pending={pending}
        onAuthorize={() => void decide("approve")}
        onDecline={() => void decide("decline")}
      />
      </div>
    ) : (
      <p className="text-xs text-[var(--dpf-muted)]">
        This request is closed. Your coworker can ask again.
      </p>
    );

  // BI-713DF34D: ask → what each answer does → control. Context the owner may
  // want follows the control; provenance stays in Details.
  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 break-words text-dpf-title font-dpf-medium text-dpf-text">{heading}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {!approval.expiredUnanswered ? (
            <StatusBadge
              domain="approvalPosture"
              status={primary.posture}
              label={COPY.primary.posture[primary.posture]}
              variant="soft"
              textTone="body"
              size="md"
              uppercase={false}
            />
          ) : null}
          {tags?.map((tag) => <StatusBadge key={`${tag.kind}:${tag.label}`} domain="ownerDecisionImpact" status={tag.kind} label={tag.label} variant="soft" textTone="body" size="md" uppercase={false} />)}
        </div>
      </header>
      <section className="space-y-2.5 break-words text-dpf-body text-dpf-text">
        <dl className="space-y-2 border-y border-dpf-border py-2.5">
          <SummaryRow label={COPY.primary.ifAuthorizeLabel} value={primary.ifApproved} />
          <SummaryRow label={COPY.primary.ifDeclineLabel} value={primary.ifDeclined} />
          <SummaryRow label={COPY.primary.undoLabel} value={primary.undo} />
          <SummaryRow label={COPY.primary.limitLabel} value={primary.limit} />
          {primary.terms.map((term) => <SummaryRow key={term.label} label={term.label} value={term.value} />)}
        </dl>
        {primary.unresolved && primary.recommendation ? (
          <p className="rounded-dpf-md border border-dpf-border bg-dpf-surface-2 px-3 py-2 text-dpf-caption text-dpf-text">
            {primary.recommendation}
          </p>
        ) : null}
        {primary.facts.length > 0 ? <dl className="grid gap-2 sm:grid-cols-2">
          {primary.facts.map((fact, index) => <Fact key={`${fact.label}-${index}`} label={fact.label} value={fact.value} wide />)}
        </dl> : null}
      </section>
      {control}

      {error ? (
        <p className="text-xs text-[var(--dpf-error)]" role="alert">
          {error}
        </p>
      ) : null}
      {primary.why || (!primary.unresolved && primary.recommendation) || byline || primary.coworkerSays ? (
        <div className="space-y-1 text-dpf-caption text-dpf-muted">
          {primary.coworkerSays ? (
            <p>
              <span className="font-semibold text-dpf-text">{COPY.primary.coworkerSaysLabel}</span>{" "}
              {[primary.coworkerSays.ask, primary.coworkerSays.ifApproved, primary.coworkerSays.ifDeclined, primary.coworkerSays.limit].join(" ")}
            </p>
          ) : null}
          {primary.why ? (
            <p><span className="font-semibold text-dpf-text">{COPY.primary.whyLabel}</span> {primary.why}</p>
          ) : null}
          {!primary.unresolved && primary.recommendation ? <p>{primary.recommendation}</p> : null}
          {byline ? <p>{byline}</p> : null}
        </div>
      ) : null}
      <details className="border-t border-dpf-border pt-2">
        <summary className="cursor-pointer py-1.5 text-dpf-caption text-dpf-muted">{COPY.technicalEvidence}</summary>
        <Surface padding="sm" rounded="md" className="mt-2 space-y-3">
          {plainChange ? (
            <HandoverDecision approval={approval} decision={decision} handover={plainChange} />
          ) : (
            <section className="space-y-3">
              {decision.kind === "unknown" ? (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[var(--dpf-text)]" role="note">
                    {decision.recordedIfAuthorized}
                  </p>
                  <p className="text-xs text-[var(--dpf-muted)]">{decision.authorization}.</p>
                </div>
              ) : null}

              <div>
                <p className="text-dpf-caption font-semibold uppercase tracking-wider text-[var(--dpf-muted)]">
                  {COPY.requestParameters}
                </p>
                <dl className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
                  {decision.kind === "exact"
                    ? decision.proposed.map((field, index) => (
                      <Fact key={`${field.label}-${index}`} label={field.label} value={field.value} wide />
                    ))
                    : null}
                  {concreteTarget ? <Fact label="Destination" value={concreteTarget} wide /> : null}
                  {decision.kind === "known" ? (
                    <Fact
                      label="Findings"
                      value={
                        decision.findings.length === 0
                          ? "None"
                          : decision.findings.map((finding) => finding.issue).join(" ")
                      }
                      wide
                    />
                  ) : null}
                  {decision.reason ? <Fact label="Reason" value={decision.reason} wide /> : null}
                  {recordedWhy ? <Fact label={COPY.whyAsked} value={recordedWhy} wide /> : null}
                  {!approval.actionable ? <Fact label={COPY.status} value={statusLabel(approval)} /> : null}
                  <Fact label="Valid until" value={validUntilLabel(approval.expiresAtIso)} />
                  <Fact label={COPY.covers} value={decision.scope} wide />
                </dl>
              </div>

              <div className="border-t border-dpf-border pt-3">
                <p className="text-dpf-caption font-semibold uppercase tracking-wider text-[var(--dpf-muted)]">
                  {COPY.auditRecord}
                </p>
                <dl className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                  <Fact label={COPY.tool} value={decision.toolName} />
                  <Fact label={COPY.assistant} value={approval.coworkerAgentId} />
                  <Fact label={COPY.request} value={approval.envelopeId} />
                  <Fact label="Accountable authorizer" value={decision.authorizerLabel} />
                  {decision.subjectId ? <Fact label="Subject" value={decision.subjectId} /> : null}
                  {decision.gate ? <Fact label="Gate" value={decision.gate} /> : null}
                  {decision.decision ? <Fact label="Decision" value={decision.decision} /> : null}
                  {approval.reviewBinding ? (
                    <>
                      <Fact label="Repository" value={approval.reviewBinding.repositoryFullName} wide />
                      <Fact label="Commit" value={approval.reviewBinding.commitSha} wide />
                      <Fact label="File" value={approval.reviewBinding.path} wide />
                      <Fact label="Blob" value={approval.reviewBinding.providerBlobId} wide />
                    </>
                  ) : null}
                </dl>
              </div>
            </section>
          )}
          {decision.completeProposedContent ? (
            <details className="border-t border-dpf-border pt-2">
              <summary className="cursor-pointer text-dpf-caption font-semibold text-dpf-accent">
                {COPY.completeContent}
              </summary>
              <pre tabIndex={0} aria-label={COPY.completeProposal} className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-dpf-md border border-dpf-border bg-dpf-surface-2 p-3 text-dpf-caption text-dpf-text">
                {decision.completeProposedContent}
              </pre>
            </details>
          ) : null}
          {builderLinks && builderLinks.length > 0 ? (
            <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-dpf-border pt-3">
              {builderLinks.map((action) => (
                <Link
                  key={`${action.label}:${action.href}`}
                  href={action.href}
                  className="text-xs font-semibold text-[var(--dpf-accent)] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dpf-accent)]"
                >
                  {action.label} →
                </Link>
              ))}
            </div>
          ) : null}
        </Surface>
        {technicalDetail}
      </details>
    </div>
  );
}

function isConcreteTarget(target: string | undefined): boolean {
  if (!target) return false;
  const trimmed = target.trim();
  return Boolean(trimmed)
    && trimmed !== "Not named in the proposal"
    && trimmed !== COPY.primary.notProvided
    && trimmed !== "Unknown: the proposal could not be loaded";
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-1 gap-x-3 gap-y-0.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:items-baseline">
      <dt className="text-dpf-caption font-semibold text-dpf-muted">
        {label}
      </dt>
      <dd className="min-w-0 break-words text-dpf-body text-dpf-text">{value}</dd>
    </div>
  );
}

function outcomeMessage(outcome: Outcome, execution: Execution | null): string {
  // Say what actually happened to the change, never "done" while nothing ran.
  if (outcome === "authorized") {
    if (execution?.status === "executed") return "Authorized and done.";
    if (execution?.status === "failed") return `Authorized, but it did not complete: ${execution.message}`;
    return `Authorized. Nothing has been written yet. ${execution?.message ?? ""}`.trim();
  }
  if (outcome === "declined") return "Declined. Nothing was changed.";
  return execution?.message ?? "This request was already settled.";
}

function statusLabel(approval: AttentionEnvelopeApproval): string {
  if (approval.expiredUnanswered) return EXPIRED.label;
  if (approval.status === "proposed") {
    return approval.actionable ? "Waiting for your decision" : "Closed: the window expired";
  }
  if (approval.status === "approved") return "Authorized, not yet run";
  if (approval.status === "executed") return "Authorized and run";
  if (approval.status === "declined") return "Declined";
  if (approval.status === "expired") return "Closed: the window expired";
  return approval.status;
}

function validUntilLabel(expiresAtIso: string | null): string {
  if (!expiresAtIso) return "No expiry recorded";
  const expiresAt = new Date(expiresAtIso);
  return Number.isNaN(expiresAt.getTime())
    ? "Invalid expiry recorded"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(expiresAt);
}

/**
 * A room handover in plain words: who takes over which room, what changes and
 * what does not. The exact call stays one click away for anyone who needs it,
 * and it is still the exact call that runs (BI-F4EB23C1).
 */
function HandoverDecision({ approval, decision, handover }: {
  approval: AttentionEnvelopeApproval;
  decision: AttentionEnvelopeApproval["decision"];
  handover: NonNullable<AttentionEnvelopeApproval["decision"]["handover"]>;
}) {
  return (
    <div className="space-y-3">
      <section>
        <h4 className="text-sm font-semibold text-[var(--dpf-text)]">{decision.headline}</h4>
        <p className="mt-2 text-dpf-caption font-semibold uppercase tracking-wider text-[var(--dpf-muted)]">{COPY.whatChanges}</p>
        <ul className="mt-1 list-disc space-y-1 ps-4 text-xs leading-relaxed text-[var(--dpf-text)]">
          {handover.changes.map((line) => <li key={line}>{line}</li>)}
        </ul>
        <p className="mt-2 text-dpf-caption font-semibold uppercase tracking-wider text-[var(--dpf-muted)]">{COPY.whatStays}</p>
        <ul className="mt-1 list-disc space-y-1 ps-4 text-xs leading-relaxed text-[var(--dpf-text)]">
          {handover.keeps.map((line) => <li key={line}>{line}</li>)}
        </ul>
        {handover.nextStep ? (
          <p className="mt-2 text-xs text-[var(--dpf-text)]">{COPY.nextStep}: {handover.nextStep}</p>
        ) : null}
      </section>
      <div className="border-t border-dpf-border pt-3">
        <p className="text-dpf-caption font-semibold uppercase tracking-wider text-[var(--dpf-muted)]">{COPY.auditRecord}</p>
        <dl className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
          <Fact label={COPY.tool} value={decision.toolName} />
          <Fact label={COPY.assistant} value={approval.coworkerAgentId} />
          <Fact label={COPY.request} value={approval.envelopeId} />
          {!approval.actionable ? <Fact label={COPY.status} value={statusLabel(approval)} /> : null}
          <Fact label={COPY.whyAsked} value={decision.whyAPerson} wide />
          <Fact label={COPY.covers} value={decision.scope} wide />
          {decision.proposed.map((field, index) => (
            <Fact key={`${field.label}-${index}`} label={field.label} value={field.value} wide />
          ))}
        </dl>
      </div>
    </div>
  );
}

function Fact({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? "min-w-0 sm:col-span-2" : "min-w-0"}>
      <dt className="text-dpf-caption font-semibold uppercase tracking-wider text-[var(--dpf-muted)]">
        {label}
      </dt>
      <dd className="mt-0.5 break-words text-xs text-[var(--dpf-text)]">{value}</dd>
    </div>
  );
}
