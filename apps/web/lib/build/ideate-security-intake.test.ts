import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  build: vi.fn(), backlog: vi.fn(), origin: vi.fn(), activity: vi.fn(),
  commission: vi.fn(), config: vi.fn(), gate: vi.fn(), dispatch: vi.fn(),
  save: vi.fn(), bindings: vi.fn(), regulatory: vi.fn(), stamp: vi.fn(),
  update: vi.fn(), plan: vi.fn(),
}));

vi.mock("@dpf/db", () => ({
  prisma: {
    featureBuild: { findUnique: mocks.build, update: mocks.update },
    workroom: { findFirst: vi.fn().mockResolvedValue(null) },
    taskRun: { findFirst: vi.fn().mockResolvedValue(null) },
    backlogItem: { findUnique: mocks.backlog },
    backlogItemActivity: { findFirst: mocks.origin },
    buildActivity: { create: mocks.activity },
  },
}));
vi.mock("@/lib/ecosystem/intake-controller-authority", () => ({
  loadIntakeControllerCommission: mocks.commission,
}));
vi.mock("./build-studio-config", () => ({
  getAutonomousPlaybookMode: () => "enforce",
  isModelTierRoutingEnabled: async () => true,
  isQualityFirstRightsizingEnabled: async () => true,
  getBuildStudioConfig: mocks.config,
}));
vi.mock("@/lib/decision-perspective/build-studio-ship-gate", async () => {
  const { deriveTransitionRiskTier } = await import("@/lib/decision-perspective/graduated-autonomy");
  return {
    evaluateBuildStudioIdeateStartGate: (input: Parameters<typeof deriveTransitionRiskTier>[0]) =>
      mocks.gate(deriveTransitionRiskTier({ ...input, transition: "ideate-start" })),
  };
});
vi.mock("@/lib/autonomy/regulatory-autonomy-runtime", () => ({
  resolveRuntimeRegulatoryAutonomyCeiling: mocks.regulatory,
}));
vi.mock("@/lib/tak/work-pattern-binding-reader", () => ({
  listWorkPatternBindingsForAgent: mocks.bindings,
}));
vi.mock("./sandbox/build-branch", () => ({ isSandboxAvailable: async () => true }));
vi.mock("@/lib/self-upgrade/quiescence", () => ({ getQuiescenceLevel: async () => "normal" }));
vi.mock("./build-phase-run", () => ({
  startBuildPhaseRun: async () => undefined, stampBuildPhaseExecutionProfile: mocks.stamp,
  admitPhaseTransition: async () => true, completeBuildPhaseRun: async () => undefined,
}));
vi.mock("./ideate-dispatch", () => ({ dispatchIdeateResearch: mocks.dispatch }));
vi.mock("@/lib/mcp-tools", () => ({ executeTool: mocks.save }));
vi.mock("@/lib/mcp/build-tool-helpers", () => ({
  extractBuildIdHint: (params: { buildId: string }) => params.buildId,
  resolveActiveBuildId: async (_userId: string, hint: string) => hint,
  logBuildActivity: vi.fn(),
}));
vi.mock("@/lib/mcp/build-review-handlers", () => ({
  toFailureResult: (_tool: string, error: unknown) => ({ success: false, error: String(error) }),
}));
vi.mock("./record-ideate-research-receipt", () => ({ attestIdeateResearch: async () => undefined }));
vi.mock("./pre-build-review-auto-repair", () => ({ triggerDesignReviewAutoRepair: vi.fn() }));
vi.mock("./build-entry-gate", () => ({ enforceBuildInitiativeReadiness: async () => ({ allowed: true }) }));
vi.mock("@/lib/work-posture/verification-depth-gate", () => ({
  checkBuildPhaseGate: async () => ({ allowed: true }),
}));
vi.mock("./plan-on-approval", () => ({ dispatchPlanForApprovedBuild: mocks.plan }));

import { toBacklogIngestInput } from "@/lib/ecosystem/inbound-issue-triage";
import { groupCodeScanningAlerts } from "@/lib/ecosystem/security-finding-groups";
import { backlogOriginMarker, composeIngestBody } from "@/lib/operate/backlog-ingest";
import { sourceSnapshot } from "@/lib/operate/backlog-origin-reconciliation";
import { reviewDesignDoc } from "@/lib/mcp/build-design-review-handler";
import { dispatchIdeateForApprovedBuild } from "./ideate-on-approval";

