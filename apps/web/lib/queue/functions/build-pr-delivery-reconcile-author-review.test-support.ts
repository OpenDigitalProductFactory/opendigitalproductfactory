import { describe, expect, it, vi } from "vitest";

type Context = {
  mocks: Record<"findMany" | "updateMany" | "activityFindFirst" | "reviewEffect" | "reviewLive" | "reviewTurn" | "reviewExists" | "reviewFlight" | "publish" | "verdict" | "observe", ReturnType<typeof vi.fn>>;
  room: (overrides: Record<string, unknown>) => unknown;
  observation: (checks: Array<Record<string, unknown>>) => Record<string, unknown>;
  runBuildPrDeliveryReconcile: typeof import("./build-pr-delivery-reconcile").runBuildPrDeliveryReconcile;
};

export function registerAuthorReviewTests({ mocks, room, observation, runBuildPrDeliveryReconcile }: Context) {
  describe("missing author review on an armed advisory-red PR", () => {
    const head = "a".repeat(40);
    const base = "b".repeat(40);
    function arrange(currentHead = head, executorRef = "author-thread") {
      mocks.findMany.mockResolvedValue([room({ headSha: currentHead, baseSha: base,
        executorKind: "codex-desktop", executorRef,
        workspaceState: { runtimeSession: { provider: "codex", tokenId: "fixture", threadId: "author-thread", status: "supervised" } } })]);
      mocks.observe.mockResolvedValue({ ...observation([{ name: "Failure Readiness", required: false,
        status: "COMPLETED", conclusion: "FAILURE" }]), headSha: currentHead, baseSha: base, autoMergeEnabled: true });
      mocks.reviewLive.mockReturnValue(true);
      mocks.reviewEffect.mockResolvedValue(null);
      mocks.reviewExists.mockResolvedValue(null);
      mocks.reviewFlight.mockResolvedValue(null);
      mocks.verdict.mockResolvedValue({ mayPublish: false, code: "failure_review_required", reason: "No failure-analysis review exists for this final change." });
    }

    it("requests one durable author turn for the missing exact head", async () => {
      arrange();
      mocks.reviewTurn.mockResolvedValue({ success: true });
      await runBuildPrDeliveryReconcile();
      expect(mocks.reviewTurn).toHaveBeenCalledWith(expect.objectContaining({
        capsuleId: "WC-X", commandId: `author-review:${head}`, admit: expect.any(Function),
        prompt: expect.stringContaining("review_semantic_change"),
      }));
      expect(mocks.reviewTurn.mock.calls[0]![0].prompt).toContain("artifactSource");
      expect(mocks.reviewTurn.mock.calls[0]![0].prompt).toContain(JSON.stringify({ baseSha: base, headSha: head }));
      mocks.activityFindFirst.mockImplementation(async ({ where }) =>
        where.commandKey === `author-review:${head}` ? { id: "accepted" } : null);
      try {
        await runBuildPrDeliveryReconcile();
        expect(mocks.reviewTurn).toHaveBeenCalledTimes(1);
        const next = "c".repeat(40);
        arrange(next);
        await runBuildPrDeliveryReconcile();
        expect(mocks.reviewTurn).toHaveBeenCalledTimes(2);
        expect(mocks.reviewTurn.mock.lastCall![0].commandId).toBe(`author-review:${next}`);
      } finally { mocks.activityFindFirst.mockReset(); }
    });

    it.each(["receipt", "in-flight"])("leaves the author alone with an exact-head %s", async (kind) => {
      arrange();
      (kind === "receipt" ? mocks.reviewExists : mocks.reviewFlight).mockResolvedValue({ id: "native" });
      await runBuildPrDeliveryReconcile();
      expect(mocks.reviewTurn).not.toHaveBeenCalled();
    });

    it.each(["failed", "retired", "cancelled", "pending", "running", "succeeded"])(
      "reads the latest %s start-turn delivery after acceptance without another author turn", async status => {
        arrange();
        const commandId = `author-review:${head}`;
        mocks.activityFindFirst.mockImplementation(async ({ where }) =>
          where.kind === "command-accepted" && where.commandKey === commandId ? { id: "accepted" } : null);
        mocks.reviewEffect.mockResolvedValue({ status });
        try {
          await runBuildPrDeliveryReconcile();
          await runBuildPrDeliveryReconcile();
          const holds = ["failed", "retired", "cancelled"].includes(status);
          for (const [write] of mocks.updateMany.mock.calls) {
            expect(write.data.workspaceState.prDelivery.reviewAttentionHeadSha).toBe(holds ? head : null);
          }
          expect(mocks.updateMany).toHaveBeenCalledTimes(2);
          // A queued input may be drained by a different runtime command. Its payload retains the author's command ID.
          expect(mocks.reviewEffect).toHaveBeenCalledWith({ where: { workCapsuleId: "row", kind: "start_turn",
            payload: { path: ["commandId"], equals: commandId } }, orderBy: { sequence: "desc" }, select: { status: true } });
          expect(mocks.reviewTurn).not.toHaveBeenCalled();
        } finally { mocks.activityFindFirst.mockReset(); }
      },
    );

    it("hands an inconclusive exact-head review to native recovery even after delivery failed", async () => {
      arrange();
      mocks.reviewExists.mockResolvedValue({ id: "inconclusive-receipt" });
      mocks.verdict.mockResolvedValue({ mayPublish: false, reason: "Review was inconclusive." });
      mocks.reviewEffect.mockResolvedValue({ status: "failed" });
      await runBuildPrDeliveryReconcile();
      expect(mocks.updateMany.mock.calls[0]![0].data.workspaceState.prDelivery.reviewAttentionHeadSha).toBeNull();
      expect(mocks.reviewEffect).not.toHaveBeenCalled();
      expect(mocks.reviewTurn).not.toHaveBeenCalled();
      expect(mocks.publish).not.toHaveBeenCalled();
    });

    it("keeps attention when a live session has another executor reference", async () => {
      arrange(head, "different-author");
      await runBuildPrDeliveryReconcile();
      expect(mocks.reviewTurn).not.toHaveBeenCalled();
      expect(mocks.updateMany.mock.calls[0]![0].data.workspaceState.prDelivery.reviewAttentionHeadSha).toBe(head);
    });

    it("binds both review lookups to the room, code artifact and observed head", async () => {
      arrange();
      await runBuildPrDeliveryReconcile();
      expect(mocks.reviewExists).toHaveBeenCalledWith({ where: { workCapsuleId: "row",
        operationType: "semantic-change-review.receipt", details: { path: ["sourceHeadSha"], equals: head },
        OR: [{ details: { path: ["artifactType"], equals: "code-change" } },
          { details: { path: ["schemaVersion"], equals: "semantic-change-review-receipt.v2" } }] }, select: { id: true } });
      expect(mocks.reviewFlight).toHaveBeenCalledWith({ where: {
        AND: [{ a2aMetadata: { path: ["gateKind"], equals: "semantic-review" } },
          { a2aMetadata: { path: ["capsuleId"], equals: "WC-X" } }],
        artifacts: { some: { parts: { array_contains: [{ kind: "data", data: {
          input: { artifactType: "code-change", identity: { capsuleId: "WC-X", sourceHeadSha: head } },
        } }] } } },
      }, select: { id: true } });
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
