import { expect, it, vi } from "vitest";
import { evaluateOrgBusinessDecisionGate } from "./org-business-gate";
import { MARK_DPF_PLATFORM_PROFILE } from "./default-profile";
import { resolveDefectPrevention } from "@/lib/backlog/defect-prevention";
import { recordDecisionOutcome } from "@/lib/decision/decision-outcome-store";

it("binds a decision made by the real WWWD gate to the requesting org even when its doctrine is silent", async () => {
  const reason = "The affected hardware cannot be changed.";
  const menu = ["keep-open", "no-prevention-possible"];
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "decision-row", ...data }));
  const result = await evaluateOrgBusinessDecisionGate({
    db: { decisionInteraction: { create } } as never,
    organizationId: "org-1", question: `Prevention exception for BI-DEFECT: ${reason}`,
    options: menu, scoredOptions: menu.map(id => ({ id, description: id, features: {} })),
    domainClass: "risk-assessment", riskTier: "low", alignmentCorpora: { wwwd: [], gtm: [], portfolio: [] },
    triggeredByUserId: "proposer", routeContext: "/coworker-business",
    // No mock evaluator: resolve an empty snapshot so the real gate records
    // its fallback/coverage verdict and server-side scope without inference.
    resolver: (async () => ({
      selectedProfileId: MARK_DPF_PLATFORM_PROFILE.profileId, selectedProfile: MARK_DPF_PLATFORM_PROFILE,
      resolvedProfileChain: [MARK_DPF_PLATFORM_PROFILE.profileId], coverageGap: true,
      materials: [], orgProfileSelected: false,
    })) as never,
  });
  const persisted = create.mock.calls[0]![0].data;
  expect(persisted).toMatchObject({
    interactionId: result.interactionId,
    gateKey: "org-business", gateFallbackUsed: true, escalationRoute: "independent_review",
    outcomePayload: { decisionOrganizationId: "org-1" },
  });
  // An owner capture is distinct from a bare advisory or a caller-selected
  // resolver role. Its binding and option may override a prior recommendation.
  const findFirst = vi.fn<() => Promise<Record<string, unknown> | null>>().mockResolvedValue(null);
  const db = { decisionInteraction: { findFirst }, backlogItemActivity: { findFirst: async () => null } };
  const item = { id: "defect-row", itemId: "BI-DEFECT", scopeKind: "common", organizationId: "org-1",
    createdAt: new Date(), body: `## Prevention\n\nNo prevention: ${result.interactionId} — ${reason}` };
  await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toBeNull();
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => data);
  const writer = { decisionInteraction: { findUnique: async () => persisted, update } };
  const review = { db: writer as never, interactionId: result.interactionId,
    chosenOptionId: "no-prevention-possible", resolvedBy: "human" as const, rationale: reason };
  await expect(recordDecisionOutcome({ ...review, recorder: { kind: "human", id: "proposer" } }))
    .resolves.toMatchObject({ recorded: false, reason: "independent-recorder-required" });
  await expect(recordDecisionOutcome({ ...review, recorder: { kind: "human", id: "independent" } }))
    .resolves.toMatchObject({ recorded: true, disposition: "independent-review", agreement: null });
  findFirst.mockResolvedValue({ ...persisted, ...update.mock.calls[0]![0].data, profile: { ownerOrganizationId: null } });
  await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toMatchObject({ kind: "exception" });

  const recorded = { ...persisted, escalationRoute: "human", recommendedOptionId: "keep-open", profile: { ownerOrganizationId: null },
    escalationCapture: { resolverUserId: "owner", resolverPrincipalId: "owner-principal" }, humanOutcome: {
      type: "escalation", clearsGate: true, chosenOptionId: "no-prevention-possible", resolverUserId: "owner",
      directOwnerPrincipalId: "owner-principal",
    } };
  findFirst.mockResolvedValue(recorded);
  await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toMatchObject({ kind: "exception" });
  await expect(resolveDefectPrevention({ db: db as never, item: { ...item, organizationId: "other-org" } })).resolves.toBeNull();
});

it("does not let concurrent independent reviewers overwrite the first exception receipt", async () => {
  const choice = "no-prevention-possible";
  const row = { interactionId: "DI-1234567890AB", question: "Prevention exception for BI-DEFECT: Fixture reason",
    gateKey: "org-business", escalationRoute: "independent_review", triggeredByUserId: "proposer",
    options: [choice], humanOutcome: null, chosenOptionId: null };
  let winner: unknown = null;
  const update = vi.fn(async ({ where, data }: { where: { chosenOptionId?: null }; data: unknown }) => {
    if (where.chosenOptionId === null && winner !== null) throw new Error("no unresolved decision row matched");
    winner = data;
  });
  const db = { decisionInteraction: { findUnique: async () => row, update } };
  const record = (id: string) => recordDecisionOutcome({ db: db as never, interactionId: row.interactionId,
    chosenOptionId: choice, recorder: { kind: "human", id }, resolvedBy: "human", rationale: id });
  const results = await Promise.all([record("first"), record("second")]);
  expect(results.map(result => result.recorded)).toEqual([true, false]);
  expect(winner).toMatchObject({ humanOutcome: { recorder: { id: "first" } } });
});

it("does not apply the defect exception write rule to an unrelated organizational decision", async () => {
  const choice = "no-prevention-possible";
  const row = { interactionId: "DI-1234567890AB", question: "Which general maintenance response should we use?",
    gateKey: "org-business", escalationRoute: "independent_review", triggeredByUserId: "proposer",
    options: [choice], humanOutcome: null, chosenOptionId: null };
  const update = vi.fn();
  const db = { decisionInteraction: { findUnique: async () => row, update } };
  await expect(recordDecisionOutcome({ db: db as never, interactionId: row.interactionId, chosenOptionId: choice,
    recorder: { kind: "human", id: "reviewer" }, resolvedBy: "human", rationale: "Fixture reason" }))
    .resolves.toMatchObject({ recorded: false });
  expect(update).not.toHaveBeenCalled();
});
