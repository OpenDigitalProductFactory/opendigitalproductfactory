import type { WorkCapsuleActor } from "./work-capsule-store-types";
import { isFullSourceCommitSha, type CapsuleAdoptionInput } from "./work-capsule-branch-identity";

/**
 * BI-BC3CB9E7: a stacked room's base branch merges, and the room keeps naming
 * the merged parent, so its exact-head PR to main is skipped as stale
 * (pull-request-binding-runtime.ts). Adoption is the one governed door that
 * already moves a live room's source identity; this is its base-name half.
 * Abandon/resume is not a substitute: it ends step telemetry and can make
 * claims reclaimable.
 */

/** True: `baseSha` is an ancestor of (or equal to) `headSha`. null: could not be established. */
export type BaseAncestryVerifier = (baseSha: string, headSha: string, repositoryFullName: string) => Promise<boolean | null>;

export type BaseRebindRefusalReason =
  | "base_sha_required"
  | "head_required"
  | "stale_head"
  | "not_room_executor"
  | "not_lease_holder"
  | "workroom_action_not_admitted"
  | "lease_expired"
  | "pull_request_bound"
  | "mixed_adoption_changes"
  | "base_not_ancestor"
  | "ancestry_unverified"
  | "room_changed";

export class CapsuleBaseRebindRefusedError extends Error {
  constructor(readonly reason: BaseRebindRefusalReason, readonly capsuleId: string, message: string) {
    super(message);
    this.name = "CapsuleBaseRebindRefusedError";
  }
}

type RebindRoom = {
  capsuleId: string;
  baseBranch?: string | null;
  baseSha?: string | null;
  headSha?: string | null;
  executorRef?: string | null;
  leaseHolderPrincipalId?: string | null;
  leaseExpiresAt?: Date | null;
  pullRequestNumber?: number | null;
};

/**
 * The canonical repository answers ancestry (GitHub compare, then local git),
 * and only for the installation's own repository: another repository's commits
 * are "unverified", never judged against the wrong history.
 */
export const defaultBaseAncestryVerifier: BaseAncestryVerifier = async (baseSha, headSha, repositoryFullName) => {
  try {
    const { prisma } = await import("@dpf/db");
    const { resolveRepoIdentity } = await import("@/lib/contributor-change-lanes/github-rest-reader");
    const repo = await resolveRepoIdentity(prisma as never);
    if (`${repo.owner}/${repo.name}`.toLowerCase() !== repositoryFullName.toLowerCase()) return null;
    const { resolveProviderAncestry } = await import("@/lib/verify/provider-ancestry");
    const provider = await resolveProviderAncestry(baseSha, headSha);
    if (provider !== null) return provider;
    // The shared local preflight treats equal SHAs as containment without
    // reading objects. A rebind must not accept an unobserved commit that way.
    if (baseSha === headSha) return null;
    const { resolveGitAncestry } = await import("@/lib/verify/git-ancestry");
    return (await resolveGitAncestry(baseSha, headSha)).contained;
  } catch {
    return null;
  }
};

/**
 * Plan a base rebind for a live room, or null when the call names no new base.
 * Check ancestry outside the write transaction. The returned snapshot fence
 * stops a concurrent change from winning against that evidence.
 */
export async function planBaseRebind(args: {
  existing: RebindRoom;
  input: Pick<CapsuleAdoptionInput, "baseBranch" | "baseSha" | "headSha" | "executorRef" | "repositoryFullName">;
  actor: WorkCapsuleActor;
  verify?: BaseAncestryVerifier;
  mixedAdoptionChanges: boolean;
}) {
  const { existing, input, actor } = args;
  const requested = input.baseBranch?.trim() || null;
  if (!requested || requested === (existing.baseBranch ?? null)) return null;
  const refuse = (reason: BaseRebindRefusalReason, message: string): never => {
    throw new CapsuleBaseRebindRefusedError(reason, existing.capsuleId,
      `Cannot rebind ${existing.capsuleId} base to ${requested}: ${message}`);
  };

  if (!input.executorRef || existing.executorRef !== input.executorRef) {
    refuse("not_room_executor", "only the session that holds the room may change its base.");
  }
  if (!actor.principalId || existing.leaseHolderPrincipalId !== actor.principalId) {
    refuse("not_lease_holder", "the caller does not hold the room's lease.");
  }
  if (!existing.leaseExpiresAt || existing.leaseExpiresAt.getTime() <= Date.now()) {
    refuse("lease_expired", "renew or reacquire the Workroom lease before changing its base.");
  }
  if (existing.pullRequestNumber != null) {
    refuse("pull_request_bound", `PR #${existing.pullRequestNumber} is already bound; this operation does not retarget a PR.`);
  }
  const baseSha = input.baseSha?.trim().toLowerCase();
  if (!isFullSourceCommitSha(baseSha)) {
    return refuse("base_sha_required", "pass the new base branch and its commit SHA together.");
  }
  const head = existing.headSha;
  if (!isFullSourceCommitSha(head)) {
    return refuse("head_required", "sync the room's exact head before changing its base.");
  }
  if (input.headSha != null && input.headSha.toLowerCase() !== head.toLowerCase()) {
    refuse("stale_head", "the supplied head does not match the room's current head. Read back the room before retrying.");
  }
  if (args.mixedAdoptionChanges) {
    refuse("mixed_adoption_changes", "change only the base. Sync any other Workroom changes separately.");
  }

  const ancestor = await (args.verify ?? defaultBaseAncestryVerifier)(baseSha, head.toLowerCase(), input.repositoryFullName);
  if (ancestor === null) refuse("ancestry_unverified", `could not confirm that ${head.slice(0, 8)} descends from ${baseSha.slice(0, 8)}.`);
  if (ancestor === false) refuse("base_not_ancestor", `${head.slice(0, 8)} does not descend from ${baseSha.slice(0, 8)}.`);

  return {
    where: {
      headSha: head,
      baseBranch: existing.baseBranch ?? null,
      baseSha: existing.baseSha ?? null,
      executorRef: existing.executorRef ?? null,
      leaseHolderPrincipalId: actor.principalId,
      pullRequestNumber: null,
    },
    data: { baseBranch: requested, baseSha },
    evidence: {
      baseRebind: true,
      baseBranch: requested,
      previousBaseBranch: existing.baseBranch ?? null,
      baseSha,
      previousBaseSha: existing.baseSha ?? null,
      ancestryCheckedAgainst: head,
    },
  };
}
