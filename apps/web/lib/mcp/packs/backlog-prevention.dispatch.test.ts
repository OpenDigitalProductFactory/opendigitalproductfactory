import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  backlogItem: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  backlogItemActivity: { create: vi.fn(), findFirst: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@dpf/db", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/queue/bridges/backlog-bridge", () => ({
  bridgeBacklogItemToWorkItem: vi.fn().mockResolvedValue(null),
}));

import { executeTool } from "@/lib/mcp-tools";

describe("governed backlog defect prevention", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockPrisma.$transaction.mockImplementation(async (callback: (tx: typeof mockPrisma) => Promise<unknown>) => callback(mockPrisma));
  });

  it("does not reopen a closed defect on an unknown recurrence evidence ID", async () => {
    mockPrisma.backlogItemActivity.findFirst.mockResolvedValue(null);
    mockPrisma.backlogItem.findUnique.mockResolvedValue({
      id: "defect-row", itemId: "BI-DEFECT", status: "done", workType: "bug", completedAt: new Date(),
    });
    mockPrisma.backlogItem.update.mockResolvedValue({ itemId: "BI-DEFECT", status: "open" });

    const result = await executeTool("update_backlog_item_status", {
      itemId: "BI-DEFECT", status: "open", recurrenceEvidenceId: "unknown-evidence",
    }, "user-1", { agentId: "AGT-1" });

    expect(result).toMatchObject({ success: false, error: "invalid_recurrence_evidence" });
    expect(mockPrisma.backlogItem.update).not.toHaveBeenCalled();
    expect(mockPrisma.backlogItem.updateMany).not.toHaveBeenCalled();
  });

  it("reopens the original defect and the prevention recorded at closure", async () => {
    const completedAt = new Date("2026-09-23T12:00:00Z");
    const original = { id: "defect-row", itemId: "BI-DEFECT", status: "done", workType: "bug",
      completedAt, organizationId: "org", scopeKind: "platform", body: "## Prevention\n\nBacklog: BI-LATER-EDIT" };
    const prevention = { ...original, id: "prevention-row", itemId: "BI-HARDEN", workType: "feature", body: null };
    mockPrisma.backlogItem.findUnique
      .mockResolvedValueOnce(original).mockResolvedValueOnce(original).mockResolvedValueOnce(prevention);
    mockPrisma.backlogItemActivity.findFirst
      .mockResolvedValueOnce({ payload: { evidenceKind: "test_fail" } })
      .mockResolvedValueOnce({ payload: { to: "done", prevention: { kind: "backlog", itemId: "BI-HARDEN" } } });
    mockPrisma.backlogItem.updateMany.mockResolvedValue({ count: 1 });

    const result = await executeTool("update_backlog_item_status", {
      itemId: "BI-DEFECT", status: "open", recurrenceEvidenceId: "failure-activity",
    }, "user-1", { agentId: "AGT-1" });

    expect(result).toMatchObject({ success: true, data: { status: "open", preventionItemId: "BI-HARDEN" } });
    expect(mockPrisma.backlogItemActivity.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "failure-activity", backlogItemId: "defect-row", recordedAt: { gt: completedAt } }),
    }));
    expect(mockPrisma.backlogItem.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({ where: { itemId: "BI-HARDEN" } }));
    expect(mockPrisma.backlogItem.updateMany.mock.calls.map(([args]) => [args.where, args.data.status])).toEqual([
      [{ id: "defect-row", status: "done", completedAt }, "open"],
      [{ id: "prevention-row", status: "done", completedAt }, "open"],
    ]);
    expect(mockPrisma.backlogItemActivity.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("does not let the generic edit command bypass governed closure", async () => {
    mockPrisma.backlogItem.findUnique.mockResolvedValue({
      id: "defect-row", itemId: "BI-DEFECT", status: "open", workType: "bug",
    });
    const result = await executeTool("update_backlog_item", {
      itemId: "BI-DEFECT", status: "done",
    }, "user-1", { agentId: "AGT-1" });
    expect(result).toMatchObject({ success: false, error: "use_update_backlog_item_status" });
    expect(mockPrisma.backlogItem.update).not.toHaveBeenCalled();
  });
});
