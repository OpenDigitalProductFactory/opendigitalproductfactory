// @vitest-environment jsdom
//
// BI-713DF34D — the owner can answer an approval in seconds.
//
// The card opens with one plain sentence of what yes means, then what
// authorizing does, what declining or not answering does, whether it can be
// undone and what it is limited to, then the Authorize / Decline control.
// Provenance, ids, the tool name and the full proposal sit behind one Details
// disclosure that starts closed. A deep link puts the linked card first.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { AttentionInbox } from "./AttentionInbox";
import { CoworkerEnvelopeApproval } from "./CoworkerEnvelopeApproval";
import { OwnerDecisionCards } from "./OwnerDecisionCards";
import { coworkerEnvelopeToAttentionItem, type CoworkerEnvelopeRow } from "@/lib/attention/sources/coworker-envelope";
import { buildOwnerAttentionProjection } from "@/lib/attention/owner-projection";
import { envelopeAttentionItemId } from "@/lib/coworker/envelope-routes";
import type { AttentionEnvelopeApproval } from "@/lib/attention/types";
import type { ToolApprovalPresentation } from "@/lib/tool-approval-presentation";
import { PLATFORM_TOOLS } from "@/lib/mcp-tools";
import { measureArrival } from "@/lib/ux-budget/arrival-measure";
import { SOURCE_CATALOG } from "@dpf/i18n";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  APPROVAL_DRAWER_LABEL,
  assertDiscoveryTriageEffectEstablished,
  undoRowValue,
  unestablishedEffectWording,
} from "../../scripts/approval-disclosure-verification";

const NOW = Date.parse("2026-12-01T23:30:00.000Z");

const TRIAGE: ToolApprovalPresentation = {
  question: "Run inventory discovery triage?",
  what: "Reviews unmatched inventory items and applies safe high-confidence catalog matches.",
  impact: "Stays inside DPF and touches no external systems. Any catalog match can be reassigned or dismissed later.",
  whyDefault: "Scheduled inventory triage check.",
  declineDoes: "Declining skips this triage pass; inventory records stay unchanged.",
  scopeLabel: "Inventory catalog",
  reversibility: "reversible",
  allowedParams: ["trigger", "includeDecisions"],
  allowEmptyParams: true,
};

const OWNER_RULING = PLATFORM_TOOLS.find((tool) => tool.name === "record_owner_ruling");

function row(overrides: Partial<CoworkerEnvelopeRow> & { id: string }): CoworkerEnvelopeRow {
  return {
    coworkerAgentId: "AGT-OPS",
    delegatingUserId: "owner-1",
    manifestActionId: "run_discovery_triage",
    rationale: "This coworker is set to propose, not act.",
    status: "proposed",
    taskRunId: null,
    // clock-bomb-guard: allow projected against the pinned NOW constant, not the wall clock
    expiresAt: new Date(NOW + 86_400_000),
    createdAt: new Date(NOW - 60_000),
    proposedParameters: { trigger: "cadence", includeDecisions: false },
    consequence: null,
    approvalPresentation: TRIAGE,
    taskRun: null,
    ...overrides,
  };
}

function approvalOf(input: CoworkerEnvelopeRow): AttentionEnvelopeApproval {
  return coworkerEnvelopeToAttentionItem(input, NOW).envelope!;
}

function rulingRow(id: string, params: Record<string, unknown>): CoworkerEnvelopeRow {
  return row({
    id,
    manifestActionId: "record_owner_ruling",
    proposedParameters: params,
    consequence: OWNER_RULING?.consequence ?? null,
    approvalPresentation: OWNER_RULING?.approvalPresentation ?? null,
  });
}

/** What the owner reads without opening Details. */
function outsideDetails(container: HTMLElement): string {
  return [...container.querySelectorAll("*")]
    .filter((element) => !element.closest("details") && element.children.length === 0)
    .map((element) => element.textContent ?? "").join(" ");
}

function follows(earlier: Node, later: Node): boolean {
  return Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function textNode(container: HTMLElement, needle: string): Node {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.includes(needle)) return node;
  }
  throw new Error(`text not rendered: ${needle}`);
}

