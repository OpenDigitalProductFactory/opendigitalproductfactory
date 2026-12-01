// BI-D95E97B1: projection bindings derived only from records the server read.
//
// A binding lets the payload screen tokenize a protected value instead of
// refusing the mask, so the masked request can leave on an eligible route. It
// grants nothing by itself: the PDP must still authorize the mask, every match
// must have a safe transform, and every transformed value must be tokenized and
// bound (see maskForContext). Request text never supplies these fields.
// Review and planning output is never restored: placeholders stay placeholders.
import type { RehydrationRouteBinding } from "@/lib/govern/data/rehydration-token-vault";

/** The single request message a routed review or plan sends (`messages[0]`). */
export const SINGLE_REQUEST_MESSAGE_PATH = "messages[0].content";

export type ProjectionRoomRecord = {
  capsuleId?: string | null;
  archivedAt?: Date | string | null;
  requestedByPrincipalId?: string | null;
  createdByPrincipalId?: string | null;
};

/**
 * Binding for work done on behalf of a Workroom. Undefined (no projection) when
 * the server's own room record cannot name the room or its accountable
 * principal, or the room is archived.
 */
export function workroomProjectionBinding(
  room: ProjectionRoomRecord | null | undefined,
  pathPrefixes: readonly string[] = [SINGLE_REQUEST_MESSAGE_PATH],
): RehydrationRouteBinding | undefined {
  const capsuleId = room?.capsuleId?.trim();
  const principalId = (room?.requestedByPrincipalId ?? room?.createdByPrincipalId)?.trim();
  if (!room || !capsuleId || !principalId || room.archivedAt || pathPrefixes.length === 0) return undefined;
  return {
    expectedActor: { principalId, actingHumanUserId: null, actingAgentId: null, delegationGrantId: null },
    purpose: "platform-operations",
    surface: "shared-team",
    subject: { kind: "team", id: capsuleId },
    pathPrefixes: [...pathPrefixes],
  };
}

type BuildRoomRecord = ProjectionRoomRecord & {
  scopeClaims: unknown;
  backlogItemId: string | null;
  repositoryFullName: string | null;
};
export type BuildWorkroomProjectionDeps = {
  readRoom?: (featureBuildId: string) => Promise<BuildRoomRecord | null>;
  ceiling?: (room: BuildRoomRecord) => Promise<string>;
};

/**
 * Projection for a Build's own Workroom, read fresh on every call. Only a room
 * whose canonical sensitivity ceiling is public may project; a confidential,
 * restricted, internal or unreadable room adds no binding, so the screen keeps
 * its existing refusal. Read again before each generation so a changed room
 * cannot reuse an earlier answer.
 */
export async function buildWorkroomProjection(
  featureBuildId: string,
  deps: BuildWorkroomProjectionDeps = {},
): Promise<RehydrationRouteBinding | undefined> {
  try {
    const room = await (deps.readRoom ?? readBuildRoom)(featureBuildId);
    if (!room) return undefined;
    const ceiling = await (deps.ceiling ?? roomCeiling)(room);
    return ceiling === "public" ? workroomProjectionBinding(room) : undefined;
  } catch {
    return undefined;
  }
}

// Imported lazily so this module stays free of the database client.
async function readBuildRoom(featureBuildId: string): Promise<BuildRoomRecord | null> {
  const { prisma } = await import("@dpf/db");
  return prisma.workroom.findFirst({
    where: { featureBuildId, archivedAt: null },
    orderBy: { createdAt: "desc" },
    select: { capsuleId: true, archivedAt: true, requestedByPrincipalId: true, createdByPrincipalId: true,
      scopeClaims: true, backlogItemId: true, repositoryFullName: true },
  });
}

async function roomCeiling(room: BuildRoomRecord): Promise<string> {
  const { resolveRoomSensitivityCeiling } = await import("@/lib/work-management/room-sensitivity-ceiling.server");
  return resolveRoomSensitivityCeiling(room);
}
