import { beforeEach, describe, expect, it, vi } from "vitest";

// BI-30EDDB7F: the home records a peer's claim through the real store path.
// Only the database is faked; claimBacklogItemWorkspace runs as it does live.

const db = vi.hoisted(() => {
  const state = { item: null as Record<string, unknown> | null, liveRooms: [] as unknown[], adoptedRows: [] as string[] };
  const fake = {
    state,
    workroom: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        state.adoptedRows.push("row-peer");
        return { id: "row-peer", capsuleId: "WC-PEER01", ...args.data };
      }),
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      update: vi.fn(),
    },
    federationLink: { findUnique: vi.fn(async () => ({ linkId: "link_1", role: "same-org-peer", linkState: "trusted",
      peerInstallationId: "inst_00000000000000000000000000000002", revokedAt: null, quarantinedAt: null })) },
    workroomActivity: { create: vi.fn() },
    backlogItem: { findFirst: vi.fn(async () => state.item), update: vi.fn(async () => ({ id: "bi-row-1" })) },
    $queryRaw: vi.fn(async () => state.liveRooms),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = [...state.adoptedRows];
      try { return await fn(fake); }
      catch (error) { state.adoptedRows = snapshot; throw error; }
    }),
  };
  return fake;
});

vi.mock("@dpf/db", () => ({ prisma: db }));
vi.mock("@/lib/portal-context/invalidation", () => ({ revalidatePortalContext: vi.fn() }));

vi.mock("./demand-identity", () => ({ resolveFederationIdentity: vi.fn(async () => ({
  installationId: "inst_00000000000000000000000000000001",
})) }));

import * as workroomStore from "@/lib/work-capsules/work-capsule-store";
import { claimForPeer, handleWorkClaimFromPeer } from "./work-claim-exchange.server";

const DEV = "inst_00000000000000000000000000000002";
const input = {
  itemId: "BI-HOME",
  repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
  headBranch: "feat/x",
  worktreePath: `federation://${DEV}/WC-DEV`,
  executorRef: `federation:${DEV}:WC-DEV`,
  linkId: "link_1",
};

beforeEach(() => {
  vi.clearAllMocks();
  db.state.item = { id: "bi-row-1", itemId: "BI-HOME", epicId: "EP-1", title: "Home item", outcome: "One claim.", claimStatus: null, claimedById: null, claimedByAgentId: null, claimedAt: null };
  db.state.liveRooms = [];
  db.state.adoptedRows = [];
});

describe("claimForPeer — the home's real claim path", () => {
  it("records a Workroom whose executor is the requesting installation, and no item claim fields", async () => {
    const outcome = await claimForPeer(input);
    expect(outcome).toMatchObject({ claimed: true, capsuleId: expect.stringMatching(/^WC-/) });
    expect(db.workroom.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        backlogItemId: "BI-HOME",
        executorKind: "federated-peer",
        executorRef: `federation:${DEV}:WC-DEV`,
        worktreePath: `federation://${DEV}/WC-DEV`,
      }),
    }));
    // The claim is the Workroom: it lapses and releases with that Workroom's
    // lease, so the item is never left published as claimed after a release.
    expect(db.backlogItem.update).not.toHaveBeenCalled();
  });

  it("rolls back ordinary claim writes before converting a home failure to a refusal", async () => {
    const original = workroomStore.claimBacklogItemWorkspace;
    const store = vi.spyOn(workroomStore, "claimBacklogItemWorkspace").mockImplementationOnce(async args => {
      await original(args);
      expect(db.state.adoptedRows).toEqual(["row-peer"]);
      throw new Error("Synthetic failure after Workroom adoption");
    });
    try {
      const decision = await handleWorkClaimFromPeer(input.linkId, {
        specVersion: "dpf.demand-response/1", responseId: "rsp_claim", envelopeId: "work:BI-HOME",
        originInstallationId: "inst_00000000000000000000000000000001", originRecordRef: "BI-HOME",
        responseKind: "help-offer", responderAttribution: "organization", createdAt: new Date().toISOString(), payloadDigest: "fixture",
        workClaim: { itemId: input.itemId, action: "claim", requesterInstallationId: DEV,
          requesterWorkroomId: "WC-DEV", repositoryFullName: input.repositoryFullName, headBranch: input.headBranch },
      });
      expect(decision).toMatchObject({ decision: "refused", reason: "not-claimable", message: expect.stringContaining("Synthetic failure") });
      expect(db.state.adoptedRows).toEqual([]);
    } finally {
      store.mockRestore();
    }
  });

  it("answers any other rejection of the claim path as a refusal, never a thrown error", async () => {
    db.state.item = null;
    const outcome = await claimForPeer(input);
    expect(outcome).toMatchObject({ claimed: false });
    expect(outcome).toHaveProperty("refusedReason");
  });
});