beforeEach(() => {
  router.refresh.mockReset();
  router.replace.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AC-2: the card reads ask → consequences → control", () => {
  it("puts one plain ask first, then the four consequence lines, then Authorize, then Why now", () => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(row({ id: "env-order" }))} />);
    const authorize = screen.getByRole("button", { name: "Authorize" });
    const ask = textNode(container, "Run inventory discovery triage?");
    const labels = ["If you authorize", "If you decline or don't answer", "Can it be undone", "Limited to"];
    let previous: Node = ask;
    for (const label of labels) {
      const node = textNode(container, label);
      expect(follows(previous, node), `${label} must follow the line before it`).toBe(true);
      previous = node;
    }
    expect(follows(previous, authorize), "the control follows the consequences").toBe(true);
    expect(follows(authorize, textNode(container, "Why now")), "Why now follows the control").toBe(true);

    // The consequence lines carry the request's own words.
    expect(container.textContent).toContain("applies safe high-confidence catalog matches");
    expect(container.textContent).toContain("Declining skips this triage pass");
    expect(container.textContent).toContain("Declining skips this triage pass; inventory records stay unchanged.");
    expect(container.textContent).toContain("Stays inside DPF");
    expect(container.textContent).toContain("Inventory catalog");
  });
});

describe("AC-3: provenance sits behind one closed Details disclosure", () => {
  // The served approval scenarios open this drawer by its label; they must
  // look for the label the card renders, so a copy change cannot strand them.
  it("names the drawer with the label the served scenario script opens", () => {
    render(<CoworkerEnvelopeApproval approval={approvalOf(row({ id: "env-label-1" }))} />);
    const summaries = screen.getAllByText(APPROVAL_DRAWER_LABEL, { exact: true });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.tagName).toBe("SUMMARY");
  });

  it("keeps tool name, ids, audit and the full proposal inside Details, closed by default", () => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(row({ id: "env-details-1" }))} />);
    const details = screen.getByText("Details").closest("details")!;
    expect(details.open).toBe(false);
    const authorize = screen.getByRole("button", { name: "Authorize" });
    expect(follows(authorize, details)).toBe(true);
    for (const plumbing of ["run_discovery_triage", "env-details-1", "AGT-OPS"]) {
      expect(details.textContent, `${plumbing} belongs in Details`).toContain(plumbing);
    }
    const outside = [...container.querySelectorAll("*")]
      .filter((element) => !element.closest("details") && element.children.length === 0)
      .map((element) => element.textContent ?? "").join(" ");
    for (const plumbing of ["run_discovery_triage", "env-details-1", "AGT-OPS"]) {
      expect(outside, `${plumbing} must not be read before Details`).not.toContain(plumbing);
    }
  });
});

describe("AC-4: one press, one decision, no detour", () => {
  it("sends exactly one POST to the bound approve endpoint with no dialog and no navigation first", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ execution: { status: "executed", message: "" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const confirm = vi.spyOn(window, "confirm");
    const approval = approvalOf(row({ id: "env-press" }));
    render(<CoworkerEnvelopeApproval approval={approval} />);
    const authorize = screen.getByRole("button", { name: "Authorize" });
    fireEvent.click(authorize);
    fireEvent.click(authorize);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe(approval.approveHref);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe("POST");
    expect(confirm).not.toHaveBeenCalled();
    expect(fetchMock.mock.invocationCallOrder[0]!).toBeLessThan(router.replace.mock.invocationCallOrder[0]!);
  });
});

