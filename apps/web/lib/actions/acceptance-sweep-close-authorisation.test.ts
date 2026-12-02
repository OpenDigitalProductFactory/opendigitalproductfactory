import { beforeEach, describe, expect, it, vi } from "vitest";

import { CLOSE_AUTHORISATION_CONFIG_KEY } from "@/lib/backlog/acceptance-sweep/close-authorisation";

import { grantAcceptanceSweepCloseAuthorisation } from "./acceptance-sweep-close-authorisation";

const mocks = vi.hoisted(() => ({
  findDecision: vi.fn(),
  upsertConfig: vi.fn(),
}));

vi.mock("@dpf/db", () => ({
  prisma: {
    decisionInteraction: { findUnique: mocks.findDecision },
    platformConfig: { upsert: mocks.upsertConfig },
  },
}));

vi.mock("@/lib/actions/shared/guards", () => ({
  requireCapabilityContext: async () => ({
    userId: "user-operator",
    userContext: { platformRole: "HR-000", isSuperuser: false },
  }),
}));

const DECISION = "DI-A00000000001";
const IDS = ["BI-A0000001", "BI-A0000002"];
const REQUEST = {
  scope: "close-allowlisted-items" as const,
  allowedItemIds: IDS,
  authorizingDecisionId: DECISION,
  reason: "Apply the decision for these exact items.",
  maxClosuresPerRun: 1,
};

function recordedDecision(allowedItemIds: readonly string[]) {
  // Synthetic owning decision, not a grant and not text interpreted as scope.
  return {
    interactionId: DECISION,
    outcomeType: "escalate",
    chosenOptionId: "approve-exact-close",
    humanOutcome: {
      type: "escalation",
      chosenOptionId: "approve-exact-close",
      resolverUserId: "user-owner",
      clearsGate: true,
    },
    outcomePayload: {
      acceptanceSweepClose: {
        action: "close-allowlisted-items",
        operatorUserId: "user-operator",
        allowedItemIds,
      },
    },
  };
}

describe("governed acceptance sweep grant — decision provenance", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findDecision.mockImplementation(async ({ where }) =>
      where.interactionId === DECISION ? recordedDecision(IDS) : null,
    );
  });

  it("reads the cited decision and persists a grant for its exact set regardless of order", async () => {
    const request = { ...REQUEST, allowedItemIds: [...IDS].reverse() };
    const result = await grantAcceptanceSweepCloseAuthorisation(request);

    expect(result.ok).toBe(true);
    expect(mocks.findDecision).toHaveBeenCalledWith(expect.objectContaining({ where: { interactionId: DECISION } }));
    expect(mocks.upsertConfig).toHaveBeenCalledTimes(1);
    expect(mocks.upsertConfig).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: CLOSE_AUTHORISATION_CONFIG_KEY },
      create: expect.objectContaining({ value: expect.objectContaining({
        scope: REQUEST.scope,
        authorizingDecisionId: DECISION,
      }) }),
    }));
    const storedIds = mocks.upsertConfig.mock.calls[0]?.[0].create.value.allowedItemIds;
    expect([...storedIds].sort()).toEqual([...IDS].sort());
  });

  it.each([
    ["a different set", ["BI-A0000001", "BI-A0000003"]],
    ["a larger set", ["BI-A0000001", "BI-A0000002", "BI-A0000003"]],
  ] as const)("refuses when the cited decision names %s", async (_reason, decisionIds) => {
    mocks.findDecision.mockResolvedValue(recordedDecision(decisionIds));

    expect((await grantAcceptanceSweepCloseAuthorisation(REQUEST)).ok).toBe(false);
    expect(mocks.findDecision).toHaveBeenCalledWith(expect.objectContaining({ where: { interactionId: DECISION } }));
    expect(mocks.upsertConfig).not.toHaveBeenCalled();
  });

  it("does not apply a recorded proposal that has not been approved", async () => {
    mocks.findDecision.mockResolvedValue({ ...recordedDecision(IDS), humanOutcome: null, chosenOptionId: null });

    expect((await grantAcceptanceSweepCloseAuthorisation(REQUEST)).ok).toBe(false);
    expect(mocks.upsertConfig).not.toHaveBeenCalled();
  });

  it("refuses an unknown decision even though its ID is non-empty", async () => {
    const unknown = "DI-A00000000002";
    const request = { ...REQUEST, authorizingDecisionId: unknown };

    expect((await grantAcceptanceSweepCloseAuthorisation(request)).ok).toBe(false);
    expect(mocks.findDecision).toHaveBeenCalledWith(expect.objectContaining({ where: { interactionId: unknown } }));
    expect(mocks.upsertConfig).not.toHaveBeenCalled();
  });
});
