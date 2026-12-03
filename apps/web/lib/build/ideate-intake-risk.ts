import { prisma } from "@dpf/db";
import { loadIntakeControllerCommission } from "@/lib/ecosystem/intake-controller-authority";
import { securityOriginKind } from "@/lib/ecosystem/security-finding-groups";
import { backlogOriginMarker, composeIngestBody } from "@/lib/operate/backlog-ingest";
import type { DeliverableSensitivity } from "@/lib/explore/build-process-matrix";
import { isRecord } from "@/lib/shared/coerce";

const CODE_SCAN_ORIGIN = securityOriginKind("code-scanning-rule");

export type IdeateBacklogIntake = {
  title: string;
  body: string | null;
  source: string | null;
  workType: string | null;
  effortSize: string | null;
  triageOutcome: string | null;
  sensitivity: string;
  scopeKind: string | null;
  organizationId: string | null;
};

/**
 * Scanner text describes a finding, not the consequence of starting design on
 * it. Only an unchanged, locally filed scan for the commissioned repository
 * supports that distinction. An origin marker in editable prose proves nothing.
 *
 * This classifies only the start of design. It does not reclassify the payload,
 * grant work-pattern authority, replace the decision/regulatory gates, or
 * lower the risk of any code, deployment, credential, or disclosure action.
 */
export async function resolveIdeateIntakeRisk(
  backlogId: string,
  intake: IdeateBacklogIntake,
  payloadSensitivity: DeliverableSensitivity,
): Promise<DeliverableSensitivity> {
  if (
    payloadSensitivity !== "high"
    || intake.source !== "automated-detection"
    || intake.workType !== "bug"
    || intake.effortSize !== "small"
    || intake.triageOutcome !== "build"
    || (intake.sensitivity !== "public" && intake.sensitivity !== "internal")
    || (intake.scopeKind !== null && intake.scopeKind !== "platform")
    || intake.organizationId !== null
  ) return payloadSensitivity;

  const originActivity = await prisma.backlogItemActivity.findFirst({
    where: {
      backlogItemId: backlogId,
      kind: "intake_origin",
      AND: [
        { payload: { path: ["createdBy"], equals: "backlog-ingest" } },
        { payload: { path: ["origin", "kind"], equals: CODE_SCAN_ORIGIN } },
      ],
    },
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    select: { payload: true },
  });
  const payload = originActivity?.payload;
  if (!isRecord(payload) || payload.createdBy !== "backlog-ingest") return payloadSensitivity;
  const { origin, source } = payload;
  if (
    !isRecord(origin) || origin.kind !== CODE_SCAN_ORIGIN || typeof origin.id !== "string"
    || !isRecord(source) || source.state !== "open"
    || typeof source.repository !== "string" || !source.repository
    || typeof source.body !== "string" || source.title !== intake.title
    || !origin.id.startsWith(`${source.repository}#`)
    || intake.body !== composeIngestBody(source.body, backlogOriginMarker(CODE_SCAN_ORIGIN, origin.id))
  ) return payloadSensitivity;

  const commission = await loadIntakeControllerCommission();
  if (!commission.commissioned) return payloadSensitivity;
  const commissionedRepository = `${commission.repo.owner}/${commission.repo.name}`.toLowerCase();
  // Treat design for an authenticated scanner finding as elevated. The actual
  // work and any planned effects are assessed anew at their own boundaries.
  return commissionedRepository === source.repository ? "elevated" : payloadSensitivity;
}
