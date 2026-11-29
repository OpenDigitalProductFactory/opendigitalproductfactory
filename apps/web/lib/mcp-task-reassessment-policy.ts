import { parseCapturedJson } from "./shared/captured-effect-store";
import { createHash } from "node:crypto";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";

type ReassessmentPolicyCommon = {
  historicalConsumption: "retain-unknown"; currentLimits: "normal-recorded"; originalReplay: false;
  operatorEvidenceActivityIds: string[];
  requirements: Array<{ gate: "design-spec" | "spec-approval"; originalRequestDigest: string; maxAssessments: 1 }>;
};
export type ReassessmentPolicy = ReassessmentPolicyCommon & (
  | { schemaVersion: 1; subjectItemId: "BI-285EF102"; maxAssessments: 2 }
  | { schemaVersion: 2; subjectItemId: "BI-348CC53B"; maxAssessments: 1 }
);

type PresentReassessmentCommon = {
  authorizationItemId: string; baselineId: string; policyDigest: string;
  originalTaskRunId: string; originalRequestDigest: string; predecessorTaskRunIds: string[];
};
export type PrivateReassessmentArtifact = { kind: "document-version"; versionId: string };
export type PresentReassessmentRelation = PresentReassessmentCommon & (
  | { schemaVersion: 1; authorityArtifact: { kind: "repo-blob-at-commit"; repositoryFullName: string; commitSha: string; path: string; providerBlobId: string } }
  | { schemaVersion: 2; authorityArtifact: PrivateReassessmentArtifact; authorityArtifactDigest: string }
);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 500 && v.trim() === v;
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const keys = (v: Record<string, unknown>, expected: string[]) => Object.keys(v).length === expected.length && expected.every(k => Object.hasOwn(v, k));
const unique = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= max && v.every(text) && new Set(v).size === v.length;

export function parsePrivateReassessmentArtifact(v: unknown): PrivateReassessmentArtifact | null {
  return object(v) && keys(v, ["kind", "versionId"]) && v.kind === "document-version" && text(v.versionId)
    ? { kind: "document-version", versionId: v.versionId } : null;
}

export function reassessmentRelationMatchesProof(relation: PresentReassessmentRelation, proof: {
  authorizationItemId: string; baselineId: string; policyDigest: string; policy: ReassessmentPolicy; artifactDigest: string;
  authorityArtifact: PresentReassessmentRelation["authorityArtifact"];
}): boolean {
  return relation.authorizationItemId === proof.authorizationItemId && relation.baselineId === proof.baselineId
    && relation.policyDigest === proof.policyDigest && canonicalJson(relation.authorityArtifact) === canonicalJson(proof.authorityArtifact)
    && (relation.schemaVersion === 1 || proof.policy.schemaVersion === 2 && relation.authorityArtifactDigest === proof.artifactDigest);
}

/** JSON.parse accepts duplicate member names. Authority must not depend on
 * which duplicate a parser happens to retain, including escaped key names. */
/** Decoding selects evidence only. A policy never grants authority without its
 * independently approved, current immutable baseline and live owner checks. */
