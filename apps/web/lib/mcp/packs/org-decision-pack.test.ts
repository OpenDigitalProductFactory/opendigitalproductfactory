import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
}));
vi.mock("@dpf/db", () => ({
  prisma: {
    organization: {
      findFirst: (...args: unknown[]) => prismaMock.organizationFindFirst(...args),
    },
  },
}));

const enrichMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wiki/enrich-org-corpus", () => ({
  enrichOrgCorpus: (...args: unknown[]) => enrichMock(...args),
}));

const inferMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wiki/inference-adapter", () => ({
  createProductionInference: (...args: unknown[]) => {
    inferMock(...args);
    return async () => ({ text: "" });
  },
}));

const gateMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/decision-perspective/org-business-gate", () => ({
  evaluateOrgBusinessDecisionGate: (...args: unknown[]) => gateMock(...args),
}));

import { orgDecisionPack } from "./org-decision-pack";
import { isToolAllowedByGrants } from "@/lib/tak/agent-grants";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.organizationFindFirst.mockResolvedValue({ id: "org-1" });
  enrichMock.mockResolvedValue({
    rawSourceId: "rs-1",
    committed: [{ pageId: "p1", slug: "org-key-customers" }],
    materialIds: [],
    superseded: [],
    warnings: [],
  });
});

