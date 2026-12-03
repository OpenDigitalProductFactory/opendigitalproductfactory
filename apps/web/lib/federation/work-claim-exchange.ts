// BI-30EDDB7F — one claim, at the item's home (spec 2026-10-27 §5, DI-B6FFCCFBB541).
//
// Every backlog item has a home: the installation that created it, and the only
// one that may write it (work-sync.ts). The claim follows the same rule. When a
// paired installation wants to work an item homed elsewhere it asks the home,
// over the existing help-offer response; the home runs its ordinary claim check
// and either records a Workroom claim whose executor is the requester, or
// refuses and names the holder. Nothing about who is working on what is kept
// anywhere else, so two installs can never both hold the item.
//
// The requester keeps a local Workroom to do the work in. Until the home has
// answered, that Workroom is marked unconfirmed and the request waits in the
// federation outbox, which holds while the peer is unreachable (§5.3).

import { createHmac } from "node:crypto";

import {
  computeDemandResponseDigest,
  workClaimEnvelopeId,
  type DemandResponseV1,
  type WorkClaimAction,
  type WorkClaimReleaseReason,
} from "@dpf/db/federated-demand-contract";
import {
  hasFederatedWorkOriginMarker,
  parseFederatedWorkOriginMarker,
  type FederatedWorkClaimHolderV1,
} from "@dpf/db/federated-work-contract";

import { lockBacklogItemForClaim } from "@/lib/work-capsules/backlog-workroom-ownership";
import { readSettledMergedPr } from "@/lib/work-capsules/exact-merged-pr-scope";

import type { FederationIdentity } from "./demand-identity";
import { scheduleFederationDeliveryJob, type FederationDeliveryQueueDb } from "./delivery-queue";
import { bindPeerInstallationIdentity } from "./peer-installation-identity";
import { claimHolderOf, federatedPeerExecutorRef, federatedPeerWorktreePath, isLapsedPeerClaim } from "./work-claim-ref";

/** The record a claim request travels as in the outbox. */
export const WORK_CLAIM_RECORD_TYPE = "demand-response" as const;

/**
 * How long a claim held for a peer lasts without a renewal. The requester
 * renews it on the federation cadence; one it stops renewing is released seven
 * days after the last renewal (spec §5.2 "Takeover"): this lease plus the
 * standard one-day resume grace every leased Workroom already has
 * (WORK_CAPSULE_PAUSE_GRACE_MS).
 */
export const FEDERATED_CLAIM_LEASE_MS = 6 * 24 * 60 * 60 * 1000;

/** The requester renews at most this often, so a renewal never floods the link. */
export const FEDERATED_CLAIM_RENEW_EVERY_MS = 60 * 60 * 1000;

const TERMINAL_WORKROOM_STATUSES = ["complete", "abandoned", "archived"] as const;

// ─── Decisions ──────────────────────────────────────────────────────────────

export type WorkClaimDecision =
  | { decision: "granted"; homeWorkroomId: string; leaseExpiresAt: string; claimGeneration?: string }
  | { decision: "renewed"; homeWorkroomId: string; leaseExpiresAt: string; claimGeneration?: string }
  | { decision: "released"; requestId: string; claimGeneration: string }
  | {
      decision: "refused";
      reason: "held-elsewhere" | "not-home" | "link-not-eligible" | "not-claimable" | "stale-request";
      holder: FederatedWorkClaimHolderV1 | null;
      message: string;
    };

export function isWorkClaimDecision(value: unknown): value is WorkClaimDecision {
  if (!value || typeof value !== "object") return false;
  const reply = value as Record<string, unknown>;
  if (reply.decision === "released") return typeof reply.requestId === "string" && reply.requestId.length > 0
    && typeof reply.claimGeneration === "string" && reply.claimGeneration.length > 0;
  return reply.decision === "granted" || reply.decision === "renewed" || reply.decision === "refused";
}

// ─── Home side ──────────────────────────────────────────────────────────────

type HomeRoom = {
  id?: string;
  capsuleId: string;
  backlogItemId: string | null;
  status: string;
  executorKind: string | null;
  executorRef: string | null;
  repositoryFullName: string | null;
  headBranch: string | null;
  leaseExpiresAt: Date | null;
  workspaceState?: unknown;
  updatedAt?: Date;
};

