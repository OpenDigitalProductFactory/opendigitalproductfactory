---
status: active
---

# Authorized projections on subscription routes, and typed local holds

Status: design note for BI-D95E97B1 (medium). Extends
[tokenized cloud routing](2026-11-29-tokenized-cloud-routing.md); it does not
replace that design or its pilot.

## Problem

The inference payload screen clamps a request to local-only inference whenever
the payload carries a value the policy decision point (PDP) will only release
under a mask obligation and the caller supplies no binding that makes the mask
reversible. The mask itself is policy-authorized; what is missing is the
server-derived binding that lets the transform tokenize instead of refuse.
Review and planning callers never pass one, so their work waits for the single
local model even when the PDP already allows a masked projection.

Two further gaps make the local clamp the only safe outcome today:

- A tokenized payload can be routed to any eligible external endpoint,
  including a direct-API or API-key connection. That is new spend and a
  different account basis than the subscriptions the installation already pays
  for.
- When a request is genuinely local-only and no local endpoint can serve it,
  the caller sees a generic routing failure that recovery treats like a
  capacity or transport problem. Nothing records that the work is held, why,
  and what would release it.

Model tier is not part of the problem. `buildInitialRouteContext` already treats
`modelTier` as a cost/quality preference and only the explicit platform
local-only switch sets a hard `local_only` residency. A stale comment in
`routed-inference.ts` said otherwise and is corrected in this change.

## Options considered

1. **Declare review detail replaceable** (`sensitiveDetailUse: "replaceable"`).
   This would let one-way redaction leave the installation on a caller's
   word. Rejected: a caller label must not decide what leaves; only the PDP and
   a lossless projection may.
2. **Exempt public diffs or fixture-shaped data from screening.** Rejected:
   the surrounding brief and evidence are not public just because the diff is,
   and fixture policy belongs to its own owner (no exception by data shape).
3. **Add a cloud-escape switch or a second router for subscription work.**
   Rejected: it duplicates the routing owner and widens authority.
4. **Chosen: server-derived projection binding plus a subscription-only route
   floor for tokenized payloads, and the existing typed refusal as the hold.**
   Reuses `createRoutedInferenceScreen`, `maskForContext`, the token vault, the
   V2 pipeline and the dispatch guard. No new store, queue or router.

## Design

### Projection binding comes from the server's own record

A caller that wants its masked work to leave the installation passes the
existing `responseRehydration` route binding. It must be derived from a record
the server read, never from request text:

- **Review.** `resolveSemanticReviewRoute` already reads the reviewed Workroom.
  When that room is readable, not archived, has a public sensitivity ceiling
  and names its accountable principal, the route carries a projection binding:
  actor = the room's accountable principal, purpose `platform-operations`,
  surface `shared-team`, subject `{ kind: "team", id: <capsuleId> }`, and a
  path prefix covering only the review request message. An unreadable,
  archived, confidential, restricted or ownerless room yields no binding, so
  the screen keeps its existing local-only clamp.
- **Planning.** The routed plan-generation call is a single request message of
  development work. Before every routed attempt (including the JSON retry) it
  reads the Build's canonical Build Studio Workroom (`build-studio:<buildId>`),
  requires that room to still point at this Build, reads its canonical
  sensitivity ceiling, and binds only a public, owned, unarchived room through
  the same helper. A confidential,
  restricted, internal, ownerless or unreadable room gets no binding. A typed
  pre-dispatch refusal returns `routing-blocked` (with its bounded eligibility)
  instead of a failed plan. Every resume path reports it as held, and the
  one-shot traceability regeneration is not spent on a proven non-dispatch.
- **Coding.** The live coding path does not send its payload through
  `routeAndCall`: Build Studio selects a CLI engine with a generic preview and
  the engine runs in the sandbox. That path already treats tier as a
  preference. The one-shot `executeBuildPlan` code generator has no production
  caller, so it is not wired here. Coding is covered by the tier and
  route-floor regression tests only.

The binding never authorizes anything by itself. The PDP must still return
`allow-with-obligations` with a mask obligation, every match must have a safe
transform, and every transformed value must be tokenized with a binding and no
unbound occurrence (`isLosslessProjection`). Anything less is refused as
before, with its existing `maskAttemptReason`.

Text the public forge already serves for the reviewed commits (the
`publishedText` carve-out) is probed for the record but is never data
evidence, so it is not asked to have a mask transform. Without that, a public
diff beside one contact address failed mask coverage and kept the whole
review local. Unpublished source still has no covering transform and keeps its
existing refusal; deciding what a mask means for whole-body source remains
with BI-F9E1A9CB.

Review and planning never restore tokens. Their output is recorded as the
model wrote it, with placeholders in place. Tokens are not turned into tool
arguments or file content by this change.

### Tokenized payloads use subscription routes only

