import { describe, expect, it, vi } from "vitest";

type Context = {
  mocks: Record<"findMany" | "updateMany" | "activityFindFirst" | "reviewLive" | "reviewTurn" | "reviewExists" | "reviewFlight" | "verdict" | "observe", ReturnType<typeof vi.fn>>;
  room: (overrides: Record<string, unknown>) => unknown;
  observation: (checks: Array<Record<string, unknown>>) => Record<string, unknown>;
  runBuildPrDeliveryReconcile: typeof import("./build-pr-delivery-reconcile").runBuildPrDeliveryReconcile;
};

export function registerAuthorReviewTests({ mocks, room, observation, runBuildPrDeliveryReconcile }: Context) {
  describe("missing author review on an armed advisory-red PR", () => {
    const head = "a".repeat(40);
    const base = "b".repeat(40);
    function arrange(currentHead = head) {
      mocks.findMany.mockResolvedValue([room({ headSha: currentHead, baseSha: base,
        executorKind: "codex-desktop", executorRef: "author-thread",
        workspaceState: { runtimeSession: { provider: "codex", tokenId: "fixture", threadId: "author-thread", status: "supervised" } } })]);
      mocks.observe.mockResolvedValue({ ...observation([{ name: "Failure Readiness", required: false,
        status: "COMPLETED", conclusion: "FAILURE" }]), headSha: currentHead, baseSha: base, autoMergeEnabled: true });
      mocks.reviewLive.mockReturnValue(true);
      mocks.reviewExists.mockResolvedValue(null);
      mocks.reviewFlight.mockResolvedValue(null);
      mocks.verdict.mockResolvedValue({ mayPublish: false, code: "failure_review_required", reason: "No failure-analysis review exists for this final change." });
    }

    it("requests one durable author turn for the missing exact head", async () => {
      arrange();
      mocks.reviewTurn.mockResolvedValue({ success: true });
      await runBuildPrDeliveryReconcile();
      expect(mocks.reviewTurn).toHaveBeenCalledWith(expect.objectContaining({
        capsuleId: "WC-X", commandId: `pr-author-review:${head}`,
        prompt: expect.stringContaining("review_semantic_change"),
      }));
      expect(mocks.reviewTurn.mock.calls[0]![0].prompt).toContain("artifactSource");
      expect(mocks.reviewTurn.mock.calls[0]![0].prompt).toContain(JSON.stringify({ baseSha: base, headSha: head }));
      mocks.activityFindFirst.mockImplementation(async ({ where }) =>
        where.commandKey === `pr-author-review:${head}` ? { id: "accepted" } : null);
      try {
        await runBuildPrDeliveryReconcile();
        expect(mocks.reviewTurn).toHaveBeenCalledTimes(1);
        const next = "c".repeat(40);
        arrange(next);
        await runBuildPrDeliveryReconcile();
        expect(mocks.reviewTurn).toHaveBeenCalledTimes(2);
        expect(mocks.reviewTurn.mock.lastCall![0].commandId).toBe(`pr-author-review:${next}`);
      } finally { mocks.activityFindFirst.mockReset(); }
    });

    it.each(["receipt", "in-flight"])("leaves the author alone with an exact-head %s", async (kind) => {
      arrange();
      (kind === "receipt" ? mocks.reviewExists : mocks.reviewFlight).mockResolvedValue({ id: "native" });
      await runBuildPrDeliveryReconcile();
      expect(mocks.reviewTurn).not.toHaveBeenCalled();
    });

    it("records room attention when the author session is unavailable", async () => {
      arrange();
      mocks.reviewLive.mockReturnValue(false);
      await runBuildPrDeliveryReconcile();
      expect(mocks.updateMany.mock.calls.some(([args]) =>
        JSON.stringify(args.data.workspaceState).includes(`"reviewAttentionHeadSha":"${head}"`))).toBe(true);
    });
  });
}
