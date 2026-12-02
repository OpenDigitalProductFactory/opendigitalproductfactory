# Environment policy for local Workroom appointments

**Backlog item:** BI-27701D0B

Implements the [platform design](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/5b19d98476bc08b9d6bb34322dc2341c67033889/docs/superpowers/specs/2026-12-01-environment-policy-appointment-design.md).
All phases are internal sequencing for one deliverable. A reader without a
command proof changes no employee outcome. A refiner without policy admission
weakens an existing gate. Admission without pending-request reconciliation
leaves stale approval work. They ship together.

## Entry conditions

- Live prerequisite (backlog AC-0, not a design-spec criterion). This is not permission to activate a policy.
  The organization must have an active, expressly authorized standing ruling at
  an exact published revision. Until then, the resolver keeps the existing
  result. Prove the behavior using synthetic policy and attestation fixtures only.
- Before source edits, reconcile the canonical Workroom and exact path claims,
  read its change-impact contract, and incorporate all required guard and test
  obligations. Reuse the existing regression at the reviewed design commit or
  reproduce it on the admitted baseline. Do not import source in this plan commit.
- This is not BI-7906C73E S2e. Its historical review recovery and the
  BI-685E77B6 egress prerequisite are outside this plan. BI-8D6BA199 supplies
  read visibility, not an enforcement signal or authorization.

## Phase 1 — Prove the local installation and the effect

- Keep the red `apps/web/lib/govern/authority/environment-policy-appointment.test.ts` assertion at the real
  authority gate. Baseline evidence is one approval envelope and the
  `damaging-consequence` reason. No fixture exercises a live installation.
- Red first: table-drive the real escalation conformance walk with absent,
  untrusted, unknown, mismatched and declaration-only attestation, and explicitly
  nonqualifying production. Assert the existing refusal or human gate and no
  policy steering in each case. Pair it with the positive attested development
  and non-production cases so blanket denial cannot make the walk green.
- Green: add `apps/web/lib/federation/local-environment-attestation.ts` (the
  trust-boundary path that raises the effective shape to large). Read the
  already-verified local member certificate using
  `membership-material.ts` and interpret its SAN with
  `readAttestedEnvironmentClass`. Compare to `loadEnvironmentClassResolution`,
  which applies the existing precedence. Prove absent, untrusted, unknown,
  nonqualifying and mismatched attestations deny policy steering. To be explicit,
  this plan never makes production a qualifying class.
- Red first: cover an occupied room, replacement, mirrored/remote room,
  inactive/nonlocal appointee, unproven/extra effects and a throwing refiner
  in the conformance walk. In the command integration test, interleave a
  competing appointment or policy change after proof and before write. Require
  the original gate/refusal and no appointment or access mutation by the loser.
- Green: extend the appointment command owner's planning proof alongside
  `appoint-room-coordinator.ts` and `execute-coordinator-appointment.server.ts`.
  Reuse the command's argument normalization. Read all affected targets and fail
  closed on unresolved Workroom provenance, mirrored work, nonlocal appointee,
  an occupied room, replacement, protected context or extra effects. In
  particular, an existing WorkItem access policy may turn an appointment into an
  additional access change. Prove the authorized scope at the command write,
  including a race with a concurrent appointment or policy change.

## Phase 2 — Bind the approved revision and steer only its exact call

- Keep the standing judgment in the organization's `PerspectiveMaterial`.
  Reuse the published stance revision and captured human intent as provenance.
  A typed applicability marker at the governed standing-publication boundary
  must actually be authorized for this operation. Neither a general stance
  marked standing nor matching prose authorizes this class of tool call.
  Settle the carrier and revocation path in the pending independent design-spec
  review before implementation. That review must identify the server-owned typed
  authorization field, exact revision and revocation reader, or return a finding
  requiring a revised canonical design. The December 1 architecture PASS is not
  the carrier settlement or a substitute for design-spec.
- In `apps/web/lib/gpp/bindings.ts`, declare the one-tool WWWD binding. Connect the server-owned
  admission to the current authority result and permit lineage. Do not add a
  client-supplied policy reference or promote other bindings to enforcement.
  Bind to the actor and normalized call without changing their grants.
- Keep the static `authority` declaration in the appointment tool registration
  (`apps/web/lib/mcp/packs/room-messaging-pack.ts:639`). In
  `apps/web/lib/govern/authority/resolve-coworker-tool-authority.ts`, make the
  proposed narrowing conditional on environment-policy steering consuming the
  same server-owned proof for the exact actor, normalized call, effect,
  installation and current policy revision. No other steering path may consume
  that narrowing. If an earlier steering path wins or the proof does not match,
  evaluate with the static consequence and preserve the existing gate. Do not
  reorder steering to make environment policy win. When its proof is consumed,
  carry the environment-policy reason and exact revision into authority evidence
  and GPP permit lineage from that same proof.
