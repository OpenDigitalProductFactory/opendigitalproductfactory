import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique, dispatch } = vi.hoisted(() => ({ findUnique: vi.fn(), dispatch: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: { coworkerActionEnvelope: { findUnique } } }));
vi.mock("@/lib/coworker/envelope-actions", () => ({ dispatchWorkroomPersonWaitEnvelope: dispatch }));

import { screenPack } from "./screen-pack";

const context = {
  routeContext: "/workspace/cases/work-capsule%3AWC-A",
  agentId: "AGT-A", threadId: "thread-a",
  governedDispatch: vi.fn(),
};
const envelope = {
  id: "env-a", status: "approved", manifestActionId: "needs-input",
  delegatingUserId: "user-a", coworkerAgentId: "AGT-A", threadId: "thread-a",
};
const result = { success: true, message: "Recorded wait.", data: {
  capsuleId: "WC-A", status: "awaiting-input", assignedToUserId: "user-b",
  dueAt: new Date(Date.now() + 3_600_000).toISOString(), receiptId: "receipt-a",
} };

beforeEach(() => {
  vi.clearAllMocks();
  findUnique.mockResolvedValue(envelope);
  dispatch.mockResolvedValue(result);
});

const run = (overrides = {}) =>
  screenPack.handlers.screen_dispatch_action!({ envelopeId: "env-a" }, "user-a", { ...context, ...overrides });

describe("BI-C264BEE5 person wait at the approved screen dispatch seam", () => {
  it("dispatches the registered wait and returns its anchor readback", async () => {
    expect(await run()).toMatchObject({ success: true, data: { toolResult: result } });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(context.governedDispatch).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: "proposed" }, "envelope_not_approved"],
    [{ manifestActionId: "not-a-room-action" }, "action_not_in_manifest"],
  ])("refuses %o before the domain write", async (change, error) => {
    findUnique.mockResolvedValue({ ...envelope, ...change });
    expect(await run()).toMatchObject({ success: false, error });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("refuses dispatch from another coworker's thread or without the monitor", async () => {
    expect(await run({ threadId: "thread-b" })).toMatchObject({ success: false, error: "envelope_context_mismatch" });
    expect(await run({ governedDispatch: undefined })).toMatchObject({ success: false, error: "ungoverned_dispatch" });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