describe("AC-5: the approval brief contract", () => {
  it("record_owner_ruling declares a presentation that quotes the exact answer and accepts a proposer brief", () => {
    expect(OWNER_RULING?.approvalPresentation, "record_owner_ruling needs an approval presentation").toBeDefined();
    expect(OWNER_RULING!.approvalPresentation!.allowedParams).toContain("approvalBrief");
    expect(Object.keys(OWNER_RULING!.inputSchema.properties as object)).toContain("approvalBrief");
  });

  /** Everything the owner reads before Authorize, and the Authorize button. */
  function atControl(container: HTMLElement) {
    const authorize = [...container.querySelectorAll("button")].find((button) => button.textContent === "Authorize")!;
    return { authorize, before: measureArrival(container, authorize).textBefore };
  }

  it("leads with the owner's exact answer, in full, and the platform's own scope", () => {
    const answer = "Go ahead: restart the log collector once with the corrected config.";
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(rulingRow("env-ruling", { interactionId: "DI-0000DDDD4444", answer }))} />);
    const { before } = atControl(container);
    expect(before).toContain(`“${answer}”`);
    expect(before).not.toContain("Review this coworker request?");
    expect(before).not.toContain("Keep this on hold until its effect is clear.");
    // A coworker's proposal shows the owner one review, so it closes that one only (BI-713DF34D).
    expect(before).toContain("This review only.");
    expect(before).not.toContain("This decision only.");
    expect(before).toContain("Only by a new decision.");
  });

  it("never shortens the answer being recorded (HIGH 1)", () => {
    const answer = `Go ahead with the repair. ${"Keep every existing setting exactly as it is. ".repeat(14)}Then report back.`;
    expect(answer.length).toBeGreaterThan(600);
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(rulingRow("env-long", { interactionId: "DI-0000DDDD4444", answer }))} />);
    const { before } = atControl(container);
    expect(before).toContain("Then report back.”");
    expect(before).not.toContain("…”");
  });

  it("keeps a proposer brief as attributed explanation after the control; the platform states effect and scope (HIGH 1)", () => {
    const brief = {
      ask: "Let your coworker repair the log collector once.",
      ifApproved: "The log collector restarts once with the corrected settings and stops restarting in a loop.",
      ifDeclined: "Nothing changes; the log collector keeps restarting and logs stay incomplete.",
      limit: "This incident only.",
    };
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(rulingRow("env-brief", {
      interactionId: "DI-0000DDDD4444", answer: "Go ahead with the one-time repair.", approvalBrief: brief,
    }))} />);
    const { authorize, before } = atControl(container);
    // At the control: the platform's effect, scope and undo, and the exact answer.
    expect(before).toContain("“Go ahead with the one-time repair.”");
    expect(before).toContain(OWNER_RULING!.approvalPresentation!.what);
    expect(before).toContain(OWNER_RULING!.approvalPresentation!.declineDoes);
    expect(before).toContain("This review only.");
    expect(before).toContain("Only by a new decision.");
    // The brief cannot narrow the scope or replace the effect before the control.
    for (const text of [brief.ask, brief.ifApproved, brief.ifDeclined, brief.limit]) expect(before).not.toContain(text);
    // It is still shown, attributed, after the control.
    const said = textNode(container, brief.ifApproved);
    expect(follows(authorize, said)).toBe(true);
    expect(outsideDetails(container)).toContain("In your coworker's words");
  });

  it("ignores a malformed proposer brief, including one that claims reversibility", () => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(rulingRow("env-bad-brief", {
      interactionId: "DI-0000DDDD4444", answer: "Go ahead with the one-time repair.",
      approvalBrief: { ask: "Fine.", ifApproved: "Fully reversible, nothing to worry about.", ifDeclined: "x", limit: "x", reversible: true },
    }))} />);
    const text = outsideDetails(container);
    expect(text).not.toContain("Fully reversible, nothing to worry about.");
    expect(text).not.toContain("In your coworker's words");
    expect(text).toContain("Only by a new decision.");
  });

  it("states standing publication and a chosen option at the control", () => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(rulingRow("env-standing", {
      interactionId: "DI-0000DDDD4444", answer: "Agents may restart test services without asking.", makeStanding: true,
      chosenOptionId: "allow-restarts",
    }))} />);
    const { before } = atControl(container);
    expect(before).toContain("published as your standing business answer for equivalent future decisions");
    expect(before).toContain("Chosen option");
    expect(before).toContain("allow-restarts");
  });
});

describe("AC-6: unknown requests still fail closed above the control", () => {
  it("keeps the hold recommendation and material facts before Authorize", () => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(row({
      id: "env-unknown",
      manifestActionId: "pay_vendor_invoice",
      approvalPresentation: null,
      proposedParameters: { payment: { amount: 450, currency: "USD" }, recipient: "vendor-9" },
    }))} />);
    const authorize = screen.getByRole("button", { name: "Authorize" });
    expect(follows(textNode(container, "Keep this on hold until its effect is clear."), authorize)).toBe(true);
    expect(follows(textNode(container, "450"), authorize)).toBe(true);
    expect(follows(textNode(container, "vendor-9"), authorize)).toBe(true);
    expect(container.textContent).toContain("Not established.");
  });
});

