import { ANIMAL_INTAKE_REQUIREMENTS, type AnimalIntakeRequirementKey } from "./intake-policy";

export type ReadinessDecision =
  | { state: "not-recorded" }
  | { state: "recorded"; verifiedAt: string; verifierName: string | null; checkKeys: AnimalIntakeRequirementKey[] | null };

export const READINESS_DECISION_PREFIX = "Readiness verified: ";

const knownKeys = new Set<string>(ANIMAL_INTAKE_REQUIREMENTS.map(({ key }) => key));
const isCheckKey = (key: string): key is AnimalIntakeRequirementKey => knownKeys.has(key);

export function projectReadinessDecision(
  event: { occurredAt: Date; reason: string | null },
  verifierName: string | null,
): ReadinessDecision {
  // Historical events store keys in the transition reason. Never render the
  // stored string or infer historical evidence from today's intake records.
  const keys = event.reason?.startsWith(READINESS_DECISION_PREFIX)
    ? event.reason.slice(READINESS_DECISION_PREFIX.length).split(",").map((key) => key.trim())
    : [];
  return {
    state: "recorded",
    verifiedAt: event.occurredAt.toISOString(),
    verifierName: verifierName?.trim() || null,
    checkKeys: keys.length > 0 && keys.every(isCheckKey)
      ? [...new Set(keys)]
      : null,
  };
}
