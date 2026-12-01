import { prisma } from "@dpf/db";
import type { ToolExecutionContext, ToolResult } from "@/lib/mcp-tool-types";
import { WORK_CAPSULE_PORTFOLIO_ROLES, isWorkCapsulePortfolioRole } from "@/lib/work-capsules";

function stringParam(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function listWorkroomAtlas(params: Record<string, unknown>, userId: string, context?: ToolExecutionContext): Promise<ToolResult> {
  if (params.decisionScope !== undefined || params.status !== undefined) {
    return { success: false, error: "invalid_atlas_filters",
      message: "Atlas pages do not accept decisionScope or status filters. Use view instances for these filters." };
  }
  // The Work Atlas picture: the same projection the portal reads (BI-7ACC31F9).
  const atlasPortfolio = stringParam(params.portfolioRole);
  const portfolioRole = isWorkCapsulePortfolioRole(atlasPortfolio) ? atlasPortfolio : null;
  if (atlasPortfolio && !portfolioRole) {
    return {
      success: false,
      error: "invalid_portfolioRole",
      message: `portfolioRole must be one of: ${WORK_CAPSULE_PORTFOLIO_ROLES.join(", ")}.`,
    };
  }
  const { ATLAS_HEALTH_STATES } = await import("@/lib/work-management/atlas-health");
  const health = stringParam(params.health);
  if (health && !(ATLAS_HEALTH_STATES as readonly string[]).includes(health)) {
    return { success: false, error: "invalid_health", message: `health must be one of: ${ATLAS_HEALTH_STATES.join(", ")}.` };
  }
  const limit = params.limit ?? 10;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 400) {
    return { success: false, error: "invalid_page_input", message: "For view atlas, use an integer limit from 1 to 400." };
  }
  const { loadAtlasPicture } = await import("@/lib/work-management/atlas-projection.server");
  let ownerScope: Record<string, unknown> | undefined;
  if (context?.authSource === "oauth") {
    const { workroomOwnerScope } = await import("./list-observation");
    const { workCapsuleActor } = await import("./handler-actor");
    const actor = await workCapsuleActor(userId, context);
    if (!actor.principalId || !actor.agentPrincipalId) {
      return { success: false, error: "authority_context_required", message: "Use the governed Workroom tool dispatcher." };
    }
    ownerScope = workroomOwnerScope([actor.principalId, actor.agentPrincipalId]);
  }
  const picture = await loadAtlasPicture(prisma as never, {
    ...(portfolioRole ? { portfolioRole } : {}),
    ...(ownerScope ? { ownerScope } : {}),
  });
  const matching = health ? picture.rooms.filter((room) => room.health === health) : picture.rooms;
  return {
    success: true,
    data: { observedAt: picture.observedAt, total: picture.total, truncated: picture.truncated, counts: picture.counts,
      roomsMatching: matching.length, rooms: matching.slice(0, limit), dependencySummary: picture.dependencySummary },
    message: `${picture.total} workrooms${picture.truncated ? " (truncated)" : ""}; ${matching.length} match.`,
  };
}
