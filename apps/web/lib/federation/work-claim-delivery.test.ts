import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/queue/queue-telemetry", () => ({ recordQueueTransition: vi.fn().mockResolvedValue(undefined) }));

import { computeDemandResponseDigest, validateDemandResponseV1, type DemandResponseV1 } from "@dpf/db/federated-demand-contract";

import { applyWorkClaimDecision, handleIncomingWorkClaimRequest, requestWorkClaim,
  type ClaimForPeer, type WorkClaimHomeDb, type WorkClaimRequesterDb } from "./work-claim-exchange";
import { dispatchDueDemand, type DemandDeliveryDb } from "./demand-delivery";

const now = new Date("2026-11-12T00:00:00.000Z"); // clock-bomb-guard: allow injected clock; the code reads no wall clock

function queueDelegates() {
  return {
    workQueue: { upsert: vi.fn().mockResolvedValue({ id: "queue-db-id" }) },
    workItem: {
      upsert: vi.fn().mockResolvedValue({ itemId: "job-1" }),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn().mockResolvedValue([{ itemId: "job-1", sourceId: "fwc_1", attemptCount: 0, createdAt: now, claimedAt: null }]),
    },
  };
}

function transactionalDeliveryDb<T>(db: T): DemandDeliveryDb {
  return { ...db, $transaction: (run: (tx: T) => Promise<unknown>) => run(db) } as unknown as DemandDeliveryDb;
}

describe("dispatchDueDemand — claim requests (BI-30EDDB7F)", () => {
  it("applies the home's answer from the acknowledgement to the requesting Workroom", async () => {
    const envelope = {
      specVersion: "dpf.demand-response/1", responseId: "rsp_claim", envelopeId: "work:BI-HOME",
      originInstallationId: "inst_home", originRecordRef: "BI-HOME", responseKind: "help-offer",
      responderAttribution: "organization", createdAt: now.toISOString(), payloadDigest: "sha256:x",
      workClaim: { itemId: "BI-HOME", action: "claim", requesterInstallationId: "inst_dev", requesterWorkroomId: "WC-DEV", repositoryFullName: "org/repo", headBranch: "feat/x" },
    };
    const row = {
      mirrorId: "fwc_1", federationLinkId: "link_1", recordType: "demand-response", canonicalSide: "local",
      version: BigInt(now.getTime()), syncStatus: "pending", deliveryAttempts: 0,
      payload: { envelope, activity: "dpf.demand.help-offered", eventId: "rsp_claim", queuedAt: now.toISOString() },
    };
    const update = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      ...queueDelegates(),
      federationLink: { findMany: vi.fn().mockResolvedValue([{ linkId: "link_1", peerAuthorityUrl: "https://home.example", peerTokenEnc: "enc", role: "same-org-peer" }]) },
      federatedRecordMirror: {
        findUnique: vi.fn().mockResolvedValue(row), create: vi.fn(), update, updateMany: update,
        findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([row]),
      },
    } as unknown as DemandDeliveryDb;
    const decision = { decision: "refused", reason: "held-elsewhere", holder: { installationId: "inst_home", workroomId: "WC-HOME", leaseExpiresAt: null }, message: "held" };
    const send = vi.fn().mockResolvedValue({ ok: true, status: 200, body: { ok: true, responseId: "rsp_claim", workClaim: decision } });
    const applyWorkClaim = vi.fn().mockResolvedValue(undefined);

    const result = await dispatchDueDemand(transactionalDeliveryDb(db), { now, decryptToken: () => "token", send, applyWorkClaim });

    expect(result).toMatchObject({ attempted: 1, delivered: 1 });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ linkId: "link_1" }), "dpf.demand.help-offered", envelope, expect.anything());
    expect(applyWorkClaim).toHaveBeenCalledWith("WC-DEV", decision, envelope);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ mirrorId: "fwc_1", version: row.version }), data: expect.objectContaining({ syncStatus: "synced" }) }));
  });
});

