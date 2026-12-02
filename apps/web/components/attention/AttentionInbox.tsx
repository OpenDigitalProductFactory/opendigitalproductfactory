// Full owner attention queue on /workspace/inbox. The same owner projection and
// decision cards power the workspace preview, so counts and language cannot drift.

import { namedCustodianHeadlines, type OwnerAttentionProjection } from "@/lib/attention/owner-projection";
import type { AttentionSource } from "@/lib/attention/types";
import type { WeeklyDigestDisposition } from "@/lib/attention/weekly-digest-preferences";
import { OWNER_DECISION_PREVIEW, OwnerDecisionCards } from "./OwnerDecisionCards";
import {
  DigitalTeamHandlingStrip,
  OwnerAllCaughtUp,
  OwnerAttentionCount,
} from "./OwnerAttentionStatus";
import { WeeklyDigestPanel } from "./WeeklyDigestPanel";
import Link from "next/link";

export function AttentionInbox({
  projection,
  failedSources,
  nowMs = Date.now(),
  digestDisposition = null,
  focusItemId,
  approvalQueue,
  approvalCopy,
}: {
  projection: OwnerAttentionProjection;
  failedSources: AttentionSource[];
  nowMs?: number;
  digestDisposition?: WeeklyDigestDisposition | null;
  /** The card an approval deep link asked for (BI-0012E6CA). */
  focusItemId?: string;
  approvalQueue?: { total: number; shown: number; nextCursor: string | null; browsingOlder: boolean } | null;
  approvalCopy?: { displayedCount: string; summary: string; explanation: string; latest: string; older: string; unavailable: string };
}) {
  // BI-713DF34D: a deep link answers one request. That card leads the page,
  // ahead of the queue counts and every other card; the rest follows it.
  const lead = focusItemId ? projection.needsYouNow.find((entry) => entry.item.id === focusItemId) : undefined;
  const others = lead ? projection.needsYouNow.filter((entry) => entry !== lead) : projection.needsYouNow;
  return (
    <div className="space-y-4">
      {lead ? <OwnerDecisionCards entries={[lead]} focusItemId={lead.item.id} /> : null}
      {failedSources.length > 0 ? (
        <p className="rounded-md border border-[var(--dpf-warning)] bg-[var(--dpf-surface-2)] px-4 py-3 text-xs text-[var(--dpf-muted)]">
          Some decision sources could not be checked. Everything available is shown.
        </p>
      ) : null}

      <div>
        <OwnerAttentionCount count={projection.count} label={approvalCopy?.displayedCount} />
        {approvalQueue && approvalCopy ? (
          <div className="mt-2 space-y-2 text-sm text-[var(--dpf-text)]">
            <p>{approvalCopy.summary}</p>
            <p className="text-xs text-[var(--dpf-muted)]">{approvalCopy.explanation}</p>
            <div className="flex gap-4 text-[var(--dpf-accent)]">
              {approvalQueue.browsingOlder ? <Link href="/workspace/inbox">{approvalCopy.latest}</Link> : null}
              {approvalQueue.nextCursor ? <Link href={`/workspace/inbox?approvalsBefore=${encodeURIComponent(approvalQueue.nextCursor)}`}>{approvalCopy.older}</Link> : null}
            </div>
          </div>
        ) : approvalQueue === null && approvalCopy ? <p className="mt-2 text-sm text-[var(--dpf-warning)]">{approvalCopy.unavailable} <Link href="/workspace/inbox" className="underline">{approvalCopy.latest}</Link></p> : null}
        {projection.count === 0 && failedSources.length === 0 && !(approvalQueue && approvalQueue.total > 0) ? (
          <div className="mt-2">
            <OwnerAllCaughtUp
              handlingCount={projection.custodian.length}
              examples={projection.custodian.slice(0, 3).map((entry) => entry.card.headline)}
            />
          </div>
        ) : null}
      </div>

      {/* The lead takes one of the arrival slots, so the page shows no more cards than it does without a link. */}
      {projection.count > 0 && others.length > 0 ? (
        <OwnerDecisionCards
          entries={others}
          focusItemId={lead ? undefined : focusItemId}
          previewCount={lead ? OWNER_DECISION_PREVIEW - 1 : OWNER_DECISION_PREVIEW}
        />
      ) : null}

      <DigitalTeamHandlingStrip
        custodianCount={projection.count === 0 ? 0 : projection.custodian.length}
        digestCount={digestDisposition ? 0 : projection.weeklyDigest.length}
        named={namedCustodianHeadlines(projection)}
      />

      <WeeklyDigestPanel
        entries={projection.weeklyDigest}
        nowMs={nowMs}
        initialDisposition={digestDisposition}
      />
    </div>
  );
}
