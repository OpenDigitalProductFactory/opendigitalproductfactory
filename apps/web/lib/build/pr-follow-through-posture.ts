import type { ProactivityActionBoundary, ProactivityLevel } from "@dpf/validators/workroom-policy/proactivity-types";
import { resolveRoomActionBoundary } from "@/lib/work-management/room-turn-authority";
import { readWorkroomPostureClaim } from "@/lib/work-management/workroom-posture-claim";
import { readWorkroomShapeClaim } from "@/lib/work-management/workroom-shape-claim";
import { shapeBiasFor } from "@dpf/validators/workroom-policy/derive";
import { isGateGovernedExecutor } from "@/lib/work-posture/gate-governed";

export type PrRepairAuthority = "dispatch" | "propose" | "record";

/** §3.5: preauthorized dispatches; propose (or nothing declared) stages; advise or quiet records. */
export function resolvePrRepairAuthority(input: {
  level: ProactivityLevel | null;
  boundary: ProactivityActionBoundary | null;
}): PrRepairAuthority {
  if (input.level === "quiet" || input.boundary === "advise") return "record";
  if (input.boundary === "preauthorized") return "dispatch";
  return "propose";
}

/**
 * The room's posture for its PR, read with the turn authority's precedence
 * (declared, then shape bias, then platform default). An undeclared level reads
 * `balanced`, as the workroom drive reads it.
 */
export function resolvePrFollowThroughPosture(input: {
  scopeClaims: unknown;
  /** Workroom.executorKind; a gate-governed room's shape yields to the default (BI-D0DFE502). */
  executorKind?: string | null;
  platformDefaultActionBoundary: ProactivityActionBoundary | null;
}): { authority: PrRepairAuthority; actuationAllowed: boolean; level: ProactivityLevel; boundary: ProactivityActionBoundary | null } {
  const declared = readWorkroomPostureClaim(input.scopeClaims);
  const level: ProactivityLevel = declared?.proactivityLevel ?? "balanced";
  const boundary = resolveRoomActionBoundary(
    {
      declaredActionBoundary: declared?.actionBoundary ?? null,
      shapeActionBoundary: shapeBiasFor(readWorkroomShapeClaim(input.scopeClaims))?.actionBoundary ?? null,
      gateGoverned: isGateGovernedExecutor(input.executorKind),
    },
    input.platformDefaultActionBoundary,
  );
  return {
    authority: resolvePrRepairAuthority({ level, boundary }),
    // Arming auto-merge, updating a stale branch and re-running infrastructure
    // are the existing low-risk actions (§7 slice 3). Only a quiet room or an
    // advise-only boundary withholds them.
    actuationAllowed: level !== "quiet" && boundary !== "advise",
    level,
    boundary,
  };
}
