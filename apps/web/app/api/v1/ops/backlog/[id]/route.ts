// PATCH /api/v1/ops/backlog/:id — update a backlog item
// DELETE /api/v1/ops/backlog/:id — delete a backlog item

import { NextResponse } from "next/server";
import { prisma } from "@dpf/db";
import { updateBacklogItemSchema } from "@dpf/validators";
import { authenticateRequest } from "@/lib/api/auth-middleware";
import { ApiError, apiError } from "@/lib/api/error";
import { apiSuccess } from "@/lib/api/response";
import { completeBacklogItemTransition } from "@/lib/backlog/initiative-readiness/backlog-terminal-transition";
import { terminalTransitionConflict } from "@/lib/backlog/initiative-readiness/terminal-transition-response";
import { peerOwnedStatusRefusal } from "@/lib/backlog/peer-owned-item";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { user } = await authenticateRequest(request);

    const { id } = await params;

    const body = await request.json();
    const parsed = updateBacklogItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid input", details: parsed.error.flatten() },
        { status: 422 },
      );
    }

    const existing = await prisma.backlogItem.findUnique({
      where: { id },
      select: { id: true, itemId: true, status: true, organizationId: true, body: true },
    });
    if (!existing) {
      throw apiError("NOT_FOUND", "Backlog item not found", 404);
    }

    const {
      title,
      body: itemBody,
      status,
      priority,
      epicId,
      scopeKind,
      archetypeCategories,
      archetypeIds,
      scopeRationale,
      lifecycleTags,
    } = parsed.data;

    // BI-C5794F1D: a work-sync mirror's status belongs to its origin installation.
    if (status !== undefined && status !== existing.status) {
      const peerOwned = peerOwnedStatusRefusal(existing.itemId, existing.body);
      if (peerOwned) throw apiError("PEER_OWNED_ITEM", peerOwned.message, 409);
    }

    if (status === "deferred" || status === "retired") {
      throw apiError(
        "VALIDATION_ERROR",
        "Use the governed backlog lifecycle action for deferred or retired decisions.",
        422,
      );
    }

    const isNowDone = status === "done";
    const wasDone = existing.status === "done" || existing.status === "retired";

    const updateData = {
      ...(title !== undefined && { title: title.trim() }),
      ...(itemBody !== undefined && { body: itemBody.trim() || null }),
      ...(status !== undefined && { status }),
      ...(priority !== undefined && { priority }),
      ...(epicId !== undefined && { epicId }),
      ...(scopeKind !== undefined && { scopeKind }),
      ...(archetypeCategories !== undefined && { archetypeCategories }),
      ...(archetypeIds !== undefined && { archetypeIds }),
      ...(scopeRationale !== undefined && { scopeRationale: scopeRationale?.trim() || null }),
      ...(lifecycleTags !== undefined && { lifecycleTags }),
      ...(!isNowDone && wasDone ? { completedAt: null } : {}),
    };

    if (isNowDone && existing.status !== "done") {
      const terminal = await completeBacklogItemTransition({
        itemId: existing.itemId,
        expectedStatus: existing.status,
        resolution: typeof body.resolution === "string" && body.resolution.trim()
          ? body.resolution.trim()
          : "Completed through the operations API by an authorized operator.",
        completionEvidence: body.completionEvidence,
        additionalData: updateData,
        actor: {
          actorType: "human",
          actorRef: user.id,
          humanContextRef: user.id,
          agentContextRef: null,
        },
        authority: {
          organizationId: existing.organizationId,
          actionKey: "update_backlog_item",
          objectRef: existing.itemId,
          rationale: { capability: "manage_backlog", source: "ops-api" },
          authoritySnapshot: {
            decision: "allow",
            effectiveHumanCapability: "manage_backlog",
            effectiveAgentGrant: "human-session",
            tokenScope: "organization",
            organizationId: existing.organizationId ?? "platform",
            actionKey: "update_backlog_item",
            policyVersion: "coworker-authority.v1",
          },
        },
      });
      if (!terminal.ok) {
        return terminalTransitionConflict(terminal);
      }
      const item = await prisma.backlogItem.findUnique({ where: { id } });
      return apiSuccess(item);
    }

    const item = await prisma.backlogItem.update({ where: { id }, data: updateData });

    return apiSuccess(item);
  } catch (e) {
    if (e instanceof ApiError) return e.toResponse();
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "An unexpected error occurred" },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await authenticateRequest(request);

    const { id } = await params;

    const existing = await prisma.backlogItem.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw apiError("NOT_FOUND", "Backlog item not found", 404);
    }

    const { assertBacklogItemGovernanceDeletable } = await import("@/lib/backlog/initiative-governance-deletion");
    await assertBacklogItemGovernanceDeletable(id);
    await prisma.backlogItem.delete({ where: { id } });

    return apiSuccess({ deleted: true });
  } catch (e) {
    if (e instanceof ApiError) return e.toResponse();
    if (e instanceof Error && "code" in e && e.code === "INITIATIVE_GOVERNANCE_RETENTION") {
      return NextResponse.json(
        { code: "INITIATIVE_GOVERNANCE_RETENTION", message: e.message },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "An unexpected error occurred" },
      { status: 500 },
    );
  }
}
