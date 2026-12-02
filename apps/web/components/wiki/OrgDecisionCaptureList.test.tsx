// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const captureOrgDecisionOutcome = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions/org-decision-capture", () => ({ captureOrgDecisionOutcome }));

import { OrgDecisionCaptureList } from "./OrgDecisionCaptureList";

beforeEach(() => {
  refresh.mockReset();
  captureOrgDecisionOutcome.mockReset();
});

afterEach(cleanup);

describe("OrgDecisionCaptureList", () => {
  it("politely announces a post-submit warning", async () => {
    captureOrgDecisionOutcome.mockResolvedValue({
      ok: true,
      resolvedCount: 2,
      standingPromoted: false,
      warning: "The standing answer could not be saved.",
    });

    render(
      <OrgDecisionCaptureList
        decisions={[
          {
            interactionId: "DI-1",
            question: "What should the business do?",
            riskTier: "medium",
            outcomeType: "escalate",
            createdAt: "2026-08-08T12:00:00.000Z",
            occurrenceCount: 2,
          },
        ]}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("What should the business do?"), {
      target: { value: "Restore access immediately." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record answer" }));

    await waitFor(() => expect(captureOrgDecisionOutcome).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  // BI-713DF34D review, HIGH 2: a typed "no" must never be saved as the
  // recommended "allow", and a standing answer is never the default.
  const SCORED = {
    interactionId: "DI-2",
    question: "May a coworker close five finished test items on your behalf?",
    riskTier: "medium",
    outcomeType: "recommend",
    createdAt: "2026-12-01T12:00:00.000Z",
    occurrenceCount: 1,
    scoredOptions: [
      { id: "allow", description: "Allow it for these five items" },
      { id: "decline", description: "Do not allow it" },
    ],
    recommendedOptionId: "allow",
  };

  it("preselects no option, keeps standing off, and will not submit until a choice is made", async () => {
    captureOrgDecisionOutcome.mockResolvedValue({ ok: true, resolvedCount: 1 });
    render(<OrgDecisionCaptureList decisions={[SCORED]} />);
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((radio) => radio.checked)).toEqual([false, false]);
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByPlaceholderText("What should the business do?"), { target: { value: "Do not allow the work." } });
    const submit = screen.getByRole("button", { name: /^Record/ });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(captureOrgDecisionOutcome).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("radio", { name: /Do not allow it/ }));
    expect(screen.getByRole("button", { name: "Record: Do not allow it" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Record: Do not allow it" }));
    await waitFor(() => expect(captureOrgDecisionOutcome).toHaveBeenCalledTimes(1));
    expect(captureOrgDecisionOutcome).toHaveBeenCalledWith(expect.objectContaining({
      interactionId: "DI-2", chosenOptionId: "decline", makeStanding: false, answer: "Do not allow the work.",
    }));
  });

  it("makes a standing answer an explicit choice and says what it publishes", async () => {
    captureOrgDecisionOutcome.mockResolvedValue({ ok: true, resolvedCount: 1, standingPromoted: true });
    render(<OrgDecisionCaptureList decisions={[SCORED]} />);
    const standing = screen.getByRole("checkbox", { name: /standing answer/ });
    expect(standing.closest("label")?.textContent).toMatch(/equivalent future questions/);
    fireEvent.click(screen.getByRole("radio", { name: /Allow it for these five items/ }));
    fireEvent.click(standing);
    fireEvent.change(screen.getByPlaceholderText("What should the business do?"), { target: { value: "Yes, for these five." } });
    fireEvent.click(screen.getByRole("button", { name: "Record: Allow it for these five items" }));
    await waitFor(() => expect(captureOrgDecisionOutcome).toHaveBeenCalledWith(expect.objectContaining({ makeStanding: true, chosenOptionId: "allow" })));
  });

  it("announces the receipt and moves focus to it (LOW 6)", async () => {
    captureOrgDecisionOutcome.mockResolvedValue({ ok: true, resolvedCount: 1 });
    render(<OrgDecisionCaptureList decisions={[{ ...SCORED, scoredOptions: null, recommendedOptionId: null }]} />);
    fireEvent.change(screen.getByPlaceholderText("What should the business do?"), { target: { value: "Hold for now." } });
    fireEvent.click(screen.getByRole("button", { name: "Record answer" }));
    const receipt = await screen.findByRole("status");
    expect(receipt).toHaveAttribute("aria-live", "polite");
    expect(receipt.textContent).toMatch(/Answer recorded/);
    await waitFor(() => expect(document.activeElement).toBe(receipt));
  });

  // BI-713DF34D: the card returns the server's signature over the questions it
  // showed, never an id list, and the receipt says plainly what did not close.
  const LISTED = {
    interactionId: "DI-1", question: "Refund this customer?", riskTier: "medium", outcomeType: "escalate",
    createdAt: "2026-08-08T12:00:00.000Z", occurrenceCount: 3, disclosure: "signed-list",
    alsoCloses: [{ interactionId: "DI-2", question: "Refund the customer?" }, { interactionId: "DI-3", question: "Should we refund them?" }],
  };
  const answerIt = () => {
    fireEvent.change(screen.getByPlaceholderText("What should the business do?"), { target: { value: "Refund it in full." } });
    fireEvent.click(screen.getByRole("button", { name: "Record answer" }));
  };

  it("submits the signed list of the questions it showed and reports any that did not close", async () => {
    captureOrgDecisionOutcome.mockResolvedValue({ ok: true, resolvedCount: 2, notClosedCount: 1 });
    render(<OrgDecisionCaptureList decisions={[LISTED]} />);
    expect(screen.getByText(/also closes 2 other wordings/)).toBeInTheDocument();
    answerIt();
    await waitFor(() => expect(captureOrgDecisionOutcome).toHaveBeenCalledWith(expect.objectContaining({ interactionId: "DI-1", disclosure: "signed-list" })));
    expect(captureOrgDecisionOutcome.mock.calls[0]![0]).not.toHaveProperty("alsoCloses");
    const receipt = await screen.findByRole("status");
    expect(receipt.textContent).toMatch(/Answer recorded for 2 matching items/);
    expect(receipt.textContent).toMatch(/1 other question shown here was not closed/);
  });

  it("says only this question closed when the signed list was refused", async () => {
    captureOrgDecisionOutcome.mockResolvedValue({ ok: true, resolvedCount: 1, notClosedCount: 0, disclosureRefused: "expired" });
    render(<OrgDecisionCaptureList decisions={[LISTED]} />);
    answerIt();
    const receipt = await screen.findByRole("status");
    expect(receipt.textContent).toMatch(/Only this question was closed: the list of other questions shown with it had expired/);
  });
});
