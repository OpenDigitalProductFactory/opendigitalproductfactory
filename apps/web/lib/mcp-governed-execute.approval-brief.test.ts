// BI-713DF34D: an unusable approvalBrief is refused at the one admission
// boundary every transport shares, before any approval request, proposal or
// handler runs. Direct human transports and coworker calls take the same path.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@dpf/db", () => ({ prisma: { taskRun: { findUnique: vi.fn(async () => ({ progressPayload: {}, a2aMetadata: {} })) } } }));
vi.mock("./mcp-task-review-recovery", () => ({ reviewRecoveryToolRefusal: vi.fn(async () => null) }));
import { _setGovernanceForTests, governedExecuteTool } from "./mcp-governed-execute";
import type { ToolResult } from "./mcp-tool-types";
import { coworkerAuthorityInputFixture as authorityInput } from "../test-support/coworker-authority-input-fixture";

const OWNER = { platformRole: "ceo", isSuperuser: true };
const ID_LADEN = { ask: "Record the answer on BI-71 3DF34D?", ifApproved: "Your answer is saved.",
  ifDeclined: "Nothing is recorded.", limit: "This review only." };
const USABLE = { ask: "Record your answer on the invoicing question?", ifApproved: "Your answer is saved.",
  ifDeclined: "Nothing is recorded.", limit: "This review only." };
const params = (approvalBrief: unknown) => ({
  interactionId: "DI-FIXTURE0001", answer: "Do not invoice customers this month.", approvalBrief,
});

let executeMock: ReturnType<typeof vi.fn>;
let envelopeCreate: ReturnType<typeof vi.fn>;
let audits: Array<Record<string, unknown>>;

beforeEach(() => {
  audits = [];
  executeMock = vi.fn(async (): Promise<ToolResult> => ({ success: true, message: "ok" }));
  envelopeCreate = vi.fn(async () => ({ id: "ENV-1", status: "proposed", expiresAt: new Date(Date.now() + 30 * 86_400_000) }));
  _setGovernanceForTests({
    resolveAgentGrants: async () => ["decision_record_create"],
    isAllowedByGrants: () => true,
    executeTool: executeMock as never,
    toolExecutionCreate: async (row: Record<string, unknown>) => { audits.push(row); return { id: `audit-${audits.length}` }; },
    toolExecutionReceiptCreate: async () => ({ id: "receipt-1" }),
    resolveCoworkerAuthorityInput: async () => authorityInput(),
    authorizationDecisionCreate: async () => undefined,
    authorityApprovalEnvelopeCreate: envelopeCreate as never,
    authorityApprovalTaskResume: async () => undefined,
    authorityApprovalEnvelopeFinalize: async () => undefined,
    policyAuthorityProjectionAttempt: async () => ({ outcome: "not-authorized" }),
    policyAuthorityEnvelopeReserve: async () => true, authorityExecutedOutcome: async () => null, toolPreflight: async () => null,
    gaidActorResolver: async (args: { context?: { agentId?: string }; userId: string }) => ({
      principalId: args.context?.agentId ? "PRN-COWORKER" : "PRN-HUMAN", gaid: args.context?.agentId ? "GAID-COWORKER" : "GAID-HUMAN",
      actorKind: args.context?.agentId ? "coworker" : "owner", actorRef: args.context?.agentId ?? args.userId,
    }),
  } as never);
});

afterEach(() => {
  _setGovernanceForTests({
    resolveAgentGrants: null, isAllowedByGrants: null, executeTool: null, toolExecutionCreate: null,
    toolExecutionReceiptCreate: null, resolveCoworkerAuthorityInput: null, authorizationDecisionCreate: null,
    authorityApprovalEnvelopeCreate: null, authorityApprovalTaskResume: null, authorityApprovalEnvelopeFinalize: null,
    policyAuthorityProjectionAttempt: null, policyAuthorityEnvelopeReserve: null, authorityExecutedOutcome: null, toolPreflight: null,
    gaidActorResolver: null,
  } as never);
});

const transports = [
  { name: "a direct human transport", source: "rest" as const, context: undefined },
  { name: "a coworker call", source: "agentic-loop" as const, context: { agentId: "AGT-100", threadId: "thread-1" } },
];

describe("approvalBrief admission is shared by every transport", () => {
  it.each(transports)("refuses an id-laden brief from $name before any approval or handler", async ({ source, context }) => {
    const result = await governedExecuteTool({
      toolName: "record_owner_ruling", rawParams: params(ID_LADEN), userId: "owner-1", userContext: OWNER, source,
      ...(context ? { context } : {}),
    });
    expect(result).toMatchObject({ success: false, error: "invalid_params" });
    expect(result.message).toMatch(/plain words/);
    expect(executeMock).not.toHaveBeenCalled();
    expect(envelopeCreate).not.toHaveBeenCalled();
    expect(audits).toHaveLength(1);
  });

  it("lets a usable brief through to the handler on a direct transport", async () => {
    const result = await governedExecuteTool({
      toolName: "record_owner_ruling", rawParams: params(USABLE), userId: "owner-1", userContext: OWNER, source: "rest",
    });
    expect(result.error).not.toBe("invalid_params");
    expect(executeMock).toHaveBeenCalledOnce();
  });
});
