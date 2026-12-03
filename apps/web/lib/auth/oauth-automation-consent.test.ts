import { describe, expect, it } from "vitest";
import { automationConsentPermitted } from "./oauth-automation-consent";

const email = "preview-fixture@dpf.test";
const request = { clientId: "dpfoc_dev", codeChallenge: "bound-challenge" };

describe("disposable automation consent restriction", () => {
  it.each([
    ["ordinary user", { email }, true],
    ["non-boolean marker", { email, isolatedAutomationSession: "true" }, true],
    ["marked with no request", { email, isolatedAutomationSession: true }, false],
    ["marked for wrong client", { email, isolatedAutomationSession: true,
      automationOAuthConsent: { ...request, clientId: "different" } }, false],
    ["marked for wrong challenge", { email, isolatedAutomationSession: true,
      automationOAuthConsent: { ...request, codeChallenge: "different" } }, false],
    ["marked for exact request", { email, isolatedAutomationSession: true, automationOAuthConsent: request }, true],
  ] as const)("%s", (_name, user, allowed) => {
    expect(automationConsentPermitted(user, request)).toBe(allowed);
  });
});
