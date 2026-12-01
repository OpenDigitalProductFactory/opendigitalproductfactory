// BI-D95E97B1: where a tokenized projection may go.
//
// A tokenized payload is released by policy only as far as the installation's
// existing account basis: an on-box runtime, or a subscription CLI account
// signed in with OAuth. A direct-API account, or a CLI driven by an API key, is
// metered spend on a different basis and is never eligible, as a first choice
// or as a fallback. See docs/superpowers/specs/2026-12-01-subscription-projection-routing.md.
import { isLocalProviderId } from "./provider-locality";

export const TOKENIZED_PROJECTION_ROUTE_EXCLUSION =
  "Tokenized projection requires a subscription CLI route; direct-API and API-key accounts are not eligible";

export type ProjectionRouteFacts = {
  providerId: string;
  executionChannel?: string;
  accountAuthMethod?: string;
};

export function isTokenizedProjectionRouteEligible(endpoint: ProjectionRouteFacts): boolean {
  if (isLocalProviderId(endpoint.providerId)) return true;
  return endpoint.executionChannel === "subscription-cli"
    && endpoint.accountAuthMethod === "oauth2_authorization_code";
}

export function tokenizedProjectionRouteExclusion(endpoint: ProjectionRouteFacts): string | null {
  return isTokenizedProjectionRouteEligible(endpoint) ? null : TOKENIZED_PROJECTION_ROUTE_EXCLUSION;
}
