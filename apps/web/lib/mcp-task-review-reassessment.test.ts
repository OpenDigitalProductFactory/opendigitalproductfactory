import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { presentReassessmentPacket, readApprovedReassessmentPolicy, revalidateApprovedReassessmentPolicy,
  type ApprovedReassessmentPolicy, type AuthorizedReassessmentOriginal } from "./mcp-task-review-reassessment";
import { parseInitiativeReviewBinding } from "./mcp-task-review-contract";
import { reassessmentPolicyDigest, reassessmentWriter, type SuccessorGate } from "./mcp-task-reassessment-policy";

const artifact = { kind: "repo-blob-at-commit", repositoryFullName: "owner/repo", commitSha: "a".repeat(40), path: "docs/design.md", providerBlobId: "" };
const policy = { schemaVersion: 1, subjectItemId: "BI-285EF102", maxAssessments: 2,
  historicalConsumption: "retain-unknown", currentLimits: "normal-recorded", originalReplay: false,
  operatorEvidenceActivityIds: ["operator-1", "operator-2"], requirements: [
    { gate: "design-spec", originalRequestDigest: "a".repeat(64), maxAssessments: 1 },
    { gate: "spec-approval", originalRequestDigest: "b".repeat(64), maxAssessments: 1 }] };
const bytes = Buffer.from(`\`\`\`review-reassessment-policy-v1\n${JSON.stringify(policy)}\n\`\`\`\n`);
const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
artifact.providerBlobId = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
function fixture() {
  const baseline = { baselineId: "baseline-current", supersedesBaselineId: null, artifactRef: artifact,
    artifactDigest: digest, approvalReceiptId: "approval" };
  const receipt = { schemaVersion: 1, receiptId: "approval", decision: "pass", gate: "spec-approval", artifactRef: artifact, artifactDigest: digest,
    subject: { kind: "backlog-item", id: "BI-7906C73E" }, policyVersion: "initiative-v1", artifactAuthorRef: "principal:author|agent:author",
    reviewerPrincipalId: "reviewer", reviewerAgentId: "AGT-REVIEW", authorityDecisionId: "allow-review", reason: "Independently approved", findingRefs: [], resolvedFindingRefs: [],
    authoritySnapshot: { decision: "allow", effectiveHumanCapability: "manage_backlog", effectiveAgentGrant: "initiative_design_write", tokenScope: "write",
      organizationId: "platform", actionKey: "record_initiative_design_review", policyVersion: "authority-v1" } };
  const rows = [{ id: "baseline-row", kind: "initiative_scope_baseline", payload: baseline }];
  const evidence = [{ id: "operator-1", kind: "evidence", backlogItemId: "authorization", recordedById: "human" },
    { id: "operator-2", kind: "evidence", backlogItemId: "subject", recordedById: "human" }];
  const db = {
    backlogItem: { findUnique: vi.fn(async ({ where }: { where: { itemId: string } }) => ({ id: where.itemId === "BI-7906C73E" ? "authorization" : "subject", itemId: where.itemId, organizationId: null })) },
    backlogItemActivity: { findMany: vi.fn(async ({ where }: { where: { kind?: string } }) => where.kind === "initiative_scope_baseline" ? rows : evidence),
      findUnique: vi.fn(async () => ({ kind: "initiative_gate_receipt", backlogItemId: "authorization", payload: receipt })) },
    initiativeArtifactRetentionPin: { findUnique: vi.fn(async () => ({ sourceKind: "repository_blob_archive", artifactLocator: artifact, artifactDigest: digest,
      documentBlob: { id: "blob", sha256: digest.slice(7), sizeBytes: bytes.length, storageKey: "content-addressed" } })) },
  };
  const readBlob = vi.fn(async () => bytes);
  return { db, rows, baseline, receipt, evidence, readBlob };
}
const input = { authorizationItemId: "BI-7906C73E", subjectItemId: "BI-285EF102", userId: "human" };

describe("current retained independent policy source", () => {
  it("reads approved retained bytes and preserves the explicit two requirement policy", async () => {
    const f = fixture();
    const result = await readApprovedReassessmentPolicy(input, { database: f.db as never, readBlob: f.readBlob });
    expect(result.policy).toEqual(policy);
    expect(result).toMatchObject({ baselineId: "baseline-current", authorityArtifact: artifact, artifactDigest: digest });
    expect(f.readBlob).toHaveBeenCalledOnce();
    await revalidateApprovedReassessmentPolicy(f.db as never, result, "human");
    expect(f.readBlob).toHaveBeenCalledOnce();
    await expect(revalidateApprovedReassessmentPolicy(f.db as never, JSON.parse(JSON.stringify(result)), "human"))
      .rejects.toThrow("reassessment-policy-unproven");
  });
  it.each(["changed-bytes", "changed-blob", "missing-approval", "failed-approval", "missing-evidence", "wrong-owner", "ambiguous-baseline"])("refuses %s before giving a policy", async problem => {
    const f = fixture();
    if (problem === "changed-bytes") f.readBlob.mockResolvedValue(Buffer.from("changed"));
    if (problem === "changed-blob") f.baseline.artifactRef = { ...artifact, providerBlobId: "c".repeat(40) };
    if (problem === "missing-approval") f.db.backlogItemActivity.findUnique.mockResolvedValue(null as never);
    if (problem === "failed-approval") f.receipt.decision = "fail";
    if (problem === "missing-evidence") f.evidence.pop();
    if (problem === "wrong-owner") f.evidence[0]!.recordedById = "other";
    if (problem === "ambiguous-baseline") f.rows.push({ ...f.rows[0]!, id: "another", payload: { ...f.baseline, baselineId: "baseline-other" } });
    await expect(readApprovedReassessmentPolicy(input, { database: f.db as never, readBlob: f.readBlob }))
      .rejects.toThrow(/reassessment-policy-unproven/);
  });
});

