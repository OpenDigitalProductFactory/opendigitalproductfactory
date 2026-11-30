"use server";

import { prisma } from "@dpf/db";
import { auth } from "@/lib/auth";
import { evaluateLifecycleGate } from "@/lib/coworker-lifecycle/lifecycle-gate";
import { loadEffectiveAuthContext } from "@/lib/identity/load-effective-auth-context";
import { composePrivateContactDraft } from "@/lib/tak/private-draft-contact";
import { getAgentSensitivity } from "@/lib/agent-sensitivity";
import { loadPortalDraftAssignment, type PortalCasePrismaClient } from "@/lib/work-management/portal-case-loader";

export async function draftPrivateCaseReply(caseKey: string): Promise<string | null> {
  if (typeof caseKey !== "string" || !caseKey || caseKey.length > 512) return null;
  try {
    const resolve = async () => {
      const user = (await auth())?.user;
      if (user?.type !== "customer" || !user.contactId || !user.accountId) return null;
      const assignment = await loadPortalDraftAssignment(prisma as unknown as PortalCasePrismaClient, user.accountId, caseKey);
      if (!assignment) return null;
      const agent = await prisma.agent.findFirst({
        where: { id: assignment.assignedToAgentId, archived: false, status: "active",
          toolGrants: { some: { grantKey: "crm_read" } } },
        select: { agentId: true, sensitivity: true },
      });
      if (!agent || !["public", "internal"].includes(agent.sensitivity)
        || !["public", "internal"].includes(getAgentSensitivity(agent.agentId) ?? "internal")) return null;
      if (!(await evaluateLifecycleGate(agent.agentId, { purpose: "chat" })).allowed) return null;
      const actor = await loadEffectiveAuthContext({ user, actingAgentId: agent.agentId,
        authentication: { source: "session" }, grantedCapabilities: [] });
      return { actor, contactId: user.contactId, accountId: user.accountId, itemId: assignment.itemId, agentId: agent.agentId };
    };
    const initial = await resolve();
    if (!initial) return null;
    return await composePrivateContactDraft(initial.contactId, "Draft a brief private case update request including my reply address.", async () => {
      const fresh = await resolve();
      if (!fresh || fresh.accountId !== initial.accountId || fresh.contactId !== initial.contactId
        || fresh.itemId !== initial.itemId || fresh.agentId !== initial.agentId
        || fresh.actor.principalId !== initial.actor.principalId) throw new Error("Private draft access changed");
      return fresh.actor;
    });
  } catch {
    // Provider and authorization errors can contain identifiers. Return a bounded result.
    return null;
  }
}
