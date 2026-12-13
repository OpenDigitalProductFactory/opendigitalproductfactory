import { describe, expect, it, vi } from "vitest";
import {
  applyPersonWait, parsePersonWaitRequest, type AnchorSnapshot, type PersonWaitReceipt, type PersonWaitStore,
} from "./person-wait";
import { projectWorkCaseState } from "./status-projection";
import { fromWorkItemMessage } from "./receipt-envelope";

const dueAt = new Date(Date.now() + 3_600_000).toISOString();
const prior: AnchorSnapshot = {
  status: "in-progress", assignedToType: "human", assignedToUserId: "original-worker",
  assignedToAgentId: null, dueAt: new Date(Date.now() + 7_200_000).toISOString(),
};
const personRequest = parsePersonWaitRequest("needs-input", { assignedToUserId: "bee", dueAt });
const resume = parsePersonWaitRequest("resume", {});

function fixture(initial = prior) {
  let anchor = { ...initial };
  const receipts: PersonWaitReceipt[] = [];
  const ownerRoom = vi.fn<PersonWaitStore["ownerRoom"]>().mockResolvedValue({ status: "working", archivedAt: null });
  const policy = vi.fn<PersonWaitStore["policy"]>().mockResolvedValue({
    ok: true, requiredReceiptKind: "governed-action", enforcementMode: "governed-action",
  });
  const activeAssignee = vi.fn<PersonWaitStore["activeAssignee"]>().mockImplementation(async (value) =>
    value.userId ? { userId: value.userId, agentId: null } : { userId: null, agentId: value.agentId ?? null },
  );
  const store: PersonWaitStore = {
    get anchor() { return anchor; },
    latestReceipt: async () => receipts.length ? { id: String(receipts.length), payload: receipts.at(-1) } : null,
    ownerRoom, policy, activeAssignee, independentlyAdmitted: vi.fn().mockResolvedValue(true),
    async write(receipt) {
      anchor = receipt.written;
      receipts.push(receipt);
      return { receiptId: String(receipts.length), anchor };
    },
  };
  return {
    receipts, store, mutateAnchor(patch: Partial<AnchorSnapshot>) { anchor = { ...anchor, ...patch }; },
    run(request = personRequest, capsuleId = "WC-A") {
      return applyPersonWait({
        request, capsuleId, reason: "Need an answer.", envelopeId: "env", store,
        actor: { userId: "actor-user", agentId: "actor-agent" },
      });
    },
  };
}

