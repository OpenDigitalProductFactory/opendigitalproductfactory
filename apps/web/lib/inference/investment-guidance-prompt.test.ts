import { describe, expect, it } from "vitest";
import { systemPromptWithInvestmentGuidance } from "./investment-guidance-prompt";

describe("adapter-time funding guidance (BI-D95E97B1)", () => {
  it("is appended to ordinary calls and omitted from tokenized projections", () => {
    expect(systemPromptWithInvestmentGuidance("base", "Funding scope: synthetic", undefined)).toBe("base\n\nFunding scope: synthetic");
    expect(systemPromptWithInvestmentGuidance("base", "Funding scope: synthetic", { projected: false })).toBe("base\n\nFunding scope: synthetic");
    expect(systemPromptWithInvestmentGuidance("base", "Funding scope: synthetic", { projected: true })).toBe("base");
    expect(systemPromptWithInvestmentGuidance("base", null, undefined)).toBe("base");
  });
});
