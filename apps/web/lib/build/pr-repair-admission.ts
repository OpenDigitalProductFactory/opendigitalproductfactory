import { isTerminalCapsuleStatus } from "@/lib/work-capsules/work-capsule-branch-identity";
import { lockWorkroomPostureDefault } from "@/lib/work-management/workroom-posture-defaults";
import { RuntimeAdmissionRefused, type RuntimeCommandAdmission } from "@/lib/workroom-runtime/command-admission";
import { isEligiblePrCustodyRoom, readPrCustodyRecord, repairDispatchCommandId, repairDispatchDeadline,
  repairReservationKey, type DispatchPhase, type PrRepairBinding } from "./pr-custody-contract";
import { resolvePrFollowThroughPosture } from "./pr-follow-through-posture";

/** Validate the reserved repair against the locked room before committing a start or turn. */
export function admitPrRepair(binding: PrRepairBinding): RuntimeCommandAdmission {
  return async (tx, input) => {
    const room = await tx.workroom.findUnique({ where: { capsuleId: input.capsuleId }, select: {
      id: true, workspaceState: true, headSha: true, executorKind: true, archivedAt: true, status: true, updatedAt: true,
      scopeClaims: true, featureBuildId: true, repositoryFullName: true, headBranch: true, baseBranch: true,
      pullRequestNumber: true, pullRequestUrl: true,
    } });
    if (!room || room.archivedAt || isTerminalCapsuleStatus(room.status)
      || !isEligiblePrCustodyRoom(room) || room.headSha !== binding.headSha
      || room.updatedAt.toISOString() !== binding.expectedUpdatedAt
      || room.repositoryFullName?.toLowerCase() !== binding.repositoryFullName.toLowerCase()
      || room.headBranch !== binding.headBranch || room.pullRequestNumber !== binding.prNumber
      || room.pullRequestUrl !== binding.prUrl
      || readPrCustodyRecord(room.workspaceState)?.accountableOwnerPrincipalId !== binding.accountableOwnerPrincipalId
      || (input.commandType === "session.open" ? input.session?.status === "supervised"
        : input.commandType !== "turn.request" || input.session?.status !== "supervised"
          || !input.expectedRuntimeGeneration || input.session.generation !== input.expectedRuntimeGeneration)) {
      throw new RuntimeAdmissionRefused("repair_authority_changed", "PR repair custody or runtime state changed before acceptance");
    }
    const platformDefault = await lockWorkroomPostureDefault(tx);
    const posture = resolvePrFollowThroughPosture({ scopeClaims: room.scopeClaims, executorKind: room.executorKind,
      platformDefaultActionBoundary: platformDefault?.actionBoundary ?? null });
    if (!posture.actuationAllowed) throw new RuntimeAdmissionRefused("repair_authority_changed", "Workroom posture no longer permits repair actuation");
    const phase: DispatchPhase = input.commandId === repairDispatchCommandId("startup-retry", binding.headSha)
      ? "startup-retry" : "initial";
    const reservation = await tx.workroomActivity.findFirst({
      where: repairReservationKey(room.id, binding.headSha, phase), select: { recordedAt: true },
    });
    if (input.commandId !== repairDispatchCommandId(phase, binding.headSha)
      || (phase === "startup-retry" && input.commandType !== "session.open")
      || !reservation || !(input.now() < repairDispatchDeadline(new Date(reservation.recordedAt)))) {
      throw new RuntimeAdmissionRefused("repair_reservation_expired", "PR repair reservation missing or expired before acceptance");
    }
  };
}
