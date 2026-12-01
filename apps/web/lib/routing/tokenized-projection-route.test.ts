// BI-D95E97B1: a tokenized projection rides only subscription CLI or local routes.
import { describe, expect, it } from "vitest";
import { makeContract, makeEndpoint } from "./__fixtures__/pipeline-v2-fixtures";
import { getExclusionReasonV2 } from "./pipeline-v2";
import { isEligibleForScreenedDispatch, PROJECTION_ROUTE_REFUSAL, throwIfOnlyProjectionRefusals } from "./inference-dispatch-guard";
import { isTokenizedProjectionAdapterAllowed, TOKENIZED_PROJECTION_ROUTE_EXCLUSION } from "./tokenized-projection-route";
import { bucketExclusionReason, readRoutingEligibility, routingEligibilitySummary } from "@/lib/inference/routing-exclusion-buckets";

const subscription = makeEndpoint({ id: "sub", providerId: "anthropic-sub", executionChannel: "subscription-cli", accountAuthMethod: "oauth2_authorization_code" });
const apiKeyCli = makeEndpoint({ id: "codex-key", providerId: "codex", executionChannel: "subscription-cli", accountAuthMethod: "api_key" });
const directApi = makeEndpoint({ id: "api", providerId: "anthropic", executionChannel: "direct-api", accountAuthMethod: "api_key" });
const local = makeEndpoint({ id: "local", providerId: "local" });
const chatgptHttp = makeEndpoint({ id: "chatgpt", providerId: "chatgpt", executionChannel: "subscription-cli", accountAuthMethod: "oauth2_authorization_code" });

describe("tokenized projection route floor", () => {
  it("excludes direct-API and API-key accounts only when the payload was tokenized", () => {
    const projected = makeContract({ tokenizedProjection: true });
    expect(getExclusionReasonV2(directApi, projected)).toBe(TOKENIZED_PROJECTION_ROUTE_EXCLUSION);
    expect(getExclusionReasonV2(apiKeyCli, projected)).toBe(TOKENIZED_PROJECTION_ROUTE_EXCLUSION);
    expect(getExclusionReasonV2(subscription, projected)).toBeNull();
    expect(getExclusionReasonV2(chatgptHttp, projected)).toBe(TOKENIZED_PROJECTION_ROUTE_EXCLUSION);
    // Locality is decided by provider id, which cannot prove an on-box destination.
    expect(getExclusionReasonV2(local, projected)).toBe(TOKENIZED_PROJECTION_ROUTE_EXCLUSION);
    expect(getExclusionReasonV2(directApi, makeContract())).toBeNull();
  });

  it("refuses a metered fallback candidate at dispatch for a tokenized receipt", () => {
    const receipt = (transformation: string) => ({ schemaVersion: "inference-data-screen/v1", rawPayloadStored: false,
      routeEffect: "allow", transformation }) as never;
    const decision = { sensitivity: "internal" as const, policyRulesApplied: ["inference-dispatch"],
      inferenceDataScreenReceipt: receipt("tokenized") };
    const candidate = (providerId: string, executionChannel?: string, accountAuthMethod?: string) =>
      ({ endpointId: providerId, providerId, excluded: false, executionChannel, accountAuthMethod });
    expect(isEligibleForScreenedDispatch(decision, candidate("anthropic", "direct-api", "api_key"))).toBe(false);
    expect(isEligibleForScreenedDispatch(decision, candidate("codex", "subscription-cli", "api_key"))).toBe(false);
    expect(isEligibleForScreenedDispatch(decision, candidate("anthropic-sub", "subscription-cli", "oauth2_authorization_code"))).toBe(true);
    expect(isEligibleForScreenedDispatch(decision, candidate("local"))).toBe(false);
    const untransformed = { ...decision, inferenceDataScreenReceipt: receipt("none") };
    expect(isEligibleForScreenedDispatch(untransformed, candidate("anthropic", "direct-api", "api_key"))).toBe(true);
  });

  it("accepts only CLI transports on the attempt's final plan", () => {
    expect(isTokenizedProjectionAdapterAllowed("anthropic-sub", "claude-cli")).toBe(true);
    expect(isTokenizedProjectionAdapterAllowed("codex", { kind: "codex-cli", authMode: "oauth" })).toBe(true);
    expect(isTokenizedProjectionAdapterAllowed("anthropic-sub", "chat")).toBe(false);
    expect(isTokenizedProjectionAdapterAllowed("chatgpt", "responses")).toBe(false);
    expect(isTokenizedProjectionAdapterAllowed("codex", { kind: "codex-cli", authMode: "api-key" })).toBe(false);
    expect(isTokenizedProjectionAdapterAllowed("anthropic-sub", undefined)).toBe(false);
    expect(isTokenizedProjectionAdapterAllowed("local", "chat")).toBe(false);
    expect(isTokenizedProjectionAdapterAllowed("chatgpt", "codex-cli")).toBe(false);
  });

  it("attests a chain non-dispatch only from guard-recorded codes, never from error text", () => {
    const decision = { taskType: "build-review", sensitivity: "internal" as const, policyRulesApplied: [],
      inferenceDataScreenReceipt: { transformation: "tokenized", maskAttemptReason: undefined } as never };
    const refused = { endpointId: "sub", error: TOKENIZED_PROJECTION_ROUTE_EXCLUSION, code: PROJECTION_ROUTE_REFUSAL };
    expect(() => throwIfOnlyProjectionRefusals(decision, [refused], 1)).toThrow(TOKENIZED_PROJECTION_ROUTE_EXCLUSION);
    // Same text from an adapter failure (no guard code) is not proof of non-dispatch.
    expect(() => throwIfOnlyProjectionRefusals(decision, [{ endpointId: "sub", error: TOKENIZED_PROJECTION_ROUTE_EXCLUSION, code: "provider_error" }], 1)).not.toThrow();
    expect(() => throwIfOnlyProjectionRefusals(decision, [refused, { endpointId: "b", error: "boom" }], 2)).not.toThrow();
  });

  it("names the hold and keeps only a bounded screen reason", () => {
    expect(bucketExclusionReason(`api: ${TOKENIZED_PROJECTION_ROUTE_EXCLUSION}`)).toBe("projection-route");
    const summary = routingEligibilitySummary("internal", "any_enabled", 1, [`api: ${TOKENIZED_PROJECTION_ROUTE_EXCLUSION}`], "mask-coverage-unsupported");
    expect(readRoutingEligibility(summary)).toEqual({ sensitivity: "internal", residencyPolicy: "any_enabled", excludedCount: 1,
      exclusions: [{ bucket: "projection-route", count: 1 }], screenReason: "mask-coverage-unsupported" });
    expect(routingEligibilitySummary("internal", "local_only", 0, [], "free text ada@example.test")).not.toHaveProperty("screenReason");
    expect(readRoutingEligibility({ ...summary, screenReason: "free text" })).toBeNull();
  });
});
