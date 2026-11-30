// The placeholder blast-radius strings live with the type: routing reads the
// same set to decide whether an item is the owner's at all (BI-79E207B9).
import { GENERIC_BLAST_RADIUS, isAiCapacityItem, isOperatorContinuityItem } from "./types";
import type { AttentionItem, AttentionSource } from "./types";

const HEADLINE: Record<AttentionSource, string> = {
  escalation: "What should happen to this build?",
  "ai-decision": "Make this business decision?",
  "paused-ai": "Help your coworker continue?",
  "scheduled-task": "Review this scheduled task?",
  "agent-proposal": "Let this coworker do more?",
  "approval-outbound": "Send this message?",
  "approval-bill": "Approve this bill?",
  "approval-expense": "Approve this expense?",
  "approval-leave": "Approve this time off?",
  "compliance-submission": "File this report?",
  "research-proposal": "Approve this research?",
  "coworker-memory": "Review what your coworker learned?",
  "ai-readiness-blocker": "How should we fix your intelligence setup?",
  "platform-health": "How should we handle this outage?",
  "agent-toolchain": "What does this computer need to update its DPF tools again?",
  "provider-credential": "Reconnect this service?",
  "contribution-setup": "Share your changes?",
  "organization-direction": "What is your organization working towards?",
  "reservation-exception": "Handle this reservation?",
  "hospitality-capacity": "Resolve this capacity issue?",
  "storefront-inquiry": "Reply to this enquiry?",
  "mailroom-item": "Acknowledge this message?",
  "business-journey": "How should we fix this for customers?",
  "compliance-source-freshness": "Renew this compliance evidence?",
  "coworker-envelope": "Authorize this coworker record?",
  "skill-proposal": "Approve this change to a coworker skill?",
  "workroom-stall": "Who should own this stuck work?",
  "workroom-rebind": "Should this room move to the newer version of its work?",
  "orphaned-approval": "Who should answer these AI approvals?",
};

const SPECIALIST: Record<AttentionSource, string> = {
  escalation: "Platform operations",
  "ai-decision": "Business operations",
  "paused-ai": "Digital workforce",
  "scheduled-task": "Digital workforce",
  "agent-proposal": "Digital workforce",
  "approval-outbound": "Marketing",
  "approval-bill": "Finance",
  "approval-expense": "Finance",
  "approval-leave": "People",
  "compliance-submission": "Compliance",
  "research-proposal": "Research",
  "coworker-memory": "Digital workforce",
  "ai-readiness-blocker": "Technology",
  "platform-health": "Platform operations",
  "agent-toolchain": "Platform operations",
  "provider-credential": "Technology",
  "contribution-setup": "Technology",
  "organization-direction": "Leadership",
  "reservation-exception": "Front of house",
  "hospitality-capacity": "Hospitality operations",
  "storefront-inquiry": "Front of house",
  "mailroom-item": "Mailroom",
  "business-journey": "Front of house",
  "compliance-source-freshness": "Legal and compliance",
  "coworker-envelope": "Digital workforce",
  "skill-proposal": "Digital workforce",
  "workroom-stall": "Digital workforce",
  "workroom-rebind": "Digital workforce",
  "orphaned-approval": "Digital workforce",
};

export function specialistFor(source: AttentionSource): string {
  return SPECIALIST[source];
}

// Approval sources whose headline already says what the decision is — they do not
// need a separate "what is happening" rationale line.
const SELF_EXPLANATORY_SOURCES = new Set<AttentionSource>([
  "approval-bill",
  "approval-expense",
  "approval-leave",
  "approval-outbound",
  "compliance-submission",
]);

/** Source context that is valuable to builders but is not safe owner copy.
 * Keep the raw `item.context` unchanged for `technicalFields()` and replace only
 * the collapsed situation line. This is the progressive-disclosure boundary:
 * translation here, complete source record one click down. */
const OWNER_SAFE_SITUATION: Partial<Record<AttentionSource, string>> = {
  "coworker-memory": "A coworker saved a new note from completed work.",
};

/** The plain "what the coworker was doing and why it stalled" line. Surfaced from
 *  the item's own context one-liner for sources whose headline is generic
 *  (blocked/paused/proposal); undefined for self-explanatory approvals. This is
 *  the rationale the owner needs to decide — it was previously discarded. */
export function situationFor(item: AttentionItem): string | undefined {
  if (SELF_EXPLANATORY_SOURCES.has(item.source)) return undefined;
  if (item.source === "coworker-envelope" && item.envelope?.decision) {
    return item.envelope.decision.recordedIfAuthorized;
  }
  const translated = OWNER_SAFE_SITUATION[item.source];
  if (translated) return translated;
  const context = (item.context ?? "").trim();
  return context.length > 0 ? context : undefined;
}

