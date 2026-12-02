import { describe, expect, it } from "vitest";
import { validReassessmentPolicyShape, parseReassessmentPolicy, parsePresentReassessmentRelation, reassessmentPolicyDigest, type ReassessmentPolicy } from "./mcp-task-reassessment-policy";
import { parseRemoteTaskSubmitParams } from "./mcp-task-submit-params";
import { REMOTE_TASK_REQUEST_DIGEST_VERSION, remoteTaskRequestDigest, remoteTaskRequestMatches } from "./mcp-task-capacity-contract";

const digest = "a".repeat(64);
const policy: ReassessmentPolicy = {
  schemaVersion: 1, subjectItemId: "BI-285EF102", maxAssessments: 2,
  historicalConsumption: "retain-unknown", currentLimits: "normal-recorded", originalReplay: false,
  operatorEvidenceActivityIds: ["evidence-1", "evidence-2"],
  requirements: [
    { gate: "design-spec", originalRequestDigest: digest, maxAssessments: 1 },
    { gate: "spec-approval", originalRequestDigest: "b".repeat(64), maxAssessments: 1 },
  ],
};
const document = (value: unknown) => `Scope\n\n\`\`\`review-reassessment-policy-v1\n${JSON.stringify(value)}\n\`\`\`\n`;
export const relation = {
  schemaVersion: 1, authorizationItemId: "BI-7906C73E", baselineId: "baseline-current",
  policyDigest: digest, originalTaskRunId: "TR-MCP-original", originalRequestDigest: digest,
  predecessorTaskRunIds: ["TR-MCP-original"],
  authorityArtifact: { kind: "repo-blob-at-commit", repositoryFullName: "owner/repo", commitSha: "c".repeat(40),
    path: "docs/spec.md", providerBlobId: "d".repeat(40) },
};

describe("approved immutable reassessment policy", () => {
  it("accepts exactly one explicit bounded policy without supplying current limits", () => {
    expect(parseReassessmentPolicy(document(policy))).toEqual(policy);
    expect(reassessmentPolicyDigest(policy)).toMatch(/^[a-f0-9]{64}$/);
  });
  it.each([
    "", document(policy) + document(policy), document({ ...policy, maxAssessments: 3 }),
    document({ ...policy, originalReplay: true }), document({ ...policy, currentLimits: "waived" }),
    document({ ...policy, extra: "grant" }), document({ ...policy, operatorEvidenceActivityIds: [] }),
    document({ ...policy, requirements: [policy.requirements[0], policy.requirements[0]] }),
    document({ ...policy, requirements: [{ ...policy.requirements[0], maxAssessments: 2 }] }),
    document({ ...policy, historicalConsumption: "zero" }),
    document({ ...policy, subjectItemId: "BI-unrelated" }),
    document({ ...policy, requirements: [{ ...policy.requirements[0], originalRequestDigest: "unknown" }] }),
    "```review-reassessment-policy-v1\n{\n```",
    document(policy).replace('"schemaVersion":1', '"schemaVersion":0,"schemaVersion":1'),
    document(policy).replace('"maxAssessments":1', '"maxAssessments":0,"maxAssessments":1'),
    document(policy) + "\n```review-reassessment-policy-v1\n{",
  ])("refuses absent, ambiguous or expanded authority", (source) => {
    expect(parseReassessmentPolicy(source)).toBeNull();
  });
});

describe("closed S5 policy version", () => {
  const single = { ...policy, schemaVersion: 2, subjectItemId: "BI-348CC53B", maxAssessments: 1,
    requirements: [policy.requirements[1]] };
  const v2 = (value: unknown) => document(value).replaceAll("review-reassessment-policy-v1", "review-reassessment-policy-v2");
  it("accepts only the explicitly versioned single spec approval", () => {
    expect(parseReassessmentPolicy(v2(single))).toEqual(single);
    expect(parseReassessmentPolicy(document(single))).toBeNull();
  });
  it.each([
    { ...single, subjectItemId: "BI-285EF102" },
    { ...single, maxAssessments: 2 },
    { ...single, requirements: policy.requirements },
    { ...single, requirements: [policy.requirements[0]] },
    { ...single, originalReplay: true },
  ])("rejects expanded S5 authority", value => expect(parseReassessmentPolicy(v2(value))).toBeNull());
  it.each([
    { ...single, extra: true }, { ...single, originalReplay: true },
    { ...single, historicalConsumption: "zero" }, { ...single, currentLimits: "waived" },
    { ...single, operatorEvidenceActivityIds: [] }, { ...single, operatorEvidenceActivityIds: ["x", "x"] },
    { ...single, requirements: [{ ...single.requirements[0], originalRequestDigest: "invalid" }] },
    { ...single, requirements: [{ ...single.requirements[0], maxAssessments: 2 }] },
    { ...policy, requirements: [policy.requirements[0], policy.requirements[0]] },
  ])("shared validator refuses malformed full structure", value => {
    expect(validReassessmentPolicyShape(value)).toBe(false);
  });
  it("rejects mixed recognized version blocks", () => {
    expect(parseReassessmentPolicy(document(policy) + v2(single))).toBeNull();
  });
});

