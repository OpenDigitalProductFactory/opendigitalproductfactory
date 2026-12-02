// Coworker-envelope source — CoworkerActionEnvelope rows in status `proposed`
// that belong to the reading user.
//
// A governed coworker whose authority decision returns `require-approval` gets a
// CoworkerActionEnvelope and its TaskRun is parked on `input-required`
// (lib/coworker/authority-approval-envelope.ts). Until BI-7CB2CCDE the inbox had
// no loader for that table at all, so the only Approve control on the page came
// from the AgentActionProposal source — a different record class entirely, whose
// button could only ever settle unrelated work. This source is the missing half.
//
// Two rules govern it:
//
//   1. Delegating-user isolation. `delegatingUserId` is the ONLY user who may
//      decide an envelope (assertCallerIsDelegate in envelope-actions.ts), so it
//      is a required query predicate here, not a post-filter. No user id, no
//      query, no items.
//   2. Only live proposals are actionable. Resolved and expired envelopes are
//      excluded from the live query AND re-checked in the pure projector, so a
//      stale render cannot present a control the state machine would refuse.
//   3. A request nobody answered does not vanish (BI-0012E6CA). Expired and
//      lapsed-proposed envelopes from the last seven days come back as a
//      non-urgent "Expired unanswered" item with "Ask again" and no decision
//      controls, until the coworker or the person raises it again.
//
// Spec: docs/superpowers/specs/2026-06-23-human-attention-surface-design.md §4.1.

import { standingRulingEligibility } from "@/lib/coworker/standing-ruling-policy";
import type { prisma } from "@dpf/db";
import type { ToolConsequence } from "@dpf/validators/gpp/tool-facts";
import type { ToolApprovalPresentation } from "@/lib/tool-approval-presentation";

import { observeEnvelopeBacklog } from "@/lib/coworker/envelope-observability";
import {
  envelopeApproveRoute,
  envelopeDeclineRoute,
  envelopeReraiseRoute,
} from "@/lib/coworker/envelope-routes";
import { EXPIRED_APPROVAL_RESURFACE_MS } from "@/lib/coworker/approval-lifetime";
import { isRecord } from "@/lib/shared/coerce";
import { SOURCE_CATALOG } from "@dpf/i18n";
import {
  coworkerEnvelopesAwaitingDecision,
  coworkerEnvelopesExpiredUnactioned,
} from "@/lib/operate/metrics";
import { immutableArtifactIdentity, parseInitiativeReviewBinding } from "@/lib/mcp-task-review-contract";
import { resolveHumanWorkroomAccess } from "@/lib/work-management/workroom-agent-access.server";

import { attentionAuthorForAgent } from "../attribution";
import {
  duplicateBacklogRequest,
  envelopeIdFromExecutionResult,
  summarizeCoworkerEnvelopeDecision,
  originalToolParameters,
} from "../coworker-envelope-decision";
import type {
  AttentionEnvelopeApproval,
  AttentionEnvelopeReviewBinding,
  AttentionItem,
  TimeToAct,
} from "../types";

type Db = typeof prisma;

/** The envelope columns this projection reads, plus the bound TaskRun's
 *  metadata. Structural so the pure projector is testable without Prisma. */
export type CoworkerEnvelopeRow = {
  id: string;
  coworkerAgentId: string;
  delegatingUserId: string;
  manifestActionId: string;
  rationale: string;
  status: string;
  taskRunId: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  /** Present on authority envelopes; ties a re-raised request to its source. */
  approvalBindingFingerprint?: string | null;
  argsJson?: unknown;
  proposedParameters?: unknown;
  /** The tool's declared consequence, resolved from the tool registry. */
  consequence?: ToolConsequence | null;
  /** Co-located registry presentation metadata, resolved from the tool registry. */
  approvalPresentation?: ToolApprovalPresentation | null;
  targetLabel?: string;
  duplicateLabel?: string;
  taskRun: { a2aMetadata: unknown } | null;
  /** The gate's recorded decision: decides whether "don't ask again" is offered. */
  authorityDecision?: { rationale: unknown } | null;
};

/** The one status that can still be decided. Every other value in the
 *  envelope state machine is either mid-flight or terminal. */
const DECIDABLE_STATUS = "proposed";
const APPROVAL_PAGE_SIZE = 25;

