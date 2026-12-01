import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/inference/routed-inference", () => ({
  routeAndCall: vi.fn(),
  previewRoute: vi.fn(),
}));
vi.mock("@/lib/routing/local-provider-capacity", () => ({
  inspectLocalProviderCapacity: vi.fn(),
}));
vi.mock("./semantic-review-source-sensitivity", () => ({
  INTERNAL_SEMANTIC_REVIEW_ROUTE: { sensitivity: "internal", workroomPayloadCeiling: "internal" },
  resolveSemanticReviewRoute: vi.fn(async () => ({ sensitivity: "internal", workroomPayloadCeiling: "internal" })),
}));

import { makeContract, makeEndpoint } from "@/lib/routing/__fixtures__/pipeline-v2-fixtures";
import { getExclusionReasonV2, routeEndpointV2 } from "@/lib/routing/pipeline-v2";
import { WorkroomPayloadBoundaryError } from "@/lib/routing/inference-error";
import { previewRoute, routeAndCall } from "@/lib/inference/routed-inference";
import { buildEffectiveRequestContract, buildInitialRouteContext } from "@/lib/inference/route-contract-builder";
import { inspectLocalProviderCapacity } from "@/lib/routing/local-provider-capacity";
import { dispatchRoutedSemanticReview, previewRoutedSemanticReview } from "./routed-semantic-review";
import { resolveSemanticReviewRoute } from "./semantic-review-source-sensitivity";
import { screenInferencePayload } from "@/lib/inference/data-screening/screen-inference-payload";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(inspectLocalProviderCapacity).mockResolvedValue({ available: true, reason: null });
});

