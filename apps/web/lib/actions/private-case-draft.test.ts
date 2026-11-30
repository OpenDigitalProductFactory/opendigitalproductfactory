import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  auth: vi.fn(), scope: vi.fn(), effective: vi.fn(), agent: vi.fn(), lifecycle: vi.fn(), compose: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth: m.auth }));
vi.mock("@/lib/work-management/portal-case-loader", () => ({ loadPortalDraftAssignment: m.scope }));
vi.mock("@/lib/identity/load-effective-auth-context", () => ({ loadEffectiveAuthContext: m.effective }));
vi.mock("@dpf/db", () => ({ prisma: { agent: { findFirst: m.agent } } }));
vi.mock("@/lib/coworker-lifecycle/lifecycle-gate", () => ({ evaluateLifecycleGate: m.lifecycle }));
vi.mock("@/lib/tak/private-draft-contact", () => ({ composePrivateContactDraft: m.compose }));
import { draftPrivateCaseReply } from "./private-case-draft";
const customer = { id: "u", type: "customer", contactId: "self", accountId: "own" };
const assignment = { itemId: "i", assignedToAgentId: "a" };

beforeEach(() => {
  vi.resetAllMocks();
  m.auth.mockResolvedValue({ user: customer });
  m.scope.mockResolvedValue(assignment);
  m.agent.mockImplementation(async ({ where }) => ({ agentId: where.id, sensitivity: "internal" }));
  m.lifecycle.mockResolvedValue({ allowed: true });
  m.effective.mockResolvedValue({ principalId: "p" });
  m.compose.mockImplementation(async (_contact, _request, resolve) => {
    await resolve();
    await resolve();
    return "private reply";
  });
});

it("uses only the signed-in contact and current case coworker", async () => {
  expect(await draftPrivateCaseReply("own-case")).toBe("private reply");
  expect(m.scope).toHaveBeenCalledWith(expect.anything(), "own", "own-case");
  expect(m.compose).toHaveBeenCalledWith("self", expect.any(String), expect.any(Function));
  expect(m.agent).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: "a", archived: false, status: "active", toolGrants: { some: { grantKey: "crm_read" } } },
  }));
});

it.each(["signed out", "foreign case", "missing grant", "inactive coworker"])(
  "refuses %s before inference", async reason => {
    if (reason === "signed out") m.auth.mockResolvedValue(null);
    if (reason === "foreign case") m.scope.mockResolvedValue(null);
    if (reason === "missing grant") m.agent.mockResolvedValue(null);
    if (reason === "inactive coworker") m.lifecycle.mockResolvedValue({ allowed: false });
    expect(await draftPrivateCaseReply("case")).toBeNull();
    expect(m.compose).not.toHaveBeenCalled();
  },
);

it.each(["case closed", "reassigned", "different contact", "different account", "revoked grant"])(
  "withholds the buffered response when access changes: %s", async reason => {
    if (reason === "case closed" || reason === "reassigned") {
      m.scope.mockResolvedValueOnce(assignment).mockResolvedValueOnce(assignment)
        .mockResolvedValue(reason === "case closed" ? null : { ...assignment, assignedToAgentId: "b" });
    } else if (reason === "revoked grant") {
      const active = { agentId: "a", sensitivity: "internal" };
      m.agent.mockResolvedValueOnce(active).mockResolvedValueOnce(active).mockResolvedValue(null);
    } else {
      const changed = reason === "different contact" ? { contactId: "other" } : { accountId: "other" };
      m.auth.mockResolvedValueOnce({ user: customer }).mockResolvedValueOnce({ user: customer })
        .mockResolvedValue({ user: { ...customer, ...changed } });
    }
    expect(await draftPrivateCaseReply("case")).toBeNull();
    expect(m.compose).toHaveBeenCalledOnce();
  },
);