export interface WorkClaimHomeDb {
  $queryRaw?(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  federationLink: {
    findUnique(args: unknown): Promise<{
      linkId: string; role: string; linkState: string; revokedAt: Date | null; quarantinedAt: Date | null;
      peerInstallationId: string | null;
    } | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  backlogItem: {
    findFirst(args: unknown): Promise<{ id: string; itemId: string; body: string | null } | null>;
  };
  workroom: {
    findFirst(args: unknown): Promise<HomeRoom | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  workroomActivity: { create(args: unknown): Promise<unknown> };
}

/** Claim the item for the peer through the install's ordinary claim path. */
export type ClaimForPeer = (input: {
  itemId: string;
  repositoryFullName: string;
  headBranch: string;
  worktreePath: string;
  executorRef: string;
  linkId: string;
}) => Promise<
  | { claimed: true; capsuleId: string }
  | { claimed: false; holders: Array<Pick<HomeRoom, "capsuleId" | "executorKind" | "executorRef" | "leaseExpiresAt">> }
  /** The ordinary claim path refused for another reason (repository, branch,
   *  readiness). That is a decision too: the requester is told, not retried. */
  | { claimed: false; holders?: undefined; refusedReason: string }
>;

/** What the home keeps on the Workroom it holds for a peer: which link asked
 *  and when the newest request it applied was made, so an older request
 *  replayed later can never undo a newer one. */
type PeerClaimRecord = { linkId: string; lastRequestAt: string; claimGeneration?: string; releaseRequestId?: string };

function readPeerClaimRecord(workspaceState: unknown): PeerClaimRecord | null {
  if (!workspaceState || typeof workspaceState !== "object") return null;
  const value = (workspaceState as { federatedPeerClaim?: unknown }).federatedPeerClaim;
  if (!value || typeof value !== "object") return null;
  const { linkId, lastRequestAt, claimGeneration, releaseRequestId } = value as Partial<PeerClaimRecord>;
  if (typeof linkId !== "string" || typeof lastRequestAt !== "string") return null;
  return {
    linkId, lastRequestAt,
    ...(typeof claimGeneration === "string" && claimGeneration ? { claimGeneration } : {}),
    ...(typeof releaseRequestId === "string" && releaseRequestId ? { releaseRequestId } : {}),
  };
}

function withPeerClaimRecord(workspaceState: unknown, record: PeerClaimRecord): Record<string, unknown> {
  const base = workspaceState && typeof workspaceState === "object" ? (workspaceState as Record<string, unknown>) : {};
  return { ...base, federatedPeerClaim: record };
}

function refusal(
  reason: Extract<WorkClaimDecision, { decision: "refused" }>["reason"],
  message: string,
  holder: FederatedWorkClaimHolderV1 | null = null,
): WorkClaimDecision {
  return { decision: "refused", reason, holder, message };
}

/**
 * The home's answer to a claim request. Accepted only over a trusted
 * same-organization link, and only for an item this install owns: a mirror
 * here is someone else's record, and its claim is theirs to decide.
 */
export async function handleIncomingWorkClaimRequest(
  db: WorkClaimHomeDb,
  linkId: string,
  response: DemandResponseV1,
  options: { selfInstallationId: string; claimForPeer: ClaimForPeer; now?: Date },
): Promise<WorkClaimDecision> {
  return decideWorkClaimAtHome(db, linkId, response, options);
}

async function decideWorkClaimAtHome(
  db: WorkClaimHomeDb, linkId: string, response: DemandResponseV1,
  options: { selfInstallationId: string; claimForPeer: ClaimForPeer; now?: Date },
  rereadOnReleaseRace = true,
): Promise<WorkClaimDecision> {
  const now = options.now ?? new Date();
  const request = response.workClaim;
  if (!request) return refusal("not-home", "The request names no item to claim.");
  const link = await db.federationLink.findUnique({ where: { linkId } });
  if (!link || link.role !== "same-org-peer" || link.linkState !== "trusted" || link.revokedAt || link.quarantinedAt) {
    return refusal("link-not-eligible", "Claims are taken only over a trusted connection between installations of the same organization.");
  }
  // The link authenticates one installation. A request may only speak for
  // that installation, so no peer can renew or release another's claim. The
  // link's installation is pinned on first use, as channel demand does.
  if (link.peerInstallationId !== request.requesterInstallationId) {
    if (link.peerInstallationId) {
      return refusal("link-not-eligible", "The request names a different installation than the connection it arrived on.");
    }
    try {
      await bindPeerInstallationIdentity(db, linkId, request.requesterInstallationId);
    } catch {
      return refusal("link-not-eligible", "The request names a different installation than the connection it arrived on.");
    }
  }
  const item = await db.backlogItem.findFirst({
    where: { itemId: request.itemId },
    select: { id: true, itemId: true, body: true },
  });
  if (!item || hasFederatedWorkOriginMarker(item.body)) {
    return refusal("not-home", `${request.itemId} does not live on this installation, so its claim is not decided here.`);
  }

  // The server supplies one transaction. Use the same item lock as local
  // admission so generation registration and the normal claim agree.
  await lockBacklogItemForClaim(db, item.id);
  const executorRef = federatedPeerExecutorRef.format({
    installationId: request.requesterInstallationId,
    workroomId: request.requesterWorkroomId,
  });
  const peerWorkroom = {
    backlogItemId: { in: [item.itemId, item.id] },
    executorKind: "federated-peer",
    executorRef,
  };
  const held = await db.workroom.findFirst({
    where: { ...peerWorkroom, archivedAt: null, status: { notIn: [...TERMINAL_WORKROOM_STATUSES] } },
    select: {
      id: true, capsuleId: true, backlogItemId: true, status: true, executorKind: true, executorRef: true,
      repositoryFullName: true, headBranch: true, leaseExpiresAt: true, workspaceState: true, updatedAt: true,
    },
  });

  const applied = held ? readPeerClaimRecord(held.workspaceState) : null;
  if (applied && (applied.linkId !== linkId
    || (request.action !== "release" && Date.parse(response.createdAt) < Date.parse(applied.lastRequestAt)))) {
    return refusal("stale-request", "A newer request or another link already owns this Workroom claim.");
  }
  const claimGeneration = request.claimGeneration;
  const record: PeerClaimRecord = { linkId, lastRequestAt: response.createdAt, ...(claimGeneration ? { claimGeneration } : {}) };

  if (request.action === "release") {
    if (!claimGeneration) return refusal("stale-request", "The release names no exact claim generation.");
    const released = { decision: "released", requestId: response.responseId, claimGeneration } as const;
    if (!held) {
      const proof = (await findTerminalPeerClaim(db, peerWorkroom, linkId, claimGeneration, response.responseId))?.record;
      return proof?.releaseRequestId === response.responseId && proof.claimGeneration === claimGeneration && proof.linkId === linkId
        ? released
        : refusal("stale-request", "No held claim or exact release receipt matches this request.");
    }
    if (applied?.claimGeneration !== claimGeneration) {
      return refusal("stale-request", "The release does not match the currently held claim generation.");
    }
    const settledRecord = { ...record, releaseRequestId: response.responseId,
      lastRequestAt: Date.parse(response.createdAt) < Date.parse(applied.lastRequestAt) ? applied.lastRequestAt : response.createdAt };
    const { count } = await db.workroom.updateMany({
      where: heldClaimWhere(held),
      data: {
        status: request.releaseReason === "finished" ? "archived" : "abandoned",
        leaseExpiresAt: now,
        lastSyncedAt: now,
        workspaceState: withPeerClaimRecord(held.workspaceState, settledRecord),
      },
    });
    if (count !== 1) {
      // A concurrent renewal of this generation may have changed the snapshot.
      // Re-read once. The same release receipt can be replayed, another generation cannot be touched.
      return rereadOnReleaseRace
        ? decideWorkClaimAtHome(db, linkId, response, { ...options, now }, false)
        : refusal("stale-request", "The held claim changed before the release was recorded.");
    }
    await recordHomeActivity(db, held, `Released by ${request.requesterInstallationId} (${request.releaseReason ?? "abandoned"}).`, request);
    return released;
  }

  const leaseExpiresAt = new Date(now.getTime() + FEDERATED_CLAIM_LEASE_MS);
  const currentGeneration = applied?.claimGeneration;
  if (held && currentGeneration && currentGeneration !== claimGeneration) {
    return refusal("stale-request", "The request does not match the currently held claim generation.");
  }
  if (held && isLapsedPeerClaim(held, now)) {
    const { count } = await db.workroom.updateMany({
      where: heldClaimWhere(held),
      data: { status: "abandoned", lastSyncedAt: now },
    });
    if (count !== 1) return refusal("stale-request", "The held claim changed before its lapse was recorded.");
    await recordHomeActivity(db, held, `Lapsed: ${request.requesterInstallationId} stopped renewing.`, request);
    if (claimGeneration) return refusal("stale-request", "A lapsed generation cannot be reacquired by replay or renewal.");
  } else if (held) {
    const { count } = await db.workroom.updateMany({
      where: heldClaimWhere(held),
      data: { leaseExpiresAt, lastSyncedAt: now, workspaceState: withPeerClaimRecord(held.workspaceState, record) },
    });
    if (count !== 1) return refusal("stale-request", "The held claim changed while this request was being decided.");
    return { decision: request.action === "claim" ? "granted" : "renewed", homeWorkroomId: held.capsuleId,
      leaseExpiresAt: leaseExpiresAt.toISOString(), ...(claimGeneration ? { claimGeneration } : {}) };
  }

  // A tagged renewal cannot resurrect a generation that is no longer held.
  if (request.action === "renew" && claimGeneration) {
    return refusal("stale-request", "No held claim matches this renewal generation.");
  }
  if (claimGeneration && claimGeneration !== response.responseId) {
    return refusal("stale-request", "A new claim generation must be opened by its own request.");
  }
  const latestTerminal = await findTerminalPeerClaim(db, peerWorkroom, linkId);
  if (latestTerminal && ((latestTerminal.record.claimGeneration && !claimGeneration)
    || (claimGeneration && latestTerminal.record.claimGeneration === claimGeneration)
    || Date.parse(response.createdAt) <= Date.parse(latestTerminal.record.lastRequestAt))) {
    return refusal("stale-request", "This request cannot reopen an ended or superseded generation.");
  }

  // No claim held for this Workroom: a first claim, or a renewal after the
  // claim lapsed. Either way it is decided afresh, by the ordinary check.
  const outcome = await options.claimForPeer({
    itemId: item.itemId,
    repositoryFullName: request.repositoryFullName,
    headBranch: request.headBranch,
    worktreePath: federatedPeerWorktreePath({ installationId: request.requesterInstallationId, workroomId: request.requesterWorkroomId }),
    executorRef,
    linkId,
  });
  if (!outcome.claimed && !outcome.holders) {
    return refusal("not-claimable", `${item.itemId} cannot be claimed here: ${outcome.refusedReason}`);
  }
  if (!outcome.claimed) {
    const first = outcome.holders[0];
    const holder = first ? claimHolderOf(first, options.selfInstallationId) : null;
    return refusal(
      "held-elsewhere",
      holder
        ? `${item.itemId} is already being worked by ${holder.installationId === options.selfInstallationId ? "this installation" : holder.installationId} in ${holder.workroomId}.`
        : `${item.itemId} is already being worked.`,
      holder,
    );
  }
  const granted = await db.workroom.findFirst({ where: { capsuleId: outcome.capsuleId },
    select: { capsuleId: true, status: true, updatedAt: true, workspaceState: true } });
  if (!granted || (TERMINAL_WORKROOM_STATUSES as readonly string[]).includes(granted.status)) {
    return refusal("stale-request", "The admitted Workroom is no longer holding this claim.");
  }
  const retained = readPeerClaimRecord(granted.workspaceState);
  if (retained?.claimGeneration && retained.claimGeneration !== claimGeneration
    && !(latestTerminal?.capsuleId === granted.capsuleId && latestTerminal.record.claimGeneration === retained.claimGeneration)) {
    return refusal("stale-request", "The admitted Workroom already holds another generation.");
  }
  const { count } = await db.workroom.updateMany({
    where: heldClaimWhere(granted),
    data: { leaseExpiresAt, lastSyncedAt: now, workspaceState: withPeerClaimRecord(granted.workspaceState, record) },
  });
  if (count !== 1) return refusal("stale-request", "The admitted Workroom changed before the claim could be recorded.");
  return { decision: "granted", homeWorkroomId: outcome.capsuleId, leaseExpiresAt: leaseExpiresAt.toISOString(),
    ...(claimGeneration ? { claimGeneration } : {}) };
}

async function findTerminalPeerClaim(
  db: WorkClaimHomeDb, peerWorkroom: object, linkId: string, claimGeneration?: string, releaseRequestId?: string,
): Promise<{ capsuleId: string; record: PeerClaimRecord } | null> {
  const room = await db.workroom.findFirst({
    where: {
      ...peerWorkroom,
      status: { in: [...TERMINAL_WORKROOM_STATUSES] },
      AND: [
        ...(claimGeneration ? [{ workspaceState: { path: ["federatedPeerClaim", "claimGeneration"], equals: claimGeneration } }] : []),
        { workspaceState: { path: ["federatedPeerClaim", "linkId"], equals: linkId } },
        ...(releaseRequestId ? [{ workspaceState: { path: ["federatedPeerClaim", "releaseRequestId"], equals: releaseRequestId } }] : []),
      ],
    },
    orderBy: [{ lastSyncedAt: "desc" }, { updatedAt: "desc" }],
    select: { capsuleId: true, workspaceState: true },
  });
  const record = readPeerClaimRecord(room?.workspaceState);
  return room && record ? { capsuleId: room.capsuleId, record } : null;
}

function heldClaimWhere(held: HomeRoom) {
  return { capsuleId: held.capsuleId, status: held.status, updatedAt: held.updatedAt, archivedAt: null,
    ...(held.workspaceState != null ? { workspaceState: { equals: held.workspaceState } } : {}) };
}

async function recordHomeActivity(
  db: WorkClaimHomeDb,
  room: HomeRoom,
  summary: string,
  request: NonNullable<DemandResponseV1["workClaim"]>,
): Promise<void> {
  if (!room.id) return;
  await db.workroomActivity.create({
    data: { workCapsuleId: room.id, kind: "federated-claim", summary, payload: { request } },
  });
}

// ─── Requester side ─────────────────────────────────────────────────────────

/** What the requester's Workroom records about its claim at the home. */
export interface FederatedClaimState {
  state: "requested" | "granted" | "refused" | "releasing" | "released";
  federationLinkId: string;
  homeInstallationId: string;
  homeItemId: string;
  lastAction: WorkClaimAction;
  lastRequestId?: string;
  claimGeneration?: string;
  /** Present only for a transport-correlated, exact release. */
  releaseAcknowledgment?: Extract<WorkClaimDecision, { decision: "released" }>;
  requestedAt: string;
  decidedAt: string | null;
  homeWorkroomId: string | null;
  leaseExpiresAt: string | null;
  holder: FederatedWorkClaimHolderV1 | null;
  message: string | null;
}

export function readFederatedClaimState(workspaceState: unknown): FederatedClaimState | null {
  if (!workspaceState || typeof workspaceState !== "object") return null;
  const value = (workspaceState as { federatedClaim?: unknown }).federatedClaim;
  if (!value || typeof value !== "object") return null;
  const state = (value as { state?: unknown }).state;
  if (state !== "requested" && state !== "granted" && state !== "refused" && state !== "releasing" && state !== "released") return null;
  return value as FederatedClaimState;
}

type RequesterRoom = {
  id: string;
  capsuleId: string;
  backlogItemId: string | null;
  repositoryFullName: string | null;
  headBranch: string | null;
  status: string;
  scopeClaims?: unknown;
  headSha?: string | null;
  baseSha?: string | null;
  pullRequestUrl?: string | null;
  pullRequestNumber?: number | null;
  workspaceState: unknown;
};

export interface WorkClaimRequesterDb extends FederationDeliveryQueueDb {
  $transaction?<T>(run: (tx: WorkClaimRequesterDb) => Promise<T>): Promise<T>;
  $queryRaw?(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  workroom: {
    findUnique(args: unknown): Promise<RequesterRoom | null>;
    findMany(args: unknown): Promise<RequesterRoom[]>;
    update(args: unknown): Promise<unknown>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  workroomActivity: { create(args: unknown): Promise<unknown> };
  backlogItem: { findFirst(args: unknown): Promise<{ id: string; itemId: string; body: string | null } | null> };
  federatedRecordMirror: {
    findFirst(args: unknown): Promise<{ federationLinkId: string } | null>;
    findMany(args: unknown): Promise<Array<{ localRecordRef: string | null }>>;
    findUnique(args: unknown): Promise<{ mirrorId: string; version?: bigint } | null>;
    create(args: unknown): Promise<unknown>;
    update(args: unknown): Promise<unknown>;
  };
}

function workClaimResponseId(identity: FederationIdentity, linkId: string, capsuleId: string, action: WorkClaimAction, version: number): string {
  return `rsp_${createHmac("sha256", identity.projectionSecret)
    .update(`${linkId}\u0000work-claim\u0000${capsuleId}\u0000${action}\u0000${version}`)
    .digest("hex")}`;
}

type WorkClaimRequestInput = {
  capsuleId: string;
  action: WorkClaimAction;
  releaseReason?: WorkClaimReleaseReason;
  identity: FederationIdentity;
  now?: Date;
  fromReconciliation?: true;
};

/**
 * Ask the item's home to claim, renew or release the claim for one local
 * Workroom. The request is queued in the outbox, so it is sent as soon as the
 * home can be reached; each Workroom has one outbox row, and a newer request
 * replaces an undelivered older one.
 */
export async function requestWorkClaim(db: WorkClaimRequesterDb, input: WorkClaimRequestInput) {
  // Prisma's interactive client can also open nested transactions. Enter once
  // here, then run the lock and writes without inspecting that member again.
  return db.$transaction ? db.$transaction(tx => queueWorkClaimInTx(tx, input)) : queueWorkClaimInTx(db, input);
}

async function queueWorkClaimInTx(
  db: WorkClaimRequesterDb,
  input: WorkClaimRequestInput,
): Promise<{ queued: true; mirrorId: string; responseId: string } | { queued: false; reason: string }> {
  await lockRequesterRoom(db, input.capsuleId);
  const now = input.now ?? new Date();
  const room = await db.workroom.findUnique({ where: { capsuleId: input.capsuleId } });
  if (!room?.backlogItemId || !room.repositoryFullName || !room.headBranch) {
    return { queued: false, reason: "The Workroom names no item, repository and branch." };
  }
  const item = await db.backlogItem.findFirst({
    where: { OR: [{ itemId: room.backlogItemId }, { id: room.backlogItemId }] },
    select: { id: true, itemId: true, body: true },
  });
  const origin = parseFederatedWorkOriginMarker(item?.body);
  if (!item || !origin) return { queued: false, reason: "The item lives on this installation; its claim is local." };
  const mirror = await db.federatedRecordMirror.findFirst({
    where: { recordType: "backlog-item", canonicalSide: "peer", localRecordRef: item.itemId },
    select: { federationLinkId: true },
  });
  if (!mirror) return { queued: false, reason: "No connection carries this item from its home." };

  const prior = readFederatedClaimState(room.workspaceState);
  const ending = releaseDue(room);
  if (input.action === "renew" && (ending || prior?.lastAction === "release")) {
    return { queued: false, reason: "The current claim is due for release or already releasing." };
  }
  if (input.action === "release" && (!prior?.claimGeneration || prior.lastAction === "release"
    || (input.fromReconciliation && !ending))) {
    return { queued: false, reason: "No current exact claim generation is ready for release." };
  }
  if (input.action === "claim" && (prior?.state === "releasing" || ending)) {
    return { queued: false, reason: "The Workroom is ending or its current release has not settled at the home." };
  }
  const localRecordRef = `work-claim:${room.capsuleId}`;
  const existing = await db.federatedRecordMirror.findUnique({
    where: { federationLinkId_recordType_localRecordRef: { federationLinkId: mirror.federationLinkId, recordType: WORK_CLAIM_RECORD_TYPE, localRecordRef } },
  });
  if (input.action === "claim" && prior?.state === "requested" && prior.lastAction === "claim"
    && prior.lastRequestId && prior.federationLinkId === mirror.federationLinkId && existing) {
    // Do not replace the opening request with a new request ID for that same generation.
    return { queued: true, mirrorId: existing.mirrorId, responseId: prior.lastRequestId };
  }
  const version = Math.max(now.getTime(), Number(existing?.version ?? 0) + 1);
  const requestId = workClaimResponseId(input.identity, mirror.federationLinkId, room.capsuleId, input.action, version);
  const claimGeneration = input.action === "claim" && (prior?.state === "refused" || prior?.state === "released")
    ? requestId : prior?.claimGeneration ?? requestId;
  const response: DemandResponseV1 = {
    specVersion: "dpf.demand-response/1",
    responseId: requestId,
    envelopeId: workClaimEnvelopeId(origin.recordId),
    originInstallationId: origin.originInstallationId,
    originRecordRef: origin.recordId,
    responseKind: "help-offer",
    responderAttribution: "organization",
    workClaim: {
      itemId: origin.recordId,
      action: input.action,
      requesterInstallationId: input.identity.installationId,
      requesterWorkroomId: room.capsuleId,
      repositoryFullName: room.repositoryFullName,
      headBranch: room.headBranch,
      claimGeneration,
      ...(input.action === "release" ? { releaseReason: input.releaseReason ?? "abandoned" } : {}),
    },
    createdAt: new Date(version).toISOString(),
    payloadDigest: "sha256:pending",
  };
  response.payloadDigest = computeDemandResponseDigest(response);

  const data = {
    syncStatus: "pending",
    version,
    payload: { envelope: response, activity: "dpf.demand.help-offered", eventId: response.responseId, queuedAt: now.toISOString() },
    deadLetteredAt: null,
  };
  const mirrorId = existing?.mirrorId ?? `fwc_${response.responseId.slice(4, 28)}`;
  if (existing) await db.federatedRecordMirror.update({ where: { mirrorId }, data });
  else {
    await db.federatedRecordMirror.create({ data: {
      mirrorId, federationLinkId: mirror.federationLinkId, recordType: WORK_CLAIM_RECORD_TYPE,
      canonicalSide: "local", localRecordRef, peerRecordRef: null, ...data,
    } });
  }
  await scheduleFederationDeliveryJob(db, mirrorId, now);

  const next: FederatedClaimState = {
    state: input.action === "release" ? "releasing" : prior?.state === "granted" ? "granted" : "requested",
    federationLinkId: mirror.federationLinkId,
    homeInstallationId: origin.originInstallationId,
    homeItemId: origin.recordId,
    lastAction: input.action,
    lastRequestId: requestId,
    claimGeneration,
    requestedAt: response.createdAt,
    decidedAt: prior?.decidedAt ?? null,
    homeWorkroomId: prior?.homeWorkroomId ?? null,
    leaseExpiresAt: prior?.leaseExpiresAt ?? null,
    holder: prior?.holder ?? null,
    message: prior?.message ?? null,
  };
  await writeClaimState(db, room, next);
  return { queued: true, mirrorId, responseId: response.responseId };
}

async function lockRequesterRoom(db: Pick<WorkClaimRequesterDb, "$queryRaw">, capsuleId: string): Promise<void> {
  if (db.$queryRaw) await db.$queryRaw`SELECT "id" FROM "WorkCapsule" WHERE "capsuleId" = ${capsuleId} FOR UPDATE`;
}

async function writeClaimState(db: Pick<WorkClaimRequesterDb, "workroom">, room: RequesterRoom, state: FederatedClaimState): Promise<void> {
  const workspaceState = room.workspaceState && typeof room.workspaceState === "object" ? room.workspaceState : {};
  await db.workroom.update({
    where: { capsuleId: room.capsuleId },
    data: { workspaceState: { ...(workspaceState as Record<string, unknown>), federatedClaim: state } },
  });
}

/** Apply only the answer to this exact outbox request. The write rechecks
 * the observed Workroom state so a concurrent new generation wins. */
export async function applyWorkClaimDecision(
  db: Pick<WorkClaimRequesterDb, "workroom" | "workroomActivity" | "$queryRaw">,
  capsuleId: string,
  decision: WorkClaimDecision,
  now: Date,
  envelope: DemandResponseV1,
): Promise<void> {
  const request = envelope.workClaim;
  if (request?.requesterWorkroomId !== capsuleId) return;
  await lockRequesterRoom(db, capsuleId);
  const room = await db.workroom.findUnique({ where: { capsuleId } });
  const prior = room ? readFederatedClaimState(room.workspaceState) : null;
  if (!room || !prior || prior.homeItemId !== request.itemId || prior.homeInstallationId !== envelope.originInstallationId
    || prior.lastAction !== request.action || prior.requestedAt !== envelope.createdAt
    || (prior.lastRequestId !== undefined && prior.lastRequestId !== envelope.responseId)
    || prior.claimGeneration !== request.claimGeneration) return;

  const next: FederatedClaimState = { ...prior, decidedAt: now.toISOString() };
  if (decision.decision === "released") {
    if (prior.state !== "releasing" || !prior.lastRequestId || !prior.claimGeneration
      || decision.requestId !== prior.lastRequestId || decision.claimGeneration !== prior.claimGeneration) return;
    Object.assign(next, { state: "released", leaseExpiresAt: null, message: null, releaseAcknowledgment: decision });
  } else if (decision.decision === "granted" || decision.decision === "renewed") {
    if (request.action === "release" || (decision.claimGeneration !== undefined && decision.claimGeneration !== prior.claimGeneration)) return;
    Object.assign(next, { state: "granted", homeWorkroomId: decision.homeWorkroomId, leaseExpiresAt: decision.leaseExpiresAt, holder: null, message: null });
  } else {
    Object.assign(next, { state: request.action === "release" ? "releasing" : "refused", holder: decision.holder, message: decision.message });
  }
  const { count } = await db.workroom.updateMany({
    where: { capsuleId, workspaceState: { equals: room.workspaceState } },
    data: { workspaceState: { ...(room.workspaceState as Record<string, unknown>), federatedClaim: next } },
  });
  if (count === 1 && decision.decision === "refused" && prior.state !== "refused") {
    await db.workroomActivity.create({
      data: {
        workCapsuleId: room.id,
        kind: "federated-claim-refused",
        summary: request.action === "release"
          ? `The item's home did not confirm this release: ${decision.message}`
          : `The item's home refused this claim: ${decision.message} Stop before opening a pull request.`,
        payload: { decision },
      },
    });
  }
}

function releaseDue(room: RequesterRoom): boolean {
  return (TERMINAL_WORKROOM_STATUSES as readonly string[]).includes(room.status) || readSettledMergedPr(room) !== null;
}

/**
 * Keep each claim held at a home current (spec §5.2 step 4): renew a live
 * Workroom's claim on the federation cadence, and release it once the Workroom
 * has ended. Bounded to Workrooms on items mirrored from a peer.
 */
export async function reconcileFederatedWorkClaims(
  db: WorkClaimRequesterDb,
  input: { identity: FederationIdentity; now?: Date; limit?: number },
): Promise<{ renewed: number; released: number }> {
  const now = input.now ?? new Date();
  const mirrored = await db.federatedRecordMirror.findMany({
    where: { recordType: "backlog-item", canonicalSide: "peer", localRecordRef: { not: null } },
    select: { localRecordRef: true },
  });
  const itemIds = mirrored.map((row) => row.localRecordRef).filter((id): id is string => Boolean(id));
  if (itemIds.length === 0) return { renewed: 0, released: 0 };
  const rooms = await db.workroom.findMany({
    where: {
      backlogItemId: { in: itemIds },
      OR: ["requested", "granted"].map(state => ({ workspaceState: { path: ["federatedClaim", "state"], equals: state } })),
    },
    select: { id: true, capsuleId: true, backlogItemId: true, repositoryFullName: true, headBranch: true, status: true,
      workspaceState: true, scopeClaims: true, headSha: true, baseSha: true, pullRequestUrl: true, pullRequestNumber: true },
    take: input.limit ?? 200,
  });
  let renewed = 0;
  let released = 0;
  for (const room of rooms) {
    const claim = readFederatedClaimState(room.workspaceState);
    if (!claim || claim.state === "refused" || claim.state === "released") continue;
    if (releaseDue(room)) {
      if (claim.state === "releasing") continue;
      const result = await requestWorkClaim(db, {
        capsuleId: room.capsuleId, action: "release",
        releaseReason: room.status === "abandoned" ? "abandoned" : "finished",
        identity: input.identity, now, fromReconciliation: true,
      });
      if (result.queued) released++;
      continue;
    }
    if (claim.state !== "granted") continue;
    if (now.getTime() - Date.parse(claim.requestedAt) < FEDERATED_CLAIM_RENEW_EVERY_MS) continue;
    const result = await requestWorkClaim(db, { capsuleId: room.capsuleId, action: "renew", identity: input.identity, now });
    if (result.queued) renewed++;
  }
  return { renewed, released };
}