describe("routed semantic review", () => {
  it("previews both required reviewer branches using the exact dispatch inputs and identifies excluded endpoints", async () => {
    const prompt = "Synthetic saved review artifact";
    const context = { strategyProfile: "high-assurance", reviewerId: "change-reviewer",
      specialistIds: ["AGT-181"], surface: "external" } as const;
    const dispatchContext = { ...context, specialistIds: [...context.specialistIds] };
    const manifests = [
      makeEndpoint({ id: "clearance", sensitivityClearance: ["public"] }),
      makeEndpoint({ id: "short-context", maxContextTokens: 2048 }),
    ];
    vi.mocked(previewRoute).mockImplementation(async (_messages, sensitivity, options) => {
      const contract = makeContract({ sensitivity: sensitivity === "internal" ? sensitivity : "internal",
        residencyPolicy: "any_enabled", minContextTokens: options?.agentMinimumContextTokens });
      const decision = await routeEndpointV2(manifests, contract, [], [], { skipRecipe: true, capacityByProvider: new Map() });
      return { contract, decision, selectedManifest: null };
    });
    const branches = await previewRoutedSemanticReview(prompt, dispatchContext);
    expect(routeAndCall).not.toHaveBeenCalled();
    expect(branches.map(branch => branch.agentId)).toEqual(["change-reviewer", "AGT-181"]);
    for (const branch of branches) expect(branch).toMatchObject({ selectedEndpoint: null,
      sensitivity: "internal", residencyPolicy: "any_enabled",
      endpoints: expect.arrayContaining([
        expect.objectContaining({ endpointId: "clearance", reason: expect.stringMatching(/clearance/i) }),
        expect.objectContaining({ endpointId: "short-context", reason: expect.stringMatching(/context/i) }),
      ]),
    });
    vi.mocked(routeAndCall).mockResolvedValue({ content: "{}" } as never);
    await dispatchRoutedSemanticReview(prompt, dispatchContext);
    expect(vi.mocked(previewRoute).mock.calls).toEqual(vi.mocked(routeAndCall).mock.calls.map(
      ([messages, screeningSystemPrompt, sensitivity, options]) => [messages, sensitivity, { ...options, screeningSystemPrompt }, "fresh"],
    ));
    expect(JSON.stringify(branches)).not.toContain(prompt);
  });
  it("returns a boundary refusal instead of a provider or capacity failure", async () => {
    const refusal = new WorkroomPayloadBoundaryError("internal", "confidential");
    refusal.providerDispatch = "not-started";
    vi.mocked(routeAndCall).mockRejectedValueOnce(refusal);
    const result = await dispatchRoutedSemanticReview("scoped review", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: [], surface: "external",
      capsuleId: "WC-PLATFORM",
    }, undefined, undefined, async () => ({ sensitivity: "development", workroomPayloadCeiling: "internal" }));
    expect(result).toMatchObject({ decision: "inconclusive", inconclusiveReason: "review-workroom-payload-boundary" });
    expect(result.summary).toContain("only admitted evidence");
    expect(routeAndCall).toHaveBeenCalledWith(expect.any(Array), expect.any(String), "development",
      expect.objectContaining({ workroomPayloadCeiling: "internal" }));
  });

  it("retains the canonical capacity reason when both required branches defer", async () => {
    const result = await dispatchRoutedSemanticReview("immutable diff", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-181"], surface: "external",
    }, async () => ({ decision: "inconclusive", issues: [], summary: "No provider work began.",
      inconclusiveReason: "review-capacity-deferred" }));
    expect(result).toMatchObject({ decision: "inconclusive", inconclusiveReason: "review-capacity-deferred" });
    expect(result.summary).toContain("2 required semantic review branches");
    expect(routeAndCall).not.toHaveBeenCalled();
  });

  it.each(["unparseable-review-response", "review-branch-incomplete", "review-endpoint-ineligible"])(
    "preserves a mixed %s reason rather than qualifying it as capacity-only", async reason => {
      const result = await dispatchRoutedSemanticReview("immutable diff", {
        strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-181"], surface: "external",
      }, async agent => ({ decision: "inconclusive", issues: [], summary: "Required branch remains unresolved.",
        inconclusiveReason: agent === "change-reviewer" ? "review-capacity-deferred" : reason }));
      expect(result.decision).toBe("inconclusive");
      expect(result.inconclusiveReason).not.toBe("review-capacity-deferred");
      expect(result.inconclusiveReason).toContain(reason);
      expect(routeAndCall).not.toHaveBeenCalled();
    },
  );

  it.each(["external", "build-studio"] as const)("keeps the internal floor when the reviewed room is unknown on %s", async (surface) => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Completed review." }),
    } as never);
    await dispatchRoutedSemanticReview("export function normalizePaths(paths: string[]) { return paths.filter(Boolean); }", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-181"], surface,
    });
    expect(routeAndCall).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(routeAndCall).mock.calls) {
      expect(call[3]?.activityContract?.tokenEnvelope.maxOutputTokens).toBe(16384);
    }
    for (const [messages, systemPrompt, sensitivity] of vi.mocked(routeAndCall).mock.calls) {
      const screened = screenInferencePayload({ messages, systemPrompt, taskType: "build-review", routeContext: { sensitivity } });
      expect(screened.receipt.classifiedDataClasses).toContain("source-code");
      expect(sensitivity).toBe("internal");
      expect(screened.routeContext.sensitivity).toBe("confidential");
      expect(screened.receipt.measuredSensitivity).toBe("confidential");
    }
  });

  const platformRoom = vi.fn(async (_capsuleId: string | undefined) => "development" as const);
  const review = (artifact: string, room: (capsuleId: string | undefined) => Promise<"development" | "internal" | "confidential" | "restricted">) =>
    dispatchRoutedSemanticReview(artifact, {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-181"], surface: "external", capsuleId: "WC-PLATFORM",
    }, undefined, undefined, async (capsuleId) => {
      const sensitivity = await room(capsuleId);
      return { sensitivity, workroomPayloadCeiling: sensitivity === "development" ? "internal" : sensitivity };
    });

  it("routes a platform room's source diff as development, so every cleared provider is eligible (BI-9F620FE1)", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Completed review." }),
    } as never);
    await review("export function normalizePaths(paths: string[]) { return paths.filter(Boolean); }", platformRoom);
    expect(platformRoom).toHaveBeenCalledWith("WC-PLATFORM");
    expect(routeAndCall).toHaveBeenCalledTimes(2);
    for (const [messages, systemPrompt, sensitivity] of vi.mocked(routeAndCall).mock.calls) {
      expect(sensitivity).toBe("development");
      const screened = screenInferencePayload({ messages, systemPrompt, taskType: "build-review", routeContext: { sensitivity } });
      expect(screened.receipt.measuredSensitivity).toBe("public");
      expect(screened.routeContext.residencyPolicy).not.toBe("local_only");
    }
  });

  it("hands the room's repository record to routing, so the diff is screened by that repository (BI-FC94F754)", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Completed review." }),
    } as never);
    const sourceCodeProvenance = { repository: "OpenDigitalProductFactory/opendigitalproductfactory", visibility: "public" as const };
    await dispatchRoutedSemanticReview("export function normalizePaths(paths: string[]) { return paths.filter(Boolean); }", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-181"], surface: "external", capsuleId: "WC-PLATFORM",
    }, undefined, undefined, async () => ({ sensitivity: "development", workroomPayloadCeiling: "internal", sourceCodeProvenance }));
    expect(routeAndCall).toHaveBeenCalledTimes(2);
    for (const [messages, systemPrompt, sensitivity, options] of vi.mocked(routeAndCall).mock.calls) {
      expect(options?.sourceCodeProvenance).toEqual(sourceCodeProvenance);
      const screened = screenInferencePayload({
        messages, systemPrompt, taskType: "build-review", routeContext: { sensitivity }, sourceCodeProvenance,
      });
      expect(screened.receipt).toMatchObject({ measuredSensitivity: "public", sourceCodeVisibility: "public" });
    }
  });

  it.each([
    'const apiKey = "sk-ant-api03-REDACTEDLOOKINGSECRETVALUE";',
    'export const employeeRecord = { salary: 92000, ssn: "123-45-6789" };',
    'export const taxPayment = { routingNumber: "021000021", accountNumber: "5512338891" };',
  ])("still keeps protected data in a platform room's diff local-only: %s", async (artifact) => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Screening fixture." }),
    } as never);
    await review(artifact, platformRoom);
    const [messages, systemPrompt, sensitivity] = vi.mocked(routeAndCall).mock.calls[0]!;
    const screened = screenInferencePayload({ messages, systemPrompt, taskType: "build-review", routeContext: { sensitivity } });
    expect(screened.routeContext.residencyPolicy).toBe("local_only");
  });

  it("keeps a confidential room's review confidential", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Completed review." }),
    } as never);
    await review("export function normalizePaths(paths: string[]) { return paths.filter(Boolean); }", async () => "confidential");
    for (const [messages, systemPrompt, sensitivity] of vi.mocked(routeAndCall).mock.calls) {
      expect(sensitivity).toBe("confidential");
      const screened = screenInferencePayload({ messages, systemPrompt, taskType: "build-review", routeContext: { sensitivity } });
      expect(screened.routeContext.sensitivity).toBe("confidential");
    }
  });

  it.each([
    'const apiKey = "sk-ant-api03-REDACTEDLOOKINGSECRETVALUE";',
    'export const employeeRecord = { salary: 92000, ssn: "123-45-6789" };',
  ])("retains protected-data screening inside a development diff: %s", async (artifact) => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Screening fixture." }),
    } as never);
    await dispatchRoutedSemanticReview(artifact, {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: [], surface: "external",
    });
    const [messages, systemPrompt, sensitivity] = vi.mocked(routeAndCall).mock.calls[0]!;
    const screened = screenInferencePayload({ messages, systemPrompt, taskType: "build-review", routeContext: { sensitivity } });
    expect(screened.routeContext).toMatchObject({ sensitivity: "restricted", residencyPolicy: "local_only" });
  });

  it("keeps financial identifiers in development fixtures local-only", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Screening fixture." }),
    } as never);
    await dispatchRoutedSemanticReview('export const taxPayment = { routingNumber: "021000021", accountNumber: "5512338891" };', {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: [], surface: "external",
    });
    const [messages, systemPrompt, sensitivity] = vi.mocked(routeAndCall).mock.calls[0]!;
    const screened = screenInferencePayload({ messages, systemPrompt, taskType: "build-review", routeContext: { sensitivity } });
    expect(screened.routeContext).toMatchObject({ sensitivity: "confidential", residencyPolicy: "local_only" });
  });

  it("does not accept a parseable verdict from a provider-truncated response", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({ truncated: true,
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Incomplete private response." }),
    } as never);
    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: [], surface: "external",
    });
    expect(result).toMatchObject({ decision: "inconclusive", issues: [], inconclusiveReason: "review-response-truncated" });
    expect(JSON.stringify(result)).not.toContain("private");
  });
  it("preserves a reviewer's evidence mismatch instead of calling it capacity", async () => {
    vi.mocked(routeAndCall)
      .mockResolvedValueOnce({ content: JSON.stringify({ decision: "cannot-verify", issues: [],
        summary: "Visible checkout is f3517a3; supplied change is 7d63c18." }) } as never)
      .mockResolvedValueOnce({ content: JSON.stringify({ decision: "pass", issues: [], summary: "Architecture passes." }) } as never);
    const result = await dispatchRoutedSemanticReview("immutable diff", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-181"], surface: "external",
    });
    expect(result.decision).toBe("inconclusive");
    expect(result.summary).toContain("change-reviewer");
    expect(result.summary).toContain("Visible checkout is f3517a3");
    expect(result.summary).not.toContain("capacity");
    expect(result.issues).toEqual([]);
  });

  it("admits prompt-only text endpoints for the reviewer and every specialist", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Completed review." }),
    } as never);
    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer",
      specialistIds: ["AGT-903", "AGT-902", "AGT-131", "AGT-181"], surface: "external",
    });
    expect(result.decision).toBe("pass");
    expect(routeAndCall).toHaveBeenCalledTimes(5);
    for (const [messages, , sensitivity, options] of vi.mocked(routeAndCall).mock.calls) {
      if (sensitivity === undefined) throw new Error("Reviewer sensitivity must be explicit.");
      expect(options).toMatchObject({ interactionMode: "sync", requiresStreaming: false });
      expect(options?.activityContract?.tokenEnvelope.maxOutputTokens).toBe(16384);
      expect(options?.agentMinimumContextTokens).toBeGreaterThan(16384);
      const routeContext = buildInitialRouteContext({ sensitivity, options,
        posture: null, localOnlyInference: false });
      const contract = await buildEffectiveRequestContract({ taskType: "build-review",
        messages, tools: undefined, routeContext, options, taskRequirement: null });
      const textEndpoint = makeEndpoint({
        sensitivityClearance: [sensitivity],
        supportsStructuredOutput: false,
        capabilities: { ...makeEndpoint().capabilities, structuredOutput: false },
      });
      expect(getExclusionReasonV2(textEndpoint, contract)).toBeNull();
      expect(getExclusionReasonV2(textEndpoint, { ...contract, requiresStrictSchema: true }))
        .toBe("Missing required capability: structuredOutput");
      expect(getExclusionReasonV2({
        ...textEndpoint, eligibilityExclusionReason: "provider capacity quota_resets_at",
      }, contract)).toBe("provider capacity quota_resets_at");
      expect(contract).toMatchObject({ interactionMode: "sync", requiresStreaming: false, requiresStrictSchema: false });
    }
  });

  it("reuses a checkpointed reviewer branch and dispatches only the missing specialist", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({ content: JSON.stringify({ decision: "pass", issues: [], summary: "Specialist pass." }) } as never);
    const checkpoint = vi.fn(async (id: string, execute: () => Promise<unknown>) => id === "change-reviewer"
      ? { decision: "pass", issues: [], summary: "Verified stored branch." } : execute());
    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-903"], surface: "external",
    }, checkpoint as never);
    expect(result.decision).toBe("pass");
    expect(checkpoint.mock.calls.map(([id]) => id)).toEqual(["change-reviewer", "AGT-903"]);
    expect(routeAndCall).toHaveBeenCalledOnce();
    expect(vi.mocked(routeAndCall).mock.calls[0]![3]).toMatchObject({ agentId: "AGT-903" });
  });

  it("preserves the failed branch and safe diagnostics in the combined receipt", async () => {
    vi.mocked(routeAndCall)
      .mockResolvedValueOnce({ content: JSON.stringify({ decision: "pass", issues: [], summary: "Pass." }) } as never)
      .mockResolvedValueOnce({ content: "private malformed response" } as never);
    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-903"], surface: "external",
    });
    expect(result).toMatchObject({ decision: "inconclusive", parseDiagnostics: [
      { agentId: "AGT-903", stage: "missing-json" },
    ] });
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("reports an unsupported required specialist instead of silently claiming completion", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({ content: JSON.stringify({ decision: "pass", issues: [], summary: "Pass." }) } as never);
    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: ["AGT-UNKNOWN"], surface: "external",
    });
    expect(result.decision).toBe("inconclusive");
    expect(result.inconclusiveReason).toContain("unsupported-required-specialist");
    expect(routeAndCall).not.toHaveBeenCalled();
  });

  it("runs the Change Reviewer and requested specialist as independent branches", async () => {
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Pass." }),
    } as never);

    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance",
      reviewerId: "change-reviewer",
      specialistIds: ["AGT-903"],
      surface: "external",
    });

    expect(routeAndCall).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(routeAndCall).mock.calls) {
      expect(call[2]).toBe("internal");
    }
    expect(result.decision).toBe("pass");
  });

  it("classifies an incomplete required branch as infrastructure-inconclusive", async () => {
    vi.mocked(routeAndCall)
      .mockResolvedValueOnce({
        content: JSON.stringify({ decision: "pass", issues: [], summary: "Pass." }),
      } as never)
      .mockRejectedValueOnce(new Error("specialist unavailable"));

    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance",
      reviewerId: "change-reviewer",
      specialistIds: ["AGT-903"],
      surface: "build-studio",
    });

    expect(result.decision).toBe("inconclusive");
    expect(result.inconclusiveReason).toContain("review-branch-capacity-or-transport-failure");
    expect(result.issues).toEqual([]);
  });

  it.each([
    "local-ci-active-capacity-reservation",
    "local-ci-queued-capacity-reservation",
    "local-ci-capacity-reservation-unavailable",
  ] as const)("allows eligible remote review despite %s", async (reason) => {
    vi.mocked(inspectLocalProviderCapacity).mockResolvedValue({
      available: false,
      reason,
    });
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Pass." }),
    } as never);

    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance",
      reviewerId: "change-reviewer",
      specialistIds: ["AGT-181"],
      surface: "external",
    });

    expect(result.decision).toBe("pass");
    expect(routeAndCall).toHaveBeenCalledTimes(2);
    expect(inspectLocalProviderCapacity).not.toHaveBeenCalled();
  });

  it("does not defer review for an unrelated nonproduction lease", async () => {
    vi.mocked(inspectLocalProviderCapacity).mockResolvedValue({ available: true, reason: null });
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Pass." }),
    } as never);

    const result = await dispatchRoutedSemanticReview("review this", {
      strategyProfile: "high-assurance",
      reviewerId: "change-reviewer",
      specialistIds: [],
      surface: "external",
    });

    expect(result.decision).toBe("pass");
    expect(routeAndCall).toHaveBeenCalledOnce();
  });

  // BI-3D5AC133: a diff the server read from source is offered for publication proof.
  it("hands a server-read diff to the route resolver and its published provenance to the screen", async () => {
    const serverRead = { artifact: "diff --git a/x b/x", baseSha: "a".repeat(40), headSha: "b".repeat(40),
      baseTreeHash: "c".repeat(40), headTreeHash: "d".repeat(40) };
    const provenance = { repository: "OpenDigitalProductFactory/opendigitalproductfactory", visibility: "public" as const,
      publishedText: [serverRead.artifact] };
    vi.mocked(resolveSemanticReviewRoute).mockResolvedValueOnce({ sensitivity: "development", workroomPayloadCeiling: "internal", sourceCodeProvenance: provenance });
    vi.mocked(routeAndCall).mockResolvedValue({
      content: JSON.stringify({ decision: "pass", issues: [], summary: "Published diff." }),
    } as never);
    await dispatchRoutedSemanticReview(`CODE CHANGES:\n${serverRead.artifact}`, {
      strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: [], surface: "external",
      capsuleId: "WC-1", serverRead,
    });
    expect(resolveSemanticReviewRoute).toHaveBeenCalledWith("WC-1", {}, serverRead);
    expect(vi.mocked(routeAndCall).mock.calls[0]![3]).toMatchObject({ sourceCodeProvenance: provenance, workroomPayloadCeiling: "internal" });
  });
});
