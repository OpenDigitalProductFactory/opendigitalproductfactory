import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { prepareVerificationIssuer } from "./pr-verification-issuer";

const privateKey = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
const directory = {
  DPF_PR_VERIFY_REPOSITORY: "O/R",
  DPF_PR_VERIFY_SIGNING_KEY: privateKey,
  DPF_PR_VERIFY_DISPATCH_TOKEN: "test-dedicated-dispatch-credential",
};

describe("verification issuer has no credential fallback", () => {
  it("requires the configured exact repo, distinct dispatch credential and parseable Ed25519 key", async () => {
    for (const [env, repo, read] of [
      [directory, "o/other", "read"],
      [{ ...directory, DPF_PR_VERIFY_DISPATCH_TOKEN: "" }, "o/r", "read"],
      [{ ...directory, DPF_PR_VERIFY_SIGNING_KEY: "invalid" }, "o/r", "read"],
      [directory, "o/r", directory.DPF_PR_VERIFY_DISPATCH_TOKEN],
    ] as const) {
      expect(prepareVerificationIssuer(repo, env, read, vi.fn())).toBeNull();
    }
  });

  it("pairs the dedicated credential and signed exact-source admission only for transport", async () => {
    const send = vi.fn().mockResolvedValue("accepted");
    const issuer = prepareVerificationIssuer("o/r", directory, "test-read-only", send);
    const claim = { repository: "o/r", prNumber: 1, headSha: "a".repeat(40), baseSha: "b".repeat(40),
      requestId: "ab13a1da-c7e4-4ca2-9803-a20be3344368", expiresAt: Date.now() + 30_000 };
    await expect(issuer!(claim)).resolves.toBe("accepted");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      token: directory.DPF_PR_VERIFY_DISPATCH_TOKEN, expiresAt: claim.expiresAt, admission: expect.stringContaining("."),
    }));
  });
});