describe("exact current review succession packet", () => {
  function successor(gate: SuccessorGate, mode: "same-blob" | "changed-blob") {
    const subject = "BI-0088CCDD", workroomId = "WC-AABB1122", originalRequestDigest = "d".repeat(64);
    const old = { ...artifact, kind: "repo-blob-at-commit" as const, providerBlobId: "e".repeat(40) };
    const current = mode === "changed-blob" ? { ...old, commitSha: "c".repeat(40), providerBlobId: "f".repeat(40) } : old;
    const expectedCurrentBaselineId = gate === "plan-review" ? "baseline-current-plan" : null;
    const authority: ApprovedReassessmentPolicy["policy"] = { schemaVersion: 4, subjectItemId: subject,
      historicalConsumption: "retain-unknown", currentLimits: "normal-recorded", originalReplay: false, maxAssessments: 1, operatorEvidenceActivityIds: ["operator"],
      requirements: [{ gate, mode, originalRequestDigest, maxAssessments: 1, currentArtifact: current, expectedCurrentBaselineId, workroomId }] };
    const proof: ApprovedReassessmentPolicy = { policy: authority, policyDigest: reassessmentPolicyDigest(authority), baselineId: "baseline-authorization",
      authorizationItemId: "BI-7906C73E", authorityArtifact: { ...artifact, kind: "repo-blob-at-commit" },
      artifactDigest: digest, authorizationRowId: "authorization", subjectRowId: "subject" };
    const writerToolName = reassessmentWriter(gate)!;
    const taskRunId = "TR-original";
    const originals: AuthorizedReassessmentOriginal[] = [{ gate, taskRunId, requestDigest: originalRequestDigest,
      readback: { schemaVersion: 1, taskRunId, classification: "unknown", readOnly: true, replayAllowed: false, bounded: true,
        reason: "original-execution-proof-incomplete", missingProof: ["settlement"],
        observations: [{ source: "TaskRun.progressPayload.executionUncertainty", digest: "1".repeat(64),
          recordedAt: "2026-12-02T20:46:32.447Z", facts: { settlement: "unknown" } }],
        binding: { gate, itemId: subject, requestDigest: originalRequestDigest, checkpointUpdatedAt: "2026-12-02T20:56:00.466Z",
          attempt: 1, dispatchAttempt: 5, writerAttempt: 1, writerToolName, reviewerAgentId: "AGT-OLD", workroomId, artifactRef: old } } }];
    const baseBinding = { itemId: subject, writerToolName, gate, artifactRef: current, expectedCurrentBaselineId,
      workroomRef: { kind: "workroom-head", workroomId, repositoryFullName: current.repositoryFullName, branchName: "fix/source", headSha: current.commitSha } };
    return { proof, originals, packet: { requestKey: "server-original", initiativeReviewBinding: baseBinding }, old, current };
  }
  it.each([
    ["architecture-review", "changed-blob"],
    ["architecture-review", "same-blob"],
    ["plan-review", "changed-blob"],
  ] as const)("issues one stable distinct %s %s packet without replay metadata", (gate, mode) => {
    const fixture = successor(gate, mode);
    const issued = presentReassessmentPacket(fixture);
    expect(issued.requestKey).not.toBe(fixture.packet.requestKey);
    expect(issued).toEqual(presentReassessmentPacket(fixture));
    expect(issued).not.toHaveProperty("originalReviewRecoveryTarget");
    expect(parseInitiativeReviewBinding(issued.initiativeReviewBinding)).toMatchObject({
      gate, artifactRef: fixture.current, writerToolName: reassessmentWriter(gate),
      presentReassessment: { schemaVersion: 2, mode, originalTaskRunId: "TR-original" },
    });
    expect(fixture.originals[0]!.readback).toMatchObject({ classification: "unknown", replayAllowed: false, binding: { artifactRef: fixture.old } });
  });
  it("rejects an unchanged blob on changed-only authority, even at a different commit", () => {
    const f = successor("architecture-review", "changed-blob");
    f.originals[0]!.readback.binding!.artifactRef = { ...f.old, providerBlobId: f.current.providerBlobId };
    expect(() => presentReassessmentPacket(f)).toThrow("reassessment-source-changed");
  });
  it("rejects a stale baseline, wrong writer, or unobserved uncertainty", () => {
    const f = successor("plan-review", "same-blob");
    const withBinding = (patch: object) => ({ ...f, packet: { ...f.packet,
      initiativeReviewBinding: { ...f.packet.initiativeReviewBinding, ...patch } } });
    expect(() => presentReassessmentPacket(withBinding({ expectedCurrentBaselineId: "baseline-superseded" }))).toThrow();
    expect(() => presentReassessmentPacket(withBinding({ writerToolName: "record_initiative_architecture_review" }))).toThrow();
    f.originals[0]!.readback.observations = [];
    expect(() => presentReassessmentPacket(f)).toThrow();
  });
});