export function headlineFor(item: AttentionItem): string {
  if (
    item.source === "escalation" &&
    /(?:upgrade[- ]to[- ]gpu|speechtotext|voice typing)/i.test(item.title)
  ) {
    return "Turn on faster voice typing?";
  }
  if (item.source === "agent-proposal" && !/proactiv/i.test(item.title)) {
    return "Approve this coworker action?";
  }
  // This source owns multiple different tasks, not one decision headline.
  if (item.source === "contribution-setup" && item.title) return item.title;
  if (item.source === "coworker-envelope" && item.envelope?.decision) {
    return item.envelope.decision.headline;
  }
  // The AI-capacity watch writes a plain title naming the provider and, for a
  // usage limit, its reset; the generic outage headline hid both (BI-ACE041FE).
  // The continuity and work-sync watches name the window or the peer the same way.
  if ((isAiCapacityItem(item) || isOperatorContinuityItem(item)) && item.title) {
    return item.title;
  }
  return HEADLINE[item.source];
}

export function whyItMattersFor(item: AttentionItem): string {
  switch (item.source) {
    case "approval-bill":
      return "Paying the right bills on time keeps your business supplied and avoids late fees.";
    case "approval-expense":
      return "This pays back a team member and keeps your business records accurate.";
    case "approval-leave":
      return "A team member is waiting to plan their time off, and the team's cover depends on it.";
    case "approval-outbound":
      return "Customers may see this message as soon as you approve it.";
    case "compliance-submission":
      return "This report helps your business meet an external filing duty.";
    case "paused-ai":
    case "ai-decision":
    case "agent-proposal":
    case "coworker-envelope":
      return "Your team cannot finish this work without a choice from you.";
    case "research-proposal":
      return "This research may improve how your team serves customers.";
    case "coworker-memory":
      return "Your digital team is accumulating working memory from completed work.";
    case "reservation-exception":
      return "A guest booked through your storefront and is waiting to hear back.";
    case "hospitality-capacity":
      return "This capacity issue can prevent a reservation, event, production order, or delivery from being fulfilled.";
    default:
      return "This technical issue matters only if it changes customer or business work.";
  }
}

export function consequenceFor(item: AttentionItem): string {
  if (item.source === "skill-proposal") {
    return "If you do nothing, the proposed change stays pending and coworkers keep using the current skill.";
  }
  if (item.source === "reservation-exception") {
    return "If you do nothing, the guest is left without a confirmed reservation.";
  }
  if (item.source === "hospitality-capacity") {
    return "If you do nothing, the affected hospitality demand or resource stays unresolved.";
  }
  const blastRadius = item.triage.blastRadius;
  if (
    blastRadius &&
    !looksLikeInternalId(blastRadius) &&
    !GENERIC_BLAST_RADIUS.has(blastRadius.trim().toLowerCase())
  ) {
    return `If you do nothing, ${lowerFirst(blastRadius)} stays blocked.`;
  }
  switch (item.source) {
    case "approval-bill":
      return "If you do nothing, the bill may become late and the supplier may follow up.";
    case "approval-expense":
      return "If you do nothing, the claim stays unpaid.";
    case "approval-leave":
      return "If you do nothing, the request stays pending and the team member cannot plan around it.";
    case "approval-outbound":
      return "If you do nothing, the message stays private and is not sent.";
    case "compliance-submission":
      return "If you do nothing, the report stays unfiled and may miss its due date.";
    case "research-proposal":
      return "If you do nothing, the research waits for the weekly review.";
    case "coworker-memory":
      return "If you do nothing, the note remains available to that coworker and can be reviewed later.";
    case "paused-ai":
    case "ai-decision":
    case "agent-proposal":
      return "If you do nothing, your coworker stays stuck here and the work behind it waits.";
    case "coworker-envelope":
      if (item.envelope?.decision) {
        return `If you do nothing, ${item.envelope.decision.ifYouDoNothing}`;
      }
      return "If you do nothing, the window closes and the record is not written.";
    default:
      return "If you do nothing, this work stays paused while your digital team keeps it safe.";
  }
}

export function recommendationFor(item: AttentionItem): string {
  switch (item.source) {
    case "approval-bill":
    case "approval-expense":
      return "review the amount and recipient, then approve it if both are right.";
    case "approval-outbound":
      return "read the customer-facing copy once, then send it if it sounds like your business.";
    case "compliance-submission":
      return "check the recipient and due date before filing.";
    case "approval-leave":
      return "open the time-off page, read the advisor's recommendation if there is one, then approve or deny.";
    case "agent-proposal":
      return "accept only the stated boundary; this does not give the coworker new authority.";
    case "coworker-envelope":
      return item.envelope?.decision.recommendation
        ?? "this action needs a person to record it";
    case "research-proposal":
      return "keep this in the weekly review unless it affects a decision due sooner.";
    case "coworker-memory":
      return "scan it in the digest and open the memory page only if it looks stale, too broad, or unsafe.";
    case "reservation-exception":
      return "check the date, time, and party size, then confirm the table or offer another time.";
    case "hospitality-capacity":
      return "review the affected period, demand, and resource status, then restore supply or move the demand.";
    default:
      return "keep this with the specialist unless it forces a business choice from you.";
  }
}

function looksLikeInternalId(value: string): boolean {
  return /^(?:BI|FB|PIR|DI|TR)-[A-Z0-9-]+$/i.test(value.trim());
}

function lowerFirst(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1);
}