describe("BI-C264BEE5 person wait command", () => {
  it("writes and reads the assignee and due date, emits a governed room receipt, then restores prior assignment", async () => {
    const f = fixture();
    const set = await f.run();
    expect(set).toEqual({ receiptId: "1", anchor: {
      status: "awaiting-input", assignedToType: "human", assignedToUserId: "bee", assignedToAgentId: null, dueAt,
    } });
    expect(f.receipts[0]).toMatchObject({
      capsuleId: "WC-A", actor: { userId: "actor-user", agentId: "actor-agent" },
      reason: "Need an answer.", assignee: { userId: "bee", agentId: null }, dueAt, prior, written: set.anchor,
    });
    const envelope = fromWorkItemMessage({
      id: "row", messageId: set.receiptId, workItemId: "anchor", messageType: "workroom-person-wait",
      senderType: "agent", senderUserId: "actor-user", senderAgentId: "actor-agent",
      body: "Need an answer.", structuredPayload: f.receipts[0], createdAt: dueAt,
    });
    expect(envelope).toMatchObject({ status: "valid", enforcementMode: "governed-action", actionType: "needs-input" });
    expect(projectWorkCaseState({ workItem: { itemId: "anchor", ...set.anchor } })).toMatchObject({
      state: "waiting-on-person", blockingActorKind: "person", sourceRef: { id: "anchor", status: "awaiting-input" },
    });
    expect(await f.run(resume)).toEqual({ receiptId: "2", anchor: prior });
    expect(f.receipts[1]).toMatchObject({ operation: "resume", previousReceipt: { capsuleId: "WC-A", receiptId: "1" }, written: prior });
  });

  it("replaces its own hold with an agent approval wait and keeps the first snapshot", async () => {
    const original = { ...prior, assignedToType: "ai-agent", assignedToUserId: null, assignedToAgentId: "original-agent" };
    const f = fixture(original);
    const agentRequest = parsePersonWaitRequest("needs-input", { assignedToAgentId: "first-agent" });
    await f.run(agentRequest);
    const set = await f.run(parsePersonWaitRequest("needs-auth", {
      assignedToAgentId: "other-agent", decisionInteractionId: "DI-A",
    }));
    expect(set.anchor).toEqual({
      status: "awaiting-approval", assignedToType: "ai-agent", assignedToUserId: null,
      assignedToAgentId: "other-agent", dueAt: null,
    });
    expect(projectWorkCaseState({ workItem: { itemId: "anchor", ...set.anchor } })).toMatchObject({
      state: "awaiting-decision", blockingActorKind: "decision", sourceRef: { id: "anchor", status: "awaiting-approval" },
    });
    expect(f.receipts[1]).toMatchObject({ prior: original, previousReceipt: { capsuleId: "WC-A", receiptId: "1" } });
    expect((await f.run(resume)).anchor).toEqual(original);
  });

  it.each([personRequest, resume])("refuses a live sibling for $action, but records a terminal sibling supersede", async (request) => {
    const f = fixture();
    const set = await f.run();
    await expect(f.run(request, "WC-B")).rejects.toMatchObject({ code: "hold-owned-by-other-room" });
    expect(f.store.anchor).toEqual(set.anchor);
    expect(f.receipts).toHaveLength(1);
    vi.mocked(f.store.ownerRoom).mockResolvedValue({ status: "complete", archivedAt: null });
    await f.run(request, "WC-B");
    expect(f.receipts[1]).toMatchObject({ capsuleId: "WC-B", prior, previousReceipt: { capsuleId: "WC-A", receiptId: "1" } });
  });

  it("lets a sibling resume an archived owner and restores a non-in-progress snapshot exactly", async () => {
    const original = { ...prior, status: "assigned" };
    const f = fixture(original);
    await f.run();
    vi.mocked(f.store.ownerRoom).mockResolvedValue({ status: "working", archivedAt: new Date(dueAt) });
    expect((await f.run(resume, "WC-B")).anchor).toEqual(original);
  });

  it.each(["awaiting-input", "awaiting-approval", "completed", "cancelled"])("refuses legacy or terminal status %s without writes", async status => {
    const f = fixture({ ...prior, status });
    const code = status.startsWith("awaiting") ? "unattributed-anchor-wait" : "anchor-terminal";
    await expect(f.run()).rejects.toMatchObject({ code });
    await expect(f.run(resume)).rejects.toMatchObject({ code });
    expect(f.receipts).toEqual([]);
  });

  it.each([
    { status: "assigned" }, { dueAt: null }, { assignedToUserId: "new-owner" },
    { assignedToType: "ai-agent" }, { assignedToAgentId: "new-agent" },
  ])("does not restore over changed anchor fields %o", async patch => {
    const f = fixture();
    const first = await f.run();
    f.mutateAnchor(patch);
    await expect(f.run(resume)).rejects.toMatchObject({ code: "anchor-changed-since-hold" });
    expect(f.store.anchor).toEqual({ ...first.anchor, ...patch });
    expect(f.receipts).toHaveLength(1);
  });

  it("refuses an invalid prior waiting snapshot", async () => {
    const f = fixture();
    await f.run();
    f.receipts[0]!.prior = { ...prior, status: "awaiting-input" };
    await expect(f.run(resume)).rejects.toMatchObject({ code: "invalid-hold-receipt" });
    expect(f.receipts).toHaveLength(1);
  });

  it("does not write on policy denial or an inactive/missing assignee", async () => {
    const f = fixture();
    vi.mocked(f.store.policy).mockResolvedValueOnce({
      ok: false, reason: "missing_decision_interaction", message: "Denied", disposition: "hard-no", shapeHint: null,
    });
    await expect(f.run()).rejects.toMatchObject({ code: "policy-denied" });
    vi.mocked(f.store.activeAssignee).mockResolvedValueOnce(null);
    await expect(f.run()).rejects.toMatchObject({ code: "invalid-assignee" });
    expect(f.receipts).toEqual([]);
    expect(f.store.anchor).toEqual(prior);
  });

  it("does not grant User case action access through assignment, even when the target is active", async () => {
    const f = fixture();
    vi.mocked(f.store.independentlyAdmitted).mockResolvedValueOnce(false);
    await expect(f.run()).rejects.toMatchObject({ code: "assignment-would-grant-access" });
    expect(f.store.anchor).toEqual(prior);
    expect(f.receipts).toEqual([]);
  });

  it("does not widen sibling case content by setting or restoring a null User", async () => {
    const f = fixture();
    const agent = parsePersonWaitRequest("needs-input", { assignedToAgentId: "other-agent" });
    await expect(f.run(agent, "WC-B")).rejects.toMatchObject({ code: "assignment-would-grant-access" });
    const current = await f.run();
    // This fixture simulates a legacy receipt that predates the restore check.
    f.receipts[0]!.prior = { ...prior, assignedToType: null, assignedToUserId: null };
    vi.mocked(f.store.ownerRoom).mockResolvedValue({ status: "archived", archivedAt: new Date(dueAt) });
    await expect(f.run(resume, "WC-B")).rejects.toMatchObject({ code: "anchor-changed-since-hold" });
    expect(f.store.anchor).toEqual(current.anchor);
    expect(f.receipts).toHaveLength(1);
  });

  it("does not start an authorized User hold on a null-assignee case if it could never restore", async () => {
    const f = fixture({ ...prior, assignedToType: null, assignedToUserId: null });
    await expect(f.run()).rejects.toMatchObject({ code: "assignment-would-grant-access" });
    expect(f.receipts).toEqual([]);
  });

  it("refuses a sibling restore if the prior assignee lost case action access", async () => {
    const f = fixture();
    const current = await f.run();
    vi.mocked(f.store.ownerRoom).mockResolvedValue({ status: "complete", archivedAt: null });
    vi.mocked(f.store.independentlyAdmitted).mockResolvedValueOnce(false);
    await expect(f.run(resume, "WC-B")).rejects.toMatchObject({ code: "anchor-changed-since-hold" });
    expect(f.store.anchor).toEqual(current.anchor);
    expect(f.receipts).toHaveLength(1);
  });

  it("does not grant Agent case action access merely by assigning an active Agent", async () => {
    const f = fixture({ ...prior, assignedToType: null, assignedToUserId: null });
    vi.mocked(f.store.independentlyAdmitted).mockResolvedValueOnce(false);
    const agent = parsePersonWaitRequest("needs-input", { assignedToAgentId: "other-agent" });
    await expect(f.run(agent)).rejects.toMatchObject({ code: "assignment-would-grant-access" });
    expect(f.receipts).toEqual([]);
  });

  it("normalizes timezone offsets and refuses calendar overflow", () => {
    // Absolute literals exercise calendar parsing, not expiry or scheduling.
    const inputWithOffset = "2030-05-12T10:00:00-05:00";
    const normalized = "2030-05-12T15:00:00.000Z";
    const nonexistentDay = "2030-02-31T10:00:00Z";
    const offset = parsePersonWaitRequest("needs-input", { assignedToUserId: "bee", dueAt: inputWithOffset });
    expect(offset).toMatchObject({ dueAt: normalized });
    expect(() => parsePersonWaitRequest("needs-input", { assignedToUserId: "bee", dueAt: nonexistentDay }))
      .toThrow(expect.objectContaining({ code: "invalid-due-at" }));
  });

  it.each([{}, { assignedToAgentId: "A", assignedToUserId: "U" }])("requires exactly one named assignee %o", args => {
    expect(() => parsePersonWaitRequest("needs-input", args)).toThrow(expect.objectContaining({ code: "invalid-assignee" }));
  });
});