const commissionedRepo = { owner: "OpenDigitalProductFactory", name: "opendigitalproductfactory" };
const [group] = groupCodeScanningAlerts([{
  number: 1, state: "open", tool: "CodeQL", ruleId: "js/example-rule",
  ruleDescription: "Improper code sanitization in a security check",
  severity: "medium", path: "lib/example.test.ts", startLine: 10,
  url: "https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/security/code-scanning/1",
}], commissionedRepo);
const intake = toBacklogIngestInput(group!);
const { title } = intake;
const originRef = intake.origin!;
const body = composeIngestBody(intake.body, backlogOriginMarker(originRef.kind, originRef.id));
const item = {
  title, body, source: intake.source, effortSize: "small", workType: intake.workType,
  triageOutcome: "build", sensitivity: "internal", scopeKind: null, organizationId: null,
};
const buildId = "FB-SECURITY-IDEATE-TEST";
const request = { buildId, userId: "TEST" };
const profile = {
  bindingId: "AB-governed", status: "active",
  authorityScope: {
    activityKey: "build.implement", patternKey: "build-review", patternVersion: 2,
    installScopes: ["dpf_dogfood"], organizationIds: [], taskCorpusKeys: ["dpf-repository"],
    modelProfileIds: ["frontier-coding"], riskClass: "internal-reversible", blockers: [],
    promotionPolicyKey: "governed-build-playbook-promotion", promotionPolicyVersion: 1,
    sourceExperimentTaskRunId: "TR-qualified", evidenceFreshnessAt: new Date().toISOString(),
  },
};
const origin = {
  payload: {
    createdBy: "backlog-ingest", origin: originRef, source: sourceSnapshot(intake.reconcile!),
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DPF_BUILD_AUTONOMOUS_PLAYBOOK_MODE", "enforce");
  mocks.activity.mockResolvedValue({});
  mocks.build.mockResolvedValue({
    originatingBacklogItemId: "bi-cuid", designDoc: null, title, description: body,
    kind: "fix", plan: { processSize: "small" },
  });
  mocks.backlog.mockResolvedValue(item);
  mocks.origin.mockResolvedValue(origin);
  mocks.commission.mockResolvedValue({
    commissioned: true, repo: commissionedRepo,
  });
  mocks.regulatory.mockResolvedValue({ resolution: { ceiling: "supervised", humanControlRequired: false } });
  mocks.bindings.mockResolvedValue([profile]);
  mocks.gate.mockImplementation((tier: string) => ({
    allowed: tier === "low" || tier === "medium",
    evaluation: { outcomeType: tier === "high" ? "escalate" : "recommend" },
    operatorMessage: "Needs your decision",
  }));
  mocks.config.mockResolvedValue({
    selection: {
      status: "selected", selected: { engine: "claude", providerId: "anthropic", modelId: "reviewed" },
      rejected: [], fallbackChain: [],
    },
  });
  mocks.dispatch.mockResolvedValue({
    success: true, designDoc: { problemStatement: "Reproduce the scanner finding safely" },
  });
  mocks.plan.mockResolvedValue(undefined);
  mocks.save.mockImplementation(async (tool: string, args: Record<string, unknown>, userId: string) => {
    if (tool === "saveBuildEvidence") {
      mocks.build.mockResolvedValueOnce({ designDoc: args.value }).mockResolvedValueOnce({
        kind: "fix", designDoc: args.value, plan: { processSize: "small" },
        brief: { fixContext: {
          reproSteps: "Run the repository rule's existing test fixture.",
          rootCause: "A parsed field was not validated before use.",
          fixApproach: "Reject the invalid field in the existing validator.",
        } },
      });
    }
    if (tool === "reviewDesignDoc") return reviewDesignDoc(args, userId);
    return { success: true };
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("Build Studio ideate for first-party scanner intake", () => {
  it("reaches plan with attributed authority and unchanged payload clearance", async () => {
    await expect(dispatchIdeateForApprovedBuild(request)).resolves.toMatchObject({ kind: "dispatched-success" });

    expect(mocks.bindings).toHaveBeenCalledWith("build-specialist");
    expect(mocks.stamp).toHaveBeenCalledWith(buildId, "ideate", expect.objectContaining({
      bindingId: "AB-governed", sourceExperimentTaskRunId: "TR-qualified",
    }));
    expect(mocks.config).toHaveBeenCalledWith(expect.objectContaining({ sensitivity: "confidential" }));
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ sensitivity: "confidential" }));
    expect(mocks.update).toHaveBeenCalledWith({ where: { buildId }, data: { phase: "plan" } });
    await vi.waitFor(() => expect(mocks.plan).toHaveBeenCalledWith(request));
  });

  it.each([
    { reason: "explicit human control", stop: () => mocks.regulatory.mockResolvedValue({ resolution: { ceiling: "supervised", humanControlRequired: true } }),
      evidence: "regulatory_ceiling_requires_human" },
    { reason: "a governed decision to escalate", stop: () => mocks.gate.mockReturnValue({ allowed: false, evaluation: { outcomeType: "escalate" }, operatorMessage: "Accountable human required" }),
      evidence: "Accountable human required" },
    { reason: "missing active authority", stop: () => mocks.bindings.mockResolvedValue([]), evidence: "active_pattern_binding_missing" },
    { reason: "stale promotion evidence", stop: () => mocks.bindings.mockResolvedValue([{ ...profile, authorityScope: { ...profile.authorityScope, evidenceFreshnessAt: "2000-01-01" } }]), evidence: "active_pattern_evidence_stale" },
    { reason: "an active binding for another corpus", stop: () => mocks.bindings.mockResolvedValue([{ ...profile, authorityScope: { ...profile.authorityScope, taskCorpusKeys: ["other-repository"] } }]), evidence: "active_pattern_scope_mismatch" },
    { reason: "a marker without canonical intake provenance", stop: () => mocks.origin.mockResolvedValue(null), evidence: "Needs your decision" },
    { reason: "an edit after intake", stop: () => mocks.backlog.mockResolvedValue({ ...item, body: `${body}\n\nRevoke customer credentials` }), evidence: "Needs your decision" },
    { reason: "explicit confidential classification", stop: () => mocks.backlog.mockResolvedValue({ ...item, sensitivity: "confidential" }), evidence: "Needs your decision" },
    { reason: "another repository", stop: () => mocks.commission.mockResolvedValue({ commissioned: true, repo: { owner: "another", name: "project" } }), evidence: "Needs your decision" },
    { reason: "a closed finding", stop: () => mocks.origin.mockResolvedValue({ payload: { ...origin.payload, source: { ...origin.payload.source, state: "closed" } } }), evidence: "Needs your decision" },
    { reason: "larger work", stop: () => mocks.backlog.mockResolvedValue({ ...item, effortSize: "medium" }), evidence: "Needs your decision" },
  ])("holds for $reason", async ({ stop, evidence }) => {
    stop();
    await expect(dispatchIdeateForApprovedBuild(request)).resolves.toMatchObject({
      kind: "dispatched-failure", error: expect.stringContaining(evidence),
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
