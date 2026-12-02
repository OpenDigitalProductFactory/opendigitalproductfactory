import { isRecord } from "@/lib/shared/coerce";
import { isTerminalCapsuleStatus } from "../work-capsules/work-capsule-branch-identity";
import { decodeWorkCaseKey } from "./case-key";
import type { WorkCasePolicyDecision } from "./policy-envelope";

export const PERSON_WAIT_ACTIONS = ["needs-input", "needs-auth", "resume"] as const;
export type PersonWaitAction = typeof PERSON_WAIT_ACTIONS[number];
export const PERSON_WAIT_MESSAGE_TYPE = "workroom-person-wait";
export const PERSON_WAIT_SCREEN = "workspace-workroom";

export type AnchorSnapshot = {
  status: string; assignedToType: string | null; assignedToUserId: string | null;
  assignedToAgentId: string | null; dueAt: string | null;
};

function isoInstant(value: unknown): string | null {
  if (typeof value !== "string"
      || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const timestamp = new Date(value);
  const localDay = new Date(value.slice(0, 10) + "T00:00:00.000Z");
  if (!Number.isFinite(+timestamp) || !Number.isFinite(+localDay)
      || localDay.toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  return timestamp.toISOString();
}
const nullableString = (value: unknown): value is string | null => typeof value === "string" || value === null;
const nonblank = (value: unknown) => typeof value === "string" ? value.trim() || null : null;

function readSnapshot(value: unknown): AnchorSnapshot | null {
  if (!isRecord(value)) return null;
  const { status, assignedToType, assignedToUserId, assignedToAgentId, dueAt } = value;
  if (typeof status !== "string" || !nullableString(assignedToType)
      || !nullableString(assignedToUserId) || !nullableString(assignedToAgentId)
      || (dueAt !== null && (typeof dueAt !== "string" || isoInstant(dueAt) !== dueAt))) return null;
  return { status, assignedToType, assignedToUserId, assignedToAgentId, dueAt };
}

export function parsePersonWaitReceipt(payload: unknown) {
  if (!isRecord(payload) || payload.kind !== "work-room-lifecycle-receipt" || payload.version !== 1
      || payload.status !== "valid" || payload.enforcementMode !== "governed-action"
      || typeof payload.capsuleId !== "string" || !payload.capsuleId) return null;
  const operation = PERSON_WAIT_ACTIONS.find(action => action === payload.operation);
  const prior = readSnapshot(payload.prior);
  const written = readSnapshot(payload.written);
  return operation && prior && written ? { operation, prior, written, capsuleId: payload.capsuleId } : null;
}

export function workroomCaseRouteId(route: string): string | null {
  const path = route.split(/[?#]/, 1)[0]!;
  const segment = /^\/workspace\/cases\/([^/]+)\/?$/.exec(path)?.[1];
  if (!segment) return null;
  try {
    const key = decodeWorkCaseKey(segment);
    return key?.sourceType === "work-capsule" && /^WC-[a-z0-9-]+$/i.test(key.sourceId) ? key.sourceId : null;
  } catch { return null; }
}

type WaitAssignee = { userId: string; agentId?: never } | { userId?: never; agentId: string };
export type PersonWaitRequest = { action: "resume" }
  | { action: Exclude<PersonWaitAction, "resume">; assignee: WaitAssignee; dueAt: string | null; decisionInteractionId: string | null };

export type PersonWaitRefusal =
  | "invalid-assignee" | "invalid-due-at" | "invalid-person-wait-args" | "policy-denied"
  | "anchor-unavailable" | "anchor-terminal" | "anchor-changed-since-hold"
  | "unattributed-anchor-wait" | "hold-owned-by-other-room" | "no-active-hold"
  | "invalid-hold-receipt" | "assignment-would-grant-access" | "envelope-not-approved" | "envelope-context-mismatch";

export class PersonWaitError extends Error {
  constructor(readonly code: PersonWaitRefusal, message: string) { super(message); }
}

export function parsePersonWaitRequest(action: PersonWaitAction, args: unknown): PersonWaitRequest {
  if (!isRecord(args)) throw new PersonWaitError("invalid-person-wait-args", "Workroom action arguments must be an object.");
  if (action === "resume") {
    if (Object.keys(args).length) {
      throw new PersonWaitError("invalid-person-wait-args", "Resume restores the receipt and takes no assignee, due date or decision argument.");
    }
    return { action };
  }
  if (Object.keys(args).some(key => !["assignedToUserId", "assignedToAgentId", "dueAt", "decisionInteractionId"].includes(key))) {
    throw new PersonWaitError("invalid-person-wait-args", "Only an assignee, due date and (for needs-auth) decision interaction are accepted.");
  }
  const userId = nonblank(args.assignedToUserId);
  const agentId = nonblank(args.assignedToAgentId);
  if (Boolean(userId) === Boolean(agentId) || (args.assignedToUserId !== undefined && !userId)
      || (args.assignedToAgentId !== undefined && !agentId)) {
    throw new PersonWaitError("invalid-assignee", "Set a wait with exactly one active User or Agent ID.");
  }
  const decisionInteractionId = nonblank(args.decisionInteractionId);
  if (args.decisionInteractionId !== undefined && (action !== "needs-auth" || !decisionInteractionId)) {
    throw new PersonWaitError("invalid-person-wait-args", "Only needs-auth takes a valid decision interaction locator.");
  }
  const dueAt = args.dueAt == null ? null : isoInstant(args.dueAt);
  if (args.dueAt != null && !dueAt) {
    throw new PersonWaitError("invalid-due-at", "dueAt must be an ISO-8601 timestamp with a timezone.");
  }
  return { action, assignee: userId ? { userId } : { agentId: agentId! }, dueAt, decisionInteractionId };
}

const isWaiting = (status: string) => status === "awaiting-input" || status === "awaiting-approval";
export const sameAnchorSnapshot = (left: AnchorSnapshot, right: AnchorSnapshot) =>
  left.status === right.status && left.assignedToType === right.assignedToType
  && left.assignedToUserId === right.assignedToUserId && left.assignedToAgentId === right.assignedToAgentId
  && left.dueAt === right.dueAt;
export const isTerminalAnchor = (status: string) => status === "completed" || status === "cancelled";
export const ownerRoomBlocks = (room: { status: string; archivedAt: Date | null } | null) =>
  room !== null && !room.archivedAt && !isTerminalCapsuleStatus(room.status);

export type PersonWaitReceipt = {
  kind: "work-room-lifecycle-receipt"; version: 1; status: "valid"; operation: PersonWaitAction;
  capsuleId: string; reason: string; envelopeId: string;
  actor: { userId: string; agentId: string };
  prior: AnchorSnapshot; written: AnchorSnapshot;
  assignee: { userId: string | null; agentId: string | null }; dueAt: string | null;
  previousReceipt: { capsuleId: string; receiptId: string } | null;
  decisionInteractionId: string | null;
  enforcementMode: "governed-action"; receiptKind: string; policyRefs: string[];
};

export interface PersonWaitStore {
  /** Called only inside the transaction and after acquiring the anchor row lock. */
  anchor: AnchorSnapshot;
  latestReceipt(): Promise<{ id: string; payload: unknown } | null>;
  ownerRoom(capsuleId: string): Promise<{ status: string; archivedAt: Date | null } | null>;
  activeAssignee(requested: WaitAssignee): Promise<{ userId: string | null; agentId: string | null } | null>;
  independentlyAdmitted(type: "user" | "agent", id: string): Promise<boolean>;
  policy(request: PersonWaitRequest): Promise<WorkCasePolicyDecision>;
  write(receipt: PersonWaitReceipt): Promise<{ receiptId: string; anchor: AnchorSnapshot }>;
}

async function preservesAssignmentAuthority(
  from: AnchorSnapshot, to: AnchorSnapshot, admitted: PersonWaitStore["independentlyAdmitted"],
) {
  // Legacy case admission grants access from assignment, and treats a null
  // User assignment as open content. A wait must not change those rights.
  if (from.assignedToUserId && !to.assignedToUserId) return false;
  if (to.assignedToUserId && to.assignedToUserId !== from.assignedToUserId && !await admitted("user", to.assignedToUserId)) return false;
  if (to.assignedToAgentId && to.assignedToAgentId !== from.assignedToAgentId && !await admitted("agent", to.assignedToAgentId)) return false;
  return true;
}

export async function applyPersonWait(input: {
  request: PersonWaitRequest; capsuleId: string; reason: string; envelopeId: string;
  actor: { userId: string; agentId: string }; store: PersonWaitStore;
}) {
  const { request, capsuleId, reason, envelopeId, actor, store } = input;
  const anchor = store.anchor;
  if (isTerminalAnchor(anchor.status)) throw new PersonWaitError("anchor-terminal", "The anchor is complete or cancelled.");

  const policy = await store.policy(request);
  if (!policy.ok || policy.enforcementMode !== "governed-action") {
    throw new PersonWaitError("policy-denied", policy.ok ? "The policy does not permit a governed write." : policy.message);
  }

  const latest = await store.latestReceipt();
  const previous = latest ? parsePersonWaitReceipt(latest.payload) : null;
  if (latest && !previous) throw new PersonWaitError("invalid-hold-receipt", "The latest person-wait receipt is invalid.");
  const hold = previous?.operation !== "resume" ? previous : null;
  if (!hold && isWaiting(anchor.status)) {
    throw new PersonWaitError("unattributed-anchor-wait", "The anchor is waiting without a current person-wait receipt.");
  }
  if (hold) {
    if (hold.capsuleId !== capsuleId) {
      const owner = await store.ownerRoom(hold.capsuleId);
      if (!owner || ownerRoomBlocks(owner)) {
        throw new PersonWaitError("hold-owned-by-other-room", `The hold belongs to ${hold.capsuleId}.`);
      }
    }
    if (isWaiting(hold.prior.status) || isTerminalAnchor(hold.prior.status) || !isWaiting(hold.written.status)) {
      throw new PersonWaitError("invalid-hold-receipt", "The hold cannot restore a waiting or terminal state.");
    }
    if (!sameAnchorSnapshot(hold.written, anchor)) {
      throw new PersonWaitError("anchor-changed-since-hold", "The anchor changed since the hold was recorded.");
    }
  }
  if (request.action === "resume" && !hold) throw new PersonWaitError("no-active-hold", "There is no person wait to resume.");

  const prior = hold?.prior ?? anchor;
  let written = prior;
  if (request.action !== "resume") {
    const assignee = await store.activeAssignee(request.assignee);
    if (!assignee || Boolean(assignee.userId) === Boolean(assignee.agentId)) {
      throw new PersonWaitError("invalid-assignee", "The assignee does not resolve to exactly one active User or Agent.");
    }
    written = {
      status: request.action === "needs-auth" ? "awaiting-approval" : "awaiting-input",
      assignedToType: assignee.userId ? "human" : "ai-agent",
      assignedToUserId: assignee.userId, assignedToAgentId: assignee.agentId, dueAt: request.dueAt,
    };
  }
  const safe = await preservesAssignmentAuthority(anchor, written, store.independentlyAdmitted);
  if (request.action === "resume" && !safe) {
    throw new PersonWaitError("anchor-changed-since-hold", "Restoring the prior assignment would grant or widen case access.");
  }
  if (request.action !== "resume" && (!safe || !await preservesAssignmentAuthority(written, prior, store.independentlyAdmitted))) {
    throw new PersonWaitError("assignment-would-grant-access", "The hold or its eventual restoration would grant or widen case access.");
  }
  const waitedOn = request.action === "resume" ? hold!.written : written;
  return store.write({
    kind: "work-room-lifecycle-receipt", version: 1, status: "valid", operation: request.action,
    capsuleId, reason, envelopeId, actor, prior, written,
    assignee: { userId: waitedOn.assignedToUserId, agentId: waitedOn.assignedToAgentId }, dueAt: waitedOn.dueAt,
    previousReceipt: hold && latest ? { capsuleId: hold.capsuleId, receiptId: latest.id } : null,
    decisionInteractionId: request.action === "resume" ? null : request.decisionInteractionId,
    enforcementMode: policy.enforcementMode, receiptKind: policy.requiredReceiptKind,
    policyRefs: ["work-case-policy-envelope", "exact-workroom-action-access", "approved-screen-envelope"],
  });
}
