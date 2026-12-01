/**
 * Pure copy + type contract for the customer submit-result surface
 * (BI-F20763F5). No database or framework imports — this is the part that
 * decides *what the customer reads* on a result page, so it stays unit-testable
 * in isolation. The DB loader lives in `submission-result.ts` and re-exports
 * everything here for callers.
 */

export type SubmissionType = "inquiry" | "booking" | "order" | "donation";

export const SUBMISSION_TYPES: readonly SubmissionType[] = [
  "inquiry",
  "booking",
  "order",
  "donation",
] as const;

export function isSubmissionType(value: string): value is SubmissionType {
  return (SUBMISSION_TYPES as readonly string[]).includes(value);
}

/** The named result route for a submission type (relative to `/s/[slug]`). */
export function resultRouteFor(type: SubmissionType): string {
  switch (type) {
    case "inquiry":
      return "inquiry/received";
    case "booking":
      return "booking/confirmed";
    case "order":
      return "order/received";
    case "donation":
      return "donation/received";
  }
}

export type ContextLine = { label: string; value: string };

export type SubmissionResultModel = {
  type: SubmissionType;
  ref: string;
  orgName: string;
  orgSlug: string;
  heading: string;
  icon: string;
  /** Human summary of exactly what the customer submitted. */
  context: ContextLine[];
  /** Where and how the business will reply. */
  responseChannel: string;
  /** Expected timeframe copy. */
  responseTime: string;
  /** Ordered "what happens next" steps. */
  nextSteps: string[];
  /** Correction / cancel / contact affordances. */
  contact: { email: string | null; phone: string | null };
};

type NonBookingSubmissionType = Exclude<SubmissionType, "booking">;

export function resultHeading(type: NonBookingSubmissionType): { heading: string; icon: string } {
  switch (type) {
    case "inquiry":
      return { heading: "Thanks — we've received your enquiry", icon: "✉️" };
    case "order":
      return { heading: "Your order is in", icon: "🧾" };
    case "donation":
      return { heading: "Thank you for your support", icon: "❤️" };
  }
}

export function whatHappensNextSteps(type: NonBookingSubmissionType, orgName: string): string[] {
  switch (type) {
    case "inquiry":
      return [
        `A member of the ${orgName} team reads your enquiry.`,
        "We reply using the contact details you gave us.",
        "We'll confirm anything we need before going ahead.",
      ];
    case "order":
      return [
        `${orgName} reviews your order.`,
        "We'll be in touch to confirm details and timing.",
        "Keep your reference handy for any questions.",
      ];
    case "donation":
      return [
        `Your gift goes straight to ${orgName}.`,
        "We'll email you a confirmation and receipt.",
        "Thank you for making a difference.",
      ];
  }
}

/** Where we'll reply. Email is the primary channel for every submission type. */
export function responseChannelCopy(email: string | null): string {
  return email
    ? `We'll reply by email to ${email}.`
    : "We'll reply using the contact details you provided.";
}

/**
 * Expected timeframe. Intentionally a soft, honest default rather than a
 * fabricated per-business SLA — the owner has not configured a promised
 * response time, so we state an aim, not a guarantee.
 */
export function responseTimeCopy(): string {
  return "We aim to respond within one business day.";
}

type BookingResultCopy = Pick<
  SubmissionResultModel,
  "heading" | "icon" | "responseChannel" | "responseTime" | "nextSteps"
>;

/** Only a confirmed booking can tell a guest the slot is reserved. */
export function bookingResultCopy(status: string | undefined): BookingResultCopy {
  const icon = "📅";
  const contact = "Contact the venue with your reference if you have questions.";

  switch (status) {
    case "pending":
      return {
        icon,
        heading: "Booking request received",
        responseChannel: "The venue has received your booking request.",
        responseTime: "Wait for confirmation before visiting.",
        nextSteps: ["Check this page again using the same reference.", contact],
      };
    case "confirmed":
      return {
        icon,
        heading: "Your table is reserved",
        responseChannel: "The venue has confirmed your booking.",
        responseTime: "Your confirmed time is shown above.",
        nextSteps: ["Arrive at the date and time shown above.", contact],
      };
    case "cancelled":
      return {
        icon,
        heading: "Your booking was cancelled",
        responseChannel: "The venue is no longer holding this slot for you.",
        responseTime: "This reference is not a reservation to visit.",
        nextSteps: ["Make a new booking request if you would still like to visit.", contact],
      };
    case "needs-reschedule":
      return {
        icon,
        heading: "Your booking needs a new time",
        responseChannel: "Contact the venue with your reference to arrange another time.",
        responseTime: "Do not rely on the original time shown above.",
        nextSteps: ["Wait for the venue to confirm a new time before visiting."],
      };
    case "completed":
      return {
        icon,
        heading: "Your booking was completed",
        responseChannel: "Keep this reference for your records.",
        responseTime: "No further action is needed.",
        nextSteps: [contact],
      };
    default:
      return {
        icon,
        heading: "Booking status could not be verified",
        responseChannel: "Contact the venue with your reference to check your booking.",
        responseTime: "Do not treat this receipt as confirmation.",
        nextSteps: ["Verify the status with the venue before submitting another request or visiting."],
      };
  }
}
