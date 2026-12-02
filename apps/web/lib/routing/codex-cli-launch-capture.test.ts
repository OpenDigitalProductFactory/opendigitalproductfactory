import { expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  loadCapture: vi.fn(() => { throw new Error("fixture capture module unavailable"); }),
  childProcess: vi.fn(),
  resolveAuth: vi.fn(),
}));

vi.mock("./native-review-closure.server", fixture.loadCapture);
vi.mock("@/lib/shared/lazy-node", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/shared/lazy-node")>(),
  lazyChildProcess: fixture.childProcess,
}));
vi.mock("@/lib/executor-drivers/codex/auth", () => ({ resolveCodexAuth: fixture.resolveAuth, codexAuthJson: vi.fn() }));
vi.mock("./execution-adapter-registry", () => ({ registerExecutionAdapter: vi.fn() }));

it("holds before Codex preparation when the native review capture module cannot be loaded", async () => {
  const { codexCliAdapter } = await import("./codex-cli-adapter");

  await expect(codexCliAdapter.execute({
    providerId: "codex", modelId: "fixture-model", messages: [], systemPrompt: "",
    provider: { baseUrl: "cli://fixture", headers: {} }, fetchImpl: vi.fn(),
    plan: { providerId: "codex", modelId: "fixture-model", recipeId: null, contractFamily: "build-review",
      executionAdapter: "codex-cli", maxTokens: 4096, providerSettings: {}, toolPolicy: {}, responsePolicy: {} },
  })).rejects.toMatchObject({ name: "NativeCliExecutionUncertainError" });

  expect(fixture.loadCapture).toHaveBeenCalledOnce();
  expect(fixture.childProcess).not.toHaveBeenCalled();
  expect(fixture.resolveAuth).not.toHaveBeenCalled();
});
