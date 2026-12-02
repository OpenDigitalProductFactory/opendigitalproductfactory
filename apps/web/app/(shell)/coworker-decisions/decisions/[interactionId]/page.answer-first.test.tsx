// @vitest-environment jsdom
//
// BI-713DF34D — a business decision waiting for the owner's answer reads
// answer-first: one plain sentence, what answering and not answering do,
// whether it can be undone, then the answer control on this page. Record ids,
// caller, token, options and doctrine stay on the record under a closed
// Details. The measurement prints for the PR record.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dpf/db", () => ({
  prisma: {
    decisionInteraction: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
    decisionResolutionProposal: { findFirst: vi.fn(async () => null) },
    workroom: { findFirst: vi.fn(async () => null) },
    taskRun: { findUnique: vi.fn(async () => null) },
    featureBuild: { findUnique: vi.fn(async () => null) },
    agent: { findUnique: vi.fn(async () => ({ agentId: "AGT-EXT-BUILDER", name: "External builder", role: "builder" })) },
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => { throw new Error("not-found"); }),
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/actions/org-decision-capture", () => ({ captureOrgDecisionOutcome: vi.fn() }));

import { prisma } from "@dpf/db";
import { measureArrival } from "@/lib/ux-budget/arrival-measure";
import { containsRawId } from "@/lib/tool-approval-presentation";

// Synthetic, shaped like the question that prompted this item: the whole
// context and evidence written into the question, with record ids throughout.
const LONG_QUESTION = [
  "Under standing ruling DI-0000AAAA1111 (stances/ruling-di-0000aaaa1111, reported v1 cmx0000000000000000000001),",
  "may an agent act for the vacant test operator role to record acceptance-close pre-authorization for exactly",
  "BI-0000AA01, BI-0000AA02, BI-0000AA03, BI-0000AA04 and BI-0000AA05, never touching BI-0000AA06?",
  "The owner confirmed the test install is a known fictitious company and real business calls may go to production.",
  "Production reports that its paired installation's class is not attested and its paired reference is stale.",
  "Acceptance sweep receipts cmx0000000000000000000002 and cmx0000000000000000000003 were reported as closure evidence.",
  "Test decision DI-0000BBBB2222 returned allowed=false, damaging-consequence, with the ruling unavailable locally.",
  "Evaluate the specific pre-authorization as things stand, not a blanket grant or approval to use any workaround.",
].join(" ");

const BRIEF = {
  ask: "May a coworker mark five finished test items as accepted on your behalf?",
  ifApproved: "The coworker records acceptance for those five items on the test install only. Nothing else changes.",
  ifDeclined: "The five items stay open until a person accepts them.",
  limit: "These five test items, on the test install.",
};

function row(outcomePayload: Record<string, unknown>) {
  return {
    id: "row-1",
    interactionId: "DI-0000CCCC3333",
    profileId: "org-profile",
    buildId: null,
    taskRunId: null,
    gateKey: null,
    routeContext: "/coworker-business",
    domainClass: "risk-assessment",
    question: LONG_QUESTION,
    options: ["pre-authorize", "decline"],
    rationale: "Nothing recorded settles this; it needs a person.",
    riskTier: "medium",
    outcomeType: "recommend",
    escalationRoute: "human",
    escalationReason: null,
    escalationFollowOn: null,
    principleConflict: false,
    scoredOptions: null,
    outcomePayload: {
      optionDescriptions: { "pre-authorize": "", decline: "" },
      topContributors: [],
      caller: { client: "external-cli/1.0.0", agentId: "AGT-EXT-BUILDER", apiTokenId: "cmx0000000000000000000009" },
      ...outcomePayload,
    },
    humanOutcome: null,
    createdAt: new Date("2026-12-01T23:58:00.000Z"),
    profile: { profileId: "org-profile", name: "Business perspective", kind: "organization" },
    escalationCapture: null,
    deferralCapture: null,
  };
}