/** A cursor is only a position: every query still checks the reading owner. */
function approvalCursor(value: string): { createdAt: Date; id: string } {
  if (value.length > 160) throw new Error("Invalid approval cursor.");
  const [iso, id, extra] = value.split("|");
  const createdAt = new Date(iso ?? "");
  if (extra !== undefined || !id || !/^[\w-]{1,128}$/.test(id)
    || !Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== iso) {
    throw new Error("Invalid approval cursor. Open the latest requests to continue.");
  }
  return { createdAt, id };
}

export type ApprovalQueuePage = { items: AttentionItem[]; total: number; nextCursor: string | null };

/** Bounded owner-scoped traversal, independent of whether the anchor still exists. */
export async function loadCoworkerEnvelopePage(
  db: Db, delegatingUserId: string | undefined, nowMs: number = Date.now(), before?: string,
): Promise<ApprovalQueuePage> {
  if (!delegatingUserId) return { items: [], total: 0, nextCursor: null };
  const position = before === undefined ? undefined : approvalCursor(before);
  const [loaded, total] = await Promise.all([
    loadCoworkerEnvelopeItems(db, delegatingUserId, nowMs, undefined, { position }),
    db.coworkerActionEnvelope.count({ where: {
      delegatingUserId, status: DECIDABLE_STATUS,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(nowMs) } }],
    } }),
  ]);
  const live = loaded.filter(item => item.envelope?.actionable);
  const shown = live.slice(0, APPROVAL_PAGE_SIZE);
  const last = shown.at(-1);
  return {
    items: [...shown, ...loaded.filter(item => !item.envelope?.actionable)], total,
    nextCursor: live.length > APPROVAL_PAGE_SIZE && last
      ? `${last.createdAtIso}|${last.envelope!.envelopeId}` : null,
  };
}

const EXPIRED_COPY = SOURCE_CATALOG.approvals.expiredUnanswered;

/**
 * Nobody answered this request before its window closed: it is `expired`, or
 * still `proposed` past `expiresAt` because no sweep has settled it yet. A row
 * carrying a person's approval (humanApproval) or a policy authorization
 * (policyAuthority) WAS answered — an approved call that lapsed before it ran
 * is not "unanswered" and is reported through its outcome instead.
 */
export function isExpiredUnanswered(row: CoworkerEnvelopeRow, nowMs: number): boolean {
  const lapsed = row.status === "expired"
    || (row.status === DECIDABLE_STATUS && row.expiresAt !== null && row.expiresAt.getTime() <= nowMs);
  if (!lapsed) return false;
  const args = isRecord(row.argsJson) ? row.argsJson : null;
  return !(args && ("humanApproval" in args || "policyAuthority" in args));
}

/** The immutable artifact the reviewer was bound to, when the task carries one.
 *  Reuses the canonical parser rather than re-reading the shape locally. */
function reviewBindingOf(
  row: CoworkerEnvelopeRow,
): AttentionEnvelopeReviewBinding | undefined {
  const metadata = row.taskRun?.a2aMetadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const binding = parseInitiativeReviewBinding(
    (metadata as Record<string, unknown>).initiativeReviewBinding,
  );
  if (!binding) return undefined;
  const identity = immutableArtifactIdentity(binding.artifactRef);
  return {
    gate: binding.gate,
    itemId: binding.itemId,
    repositoryFullName: identity.repositoryFullName,
    commitSha: identity.version,
    path: identity.path,
    providerBlobId: identity.expectedBlobId,
  };
}

/** How close the approval window is to closing. An envelope with no expiry has
 *  no deadline to report. */
function timeToAct(expiresAt: Date | null, nowMs: number): TimeToAct {
  if (!expiresAt) return "none";
  const msLeft = expiresAt.getTime() - nowMs;
  if (msLeft <= 0) return "overdue";
  if (msLeft <= 86_400_000) return "due-today";
  return "due-soon";
}