describe("closed E2 policy version", () => {
  const exact = { ...policy, schemaVersion: 3, subjectItemId: "BI-A3D63948", maxAssessments: 1,
    operatorEvidenceActivityIds: ["cmx2m70b905x60epkmqayfpqz"],
    requirements: [{ gate: "spec-approval", maxAssessments: 1,
      originalRequestDigest: "80aa6de75a96d506ce9929be59a5cd3fdb0582cccf3338af49baa34cfef6b46b" }],
  };
  const doc = (value: unknown) => document(value).replace("policy-v1", "policy-v3");
  it("accepts the exact E2 policy in the immutable decoder and transactional validator", () => {
    expect(parseReassessmentPolicy(doc(exact))).toEqual(exact);
    expect(validReassessmentPolicyShape(exact)).toBe(true);
  });
  it.each([
    { ...exact, subjectItemId: "BI-348CC53B" },
    { ...exact, requirements: [{ ...exact.requirements[0], gate: "design-spec" }] },
    { ...exact, requirements: [{ ...exact.requirements[0], originalRequestDigest: digest }] },
    { ...exact, maxAssessments: 2 },
    { ...exact, originalReplay: true },
  ])("rejects substituted E2 authority", value => {
    expect(parseReassessmentPolicy(doc(value))).toBeNull();
    expect(validReassessmentPolicyShape(value)).toBe(false);
  });
  it("rejects mixed recognized versions and duplicate keys", () => {
    expect(parseReassessmentPolicy(document(policy) + doc(exact))).toBeNull();
    expect(parseReassessmentPolicy(doc(exact).replace('"schemaVersion":3', '"schemaVersion":2,"schemaVersion":3'))).toBeNull();
  });
});

describe("server-issued present relation decoder", () => {
  it("retains the original and immutable approval identity", () => {
    expect(parsePresentReassessmentRelation(relation)).toEqual(relation);
    expect(JSON.stringify(parsePresentReassessmentRelation(relation))).toBe(JSON.stringify(relation));
  });
  it("reconstructs the same accepted digest after persisted JSON object keys are reordered", () => {
    const issued = reviewRequest(relation);
    const persisted = reorderObjectKeys(JSON.parse(JSON.stringify(issued)));
    expect(JSON.stringify(persisted.initiativeReviewBinding!.presentReassessment)).not.toBe(JSON.stringify(relation));
    const decoded = parseRemoteTaskSubmitParams(persisted);
    if (typeof decoded === "string") throw new Error(decoded);
    expect(decoded).toEqual(issued);
    expect(remoteTaskRequestDigest(decoded)).toBe(remoteTaskRequestDigest(issued));
    expect(remoteTaskRequestMatches({ requestDigestVersion: 2, requestDigest: remoteTaskRequestDigest(issued) }, decoded)).toBe(true);
    expect(JSON.stringify(decoded.initiativeReviewBinding!.presentReassessment)).toBe(JSON.stringify(relation));
  });
  it("keeps the pre-existing versioned and historical original review digests unchanged", () => {
    const original = reviewRequest();
    expect(REMOTE_TASK_REQUEST_DIGEST_VERSION).toBe(2);
    expect(remoteTaskRequestDigest(original)).toBe("8d59201d713548aa1590e315f6ec379844dd4a67842bc7128e410d84c04c2813");
    expect(remoteTaskRequestMatches({ requestDigestVersion: 1, requestedThreadId: null,
      requestDigest: "ac1686d87b59d970a824cf72ce8c17b231c43841c084982aab2a35fc9f4123e0" }, original)).toBe(true);
  });
  it.each([
    { ...relation, originalRequestDigest: "unknown" },
    { ...relation, predecessorTaskRunIds: [] },
    { ...relation, predecessorTaskRunIds: ["TR-MCP-other"] },
    { ...relation, predecessorTaskRunIds: ["TR-MCP-original", "TR-MCP-original"] },
    { ...relation, authorityArtifact: { ...relation.authorityArtifact, commitSha: "main" } },
    { ...relation, authorityArtifact: { ...relation.authorityArtifact, path: "../secret" } },
    { ...relation, authorityArtifact: { ...relation.authorityArtifact, callerApproved: true } },
    { ...relation, callerApproved: true },
  ])("refuses malformed or caller-expanded relation", (value) => {
    expect(parsePresentReassessmentRelation(value)).toBeNull();
  });
});

