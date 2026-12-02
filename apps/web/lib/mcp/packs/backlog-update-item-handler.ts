// update_backlog_item MCP handler (extracted from mcp-tools.ts; relocated from
// the abandoned lib/mcp-handlers/ third-generation home into the pack layer —
// Simplify & Strengthen W9, BI-0E7B0953).
//
// Edits an existing backlog item's fields and — the BI-87A8BF2A structural write
// path — associates it with a DigitalProduct / taxonomy node / portfolio, then
// re-derives the denormalized BacklogItem.portfolioId via the canonical
// DigitalProduct -> taxonomy -> epic resolver. Status transitions still route
// through the dedicated status/triage tools.

import { attributeBacklogPortfolio, prisma } from "@dpf/db";
import { BACKLOG_SCOPE_KIND_VALUES } from "@/lib/explore/backlog";
import { BACKLOG_SENSITIVITY_VALUES, isBacklogSensitivity } from "@/lib/federation/cross-org-sharing";
import type { ToolResult } from "@/lib/mcp-tool-types";
import { peerOwnedStatusRefusal } from "@/lib/backlog/peer-owned-item";
import { OUTCOME_MAX_LENGTH } from "@/lib/backlog/intake-outcome";
import {
  resolveProductManagementScopeRefs,
  type ProductManagementScope,
} from "@/lib/product-management/product-management-scope";

function cleanStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const cleaned = [...new Set(value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean))];
  return cleaned;
}

function cleanOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function handleUpdateBacklogItem(
  params: Record<string, unknown>,
  userId?: string,
  context?: { agentId?: string },
): Promise<ToolResult> {
  const existing = await prisma.backlogItem.findUnique({ where: { itemId: String(params["itemId"]) } });
  if (!existing) return { success: false, error: "Item not found", message: `Item ${String(params["itemId"])} not found` };
  const data: Record<string, unknown> = {};
  if (typeof params["title"] === "string") data["title"] = params["title"];
  if (typeof params["status"] === "string") {
    // BI-C5794F1D: a work-sync mirror's status belongs to its origin installation.
    const peerOwned = peerOwnedStatusRefusal(existing.itemId, existing.body);
    if (peerOwned) {
      return { success: false, error: peerOwned.error, message: peerOwned.message, data: { originInstallationId: peerOwned.originInstallationId } };
    }
    // Block direct status mutations that should go through dedicated tools.
    // - Setting status='triaging' on an already-triaged item: use the retriage flow.
    // - Leaving triaging without going through triage_backlog_item: skips rationale + audit.
    if (params["status"] === "triaging" && existing.status !== "triaging") {
      return {
        success: false,
        error: "use_update_backlog_item_status_for_retriage",
        message: "To move a triaged item back to triaging, use update_backlog_item_status (it requires a reason and audits the retriage). update_backlog_item is for editing fields, not for status transitions.",
      };
    }
    if (existing.status === "triaging" && params["status"] !== "triaging") {
      return {
        success: false,
        error: "Use triage_backlog_item to leave triaging status",
        message: "Items in triaging must be moved out via triage_backlog_item so the decision is recorded with rationale.",
      };
    }
    if (params["status"] === "deferred" || params["status"] === "retired" || params["status"] === "awaiting-acceptance"
      || (params["status"] === "done" && existing.status !== "done")) {
      return {
        success: false,
        error: "use_update_backlog_item_status",
        message: "Use update_backlog_item_status for completion, deferral, or retirement so required evidence is audited. PR submit is the server actuator for awaiting-acceptance.",
      };
    }
    data["status"] = params["status"];
    // Track completion date
    const isTerminal = params["status"] === "done" || params["status"] === "retired";
    const wasTerminal = existing.status === "done" || existing.status === "retired";
    if (isTerminal && !wasTerminal) {
      data["completedAt"] = new Date();
    } else if (!isTerminal && wasTerminal) {
      data["completedAt"] = null;
    }
  }
  if (typeof params["priority"] === "number") data["priority"] = params["priority"];
  if (typeof params["body"] === "string") data["body"] = params["body"];
  if (typeof params["workType"] === "string") data["workType"] = params["workType"];
  if (typeof params["source"] === "string") data["source"] = params["source"];
  if (typeof params["proposedOutcome"] === "string") data["proposedOutcome"] = params["proposedOutcome"];
  // BI-8DE5429B: a person or agent correcting the outcome states it, which
  // replaces a derived draft. An empty value cannot clear it: every item keeps one.
  const statedOutcome = cleanOptionalString(params["outcome"]);
  if (statedOutcome) {
    data["outcome"] = statedOutcome.slice(0, OUTCOME_MAX_LENGTH);
    data["outcomeSource"] = "stated";
  }
  if (typeof params["scopeKind"] === "string") {
    const scopeKind = params["scopeKind"].trim();
    if (!(BACKLOG_SCOPE_KIND_VALUES as readonly string[]).includes(scopeKind)) {
      return {
        success: false,
        error: "invalid_scopeKind",
        message: `scopeKind must be one of ${BACKLOG_SCOPE_KIND_VALUES.join("|")}`,
      };
    }
    data["scopeKind"] = scopeKind;
  }
  // BI-0A5EE9C1: platform work reads as public; marking an item confidential or
  // restricted is how an operator keeps it closed. Every change is audited.
  let sensitivityChange: { from: string; to: string } | null = null;
  if (params["sensitivity"] !== undefined) {
    if (!isBacklogSensitivity(params["sensitivity"])) {
      return {
        success: false,
        error: "invalid_sensitivity",
        message: `sensitivity must be one of ${BACKLOG_SENSITIVITY_VALUES.join("|")}`,
      };
    }
    if (params["sensitivity"] !== existing.sensitivity) {
      data["sensitivity"] = params["sensitivity"];
      sensitivityChange = { from: existing.sensitivity, to: params["sensitivity"] };
    }
  }
  const archetypeCategories = cleanStringArray(params["archetypeCategories"]);
  if (archetypeCategories) data["archetypeCategories"] = archetypeCategories;
  const archetypeIds = cleanStringArray(params["archetypeIds"]);
  if (archetypeIds) data["archetypeIds"] = archetypeIds;
  if (typeof params["scopeRationale"] === "string") data["scopeRationale"] = params["scopeRationale"].trim() || null;
  const lifecycleTags = cleanStringArray(params["lifecycleTags"]);
  if (lifecycleTags) data["lifecycleTags"] = lifecycleTags;

  // Structural portfolio association: accept the stable human ids and resolve to
  // the FK ids (BacklogItem.digitalProductId / taxonomyNodeId / portfolioId).
  let explicitPortfolio = false;
  let touchedLinks = false;
  const productLineRef = cleanOptionalString(params["productLineId"]);
  const businessProductRef = cleanOptionalString(params["businessProductId"]);
  const digitalProductRef = cleanOptionalString(params["digitalProductId"]);
  const productScopeTouched =
    productLineRef !== null ||
    businessProductRef !== null ||
    digitalProductRef !== null;
  let classifiedAtProductBoundary = false;
  let classifiedScope: ProductManagementScope | null = null;
  if (productScopeTouched) {
    const organizationRef =
      cleanOptionalString(params["organizationId"]) ?? existing.organizationId;
    if (!organizationRef) {
      return {
        success: false,
        error: "organization_required",
        message:
          "organizationId is required when assigning product-management scope.",
      };
    }
    try {
      const scope = await resolveProductManagementScopeRefs(
        {
          organizationRef,
          productLineRef,
          businessProductRef,
          digitalProductRef,
        },
        prisma,
      );
      data["organizationId"] = scope.organizationId;
      data["productLineId"] = scope.productLineId;
      data["businessProductId"] = scope.businessProductId;
      data["digitalProductId"] = scope.digitalProductId;
      classifiedScope = scope;
      if (existing.demandStage === null) {
        data["demandStage"] = "raw";
        classifiedAtProductBoundary = true;
      }
      touchedLinks = true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Invalid product-management scope.";
      return { success: false, error: "invalid_product_scope", message };
    }
  } else if (cleanOptionalString(params["organizationId"])) {
    const organization = await prisma.organization.findFirst({
      where: {
        OR: [
          { id: cleanOptionalString(params["organizationId"])! },
          { orgId: cleanOptionalString(params["organizationId"])! },
          { slug: cleanOptionalString(params["organizationId"])! },
        ],
      },
      select: { id: true },
    });
    if (!organization) {
      return {
        success: false,
        error: "organization_not_found",
        message: `Organization ${String(params["organizationId"])} not found`,
      };
    }
    data["organizationId"] = organization.id;
  }
  if (typeof params["taxonomyNodeId"] === "string") {
    const node = await prisma.taxonomyNode.findUnique({
      where: { nodeId: params["taxonomyNodeId"] },
      select: { id: true },
    });
    if (!node) return { success: false, error: "taxonomy_node_not_found", message: `TaxonomyNode ${params["taxonomyNodeId"]} not found` };
    data["taxonomyNodeId"] = node.id;
    touchedLinks = true;
  }
  if (typeof params["portfolioSlug"] === "string") {
    const portfolio = await prisma.portfolio.findUnique({
      where: { slug: params["portfolioSlug"] },
      select: { id: true },
    });
    if (!portfolio) return { success: false, error: "portfolio_not_found", message: `Portfolio ${params["portfolioSlug"]} not found` };
    data["portfolioId"] = portfolio.id;
    explicitPortfolio = true;
  }

  await prisma.$transaction(async (tx) => {
    await tx.backlogItem.update({
      where: { itemId: String(params["itemId"]) },
      data,
    });
    if (sensitivityChange) {
      await tx.backlogItemActivity.create({
        data: {
          backlogItemId: existing.id,
          kind: "sensitivity_changed",
          summary: `Sensitivity changed from ${sensitivityChange.from} to ${sensitivityChange.to}`,
          payload: sensitivityChange,
          recordedById: userId ?? null,
          recordedByAgentId: context?.agentId ?? null,
        },
      });
    }
    if (classifiedAtProductBoundary) {
      await tx.backlogItemActivity.create({
        data: {
          backlogItemId: existing.id,
          kind: "demand_classified",
          summary: "Classified product demand into raw intake",
          payload: {
            from: "unclassified",
            to: "raw",
            organizationId: classifiedScope?.organizationId ?? null,
            productLineId: classifiedScope?.productLineId ?? null,
            businessProductId: classifiedScope?.businessProductId ?? null,
            digitalProductId: classifiedScope?.digitalProductId ?? null,
          },
          recordedById: userId ?? null,
          recordedByAgentId: context?.agentId ?? null,
        },
      });
    }
  });

  // BI-A63A9476: a new body (or a new organization, which moves its scope)
  // re-derives the item's MENTIONS edges.
  if ("body" in data || "organizationId" in data) {
    const { referenceWriter, syncBacklogItemReferences } = await import("@/lib/references/sync-references");
    await syncBacklogItemReferences({ id: existing.id }, referenceWriter({ userId, agentId: context?.agentId }));
  }

  // When links changed and the portfolio wasn't explicitly pinned, re-derive the
  // denormalized portfolioId cache from the links (product -> taxonomy -> epic).
  let resolvedPortfolioId: string | null = null;
  if (touchedLinks && !explicitPortfolio) {
    resolvedPortfolioId = await attributeBacklogPortfolio(existing.id);
  } else if (explicitPortfolio) {
    resolvedPortfolioId = String(data["portfolioId"]);
  }

  return {
    success: true,
    entityId: String(params["itemId"]),
    message: `Updated ${String(params["itemId"])}`,
    ...(resolvedPortfolioId !== null ? { data: { portfolioId: resolvedPortfolioId } } : {}),
  };
}
