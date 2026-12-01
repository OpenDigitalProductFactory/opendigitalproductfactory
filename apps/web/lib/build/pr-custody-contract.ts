import { isRecord } from "@/lib/shared/coerce";

/** "verify" (BI-616132D0) is the no-write verification of one exact head; it never shares a repair reservation. */
export type DispatchPhase = "initial" | "startup-retry" | "verify";
export const repairDispatchCommandId = (phase: DispatchPhase, headSha: string) => `repair-dispatch:${phase}:${headSha}`;

// A bounded authority window for initialization, aligned with the job
// worker's default lease period. Expiry fences acceptance, never replays the
// attempt. The exact acceptance receipt wins if it already committed.
const REPAIR_DISPATCH_WINDOW_MS = 5 * 60_000;
export function repairDispatchDeadline(reservedAt: Date): Date {
  return new Date(+reservedAt + REPAIR_DISPATCH_WINDOW_MS);
}

export function repairReservationKey(roomId: string, headSha: string, phase: DispatchPhase) {
  return { workCapsuleId: roomId, kind: "repair-dispatch-reserved",
    commandScopeKey: `repair-dispatch:${roomId}:${phase}`, commandKey: headSha };
}

export type PrRepairBinding = {
  headSha: string; prNumber: number; prUrl: string; repositoryFullName: string;
  headBranch: string; accountableOwnerPrincipalId: string; expectedUpdatedAt: string;
  /** BI-616132D0: a verification run. Runtime acceptance binds it to the "verify" reservation and opens a no-write session. */
  mode?: "verify";
};

/** Evidence summary prefix that settles an unaccepted dispatch of this phase. */
export function notDispatchedPrefix(phase: DispatchPhase, headSha: string): string {
  return phase === "verify" ? `[verify-not-dispatched head=${headSha}]` : `[not-dispatched head=${headSha}]`;
}

export type PrCustodyRecord = {
  mode: "build-studio-custody" | "observe-only";
  recoveryReason: string | null;
  repositoryFullName: string;
  prNumber: number;
  prUrl: string;
  headRepositoryFullName: string | null;
  headRef: string | null;
  baseBranch: string | null;
  headSha: string | null;
  isDraft: boolean;
  authorLogin: string | null;
  authorType: string | null;
  accountableOwnerPrincipalId: string | null;
  standingRoomCapsuleId: string | null;
};

/** Tolerant reader for the custody metadata FLOW-PR-1 writes at `workspaceState.prCustody`. */
export function readPrCustodyRecord(workspaceState: unknown): PrCustodyRecord | null {
  if (!isRecord(workspaceState) || !isRecord(workspaceState.prCustody)) return null;
  const raw = workspaceState.prCustody;
  const mode = raw.mode === "build-studio-custody" || raw.mode === "observe-only" ? raw.mode : null;
  if (!mode || typeof raw.repositoryFullName !== "string" || !raw.repositoryFullName) return null;
  if (typeof raw.prNumber !== "number" || !Number.isInteger(raw.prNumber) || raw.prNumber <= 0) return null;
  if (typeof raw.prUrl !== "string" || !raw.prUrl) return null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    mode,
    recoveryReason: str(raw.recoveryReason),
    repositoryFullName: raw.repositoryFullName.trim(),
    prNumber: raw.prNumber,
    prUrl: raw.prUrl.trim(),
    headRepositoryFullName: str(raw.headRepositoryFullName),
    headRef: str(raw.headRef),
    baseBranch: str(raw.baseBranch),
    headSha: str(raw.headSha),
    isDraft: raw.isDraft === true,
    authorLogin: str(raw.authorLogin),
    authorType: str(raw.authorType),
    accountableOwnerPrincipalId: str(raw.accountableOwnerPrincipalId),
    standingRoomCapsuleId: str(raw.standingRoomCapsuleId),
  };
}

/**
 * Whether a PR-only Workroom holds verified Build Studio custody eligible for
 * bounded repair dispatch (BI-C3EBDCEC FLOW-PR-2). Neither a bot name nor an
 * installed archetype supplies write authority; custody must be explicit,
 * same-repository, non-draft, and backed by an accountable owner.
 */
export function isEligiblePrCustodyRoom(room: {
  featureBuildId: string | null;
  executorKind?: string | null;
  repositoryFullName?: string | null;
  baseBranch?: string | null;
  headBranch?: string | null;
  workspaceState: unknown;
}): boolean {
  if (room.featureBuildId != null) return false;
  if (room.executorKind !== "build-studio") return false;
  const custody = readPrCustodyRecord(room.workspaceState);
  if (!custody || custody.mode !== "build-studio-custody" || custody.recoveryReason !== null) return false;
  if (custody.isDraft || !custody.accountableOwnerPrincipalId) return false;
  if (!custody.headRepositoryFullName) return false;
  if (custody.headRepositoryFullName.toLowerCase() !== custody.repositoryFullName.toLowerCase()) return false;
  if (room.repositoryFullName && room.repositoryFullName.toLowerCase() !== custody.repositoryFullName.toLowerCase()) {
    return false;
  }
  const headBranch = room.headBranch?.trim() || null;
  if (!headBranch || !custody.headRef || headBranch !== custody.headRef) return false;
  const baseBranch = room.baseBranch?.trim() || custody.baseBranch;
  return Boolean(baseBranch);
}
