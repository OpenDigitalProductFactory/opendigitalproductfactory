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
