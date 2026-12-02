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
    decisionPerspectiveProfile: { findMany: vi.fn(async () => [{ profileId: "org-profile" }]) },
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
import { APPROVAL_BRIEF_MAX_WORDS, containsRawId } from "@/lib/tool-approval-presentation";
import { ANSWER_ARRIVAL_WORD_BUDGET } from "@/lib/ux-budget/arrival-measure";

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

function row(outcomePayload: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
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
    ...overrides,
  };
}

async function render(outcomePayload: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  vi.mocked(prisma.decisionInteraction.findUnique).mockResolvedValue(row(outcomePayload, overrides) as never);
  const { default: DecisionRecordPage } = await import("./page");
  document.body.innerHTML = renderToStaticMarkup(
    await DecisionRecordPage({ params: Promise.resolve({ interactionId: "DI-0000CCCC3333" }) }),
  );
  // The answer control: this page's record button, or failing that the link
  // that sends the reader to answer somewhere else. Everything read before
  // committing (headline, choices, terms) counts.
  const onPage = document.querySelector("form button[type=submit]");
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
  it("leads with the plain sentence and puts the platform's terms at the record button", async () => {
    const result = await render({ approvalBrief: BRIEF });
    report("with brief", result);

    expect(result.onPage).toBe(true);
    expect(document.querySelector("h1")?.textContent).toBe(BRIEF.ask);
    const before = result.arrival.textBefore;
    expect(before).toContain("In your coworker's words");
    for (const text of ["When you record it", "If you don't answer", "Can it be undone", "Only by a new decision.",
      "Limited to", "This question and any open questions asking the same thing."]) expect(before).toContain(text);
    expect(containsRawId(before)).toBe(false);
    expect(result.arrival.wordsBefore).toBeLessThanOrEqual(ANSWER_ARRIVAL_WORD_BUDGET);
  });

  it("shows the coworker's yes/no/limit only after the record button, attributed (HIGH 1)", async () => {
    const result = await render({ approvalBrief: BRIEF });
    const before = result.arrival.textBefore;
    for (const text of [BRIEF.ifApproved, BRIEF.ifDeclined, BRIEF.limit]) expect(before).not.toContain(text);
    const summary = [...document.querySelectorAll("p")].find((p) => p.textContent?.includes(BRIEF.ifApproved))!;
    expect(summary.textContent).toContain("Your coworker's summary:");
    expect(result.control.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("preselects nothing and leaves the standing answer off", async () => {
    await render({ approvalBrief: BRIEF }, { scoredOptions: [
      { id: "pre-authorize", description: "Allow it for these five items" },
      { id: "decline", description: "Do not allow it" },
    ], outcomePayload: { recommendedOptionId: "pre-authorize", approvalBrief: BRIEF, caller: {} } });
    const radios = [...document.querySelectorAll("input[type=radio]")] as HTMLInputElement[];
    expect(radios).toHaveLength(2);
    expect(radios.some((radio) => radio.checked || radio.hasAttribute("checked"))).toBe(false);
    const standing = document.querySelector("input[type=checkbox]") as HTMLInputElement;
    expect(standing.checked || standing.hasAttribute("checked")).toBe(false);
    expect((document.querySelector("form button[type=submit]") as HTMLButtonElement).disabled).toBe(true);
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

  it("stays inside the arrival budget at the brief's upper bound with scored options (MEDIUM 5)", async () => {
    const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(" ");
    const upper = { ask: `${words(13, "plain")} words?`, ifApproved: `${words(18, "yes")} done.`,
      ifDeclined: `${words(18, "no")} done.`, limit: `${words(7, "only")} here.` };
    const total = Object.values(upper).join(" ").split(/\s+/).length;
    expect(total).toBe(APPROVAL_BRIEF_MAX_WORDS);
    const options = [1, 2, 3].map((i) => ({ id: `option-${i}`, description: `${words(14, "choice")} number ${i}` }));
    const result = await render({ approvalBrief: upper }, { scoredOptions: options });
    report("upper bound", result);
    expect(result.arrival.wordsBefore).toBeLessThanOrEqual(ANSWER_ARRIVAL_WORD_BUDGET);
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

describe("decision page answers only what the owner queue would (MEDIUM 3)", () => {
  it.each([
    ["withdrawn by the supersession sweep", { outcomePayload: { retraction: { retractedAt: "2026-12-01T00:00:00.000Z", reason: "superseded", supersededByTool: "some_tool" } } }],
    ["bound to a task run", { taskRunId: "task-1" }],
    ["owned by another profile", { profileId: "platform-profile", profile: { profileId: "platform-profile", name: "Platform", kind: "organization" } }],
    ["a kernel consult", { domainClass: "kernel-consult" }],
  ])("shows no answer form when the decision is %s", async (_label, overrides) => {
    const result = await render({}, overrides);
    expect(result.onPage).toBe(false);
    expect(document.querySelector("form")).toBeNull();
  });
});
