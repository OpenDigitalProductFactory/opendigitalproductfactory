---
status: active
---

# Hydrate the pinned local CI source before checkout

BI-94F9B107. Delivery Engine v2, one atomic fix.

## Failure and owner

`scripts/local-ci-runner.mjs` owns the admitted slot and accepted-base
refresh. In a partial store that refresh can bring a commit and its trees
without the blobs. Checkout and merge can then exit 128 before any test.
The child receives the accepted SHA as evidence but uses the moving ref
to check out. Worktree provisioning cannot settle the checkout boundary:
the base can advance while a lane waits for admission.

## Ordered implementation

1. Reproduce in `scripts/local-ci-runner.test.mjs` with real file-transport
   partial stores: a newer accepted blob and, separately, a merge-base-only
   blob absent even though both tips are complete. Run the gate in both
   fixtures without inherited `GIT_NO_LAZY_FETCH`. Verify Git tracing shows
   only the existing base refresh and the runner's top-level explicit fetch.
   On POSIX, capture the exact stdin for the merge-base-only fetch through
   the forwarding Git shim (it scans argv, including global options).
   On all hosts assert remote refs and FETCH_HEAD are unchanged by explicit
   hydration and that no refspec is passed. The normal base refresh moves
   nothing in this fixture, so those checks isolate the hydration fetch.
   Cover offline mode and a populated common root. On a successful fetch
   that leaves an object missing, assert exactly one explicit fetch. Use
   both linked and standalone foreign scratch, preserving their HEAD,
   registered worktree list and sentinel. Keep the candidate, local main
   and unrelated historical objects intact. Run a second online attempt
   in the same fixture after its base advances, proving that owned existing
   scratch can be reused and reset to the new accepted SHA. On POSIX, assert
   the explicit request contains only the newly missing blob.
2. In `scripts/local-ci-runner.mjs`, after accepted-base resolution and
   before scratch mutations, check that existing scratch and the candidate
   have the same canonicalized Git common directory. Foreign or unverified
   ownership refuses without touching that workspace. Discover missing IDs
   with `git rev-list --objects --no-walk --missing=print` over the pinned
   accepted commit, candidate, all their merge bases from
   `git merge-base --all`, and existing scratch HEAD if reset would read
   it. No history walk or lazy fetch. Initialize new scratch at the pinned
   accepted SHA rather than the common root checkout's HEAD. Reset existing
   owned scratch to that run's accepted SHA after the same checks. Preserve
   full-store and unpinned direct-call behavior.
3. On the existing online path for an independent lane store, explicitly
   request only the discovered IDs on stdin from its own admitted remote.
   Do not update refs, fetch unrelated history, broaden an offline run,
   or hydrate through a shared primary checkout. Same-store scratch is
   necessary, not enough: a populated common root is not an independent
   no-checkout lane store. Destination and Git object-store routing must
   remain the candidate's own store. Re-enumerate before any checkout.
   Report persistent missing IDs with exit 12 and foreign scratch with exit
   13. Offline or failed source fetch stays transient exit 8. A missing
   tree can hide descendant IDs until restored. This slice assumes blob:none
   supplies the trees, so there is one exact batch and one re-list, not recursive
   hydration for deeper filters. Refuse with the remaining known IDs if that
   assumption does not hold. Metadata records the pinned identities and full
   sorted missing-ID list with no execution verdict. Bound public status and
   evidence to the count and first ten IDs, with the local metadata locator
   for the complete list; do not send the unbounded list to the portal.
4. In `scripts/lib/sandbox-freshness.mjs`, give the two permanent exits
   distinct remedy text and retain the existing portal-compatible blocked
   status. In `scripts/gate-worktree.mjs`, treat them as source preflight
   refusals requiring no product checkpoint, preserve their childExitCode
   and return it before the generic blocked-status exit 5 branch. Do not
   weaken the independent child-ownership and cleanup checks. Prove the
   wrapper through its actual lease fixture in
   `scripts/gate-worktree-lease.test.mjs`: emit source facts without repair
   wording and require the right remedy in the state failureReason and
   receipt summary. Use eleven IDs to require the count, exact first ten,
   local metadata locator and absence of ID eleven from both surfaces.
   In `scripts/lib/pregate-status.mjs`
   use the exit-9 precedent keyed on childExitCode: rerun false and a
   lane-store repair for exit 12 or `DPF_WORKTREE_BASE` for exit 13. In
   `scripts/lib/gate-exit-classification.mjs`, register 12/13 in GATE_EXIT
   and classify both as no product verdict, no retry. Extend the same
   contract to `scripts/local-ci-durable-wait-resumer.mjs`. Exercise both
   resumer decisions, status rendering and noncollision in
   `scripts/lib/durable-wait-resumer.test.mjs`.
5. In `scripts/local-integration-ci.mjs` and
   `scripts/lib/local-integration-ci.mjs`, carry the accepted SHA through
   checkout, evidence planning, Vitest selection and changed-file coverage.
   Keep the readable base ref in evidence and merge-conflict output. Lock the
   invariant in `scripts/lib/local-integration-ci.test.mjs`, including the
   real CLI with a moved origin/main, the traced coverage diff, and readable
   refs in both the payload and the conflict. Disable lazy
   fetching in the integration child and retain named source infrastructure
   classification if Git reports an unexpected missing object before grading.
6. Update `docs/testing/pre-pr-gate.md` with both remedies, the private-store
   boundary and the Git 2.44 floor for `GIT_NO_LAZY_FETCH` enforcement. Retire
   speculative source checkout, unintended hydration and drift to the moving
   ref. Run both script import guards and the governed exact-head gate
   using Node 24.22.1, a fresh host-pressure sample and the CI slot lock.

## Coverage

The single deliverable maps to BI-94F9B107. Its requirement is a complete
accepted checkout or an early source-only refusal with exact repair guidance.
Its flow is lease admission, accepted-base resolution, checked lane-store
hydration, pinned checkout and merge. Its contract is the local CI runner
section of the pre-PR gate. Verification is the four regression files and
exact-head pregate. Hydration, the SHA pin and the stopped infrastructure
outcome are not independent deliverables: grading another tree or retrying an
unchanged refusal would leave this gate defect unresolved.