/** Pure projection of one envelope row into an attention item. */
export function coworkerEnvelopeToAttentionItem(
  row: CoworkerEnvelopeRow,
  nowMs: number,
): AttentionItem {
  const expired = row.expiresAt !== null && row.expiresAt.getTime() <= nowMs;
  const expiredUnanswered = isExpiredUnanswered(row, nowMs);
  const reviewBinding = reviewBindingOf(row);
  const decision = summarizeCoworkerEnvelopeDecision({
    toolName: row.manifestActionId,
    proposedParameters: row.proposedParameters,
    argsJson: row.argsJson,
    reviewBinding,
    recommenderAgentId: row.coworkerAgentId,
    authorizerUserId: row.delegatingUserId,
    consequence: row.consequence ?? null,
    approvalPresentation: row.approvalPresentation ?? null,
    rationale: row.rationale,
    targetLabel: row.targetLabel,
    duplicateLabel: row.duplicateLabel,
  });
  const approval: AttentionEnvelopeApproval = {
    envelopeId: row.id,
    coworkerAgentId: row.coworkerAgentId,
    delegatingUserId: row.delegatingUserId,
    manifestActionId: row.manifestActionId,
    rationale: row.rationale,
    status: row.status,
    taskRunId: row.taskRunId,
    expiresAtIso: row.expiresAt?.toISOString() ?? null,
    actionable: row.status === DECIDABLE_STATUS && !expired,
    expiredUnanswered,
    decision,
    irreversibleAction: row.consequence === "irreversible",
    ...(reviewBinding ? { reviewBinding } : {}),
    // BI-E5631708: offered only where the server would record it.
    ...(standingRulingEligibility({ envelope: { ...row, argsJson: row.argsJson ?? null }, decisionRationale: row.authorityDecision?.rationale ?? null, onBehalf: false }).eligible
      ? { standingRulingOffered: true } : {}),
    approveHref: envelopeApproveRoute(row.id),
    declineHref: envelopeDeclineRoute(row.id),
    reraiseHref: envelopeReraiseRoute(row.id),
  };

  if (expiredUnanswered) {
    return {
      id: `coworker-envelope:${row.id}`,
      source: "coworker-envelope",
      title: `${EXPIRED_COPY.label}: ${row.manifestActionId} for ${row.coworkerAgentId}`,
      context: `${EXPIRED_COPY.context} ${row.rationale}`,
      decisionClass: { scorability: "unscorable" },
      riskClass: "read",
      triage: {
        // Nothing is waiting on it any more: the coworker was told to carry on
        // and the window is closed, so there is no deadline to report.
        timeToAct: "none",
        residueReason: "policy-approval",
        blastRadius: "the coworker work that asked for this approval",
        decideEffort: "review",
        // Asking again only puts the same request back in front of you.
        irreversible: false,
      },
      createdAtIso: row.createdAt.toISOString(),
      portfolio: "for-employees",
      // No Authorize/Decline: a lapsed request can never be decided from a
      // stale card. "Ask again" is an in-place mutation on the card, so it
      // carries no href (the generic owner layer turns hrefs into buttons).
      actions: [{ kind: "answer", label: EXPIRED_COPY.askAgain }],
      deepLink: "/workspace/inbox",
      audience: { operator: true },
      technical: {
        detectedBy: row.coworkerAgentId,
        ...(approval.reviewBinding ? { backlogItemId: approval.reviewBinding.itemId } : {}),
      },
      author: attentionAuthorForAgent(row.coworkerAgentId, { trustLevel: "propose" }),
      envelope: approval,
    } satisfies AttentionItem;
  }

  const deadline = row.expiresAt?.toISOString();
  return {
    id: `coworker-envelope:${row.id}`,
    source: "coworker-envelope",
    // Raw, for technical detail only. The owner headline comes from the copy layer.
    title: `Approve ${row.manifestActionId} for ${row.coworkerAgentId}`,
    // The coworker's own stated reason — the rationale the owner decides on.
    context: row.rationale,
    decisionClass: { scorability: "unscorable" },
    riskClass: "bounded-write",
    triage: {
      timeToAct: timeToAct(row.expiresAt, nowMs),
      ...(deadline ? { deadlineIso: deadline } : {}),
      residueReason: "policy-approval",
      blastRadius: "the coworker task waiting on this approval",
      decideEffort: "review",
      // The approved action runs for real and its receipt cannot be unrecorded.
      irreversible: true,
    },
    createdAtIso: row.createdAt.toISOString(),
    portfolio: "for-employees",
    // Deliberately link-free. The decision belongs on THIS card, through the
    // envelope endpoints; an href here would become an owner button that
    // navigates away from the only surface that can settle the envelope.
    actions: [
      { kind: "approve", label: "Authorize" },
      { kind: "reject", label: "Decline" },
    ],
    deepLink: "/workspace/inbox",
    audience: { operator: true },
    technical: {
      detectedBy: row.coworkerAgentId,
      ...(approval.reviewBinding ? { backlogItemId: approval.reviewBinding.itemId } : {}),
    },
    author: attentionAuthorForAgent(row.coworkerAgentId, { trustLevel: "propose" }),
    envelope: approval,
  };
}

