// BI-713DF34D review, MEDIUM 4: an unusable approvalBrief is refused when the
// call is admitted, before any approval request is created, so a person never
// receives a request whose explanation the card would have to drop.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const live = vi.hoisted(() => ({ task: vi.fn(), update: vi.fn(), guard: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: { taskRun: { findUnique: live.task, updateMany: live.update } } }));
vi.mock("@/lib/mcp-task-review-recovery", () => ({ reviewRecoveryToolRefusal: live.guard }));

import type { GovernedExecuteArgs } from "@/lib/mcp-governed-execute-types";
import type { ToolDefinition } from "@/lib/mcp-tool-types";
import { PLATFORM_TOOLS } from "@/lib/mcp-tools";

import type { CoworkerAuthorityInput } from "./coworker-authority-decision";
import { enforceCoworkerToolAuthority, setCoworkerToolAuthorityOverridesForTests } from "./coworker-tool-authority-gate";

const TOOL = PLATFORM_TOOLS.find((tool) => tool.name === "record_owner_ruling") as unknown as ToolDefinition;
const BRIEF = {
  ask: "Record your answer on the test-install restart question?",
  ifApproved: "Your answer is saved and the review closes.",
  ifDeclined: "Nothing is recorded; the review stays open.",
  limit: "This review only.",
};

function execution(rawParams: Record<string, unknown>): GovernedExecuteArgs {
  return {
    toolName: "record_owner_ruling",
    rawParams,
    userId: "user-1",
    userContext: { userId: "user-1", platformRole: "HR-000", isSuperuser: true },
    context: { agentId: "AGT-OPS", threadId: "thread-1" },
    source: "agentic-loop",
  };
}

function authorityInput(rawParams: Record<string, unknown>): CoworkerAuthorityInput {
  return {
    authContext: {
      principalId: "PRN-1", principalAliases: [], population: "workforce", platformRole: "HR-000", isSuperuser: true,
      employeeId: "EMP-1", managerScope: { directReportIds: [], indirectReportIds: [] }, teamIds: [],
      accountScope: { accountIds: [], contactIds: [], partnerAccountIds: [] },
      sensitivityClearance: ["public", "internal", "confidential", "restricted"],
      authentication: { source: "session", methods: [], contextClassReference: null },
      actingHumanUserId: "user-1", actingAgentId: "AGT-OPS", delegationGrantIds: [], grantedCapabilities: [],
    },
    action: {
      toolName: "record_owner_ruling", requiredCapability: null, agentGrantAllowed: true, sideEffect: true,
      executionMode: "proposal", routeContext: null, approvalPolicy: "none", consequence: "authority",
      policyProjectionAllowed: false,
    },
    steering: "none",
    subject: { kind: "platform", id: "dpf" },
    delegation: null,
    integration: { required: false, state: "not-required" },
    dataPolicy: { sensitivity: "internal", maskingRequired: false, maskingSatisfied: true, decisionVersionsCurrent: true },
    task: null,
    rawParams,
  } as unknown as CoworkerAuthorityInput;
}

let ensure: ReturnType<typeof vi.fn>;

function arrange(rawParams: Record<string, unknown>) {
  ensure = vi.fn(async () => ({ id: "ENV-NEW", status: "proposed", expiresAt: new Date(Date.now() + 86_400_000) }));
  setCoworkerToolAuthorityOverridesForTests({
    resolveCoworkerAuthorityInput: async () => authorityInput(rawParams),
    authorizationDecisionCreate: async () => ({}),
    authorityApprovalEnvelopeCreate: ensure as never,
    authorityApprovalTaskResume: vi.fn() as never,
    policyAuthorityProjectionAttempt: async () => ({ outcome: "not-authorized" }),
    policyAuthorityEnvelopeReserve: vi.fn() as never,
    authorityExecutedOutcome: async () => null,
  });
}

beforeEach(() => { vi.clearAllMocks(); live.task.mockResolvedValue(null); live.guard.mockResolvedValue(null); });
afterEach(() => setCoworkerToolAuthorityOverridesForTests({
  resolveCoworkerAuthorityInput: null, authorizationDecisionCreate: null, authorityApprovalEnvelopeCreate: null,
  authorityApprovalTaskResume: null, policyAuthorityProjectionAttempt: null, policyAuthorityEnvelopeReserve: null,
  authorityExecutedOutcome: null,
}));

describe("approvalBrief admission (BI-713DF34D)", () => {
  it.each([
    ["a record id", { ...BRIEF, ask: "Record your answer on DI-0000AAAA1111?" }],
    ["a split id", { ...BRIEF, ifApproved: "The review BI - 0000AA07 closes." }],
    ["an unknown field", { ...BRIEF, reversible: true }],
    ["too many words", { ...BRIEF, ifApproved: `${"Your answer is saved and every matching review closes today. ".repeat(5)}Done.` }],
  ])("refuses a brief with %s before any approval request exists", async (_label, approvalBrief) => {
    const rawParams = { interactionId: "DI-0000AAAA1111", answer: "Go ahead with the restart.", approvalBrief };
    arrange(rawParams);
    const result = await enforceCoworkerToolAuthority(execution(rawParams), TOOL, true);
    expect(result).toMatchObject({ outcome: "not-admitted", result: { success: false, error: "invalid_params" } });
    expect((result as { result: { message: string } }).result.message).toMatch(/approvalBrief/);
    expect(ensure).not.toHaveBeenCalled();
  });

  it("lets a usable brief through to the approval request", async () => {
    const rawParams = { interactionId: "DI-0000AAAA1111", answer: "Go ahead with the restart.", approvalBrief: BRIEF };
    arrange(rawParams);
    const result = await enforceCoworkerToolAuthority(execution(rawParams), TOOL, true);
    expect(result, JSON.stringify(result)).not.toMatchObject({ outcome: "not-admitted" });
    expect(ensure, JSON.stringify(result)).toHaveBeenCalledTimes(1);
  });
});
