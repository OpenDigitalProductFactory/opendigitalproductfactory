import { prisma } from "@dpf/db";
import { canAccessAuthoritySubject } from "@/lib/govern/authority/authority-subject";
import type { RehydrationRouteBinding } from "@/lib/govern/data/rehydration-token-vault";
import { CUSTOMER_SESSION_CAPABLE_ACCOUNT_STATUSES } from "@/lib/identity/customer-auth-policy";
import type { EffectiveAuthContext } from "@/lib/identity/effective-auth-context";

export async function loadPrivateDraftContact(actor: EffectiveAuthContext, contactId: string) {
  const subject = { kind: "contact", id: contactId } as const;
  if (!actor.principalId || !actor.actingAgentId || !canAccessAuthoritySubject(actor, subject)) return null;
  // An ambiguous delegation cannot identify which grant to recheck on return.
  if (actor.delegationGrantIds.length > 1) return null;

  const contact = await prisma.customerContact.findFirst({
    where: {
      id: contactId, isActive: true, mergedIntoId: null,
      account: {
        accountId: { in: actor.accountScope.accountIds },
        status: { in: [...CUSTOMER_SESSION_CAPABLE_ACCOUNT_STATUSES] },
      },
    },
    select: { id: true, email: true },
  });
  if (!contact || contact.id !== subject.id) return null;
  const binding: RehydrationRouteBinding = {
    expectedActor: {
      principalId: actor.principalId, actingAgentId: actor.actingAgentId,
      actingHumanUserId: actor.actingHumanUserId, delegationGrantId: actor.delegationGrantIds[0] ?? null,
    },
    subject, purpose: "coworker-assistance", surface: "private-customer",
    pathPrefixes: ["messages[1].content"],
  };
  return { message: { role: "user" as const, content: contact.email }, binding };
}

/** A dedicated two-message turn keeps the contact path stable and excludes history and tools. */
export async function composePrivateContactDraft(
  contactId: string, request: string, resolveCurrentActor: () => Promise<EffectiveAuthContext>,
) {
  const contact = await loadPrivateDraftContact(await resolveCurrentActor(), contactId);
  if (!contact) return null;
  const messages = [{ role: "user" as const, content: request }, contact.message];
  const systemPrompt = "Draft a private reply. Use the contact identifier from the second message only where needed.";
  const { routeAndCall } = await import("@/lib/inference/routed-inference");
  const result = await routeAndCall(messages, systemPrompt, "internal", {
    taskType: "draft", agentId: contact.binding.expectedActor.actingAgentId ?? undefined,
    responseRehydration: contact.binding, interactionMode: "sync", requiresStreaming: false,
  });
  if (!result.rehydrationHandle || !result.content || result.routeDecision.inferenceDataScreenReceipt?.transformation !== "tokenized") return null;

  const actor = await resolveCurrentActor();
  const current = await loadPrivateDraftContact(actor, contactId);
  if (!current || current.message.content !== contact.message.content) return null;
  const { screenInferencePayload } = await import("@/lib/inference/data-screening/screen-inference-payload");
  const fresh = screenInferencePayload({
    messages, systemPrompt, taskType: "draft", routeContext: { sensitivity: "internal" },
    purpose: contact.binding.purpose, destinationClass: "in-process",
  });
  const currentVersions = fresh.receipt.decisionVersions[0];
  if (!currentVersions || fresh.receipt.policyEffect === "deny" || fresh.receipt.policyEffect === "review") return null;
  const { rehydrateResponse } = await import("@/lib/govern/data/response-rehydration");
  const restored = rehydrateResponse({
    value: result.content, rehydrationHandle: result.rehydrationHandle, authContext: actor,
    purpose: contact.binding.purpose, surface: contact.binding.surface, currentVersions,
  });
  return restored.evidence.outcome === "rehydrated" ? restored.value : null;
}
