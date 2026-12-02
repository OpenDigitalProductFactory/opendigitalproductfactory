import { describe, expect, it } from "vitest";

import { classifyInferencePayload } from "./classify-payload";

describe("employment vocabulary in standards review (BI-6DE364C4)", () => {
  const prose = "The worker reports to the manager. Measure performance against the expected benefits.";
  const classify = (taskType: "build-review" | "conversation", content = prose) =>
    classifyInferencePayload({ messages: [{ role: "user", content }], systemPrompt: "", taskType });

  it("reports an ambiguous match without escalating review prose", () => {
    const result = classify("build-review");
    expect(result.matches).toEqual([expect.objectContaining({
      dataClass: "employee-records", reason: "employee-record-ambiguous-term", path: "messages[0].content",
    })]);
    expect(result.dataEvidencedClasses).toEqual([]);
    expect(result.overallSensitivity).toBe("internal");
  });

  it("keeps the same prose confidential in a conversation", () => {
    expect(classify("conversation").overallSensitivity).toBe("confidential");
  });

  it("keeps corroborated employee records restricted in reviews", () => {
    const result = classify("build-review", `${prose}\nEmployee record E-042: salary is $82,000.`);
    expect(result.matches.map((match) => match.reason)).toEqual(expect.arrayContaining([
      "employee-record-ambiguous-term", "employee-record-text",
    ]));
    expect(result.dataEvidencedClasses).toContain("employee-records");
    expect(result.overallSensitivity).toBe("restricted");
  });

  it("keeps an explicit confidential floor in reviews", () => {
    const result = classifyInferencePayload({
      messages: [{ role: "user", content: prose }], systemPrompt: "", taskType: "build-review",
      governedData: [{ assetId: "fixture-employee-record", classificationKnown: true, sensitivity: "confidential" }],
    });
    expect(result.overallSensitivity).toBe("confidential");
  });

  it("keeps unproven source code confidential alongside ambiguous prose", () => {
    expect(classify("build-review", `${prose}\n\nexport const threshold = 3;`).overallSensitivity)
      .toBe("confidential");
  });
});
