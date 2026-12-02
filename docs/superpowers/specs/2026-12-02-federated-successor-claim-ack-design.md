# BI-5FCE640E — Federated successor claim acknowledgment

## How we'll know
A two-install test reproduces the refusal before release acknowledgment, reports pending release without transferring authority, then refreshes the successor projection after acknowledgment, including an exact same-branch reclaim. A genuinely live holder, unknown acknowledgment and newer claim generation remain protected.

Follow-up to BI-8E1486FA and related prevention BI-94F9B107. PR #7313 only changes local Workroom overseer settlement. This is one federated successor-claim slice, not a redo of local cleanup or gate object hydration.

1. Surface authoritative home release acknowledgment in bounded room readback. The observation establishes a projection gap, not a failed release. Reuse BI-7A2B65C4 for the separate release-before-renewal ordering and consume its acknowledgment rather than duplicating its producer.
2. On acknowledged home release, refresh or clear the stale `refused` projection. If same-branch admission can bypass the home read while its last decision is `refused`, reconcile that decision on the shortcut.
3. Distinguish an in-flight predecessor release from a genuinely live conflicting holder. The observed successor refusal preceded home acknowledgment.

Keep the existing home authority, exact release generation and no-force boundary. No new release loop, authority store or unrelated changes.

## Ordered fix design

Implementation owner: BI-5FCE640E, in one atomic change. The corrected scope is stale successor claim reporting, not simultaneous home grants.

1. In `apps/web/lib/federation/work-claim-exchange.ts`, correlate the successor's refusal with the exact predecessor release and reuse the existing home acknowledgment and claim-generation fencing. Report a known in-flight release as pending without giving the successor authority. Missing, unconfirmed, mismatched or stale evidence never clears a refusal or overrides a newer generation. BI-7A2B65C4 retains release-before-renewal ordering.
2. In `apps/web/lib/work-capsules/twin-claim-gate.ts` and `claim-backlog-item-handler.ts`, make exact same-branch reclaim consume the federation projection when its latest refusal is stale. Refresh or clear that projection after the exact acknowledgment. A local success is not a home grant. No new store, force path, or release loop.
3. Expose only the minimal release acknowledgment facet through content-authorized, bounded Workroom readback. Do not expose raw workspace state or expand the activity cursor or payload. Verify denied requests cannot read the facet.
4. Turn the two existing regression failures green. Verify a genuine live holder is still refused, unknown acknowledgment fails closed, a stale acknowledgment cannot override a newer generation, and no force is needed or granted. Keep the 50 neighbouring tests green. Run scoped web typechecks. For any added import, run `apps/web/lib/verify/dockerfile-build-context.guard.test.ts` and `node scripts/check-fixture-copied-script-imports.mjs`.

The phases are not independently shippable: state, reclaim and bounded readback must agree while home remains the sole authority. Roll back the source change as a unit if the projection or readback cannot preserve that boundary. No production runtime intervention is authorized.

## Implementation plan

The implementation parent is **BI-5FCE640E**. It owns the atomic delivery scope
in the existing delivery Workroom. BI-7A2B65C4 owns release-before-renewal
ordering and the exact-generation acknowledgment supplied to this fix. A local
archive, elapsed time, or an inactive mirror without that acknowledgment does
not prove release. Do not change the producer in this slice.

- **Source to preserve:** The existing ordered design and two-install Red
  fixture on the implementation Workroom's private topic branch.
- **Main observed on 2026-12-02:** `e5d13a17d6f43d79f731ae029360ff61ea17293d`.
  The claim exchange, same-branch gate, claim handler, and bounded activity
  reader have the same blobs as the inherited base. After coverage and
  implementation admission, confirm the latest main again. Rebuild the same
  topic branch on that exact main using the inherited regression and this
  ordered design. Keep the existing rescue ref. Do not use an ancestry-based
  rebase across the shallow boundary or change the root checkout.

### 1. Prove the contract and rerun Red

Claim exact edit paths and consume the resulting change impact contract before
editing runtime code. Include discovered test impacts and guard obligations.
The inherited contract lists the two existing paths only, with a new-test
module size limit and doc-index/doc-impact artifacts. It does not clear the
future runtime paths.

Confirm BI-7A2B65C4's exact-generation acknowledgment contract on an immutable
producer revision. If it is not present in the implementation base, keep the
consumer held. Do not supply a guessed generation, infer release from mirror
absence, or introduce a second producer. Run
`apps/web/lib/work-capsules/federated-successor-claim.regression.test.ts`
on the rebuilt base and verify the two expected behavioral failures before
making the runtime change. Extend the fixture for stale and unknown
acknowledgment, and for allowed and denied bounded readback. A missing
dependency or harness failure is not Red.

### 2. Reconcile the successor claim projection

In `apps/web/lib/federation/work-claim-exchange.ts`, correlate the refused
holder with the predecessor's exact release and authoritative response. A known
in-flight release changes the explanation only. Unknown, mismatched or stale
release evidence preserves the refusal, including when a newer generation
holds at home. Use the existing delivery and Workroom projection, with no new
authority store, lease loop, or force path.

In `apps/web/lib/work-capsules/twin-claim-gate.ts` and
`apps/web/lib/work-capsules/claim-backlog-item-handler.ts`, check the exact
existing room on same-branch reclaim if it has a predecessor refusal. When the
matching acknowledgment is current, refresh the projection and use the existing
home claim path. Local admission stays unconfirmed until the home grants it.
Check both the unchanged live-holder refusal and independent home readback.

### 3. Expose and verify bounded readback

Use the content-admitted bounded reader at
`apps/web/lib/work-capsules/bounded-activity-read.server.ts` and its
`bounded-activity-read.ts` result contract. Project only the acknowledgment
facet needed to distinguish pending, acknowledged and unknown release. Keep the
existing authorization, payload boundary and cursor rules. Exercise denied
access and unchanged paging.

Run the regression and the neighboring `work-claim-exchange`,
`work-claim-delivery`, `twin-claim-gate`, `claim-backlog-item-handler` and
`bounded-activity-read` test suites. Run web source and test typechecks. Run
`apps/web/lib/verify/dockerfile-build-context.guard.test.ts` and
`node scripts/check-fixture-copied-script-imports.mjs` for any added import.
Resolve refreshed docs impact and check derived artifacts before handoff.
Report the Red and Green counts, exact base and clean DCO-signed tip for
independent cross-family review. Do not land from this workroom. Revert all
runtime phases together if the projection cannot preserve home authority.

## Backlog coverage

Decision: atomic. BI-5FCE640E owns the release-aware successor projection as one
delivery. Projection, reclaim and bounded readback are internal phases and
must agree before any of them ships. BI-7A2B65C4 is the upstream dependency,
not a second deliverable in this plan.

| Traceability lane | Reference |
| --- | --- |
| Requirement | REQ-BI-5FCE640E-SUCCESSOR |
| Contract | CONTRACT-HOME-EXACT-RELEASE |
| Flow | FLOW-REFUSAL-RELEASE-RECLAIM |
| Verification | AC-BI-5FCE640E-TWO-INSTALL |
