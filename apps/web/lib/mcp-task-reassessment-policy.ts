import { parseCapturedJson } from "./shared/captured-effect-store";
import { createHash } from "node:crypto";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";

// One exact E2 authorization. This decoder cannot grant access or replay.
export const E2_REASSESSMENT = {
  authorizationItemId: "BI-652100C7",
  subjectItemId: "BI-A3D63948",
  workroomId: "WC-557937A2",
  originalTaskRunId: "TR-MCP-b2F1dGgtZmFtaWx5OmMwYTQ3N2JmLTg0NjAtNDcyZC1hZWYzLWU5ZjQzMDBiYWJjNg-4FF90EF8BEA7",
  originalRequestDigest: "80aa6de75a96d506ce9929be59a5cd3fdb0582cccf3338af49baa34cfef6b46b",
  repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
  sourceCommitSha: "b96ed566d50b603fd402305edf81aeb835a6f4fe",
  sourcePath: "docs/superpowers/specs/2026-11-12-delivery-engine-v2-design.md",
  sourceBlobId: "f006acb3ade962caa6af61589af100660fbb1d3e",
  policyPath: "docs/superpowers/specs/2026-11-30-e2-present-assessment-policy-design.md",
  policyBlobId: "f5eb6210c94a183a766210a0119bcbf67ba3f118",
} as const;

type ReassessmentPolicyCommon = {
  historicalConsumption: "retain-unknown"; currentLimits: "normal-recorded"; originalReplay: false;
  operatorEvidenceActivityIds: string[];
  requirements: Array<{ gate: "design-spec" | "spec-approval"; originalRequestDigest: string; maxAssessments: 1 }>;
};
export type ReassessmentPolicy = ReassessmentPolicyCommon & (
  | { schemaVersion: 1; subjectItemId: "BI-285EF102"; maxAssessments: 2 }
  | { schemaVersion: 2; subjectItemId: "BI-348CC53B"; maxAssessments: 1 }
  | { schemaVersion: 3; subjectItemId: typeof E2_REASSESSMENT.subjectItemId; maxAssessments: 1 }
);

export function isSingleReassessmentPolicy(policy: ReassessmentPolicy | undefined): boolean {
  return policy?.schemaVersion === 2 || policy?.schemaVersion === 3;
}

export type PresentReassessmentRelation = {
  schemaVersion: 1; authorizationItemId: string; baselineId: string; policyDigest: string;
  originalTaskRunId: string; originalRequestDigest: string; predecessorTaskRunIds: string[];
  authorityArtifact: { kind: "repo-blob-at-commit"; repositoryFullName: string; commitSha: string; path: string; providerBlobId: string };
};
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 500 && v.trim() === v;
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const keys = (v: Record<string, unknown>, expected: string[]) => Object.keys(v).length === expected.length && expected.every(k => Object.hasOwn(v, k));
const unique = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= max && v.every(text) && new Set(v).size === v.length;

/** JSON.parse accepts duplicate member names. Authority must not depend on
 * which duplicate a parser happens to retain, including escaped key names. */
/** Decoding selects evidence only. A policy never grants authority without its
 * independently approved, current immutable baseline and live owner checks. */
