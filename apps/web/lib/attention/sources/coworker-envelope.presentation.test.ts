// BI-713DF34D re-check H1b: a tool whose terms depend on its actual target
// resolves them per request, from that target; the static registry text is
// never shown when the target says otherwise, and an unresolvable target fails
// closed to no presentation.
import { describe, expect, it, vi } from "vitest";

const { resolve } = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock("@/lib/mcp-tools", () => ({
  PLATFORM_TOOLS: [{
    name: "record_ruling_fixture",
    consequence: "authority",
    approvalPresentation: {
      question: "Record your answer?", what: "Closes this review and any open reviews asking the same thing.",
      impact: "Only by a new decision.", reversibility: "authority", allowedParams: ["interactionId", "answer"],
      limit: "This review and any open reviews asking the same thing.",
    },
    resolveApprovalPresentation: resolve,
  }],
}));

import { loadCoworkerEnvelopeItems, type CoworkerEnvelopeRow } from "./coworker-envelope";
import { envelopePrimaryDecision } from "../envelope-answer-first";

const NOW = Date.parse("2026-12-01T20:00:00.000Z");
const OWNER = "owner-fixture";

function envelope(): CoworkerEnvelopeRow {
  return {
    id: "env-fixture", coworkerAgentId: "AGT-FIXTURE", delegatingUserId: OWNER, manifestActionId: "record_ruling_fixture",
    rationale: "Needs the owner.", status: "proposed", taskRunId: null,
    expiresAt: new Date("2026-12-02T20:00:00.000Z"), createdAt: new Date("2026-12-01T19:00:00.000Z"),
    argsJson: { interactionId: "DI-FIXTURE", answer: "Hold the release until the check runs." },
  } as CoworkerEnvelopeRow;
}

async function load() {
  const db = {
    coworkerActionEnvelope: { findMany: vi.fn(async () => [envelope()]) },
    toolExecution: { findMany: vi.fn(async () => []) },
  };
  const [item] = await loadCoworkerEnvelopeItems(db as never, OWNER, NOW);
  return item!.envelope!.decision;
}

describe("per-request approval terms", () => {
  it("shows the terms resolved from the actual target", async () => {
    resolve.mockResolvedValue({
      question: "Record your answer?", what: "Closes this build review only.", impact: "Only by a new decision.",
      reversibility: "authority", allowedParams: ["interactionId", "answer"], limit: "This build review only.",
    });
    const decision = await load();
    expect(resolve).toHaveBeenCalledWith({ interactionId: "DI-FIXTURE", answer: "Hold the release until the check runs." });
    const primary = envelopePrimaryDecision(decision);
    expect(primary.limit).toBe("This build review only.");
    expect(JSON.stringify(primary)).not.toMatch(/same thing/);
  });

  it.each([
    ["cannot be resolved", async () => null],
    ["fails to resolve", async () => { throw new Error("database unavailable"); }],
  ])("fails closed to no presentation when the target %s", async (_label, impl) => {
    resolve.mockImplementation(impl);
    const decision = await load();
    expect(decision.approvalPresentation).toBeUndefined();
    expect(JSON.stringify(envelopePrimaryDecision(decision))).not.toMatch(/same thing/);
  });
});
