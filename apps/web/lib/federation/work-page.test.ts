import { describe, expect, it, vi } from "vitest";

import { federatedWorkOriginMarker } from "@dpf/db/federated-work-contract";

import { buildFederatedWorkPage, type WorkPageDb, type WorkPageItemRow } from "./work-page";

const origin = `inst_${"c".repeat(32)}`;
const at = new Date("2026-09-02T04:00:00.000Z");

function row(itemId: string, overrides: Partial<WorkPageItemRow> = {}): WorkPageItemRow {
  return {
    itemId, title: `Item ${itemId}`, status: "open", type: "portfolio", body: "Body", priority: null,
    workType: "bug", triageOutcome: null, effortSize: null, proposedOutcome: null, resolution: null,
    sensitivity: "internal", source: "user-request", occurrenceCount: 1, scopeKind: null,
    archetypeCategories: [], archetypeIds: [], lifecycleTags: [], createdAt: at, updatedAt: at,
    completedAt: null, deferReason: null, deferTrigger: null, deferReviewAt: null, deferredAt: null,
    epic: { epicId: "EP-1" }, ...overrides,
  };
}

function db(items: WorkPageItemRow[]): WorkPageDb & { backlogItem: { findMany: ReturnType<typeof vi.fn> }; epic: { findMany: ReturnType<typeof vi.fn> } } {
  return {
    backlogItem: { findMany: vi.fn().mockResolvedValue(items) },
    epic: { findMany: vi.fn().mockResolvedValue([{
      epicId: "EP-1", title: "Epic", description: null, status: "open", priority: null,
      investmentBucket: null, createdAt: at, updatedAt: at, completedAt: null,
    }]) },
  };
}

describe("buildFederatedWorkPage", () => {
  it("serves owned rows with semantic epic ids and marks the page complete", async () => {
    const store = db([row("BI-A"), row("BI-B")]);
    const page = await buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 10, now: at });
    expect(page.complete).toBe(true);
    expect(page.cursor).toBeNull();
    expect(page.items.map((i) => i.itemId)).toEqual(["BI-A", "BI-B"]);
    expect(page.items[0]!.epicId).toBe("EP-1");
    expect(page.epics).toHaveLength(1);
    // Local-only sensitivities and mirrored rows are excluded at the SQL layer.
    const where = store.backlogItem.findMany.mock.calls[0]![0].where;
    expect(where.sensitivity.notIn).toEqual(["confidential", "restricted"]);
    // A row with no prose is owned: NOT-contains alone is NULL for a NULL column.
    expect(where.OR).toEqual([{ body: null }, { NOT: { body: { contains: "[origin:federatedWork:inst_" } } }]);
    const epicWhere = store.epic.findMany.mock.calls[0]![0].where;
    expect(epicWhere.OR).toEqual([{ description: null }, { NOT: { description: { contains: "[origin:federatedWork:inst_" } } }]);
  });

  it("serves an owned row whose prose merely mentions the marker (BI-C97CE534)", async () => {
    // BI-FF8A57EF describes the mechanism as `[origin:federatedWork:<inst>:<id>]`;
    // that text must not hide the item from the paired installation.
    const prose = row("BI-FF8A57EF", { body: "Mirrors carry a `[origin:federatedWork:<inst>:<id>]` last line." });
    const store = db([row("BI-A"), prose]);
    const page = await buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 10, now: at });
    expect(page.items.map((i) => i.itemId)).toEqual(["BI-A", "BI-FF8A57EF"]);
    const prefix = store.backlogItem.findMany.mock.calls[0]![0].where.OR[1].NOT.body.contains;
    expect("Mirrors carry a `[origin:federatedWork:<inst>:<id>]` last line.".includes(prefix)).toBe(false);
  });

  it("never serves a mirror back, even when the SQL predicate let it through", async () => {
    const mirrored = row("BI-M", { body: `Copied\n\n${federatedWorkOriginMarker(origin, "BI-M")}` });
    const page = await buildFederatedWorkPage(db([row("BI-A"), mirrored]), { originInstallationId: origin, cursor: null, limit: 10, now: at });
    expect(page.items.map((i) => i.itemId)).toEqual(["BI-A"]);
  });

  it("pages with a cursor that never skips a row, and carries epics on the first page only", async () => {
    const store = db([row("BI-A"), row("BI-B"), row("BI-C")]);
    const first = await buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 2, now: at });
    expect(first.complete).toBe(false);
    expect(first.cursor).toBe("BI-B");
    expect(first.items).toHaveLength(2);

    const second = await buildFederatedWorkPage(db([row("BI-C")]), { originInstallationId: origin, cursor: "BI-B", limit: 2, now: at });
    expect(second.complete).toBe(true);
    expect(second.epics).toEqual([]);
    expect(store.backlogItem.findMany.mock.calls[0]![0].take).toBe(3);
  });
});

