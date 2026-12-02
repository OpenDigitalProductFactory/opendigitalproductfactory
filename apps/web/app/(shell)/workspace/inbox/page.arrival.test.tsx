// @vitest-environment jsdom
//
// BI-713DF34D — measured arrival on an approval deep link.
//
// Renders the real inbox page (server render, before hydration and before any
// scroll) for a link to one of three waiting requests, then measures what the
// owner reads and passes before that request's Authorize control, and how many
// disclosures hide the words being approved. The numbers print for the PR
// record; the assertions hold the after-state.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CoworkerEnvelopeRow } from "@/lib/attention/sources/coworker-envelope";

const mocks = vi.hoisted(() => ({ page: vi.fn(), items: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@dpf/db", () => ({ prisma: {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "owner-1", isSuperuser: false } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/attention/aggregate", () => ({
  loadAttentionItems: async () => ({ items: [], failedSources: [] }),
  filterAttentionForAudience: (items: unknown[]) => items,
}));
vi.mock("@/lib/attention/sources/coworker-envelope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/attention/sources/coworker-envelope")>()),
  loadCoworkerEnvelopePage: mocks.page,
  loadCoworkerEnvelopeItems: mocks.items,
  loadOnBehalfEnvelopeItem: async () => [],
}));
vi.mock("@/lib/quality/escalation-hygiene-runner", () => ({ runEscalationHygiene: async () => {} }));
// The linked request is waiting, as it was when the owner opened it.
vi.mock("@/lib/coworker/approval-outcome-store", () => ({ loadApprovalOutcomes: async (_user: string, id?: string) => id
  ? [{ envelopeId: id, state: "waiting", nextActionKey: "states.waiting.next", createdAtIso: new Date().toISOString(),
    inboxHref: `/workspace/inbox?approval=${id}` }]
  : [] }));
vi.mock("@/lib/attention/weekly-digest-preferences", () => ({ loadWeeklyDigestDisposition: async () => null }));
vi.mock("@/lib/i18n/locale-context.server", () => ({ getLocaleContext: async () => ({ language: "en-US" }) }));
// The inbox is a server component and OwnerDecisionCards is a "use client"
// module. In the production build every export of a client module reaches a
// server importer as a client reference, so only components can cross; a
// plain value (a number, say) arrives as a reference object, not the value.
// Reproduce that boundary here so arithmetic on such an import fails locally
// as it does in the served page (BI-713DF34D).
vi.mock("@/components/attention/OwnerDecisionCards", async (importOriginal) =>
  Object.fromEntries(Object.entries(await importOriginal<Record<string, unknown>>()).map(([name, value]) =>
    [name, typeof value === "function" ? value : { $$typeof: Symbol.for("react.client.reference"), $$id: name }])));

import Inbox from "./page";
import { coworkerEnvelopeToAttentionItem } from "@/lib/attention/sources/coworker-envelope";
import { PLATFORM_TOOLS } from "@/lib/mcp-tools";
import { measureArrival } from "@/lib/ux-budget/arrival-measure";
import { measureUxBudget } from "@/lib/ux-budget/measure";

const ANSWER = "Go ahead: restart the log collector once with the corrected config.";

function envelope(id: string, minutesAgo: number, overrides: Partial<CoworkerEnvelopeRow> = {}): CoworkerEnvelopeRow {
  const now = Date.now();
  return {
    id, coworkerAgentId: "AGT-OPS", delegatingUserId: "owner-1", manifestActionId: "release_nonprod_environment_lease",
    rationale: "This coworker is set to propose, not act.", status: "proposed", taskRunId: null,
    expiresAt: new Date(now + 86_400_000), createdAt: new Date(now - minutesAgo * 60_000),
    proposedParameters: { leaseId: `NPEL-${id}` }, consequence: "authority", approvalPresentation: null, taskRun: null,
    ...overrides,
  };
}