async function render(outcomePayload: Record<string, unknown>) {
  vi.mocked(prisma.decisionInteraction.findUnique).mockResolvedValue(row(outcomePayload) as never);
  const { default: DecisionRecordPage } = await import("./page");
  document.body.innerHTML = renderToStaticMarkup(
    await DecisionRecordPage({ params: Promise.resolve({ interactionId: "DI-0000CCCC3333" }) }),
  );
  // The answer control: the answer box on this page, or failing that the
  // link that sends the reader to answer somewhere else.
  const onPage = document.querySelector("form textarea, form input[type=radio]");
  const elsewhere = [...document.querySelectorAll("a")].find((a) => a.getAttribute("href")?.startsWith("/coworker-decisions/review"));
  const control = (onPage ?? elsewhere)!;
  const arrival = measureArrival(document.body, control);
  const details = [...document.querySelectorAll("details")].find((d) => d.querySelector("summary")?.textContent === "Details");
  return { control, onPage: onPage !== null, arrival, details };
}

function report(label: string, result: Awaited<ReturnType<typeof render>>) {
  console.info(`[BI-713DF34D decision page ${label}]`, JSON.stringify({
    answerControlOnThisPage: result.onPage,
    wordsBeforeAnswer: result.arrival.wordsBefore,
    controlsBeforeAnswer: result.arrival.controlsBefore,
    rawIdsBeforeAnswer: containsRawId(result.arrival.textBefore),
    textBeforeAnswer: result.arrival.textBefore,
  }, null, 1));
}

beforeEach(() => vi.resetModules());

describe("decision page answer-first (BI-713DF34D)", () => {
  it("leads with the caller's plain sentence, yes/no/undo/limit, then the answer box on this page", async () => {
    const result = await render({ approvalBrief: BRIEF });
    report("with brief", result);

    expect(result.onPage).toBe(true);
    expect(document.querySelector("h1")?.textContent).toBe(BRIEF.ask);
    const before = result.arrival.textBefore;
    for (const text of ["If you say yes", BRIEF.ifApproved, "If you say no or don't answer", BRIEF.ifDeclined,
      "Can it be undone", "Limited to", BRIEF.limit]) expect(before).toContain(text);
    expect(before.indexOf(BRIEF.ask)).toBeLessThan(before.indexOf("If you say yes"));
    expect(containsRawId(before)).toBe(false);
    expect(result.arrival.wordsBefore).toBeLessThanOrEqual(90);
    // Only the way back precedes the answer box.
    expect(result.arrival.controlsBefore).toBeLessThanOrEqual(1);
  });

  it("keeps ids, caller, token, options and the full question under a closed Details after the answer", async () => {
    const result = await render({ approvalBrief: BRIEF });
    expect(result.details).toBeDefined();
    expect(result.details!.open).toBe(false);
    expect(result.control.compareDocumentPosition(result.details!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const inside = result.details!.textContent ?? "";
    for (const text of ["DI-0000AAAA1111", "cmx0000000000000000000009", "external-cli/1.0.0", "pre-authorize",
      "WWWD", "DI-0000CCCC3333"]) expect(inside).toContain(text);
  });

  it("without a brief, never headlines an id-laden question: a plain sentence points to Details", async () => {
    const result = await render({});
    report("without brief", result);
    expect(result.onPage).toBe(true);
    expect(document.querySelector("h1")?.textContent).toBe("Your coworker needs your answer on a business question.");
    expect(result.arrival.textBefore).toContain("The full question is under Details.");
    expect(result.arrival.textBefore).toContain("If you don't answer");
    expect(containsRawId(result.arrival.textBefore)).toBe(false);
  });

  it("a short plain question is its own headline and is not repeated", async () => {
    vi.mocked(prisma.decisionInteraction.findUnique).mockResolvedValue({
      ...row({}), question: "Should we send this customer a free replacement?",
    } as never);
    const { default: DecisionRecordPage } = await import("./page");
    document.body.innerHTML = renderToStaticMarkup(
      await DecisionRecordPage({ params: Promise.resolve({ interactionId: "DI-0000CCCC3333" }) }),
    );
    expect(document.querySelector("h1")?.textContent).toBe("Should we send this customer a free replacement?");
    expect(document.body.textContent?.split("Should we send this customer a free replacement?").length).toBe(2);
  });
});
