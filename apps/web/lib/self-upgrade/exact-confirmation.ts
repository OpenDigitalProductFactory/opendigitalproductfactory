import { prisma } from "@dpf/db";
import { loadEnvironmentClassResolution } from "@/lib/install/environment-class";
import { getAgentToolGrantsAsync, isToolAllowedByGrants } from "@/lib/tak/agent-grants";
import { err, ok } from "@/lib/shared/action-result";
import { resolveCurrentSelfUpgradeTarget } from "./admission";
import { currentUpgradeConfirmationMatches, readyToSwapBudgetMs } from "./ready-to-swap-window";
import { selectSelfUpgradeAdmissionTarget } from "./target-admission";
import { createSelfUpgradeTargetBinding } from "./target-binding";

export type ExactUpgradeConfirmation = Readonly<{
  targetBinding: string;
  confirmedReadyToSwapMaxMs: number;
}>;

export function parseExactUpgradeConfirmation(params: Record<string, unknown>) {
  if (!Object.hasOwn(params, "targetBinding") && !Object.hasOwn(params, "confirmedReadyToSwapMaxMs")) {
    return { kind: "routine" } as const;
  }
  const { targetBinding, confirmedReadyToSwapMaxMs, reason } = params;
  if (Object.keys(params).some((key) => !["targetBinding", "confirmedReadyToSwapMaxMs", "reason"].includes(key))
    || (reason !== undefined && typeof reason !== "string")
    || typeof targetBinding !== "string" || !targetBinding || targetBinding.length > 2048
    || typeof confirmedReadyToSwapMaxMs !== "number" || !Number.isSafeInteger(confirmedReadyToSwapMaxMs)) {
    return { kind: "invalid" } as const;
  }
  return { kind: "exact", confirmation: { targetBinding, confirmedReadyToSwapMaxMs } } as const;
}

// A process/portal declaration alone cannot appoint an agent. Share the
// installer-backed eligibility check between approval preflight and admission.
export async function exactUpgradeInstallationIsEligible(): Promise<boolean> {
  const environment = await loadEnvironmentClassResolution({
    readConfig: async (key) => (await prisma.platformConfig.findUnique({ where: { key } }))?.value ?? null,
  });
  return (environment.environmentClass === "development" || environment.environmentClass === "test")
    && environment.environmentClass === environment.installerStateValue;
}

// The signed release is a selection, not authority. Re-read both the install
// class and the caller's persisted grant at admission.
async function checkExactUpgradeAuthority(agentId?: string) {
  if (!agentId) return err("self-upgrade-grant-required");
  if (!await exactUpgradeInstallationIsEligible()) return err("human-override-required");
  const grants = await getAgentToolGrantsAsync(agentId);
  return isToolAllowedByGrants("request_self_upgrade", grants)
    ? ok(null)
    : err("self-upgrade-grant-required");
}

export async function readExactUpgradeConfirmation(agentId?: string) {
  if (!(await checkExactUpgradeAuthority(agentId)).ok) return null;
  const target = await resolveCurrentSelfUpgradeTarget();
  if (target?.targetKind !== "release-artifact" || !target.targetTag) return null;
  const release = { targetKind: target.targetKind, targetTag: target.targetTag, targetSha: target.targetSha };
  return {
    ...release,
    targetBinding: createSelfUpgradeTargetBinding(release),
    confirmedReadyToSwapMaxMs: readyToSwapBudgetMs("paired-upgrade"),
  };
}

export async function validateExactUpgradeConfirmation(confirmation: ExactUpgradeConfirmation, agentId?: string) {
  const authority = await checkExactUpgradeAuthority(agentId);
  if (!authority.ok) return authority;
  if (!confirmation.targetBinding) return err("target-binding-invalid");
  const current = await resolveCurrentSelfUpgradeTarget();
  // Unlike an operator recovering missing discovery, the assignment here is
  // limited to a currently verified release on this installation.
  if (current?.targetKind !== "release-artifact" || !current.targetTag) return err("target-unavailable");
  const selection = selectSelfUpgradeAdmissionTarget({
    targetBinding: confirmation.targetBinding,
    supportTargetKind: "release-artifact",
    resolvedTarget: current,
  });
  if (!selection.ok) return selection;
  if (!currentUpgradeConfirmationMatches(confirmation.confirmedReadyToSwapMaxMs)) return err("maintenance-limit-changed");
  return selection;
}