describe("release ordering across a home and a requester", () => {
  const HOME = "inst_00000000000000000000000000000001";
  const REQUESTER = "inst_00000000000000000000000000000002";
  const identity = { installationId: REQUESTER, projectionSecret: "fixture-projection" };
  const capsuleId = "WC-REQUESTER";
  const claimGeneration = "rsp_initial_claim";
  const homeProxyId = "WC-HOME-PROXY";

  function fixture() {
    const requester = {
      id: "requester-row", capsuleId, backlogItemId: "BI-HOME", repositoryFullName: "org/repo", headBranch: "feat/x",
      status: "working", workspaceState: { federatedClaim: {
        state: "granted", lastAction: "claim", lastRequestId: claimGeneration, claimGeneration,
        requestedAt: new Date(now.getTime() - 60_000).toISOString(), homeWorkroomId: homeProxyId,
        homeInstallationId: HOME, homeItemId: "BI-HOME", federationLinkId: "link_1",
      } as Record<string, unknown> },
    };
    const home = {
      id: "home-row", capsuleId: homeProxyId, status: "working", leaseExpiresAt: now,
      workspaceState: { federatedPeerClaim: {
        linkId: "link_1", lastRequestAt: requester.workspaceState.federatedClaim.requestedAt, claimGeneration,
      } },
    };
    const homeDb = {
      federationLink: { findUnique: async () => ({ linkId: "link_1", role: "same-org-peer", linkState: "trusted",
        peerInstallationId: REQUESTER, revokedAt: null, quarantinedAt: null }) },
      backlogItem: { findFirst: async () => ({ id: "backlog-home", itemId: "BI-HOME", body: "Home-owned" }) },
      workroom: {
        findFirst: async ({ where }: { where: { status?: { notIn?: string[]; in?: string[] }; executorRef?: string; capsuleId?: string } }) => {
          if (where.capsuleId === "WC-SUCCESSOR-HOME") return { capsuleId: where.capsuleId, status: "ready", workspaceState: {} };
          if (where.executorRef !== `federation:${REQUESTER}:${capsuleId}`) return null;
          if (where.status?.notIn?.includes(home.status) || (where.status?.in && !where.status.in.includes(home.status))) return null;
          return { ...home };
        },
        updateMany: vi.fn(async ({ where, data }: { where: { capsuleId: string; status: string }; data: object }) => {
          if (where.capsuleId === homeProxyId && where.status !== home.status) return { count: 0 };
          if (where.capsuleId === homeProxyId) Object.assign(home, data);
          return { count: 1 };
        }),
      },
      workroomActivity: { create: vi.fn() },
    } as unknown as WorkClaimHomeDb;
    const claimForPeer = vi.fn<ClaimForPeer>(async () => home.status === "working"
      ? { claimed: false, holders: [{ capsuleId: homeProxyId, executorKind: "federated-peer",
        executorRef: `federation:${REQUESTER}:${capsuleId}`, leaseExpiresAt: home.leaseExpiresAt }] }
      : { claimed: true, capsuleId: "WC-SUCCESSOR-HOME" });
    type Row = { mirrorId: string; recordType: string; federationLinkId: string; syncStatus: string;
      version: number; deliveryAttempts: number; payload: { envelope: DemandResponseV1 } };
    let row: Row | null = null;
    let selected: Row | null = null;
    let jobLookups = 0;
    const job = { itemId: "job-1", sourceId: "fwc_1", attemptCount: 0, createdAt: now, claimedAt: null };
    const statusWrites = vi.fn();
    const db = {
      ...queueDelegates(),
      federationLink: { findMany: async () => [{ linkId: "link_1", peerAuthorityUrl: "https://home.example", peerTokenEnc: "enc", role: "same-org-peer" }] },
      backlogItem: { findFirst: async () => ({ id: "mirror-bi", itemId: "BI-HOME", body: `[origin:federatedWork:${HOME}:BI-HOME]` }) },
      workroom: {
        findUnique: async () => ({ ...requester }),
        update: async ({ data }: { data: { workspaceState: typeof requester.workspaceState } }) => Object.assign(requester, data),
        updateMany: async ({ where, data }: { where: { workspaceState: { equals: unknown } }; data: typeof requester }) => {
          if (where.workspaceState.equals !== requester.workspaceState) return { count: 0 };
          Object.assign(requester, data);
          return { count: 1 };
        },
      },
      workroomActivity: { create: vi.fn() },
      federatedRecordMirror: {
        findFirst: async () => ({ federationLinkId: "link_1" }),
        findMany: async () => ++jobLookups === 1 ? [] : selected ? [{ ...selected }] : [],
        findUnique: async () => row && { ...row },
        create: async ({ data }: { data: Row }) => { row = { ...data, mirrorId: "fwc_1", deliveryAttempts: 0 }; },
        update: async ({ data }: { data: Partial<Row> }) => { if (row) row = { ...row, ...data }; },
        updateMany: async ({ where, data }: { where: { version: number; syncStatus: string }; data: Partial<Row> }) => {
          if (!row || row.version !== where.version || row.syncStatus !== where.syncStatus) return { count: 0 };
          statusWrites(data.syncStatus);
          row = { ...row, ...data };
          return { count: 1 };
        },
      },
    };
    db.workItem.findMany.mockResolvedValue([job]);
    const queue = (action: "claim" | "renew" | "release") =>
      requestWorkClaim(db as unknown as WorkClaimRequesterDb, { capsuleId, action, identity, now });
    const incoming = (request: DemandResponseV1) =>
      handleIncomingWorkClaimRequest(homeDb, "link_1", request, { selfInstallationId: HOME, claimForPeer, now });
    return {
      requester, home, claimForPeer, db, queue, incoming, statusWrites,
      readOutbox: () => row,
      captureBatch: () => { selected = row; },
    };
  }

  it("fails before mutating an exact reply if the database cannot roll back the pair of writes", async () => {
    const f = fixture();
    expect(await f.queue("release")).toMatchObject({ queued: true });
    f.captureBatch();
    const release = f.readOutbox()!.payload.envelope;
    const send = vi.fn().mockResolvedValue({ ok: true, status: 200, body: { responseId: release.responseId,
      workClaim: { decision: "released", requestId: release.responseId, claimGeneration } } });

    await expect(dispatchDueDemand(f.db as unknown as DemandDeliveryDb, { now, decryptToken: () => "fixture", send }))
      .rejects.toThrow("Work claim acknowledgment requires a database transaction");
    expect(f.requester.workspaceState.federatedClaim.state).toBe("releasing");
    expect(f.readOutbox()?.syncStatus).toBe("pending");
  });

  it("rolls back the requester projection when the exact outbox version cannot settle", async () => {
    const f = fixture();
    expect(await f.queue("release")).toMatchObject({ queued: true });
    f.captureBatch();
    const release = f.readOutbox()!.payload.envelope;
    const original = f.requester.workspaceState;
    vi.spyOn(f.db.federatedRecordMirror, "updateMany").mockResolvedValueOnce({ count: 0 });
    const rolledBack = vi.fn();
    const db = { ...f.db, $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      try { return await run(f.db); }
      catch (error) {
        rolledBack(f.requester.workspaceState.federatedClaim.state);
        f.requester.workspaceState = original;
        throw error;
      }
    } } as unknown as DemandDeliveryDb;
    const send = vi.fn().mockResolvedValue({ ok: true, status: 200, body: { responseId: release.responseId,
      workClaim: { decision: "released", requestId: release.responseId, claimGeneration } } });

    expect(await dispatchDueDemand(db, { now, decryptToken: () => "fixture", send })).toMatchObject({ delivered: 0 });
    expect(rolledBack).toHaveBeenCalledExactlyOnceWith("released");
    expect(f.requester.workspaceState).toBe(original);
    expect(f.requester.workspaceState.federatedClaim.state).toBe("releasing");
    expect(f.db.workItem.update).not.toHaveBeenCalled();
  });

  it.each(["missing", "synced"])("withdraws a claimed job whose reloaded slot is %s", async status => {
    const f = fixture();
    expect(await f.queue("release")).toMatchObject({ queued: true });
    f.captureBatch();
    const row = f.readOutbox()!;
    vi.spyOn(f.db.federatedRecordMirror, "findUnique").mockResolvedValueOnce(status === "missing" ? null : { ...row, syncStatus: status });
    const send = vi.fn();

    expect(await dispatchDueDemand(f.db as unknown as DemandDeliveryDb, { now, decryptToken: () => "fixture", send }))
      .toMatchObject({ attempted: 1, delivered: 0, withdrawn: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(f.db.workItem.update).toHaveBeenCalledExactlyOnceWith({
      where: { itemId: "job-1" }, data: expect.objectContaining({ status: "cancelled", completedAt: now }),
    });
  });

  it("does not withdraw a replacement job after the original slot is gone", async () => {
    const f = fixture();
    expect(await f.queue("release")).toMatchObject({ queued: true });
    f.captureBatch();
    vi.spyOn(f.db.federatedRecordMirror, "findUnique").mockResolvedValueOnce(null);
    f.db.workItem.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    expect(await dispatchDueDemand(f.db as unknown as DemandDeliveryDb, { now, decryptToken: () => "fixture", send: vi.fn() }))
      .toMatchObject({ delivered: 0, withdrawn: 0 });
    expect(f.db.workItem.updateMany).toHaveBeenLastCalledWith({
      where: { itemId: "job-1", status: "in-progress", lastAttemptAt: now }, data: { lastAttemptAt: now },
    });
    expect(f.db.workItem.update).not.toHaveBeenCalled();
  });

  it.each(["current", "superseded", "bare", "wrong-request", "wrong-generation"] as const)(
    "transports only exact release evidence and preserves a replacement (%s)", async mode => {
      const f = fixture();
      expect(await f.queue("renew")).toMatchObject({ queued: true });
      f.captureBatch(); // dispatch selected a renewal just before release changed the slot.
      const renewal = f.readOutbox()!.payload.envelope;
      const successor: DemandResponseV1 = { ...renewal, responseId: "rsp_successor",
        workClaim: { ...renewal.workClaim!, action: "claim", requesterWorkroomId: "WC-SUCCESSOR", claimGeneration: "rsp_successor" } };
      successor.payloadDigest = computeDemandResponseDigest(successor);
      expect(await f.incoming(successor)).toMatchObject({ decision: "refused", reason: "held-elsewhere" });

      expect(await f.queue("release")).toMatchObject({ queued: true });
      const release = f.readOutbox()!.payload.envelope;
      expect(release.responseId).not.toBe(renewal.responseId);
      const send = vi.fn(async (_target, _activity, sent: DemandResponseV1) => {
        expect(sent).toEqual(release);
        const received = JSON.parse(JSON.stringify(sent)) as DemandResponseV1;
        expect(validateDemandResponseV1(received)).toEqual([]);
        const decision = await f.incoming(received);
        expect(decision).toEqual({ decision: "released", requestId: release.responseId, claimGeneration });
        if (mode === "superseded") {
          // A second delivery received this exact response first, then a new
          // local generation was queued while this response was in flight.
          await applyWorkClaimDecision(f.db as unknown as WorkClaimRequesterDb, capsuleId, decision, now, received);
          const replacement = await f.queue("claim");
          expect(replacement).toMatchObject({ queued: true });
          expect(await f.queue("claim")).toEqual(replacement);
        }
        const reply = mode === "bare" ? { decision: "released" }
          : mode === "wrong-request" ? { ...decision, requestId: "rsp_wrong" }
          : mode === "wrong-generation" ? { ...decision, claimGeneration: "rsp_wrong" } : decision;
        return { ok: true, status: 200, body: JSON.parse(JSON.stringify({ responseId: received.responseId, workClaim: reply })) };
      });
      const result = await dispatchDueDemand(transactionalDeliveryDb(f.db), {
        now, decryptToken: () => "fixture", send: send as never,
      });
      expect(send).toHaveBeenCalledOnce();
      expect(f.home).toMatchObject({ status: "abandoned", workspaceState: { federatedPeerClaim: { releaseRequestId: release.responseId, claimGeneration } } });
      if (mode === "current") {
        expect(result.delivered).toBe(1);
        expect(f.requester.workspaceState.federatedClaim).toMatchObject({
          state: "released", releaseAcknowledgment: { requestId: release.responseId, claimGeneration },
        });
        expect(await f.incoming(successor)).toMatchObject({ decision: "granted", homeWorkroomId: "WC-SUCCESSOR-HOME" });
      } else {
        expect(result.delivered).toBe(0);
        expect(f.readOutbox()?.syncStatus).toBe("pending");
        expect(f.statusWrites).not.toHaveBeenCalledWith("synced");
        expect(f.requester.workspaceState.federatedClaim.releaseAcknowledgment).toBeUndefined();
        if (mode === "superseded") {
          expect(f.requester.workspaceState.federatedClaim).toMatchObject({
            state: "requested", claimGeneration: f.readOutbox()?.payload.envelope.responseId,
          });
          expect(f.db.workItem.update).not.toHaveBeenCalled();
        } else {
          expect(f.requester.workspaceState.federatedClaim.state).toBe("releasing");
        }
      }
    },
  );
});
