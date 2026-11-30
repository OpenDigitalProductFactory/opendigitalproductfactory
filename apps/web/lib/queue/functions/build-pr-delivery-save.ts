import type { Prisma, PrismaClient } from "@dpf/db";
import { decideAutonomousRecovery } from "@/lib/build/autonomous-recovery-policy";
import { readBuildPrDeliveryState, writeBuildPrDeliveryState, type BuildPrDeliveryStateV1 } from "@/lib/build/build-pr-delivery-state";
import type { GithubPrObservation } from "@/lib/build/github-pr-readiness";
import { readAcceptedRepairDispatch, readRepairReservationProgress } from "@/lib/build/pr-ci-repair";
import { repairDispatchCommandId, type DispatchPhase } from "@/lib/build/pr-custody-contract";

const phases = ["initial", "startup-retry"] as const;

type RepairRoom = {
  id: string; capsuleId: string; headSha: string; updatedAt: Date; workspaceState: unknown;
};

/** Serialize the delivery projection with startup reservation and runtime acceptance. */
export function createPrDeliverySaver(
  db: Pick<PrismaClient, "workroom" | "$transaction">,
  room: RepairRoom | null,
  binding: { prNumber: number; prUrl: string; initialDelivery: BuildPrDeliveryStateV1 },
) {
  return (args: Prisma.WorkroomUpdateManyArgs, provider?: GithubPrObservation) => {
    if (!room) return db.workroom.updateMany(args);
    const { id: roomId, capsuleId, headSha, updatedAt } = room;
    const { prNumber, prUrl, initialDelivery } = binding;
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WorkCapsule" WHERE "id" = ${roomId} FOR UPDATE`;
      const accepted = (phase: DispatchPhase) => readAcceptedRepairDispatch(
        tx, roomId, capsuleId, repairDispatchCommandId(phase, headSha),
      );
      if (provider?.number === prNumber && provider.url === prUrl && provider.headSha
        && (provider.state !== "OPEN" || provider.merged || provider.headSha !== headSha)) {
        // Verified provider movement invalidates startup, but must not discard
        // an accepted old-head command whose original delivery CAS lost.
        const source = args.data.workspaceState ?? room.workspaceState;
        const prior = initialDelivery.followThrough;
        const projected = prior.judgedHeadSha === headSha && prior.hold === "repairing";
        let workspaceState = args.data.workspaceState;
        if (!projected && (await accepted("startup-retry") || await accepted("initial"))) {
          const delivery = readBuildPrDeliveryState(source) ?? initialDelivery;
          workspaceState = writeBuildPrDeliveryState(source, { ...delivery, followThrough: {
            ...delivery.followThrough,
            ...(provider.headSha === headSha ? { judgedHeadSha: headSha, hold: "repairing", attentionKey: null } : {}),
            attempts: decideAutonomousRecovery({ failureClass: "post-push-ci-failure", state: prior.attempts }).state,
          } }) as unknown as Prisma.InputJsonValue;
        }
        return tx.workroom.updateMany({ ...args, data: {
          ...args.data, ...(workspaceState !== undefined ? { workspaceState } : {}), headSha: provider.headSha,
          updatedAt: new Date(Math.max(Date.now(), +updatedAt + 1)),
        } });
      }
      for (const phase of phases) {
        const progress = await readRepairReservationProgress(tx, { roomId, headSha, phase, prNumber, prUrl });
        if (progress === "in-flight" && !await accepted(phase)) return { count: 0 };
      }
      return tx.workroom.updateMany(args);
    });
  };
}
