---
status: draft
---

# Pregate exact queue waiter and terminal status

Implementation owner and scope baseline: BI-9828DDCE (EP-CLIENT-CONFIG).
Base: e5d13a17d6f43d79f731ae029360ff61ea17293d.
This fix absorbs the terminal-reconciliation scope of BI-FECFD754.

## Research

On this base, `scripts/lib/local-queue-observer.mjs:325` accepts the
presence of any live registry record matching branch and SHA. The queued
handoff in `scripts/gate-worktree.mjs` uses that predicate to report
`waiter-already-alive` and skip the resumer. The pregate status reader also
uses a branch-and-SHA-wide lookup. In the observed incident, the gate lease
expired without first admission while the distinct DEV preview waited.

An isolated Node probe of the exact base observer module exited 1.
A live synthetic preview lease and a live synthetic different gate lease
both returned alive for the requested gate lease. The same-lease live and
dead-PID controls returned alive and not alive respectively. No pool or
network participated in the probe, ruling out slot contention as the cause
of the false positive. This is predicate-level red evidence, not a full
launcher or status run. Green remains unrun.

## Ordered implementation and verification

1. Add a fixture regression around the real queued resumer decision with
   a live DEV observer at the same branch and SHA. Verify both consumer
   directions, same-kind different lease, exact duplicate, self-exclusion,
   stale PID, and missing identity. Use temporary registries and injected
   spawn and liveness probes, without a real claim or detached worker.
   Include a live foreground observer registered before claim stamping.
   Missing or unstamped lease identity is unbound, not evidence that the
   PID is dead and not proof of liveness for any particular lease. Before
   changing status selection, add two failing fixtures for the same
   proven current-HEAD terminal result: an older-SHA STALE sibling in
   either slot order, and a single queued slot with prior-run
   metadata.candidateSha. Both must assert the exact task and reason,
   INCONCLUSIVE with gateStatus expired, and zero gate launches or sleeps.
2. Carry consumer kind and exact lease ID in the existing observer record
   through foreground gate, detached resumer and DEV producers. Keep the
   exclusive create for initial registration. At claim stamping and on
   verified pin advance, use an ownership-checked in-place replacement
   of the same registry path, atomically replacing the file while retaining
   the observer token, PID, process start time and owner. Never change
   another observer's record. The host-resource runner also spawns the
   shared resumer into this registry without a lease pin. Its record stays
   unbound and cannot satisfy any gate lease. Before probing PID, match
   branch, full SHA, kind and lease. Keep existing cancellation and cleanup responsibilities.
   Read waiter liveness per exact queued slot, not once for the revision.
3. Extend the shared exact-row reader in
   `scripts/lib/host-reservation-observation.mjs` with a local-CI gate
   observer (`observeGateReservation`). It must validate the gate binding
   for environmentKey `local-integration-ci` and accept the gate claim's
   exact slot target from `scripts/lib/local-ci-slot-manifest.mjs`: URL
   equals the manifest's portal URL and the ordered ports equal
   [manifest.portal.port, manifest.postgres.hostPort]. Reject preview
   :3001, host-heavy bindings, and other targets. Keep the existing
   observer entry points unchanged. At queued-state write, save a
   versioned binding from the accepted claim, not reconstructed from the
   current shell: leaseId, claimKey, environmentKey, ownerProvider,
   ownerSessionId, worktreePath, branchName, URL (`url`), ordered `ports`,
   and linked TaskRun ID. Bind it to the slot's existing branch and full
   SHA. Compare the exact returned url and ports against the saved target.
   Queued-state revival preserves the binding only for an unchanged
   leaseId. A replacement clears it until fresh verified claim evidence
   supplies a new binding.
   Use the governed `list_nonprod_environment_leases({ leaseId })` exact
   read and compare every saved lease binding field. Extend the gate
   observation to carry the exact lease status and admission history,
   and validate the linked durable TaskRun by its exact saved ID and
   lease binding via governed readback. A task marked completed alone
   is not a gate pass or proof of no admission.

   For terminal-unrun require lease status exactly expired, activeKey
   null, known versioned admission history, and an explicit
   `firstAdmittedAt === null` on the exact server lease row
   (`apps/web/lib/nonprod/lease-queries.ts`), plus the linked terminal
   wait evidence (`environment-lease-expiry-wait.test.ts`). Requeue can
   clear admittedAt while preserving firstAdmittedAt
   (`environment-lease-admission-history.postgres.test.ts`), and
   reservationState settled includes release and cancellation. Missing,
   denied, stale, mismatched or legacy-unproven reads leave terminal
   state unproven.

   Reconcile read-only per exact queued slot in the pregate status
   collection path shared by text, JSON and gate:wait. Keep
   collectSlotVerdicts synchronous for pregate callers. Do asynchronous
   readback in status collection and feed the resulting bound evidence
   into synchronous classification and selection. Update the status
   collector's header comment to describe that boundary.

   For a current-HEAD queued record with proven terminal evidence,
   apply the terminal projection before prior-run metadata candidateSha
   mismatch can classify it as STALE. Never override a mismatched slot
   record's own branch/SHA or a current product verdict. Emit an
   `INCONCLUSIVE` verdict with projected `gateStatus: "expired"` for
   the terminal-unrun attempt, retaining its exact source binding. Do
   not copy the persisted `queued` status into the final JSON. This
   keeps the projection outside gate:wait's active set of queued,
   admitted and running even when the current SHA matches. Explicitly
   suppress applyLiveGate's queued overlay for that terminal attempt,
   including its branch/SHA-only live-marker fallback. Preserve a
   separately proven current attempt on a different exact lease and any
   valid product verdict.

   Make slot selection current-source-aware before generic verdict
   ranking: current-HEAD PASS/PENDING/FAIL or a proven active current
   attempt takes precedence over current terminal-unrun, which in turn
   takes precedence over an older-SHA STALE sibling. For same-source
   INCONCLUSIVE slots, correct the tie-break so a proven admitted or
   running sibling outranks an incumbent queued or expired attempt in
   either slot order. Unproven queued or active-looking records do not
   displace proven terminal evidence. Print the task and reason. For an
   expired current claim, gate:wait says it ended unadmitted and directs
   the caller to review the linked task before an explicitly new attempt,
   not to resume the expired claim. Do not mutate
   leases or local verdict files or file a replacement claim.
4. Exercise both the cross-kind fixture and the BI-FECFD754 no-live-waiter
   fixture against that one path. Start with a persisted queued slot
   and stale live marker. Assert the slot stays queued on disk, JSON
   projects INCONCLUSIVE with gateStatus expired for the current SHA,
   and gate:wait stops before sleeping or launching pregate and gives
   the explicit recovery route without a
   replacement claim. Cover active, unreadable, mismatched, and
   previously admitted outcomes as non-terminal-unrun controls. Run
   affected script suites and the governed pregate with process-local
   core.abbrev=12 before requesting review of the source commit.

## BI-FECFD754 disposition

Covered: read the existing durable claim by its exact lease, reconcile a
server-expired unadmitted claim with no live waiter, stop gate:wait from
watching it as queued, and tell the caller the supported recovery route
without implying the expiry is still in the future. The supported
alternative is an explicit next action, not an automatic new claim.
The separate non-terminal launch refusal and gate owner environment
requirements stay open under BI-FECFD754. No change to fair queue policy
or admitted-but-unbound orphan handling belongs in this fix.