describe("buildFederatedWorkPage - deferral attribution (BI-9DA5F179)", () => {
  const reviewAt = new Date("2026-10-01T00:00:00.000Z");

  it("publishes an attributable deferral with the parked item", async () => {
    const store = db([row("BI-A", { status: "deferred", deferReason: "Vendor v2", deferTrigger: "v2 ships", deferReviewAt: reviewAt, deferredAt: at })]);
    const page = await buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 10 });
    expect(page.items[0]!.deferral).toEqual({ reason: "Vendor v2", trigger: "v2 ships", reviewAt: reviewAt.toISOString(), deferredAt: at.toISOString() });
  });

  it("ships null, never a half deferral, when the origin park is unattributed, and null for any non-deferred item", async () => {
    const store = db([
      row("BI-A", { status: "deferred", deferReason: "Vendor v2", deferTrigger: null, deferReviewAt: reviewAt }),
      row("BI-B", { status: "open", deferReason: "stale", deferTrigger: "stale", deferReviewAt: reviewAt }),
    ]);
    const page = await buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 10 });
    expect(page.items.map((i) => i.deferral)).toEqual([null, null]);
  });
});

describe("buildFederatedWorkPage claim presence (BI-91FC6B9A)", () => {
  it("does not advertise an inquiry as a twin claim or displace a paused writer", async () => {
    const inquiry = { backlogItemId: "BI-A", capsuleId: "WC-INQUIRY", executorKind: "codex-desktop",
      headBranch: null, headSha: null, baseSha: null, worktreePath: null,
      scopeClaims: [{ workShape: "source-inquiry@1.0.0" }], leaseExpiresAt: new Date(+at + 60_000) };
    const store = { ...db([row("BI-A")]), workroom: { findMany: vi.fn().mockResolvedValue([inquiry]) } };
    const build = () => buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 10, now: at });
    expect((await build()).items[0]?.claim).toEqual({ active: false, since: null, workrooms: 0, holder: null });

    const leaseExpiresAt = new Date(+at - 60_000);
    store.workroom.findMany.mockResolvedValue([inquiry, { backlogItemId: "BI-A", capsuleId: "WC-WRITER",
      executorKind: "codex-desktop", headBranch: "fix/writer", leaseExpiresAt }]);
    expect((await build()).items[0]?.claim).toEqual({ active: true, since: null, workrooms: 1,
      holder: { installationId: origin, workroomId: "WC-WRITER", leaseExpiresAt: leaseExpiresAt.toISOString() } });
  });

  it("publishes a held claim and live Workrooms matched by semantic or row id", async () => {
    const claimedAt = new Date("2026-10-28T00:00:00.000Z");
    const store = {
      ...db([
        { ...row("BI-A"), id: "row-a", claimStatus: "active", claimedAt },
        { ...row("BI-B"), id: "row-b" },
        { ...row("BI-C"), id: "row-c" },
      ]),
      workroom: { findMany: vi.fn().mockResolvedValue([
        { backlogItemId: "row-b", capsuleId: "WC-PEER", executorKind: "federated-peer", executorRef: "federation:inst_dev:WC-DEV", leaseExpiresAt: claimedAt },
        { backlogItemId: "BI-B", capsuleId: "WC-LOCAL", executorKind: "claude-desktop", executorRef: "s", leaseExpiresAt: null },
      ]) },
    };
    const page = await buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 10, now: at });
    expect(store.workroom.findMany).toHaveBeenCalledWith({
      where: {
        backlogItemId: { in: ["BI-A", "row-a", "BI-B", "row-b", "BI-C", "row-c"] },
        status: { notIn: ["complete", "abandoned", "archived"] },
      },
      orderBy: [{ createdAt: "asc" }, { capsuleId: "asc" }],
      select: { backlogItemId: true, capsuleId: true, executorKind: true, executorRef: true, leaseExpiresAt: true, createdAt: true,
        scopeClaims: true, headBranch: true, baseSha: true, headSha: true, worktreePath: true,
        pullRequestNumber: true, pullRequestUrl: true, featureBuildId: true, taskRunId: true },
    });
    // The oldest live Workroom holds the claim. One held for a peer names that
    // installation and its Workroom (BI-30EDDB7F); a local one names this install.
    expect(page.items.map((i) => i.claim)).toEqual([
      { active: true, since: claimedAt.toISOString(), workrooms: 0, holder: null },
      { active: true, since: null, workrooms: 2, holder: { installationId: "inst_dev", workroomId: "WC-DEV", leaseExpiresAt: claimedAt.toISOString() } },
      { active: false, since: null, workrooms: 0, holder: null },
    ]);
  });

  it("drops a peer's claim once its lease has lapsed past the resume grace, so the item can be taken over", async () => {
    const lapsedAt = new Date(at.getTime() - 25 * 60 * 60 * 1000);
    const store = {
      ...db([{ ...row("BI-B"), id: "row-b" }]),
      workroom: { findMany: vi.fn().mockResolvedValue([
        { backlogItemId: "BI-B", capsuleId: "WC-PEER", executorKind: "federated-peer", executorRef: "federation:inst_dev:WC-DEV", leaseExpiresAt: lapsedAt },
      ]) },
    };
    const page = await buildFederatedWorkPage(store, { originInstallationId: origin, cursor: null, limit: 10, now: at });
    expect(page.items[0]?.claim).toEqual({ active: false, since: null, workrooms: 0, holder: null });
  });
});