- Red first: add conformance cases for a qualifying policy-bound call with a
  preauthorized room and, separately, a connection delegation on the same call.
  The earlier steering result must retain the static consequence and go to the
  existing damaging-consequence human gate, without claiming policy lineage.
  Pair with the otherwise identical call without competing steering. Only that
  call may use the narrowing, record the policy reason and revision in GPP
  lineage, and mint no additional approval envelope.
- In `escalation-gate.ts`, insert environment policy after standing-ruling.
  Keep the existing proposal, saved always-ask, damaging consequence, data
  sensitivity and Work Case ordering. Add the proposed kernel principle and
  update the corresponding GPP architecture doc. The contributor does not
  ratify doctrine or arm an unattended merge that would do so on their behalf.

## Phase 3 — Reconcile without running old requests

- Before Phase 3 implementation, the independent design-spec outcome must name
  the existing production event consumer and durable delivery path that own
  publication reconciliation, or require a revised canonical design. Do not
  select an ad hoc consumer during implementation.
- Red first: drive synthetic publication twice through the production event
  consumer in a fixture. The initial delivery must withdraw one matching
  pending envelope with one revision receipt. Replay must do nothing.
  Concurrent approval, executing, expired, unrelated and human-gated records
  must remain unchanged, and the appointment handler must never run.
- Green: route the fixture’s publication event through the real GPP binding and resolver,
  not a fixture-specific eligibility stub. At the standing-publication boundary, record work on the existing durable
  delivery path under the exact policy revision. Replays join the same
  reconciliation. Keep durable progress at the owner, not in a client watcher.
- Select unresolved, genuinely pending appointment envelopes for that
  organization. Reconstruct exact server-owned actor, policy and request facts
  and use the same resolver without its execution or approval-writing steps.
  An unresolved fact leaves an envelope alone. Use the existing conditional
  lifecycle transition and record the policy receipt only when that transition
  wins. Never call the appointment handler from reconciliation.
- Pin concurrent approval versus withdrawal, repeated delivery, protected and
  unrelated requests, and revocation in the regression fixtures. Revocation
  restores the existing gate for fresh requests and cannot restart a cancelled
  envelope.

## Verification and rollback

- Pin every AC-3 denial separately in the conformance walk: missing, stale and
  revoked policy, each attestation denial in Phase 1, each effect denial in
  Phase 1, confidential and restricted data, proposal tool and propose boundary,
  explicit always-ask and consequential Work Case. Exercise the write race and
  publication replay in receiving integration tests, with matching gate cases
  for stale proof and ineligible replay candidates.
- Requirement refs: OBJ-STEER, AC-1, AC-2, AC-3, AC-4, AC-5.
- Contract refs: GPP exact one-tool admission, appointment command ownership,
  standing-publication revision, conditional envelope transition.
- Flow refs: fresh admitted appointment, publication reconciliation, next
  request after revocation.
- Verification refs: `apps/web/lib/govern/authority/environment-policy-appointment.test.ts`,
  `apps/web/lib/govern/authority/escalation-gate.conformance.test.ts`, `apps/web/lib/gpp/bindings.test.ts`,
  `apps/web/lib/federation/membership-proof.test.ts`.
  Include the affected GPP binding-enforcement, verdict, handle, concurrent
  replay, emitted bindings, executor enforcement/hardening and stranded-approval
  suites, plus the colocated command and publication tests. Run scoped web
  typecheck, Style Drift Guard, and the exact-head integration and protected PR
  checks. An independent reviewer must read the exact head.
- A missing binding, unverifiable certificate or revoked revision leaves
  today's behavior in force. To back out after activation, revoke policy first
  so new calls take the original path, then revert the source change. Do not
  restore withdrawn requests or replay earlier approvals.

## Backlog coverage

- Decision: atomic
- Parent: BI-27701D0B
- Receipt: pending. Clear these independently before implementation:
  - `CANONICAL_DESIGN_REQUIRED` (design-spec): use the eligible independent
    design-spec route on the exact provider-visible design, with the carrier
    and revocation decision recorded against that revision.
  - `ARTIFACT_AUTHOR_REQUIRED`: establish the server-verified author principal
    for the exact canonical artifact through the governed design author route,
    rather than inferring authorship from Git sign-off or a reviewer receipt.
  - `OBJECTIVE_BASELINE_REQUIRED`: route independent spec-approval against
    that canonical design to mint the governing objective and acceptance baseline.
- After exact-commit review and coordinator release, verify the provider-visible
  plan blob on the canonical Workroom branch. Record atomic coverage against
  the current baseline and Workroom repository, then check the issued receipt
  and retry plan review. Large scope requires baseline-bound coverage and does
  not make the internal steps independently shippable. No coverage receipt or
  implementation admission is claimed here.
- Rationale: Local proof, policy admission and withdrawal are one safe behavior change and do not deliver the accepted outcome separately.
- Dependencies: none outside this change for fixture acceptance. Live adoption requires the organization's own approved standing policy.
- Deliverable: exact environment-policy steering for vacant coordinator appointments.