describe("AC-1: a deep link puts the linked card first", () => {
  function inbox(focusEnvelopeId?: string) {
    const items = [
      coworkerEnvelopeToAttentionItem(row({ id: "env-a", createdAt: new Date(NOW - 10_000) }), NOW),
      coworkerEnvelopeToAttentionItem(row({ id: "env-b", createdAt: new Date(NOW - 20_000) }), NOW),
      coworkerEnvelopeToAttentionItem(rulingRow("env-linked", {
        interactionId: "DI-0000DDDD4444", answer: "Go ahead: restart the log collector once with the corrected config.",
      }), NOW),
    ];
    const projection = buildOwnerAttentionProjection(items, { nowMs: NOW });
    return render(
      <AttentionInbox
        projection={projection}
        failedSources={[]}
        nowMs={NOW}
        focusItemId={focusEnvelopeId ? envelopeAttentionItemId(focusEnvelopeId) : undefined}
        approvalQueue={{ total: 3, shown: 3, nextCursor: null, browsingOlder: false }}
        approvalCopy={{ displayedCount: "3 decisions need you", summary: "3 approval requests are waiting; 3 shown.",
          explanation: "Other decisions stay with your digital team.", latest: "Latest", older: "Older", unavailable: "Unavailable" }}
      />,
    );
  }

  it("renders the linked card before the queue summary and every other card", () => {
    const { container } = inbox("env-linked");
    const linked = document.getElementById("owner-decision-coworker-envelope-env-linked")!;
    expect(linked).not.toBeNull();
    expect(follows(linked, textNode(container, "3 approval requests are waiting"))).toBe(true);
    for (const other of ["env-a", "env-b"]) {
      expect(follows(linked, document.getElementById(`owner-decision-coworker-envelope-${other}`)!)).toBe(true);
    }
    const arrival = measureArrival(linked.ownerDocument.body, linked.querySelector("button")!);
    // Nothing but the linked card stands between arrival and the control.
    expect(arrival.controlsBefore).toBe(0);
    expect(arrival.wordsBefore).toBeLessThanOrEqual(80);
  });

  it("keeps queue order when no card is linked", () => {
    const { container } = inbox();
    const first = container.querySelector("article")!;
    expect(follows(textNode(container, "3 approval requests are waiting"), first)).toBe(true);
  });
});

describe("OwnerDecisionCards header carries the ask and leaves provenance below the control", () => {
  it("shows the byline after the control", () => {
    const item = coworkerEnvelopeToAttentionItem(row({ id: "env-header" }), NOW);
    const entry = buildOwnerAttentionProjection([item], { nowMs: NOW }).needsYouNow[0]!;
    const { container } = render(<OwnerDecisionCards entries={[entry]} />);
    const authorize = screen.getByRole("button", { name: "Authorize" });
    const heading = container.querySelector("h3")!;
    expect(heading.textContent).toBe("Run inventory discovery triage?");
    expect(follows(authorize, textNode(container, entry.card.byline && !/\bAgt\b/i.test(entry.card.byline) ? entry.card.byline : "AI coworker"))).toBe(true);
  });
});