describe("bounded v4 architecture and plan policy", () => {
  const v4 = (value: unknown) => document(value).replace("policy-v1", "policy-v4");
  const base = { ...policy, schemaVersion: 4, maxAssessments: 1, subjectItemId: "BI-AA1100BB",
    requirements: [{ gate: "architecture-review", originalRequestDigest: digest, mode: "same-blob", maxAssessments: 1,
      workroomId: "WC-AABBCCDD", expectedCurrentBaselineId: null, currentArtifact: relation.authorityArtifact }] };
  it.each(["same-blob", "changed-blob"])("permits the explicitly selected %s mode, not an implicit retry", mode => {
    const value = { ...base, requirements: [{ ...base.requirements[0], mode }] };
    expect(parseReassessmentPolicy(v4(value))).toEqual(value);
  });
  it("requires the exact plan baseline and refuses mixed policy versions", () => {
    const requirement = { ...base.requirements[0], gate: "plan-review" };
    expect(parseReassessmentPolicy(v4({ ...base, requirements: [requirement] }))).toBeNull();
    const plan = { ...base, requirements: [{ ...requirement, expectedCurrentBaselineId: "baseline-current" }] };
    expect(parseReassessmentPolicy(v4(plan))).toEqual(plan);
    expect(parseReassessmentPolicy(v4(plan) + document(policy))).toBeNull();
  });
  it.each([{ gate: "spec-approval" }, { mode: undefined }, { mode: "retry" }, { workroomId: "WC-untrusted" },
    { currentArtifact: { ...relation.authorityArtifact, providerBlobId: "stale" } }])("rejects an incomplete or widened requirement", delta => {
    expect(parseReassessmentPolicy(v4({ ...base, requirements: [{ ...base.requirements[0], ...delta }] }))).toBeNull();
  });
  it("keeps the successor mode in normalized request bytes and prohibits extra original IDs", () => {
    const successor = { ...relation, schemaVersion: 2, mode: "same-blob" };
    expect(parsePresentReassessmentRelation(successor)).toEqual(successor);
    expect(parsePresentReassessmentRelation({ ...successor, predecessorTaskRunIds: [...relation.predecessorTaskRunIds, "TR-other"] })).toBeNull();
  });
});

function reviewRequest(presentReassessment?: typeof relation) {
  const parsed = parseRemoteTaskSubmitParams({ agentId: "fixture-reviewer", routeContext: "/build", title: "Exact review",
    objective: "Review immutable artifact", prompt: "Read then review", idempotencyKey: "fixture-original", riskClass: "bounded-write",
    threadId: null, collaborationKind: "handoff", authorityScope: ["backlog-item:BI-285EF102", "tool:read_source_at_version", "tool:record_initiative_design_review"],
    initiativeReviewBinding: { writerToolName: "record_initiative_design_review", itemId: "BI-285EF102", gate: "design-spec", expectedCurrentBaselineId: null,
      ...(presentReassessment ? { presentReassessment } : {}), artifactRef: relation.authorityArtifact } });
  if (typeof parsed === "string") throw new Error(parsed);
  return parsed;
}

// JSONB does not retain JavaScript insertion order. Deliberately reorder every
// object, including the nested artifact, without changing any authority value.
function reorderObjectKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reorderObjectKeys) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .sort(([left], [right]) => left.length - right.length || left.localeCompare(right))
    .map(([key, entry]) => [key, reorderObjectKeys(entry)])) as T;
  return value;
}
