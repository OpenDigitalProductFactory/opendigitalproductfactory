// BI-D95E97B1: where a tokenized projection may go.
//
// A tokenized payload is released by policy only as far as the installation's
// existing subscription CLIs or an on-box runtime. The account must be a
// subscription-cli connection signed in with OAuth AND the transport that will
// carry the payload must be a CLI adapter: a subscription account label alone
// is not enough (an OAuth account can still be served over an HTTP adapter).
// Direct-API and API-key accounts are metered spend on a different basis and
// are never eligible, as a first choice or as a fallback.
// See docs/superpowers/specs/2026-12-01-subscription-projection-routing.md.
import { isLocalProviderId } from "./provider-locality";
import { usesCliAdapter, usesCodexCli } from "./provider-utils";

export const TOKENIZED_PROJECTION_ROUTE_EXCLUSION =
  "Tokenized projection requires a subscription CLI route; direct-API, API-key and HTTP-adapter accounts are not eligible";

/** Execution adapters that run a vendor CLI under the installation's own sign-in. */
const SUBSCRIPTION_CLI_ADAPTERS: ReadonlySet<string> = new Set(["codex-cli", "claude-cli"]);
const SUBSCRIPTION_CLI_SELECTOR_KINDS: ReadonlySet<string> = new Set(["codex-cli", "claude-code-cli"]);

export type ProjectionRouteFacts = {
  providerId: string;
  executionChannel?: string;
  accountAuthMethod?: string;
};

function providerRunsThroughCli(providerId: string): boolean {
  return usesCodexCli(providerId) || usesCliAdapter(providerId);
}

export function isTokenizedProjectionRouteEligible(endpoint: ProjectionRouteFacts): boolean {
  if (isLocalProviderId(endpoint.providerId)) return true;
  return endpoint.executionChannel === "subscription-cli"
    && endpoint.accountAuthMethod === "oauth2_authorization_code"
    && providerRunsThroughCli(endpoint.providerId);
}

export function tokenizedProjectionRouteExclusion(endpoint: ProjectionRouteFacts): string | null {
  return isTokenizedProjectionRouteEligible(endpoint) ? null : TOKENIZED_PROJECTION_ROUTE_EXCLUSION;
}

/**
 * Final check on the execution plan an attempt will actually use, so a recipe
 * or fallback plan cannot swap a CLI route for an HTTP adapter.
 */
export function isTokenizedProjectionAdapterAllowed(
  providerId: string,
  executionAdapter: string | { kind: string; authMode: string } | undefined,
): boolean {
  if (isLocalProviderId(providerId)) return true;
  if (executionAdapter === undefined) return false;
  if (typeof executionAdapter === "string") return SUBSCRIPTION_CLI_ADAPTERS.has(executionAdapter);
  return SUBSCRIPTION_CLI_SELECTOR_KINDS.has(executionAdapter.kind) && executionAdapter.authMode === "oauth";
}
