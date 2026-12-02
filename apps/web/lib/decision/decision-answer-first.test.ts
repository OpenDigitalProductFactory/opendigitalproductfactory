import { describe, expect, it } from "vitest";

import { containsRawId } from "@/lib/tool-approval-presentation";
import { plainAskFromQuestion, presentDecisionAnswerFirst } from "./decision-answer-first";

describe("raw ids in plain sentences (BI-713DF34D)", () => {
  it.each([
    "Close BI-0000AA07 now?", "Under ruling DI-0000EEEE5555, may we?", "Receipt cmx0000000000000000000004 was reported.",
    "Run record_owner_ruling again?", "See stances/ruling-di-0000eeee5555 first.",
    // Review MEDIUM 4: ids that dodge a plain pattern.
    "Close BI - 0000AA07 now?", "Close BI 0000AA07 now?", "Close BI\u20110000AA07 now?", "Close BI\u20130000AA07 now?",
    "Close \uFF22\uFF29\uFF0D\uFF10\uFF10\uFF10\uFF10\uFF21\uFF21\uFF10\uFF17 now?", "Close BI-0000\u200BAA07 now?",
    "Token 3f2b8c1e-9a4d-4c2e-8b7a-1d2e3f4a5b6c was used.", "Close bi-12345678 now?", "Close BI-12345678 now?",
  ])("flags %s", (text) => expect(containsRawId(text)).toBe(true));
  it.each([
    "Should we follow ISO-27001 for this customer?", "Is a yes/no answer enough?", "May a coworker close five finished test items?",
    "Should we send a COVID-19 notice?", "Do we adopt ISO/IEC 27001 controls?", "Does NIST SP 800-53 apply here?",
    "Must the site meet EN-301549 and EN 301 549?", "Does IEC 62443-3-3 cover this line?", "Is RFC 9110 the right reference?",
    "Do we need SOC 2 Type II and PCI-DSS?", "May the pre-authorization stand?",
  ])("leaves %s alone", (text) => expect(containsRawId(text)).toBe(false));
});

describe("approvalBrief bounds (BI-713DF34D review, MEDIUM 5)", () => {
  it("caps the whole brief at a word budget, not only each field", async () => {
    const { approvalBriefProblem, APPROVAL_BRIEF_MAX_WORDS } = await import("@/lib/tool-approval-presentation");
    const long = {
      ask: "May a coworker close five finished test items on your behalf today?",
      ifApproved: "The coworker marks those five finished items accepted on the test install and records that you authorized it, and nothing else in the backlog changes at all today or later.",
      ifDeclined: "The five items stay open until a person accepts each one of them by hand on the test install, which can take several days for everyone.",
      limit: "These five finished test items on the test install only.",
    };
    expect(approvalBriefProblem(long)).toMatch(new RegExp(`${APPROVAL_BRIEF_MAX_WORDS} words or fewer`));
  });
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
    expect(presentDecisionAnswerFirst({ question: "Ship it?", outcomePayload: {}, awaitingAnswer: false }).terms).toEqual([]);
  });
  it("ignores a stored brief that carries ids; the terms are the platform's", () => {
    const result = presentDecisionAnswerFirst({
      question: "Ship it?",
      outcomePayload: { approvalBrief: { ask: "Close BI-0000AA07?", ifApproved: "It closes now.", ifDeclined: "It stays open.", limit: "This one." } },
      awaitingAnswer: true,
    });
    expect(result.ask).toBe("Ship it?");
    expect(result.coworkerSays).toBeNull();
    expect(result.terms.map((row) => row.label)).toEqual(["When you record it", "If you don't answer", "Can it be undone", "Limited to"]);
  });

  it("never lets a usable brief replace the platform's terms (HIGH 1)", () => {
    const brief = { ask: "May a coworker close two finished test items?", ifApproved: "Both close.", ifDeclined: "Both stay open.", limit: "These two only." };
    const result = presentDecisionAnswerFirst({ question: "Ship it?", outcomePayload: { approvalBrief: brief }, awaitingAnswer: true });
    expect(result.ask).toBe(brief.ask);
    expect(result.coworkerSays).toEqual(brief);
    expect(result.terms.map((row) => row.text).join(" ")).not.toMatch(/Both close|These two only/);
    expect(result.terms.find((row) => row.label === "Limited to")!.text).toBe("This question and any open questions asking the same thing.");
  });
});