export function parseReassessmentPolicy(source: string): ReassessmentPolicy | null {
  if (typeof source !== "string" || Buffer.byteLength(source) > 1024 * 1024) return null;
  const blocks = [...source.matchAll(/^```review-reassessment-policy-v([12])\s*\r?\n([\s\S]*?)^```[ \t]*$/gm)];
  if (blocks.length !== 1 || [...source.matchAll(/^```review-reassessment-policy-v[12][ \t]*\r?$/gm)].length !== 1) return null;
  let v: unknown;
  try { v = parseCapturedJson(blocks[0]![2]!); } catch { return null; }
  return validReassessmentPolicyShape(v) && v.schemaVersion === Number(blocks[0]![1]) ? v : null;
}

/** Full closed value validation shared by parser and transaction consumers. */
export function validReassessmentPolicyShape(v: unknown): v is ReassessmentPolicy {
  if (!object(v) || !keys(v, ["schemaVersion", "subjectItemId", "maxAssessments", "historicalConsumption", "currentLimits", "originalReplay", "operatorEvidenceActivityIds", "requirements"])
    || !(v.schemaVersion === 1 && v.subjectItemId === "BI-285EF102" && v.maxAssessments === 2 && Array.isArray(v.requirements) && v.requirements.length === 2
      || v.schemaVersion === 2 && v.subjectItemId === "BI-348CC53B" && v.maxAssessments === 1 && Array.isArray(v.requirements) && v.requirements.length === 1)
    || v.historicalConsumption !== "retain-unknown" || v.currentLimits !== "normal-recorded" || v.originalReplay !== false
    || !unique(v.operatorEvidenceActivityIds, 20) || !Array.isArray(v.requirements) ) return false;
  const gates = new Set<string>(); const originals = new Set<string>();
  for (const requirement of v.requirements) {
    if (!object(requirement) || !keys(requirement, ["gate", "originalRequestDigest", "maxAssessments"])
      || !["design-spec", "spec-approval"].includes(String(requirement.gate)) || !digest(requirement.originalRequestDigest)
      || v.schemaVersion === 2 && requirement.gate !== "spec-approval"
      || requirement.maxAssessments !== 1 || gates.has(String(requirement.gate)) || originals.has(requirement.originalRequestDigest)) return false;
    gates.add(String(requirement.gate)); originals.add(requirement.originalRequestDigest);
  }
  return true;
}

/** All additive relation bytes survive request digest reconstruction. An older
 * decoder dropping this relation obtains a different digest and must refuse. */
export function parsePresentReassessmentRelation(v: unknown): PresentReassessmentRelation | null {
  const commonKeys = ["schemaVersion", "authorizationItemId", "baselineId", "policyDigest", "originalTaskRunId", "originalRequestDigest", "predecessorTaskRunIds", "authorityArtifact"];
  if (!object(v) || !(v.schemaVersion === 1 && keys(v, commonKeys) || v.schemaVersion === 2 && keys(v, [...commonKeys, "authorityArtifactDigest"]))
    || !text(v.authorizationItemId) || !/^BI-[A-F0-9]{8}$/.test(v.authorizationItemId)
    || !text(v.baselineId) || !v.baselineId.startsWith("baseline-") || !digest(v.policyDigest) || !digest(v.originalRequestDigest)
    || !text(v.originalTaskRunId) || !v.originalTaskRunId.startsWith("TR-") || !unique(v.predecessorTaskRunIds, 100)
    || !v.predecessorTaskRunIds.includes(v.originalTaskRunId) || !v.predecessorTaskRunIds.every(id => id.startsWith("TR-"))) return null;
  const a = v.authorityArtifact;
  // Rebuild both objects in the accepted field order after JSONB readback.
  const common = { authorizationItemId: v.authorizationItemId, baselineId: v.baselineId, policyDigest: v.policyDigest,
    originalTaskRunId: v.originalTaskRunId, originalRequestDigest: v.originalRequestDigest, predecessorTaskRunIds: [...v.predecessorTaskRunIds] };
  if (v.schemaVersion === 2) {
    const authorityArtifact = parsePrivateReassessmentArtifact(a);
    return authorityArtifact && typeof v.authorityArtifactDigest === "string" && /^sha256:[a-f0-9]{64}$/.test(v.authorityArtifactDigest)
      ? { schemaVersion: 2, ...common, authorityArtifact, authorityArtifactDigest: v.authorityArtifactDigest } : null;
  }
  if (!object(a) || !keys(a, ["kind", "repositoryFullName", "commitSha", "path", "providerBlobId"])
    || a.kind !== "repo-blob-at-commit" || !text(a.repositoryFullName) || !/^[^/\s]+\/[^/\s]+$/.test(a.repositoryFullName)
    || typeof a.commitSha !== "string" || !/^[a-f0-9]{40}$/.test(a.commitSha)
    || typeof a.providerBlobId !== "string" || !/^[a-f0-9]{40}$/.test(a.providerBlobId)
    || !text(a.path) || a.path.includes("\\") || a.path.split("/").some(p => !p || p === "." || p === "..")) return null;
  // The accepted request digest uses the decoder's field order. JSONB may
  // reorder stored object keys, so reconstruct both objects rather than
  // returning the database representation with a different digest.
  return { schemaVersion: 1, ...common, authorityArtifact: { kind: "repo-blob-at-commit",
      repositoryFullName: a.repositoryFullName, commitSha: a.commitSha, path: a.path, providerBlobId: a.providerBlobId } };
}

export function reassessmentPolicyDigest(value: ReassessmentPolicy): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
