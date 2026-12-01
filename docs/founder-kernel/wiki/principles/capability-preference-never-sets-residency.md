---
title: Capability preference never sets residency
pageKind: principle
status: draft
abstract: A model tier, cost preference or tokenizer's presence never decides where data may go. External inference uses only a policy-authorized, complete, server-bound projection on an eligible route; where no cleared route can run now, the work is held with a typed reason.
principleTier: core
principleDirection: Keep where-data-may-go separate from which-model-is-preferred; release masked work only on an authorized, complete, provenance-bound projection to an eligible route, and hold it with a typed reason otherwise.
principleDimensionVector: {"data_privacy": 0.8, "governance_compliance": 0.7, "speed_to_value": 0.5, "capacity_utilization": 0.6, "cost_efficiency": 0.5, "legibility_of_consequence": 0.6, "blast_radius": -0.4}
principleAppliesTo:
  - in_platform_coworker
  - external_coding_agent
  - human
principleRingScope:
  - ring-1-coworker
  - ring-2-workflow
principleConsumerArchetype: universal
principleConsumerContexts:
  - inference-routing
principlePublic: true
principlePublicRationale: Operators need to know that the platform never moves their data off the machine because a cheaper or stronger model was preferred, and never keeps work waiting on one local GPU when policy already allows a safe projection.
sources:
  - docs/superpowers/specs/2026-12-01-subscription-projection-routing.md
  - docs/superpowers/specs/2026-11-29-tokenized-cloud-routing.md
---

## Rule

Residency is decided by policy and by the data, never by a model preference.
A tier, cost posture or "local" sizing hint chooses among routes the data may
already take; it never forbids or permits one. Masked work may leave the
installation only when the policy decision point authorizes the mask, the
projection is complete and reversible, and its binding was derived from a
record the server read. It may go only to a route the installation already
holds on its existing basis. When no cleared route can run now, the work is
held with a typed reason that says what would release it.

## Why

Conflating preference with residency produces two failures at once. Work that
policy would release waits for the one local model, and work that must stay
local can be sent out by a preference change. Tying release to the server's
own record and to a complete projection keeps caller labels, tokenizer
presence and fixture-shaped content from becoming authority.

## How To Apply

1. Treat `modelTier` and budget posture as ranking inputs only.
2. Pass a projection binding derived from a server-read record, never from
   request text.
3. Let the PDP, the mask coverage check and the lossless test decide release.
4. Restrict released projections to routes on the installation's existing
   account basis; never fall back to a metered or key-based route.
5. When nothing cleared can run, return a typed, non-dispatched refusal with
   the screen's reason; do not queue it for local capacity or retry it into a
   provider.

## Status

Proposed by the author of BI-D95E97B1. Not ratified; ratification belongs to
the founder kernel's owner.