export function parseReassessmentPolicy(source: string): ReassessmentPolicy | null {
  if (typeof source !== "string" || Buffer.byteLength(source) > 1024 * 1024) return null;
  const blocks = [...source.matchAll(/^```review-reassessment-policy-v([123])\s*\r?\n([\s\S]*?)^```[ \t]*$/gm)];
  if (blocks.length !== 1 || [...source.matchAll(/^```review-reassessment-policy-v[123][ \t]*\r?$/gm)].length !== 1) return null;
  let v: unknown;
  try { v = parseCapturedJson(blocks[0]![2]!); } catch { return null; }
  return validReassessmentPolicyShape(v) && v.schemaVersion === Number(blocks[0]![1]) ? v : null;
}

/** Full closed value validation shared by parser and transaction consumers. */
export function validReassessmentPolicyShape(v: unknown): v is ReassessmentPolicy {
  if (!object(v) || !keys(v, ["schemaVersion", "subjectItemId", "maxAssessments", "historicalConsumption", "currentLimits", "originalReplay", "operatorEvidenceActivityIds", "requirements"])
    || !(v.schemaVersion === 1 && v.subjectItemId === "BI-285EF102" && v.maxAssessments === 2 && Array.isArray(v.requirements) && v.requirements.length === 2
      || (v.schemaVersion === 2 && v.subjectItemId === "BI-348CC53B" || v.schemaVersion === 3 && v.subjectItemId === E2_REASSESSMENT.subjectItemId)
      && v.maxAssessments === 1 && Array.isArray(v.requirements) && v.requirements.length === 1)
    || v.historicalConsumption !== "retain-unknown" || v.currentLimits !== "normal-recorded" || v.originalReplay !== false
    || !unique(v.operatorEvidenceActivityIds, 20) || !Array.isArray(v.requirements) ) return false;
  const gates = new Set<string>(); const originals = new Set<string>();
  for (const requirement of v.requirements) {
    if (!object(requirement) || !keys(requirement, ["gate", "originalRequestDigest", "maxAssessments"])
      || !["design-spec", "spec-approval"].includes(String(requirement.gate)) || !digest(requirement.originalRequestDigest)
      || v.schemaVersion !== 1 && requirement.gate !== "spec-approval"
      || v.schemaVersion === 3 && requirement.originalRequestDigest !== E2_REASSESSMENT.originalRequestDigest
      || requirement.maxAssessments !== 1 || gates.has(String(requirement.gate)) || originals.has(requirement.originalRequestDigest)) return false;
    gates.add(String(requirement.gate)); originals.add(requirement.originalRequestDigest);
  }
  return true;
}

export function matchesE2RetainedPolicy(authorizationItemId: string, artifact: unknown): boolean {
  return authorizationItemId === E2_REASSESSMENT.authorizationItemId && object(artifact)
    && artifact.kind === "repo-blob-at-commit" && artifact.repositoryFullName === E2_REASSESSMENT.repositoryFullName
    && artifact.path === E2_REASSESSMENT.policyPath && artifact.providerBlobId === E2_REASSESSMENT.policyBlobId;
}

export function matchesE2OriginalSource(artifact: unknown, workroomId: unknown, taskRunId: string): boolean {
  const e2 = E2_REASSESSMENT;
  return taskRunId === e2.originalTaskRunId && workroomId === e2.workroomId && object(artifact)
    && artifact.kind === "repo-blob-at-commit" && artifact.repositoryFullName === e2.repositoryFullName
    && artifact.commitSha === e2.sourceCommitSha && artifact.path === e2.sourcePath && artifact.providerBlobId === e2.sourceBlobId;
}

export function matchesE2CurrentWorkroom(ref: unknown): boolean {
  return object(ref) && ref.workroomId === E2_REASSESSMENT.workroomId
    && ref.repositoryFullName === E2_REASSESSMENT.repositoryFullName && ref.headSha === E2_REASSESSMENT.sourceCommitSha;
}

/** All additive relation bytes survive request digest reconstruction. An older
 * decoder dropping this relation obtains a different digest and must refuse. */
export function parsePresentReassessmentRelation(v: unknown): PresentReassessmentRelation | null {
  if (!object(v) || !keys(v, ["schemaVersion", "authorizationItemId", "baselineId", "policyDigest", "originalTaskRunId", "originalRequestDigest", "predecessorTaskRunIds", "authorityArtifact"])
    || v.schemaVersion !== 1 || !text(v.authorizationItemId) || !/^BI-[A-F0-9]{8}$/.test(v.authorizationItemId)
    || !text(v.baselineId) || !v.baselineId.startsWith("baseline-") || !digest(v.policyDigest) || !digest(v.originalRequestDigest)
    || !text(v.originalTaskRunId) || !v.originalTaskRunId.startsWith("TR-") || !unique(v.predecessorTaskRunIds, 100)
    || !v.predecessorTaskRunIds.includes(v.originalTaskRunId) || !v.predecessorTaskRunIds.every(id => id.startsWith("TR-"))) return null;
  const a = v.authorityArtifact;
  if (!object(a) || !keys(a, ["kind", "repositoryFullName", "commitSha", "path", "providerBlobId"])
    || a.kind !== "repo-blob-at-commit" || !text(a.repositoryFullName) || !/^[^/\s]+\/[^/\s]+$/.test(a.repositoryFullName)
    || typeof a.commitSha !== "string" || !/^[a-f0-9]{40}$/.test(a.commitSha)
    || typeof a.providerBlobId !== "string" || !/^[a-f0-9]{40}$/.test(a.providerBlobId)
    || !text(a.path) || a.path.includes("\\") || a.path.split("/").some(p => !p || p === "." || p === "..")) return null;
  // The accepted request digest uses the decoder's field order. JSONB may
  // reorder stored object keys, so reconstruct both objects rather than
  // returning the database representation with a different digest.
  return { schemaVersion: 1, authorizationItemId: v.authorizationItemId, baselineId: v.baselineId,
    policyDigest: v.policyDigest, originalTaskRunId: v.originalTaskRunId, originalRequestDigest: v.originalRequestDigest,
    predecessorTaskRunIds: [...v.predecessorTaskRunIds], authorityArtifact: { kind: "repo-blob-at-commit",
      repositoryFullName: a.repositoryFullName, commitSha: a.commitSha, path: a.path, providerBlobId: a.providerBlobId } };
}

export function reassessmentPolicyDigest(value: ReassessmentPolicy): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
