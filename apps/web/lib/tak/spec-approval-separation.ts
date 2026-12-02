import { validInitiativeGateReceipt } from "@/lib/backlog/initiative-readiness/receipt-validation";
import { parseInitiativeReviewArtifactRef } from "@/lib/mcp-task-review-contract";

export type SpecApprovalSeparationDb = {
  backlogItemActivity?: { findMany(args: {
    where: { backlogItem: { itemId: string }; kind: "initiative_gate_receipt"; gateKey: "design_spec" };
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }];
    take: 1;
    select: { id: true; gateKey: true; payload: true };
  }): Promise<Array<{ id: string; gateKey: string | null; payload: unknown }>> };
  principalAlias?: { findMany(args: {
    where: {
      aliasType: "agent"; issuer: ""; aliasValue: { in: string[] };
      OR: [{ principalId: { in: string[] } }, { principal: { principalId: { in: string[] } } }];
    };
    select: { aliasValue: true };
  }): Promise<Array<{ aliasValue: string }>> };
};

type SpecApprovalSeparation =
  | { state: "not-applicable" | "unavailable" }
  | { state: "current-pass"; excludedAgentIds: ReadonlySet<string> };

/** Use the latest governed row, not an older pass superseded by a failure.
 * The selected repository/path/blob identifies the current design bytes even
 * when another file advanced the Workroom head. The outgoing packet still
 * binds the exact selected commit and Workroom head separately.
 */
export async function specApprovalSeparation(
  db: SpecApprovalSeparationDb,
  itemId: string,
  repositoryFullName: string,
  artifact: { path: string; providerBlobId: string },
  candidateAgentIds: string[],
): Promise<SpecApprovalSeparation> {
  if (!db.backlogItemActivity) return { state: "unavailable" };
  try {
    const rows = await db.backlogItemActivity.findMany({
      where: { backlogItem: { itemId: itemId }, kind: "initiative_gate_receipt", gateKey: "design_spec" },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      take: 1,
      select: { id: true, gateKey: true, payload: true },
    });
    const latest = rows.find((row) => row.gateKey === "design_spec");
    if (!latest) return { state: "not-applicable" };
    if (!validInitiativeGateReceipt(latest.payload, {
      receiptId: latest.id, gate: "design-spec", subject: { kind: "backlog-item", id: itemId },
    })) return { state: "unavailable" };
    const receipt = latest.payload as Record<string, unknown>;
    const source = parseInitiativeReviewArtifactRef(receipt.artifactRef);
    if (!source) return { state: "unavailable" };
    if (receipt.decision !== "pass" || source.kind !== "repo-blob-at-commit"
      || source.repositoryFullName.toLowerCase() !== repositoryFullName.toLowerCase()
      || source.path !== artifact.path
      || source.providerBlobId !== artifact.providerBlobId) return { state: "not-applicable" };

    const author = /^principal:([^|]+)\|agent:([^|]+)$/.exec(String(receipt.artifactAuthorRef));
    const [, authorPrincipalId, authorAgentId] = author ?? [];
    if (!authorPrincipalId || authorPrincipalId === "null" || !authorAgentId || !db.principalAlias) return { state: "unavailable" };
    const excludedAgentIds = new Set([receipt.reviewerAgentId as string]);
    if (authorAgentId !== "null") excludedAgentIds.add(authorAgentId);
    const principalIds = [...new Set([authorPrincipalId, receipt.reviewerPrincipalId as string])];
    const aliases = candidateAgentIds.length === 0 ? [] : await db.principalAlias.findMany({
      where: {
        aliasType: "agent", issuer: "", aliasValue: { in: candidateAgentIds },
        // Repository authors are recorded by Principal row id; reviewer
        // identities are recorded by the canonical principal key.
        OR: [{ principalId: { in: principalIds } }, { principal: { principalId: { in: principalIds } } }],
      },
      select: { aliasValue: true },
    });
    for (const alias of aliases) excludedAgentIds.add(alias.aliasValue);
    return { state: "current-pass", excludedAgentIds };
  } catch {
    return { state: "unavailable" };
  }
}
