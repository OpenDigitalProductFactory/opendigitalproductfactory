// BI-D95E97B1: plan generation passes the Build Workroom's server-derived binding.
import { beforeEach, describe, expect, it, vi } from "vitest";

const routeAndCall = vi.fn();
vi.mock("@/lib/inference/routed-inference", () => ({ routeAndCall: (...a: unknown[]) => routeAndCall(...a) }));

import { generateNormalizedPlan } from "./plan-on-approval";
import { createRoutedInferenceScreen } from "@/lib/inference/data-screening/routed-screening";
import { workroomProjectionBinding } from "@/lib/inference/server-bound-projection";

const PLAN = JSON.stringify({ fileStructure: ["apps/web/lib/x.ts"], tasks: [{ id: 1, title: "t" }] });
const ROOM = { capsuleId: "WC-SYNTHETIC", archivedAt: null, requestedByPrincipalId: "PRN-SYNTHETIC", createdByPrincipalId: null };

describe("plan generation projection (BI-D95E97B1)", () => {
  beforeEach(() => {
    routeAndCall.mockReset();
    routeAndCall.mockResolvedValue({ content: PLAN, providerId: "anthropic-sub" });
  });

  it("forwards the Workroom binding as the route's projection and omits it when absent", async () => {
    const projection = workroomProjectionBinding(ROOM)!;
    await generateNormalizedPlan({ buildId: "FB-1", title: "t", designDoc: {}, biTitle: null, biBody: null,
      verifiedPaths: [], resolveProjection: async () => projection, log: async () => {} });
    expect(routeAndCall.mock.calls[0]?.[3]).toMatchObject({ responseRehydration: projection });
    routeAndCall.mockClear();
    await generateNormalizedPlan({ buildId: "FB-1", title: "t", designDoc: {}, biTitle: null, biBody: null,
      verifiedPaths: [], log: async () => {} });
    expect(routeAndCall.mock.calls[0]?.[3]).not.toHaveProperty("responseRehydration");
  });

  it("re-reads the binding before every routed attempt, including the JSON retry", async () => {
    const projection = workroomProjectionBinding(ROOM)!;
    const resolveProjection = vi.fn().mockResolvedValueOnce(projection).mockResolvedValueOnce(undefined);
    routeAndCall.mockResolvedValueOnce({ content: "not json", providerId: "anthropic-sub" });
    await generateNormalizedPlan({ buildId: "FB-1", title: "t", designDoc: {}, biTitle: null, biBody: null,
      verifiedPaths: [], resolveProjection, log: async () => {} });
    expect(resolveProjection).toHaveBeenCalledTimes(2);
    expect(routeAndCall.mock.calls[0]?.[3]).toMatchObject({ responseRehydration: projection });
    expect(routeAndCall.mock.calls[1]?.[3]).not.toHaveProperty("responseRehydration");
  });

  it("derives no binding from an archived, ownerless or missing room", () => {
    expect(workroomProjectionBinding(null)).toBeUndefined();
    expect(workroomProjectionBinding({ ...ROOM, archivedAt: new Date(0) })).toBeUndefined();
    expect(workroomProjectionBinding({ ...ROOM, requestedByPrincipalId: null })).toBeUndefined();
    expect(workroomProjectionBinding({ ...ROOM, capsuleId: " " })).toBeUndefined();
  });

  it("lets a plan request with a protected contact leave only as a tokenized projection", async () => {
    await generateNormalizedPlan({ buildId: "FB-1", title: "t", designDoc: {}, biTitle: "Synthetic",
      biBody: "Ask planner.synthetic@example.test before changing the export.", verifiedPaths: [],
      resolveProjection: async () => workroomProjectionBinding(ROOM), log: async () => {} });
    const [messages, systemPrompt, , options] = routeAndCall.mock.calls[0]!;
    const screen = (responseRehydration?: unknown) => createRoutedInferenceScreen({ messages, systemPrompt,
      taskType: "build-plan", routeContext: { sensitivity: "development" }, ...(responseRehydration ? { responseRehydration } : {}) } as never);
    expect(screen().screen.receipt.routeEffect).toBe("local-only");
    const projected = screen(options.responseRehydration);
    expect(projected.screen.receipt).toMatchObject({ routeEffect: "allow", transformation: "tokenized" });
    expect(JSON.stringify(projected.screenInput)).not.toContain("planner.synthetic@example.test");
  });
});