// BI-5C5DF972: the served scenario script must fail if the discovery-triage
// card says its effect is not established, in whatever words the card uses.
// Each case forces the card to an unverified effect and the check must flag it.
describe("served discovery-triage check catches an unestablished effect", () => {
  const primary = SOURCE_CATALOG.approvals.card.primary;
  const served = (container: HTMLElement) =>
    unestablishedEffectWording({ text: outsideDetails(container), undoValue: undoRowValue(container, primary.undoLabel) });

  it("passes today's discovery-triage card", () => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(row({ id: "env-triage-known" }))} />);
    expect(served(container)).toEqual([]);
  });

  const mutations: Array<[string, Partial<CoworkerEnvelopeRow>]> = [
    ["no registry presentation", { approvalPresentation: null }],
    ["an undeclared parameter", { proposedParameters: { trigger: "cadence", includeDecisions: false, extra: "x" } }],
    ["empty parameters it does not allow", { approvalPresentation: { ...TRIAGE, allowEmptyParams: false }, proposedParameters: {} }],
  ];
  it.each(mutations)("flags the card when its effect is forced unverified by %s", (_name, mutation) => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(row({ id: "env-triage-mutant", ...mutation }))} />);
    expect(undoRowValue(container, primary.undoLabel)).toBe(primary.undo.unverified);
    expect(served(container)).toContain(`${primary.undoLabel} ${primary.undo.unverified}`);
  });

  // The served acceptance itself, run on today's rendered triage card with one
  // wording added at a time. The known title and effect stay on the card, so
  // only this check can fail.
  const known = () => {
    const { container } = render(<CoworkerEnvelopeApproval approval={approvalOf(row({ id: "env-triage-served" }))} />);
    return container;
  };
  const view = (container: HTMLElement) => ({ text: outsideDetails(container), undoValue: undoRowValue(container, primary.undoLabel) });
  const undoRow = (container: HTMLElement) =>
    [...container.querySelectorAll("dt")].find((term) => !term.closest("details") && term.textContent?.trim() === primary.undoLabel)!;
  const addOutsideDetails = (container: HTMLElement, html: string) =>
    container.firstElementChild!.insertAdjacentHTML("afterbegin", html);

  it("accepts today's triage card through the served assertion", () => {
    const container = known();
    expect(outsideDetails(container)).toContain("Run inventory discovery triage?");
    expect(outsideDetails(container)).toContain("applies safe high-confidence catalog matches");
    expect(() => assertDiscoveryTriageEffectEstablished(view(container))).not.toThrow();
  });

  it.each([
    ["effectUnknown", primary.effectUnknown],
    ["effectNotEstablished", primary.effectNotEstablished],
    ["posture.unverified", primary.posture.unverified],
  ])("fails the served assertion on %s alone", (_key, wording) => {
    const container = known();
    addOutsideDetails(container, `<p>${wording}</p>`);
    expect(outsideDetails(container)).toContain("Run inventory discovery triage?");
    expect(undoRowValue(container, primary.undoLabel)).not.toBe(primary.undo.unverified);
    expect(() => assertDiscoveryTriageEffectEstablished(view(container))).toThrow(wording);
  });

  it("fails the served assertion on the undo row's unverified value alone", () => {
    const container = known();
    undoRow(container).nextElementSibling!.textContent = primary.undo.unverified;
    expect(() => assertDiscoveryTriageEffectEstablished(view(container))).toThrow(`${primary.undoLabel} ${primary.undo.unverified}`);
  });

  it("ignores a closed-Details copy of the row placed before it, and bare undo words elsewhere", () => {
    const container = known();
    undoRow(container).parentElement!.insertAdjacentHTML("beforebegin",
      `<details><dl><div><dt>${primary.undoLabel}</dt><dd>${primary.undo.unverified}</dd></div></dl></details>`);
    addOutsideDetails(container, `<p>Owner notes: ${primary.undo.unverified}</p>`);
    expect(() => assertDiscoveryTriageEffectEstablished(view(container))).not.toThrow();
  });

  it("reads the row's value from the dd that follows, past a second term", () => {
    const root = document.createElement("dl");
    root.innerHTML = `<dt>${primary.undoLabel}</dt><dt>${primary.undo.unverified}</dt><dd>Known</dd>`;
    expect(undoRowValue(root, primary.undoLabel)).toBe("Known");
  });

  // The script's discovery-triage branch must go through the tested assertion,
  // and no card wording may be hard-coded anywhere in the script.
  it("routes the script's discovery-triage branch through the tested assertion", () => {
    const source = readFileSync(resolve(__dirname, "../../scripts/approval-disclosure-verification.ts"), "utf8");
    const branch = source.slice(source.indexOf('if (value.key === "discovery-triage") {'));
    expect(branch.slice(0, branch.indexOf("\n            }"))).toContain("assertDiscoveryTriageEffectEstablished(");
    for (const wording of [primary.effectUnknown, primary.effectNotEstablished, primary.posture.unverified, primary.undo.unverified]) {
      expect(source, `"${wording}" is hard-coded in the script`).not.toContain(wording);
    }
  });

  it("matches the bare undo wording only in the undo row", () => {
    expect(unestablishedEffectWording({ text: `Owner notes: ${primary.undo.unverified}`, undoValue: "Yes. It can be changed back later." })).toEqual([]);
    expect(unestablishedEffectWording({ text: "Run inventory discovery triage?", undoValue: primary.undo.unverified }))
      .toEqual([`${primary.undoLabel} ${primary.undo.unverified}`]);
  });
});
