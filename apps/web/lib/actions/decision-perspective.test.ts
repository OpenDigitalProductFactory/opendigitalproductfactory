import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuth, mockPrisma } = vi.hoisted(() => ({
  mockAuth: vi.fn(),
  mockPrisma: {
    decisionInteraction: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    escalationCapture: {
      create: vi.fn(),
    },
    deferralCapture: {
      create: vi.fn(),
    },
    buildActivity: {
      create: vi.fn(),
    },
    decisionPerspectiveProfile: { findUnique: vi.fn() },
    principal: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/auth", () => ({
  auth: mockAuth,
}));

vi.mock("@dpf/db", () => ({
  prisma: mockPrisma,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { revalidatePath } from "next/cache";
import { captureDecisionInteraction } from "./decision-perspective";

function interactionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "decision-row-1",
    interactionId: "DI-ABC123",
    outcomeType: "escalate",
    question: "Start implementation from the reviewed Build Studio plan?",
    domainClass: "plan-readiness",
    buildId: "FB-123",
    build: {
      buildId: "FB-123",
      createdById: "user-1",
    },
    escalationCapture: null,
    deferralCapture: null,
    ...overrides,
  };
}

describe("captureDecisionInteraction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.mockResolvedValue({
      user: {
        id: "user-1",
        platformRole: "HR-000",
        isSuperuser: true,
      },
    });
    mockPrisma.$transaction.mockImplementation(async (callback) => callback(mockPrisma));
    mockPrisma.decisionInteraction.update.mockResolvedValue({});
    mockPrisma.escalationCapture.create.mockResolvedValue({ escalationId: "ESC-123" });
    mockPrisma.deferralCapture.create.mockResolvedValue({ deferralId: "DEF-123" });
    mockPrisma.buildActivity.create.mockResolvedValue({});
  });

  it("captures a recommendation routed to a human as an escalation", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(interactionRow({ outcomeType: "recommend", escalationRoute: "human" }));
    await expect(captureDecisionInteraction({ buildId: "FB-123", interactionId: "DI-ABC123", outcomeType: "escalate", answer: "Approved with the recorded limits" })).resolves.toMatchObject({ captureType: "escalation" });
    expect(mockPrisma.escalationCapture.create).toHaveBeenCalledOnce();
    expect(mockPrisma.deferralCapture.create).not.toHaveBeenCalled();
  });

  function capturePlatformException(overrides: {
    profile?: Record<string, unknown>;
    user?: Record<string, unknown>;
  } = {}) {
    const choice = "no-prevention-possible";
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(interactionRow({
      gateKey: "build-studio", profileId: "platform-profile", question: "Prevention exception for BI-DEFECT: Fixture reason",
      escalationRoute: "human", scoredOptions: [{ id: choice }],
    }));
    mockPrisma.decisionPerspectiveProfile.findUnique.mockResolvedValue({
      ownerPrincipalId: "platform-owner", ownerOrganizationId: null, ...overrides.profile,
    });
    mockPrisma.principal.findFirst.mockResolvedValue({ id: "platform-owner" });
    mockPrisma.user.findUnique.mockResolvedValue({
      email: "owner@example.test", isActive: true, automationVerificationId: null, automationProfile: null,
      automationSlot: null, automationExpiresAt: null, ...overrides.user,
    });
    return captureDecisionInteraction({ buildId: "FB-123", interactionId: "DI-ABC123", outcomeType: "escalate",
      answer: "Confirmed the exception", chosenOptionId: choice });
  }

  it("attests a platform prevention exception recorded by the direct human owner of the WWMD profile", async () => {
    await expect(capturePlatformException()).resolves.toMatchObject({ status: "captured" });
    expect(mockPrisma.escalationCapture.create).toHaveBeenCalledWith({ data: expect.objectContaining({ resolverPrincipalId: "platform-owner" }) });
    expect(mockPrisma.decisionInteraction.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ humanOutcome: expect.objectContaining({ directOwnerPrincipalId: "platform-owner" }) }),
    }));
  });

  it.each([
    ["the portal user is not the profile owner", { profile: { ownerPrincipalId: "different-owner" } }],
    ["the profile belongs to an organization", { profile: { ownerOrganizationId: "fixture-org" } }],
    ["the user has an automation verification ID", { user: { automationVerificationId: "fixture-verification" } }],
    ["the user has an automation profile", { user: { automationProfile: "fixture-profile" } }],
    ["the user has an automation slot", { user: { automationSlot: "fixture-slot" } }],
    ["the user has an automation expiration", { user: { automationExpiresAt: new Date("2026-12-02T00:00:00Z") } }],
    ["the user is inactive", { user: { isActive: false } }],
    ["the user's email is empty", { user: { email: "" } }],
  ] as const)("does not attest platform exception ownership when %s", async (_reason, overrides) => {
    // Ordinary capture still works. Neither persisted record attests that
    // this ruling was made by the direct human owner of the platform scope.
    await expect(capturePlatformException(overrides)).resolves.toMatchObject({ status: "captured" });
    expect(mockPrisma.escalationCapture.create).toHaveBeenCalledOnce();
    expect(mockPrisma.escalationCapture.create.mock.calls[0]![0].data).not.toHaveProperty("resolverPrincipalId");
    expect(mockPrisma.decisionInteraction.update).toHaveBeenCalledOnce();
    expect(mockPrisma.decisionInteraction.update.mock.calls[0]![0].data.humanOutcome).not.toHaveProperty("directOwnerPrincipalId");
  });

  it.each(["independent_review", "decided"])("rejects owner capture for the recorded %s route", async (escalationRoute) => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(interactionRow({ escalationRoute }));
    await expect(captureDecisionInteraction({ buildId: "FB-123", interactionId: "DI-ABC123", outcomeType: "escalate", answer: "Proceed" })).rejects.toThrow("does not require capture");
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not let human routing bypass build ownership", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(interactionRow({ outcomeType: "recommend", escalationRoute: "human", build: { buildId: "FB-123", createdById: "another-user" } }));
    await expect(captureDecisionInteraction({ buildId: "FB-123", interactionId: "DI-ABC123", outcomeType: "escalate", answer: "Proceed" })).rejects.toThrow("Forbidden");
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("persists human escalation direction as a single durable capture row", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(interactionRow());

    await expect(
      captureDecisionInteraction({
        buildId: "FB-123",
        interactionId: "DI-ABC123",
        outcomeType: "escalate",
        answer: "Proceed after the owner confirms the implementation scope.",
        criteriaText: "Owner accepted scope\nNo unresolved objections",
        rationale: "The escalation resolved the ambiguity and preserved the decision criteria.",
        objectionsResolvedText: "Timing concern resolved",
        candidateMaterial: true,
      }),
    ).resolves.toMatchObject({
      status: "captured",
      captureType: "escalation",
    });

    expect(mockPrisma.escalationCapture.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        escalationId: expect.stringMatching(/^ESC-[A-F0-9]{12}$/),
        interactionId: "decision-row-1",
        resolverUserId: "user-1",
        prompt: "Start implementation from the reviewed Build Studio plan?",
        answer: "Proceed after the owner confirms the implementation scope.",
        criteria: ["Owner accepted scope", "No unresolved objections"],
        rationale: "The escalation resolved the ambiguity and preserved the decision criteria.",
        objectionsResolved: ["Timing concern resolved"],
        domainClass: "plan-readiness",
        candidateMaterial: true,
      }),
    });
    expect(mockPrisma.decisionInteraction.update).toHaveBeenCalledWith({
      where: { id: "decision-row-1" },
      data: {
        chosenOptionId: null,
        humanOutcome: expect.objectContaining({
          type: "escalation",
          clearsGate: true,
          resolverUserId: "user-1",
          criteria: ["Owner accepted scope", "No unresolved objections"],
        }),
      },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/build");
  });

  it("persists a valid structured option pick on the column and in humanOutcome (BI-6DCF772F)", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(
      interactionRow({
        scoredOptions: [
          { id: "proceed", description: "Proceed now", features: {} },
          { id: "revise", description: "Revise the plan", features: {} },
        ],
      }),
    );

    await captureDecisionInteraction({
      buildId: "FB-123",
      interactionId: "DI-ABC123",
      outcomeType: "escalate",
      answer: "Revise the plan before proceeding.",
      chosenOptionId: "revise",
    });

    expect(mockPrisma.decisionInteraction.update).toHaveBeenCalledWith({
      where: { id: "decision-row-1" },
      data: {
        chosenOptionId: "revise",
        humanOutcome: expect.objectContaining({ chosenOptionId: "revise", type: "escalation" }),
      },
    });
  });

  it("rejects a chosen option that is not one of the row's scored options, writing nothing", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(
      interactionRow({
        scoredOptions: [{ id: "proceed", description: "Proceed now", features: {} }],
      }),
    );

    await expect(
      captureDecisionInteraction({
        buildId: "FB-123",
        interactionId: "DI-ABC123",
        outcomeType: "escalate",
        answer: "Do something else entirely.",
        chosenOptionId: "not-an-option",
      }),
    ).rejects.toThrow(/not one of the scored options/);

    expect(mockPrisma.escalationCapture.create).not.toHaveBeenCalled();
    expect(mockPrisma.decisionInteraction.update).not.toHaveBeenCalled();
  });

  it("persists deferral gap details without clearing the gate", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(
      interactionRow({
        outcomeType: "defer",
        question: "Start implementation from a sparse decision profile?",
      }),
    );

    await expect(
      captureDecisionInteraction({
        buildId: "FB-123",
        interactionId: "DI-ABC123",
        outcomeType: "defer",
        answer: "No approved material covers this decision class yet.",
        suggestedSourceTypesText: "principle\narticle",
        candidateMaterial: true,
      }),
    ).resolves.toMatchObject({
      status: "captured",
      captureType: "deferral",
    });

    expect(mockPrisma.deferralCapture.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        deferralId: expect.stringMatching(/^DEF-[A-F0-9]{12}$/),
        interactionId: "decision-row-1",
        domain: "plan-readiness",
        gapReason: "No approved material covers this decision class yet.",
        suggestedSourceTypes: ["principle", "article"],
        candidateMaterial: true,
      }),
    });
    expect(mockPrisma.decisionInteraction.update).toHaveBeenCalledWith({
      where: { id: "decision-row-1" },
      data: {
        chosenOptionId: null,
        humanOutcome: expect.objectContaining({
          type: "deferral",
          clearsGate: false,
          suggestedSourceTypes: ["principle", "article"],
        }),
      },
    });
  });

  it("returns the existing capture without writing a duplicate row", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(
      interactionRow({
        escalationCapture: { escalationId: "ESC-EXISTING" },
      }),
    );

    await expect(
      captureDecisionInteraction({
        buildId: "FB-123",
        interactionId: "DI-ABC123",
        outcomeType: "escalate",
        answer: "Already resolved.",
      }),
    ).resolves.toEqual({
      status: "already-captured",
      captureType: "escalation",
      captureId: "ESC-EXISTING",
    });

    expect(mockPrisma.escalationCapture.create).not.toHaveBeenCalled();
    expect(mockPrisma.decisionInteraction.update).not.toHaveBeenCalled();
  });

  it("rejects capture attempts for builds owned by another user", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(
      interactionRow({
        build: {
          buildId: "FB-123",
          createdById: "user-2",
        },
      }),
    );

    await expect(
      captureDecisionInteraction({
        buildId: "FB-123",
        interactionId: "DI-ABC123",
        outcomeType: "escalate",
        answer: "Proceed.",
      }),
    ).rejects.toThrow("Forbidden");

    expect(mockPrisma.escalationCapture.create).not.toHaveBeenCalled();
  });
});
