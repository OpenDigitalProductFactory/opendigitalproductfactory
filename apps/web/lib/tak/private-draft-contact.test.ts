import { beforeEach, expect, it, vi } from "vitest";
import type { EffectiveAuthContext } from "@/lib/identity/effective-auth-context";
import { loadPrivateDraftContact } from "./private-draft-contact";
const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: { customerContact: { findFirst } } }));
const actor = {
  principalId: "synthetic-principal", actingHumanUserId: "synthetic-human",
  actingAgentId: "synthetic-agent", population: "workforce",
  accountScope: { contactIds: ["contact-1"], accountIds: ["account-1"], partnerAccountIds: [] },
  grantedCapabilities: ["view_customer"], delegationGrantIds: [],
} as unknown as EffectiveAuthContext;
beforeEach(() => findFirst.mockReset());
it("refuses a different contact before reading its value", async () => {
  expect(await loadPrivateDraftContact(actor, "contact-2")).toBeNull();
  expect(findFirst).not.toHaveBeenCalled();
});
it("binds the retrieved field to the current contact and only the dedicated message", async () => {
  findFirst.mockResolvedValue({ id: "contact-1", email: "synthetic@example.test" });
  const draft = await loadPrivateDraftContact(actor, "contact-1");
  expect(findFirst.mock.calls[0][0].where).toMatchObject({ id: "contact-1", isActive: true, mergedIntoId: null });
  expect(draft?.message.content).toBe("synthetic@example.test");
  expect(draft?.binding).toMatchObject({ subject: { kind: "contact", id: "contact-1" }, pathPrefixes: ["messages[1].content"] });
});
it("refuses workforce CRM capability without a current contact assignment", async () => {
  const workforce = { ...actor, accountScope: { accountIds: [], contactIds: [], partnerAccountIds: [] } };
  expect(await loadPrivateDraftContact(workforce, "contact-1")).toBeNull();
  expect(findFirst).not.toHaveBeenCalled();
});
it("requires the directory record to remain active in a currently authorized account", async () => {
  findFirst.mockResolvedValue(null);
  expect(await loadPrivateDraftContact(actor, "contact-1")).toBeNull();
  expect(findFirst.mock.calls[0][0].where.account.accountId).toEqual({ in: ["account-1"] });
});

it("restores a tokenized private reply only while contact authority remains current", async () => {
  const { createRoutedInferenceScreen } = await import("@/lib/inference/data-screening/routed-screening");
  const { composePrivateContactDraft } = await import("./private-draft-contact");
  const routed = await import("@/lib/inference/routed-inference");
  const route = vi.spyOn(routed, "routeAndCall").mockImplementation(async (messages, systemPrompt, sensitivity, options) => {
    const projected = createRoutedInferenceScreen({
      messages, systemPrompt, taskType: "draft", routeContext: { sensitivity: "internal" },
      responseRehydration: options?.responseRehydration,
    });
    expect(JSON.stringify(projected.screenInput.messages)).not.toContain("synthetic@example.com");
    return {
      content: String(projected.screenInput.messages[1].content),
      rehydrationHandle: projected.rehydrationHandle,
      routeDecision: { inferenceDataScreenReceipt: projected.screen.receipt },
    } as Awaited<ReturnType<typeof routed.routeAndCall>>;
  });
  try {
    findFirst.mockResolvedValue({ id: "contact-1", email: "synthetic@example.com" });
    const allowed = { ...actor, sensitivityClearance: ["public", "internal", "confidential", "restricted"] } as EffectiveAuthContext;
    expect(await composePrivateContactDraft("contact-1", "Draft a greeting", async () => allowed)).toBe("synthetic@example.com");
    const revoked = { ...allowed, accountScope: { ...allowed.accountScope, contactIds: [] } };
    const resolve = vi.fn().mockResolvedValueOnce(allowed).mockResolvedValueOnce(revoked);
    expect(await composePrivateContactDraft("contact-1", "Draft a greeting", resolve)).toBeNull();
  } finally {
    route.mockRestore();
  }
});
