// BI-D95E97B1: the production plan entry reads the Build's own Workroom, binds
// only a public room, and keeps a typed routing hold instead of a failure.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  routeAndCall: vi.fn(),
  featureBuildFindUnique: vi.fn(),
  workroomFindUnique: vi.fn(),
  ceiling: vi.fn(),
  activity: vi.fn(),
}));

vi.mock("@dpf/db", () => ({
  prisma: {
    featureBuild: { findUnique: mocks.featureBuildFindUnique },
    backlogItem: { findUnique: vi.fn(async () => ({ title: "Synthetic", body: "Ask planner.synthetic@example.test.", effortSize: "small" })) },
    workroom: { findUnique: mocks.workroomFindUnique },
    buildActivity: { create: mocks.activity },
  },
}));
vi.mock("@/lib/inference/routed-inference", () => ({ routeAndCall: (...a: unknown[]) => mocks.routeAndCall(...a) }));
vi.mock("@/lib/work-management/room-sensitivity-ceiling.server", () => ({ resolveRoomSensitivityCeiling: mocks.ceiling }));
vi.mock("@/lib/build/codebase-tools", () => ({ searchProjectFiles: vi.fn(async () => ({ results: [] })) }));
vi.mock("./build-studio-config", () => ({
  isModelTierRoutingEnabled: vi.fn(async () => false),
  isQualityFirstRightsizingEnabled: vi.fn(async () => true),
}));

import { dispatchPlanForApprovedBuild } from "./plan-on-approval";
import { NoEligibleEndpointsError } from "@/lib/routing/inference-error";
import { routingEligibilitySummary } from "@/lib/inference/routing-exclusion-buckets";

const ROOM = { capsuleId: "WC-SYNTHETIC", archivedAt: null, featureBuildId: "fb-internal", requestedByPrincipalId: "PRN-SYNTHETIC", createdByPrincipalId: null,
  scopeClaims: [], backlogItemId: "BI-SYNTHETIC", repositoryFullName: "synthetic-org/synthetic-repo" };

function held() {
  const error = new NoEligibleEndpointsError("build-plan", "synthetic hold", 1, undefined, undefined,
    routingEligibilitySummary("development", "any_enabled", 1, ["api: Tokenized projection requires a subscription CLI route"], "mask-materiality-unbound"));
  error.providerDispatch = "not-started";
  return error;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.activity.mockResolvedValue({});
  mocks.featureBuildFindUnique.mockResolvedValue({ id: "fb-internal", phase: "plan", title: "Synthetic build", description: "Synthetic",
    buildPlan: null, designDoc: { proposedApproach: "Synthetic approach" }, kind: "feature", originatingBacklogItemId: "bi-internal" });
  mocks.workroomFindUnique.mockResolvedValue(ROOM);
  mocks.routeAndCall.mockRejectedValue(held());
});

describe("plan entry projection and typed hold (BI-D95E97B1)", () => {
  it("binds a public Build Workroom read from the server and returns a typed routing hold", async () => {
    mocks.ceiling.mockResolvedValue("public");
    const outcome = await dispatchPlanForApprovedBuild({ buildId: "FB-SYNTHETIC", userId: "user-synthetic" });
    expect(mocks.workroomFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { idempotencyKey: "build-studio:FB-SYNTHETIC" } }));
    expect(mocks.routeAndCall.mock.calls[0]?.[3]).toMatchObject({ responseRehydration: {
      subject: { kind: "team", id: "WC-SYNTHETIC" }, pathPrefixes: ["messages[0].content"] } });
    expect(outcome).toMatchObject({ kind: "routing-blocked",
      eligibility: { exclusions: [{ bucket: "projection-route", count: 1 }], screenReason: "mask-materiality-unbound" } });
  });

  it.each(["confidential", "restricted", "internal"])("adds no binding for a %s room", async (ceiling) => {
    mocks.ceiling.mockResolvedValue(ceiling);
    await dispatchPlanForApprovedBuild({ buildId: "FB-SYNTHETIC", userId: "user-synthetic" });
    expect(mocks.routeAndCall.mock.calls[0]?.[3]).not.toHaveProperty("responseRehydration");
  });

  it("adds no binding when the Build has no readable room", async () => {
    mocks.workroomFindUnique.mockResolvedValue(null);
    await dispatchPlanForApprovedBuild({ buildId: "FB-SYNTHETIC", userId: "user-synthetic" });
    expect(mocks.ceiling).not.toHaveBeenCalled();
    expect(mocks.routeAndCall.mock.calls[0]?.[3]).not.toHaveProperty("responseRehydration");
  });

  it.each([
    ["a room now pointing at another Build", { ...ROOM, featureBuildId: "fb-other" }],
    ["an archived room", { ...ROOM, archivedAt: new Date(0) }],
  ])("adds no binding for %s", async (_label, room) => {
    mocks.ceiling.mockResolvedValue("public");
    mocks.workroomFindUnique.mockResolvedValue(room);
    await dispatchPlanForApprovedBuild({ buildId: "FB-SYNTHETIC", userId: "user-synthetic" });
    expect(mocks.routeAndCall.mock.calls[0]?.[3]).not.toHaveProperty("responseRehydration");
  });

  it("does not report a hold as a non-dispatch once an earlier attempt reached a provider", async () => {
    mocks.ceiling.mockResolvedValue("public");
    mocks.routeAndCall.mockReset()
      .mockResolvedValueOnce({ content: "not json", providerId: "anthropic-sub" })
      .mockRejectedValueOnce(held());
    const outcome = await dispatchPlanForApprovedBuild({ buildId: "FB-SYNTHETIC", userId: "user-synthetic" });
    expect(mocks.routeAndCall).toHaveBeenCalledTimes(2);
    expect(outcome).toMatchObject({ kind: "dispatched-failure" });
  });

  it("keeps an untyped provider failure as a dispatched failure", async () => {
    mocks.ceiling.mockResolvedValue("public");
    mocks.routeAndCall.mockRejectedValue(new Error("synthetic provider failure"));
    expect(await dispatchPlanForApprovedBuild({ buildId: "FB-SYNTHETIC", userId: "user-synthetic" }))
      .toMatchObject({ kind: "dispatched-failure" });
  });
});