describe("org-decision pack — record_org_business_answer", () => {
  it("registers the tool as a side-effecting coworker door", () => {
    const def = orgDecisionPack.definitions.find((d) => d.name === "record_org_business_answer");
    expect(def).toBeDefined();
    expect(def!.sideEffect).toBe(true);
    expect(orgDecisionPack.handlers.record_org_business_answer).toBeTypeOf("function");
  });

  it("gates the tool behind registry_write (mirrors TOOL_TO_GRANTS)", () => {
    expect(orgDecisionPack.grants.record_org_business_answer).toEqual(["registry_write"]);
    expect(isToolAllowedByGrants("record_org_business_answer", ["registry_write"])).toBe(true);
    expect(isToolAllowedByGrants("record_org_business_answer", ["registry_read"])).toBe(false);
    expect(isToolAllowedByGrants("record_org_business_answer", ["work_capsule_read"])).toBe(false);
  });

  it("routes a confirmed answer through the enrichment façade with qa/first-party provenance", async () => {
    const res = await orgDecisionPack.handlers.record_org_business_answer!(
      { question: "Who are your key customers?", answer: "Local schools and clinics.", topic: "key customers" },
      "user-1",
      { agentId: "onboarding-coo" },
    );

    expect(res.success).toBe(true);
    expect(enrichMock).toHaveBeenCalledTimes(1);
    const call = enrichMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(call.organizationId).toBe("org-1");
    expect(call.trust).toBe("first-party");
    expect(call.provenance).toEqual({
      sourceType: "qa",
      sourceRef: { question: "Who are your key customers?", askedBy: "user-1" },
    });
    expect(call.title).toBe("key customers");
    expect(String(call.text)).toContain("Local schools and clinics.");
    expect(call.agentId).toBe("onboarding-coo");
    // Draft-by-default contract surfaces in the coworker-facing message.
    expect(String(res.message)).toContain("review");
  });

  it("rejects a missing question or answer without touching the façade", async () => {
    const res = await orgDecisionPack.handlers.record_org_business_answer!(
      { question: "  ", answer: "" },
      "user-1",
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe("invalid_params");
    expect(enrichMock).not.toHaveBeenCalled();
  });

  it("fails cleanly when no organization exists", async () => {
    prismaMock.organizationFindFirst.mockResolvedValue(null);
    const res = await orgDecisionPack.handlers.record_org_business_answer!(
      { question: "Q", answer: "A" },
      "user-1",
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe("no_org");
  });

  it("reports an enrichment failure instead of throwing", async () => {
    enrichMock.mockRejectedValue(new Error("proposer unavailable"));
    const res = await orgDecisionPack.handlers.record_org_business_answer!(
      { question: "Q", answer: "A" },
      "user-1",
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe("enrichment_failed");
    expect(String(res.message)).toContain("proposer unavailable");
  });

  it("keeps the tool description provenance-free (no BI/phase/source-path leakage)", () => {
    const def = orgDecisionPack.definitions.find((d) => d.name === "record_org_business_answer")!;
    expect(def.description).not.toMatch(/BI-|Phase \d|apps\/web|EP-/);
  });
});

describe("org-decision pack — evaluate_org_business_decision optionFeatures (BI-6DCF772F)", () => {
  it("forwards declared consequence and a configured threshold fact", async () => {
    const escalation = { route: "human", reasonCode: "damaging-consequence", damaging: true, followOn: null };
    gateMock.mockResolvedValue({ interactionId: "DI-DAMAGE", allowed: false, evaluation: { outcomeType: "recommend", confidenceScore: 0.9, rationale: "Review required", escalation }, orgProfileSelected: true });
    const result = await orgDecisionPack.handlers.evaluate_org_business_decision!({ question: "Approve this commitment?", options: ["approve", "decline"], domainClass: "risk-assessment", riskTier: "medium", decisionScope: "wwwd", consequence: "outward", thresholdExceeded: true }, "user-1");
    expect(gateMock).toHaveBeenCalledWith(expect.objectContaining({ declarations: { consequence: "outward", thresholdExceeded: true } }));
    expect(result.data).toMatchObject({ allowed: false, outcomeType: "recommend", escalation });
  });

  it.each([{ consequence: "reversible" }, { thresholdExceeded: "false" }])("rejects malformed damage declarations (%j)", async (declarations) => {
    const result = await orgDecisionPack.handlers.evaluate_org_business_decision!({ question: "Approve this commitment?", options: ["approve", "decline"], domainClass: "risk-assessment", riskTier: "medium", decisionScope: "wwwd", ...declarations }, "user-1");
    expect(result.success).toBe(false);
    expect(gateMock).not.toHaveBeenCalled();
  });
  it("rejects optionFeatures that don't align 1:1 with options, before invoking the gate", async () => {
    const res = await orgDecisionPack.handlers.evaluate_org_business_decision!(
      {
        question: "Refund this customer?",
        options: ["Full refund", "Store credit"],
        optionFeatures: [{ speed_to_value: 0.8 }], // only one, options has two
        domainClass: "risk-assessment",
        riskTier: "medium", decisionScope: "wwwd",
      },
      "user-1",
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe("invalid_params");
    expect(String(res.message)).toMatch(/aligned 1:1 with options/);
    expect(gateMock).not.toHaveBeenCalled();
  });

  it("threads caller-supplied optionFeatures into the gate as scoredOptions and surfaces recommendedOptionId", async () => {
    gateMock.mockResolvedValue({
      interactionId: "DI-1",
      allowed: true,
      evaluation: { outcomeType: "recommend", confidenceScore: 0.8, recommendedOptionId: "Full refund", rationale: "ok" },
      orgProfileSelected: true,
    });

    const res = await orgDecisionPack.handlers.evaluate_org_business_decision!(
      {
        question: "Refund this customer?",
        options: ["Full refund", "Store credit"],
        optionFeatures: [
          { customer_consent_state: 0.9, cost_efficiency: 0.2 },
          { customer_consent_state: 0.4, cost_efficiency: 0.8 },
        ],
        domainClass: "risk-assessment",
        riskTier: "medium", decisionScope: "wwwd",
      },
      "user-1",
    );

    expect(res.success).toBe(true);
    expect(gateMock).toHaveBeenCalledTimes(1);
    const gateArgs = gateMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(gateArgs.scoredOptions).toEqual([
      { id: "Full refund", description: "Full refund", features: { customer_consent_state: 0.9, cost_efficiency: 0.2 } },
      { id: "Store credit", description: "Store credit", features: { customer_consent_state: 0.4, cost_efficiency: 0.8 } },
    ]);
    expect((res.data as Record<string, unknown>).recommendedOptionId).toBe("Full refund");
  });

  it("omitting optionFeatures leaves scoredOptions undefined (coverage-only, backward compatible)", async () => {
    gateMock.mockResolvedValue({
      interactionId: "DI-2",
      allowed: true,
      evaluation: { outcomeType: "recommend", confidenceScore: 0.8, recommendedOptionId: null, rationale: "ok" },
      orgProfileSelected: true,
    });

    await orgDecisionPack.handlers.evaluate_org_business_decision!(
      { question: "Refund?", options: ["yes", "no"], domainClass: "risk-assessment", riskTier: "medium", decisionScope: "wwwd" },
      "user-1",
    );

    const gateArgs = gateMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(gateArgs.scoredOptions).toBeUndefined();
  });
});

describe("evaluate_org_business_decision — scope admission (BI-13C38318)", () => {
  it("routes organization installation and approval policy to WWWD, and platform defaults and mechanisms to WWMD", () => {
    const tool = orgDecisionPack.definitions.find((definition) => definition.name === "evaluate_org_business_decision");
    const properties = tool?.inputSchema.properties as Record<string, { description?: string }> | undefined;
    const guidance = properties?.["decisionScope"]?.description;
    expect(guidance).toMatch(/wwwd:[^.]*its own installations and approvals/i);
    expect(guidance).toMatch(/wwmd:[^.]*platform defaults and mechanisms/i);
  });

  const run = (params: Record<string, unknown>) =>
    orgDecisionPack.handlers["evaluate_org_business_decision"]!(params, "user-1", undefined as never) as Promise<{
      success: boolean; error?: string; data?: unknown;
    }>;

  const base = {
    question: "For field-service employee mobile features, under what conditions should the app collect an employee's location?",
    options: ["Coarse, on-duty-only", "Precise continuous tracking"],
    domainClass: "risk-assessment",
    riskTier: "high",
  };

  it("refuses an undeclared question with a pick list instead of defaulting to the business gate", async () => {
    const result = await run(base);
    expect(result.success).toBe(false);
    expect(result.error).toBe("decision_scope_required");
    expect((result.data as { pickList: unknown[] }).pickList).toHaveLength(3);
  });

  it("routes a craft question to the profession gate rather than the owner's queue", async () => {
    const result = await run({ ...base, decisionScope: "wsid" });
    expect(result.success).toBe(false);
    expect(result.error).toBe("decision_scope_mismatch");
    expect((result.data as { route: string }).route).toBe("evaluate_profession_decision");
  });

  it("routes a platform question to the founder kernel", async () => {
    const result = await run({ ...base, decisionScope: "wwmd" });
    expect(result.error).toBe("decision_scope_mismatch");
    expect((result.data as { route: string }).route).toBe("principle_decide");
  });

  it("records nothing to the decision ledger when the scope is not this organization's", async () => {
    await run({ ...base, decisionScope: "wsid" });
    await run(base);
    // A refused question must not become an unanswerable row in the owner's queue.
    expect(gateMock).not.toHaveBeenCalled();
  });

  it("still answers a declared business decision", async () => {
    gateMock.mockResolvedValue({
      interactionId: "DI-OK",
      allowed: true,
      orgProfileSelected: true,
      evaluation: { outcomeType: "recommend", rationale: "ok", confidenceScore: 0.9, recommendedOptionId: null },
    });
    const result = await run({
      question: "Should we raise our support subscription price by 10%?",
      options: ["Raise it", "Hold"],
      domainClass: "risk-assessment",
      riskTier: "medium",
      decisionScope: "wwwd",
    });
    expect(result.success).toBe(true);
    expect(gateMock).toHaveBeenCalled();
  });

  it("reports a malformed param before asking for the scope", async () => {
    const result = await run({ ...base, domainClass: "nonsense" });
    expect(result.error).toBe("invalid_params");
  });
});

describe("evaluate_org_business_decision — plain-words brief (BI-713DF34D)", () => {
  const call = (extra: Record<string, unknown>) => orgDecisionPack.handlers.evaluate_org_business_decision!({
    question: "May a coworker close two finished test items for you? Under ruling DI-0000AAAA1111, BI-0000AA01 and BI-0000AA02 on the owner's behalf.",
    options: ["allow", "decline"], domainClass: "risk-assessment", riskTier: "medium", decisionScope: "wwwd", ...extra,
  }, "user-1");
  const brief = {
    ask: "May a coworker close two finished test items on your behalf?",
    ifApproved: "The coworker marks those two items accepted. Nothing else changes.",
    ifDeclined: "Both items stay open until a person accepts them.",
    limit: "These two test items only.",
  };
  beforeEach(() => {
    gateMock.mockResolvedValue({ interactionId: "DI-1", allowed: false, orgProfileSelected: true,
      evaluation: { outcomeType: "recommend", rationale: "Needs a person", confidenceScore: 0.5, recommendedOptionId: null } });
  });

  it("offers the brief in the schema and tells callers to keep ids out of it", () => {
    const tool = orgDecisionPack.definitions.find((d) => d.name === "evaluate_org_business_decision")!;
    expect((tool.inputSchema as { properties: Record<string, unknown> }).properties.approvalBrief).toBeDefined();
    expect(tool.description).toMatch(/approvalBrief/);
  });

  it("records a usable brief with the decision", async () => {
    const result = await call({ approvalBrief: brief });
    expect(result.success).toBe(true);
    expect(gateMock).toHaveBeenCalledWith(expect.objectContaining({ approvalBrief: brief }));
  });

  it.each([
    ["a record id in the ask", { ...brief, ask: "May a coworker close BI-0000AA01 on your behalf?" }],
    ["a database key", { ...brief, ifApproved: "Receipt cmx0000000000000000000002 becomes closure evidence." }],
    ["an over-long ask", { ...brief, ask: `${"Plain words ".repeat(20)}?` }],
    ["a missing field", { ask: brief.ask, ifApproved: brief.ifApproved, ifDeclined: brief.ifDeclined }],
  ])("refuses a brief with %s before recording anything", async (_label, bad) => {
    const result = await call({ approvalBrief: bad });
    expect(result).toMatchObject({ success: false, error: "invalid_params" });
    expect(result.message).toMatch(/approvalBrief/);
    expect(gateMock).not.toHaveBeenCalled();
  });

  it("refuses a brief when the question does not open with one plain sentence (re-check H1a)", async () => {
    const result = await orgDecisionPack.handlers.evaluate_org_business_decision!({
      question: "Under ruling DI-0000AAAA1111, may a coworker close BI-0000AA01 on the owner's behalf?",
      options: ["allow", "decline"], domainClass: "risk-assessment", riskTier: "medium", decisionScope: "wwwd",
      approvalBrief: brief,
    }, "user-1");
    expect(result).toMatchObject({ success: false, error: "invalid_params" });
    expect(result.message).toMatch(/open with one plain sentence/);
    expect(gateMock).not.toHaveBeenCalled();
  });

  it("still records a decision without a brief (older callers)", async () => {
    const result = await call({});
    expect(result.success).toBe(true);
    expect(gateMock.mock.calls[0]![0]).not.toHaveProperty("approvalBrief");
  });
});

// BI-713DF34D re-check MEDIUM 5: what a person reads before answering is bounded
// at input, so the answer page's arrival budget holds for every new decision.
describe("evaluate_org_business_decision — option bounds an owner can read", () => {
  const call = (options: string[]) => orgDecisionPack.handlers.evaluate_org_business_decision!({
    question: "Should we pause outbound email this week?", options,
    domainClass: "risk-assessment", riskTier: "medium", decisionScope: "wwwd",
  }, "user-1");
  beforeEach(() => {
    gateMock.mockResolvedValue({ interactionId: "DI-1", allowed: false, orgProfileSelected: true,
      evaluation: { outcomeType: "recommend", rationale: "Needs a person", confidenceScore: 0.5, recommendedOptionId: null } });
  });

  it("refuses ten options before recording anything", async () => {
    const result = await call(Array.from({ length: 10 }, (_, i) => `Option number ${i}`));
    expect(result).toMatchObject({ success: false, error: "invalid_params" });
    expect(result.message).toMatch(/options/);
    expect(gateMock).not.toHaveBeenCalled();
  });

  it("refuses an option too long to read at a glance", async () => {
    const result = await call(["Pause it", `${"word ".repeat(30)}end`]);
    expect(result).toMatchObject({ success: false, error: "invalid_params" });
    expect(gateMock).not.toHaveBeenCalled();
  });

  it("records a decision whose options fit the bounds", async () => {
    expect((await call(["Pause outbound email this week", "Keep sending as planned"])).success).toBe(true);
  });
});
