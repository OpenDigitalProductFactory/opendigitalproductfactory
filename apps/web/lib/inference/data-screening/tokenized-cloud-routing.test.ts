import { describe, expect, it } from "vitest";
import { createRoutedInferenceScreen } from "./routed-screening";

// Synthetic reproductions, never captured conversation content.
describe("ordinary conversation and tokenized cloud eligibility", () => {
  const screen = (content: string) => createRoutedInferenceScreen({
    messages: [{ role: "user", content }],
    systemPrompt: "",
    taskType: "conversation",
    routeContext: { sensitivity: "public" },
  });

  it.each([
    "Explain how an employee record schema should be designed.",
    "Design a performance review workflow with synthetic examples.",
    "Which fields belong in a personnel file template?",
  ])("does not force domain discussion onto local inference: %s", (content) => {
    expect(screen(content).screen.receipt.routeEffect).toBe("allow");
  });

  it.each([
    "Ada was suspended under the performance review workflow.",
    "Her employee record schema contains a warning.",
    "Ada's personnel file template includes her disciplinary note.",
    "Employee record schema: Ada Example, suspended.",
    "Design a performance review workflow. Her salary is being reviewed.",
    "Which fields belong in a personnel file template? Employee record: Ada Example.",
    "Synthetic template: Employee salary is 125000.",
  ])("retains protected evidence alongside design vocabulary: %s", (content) => {
    expect(screen(content).screen.receipt.routeEffect).toBe("local-only");
  });

  it("explains a held unbound contact without recording its address", () => {
    const { receipt } = screen("Draft a greeting for ada@example.com.").screen;
    expect(receipt.explanationCodes).toContain("mask-materiality-unbound");
    expect(JSON.stringify(receipt)).not.toContain("ada@example.com");
  });

  it("tokenizes contact details before routing without a replaceable hint", () => {
    const result = createRoutedInferenceScreen({
      messages: [{ role: "user", content: "Draft a greeting for ada@example.com." }],
      systemPrompt: "", taskType: "conversation", routeContext: { sensitivity: "public" },
      responseRehydration: {
        expectedActor: { principalId: "PRN-SYNTHETIC", actingHumanUserId: "synthetic-user", actingAgentId: null, delegationGrantId: null },
        purpose: "coworker-assistance", surface: "private-customer",
        subject: { kind: "account", id: "synthetic-account" }, pathPrefixes: ["messages"],
      },
    });
    expect(result.screen.receipt.transformation).toBe("tokenized");
    expect(JSON.stringify(result.screenInput)).not.toContain("ada@example.com");
    expect(result.screen.receipt.routeEffect).toBe("allow");
  });

  it("retains the boundary for a concrete employee compensation record", () => {
    const result = screen("Employee record: Ada Example; salary: $125,000; disciplinary note: suspended.");
    expect(result.screen.receipt.routeEffect).toBe("local-only");
  });
});
