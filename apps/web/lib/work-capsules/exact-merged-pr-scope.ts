import { parseVerifiedPullRequestObservation, type PullRequestObservation } from "@/lib/contributor-change-lanes/pull-request-observation";
import { isRecord } from "@/lib/shared/coerce";
import { parseScopeClaims } from "@/lib/work-capsules";
import { authoredHeadSha } from "./authored-head";
import { parseOriginalScopeReleaseTargets } from "./scope-release-targets";

export const EXACT_MERGED_PR_SCOPE_KEY = "exactMergedPrScope";
export type ExactMergedPrObservation = PullRequestObservation & { state: "merged"; mergedAt: string };
type Source = {
  repositoryFullName?: string | null;
  pullRequestNumber?: number | null;
  pullRequestUrl?: string | null;
  headSha?: string | null;
  baseSha?: string | null;
};
type RoomScope = Source & { scopeClaims?: unknown; workspaceState?: unknown };

function asMerge(pr: PullRequestObservation | null): ExactMergedPrObservation | null {
  return pr?.state === "merged" && pr.mergedAt ? pr as ExactMergedPrObservation : null;
}

/** Only the observed final head can settle a bound PR. Branch names, timing
 * and the PR-delivery summary cannot establish patch equivalence. */
export function matchesExactMergedPr(room: Source, pr: ExactMergedPrObservation): boolean {
  return room.repositoryFullName?.toLowerCase() === pr.repositoryFullName.toLowerCase()
    && room.pullRequestNumber === pr.number
    && room.pullRequestUrl?.toLowerCase() === pr.url.toLowerCase()
    && authoredHeadSha(room)?.toLowerCase() === pr.headSha.toLowerCase();
}

export function verifiedMergeObservations(payloads: readonly unknown[]): ExactMergedPrObservation[] {
  const byPr = new Map<string, ExactMergedPrObservation | null>();
  for (const payload of payloads) {
    const pr = asMerge(parseVerifiedPullRequestObservation(payload));
    if (!pr) continue;
    const key = `${pr.repositoryFullName.toLowerCase()}/${pr.number}`;
    const previous = byPr.get(key);
    if (previous === null || (previous && (previous.headSha.toLowerCase() !== pr.headSha.toLowerCase()
      || previous.mergedAt !== pr.mergedAt || previous.mergeCommitSha !== pr.mergeCommitSha))) {
      byPr.set(key, null);
    } else {
      byPr.set(key, pr);
    }
  }
  return [...byPr.values()].filter((pr): pr is ExactMergedPrObservation => pr !== null);
}

export function exactMergeScope(room: RoomScope, pr: ExactMergedPrObservation) {
  if (!matchesExactMergedPr(room, pr) || !Array.isArray(room.scopeClaims)) return null;
  const ownership = room.scopeClaims.filter(entry => isRecord(entry) && ("kind" in entry || "value" in entry));
  const stored = parseScopeClaims(ownership);
  const targets = ownership.length ? parseOriginalScopeReleaseTargets(ownership) : [];
  if (!targets || stored.length !== ownership.length || targets.length !== ownership.length) return null;
  const key = (kind: string, value: string) => `${kind}:${value.trim()}`;
  // Timestamp is a veto against grants issued/refreshed at or after the merge,
  // never proof that a different head or PR belongs to this room.
  const olderEdits = new Set(stored.filter(claim => claim.intent === "edit" && Date.parse(claim.recordedAt) < Date.parse(pr.mergedAt))
    .map(claim => key(claim.kind, claim.value)));
  const claims = targets.filter(claim => claim.intent === "edit" && olderEdits.has(key(claim.kind, claim.value)));
  const canClose = targets.every(claim => claim.intent !== "edit" || olderEdits.has(key(claim.kind, claim.value)));
  return { claims, canClose };
}

/** An overseer receipt persists the provider proof only when every edit grant
 * is settled. A new edit claim or source binding invalidates this projection. */
export function readSettledMergedPr(room: RoomScope): ExactMergedPrObservation | null {
  const state = isRecord(room.workspaceState) ? room.workspaceState : {};
  const pr = asMerge(parseVerifiedPullRequestObservation(state[EXACT_MERGED_PR_SCOPE_KEY]));
  if (!pr) return null;
  const scope = exactMergeScope(room, pr);
  return scope?.canClose && scope.claims.length === 0 ? pr : null;
}
