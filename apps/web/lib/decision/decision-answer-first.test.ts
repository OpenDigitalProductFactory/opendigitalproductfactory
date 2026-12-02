import { describe, expect, it } from "vitest";

import { containsRawId } from "@/lib/tool-approval-presentation";
import { plainAskFromQuestion, presentDecisionAnswerFirst } from "./decision-answer-first";

describe("raw ids in plain sentences (BI-713DF34D)", () => {
  it.each([
    "Close BI-0000AA07 now?", "Under ruling DI-0000EEEE5555, may we?", "Receipt cmx0000000000000000000004 was reported.",
    "Run record_owner_ruling again?", "See stances/ruling-di-0000eeee5555 first.",
  ])("flags %s", (text) => expect(containsRawId(text)).toBe(true));
  it.each([
    "Should we follow ISO-27001 for this customer?", "Is a yes/no answer enough?", "May a coworker close five finished test items?",
    "Should we send a COVID-19 notice?",
  ])("leaves %s alone", (text) => expect(containsRawId(text)).toBe(false));
});

describe("plainAskFromQuestion", () => {
  it("uses a short plain first sentence", () => {
    expect(plainAskFromQuestion("Should we raise prices by 10%? Context follows here.")).toBe("Should we raise prices by 10%?");
  });
  it("refuses a first sentence carrying ids or running long", () => {
    expect(plainAskFromQuestion("May an agent close BI-0000AA07? More.")).toBeNull();
    expect(plainAskFromQuestion(`${"word ".repeat(60)}?`)).toBeNull();
  });
});

describe("presentDecisionAnswerFirst", () => {
  it("states nothing about answering when nothing awaits an answer", () => {
    expect(presentDecisionAnswerFirst({ question: "Ship it?", outcomePayload: {}, awaitingAnswer: false }).rows).toEqual([]);
  });
  it("ignores a stored brief that carries ids, and keeps the undo line platform-owned", () => {
    const result = presentDecisionAnswerFirst({
      question: "Ship it?",
      outcomePayload: { approvalBrief: { ask: "Close BI-0000AA07?", ifApproved: "It closes now.", ifDeclined: "It stays open.", limit: "This one." } },
      awaitingAnswer: true,
    });
    expect(result.ask).toBe("Ship it?");
    expect(result.rows.map((row) => row.label)).toEqual(["When you answer", "If you don't answer", "Can it be undone"]);
    expect(result.rows[2]!.text).toBe("Only by a new decision.");
  });
});