/**
 * Load the reading user's live envelope proposals.
 *
 * `delegatingUserId` is required. An anonymous or unresolved caller gets an
 * empty list and no query at all — an inbox must never fall back to "every
 * user's envelopes" when it cannot name the reader.
 */
export async function loadCoworkerEnvelopeItems(
  db: Db,
  delegatingUserId: string | undefined,
  nowMs: number = Date.now(),
  envelopeId?: string,
  page?: { position?: { createdAt: Date; id: string } },
): Promise<AttentionItem[]> {
  if (!delegatingUserId) return [];
  const now = new Date(nowMs);
  const rows = await db.coworkerActionEnvelope.findMany({
    where: {
      delegatingUserId,
      ...(envelopeId ? { id: envelopeId } : {}),
      status: DECIDABLE_STATUS,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      ...(page?.position ? { AND: [{ OR: [
        { createdAt: { lt: page.position.createdAt } },
        { createdAt: page.position.createdAt, id: { lt: page.position.id } },
      ] }] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: page ? APPROVAL_PAGE_SIZE + 1 : APPROVAL_PAGE_SIZE,
    select: {
      id: true,
      coworkerAgentId: true,
      delegatingUserId: true,
      manifestActionId: true,
      rationale: true,
      status: true,
      taskRunId: true,
      expiresAt: true,
      createdAt: true,
      argsJson: true,
      taskRun: { select: { a2aMetadata: true } },
      authorityDecision: { select: { rationale: true } },
    },
  });
  const lapsed = await loadExpiredUnanswered(db, delegatingUserId, nowMs, envelopeId);
  const liveIds = new Set((rows as unknown as CoworkerEnvelopeRow[]).map((row) => row.id));
  const allRows = [
    ...(rows as unknown as CoworkerEnvelopeRow[]),
    ...lapsed.filter((row) => !liveIds.has(row.id)),
  ];
  const proposedByEnvelopeId = await loadProposedParameters(db, allRows);
  const targetLabels = await loadTargetLabels(db, allRows, proposedByEnvelopeId, delegatingUserId);
  const metadataByTool = await loadToolPresentationMetadata(
    allRows.map((row) => row.manifestActionId),
  );
  // Fire-and-forget backlog observation (BI-78D3CF1E). The query above
  // deliberately EXCLUDES expired envelopes, because an expired one is not
  // actionable — which is exactly why nothing could see them lapsing. This
  // publishes the two gauges beside it: how many are waiting on a person, and
  // how many closed unanswered. Install-wide, because the operator's question is
  // "are consent requests lapsing here", not "are mine".
  void observeEnvelopeBacklog(
    {
      countProposedWithin: (at) =>
        db.coworkerActionEnvelope.count({
          where: {
            status: DECIDABLE_STATUS,
            OR: [{ expiresAt: null }, { expiresAt: { gt: at } }],
          },
        }),
      countProposedExpired: (at) =>
        db.coworkerActionEnvelope.count({
          where: {
            status: DECIDABLE_STATUS,
            resolvedAt: null,
            expiresAt: { lte: at },
          },
        }),
    },
    {
      awaiting: coworkerEnvelopesAwaitingDecision,
      expiredUnactioned: coworkerEnvelopesExpiredUnactioned,
    },
    now,
  ).catch(() => {
    // Observability must never affect the inbox it rides on.
  });

  return Promise.all(allRows.map(async (row) => {
    const toolMeta = metadataByTool.get(row.manifestActionId);
    const proposed = proposedByEnvelopeId.get(row.id);
    return coworkerEnvelopeToAttentionItem(
      {
        ...row,
        ...(proposedByEnvelopeId.has(row.id) ? { proposedParameters: proposed } : {}),
        consequence: toolMeta?.consequence ?? null,
        approvalPresentation: await presentationFor(row, proposed, toolMeta),
        ...targetLabels.get(row.id),
      },
      nowMs,
    );
  }));
}

/**
 * BI-7BCC87BB (plan B8, AC-OVERRIDE; WWMD DI-18258852EB33): another person's
 * waiting request, opened by an admin through its exact link. The caller (the
 * inbox page) has already checked the user-management capability; this only
 * loads the one request, never a list, so the delegate-isolation rule above
 * still holds for every queue. The card it projects offers "Decide on their
 * behalf" instead of Authorize / Decline, and names the owner as the
 * accountable authorizer.
 */
export async function loadOnBehalfEnvelopeItem(
  db: Db,
  envelopeId: string,
  readerUserId: string,
  nowMs: number = Date.now(),
): Promise<AttentionItem[]> {
  const now = new Date(nowMs);
  const row = await db.coworkerActionEnvelope.findFirst({
    where: {
      id: envelopeId,
      status: DECIDABLE_STATUS,
      NOT: { delegatingUserId: readerUserId },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: {
      id: true, coworkerAgentId: true, delegatingUserId: true, manifestActionId: true, rationale: true,
      status: true, taskRunId: true, expiresAt: true, createdAt: true, argsJson: true,
      taskRun: { select: { a2aMetadata: true } },
    },
  }) as unknown as CoworkerEnvelopeRow | null;
  if (!row) return [];
  const [owner, proposed, metadata] = await Promise.all([
    db.user.findUnique({ where: { id: row.delegatingUserId }, select: { email: true } }).catch(() => null),
    loadProposedParameters(db, [row]),
    loadToolPresentationMetadata([row.manifestActionId]),
  ]);
  const ownerLabel = owner?.email ?? row.delegatingUserId;
  const targetLabels = await loadTargetLabels(db, [row], proposed, readerUserId);
  const toolMeta = metadata.get(row.manifestActionId);
  const item = coworkerEnvelopeToAttentionItem({
    ...row,
    ...(proposed.has(row.id) ? { proposedParameters: proposed.get(row.id) } : {}),
    consequence: toolMeta?.consequence ?? null,
    approvalPresentation: await presentationFor(row, proposed.get(row.id), toolMeta),
    ...targetLabels.get(row.id),
  }, nowMs);
  if (!item.envelope) return [item];
  return [{
    ...item,
    envelope: { ...item.envelope, onBehalf: { ownerLabel }, decision: { ...item.envelope.decision, authorizerLabel: ownerLabel } },
  }];
}

/** Names enrich presentation only, after the actual viewer's room policy passes. */
async function loadTargetLabels(db: Db, rows: CoworkerEnvelopeRow[], proposed: Map<string, unknown>, userId: string) {
  type Labels = Pick<CoworkerEnvelopeRow, "targetLabel" | "duplicateLabel">;
  type Ref = { envelopeId: string; kind: "room" | "item"; role: keyof Labels; value: string };
  const labels = new Map<string, Labels>();
  const refs = rows.flatMap<Ref>(row => {
    const params = originalToolParameters(proposed.get(row.id)) ?? originalToolParameters(row.argsJson);
    const duplicate = params ? duplicateBacklogRequest(row.manifestActionId, params) : null;
    if (duplicate) return [
      { envelopeId: row.id, kind: "item", role: "targetLabel", value: duplicate.canonicalId },
      { envelopeId: row.id, kind: "item", role: "duplicateLabel", value: duplicate.duplicateId },
    ];
    const roomTarget = ["record_workroom_evidence", "reassign_workroom_executor"].includes(row.manifestActionId);
    const itemTarget = ["record_execution_evidence", "record_initiative_evidence"].includes(row.manifestActionId);
    const value = roomTarget ? params?.capsuleId : itemTarget ? params?.itemId ?? reviewBindingOf(row)?.itemId : undefined;
    return typeof value === "string" && value.trim()
      ? [{ envelopeId: row.id, kind: roomTarget ? "room" : "item", role: "targetLabel", value: value.trim() }]
      : [];
  });
  if (!refs.length) return labels;
  try {
    const roomKeys = refs.filter(ref => ref.kind === "room").map(ref => ref.value);
    const itemKeys = refs.filter(ref => ref.kind === "item").map(ref => ref.value);
    // Workroom.backlogItemId intentionally supports both historical key forms.
    const identities = itemKeys.length ? await db.backlogItem.findMany({
      where: { OR: [{ id: { in: itemKeys } }, { itemId: { in: itemKeys } }] }, select: { id: true, itemId: true },
    }) : [];
    const expandedItemKeys = [...new Set([...itemKeys, ...identities.flatMap(item => [item.id, item.itemId])])];
    const rooms = await db.workroom.findMany({
      where: { OR: [{ id: { in: roomKeys } }, { capsuleId: { in: roomKeys } }, { backlogItemId: { in: expandedItemKeys } }] },
      orderBy: { updatedAt: "desc" }, take: 100,
      select: { id: true, capsuleId: true, backlogItemId: true },
    });
    const readable: typeof rooms = [];
    for (let offset = 0; offset < rooms.length; offset += 4) {
      const admitted = await Promise.all(rooms.slice(offset, offset + 4).map(async room => {
        const access = await resolveHumanWorkroomAccess({ userId, workroomId: room.id, requested: "content" }, db);
        return access.decision.level === "content" ? room : null;
      }));
      readable.push(...admitted.filter(room => room !== null));
    }
    const backlogKeys = readable.flatMap(room => room.backlogItemId ? [room.backlogItemId] : []);
    const namedRooms = readable.length ? await db.workroom.findMany({
      where: { id: { in: readable.map(room => room.id) } }, select: { id: true, title: true },
    }) : [];
    const namedItems = backlogKeys.length ? await db.backlogItem.findMany({
      where: { OR: [{ id: { in: backlogKeys } }, { itemId: { in: backlogKeys } }] }, select: { id: true, itemId: true, title: true },
    }) : [];
    for (const ref of refs) {
      const identity = identities.find(item => item.id === ref.value || item.itemId === ref.value);
      const keys = new Set([ref.value, ...(identity ? [identity.id, identity.itemId] : [])]);
      const room = readable.find(room => ref.kind === "room" ? keys.has(room.id) || keys.has(room.capsuleId) : !!room.backlogItemId && keys.has(room.backlogItemId));
      if (!room) continue;
      const item = namedItems.find(item => item.id === room.backlogItemId || item.itemId === room.backlogItemId);
      const name = (item?.title ?? namedRooms.find(named => named.id === room.id)?.title ?? "").trim();
      if (name && !/\b(?:BI|WC|AGT|TR)-[\w-]+\b/.test(name)) {
        labels.set(ref.envelopeId, { ...labels.get(ref.envelopeId), [ref.role]: name });
      }
    }
  } catch {
    // Missing enrichment never grants access or prevents the original decision.
  }
  return labels;
}

/**
 * The reader's requests that closed unanswered in the last seven days and have
 * not been asked again (BI-0012E6CA).
 *
 * A request counts as asked again when a newer envelope exists for the same
 * exact binding — the coworker re-asked, or the person pressed "Ask again"
 * (which copies the binding). The unanswered predicate is re-checked in code
 * (isExpiredUnanswered) rather than trusted from the query.
 */
async function loadExpiredUnanswered(
  db: Db,
  delegatingUserId: string,
  nowMs: number,
  envelopeId: string | undefined,
): Promise<CoworkerEnvelopeRow[]> {
  const now = new Date(nowMs);
  const candidates = await db.coworkerActionEnvelope.findMany({
    where: {
      delegatingUserId,
      ...(envelopeId ? { id: envelopeId } : {}),
      status: { in: ["expired", DECIDABLE_STATUS] },
      expiresAt: { lte: now },
      createdAt: { gte: new Date(nowMs - EXPIRED_APPROVAL_RESURFACE_MS) },
    },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: {
      id: true,
      coworkerAgentId: true,
      delegatingUserId: true,
      manifestActionId: true,
      rationale: true,
      status: true,
      taskRunId: true,
      expiresAt: true,
      createdAt: true,
      argsJson: true,
      approvalBindingFingerprint: true,
      taskRun: { select: { a2aMetadata: true } },
    },
  }) as unknown as CoworkerEnvelopeRow[];
  const unanswered = candidates.filter((row) =>
    row.delegatingUserId === delegatingUserId && isExpiredUnanswered(row, nowMs));
  const fingerprints = [...new Set(unanswered.flatMap((row) =>
    row.approvalBindingFingerprint ? [row.approvalBindingFingerprint] : []))];
  if (fingerprints.length === 0) return unanswered;

  const oldest = unanswered.reduce((min, row) => (row.createdAt < min ? row.createdAt : min), unanswered[0]!.createdAt);
  const successors = await db.coworkerActionEnvelope.findMany({
    where: {
      delegatingUserId,
      approvalBindingFingerprint: { in: fingerprints },
      createdAt: { gt: oldest },
    },
    select: { id: true, approvalBindingFingerprint: true, createdAt: true },
  }) as unknown as Array<{ id: string; approvalBindingFingerprint: string | null; createdAt: Date }>;
  return unanswered.filter((row) => !successors.some((later) =>
    later.id !== row.id
    && later.approvalBindingFingerprint === row.approvalBindingFingerprint
    && later.createdAt > row.createdAt));
}

type ProposedExecutionRow = {
  taskRunId: string | null;
  toolName: string;
  userId?: string;
  parameters: unknown;
  result: unknown;
};

/**
 * The pending call the envelope was minted for, found by the envelope id the
 * governed executor wrote into its result. Every surface writes that id, so
 * this finds external MCP envelopes (which carry no TaskRun) as well as task
 * envelopes (BI-12E5DD91). Only the delegating user's own execution of the
 * same tool is accepted.
 */
async function loadProposedParameters(
  db: Db,
  rows: CoworkerEnvelopeRow[],
): Promise<Map<string, unknown>> {
  if (rows.length === 0) return new Map();
  const executions = await db.toolExecution.findMany({
    where: {
      success: false,
      toolName: { in: [...new Set(rows.map((row) => row.manifestActionId))] },
      OR: rows.map((row) => ({ result: { path: ["data", "envelopeId"], equals: row.id } })),
    },
    orderBy: { createdAt: "desc" },
    select: { taskRunId: true, toolName: true, userId: true, parameters: true, result: true },
  }) as ProposedExecutionRow[];
  const proposed = new Map<string, unknown>();
  for (const row of rows) {
    const match = executions.find((execution) =>
      execution.toolName === row.manifestActionId
      && envelopeIdFromExecutionResult(execution.result) === row.id
      && (execution.userId === undefined || execution.userId === row.delegatingUserId)
      && (!row.taskRunId || execution.taskRunId === row.taskRunId),
    );
    if (match) proposed.set(row.id, match.parameters);
  }
  return proposed;
}

/** Declared consequence and co-located presentation metadata from the tool registry.
 *  Display only: an unavailable registry fails closed to no presentation and none declared. */
type ToolPresentationMetadata = {
  consequence: ToolConsequence | null;
  approvalPresentation: ToolApprovalPresentation | null;
  resolveApprovalPresentation?: (params: Record<string, unknown>) => Promise<ToolApprovalPresentation | null>;
};

async function loadToolPresentationMetadata(toolNames: string[]): Promise<Map<string, ToolPresentationMetadata>> {
  const wanted = new Set(toolNames);
  const out = new Map<string, ToolPresentationMetadata>();
  if (wanted.size === 0) return out;
  try {
    const { PLATFORM_TOOLS } = await import("@/lib/mcp-tools");
    for (const tool of PLATFORM_TOOLS) {
      if (wanted.has(tool.name) && (tool.consequence || tool.approvalPresentation)) {
        out.set(tool.name, {
          consequence: tool.consequence ?? null,
          approvalPresentation: tool.approvalPresentation ?? null,
          ...(tool.resolveApprovalPresentation ? { resolveApprovalPresentation: tool.resolveApprovalPresentation } : {}),
        });
      }
    }
  } catch {
    // Display-only enrichment; the card falls back to "none declared" and unverified.
  }
  return out;
}

/**
 * The presentation for one request (BI-713DF34D). A tool whose terms depend on
 * its actual target resolves them from these exact parameters; if that target
 * cannot be resolved the card shows no presentation, never the static terms.
 */
async function presentationFor(
  row: CoworkerEnvelopeRow, proposed: unknown, meta: ToolPresentationMetadata | undefined,
): Promise<ToolApprovalPresentation | null> {
  if (!meta?.resolveApprovalPresentation) return meta?.approvalPresentation ?? null;
  const params = originalToolParameters(proposed) ?? originalToolParameters(row.argsJson);
  if (!params) return null;
  try {
    return await meta.resolveApprovalPresentation(params);
  } catch {
    return null;
  }
}
