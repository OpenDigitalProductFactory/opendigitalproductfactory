---
status: active
---

# Tokenized coworker routing repair

Owner: BI-7903B3E2 / WC-6D8EAB3F.
Design: `docs/superpowers/specs/2026-11-29-tokenized-cloud-routing.md`,
commit c04f0db2bec07b8736dfdbc4b763aab19280a014,
baseline baseline-7a437306-00b4-4b9c-9292-e400b296c08b.
Plan admission: IRD-8142EC5EA5A7. Implementation remains gated.

For agentic workers: execute this plan one independently reviewable backlog item
at a time — one BI, one branch, one PR. Use dpf-tdd for red-green implementation,
dpf-local-merge-ci-before-push plus the completion gate below before any success
claim, and dpf-pr-with-dco for handoff.

## Approved customer-case entry

The owner selected the signed-in customer's private case for the pilot. This
supersedes the workforce conversation entry described below. OBJ-1, AC-1,
AC-3, AC-4 and AC-5 retain their prior obligations. For AC-2, use the private
customer case detail, its authenticated customer session, its account-visible
work item and its current assigned active coworker. The client supplies only
a case selector. Resolve the contact from the session and require the contact
and account to remain active and canonical. The customer cannot nominate a
different recipient or coworker. Re-read the session, case ownership, assignment
and contact access after dispatch before returning the buffered draft. Keep
the draft private to the current response. Test revoked and foreign case,
contact, account and coworker at entry and on return. No new standing grants.

## Single-contact lookup amendment

The owner approved a read-only single-contact lookup on the private coworker
draft in the workroom decision record. This amendment
extends the previously existing-retrieval-only assumption in phase 2. It
preserves OBJ-1 and AC-1 through AC-5 and requires independent review.

Resolve the acting human and assigned coworker from the foreground invocation.
Treat the selected contact ID as a selector. Verify access to that exact
contact with existing permissions before reading its protected field. Pass a
dedicated server-produced message containing that field into screening. Bind
only its exact path to the verified contact and actor. Discard the binding if
compaction or message reconstruction loses provenance. Unrelated text, other
contacts and follow-up messages acquire no authority from this lookup.

Use the existing token vault and dispatch checks. Buffer the reply and verify
the current recipient, coworker, contact access and policy versions before
restoration for private display or storage. Refuse restoration on revocation,
subject mismatch, stale policy, failed dispatch or missing map. Never perform
tool side effects on restored text in this pilot.

Verify the synthetic positive, unauthorized lookup, changed recipient,
revocation, mixed unbound data and restricted control at the adapter boundary.
Record the actual running release, provider and screening/restoration outcomes
independently on Windows DEV and the operator production installation under each local installation's
governed procedure. Keep synthetic values and token maps out of evidence.

## Backlog coverage

Parent BI-7903B3E2. Proposed atomic pilot delivery; coverage receipt pending.
The phases below are internal sequencing of the single approved coworker pilot.
Classifier precision alone does not satisfy the requested tokenized workflow;
input binding without authorized output restoration is incomplete, and output
restoration without current input provenance is unsafe. No phase is being
published as an independent delivered outcome. If a classifier-only release is
needed, obtain a separate existing-carrier mapping before shipping that split.
Do not reopen completed BI-67CAF494, BI-12CD3010 or BI-40EF7C44 merely to reuse
their identities. Preserve their invariants and evidence. BI-F9E1A9CB remains
outside this pilot's source-code masking scope.

## Traceability

- Requirement OBJ-1: avoid domain-vocabulary local routing and preserve protected
  value egress and recipient authorization.
- Requirements AC-1, AC-2, AC-3, AC-4, AC-5 are the unchanged approved design rows.
- Contract ROUTING-PDP-PEP: createRoutedInferenceScreen, maskForContext and the
  existing four routing constraints; only the returned payload reaches adapter.
- Contract RESPONSE-PEP: rehydrateResponse with fresh effective authorization,
  subject access and decision versions; no raw values in telemetry.
- Flow COWORKER-DRAFT: authenticated private coworker invocation -> authorized
  subject retrieval -> exact message-path bindings -> transform and re-screen ->
  provider -> fresh response PEP -> authorized reply/history.
- Verification ROUTING-CONFORMANCE: narrow classifier and protected mixed cases.
- Verification RESTORATION-CONFORMANCE: actual seam tests and denial matrix.
- Verification WINDOWS-ACCEPTANCE: canonical release and synthetic live adapter
  evidence, no inference from a source pass or idle GPU sample.