When the screen's receipt says `transformation: "tokenized"`, the request
contract carries `tokenizedProjection: true`. The V2 hard filter then excludes
every non-local endpoint unless its account is a `subscription-cli` connection
authenticated by OAuth and the provider runs through a CLI adapter
(`codex-cli` or `claude-cli`). An account label is not enough: an OAuth
subscription account served over an HTTP adapter (for example the `responses`
adapter) is excluded too, as are API-key CLI accounts and direct-API
accounts. The reason is "Tokenized projection requires a subscription CLI
route", bucketed as `projection-route`. The dispatch guard applies the same
account test to every fallback candidate, and the fallback chain checks the
execution plan each attempt will actually use, so neither a fallback nor a
recipe that swaps in an HTTP adapter can carry the payload. When that check
refuses every entry (recorded by a guard-only attempt code, never inferred
from error text), no provider call started, and the chain raises the same
typed `projection-route` refusal marked not dispatched. A plan operation that
reached a provider on any earlier attempt or round is never reported as a
whole-operation hold. The one-shot traceability regeneration is claimed
before dispatch with the check and insert serialized under a per-build
advisory transaction lock, so overlapping resumes cannot both claim it; it is released only
on a proven whole-operation hold, kept on any other outcome, and a claim that
cannot be released is reported rather than dropped silently.

Restricted and residency floors are unchanged; with the platform local-only
switch on, a projected request is held (cloud is excluded by residency, local
cannot carry a projection).

### Held work is a typed, non-dispatched refusal

A request the screen clamps to local-only, or a tokenized request with no
subscription route, fails before any provider call with
`NoEligibleEndpointsError` marked `providerDispatch: "not-started"`. Its
eligibility summary carries the residency, the exclusion buckets and, new, the
screen's bounded `maskAttemptReason`. The review background owner already
records that as `review-endpoint-ineligible` with `providerOutcome:
"not-dispatched"`, and the inline review dispatcher now returns the same typed
result instead of a generic capacity-or-transport failure. Recovery classifies
it as `routing-blocked`, not as a capacity wait, so it is never queued for the
local GPU and never retried into a provider. Releasing it takes a changed fact: a subscription connection
becoming eligible, the room's binding becoming valid, or a local endpoint
becoming available.

The screen's reason and the capacity outcome stay separate: the reason says
why the work could not leave; the routing summary says what could have served
it.

### Local endpoints and residual boundaries

A tokenized projection is never sent to an endpoint labelled `local` or
`ollama`. Locality is still decided by provider id, which cannot prove an
on-box destination: a remote URL configured under one of those ids would
otherwise turn a request that used to be refused into a remote dispatch.
Work that cannot leave keeps its existing untokenized local-only path, whose
reliance on provider id is a pre-existing residency gap tracked separately.

Plan calls for a Build normally carry the owner's funding guidance (scope,
investment split and planning window), which the provider adapter appends
after screening. A tokenized projection must carry only what the screen
authorized, so a projected attempt omits that guidance; the investment
snapshot used for telemetry is unchanged.

### Unchanged

- The explicit platform local-only switch, restricted PDP denials, task
  residency requirements and capability floors.
- Local embeddings (`embedding.ts`) never route through this path.
- The private-customer drafting pilot keeps its own binding and restoration
  path; its tokenized payloads now also require a subscription route.

## Acceptance mapping

| ID | Proof |
| --- | --- |
| AC-1 | `apps/web/lib/change-review/subscription-projection-review.e2e.test.ts`: the real review dispatcher, route resolver, screen, contract, V2 pipeline and fallback chain reach a captured CLI adapter; the wire holds allowed text and placeholders only. |
| AC-2 | Same file: missing room, archived room, ownerless room, unbound span outside the covered path and restricted content stay local-only and surface a typed non-dispatched refusal. |
| AC-3 | Same file and `apps/web/lib/routing/tokenized-projection-route.test.ts`: tokenized work never selects or falls back to a direct-API or API-key account; with no subscription route it is held. |
| AC-4 | Held work never reaches `callProvider` and is classified `routing-blocked`, not a capacity wait. |
| AC-5 | Local-only switch, restricted denial and capability floors still exclude (a projected review under the switch is held, never dispatched); tier stays a preference. |
| AC-6 | `embedding.ts` unchanged; its tests pass unmodified. |
| AC-7 | `apps/web/lib/build/plan-on-approval-projection.test.ts`: plan generation passes the Build Workroom's binding through the same helper; the coding path is shown not to use the screened route. |
| AC-8 | After deployment, a matched-window comparison of local-only screen outcomes against the prior baseline, with no causal savings claimed from unmatched traces. |

## Proposed principle

[`capability-preference-never-sets-residency`](../../founder-kernel/wiki/principles/capability-preference-never-sets-residency.md)
is proposed as a draft in the same change. It is not ratified by its author.