beforeEach(() => {
  const now = Date.now();
  const ruling = PLATFORM_TOOLS.find((tool) => tool.name === "record_owner_ruling")!;
  const rows = [
    envelope("env-other-1", 1),
    envelope("env-other-2", 2),
    envelope("env-linked-0000000000001", 5, {
      manifestActionId: "record_owner_ruling",
      proposedParameters: { interactionId: "DI-0000DDDD4444", answer: ANSWER },
      consequence: ruling.consequence ?? null,
      approvalPresentation: ruling.approvalPresentation ?? null,
    }),
  ];
  mocks.page.mockResolvedValue({ items: rows.map((row) => coworkerEnvelopeToAttentionItem(row, now)), total: 3, nextCursor: null });
  mocks.items.mockResolvedValue([]);
});

describe("approval deep link arrival", () => {
  it("reaches the linked request's Authorize with the words being approved in view", async () => {
    const html = renderToStaticMarkup(await Inbox({ searchParams: Promise.resolve({ approval: "env-linked-0000000000001" }) }));
    document.body.innerHTML = html;
    const card = document.getElementById("owner-decision-coworker-envelope-env-linked-0000000000001")!;
    const authorize = [...card.querySelectorAll("button")].find((button) => button.textContent === "Authorize")!;
    const arrival = measureArrival(document.body, authorize);
    const answerNode = [...document.body.querySelectorAll("*")].find((element) =>
      element.children.length === 0 && element.textContent?.includes(ANSWER));
    let disclosuresHidingAnswer = 0;
    for (let element = answerNode?.parentElement ?? null; element; element = element.parentElement) {
      if (element.tagName === "DETAILS" && !(element as HTMLDetailsElement).open) disclosuresHidingAnswer += 1;
    }
    const cardsBefore = [...document.body.querySelectorAll("article")].indexOf(card as HTMLElement);
    console.info("[BI-713DF34D arrival]", JSON.stringify({
      wordsBeforeAuthorize: arrival.wordsBefore, controlsBeforeAuthorize: arrival.controlsBefore,
      cardsRenderedBeforeLinked: cardsBefore, clicksToSeeApprovedWords: answerNode ? disclosuresHidingAnswer : "not rendered",
      textBeforeAuthorize: arrival.textBefore,
    }, null, 1));

    expect(cardsBefore).toBe(0);
    expect(arrival.controlsBefore).toBe(0);
    expect(arrival.wordsBefore).toBeLessThanOrEqual(90);
    expect(disclosuresHidingAnswer).toBe(0);
    expect(arrival.textBefore).toContain(ANSWER);
    expect(arrival.textBefore).not.toContain("Business choices only");
  });

  // Leading with the linked request must not lengthen the page. Measured with
  // the counter the served approval scenarios use (measureUxBudget over the
  // page HTML; rows in [hidden] are not on screen): the linked page shows no
  // more cards, and no more words, than the same inbox without a link.
  it("measures no more cards or words on arrival than the inbox without a link", async () => {
    const now = Date.now();
    const rows = ["env-a", "env-b", "env-c", "env-d", "env-linked-0000000000001"].map((id, index) => envelope(id, index + 1));
    mocks.page.mockResolvedValue({ items: rows.map((row) => coworkerEnvelopeToAttentionItem(row, now)), total: 5, nextCursor: null });
    const arrive = async (searchParams: Record<string, string>) => {
      const html = renderToStaticMarkup(await Inbox({ searchParams: Promise.resolve(searchParams) }));
      document.body.innerHTML = html;
      const cards = [...document.body.querySelectorAll("article")].filter((article) => !article.closest("[hidden]"));
      return { cards, words: measureUxBudget(html).defaultVisibleWords, text: document.body.textContent ?? "" };
    };
    const unlinked = await arrive({});
    const linked = await arrive({ approval: "env-linked-0000000000001" });
    console.info("[BI-713DF34D arrival budget]", JSON.stringify({
      unlinked: { cards: unlinked.cards.length, words: unlinked.words },
      linked: { cards: linked.cards.length, words: linked.words },
    }));
    expect(unlinked.cards).toHaveLength(3);
    expect(linked.cards[0]!.id).toBe("owner-decision-coworker-envelope-env-linked-0000000000001");
    expect(linked.cards).toHaveLength(unlinked.cards.length);
    expect(linked.words).toBeLessThanOrEqual(unlinked.words);
    expect(linked.text).toContain("Show 2 more");
  });
});