## Phase 1: Precision without policy demotion (AC-1)

Claim classifier and affected tests before editing, refresh gate:context and
consume every returned testImpact, docsImpact and guardObligation. Existing
claims cover the synthetic reproduction file, design and this plan only.

Files: `apps/web/lib/inference/data-screening/classify-payload.ts`, its tests,
`routed-screening.test.ts`, `screen-inference-payload.test.ts`, and
`tokenized-cloud-routing.test.ts` in the same directory. Inspect shared masking
residency evidence before extending the exact path claims.

Keep structured fields, real/possessive facts, explicit floors and mixed content
protected. Narrow generic schema/workflow/template vocabulary at the evidence
level; never permit an entire message merely because it says synthetic/template.
Retain all occurrences so a benign phrase cannot hide a protected later span.
Reconcile existing expectations explicitly. Run affected screening suites,
including published-source and vertical-policy tests. The three reproduced
ordinary cases must pass while concrete/possessive and mixed cases remain held.

## Phase 2: Bind one authenticated private workflow (AC-2, AC-3)

Use existing `apps/web/lib/actions/agent-coworker.ts` entry and
`apps/web/lib/tak/agentic-loop.ts` routeAndCall calls. Resolve current actor via
`apps/web/lib/identity/load-effective-auth-context.ts`, not request text or a
system-actor fallback. Find the existing authorized account/contact retrieval
result's server provenance and preserve its subject and exact message paths into
route options. If no trustworthy provenance exists at that seam, fail closed and
record the precise integration gap; do not infer subjects from model tool args,
email text or unrestricted route context.

Keep the typed optional route binding in
`apps/web/lib/inference/routed-inference-options.ts`. Reuse
`data-screening/routed-screening.ts`, `govern/data/rehydration-token-vault.ts`
and `govern/data/response-rehydration.ts`; introduce no second vault or PEP.
Before rendering or persisting a reply, reload authorization and policy versions.
Buffer protected output; no partial protected streaming. Follow-up messages are
screened anew. Failed providers, missing context/handle and revoked access never
restore. Bind tests to a mocked adapter capturing its actual submitted payload,
not merely a helper's return value. Keep a synthetic fixture only.

## Phase 3: Bounded explanations (AC-4)

In routed-screening and the existing receipt types, distinguish no obligation,
no transform, missing binding, unsupported coverage and materiality refusal.
Use closed reason codes only: no raw text, token map or handle in telemetry.
Test each branch and confirm that explanations do not change eligibility.
Update affected user-guide docs identified by gate:context in the same change.

## Phase 4: Verification and governed delivery (AC-3, AC-5)

Run source suites for classifier, screen, mask, vault, response PEP and modified
coworker integration plus web typecheck. Include wrong recipient/coworker,
expired/altered token, revoked authority, wrong subject, policy drift, mixed
sensitive content, failed provider and follow-up history cases. Canary assertions
must cover adapter payload, logs, receipts and denied output.

Use shared governed runtime for runtime-bound checks; do not build a live image
in this worktree. Run exact-tree merged-code gates and protected PR delivery via
pnpm land. Reuse valid evidence only for its exact scope. Advance the canonical
install via request_self_upgrade and verify its byte identity. Windows synthetic
acceptance must join route, transform, provider payload and authorized restore
results, plus deliberate local-only cases. Confirm the target's current class,
authority and runtime lease first; an unattested peer is not a target to mutate.
No new spend, policy access or original task replay is authorized by this plan.

## Risks and rollback

False negatives risk egress; keep negative tests and all four policy constraints.
Binding drift risks disclosure; use fresh server authorization at output.
Compaction can invalidate paths; rebuild bindings from preserved server
provenance or keep the message local. Tokenized output can break tool arguments;
apply the same response authorization before any tool side effect and otherwise
deny the protected workflow. Roll back through a protected revert and canonical
upgrade; missing binding falls back to the existing restricted behavior. Do not
relax policy as a rollback. No database migration is planned.

## Completion

Source, reviews, required checks, protected merge, canonical Windows pilot and
DPF objective reconciliation must all be recorded before calling this fixed.
The old UNKNOWN operation histories remain separate. A failed or unrun check is
not a pass, and an available Codex account is not itself an egress permit.
