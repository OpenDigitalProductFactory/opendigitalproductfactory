import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSubmissionResult } from "./submission-result";

const db = vi.hoisted(() => ({
  storefrontConfig: { findFirst: vi.fn() },
  storefrontItem: { findFirst: vi.fn() },
  storefrontBooking: { findFirst: vi.fn() },
  businessProfile: { findFirst: vi.fn() },
}));

vi.mock("@dpf/db", () => ({ prisma: db }));

const storefrontId = "store-evening-table";
const bookingRef = "BK-EVENING";
const slug = "evening-table";
function serveBooking(status: string) {
  const booking = {
    status,
    scheduledAt: new Date("2026-11-29T00:30:00.000Z"),
    durationMinutes: 90,
    itemId: "table-for-two",
    customerName: "Test Guest",
    customerEmail: "guest@example.com",
    customerPhone: null,
    notes: null,
  };
  db.storefrontBooking.findFirst.mockImplementation(async ({ where, select }) => {
    if (where.bookingRef !== bookingRef || where.storefrontId !== storefrontId) return null;
    return Object.fromEntries(Object.entries(booking).filter(([key]) => select[key]));
  });
}

describe("public booking receipt", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.storefrontConfig.findFirst.mockImplementation(async ({ where }) => ({
      id: where.organization.slug === slug ? storefrontId : "another-storefront",
      contactEmail: "host@example.com",
      contactPhone: null,
      organization: { name: "Evening Table", slug: where.organization.slug },
    }));
    db.storefrontItem.findFirst.mockResolvedValue({ name: "Table for two" });
    db.businessProfile.findFirst.mockResolvedValue({ timezone: "America/Chicago" });
  });

  it.each([
    ["pending", /request received/i],
    ["cancelled", /cancelled/i],
    ["needs-reschedule", /needs a new time/i],
    ["completed", /completed/i],
    ["unrecognized-state", /status could not be verified/i],
  ])("does not imply a reservation for %s", async (status, heading) => {
    serveBooking(status);

    const result = await loadSubmissionResult(slug, "booking", bookingRef);

    expect(result?.heading).toMatch(heading);
    const guidance = [result?.responseChannel, result?.responseTime, ...(result?.nextSteps ?? [])];
    expect(guidance.join(" ")).not.toMatch(/just turn up|holds your table/i);
    if (status !== "pending") expect(result?.responseTime).not.toMatch(/aim to confirm/i);
  });

  it("shows confirmation only after the same reference changes, preserving the local slot", async () => {
    serveBooking("pending");
    const pending = await loadSubmissionResult(slug, "booking", bookingRef);
    serveBooking("confirmed");
    const confirmed = await loadSubmissionResult(slug, "booking", bookingRef);

    expect(confirmed?.heading).toMatch(/reserved/i);
    expect(confirmed?.heading).not.toBe(pending?.heading);
    expect(confirmed?.nextSteps).not.toEqual(pending?.nextSteps);
    expect(confirmed?.ref).toBe(bookingRef);
    expect(confirmed?.context).toEqual(pending?.context);
    expect(confirmed?.context).toContainEqual({
      label: "When",
      value: expect.stringMatching(/^Saturday,? 28 November 2026 at 18:30$/),
    });
  });

  it("refuses unknown references and references from another storefront", async () => {
    serveBooking("confirmed");

    await expect(loadSubmissionResult(slug, "booking", "BK-UNKNOWN")).resolves.toBeNull();
    await expect(loadSubmissionResult("another-store", "booking", bookingRef)).resolves.toBeNull();
  });
});
