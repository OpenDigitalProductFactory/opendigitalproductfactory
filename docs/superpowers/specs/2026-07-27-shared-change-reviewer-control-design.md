---
title: Shared Change Reviewer Control
status: binding
date: 2026-07-27
owner: platform
reviewed_by: codex-desktop
backlog:
  - BI-67E23B70
  - BI-DED7D653
  - BI-1B83AA84
  - BI-877EEA34
  - BI-BD3F687C
relates:
  - docs/superpowers/specs/2026-05-30-development-process-spine-design.md
  - docs/superpowers/specs/2026-06-05-unified-delivery-surfaces-execution-alignment-design.md
  - docs/superpowers/specs/2026-06-19-unified-build-studio-tracking-all-surfaces-design.md
  - docs/superpowers/specs/2026-07-12-verified-finding-review-design.md
---

# Shared Change Reviewer Control

## Decision

DPF will use one native, surface-neutral semantic change-review control before
software is first published. Build Studio, Codex, Claude, Grok, Antigravity,
and future delivery surfaces will produce the same review envelope, receive the
same review result, and record the same fresh evidence receipt.

The independent reviewer is the governed `change-reviewer` coworker. It is
read-only: it can inspect source, code graph, architecture, plans, backlog
context, and the registry, but cannot edit code, advance builds, publish
releases, or waive findings.

Its canonical persona is `prompts/specialist/change-reviewer.prompt.md`. The
persona must mirror the registry's identity, delegates, value stream, HITL
tier, and read-only grant envelope; the coworker-persona audit is the blocking
conformance control for that contract.

GitHub review remains an independent post-publication oracle. It is not
replaced by this control.

Kernel decision `DI-ACD01178FC30` recommended this shared native control with
high confidence over procedural guidance, full deliberation on every change,
or a vendor-local reviewer.

## Problem

The process spine already converges work tracking, evidence, handoff, tests,
merged-code verification, DCO, and PR health across delivery surfaces.
Semantic review does not have equivalent timing:

- Build Studio runs semantic task reviews through
  `apps/web/lib/integrate/build-reviewers.ts`.
- External delivery flows run deterministic gates, then publish the branch.
- `apps/web/lib/deliberation/external-review-activation.ts` contains a pure
  activation policy but no production caller.
- Critical-finding verification exists in
  `apps/web/lib/build/verified-finding-review.ts`, but is opt-in and scoped to
  plan review.
- `scripts/pr-readiness.mjs` validates an already-pushed branch and therefore
  cannot be the before-first-publication semantic control.

The result is avoidable push/PR churn: GitHub is often the first independent
semantic reviewer.

## Existing substrate

This design extends existing models and contracts:

| Need | Canonical substrate |
|---|---|
| Semantic review prompt/result | `apps/web/lib/integrate/build-reviewers.ts` |
| Risk-aware activation | `apps/web/lib/deliberation/external-review-activation.ts` |
| Critical-finding verification | `apps/web/lib/build/verified-finding-review.ts` |
| Cross-surface evidence | `ExternalEvidenceRecord` |
| Human-legible timeline | `WorkCapsuleActivity` |
| Build Studio review transition | Build orchestrator/reviewer branches |
| External deterministic gate | `pnpm pregate` |
| Final pushed-branch readiness | `pnpm pr:ready` |

No new finding-shaped Prisma model is allowed. The review result is an
evidence payload, and its summary is projected onto the existing Work Capsule
timeline.

## Contract

### Change review envelope

The stable input carries:

- Work Capsule id and author principal/surface;
- base commit and head commit/tree identity;
- deterministic diff digest;
- changed files and summarized diff;
- risk/sensitivity classification;
- acceptance criteria and relevant plan/spec references;
- executed test evidence;
- code-graph context and related-test context;
- review policy version.

The authoritative external review runs against a committed local tree. An
optional uncommitted advisory may run earlier, but it cannot produce a fresh
publication receipt because its input is not immutable.

### Review result

The result preserves the existing Build Studio review semantics:

- verdict;
- summary;
- findings with severity, file/location, evidence, and remediation;
- specialist-routing requests;
- independent-verification verdicts for critical findings;
- reviewer identity/model/policy versions;
- duration and usage metadata.

### Review receipt

The receipt is recorded through existing Work Capsule evidence/activity and is
fresh only when all of these still match:

- capsule id;
- base commit;
- head commit/tree;
- diff digest;
- policy version;
- reviewer contract version;
- required specialist set.

A material code change, rebase, policy change, reviewer-contract change, or
specialist-policy change makes the receipt stale.

## Activation policy

- Documentation-only and mechanically low-risk changes may receive an evidenced
  policy auto-pass.
- Normal runtime code requires one independent Change Reviewer pass.
- High-risk architecture, migration, authentication, authorization, security,
  deployment, or workflow changes require Change Reviewer plus relevant
  specialists/deliberation.
- Review/fix/re-review automation is bounded to two loops. Remaining blocking
  findings require explicit disposition rather than an infinite model loop.

The existing `decideExternalReviewActivation` policy becomes the shared
starting point; it is not copied into each client.

## Surface flows

### External delivery surfaces

1. Create a stable local commit.
2. Invoke the shared review operation.
3. Fix or disposition findings.
4. Re-review after material changes.
5. Record a fresh Work Capsule receipt.
6. Run `pregate`.
7. Publish the branch and run `pr:ready`.
8. Open the regular ready-for-review PR.

The git hook never invokes a model. It only validates the local receipt or a
versioned policy exemption, so the hook remains fast and deterministic.

### Build Studio

Build Studio may retain task-level reviews, but the assembled change must pass
the same shared contract before verification/promotion. Its result is recorded
with the same evidence shape, so governance approves evidence rather than the
surface that produced it.

## Outcome learning

The control will compare:

- findings fixed before first publication;
- findings uniquely discovered by GitHub or CI;
- false positives and downgraded critical findings;
- corrective pushes per PR;
- time to first useful signal;
- review cost per accepted finding.

Shadow-mode evidence calibrates enforcement thresholds. Guessed precision
thresholds are not a substitute for measured performance.

## Refactoring allocation

Approximately 20 percent of delivery capacity is reserved for consolidation:

- extract shared review types/prompt parsing from Build Studio-specific code;
- wire the existing activation policy rather than create another policy;
- generalize verified-finding review rather than create a code-only verifier;
- keep `pregate`, semantic review, and `pr:ready` as honestly named, distinct
  lifecycle stages;
- reuse Work Capsule evidence/activity rather than create a review table.
- make coworker seeding preserve the live lifecycle stage so a definition
  deploy cannot bypass certification or undo an explicit promotion.

## UX

The default operator view remains quiet:

- Review complete;
- issues fixed or dispositioned;
- ready to publish.

Engineer detail may reveal findings, evidence, reviewer identity, freshness
keys, specialists, and costs. No separate dashboard is required for the first
slice; the Work Capsule/Build timeline is the canonical surface.

### UX fit decision

- Decision: fits with guardrails.
- Owning area and route family: Build Studio, using the existing
  `/build/work` Work Capsule control/timeline surface.
- Primary persona: contributor or platform operator deciding whether a change
  is ready to publish.
- Navigation: no global, section, or local navigation is added.
- Persona boundary: `/build` remains owned by the authoring Software Engineer;
  the more-specific `/build/work` route is owned by the independent Change
  Reviewer.
- Reuse: existing Work Capsule timeline and portal context; no new dashboard,
  tab, card family, or reporting component.
- Source truth: Work Capsule activity/evidence and the immutable change-review
  receipt.
- Empty/failure behavior: the coworker states which evidence is missing or
  stale and names the next recovery action; it does not fabricate a verdict.
- AI boundary: review actions use the existing coworker launcher/confirmation
  behavior.
- Evidence before merge: route resolution tests, sensitivity agreement,
  lifecycle conformance, and browser verification of `/build` versus
  `/build/work`.

## Rollout

1. Establish and define the Change Reviewer coworker.
2. Land the shared contract and receipt in non-blocking shadow mode.
3. Wire external and Build Studio transitions.
4. Calibrate precision and specialist policy from real outcomes.
5. Enforce receipt freshness for applicable runtime changes.
6. Promote the coworker only after behavioral certification passes.

### Enforcement and learning contract

- `pass` and `fail` are completed semantic decisions; `inconclusive` is an
  execution classification for capacity, transport, or protocol failure.
- Inconclusive reviews may pause publication in enforce mode because fresh
  evidence is absent, but they never create a critical semantic finding and are
  excluded from quality-rate denominators.
- The pre-push control reads an exact-tree git-dir sidecar minted from the
  durable receipt. It performs no model, portal, database, or network call.
- Explicit exemptions carry the policy version, capsule/diff identity, evidence
  id, reason, and expiry.
- GitHub/CI correlation reuses `ExternalEvidenceRecord` and Work Capsule
  activity with operation type `semantic-change-review.outcome`; no review table
  or dashboard is introduced.

## Amendment: evidenced failure analysis and recovery readiness

Status: proposed on 2026-09-06; implementation and independent approval pending.
This section supersedes the earlier documentation auto-pass and shadow rollout
for failure-analysis readiness. It extends the same review/evidence contract.

### Objectives and acceptance

**OBJ-FAILURE-001:** Prevent avoidable failures by analysing business consequences
during design and refreshing the analysis against the delivered change.

**OBJ-FAILURE-002:** Require independently challenged, current verification and
accountable disposition before PR publication or promotion on every surface.

**OBJ-FAILURE-003:** Recover review execution without false passes, false code
findings, duplicate execution, or technical approval requests to business owners.

**OBJ-FAILURE-004:** Learn from escaped failures through existing outcome evidence.

| Acceptance criterion | Objective links | Observable result |
| --- | --- | --- |
| AC-FAILURE-001 | OBJ-FAILURE-001 | Every change, including docs/config/process/tests, identifies workflows, affected people, invariants, authority/data boundaries, and a versioned design analysis; a final-diff refresh identifies eliminated opportunities and remaining failures. |
| AC-FAILURE-002 | OBJ-FAILURE-001, OBJ-FAILURE-002 | Each credible failure names trigger/assumption, business/user effect, severity/exposure, prevention or elimination, containment, detection, recovery/compensation, evidence and accountable remaining-risk disposition. |
| AC-FAILURE-003 | OBJ-FAILURE-002 | Empty checkboxes, blanket zero-risk assurances, plausible narratives without verified material evidence, unknown dispositions and stale receipts cannot satisfy server delivery or authoritative PR/merge readiness. |
| AC-FAILURE-004 | OBJ-FAILURE-002 | Evidence resolves in the current Workroom and repository against the final immutable change and current policy; expected and observed results are recorded, and unrun checks remain unverified. |
| AC-FAILURE-005 | OBJ-FAILURE-001, OBJ-FAILURE-002 | An independent existing reviewer challenges omissions and justified low-impact applicability; grants, principal independence, explicit approval policy and accountable risk acceptance remain enforced. |
| AC-FAILURE-006 | OBJ-FAILURE-003 | Missing evidence, changed diff, stale receipt, reviewer outage, denial, retry/replay and lost response have regression coverage; infrastructure remains inconclusive and has bounded same-identity recovery. |
| AC-FAILURE-007 | OBJ-FAILURE-003 | A valid internal review recovery packet reaches its independent coworker without owner technical approval; mismatched binding, insufficient grants, explicit always-approval and genuine business-risk decisions preserve their boundary. |
| AC-FAILURE-008 | OBJ-FAILURE-004 | Existing outcome evidence records escaped failure counts and links incident/scenario follow-up; unavailable observations remain unknown rather than zero. |

### Design grounding and ownership

Reviewed source: `apps/web/lib/change-review/semantic-change-review.ts`,
`semantic-change-review-operation.ts`, `semantic-review-enforcement.ts`,
`semantic-review-single-flight.ts`, and the `change-review-pack.ts` MCP adapter;
`apps/web/lib/work-management/policy-envelope.ts` and the Workroom transition
in `apps/web/lib/work-capsules/work-capsule-store.ts`; the existing initiative
review binding described in the backlog-and-planning runbook; and
`scripts/lib/semantic-review-gate.mjs` plus `scripts/semantic-review-policy.json`.
The companion process specification remains
[Resilient Concurrent Development Process](2026-08-15-resilient-concurrent-development-process.md).

The per-work-kind evidence initiative owns which regression, typecheck, docs,
behavior-preservation and UX evidence a kind of work owes. This amendment owns
failure-scenario completeness, mitigation-to-evidence relationships, final-change
freshness, and independent challenge. Both extend the existing evidence decision;
neither creates a second evidence engine. Peer-owned coordination records remain
read-only; confirm the interface with their accountable owner through the existing
coordination plane. Install-local identifiers belong only in that plane.

### Evidence contract

Store the analysis in the existing immutable review receipt/evidence payload,
with its versioned design reference and final-change binding. No new table,
reviewer role, mutable approval store or client-owned guarantee is introduced.
Use one pure validation contract from the shared review operation, server
delivery/promotion evaluator and authoritative PR check. Adapters resolve trusted
evidence and identity; prose or caller-supplied success flags do not establish them.

The payload records affected workflows/people, invariants and boundaries; design
artifact reference; final diff identity; eliminated opportunities with rationale;
remaining scenarios; and justified applicability for failure families. Each
scenario has a stable local key, trigger, effect, severity/exposure, prevention,
containment, detection, recovery, verification references and accountable risk
disposition. A mitigation reference resolves to existing verification evidence
with expected/observed behavior and execution status for this change. Accepted
material risk additionally resolves to an existing authority decision covering
that risk; naming an owner is not acceptance. Repair-required risks block.

Consider input/permission errors, identity/tenant/peer mix-ups, slow/unavailable
dependencies, credential expiry, retries/duplicates, races/stale responses,
partial writes, restart/cancellation, paging/capacity, version skew, migration,
backfill and rollback. Consider common-cause combinations. Applicability is an
explained judgment, not a requirement to add speculative code for every family.
A spelling correction may carry one evidenced scope disposition. A workflow or
gate change needs scenarios and negative-path verification. Neither receives a
pass merely because fields are nonempty. Independent semantic review assesses
adequacy and searches for omitted scenarios against the actual artifact.

### Enforcement and recovery

Require analysis before independent review can mint a publication receipt.
Bind analysis and resolved evidence digest into the existing review identity and
single-flight key, alongside base/head/diff, policy and reviewer versions.
Changing analysis, verification, policy or diff invalidates reuse. A design-stage
receipt cannot authorize final-code publication. Resolve repository head and
evidence ownership server-side; do not trust an external client's supplied hash.

Wire this same decision into Workroom review/promotion transitions, the assembled
Build Studio promotion path and authoritative PR/merge checks. A local sidecar
or PR-template section is explanatory convenience, never the authority. Required
failure evidence is enforced even where semantic-review rollout remains shadow;
legacy receipts require refresh rather than being grandfathered into readiness.
Deploy the producer and consumers together, bump contract/policy versions, and
exercise existing-install convergence before declaring the gate active.

Missing/stale material evidence means repair the evidence. Transport/capacity or
unreadable reviewer input means inconclusive; retain the same TaskRun/key and
reconcile durable state after a lost response before dispatching again. Reuse
terminal evidence only after complete freshness validation. Keep recovery within
existing bounded attempts; exhaustion routes to the technical delivery authority
with identity, attempts, evidence and next action, not generic owner sign-off.
Denial is not an outage and is never retried around its grants or identity boundary.

Use the existing server-issued initiativeReviewBinding recovery packet unchanged
for routine internal design/plan reviews. Do not ask the business owner to choose
reviewers or validate technical details. Explicit always-approval, real authority
changes and material business-risk acceptance retain their existing decision path.

### Failure analysis of this gate

| Trigger and effect | Eliminated/prevented opportunity | Containment, detection and recovery | Evidence and accountable disposition |
| --- | --- | --- | --- |
| Missing/stale analysis permits a defect that interrupts animal care, donations or volunteer coordination. | One shared predicate eliminates divergent adapter rules; exact identity prevents reuse across changes. | Deny readiness with missing/stale evidence detail; refresh analysis and independently re-review. | Negative omission, stale policy/head/evidence and alternate-surface tests; delivery authority owns unresolved gaps. |
| Reviewer dependency outage blocks a necessary repair; fabricated pass exposes users to unreviewed behavior. | Durable single-flight avoids duplicate requests; completed evidence is checked before reuse. | Inconclusive execution, bounded retry and durable readback after lost response; technical coordinator handles exhaustion. | Outage, restart, retry and lost-response tests; no semantic verdict is claimed until review completes. |
| Wrong tenant, peer, principal or forged risk acceptance releases an unauthorized change. | Existing scope/grant intersection and independent receipt writer remain authoritative. | Deny exact mismatch, retain audit reason, route a concrete authority decision only where needed. | Binding/grant/independence and accepted-risk provenance tests; governance authority owns disposition. |
| Valid internal recovery is misrouted to a nontechnical owner, delaying service repairs. | Reuse validated review binding rather than infer permission from prose or generic HITL tier. | Existing TaskRun envelope states internal recovery or actual approval boundary. | Valid-packet bypass and explicit always-approval/mismatch regressions; technical coordinator owns recovery. |
| Duplicate/lost persistence response or policy upgrade produces misleading readiness. | Idempotent execution and immutable evidence references eliminate blind replay. | Reconcile durable receipt and candidate identity, reject old schema/policy, retry boundedly. | Replay, partial-write, version-skew and response-loss tests; no rollback claim for external effects. |

Rollback of software does not retract published code, undo external effects or
restore destructive migrations. Emergency exceptions use existing accountable
promotion authority and explicit scope/expiry; they must not masquerade as passed
failure evidence. Unknown failure modes remain possible after a valid review.

### Research & Benchmarking

- [Google SRE NALSD](https://sre.google/workbook/non-abstract-design/): adopt
  iterative design around concrete business constraints and failure domains;
  reject copying Google's resource scale into every small DPF change.
- [SLSA verification summaries](https://slsa.dev/spec/v1.2/verification_summary):
  adopt artifact, verifier and policy binding; do not claim SLSA certification or
  create another attestation database from this analogy.
- [OPA decision logs](https://www.openpolicyagent.org/docs/management-decision-logs):
  adopt traceable decisions with input and policy revision; reuse DPF evidence
  storage rather than add OPA or an independent audit transport.

### Verification, UX and operating limits

Verification maps AC-FAILURE-001/002/003 to contract negative tests and independent
review; AC-FAILURE-004 to trusted evidence resolution/freshness tests;
AC-FAILURE-005/007 to real grant and bound-review routing tests;
AC-FAILURE-006 to single-flight fault tests; AC-FAILURE-008 to outcome persistence
and missing-observation tests. Exercise Workroom and PR readiness with missing,
current and then stale evidence on the governed nonproduction verification path.
Record exact commands and observed results after implementation; this table is
a test plan, not evidence of a pass.

Reuse the Workroom timeline: default copy names what is missing and the recovery
action; technical detail expands to scenario/evidence/owner links. No navigation
or dashboard is added. Verify quiet internal routing and concrete authority
escalation against the running app. Reserve approximately 20 percent of this
delivery for consolidating shared validation and adapter decisions.

Bound payload and resolved-evidence counts, fail visibly on truncation, and avoid
scanning all Workroom history per transition. Scale with a bounded receipt lookup
per candidate and a linear scenario pass; portfolio-wide aggregation remains in
the existing outcome pipeline. Resource/concurrency work owns higher throughput.
An incident links escaped failure evidence and a scenario follow-up through the
same outcome record; no fixed checklist proves exhaustive foresight.

## Endpoint eligibility recovery repair — BI-DB4E6F81

### Design grounding

Extend routed-inference, the leaf inference-error contract, routing-exclusion-buckets,
semantic-review-background checkpoints, recovery-policy/readback and the existing
Tasks/Workroom recovery controls. No new scheduler, model permission or state table.
Live TaskRun TR-GATE-6A2F39DE6AF2748BCF40D1CA remained input-required with
provider-outcome-uncertain at 2026-10-16T03:11:57.092Z. On c38edb55c0d,
the routing and recovery regressions fail: initial refusal lacks dispatch proof
and safe diagnostics, and readback recommends another unchanged retry.

The caller's internal floor does not establish effective screened sensitivity.
Provider reconciliation can follow a provider attempt and finish with an eligibility
refusal; therefore the final exception type alone cannot prove zero dispatch.
Preserve screening, clearance, residency, complete diff and independent verdict.

### Ordered atomic fix

All steps map to BI-DB4E6F81. ELIGIBILITY-CONTRACT, ELIGIBILITY-FLOW,
ELIGIBILITY-ACCEPTANCE and ELIGIBILITY-VERIFY are one delivery: readback without
durable dispatch evidence would mislead, and checkpointing without recovery
admission would permit pointless paid retries.

1. ELIGIBILITY-VERIFY: retain failing routing/recovery tests; add direct typed,
   wrapped, reconciliation-after-dispatch and mixed sibling regressions.
2. ELIGIBILITY-CONTRACT: move the existing error class to the leaf error module,
   keeping its public re-export. Only an initial routing refusal gains zero-dispatch
   proof. Attach effective sensitivity/residency and bounded exclusion counts using
   existing buckets; never persist prompts, endpoint identifiers or raw errors.
3. ELIGIBILITY-FLOW: checkpoint proven refusals as inconclusive, preserve successful
   siblings and ambiguous execution. Project safe diagnostics to Tasks/Workroom;
   unchanged eligibility requires fresh scoped remediation evidence before retry.
   Preserve the immutable packet, original deadline/attempt budget and existing
   qualified expired-successor admission. No automatic retries or budget reset.
4. ELIGIBILITY-ACCEPTANCE: run affected tests, typecheck, style and shared integration
   gate; independently review and deliver through DCO PR/merge queue. Exercise
   served Tasks and Workroom recovery after canonical deployment, and obtain an
   independent verdict or record a precise remaining blocker. Source checks alone
   do not close the item or its blocked deliveries.

Risk: falsely proving zero dispatch can repeat paid work. Only the direct typed
error from a routing call with no reconciliation is eligible; wrapped errors stay
unknown. A failed checkpoint write stays unknown. Unknown exclusions remain
explicitly other. Rollback removes the additive projection without erasing stored
requests/checkpoints; unknown recovery metadata must remain fenced.

### Backlog coverage and observed routing limits

Atomic coverage: `cmvaf16ny37kb01rx56n3fvt1`, implementation parent BI-DB4E6F81,
with ELIGIBILITY-CONTRACT / ELIGIBILITY-FLOW / ELIGIBILITY-ACCEPTANCE /
ELIGIBILITY-VERIFY mapped together and no independent delivery dependency.
Eligibility remediation uses the existing scoped health receipt with
`semanticReviewRecovery.eligibilityVerified=true`; a transport-only check is
insufficient. The admission and readback predicates share this interpretation.

Read-only inspection of the original stored routing decision found 44 excluded
endpoints: 28 for residency, seven for clearance, seven for structured output,
one for model class and one for context (40,960 available versus 72,117 required).
These are the recorded constraints of that occurrence, not claims that every
current review has the same prompt or route. Historical uncertain TaskNodes are
not retroactively relabeled from logs or timestamps. Native served acceptance
must use current exact-request evidence, with screening and provider policy intact.

## Recovery repair — BI-8ECEC429

Status: implementation plan, 2026-10-02. This extends the existing request,
TaskRun, TaskNode, Workroom evidence and single-flight contracts. No new
scheduler, table, provider, reviewer identity or permission bypass is proposed.

### Reproduction and scope

At source `c578984092dfe48c7ee94f3ee155636674817bba`, a rejected branch leaves
its TaskNode running. The worker calls every branch exception uncertain,
including a typed capacity refusal before provider dispatch. After expiry,
single-flight subscribes that parked task while retry rejects its deadline.
The standard task result tells a parked caller to keep polling. Canonical
runtime observations and exact task identities are retained in the owning
Workroom; the original provider incident and lifecycle defects are distinct.
Routing, screening, provider clearance and residency remain authoritative.

### Existing item acceptance (verbatim)

1. Preserve prior immutable request, deadline, attempts, receipts and inconclusive outcome.
2. After verified infrastructure remediation, an explicitly authorized supported recovery can admit a bounded successor for the same immutable change; it cannot silently refresh a consumed budget.
3. Recheck current requester, authority, grants, verification freshness and quiescence before successor admission.
4. Concurrent calls admit at most one successor; late prior responses cannot publish into the new generation.
5. Actual semantic failures, revoked authority, unresolved execution and absent remediation cannot be reclassified as infrastructure success.
6. UI/API readback explains whether recovery is possible and identifies the canonical next action; fresh independent acceptance is still mandatory.

### Ordered implementation and verification

All steps belong to one atomic repair, BI-8ECEC429. Classification, settlement,
recovery admission and readback must agree before publication; a status-only
change would still strand execution, and an admission-only change could repeat
work without sufficient evidence. These phases are internal sequencing.

1. Reproduce capacity refusal and expired replay in existing worker,
   single-flight and task-lifecycle tests before changing implementation.
   Resolve graph-linked tests and retain the failing output.
2. Settle known pre-dispatch capacity refusals as infrastructure-inconclusive
   branch checkpoints, preserving successful siblings. Unknown transport or
   executor loss stays uncertain, with durable stopped/uncertain branch state
   and bounded diagnostic codes rather than raw provider payloads. Never
   repeat a provider call to repair a checkpoint transaction.
3. Extend the existing explicit recovery operation for an expired request.
   Require confirmation, scoped recorded remediation evidence and current
   authority/freshness checks. Preserve the predecessor packet, attempts,
   deadline and evidence. Atomically fence the predecessor and bind at most
   one successor with a separate bounded window and immutable change identity.
   Repeated submission must join the latest generation, never reuse an older
   verdict. Unresolved execution, actual failing verdicts and missing evidence
   are not successor admission. A successor cannot create an unlimited chain.
4. Project active execution, infrastructure wait, uncertain execution,
   authorization required, expiry and completed review through existing task
   and Workroom views. State whether polling can help, the immutable deadline,
   remaining attempts and the canonical recovery action. Availability conveys
   no authority. Keep sensitive request bodies out of status responses.
5. Inject duplicate recovery, lost executor, late old responses, expired and
   stale receipt replay, revoked grants, changed evidence, quiescence and
   persistence faults. Confirm one executing generation, retained completed
   checkpoints, no silent paid replay and no fabricated verdict.
6. Run affected suites, package typecheck, style guard, canonical shared gate,
   independent exact-change review, DCO PR and merge queue. Deploy through
   canonical self-upgrade, then exercise the original affected workflow and
   record its genuine independent verdict, including a failing verdict if that
   is what review finds. Keep unavailable checks unrun and report blockers to
   the original delivery owner; do not close that owner's broader work.

### Traceability, risks and rollback

Coverage keys: REVIEW-RECOVERY-CONTRACT (immutable authority and budget),
REVIEW-RECOVERY-FLOW (settle, reconcile, admit, execute, observe),
REVIEW-RECOVERY-VERIFY (failure injection plus canonical workflow verdict).
The implementation parent is BI-8ECEC429; the six acceptance statements above
are its requirement references. Live plan coverage binds this immutable design
and the claimed edit scope before implementation.

The main risks are duplicate paid work, lost completed evidence, stale verdict
reuse, unauthorized renewal and secret-bearing diagnostics. Transactional
fences and deterministic identities contain races; current authority and
freshness checks contain stale consent; allowlisted diagnostics protect data.
No request or historical receipt is rewritten or deleted. A code rollback must
fail closed on unsupported recovery metadata and must not reopen a fenced
predecessor. Deployment uses its canonical recovery point and rollback checks.
There is no alternate route around independent review if this repair's own
review cannot execute; use only a checked-in, authorized recovery procedure.

### Provider transport remediation found during acceptance

The original workflow's two network failures occurred approximately five
minutes after dispatch. Source inspection on `1a8a1f57bf` found that the
off-threadpool Undici transport retained its 300-second headers and body
defaults even though the governed Qwen reviewer has a 600-second caller
deadline. Real-socket failure injection reproduces both premature cutoffs.
The historical errors discarded their transport cause, so timing alone does
not establish that every original failure had this cause.

Complete the existing infrastructure-remediation step by passing the canonical
local timeout ceiling to the process-lived provider transport. Generic fetch
users retain their defaults. Shorter caller signals, DNS isolation, finite
transport limits, review deadlines, attempts and admission remain intact.
Verify delayed headers and bodies beyond the old cutoff, caller cancellation,
and the finite backstop before the shared gate and independent review. Deploy
through the same governed path, then refresh real health and settlement
evidence before the original bounded successor. A probe's unrun cases remain
unrun; transport health is not an independent review verdict.

Coverage refresh: `cmut5p46zbh2c01jz92q7uyn8`, BI-8ECEC429, atomic recovery
outcome; this remediation completes the acceptance workflow, not a new review
identity or an expansion of its authority or budget.

Workroom readback successor, BI-CAP-21C511CA (2026-10-16): the canonical
`tasks/result` method already returns the owning caller's durable native
receipt. Actual execution on served `b338f06e581e` returned the completed
review and receipt for `TR-GATE-3256136A0BEA51AB05122665`. The remaining defect
is that `get_workroom` projects only the optional direct `taskRun` relation;
semantic reviews linked by capsule metadata disappear from its recovery view.

Extend the existing `loadSemanticReviewRoomProjection` read model and
`projectWorkroomRecovery`, rather than adding a status ledger, task reader,
review scheduler or permission. The current immutable source's review must
show its recorded state, heartbeat freshness, requester, budget, precise wait
reason, canonical next action and final receipt summary. Historical requests
cannot become the current verdict. Partial or unreadable review evidence stays
explicitly unknown; it cannot produce an actionable or passing readiness claim.
Missing source identity retains the existing repair packet and priority.

Full receipts continue through `tasks/result` under its existing requester
auth-context check. A Workroom summary never confers access to another caller's
task details, provider payloads or failure analysis. This is an additive read
projection over existing records, with no migration or authority change; rollback
reverts that projection while preserving every request and receipt. Shared
liveness and detail readbacks must use the same reducer. BI-7CCCA696 separately
owns automatic continuation of proven pre-dispatch capacity waits; this successor
does not retry inference or alter expired-review replacement BI-8ECEC429.

The recovery view must survive the MCP route's existing result budget. Keep
ordinary detail responses unchanged. For an oversized room, retain exact source,
ownership/CAS fields and the recovery view, and explicitly list omitted bulk
fields instead of allowing the route to replace the entire room with a preview.
Never shorten a commit, owner, path or lease identity. If even those exact facts
cannot fit, return a bounded refusal. An oversized activity page is explicitly
incomplete and cannot advance its cursor; full large-activity detail remains
BI-3CE72645, not a fabricated empty or completed page.

## Automatic pre-dispatch capacity continuation — BI-7CCCA696

Extend the recovery mechanism above within its original immutable request and
budget. This repair is separate from BI-8ECEC429's explicitly authorized expired
successors and BI-DB4E6F81's endpoint-eligibility remediation. The latter's
no-dispatch eligibility proof does not authorize automatic capacity recovery.
BI-CAP-21C511CA remains the Workroom receipt/readback owner. Canonical identity
BI-CAP-437F7745 and role/room configuration BI-56E9CEC2 are dependencies, not
additional scope here.

### Reproduction and alternatives

On `86e552f4d8ebc6dae30e22438c35293b6bef023b`, checkpointBranch accepts a
capacity error by name and the reconciler excludes input-required tasks. The
existing explicit recovery route requires a client even after capacity returns.
The new worker regression first failed because an ordinary Error with a copied
capacity name was recorded as a completed pre-dispatch refusal. Baseline worker,
request and recovery-policy suites passed110 tests before this regression.
Recorded logs and source provenance live in WC-82EAA947.

Choose positive checkpoint proof and the existing reconciler over two rejected
alternatives: automatically retrying every inconclusive review risks duplicate
paid execution; adding a client timer or second queue cannot provide the
server-owned recovery guarantee. Existing typed capacity policy, immutable
request, transactional generation fences, outbox and checkpoint store already
provide the necessary substrate. This bug repair adds no dependency or schema.

### Ordered repair and acceptance

Implement the single atomic outcome through
`docs/superpowers/plans/2026-10-16-semantic-capacity-auto-resume.md`, whose
AC-AUTO-1 through AC-AUTO-5 quote the live item criteria. CT-CAPACITY-PROOF and
FLOW-SETTLE require the real LocalProviderCapacityDeferredError class; copied
names, wrapped causes and model strings remain uncertain. Persist a versioned,
request-bound no-provider-started proof only after the real refusal settles.

CT-CHECKPOINT-SET and FLOW-ELIGIBILITY require the complete expected branch set,
passing siblings, at least one proven refusal and no unfinished, foreign,
failed or unsupported outcome. Unknown legacy checkpoints stay manual.
CT-BOUNDED-RESUME and FLOW-RECONCILE extend the bounded existing reconciler:
cheap capacity observation, persisted bounded backoff, original deadline and
consumed attempt counters, current authority/source/failure-evidence checks,
quiescence, and one CAS-admitted generation. Capacity remains advisory; actual
dispatch still enforces its admission policy. A concurrent refusal can become
another bounded wait, never a reason to clear counters or renew the window.
Time spent in a proven wait is credited to the window, up to a bound; see
"Credited capacity wait — BI-73D878A5" below, which supersedes "original
deadline" here for that wait only.

CT-OBSERVED-RECOVERY and FLOW-READBACK project that persisted wait and final
native receipt through existing task/Workroom readers. Preserve explicit retry,
expired successors and independent verdicts. At least20% relevant refactoring
consolidates checkpoint/budget/readback eligibility rather than duplicating it.

VC-TYPED-DEFERRAL, VC-NO-REPLAY, VC-SINGLE-GENERATION and VC-TRUTHFUL-STATE
cover lookalike/wrapped errors, unavailable-then-recovered capacity, retained
passing siblings, final receipt, concurrent reconciliation, unknown execution,
actual fail, cancellation, stale source/evidence, authority loss, quiescence and
budget exhaustion. Denied cases make zero provider calls. Run affected tests,
typechecks and policy guards, independent review, DCO and protected merge queue.
Deploy canonically before recording served automatic-continuation acceptance.
No historical uncertain task is replayed to prove this repair.

Rollback through a signed revert, preserving requests, checkpoints, deadlines,
attempt history and receipts. Unsupported proof versions stay ineligible.
Source delivery is not deployed verification; an unavailable check stays unrun.

### Homogeneous aggregate reasons — BI-7415E648

A fresh operator-install review exposed a regression:
two required branches each recorded a direct capacity refusal, but aggregation
returned `review-capacity-deferred,review-capacity-deferred`. The worker's
canonical-reason check therefore left capacityRecovery null. Existing PR6446
and BI-7CCCA696 remain delivered; this narrow repair reuses their proof and
reconciler, without reopening or replaying historical uncertain execution.

Normalize repeated reason identities in the existing aggregate. Homogeneous
waits retain one canonical reason; heterogeneous, unsupported and unknown
reasons remain distinct. The reason alone grants no recovery: the existing
complete checkpoint proof, authority, source/evidence, deadline, budget,
quiescence and generation guards still decide eligibility.

Ordered atomic repair: reproduce the aggregate mismatch and the missing worker
marker through the real aggregator plus typed provider-refusal injection;
deduplicate reasons; verify existing concurrent reconciliation resumes exactly
one generation and retains the deadline/attempts; run mixed/unknown/failure and
passing-sibling controls, both typechecks and exact gate before protected DCO
delivery. Served recovery remains unrun until canonical deployment and a new
permitted request demonstrate it. No new timer, ledger, provider or authority.

### Credited capacity wait — BI-73D878A5

The fixed window made the wait itself the failure. On 2026-11-04 the live
install held 31 PRs red on Failure Readiness. In the previous 48 hours, 18 of
the 38 reviews that did not complete expired while parked in a proven
no-dispatch wait (`local-ci-active-capacity-reservation`,
`local-ci-queued-capacity-reservation`, `local-runner-busy`). Local CI holds
the shared runner for longer than 30 minutes, so these reviews never got a
turn, and each one stopped for a person.

Decision DI-CAFE0E5D9567 (platform, elevated) chose to credit the proven wait
over keeping the fixed window or lengthening every window. The packet,
its `deadlineAt` and the `issuedAt + 30 minutes` parse check stay unchanged.

- The capacity marker records `waitStartedAt`. A recheck carries the start
  forward, so one wait is credited once.
- At admission, the open wait closes into `capacityWaitCreditMs`.
- Every deadline check reads `semanticReviewEffectiveDeadline`: the packet
  deadline plus credited and open wait, capped at four hours
  (`SEMANTIC_REVIEW_MAX_CAPACITY_WAIT_MS`). The checks are reconciliation,
  admission, worker start, checkpoint writes, the governed inference deadline,
  late results, operator retry and readback.
- Legacy markers without a start earn no credit.

The credit is safe because no provider started. Source, failure evidence,
authority, quiescence and attempt counters are still rechecked at admission.
Counters are never reset. A run whose own window has passed but whose credited
window is open is not re-enqueued by the sweep while it is fresh, because that
would spend a dispatch attempt.

Reviews that expired before this change keep their recorded outcome; they are
not revived. Recovering an already-expired review is BI-49AA6BE8.

### Spent reviews that never reached a provider — BI-49AA6BE8

The credited wait above did not stop reviews expiring. On 2026-11-14, review
TR-GATE-6DCB71CCA360AF37CF2008A2 (PR #7090) shows why, from its checkpoints
and AdapterRunTelemetry:

1. Each generation queues for the single local inference lane before the
   capacity check runs. Recovery 1 sat 24 minutes in that queue, then got the
   typed `local-ci-active-capacity-reservation` refusal. Only the wait after
   the refusal was credited, so those 24 minutes spent the review's window.
2. Each capacity-restored generation spends a recovery attempt and a dispatch
   attempt, although nothing was dispatched. After three generations the
   counters alone hold the review as exhausted.
3. Once the window or attempts are spent, the only successor route needs a
   hand-recorded health verification. No agent can honestly record one for a
   review whose every branch is a typed pre-dispatch refusal, because there is
   nothing to verify: nothing ran.

Recovery 2 then hit the effective deadline while still queued for the lane.
The governed inference deadline stopped it, and its checkpoints were written
`providerOutcome: unknown`. That last step is the uncertain-outcome class and
is not recovered by this slice (see BI-342E1F44).

Decision: reuse the existing successor path and give it a second, server-owned
admission basis. Kernel decision DI-9D81650D163D (server-proven, bounded
recovery) covers this; no new table, task family, tool, provider or grant.

- **Credit the queue.** A branch refused by the typed
  `LocalProviderCapacityDeferredError` records `waitedBeforeRefusalMs`, the
  time from its durable running checkpoint to the refusal. When every branch a
  generation ran was refused this way, the new wait marker starts that many
  milliseconds earlier (the shortest branch wait). The four-hour cap and the
  rest of the BI-73D878A5 rules are unchanged.
- **Server-proven no-dispatch lineage.** `hasProvenNoDispatchLineage` holds
  only when every checkpoint the task ever wrote, including superseded ones, is
  either a typed pre-dispatch capacity refusal bound to the request digest and
  its own generation, or a completed passing verdict. A running, failed or
  unknown branch, a failing verdict, a digest mismatch or a lookalike
  inconclusive refuses it.
- **Spent but proven waits keep waiting.** When the window or attempts are
  spent and the lineage is proven, the review stays `input-required` with the
  existing capacity marker and `successorOnCapacity: true`, instead of being
  held or failed. That covers the capacity sweep, a resumed generation that
  reaches its deadline before the worker starts, and the stale-submitted
  sweep.
- **Successor on capacity.** When the sweep sees capacity, it runs the same
  checks as any capacity resumption (authority, quiescence, current source,
  failure evidence), then calls `admitReviewSuccessor` with the
  `proven-no-dispatch` basis. Inside one transaction, the predecessor is
  fenced by compare-and-swap and its lineage is proved again before the
  successor is created. The successor is the existing one: a fresh immutable
  request for the identical input, gate key and tree, the next deterministic
  task id, the passing branches reused, and fresh counters. The original
  requester stays the actor. No checkpoint is rewritten and no verdict is
  inferred.
- **Bounded chain.** A remediation-admitted successor still allows exactly one
  successor per lineage. A no-dispatch successor records `successorBasis` and
  `successorAttempt`, and a chain of them stops after three. A chain that
  includes a remediation successor never extends this way.
- **Readback.** Recovery observation reports `capacity-wait`, not manual
  recovery, and says the server will start one successor review when capacity
  returns. It claims this only when the server set the marker.

Integrity is unchanged. Receipts still bind to the exact tree and digest. A
review that actually ran and returned a failing verdict, or whose provider
outcome is unknown, is never succeeded by this path. No mode, policy or
enforcement setting changes.

Ordered delivery (atomic: each step depends on the one before):

1. Failing worker tests: an expired lineage and an attempt-exhausted lineage
   each admit exactly one server successor once capacity returns, without a
   runtime verification read or any provider call. Capacity still unavailable
   keeps waiting. An unknown branch, a failing verdict, a changed source,
   revoked authority or an exhausted chain admits nothing. A 24-minute queue
   before refusal is credited. A resumed generation past its deadline before
   dispatch is parked for a successor, not failed.
2. Lineage proof, queue credit and successor admission basis in
   `semantic-review-capacity-recovery.ts`, `semantic-review-background.ts` and
   `semantic-review-single-flight.ts`. Readback in
   `semantic-review-recovery-policy.ts`.
3. The change-review suite, the web typecheck and the governed gate, then
   independent semantic review and protected DCO delivery.
4. After the canonical upgrade, observe the next capacity-spent review recover
   on its own. Historical reviews whose last branch is recorded `unknown`
   (including TR-GATE-6DCB71CCA360AF37CF2008A2) are not revived by this slice.

Out of scope, carried by BI-342E1F44: recording a deadline abort while queued
for admission as not-dispatched, scoped recovery admission and predecessor
fencing, and Failure Readiness wording for infrastructure-ended reviews.
BI-346EF529 owns the synchronous provider settlement writer and feeds evidence
into that admission boundary (BI-49AA6BE8 AC-2).

## Non-goals

- Replacing GitHub review.
- Calling a blocking model from a git hook.
- Running full multi-agent deliberation for every trivial change.
- Creating a new finding table.
- Making the authoring Software Engineer its own independent reviewer.
- Treating a vendor reviewer as the canonical DPF evidence contract.

## Synchronous provider settlement — BI-346EF529

This section is the ordered implementation plan for the atomic fix owned by
BI-346EF529 (EP-D38F463C). It does not change or authorize the recovery of D62
or the original reviews on PRs #7324 and #7330. Missing historical proof
stays UNKNOWN and cannot produce a verdict or a publication receipt.

**Current-source evidence.** On main at
`e5d13a17d6f43d79f731ae029360ff61ea17293d`,
`apps/web/lib/change-review/semantic-review-background.ts:175–215` checkpoints
a running node but calls an opaque execute callback and records ambiguous
failures as UNKNOWN. `apps/web/lib/routing/fallback.ts:345–361` passes trace
attribution to the provider without awaiting an exact node-to-attempt join.
`apps/web/lib/change-review/semantic-review-recovery-policy.ts:125–132`
preserves uncertainty but offers no actionable settlement owner. Both
December 2 task readbacks confirmed unknown and unverified outcomes, no
useful poll and no retry authority. They do not establish a provider outcome.

### Ordered implementation

1. **Reproduce the gap (AC-1, AC-4, AC-5).** Use source-local mocked provider
   effects to show dispatch without the durable binding, and an ambiguous
   response that remains UNKNOWN without a scoped settlement handoff. Capture
   the first failing assertions against the named baseline before modifying
   the implementation.
2. **Bind and guard each selected attempt (AC-1, AC-2).** Carry the original
   TaskRun, TaskNode, request digest, generation and exact source identity
   into the existing route/adapter attempt boundary. Before each provider
   effect, check current scoped route health for the selected endpoint,
   account and model. A known-unavailable route is not dispatched. Await a
   fenced durable write through the existing TaskNode and routing evidence
   owners that binds the exact route attempt, including pre-adapter attempts.
   Separate proven local refusal from partial membership. A failed write or
   a stale generation prevents the effect. Retain all fallback attempts, not
   just the selected result. Never use account credentials as correlation data.
3. **Persist only authenticated terminal facts (AC-2, AC-3, AC-4).** Extend
   existing AdapterRunTelemetry and route evidence correlation and consolidate
   the common settlement predicate and writer. Reserve at least 20% of the
   implementation effort for consolidation. Accept a terminal response or
   acknowledged cancellation only from a trusted adapter/provider path with
   exact binding. Timeout, lost transport, restart and missing logs remain
   UNKNOWN. An authenticated late observation can settle the original attempt
   without granting a late verdict write, a second dispatch or a successor.
4. **Route and consume the proof (AC-3, AC-4).** Expose the unresolved exact
   identity and accountable executor through existing scoped recovery records.
   If the provider has no supported settlement operation, show the accountable
   hold rather than suggesting a poll or pretending proof exists. Reject
   mismatched task, node, digest, source, account, generation, stale proof or
   incomplete attempt membership. Reuse current authority, health, budget and
   fenced successor admission from BI-342E1F44 and BI-AB28E80D. Coordinate
   the BI-AB28E80D interface with its separate writer, without changing their
   files. No new scheduler, table, retry controller or authority store.
5. **Verify the joined behavior (AC-5).** Run the original red tests green and
   cover authenticated completion and cancellation, missing acknowledgement,
   ambiguous dispatch, lost process, early refusal, failed persistence,
   fallback membership, mismatched proof, late completion and concurrent
   settlement without a duplicate effect. Run targeted suites, both
   typechecks and the canonical exact-tree pregate. Obtain independent
   exact-SHA review and served acceptance before claiming the repair.

The atomic boundary is the joined prevention path. A write without a
consumer, or a recovery consumer without authentic evidence, cannot
independently satisfy the fix. WWMD decision DI-317AE8EC9E53 records the choice
to extend existing owners.

### Settlement storage, ownership and acceptance detail

- The membership record is the versioned
  `TaskNode.routeDecision.semanticReviewSettlement.attempts` collection. Each
  attempt has immutable task, node, digest, generation, source, attempt and
  trace identifiers plus selected provider ID, connection ID and model ID.
  Use the existing explicit default connection identity when applicable.
  Persist no credentials. The fallback binding sink is opt-in from the
  semantic review caller. Other callers incur no extra lookup, write, await
  or behavior change.
- Each uncertain member retains a persisted UNKNOWN sub-classification of
  client-only abort, provider observation unavailable, or timeout. A process
  loss with no stronger evidence is provider observation unavailable. A
  restart reads the recorded state rather than inferring a new outcome.
  Authenticated completion and cancellation are distinct terminal facts.
- Terminal proof uses a compare-and-swap on the bound attempt, including its
  identity and unsettled state. The first authentic proof wins. Identical
  evidence is idempotent. A conflicting second proof reads as mismatch, not
  as a replacement or new authority. A late proof does not replace the result
  of any fenced generation.
- The scoped recovery hold lives in the existing TaskRun semantic review
  recovery state, projected with the exact unresolved TaskNode attempt IDs.
  Resolve the accountable executor from the admitted Workroom execution
  assignment owning that bound attempt, store its stable actor reference
  alongside membership, and recheck its remit when routing proof collection.
  AGT-EXT-CODEX is the coordinator-identified example for #7330, not a
  hard-coded default or evidence of a historical binding. Where assignment
  or authenticated provider observation is unavailable, keep the hold owned
  by the room coordinator for AI Ops routing, without guessing identity.
  Reopen on exact authenticated settlement plus fresh scoped health and
  current authority. Health alone never settles or counts as evidence about
  a past attempt.
- AC-4 permits only a non-accepting terminal disposition under the existing
  current semantic-review authority for the scoped task. The accountable
  release operator authorizes abandonment, not provider settlement, and the
  existing fenced TaskRun terminal writer in semantic-review-background.ts
  records failed with an explicit disposition reason, leaving attempt
  evidence UNKNOWN and issuing no semantic review or publication receipt.
  No present authorization to change historical records is implied.
- BI-346EF529 owns binding and the synchronous settlement writer and
  predicate. BI-342E1F44 owns successor admission and fences. BI-AB28E80D
  owns its architecture-review successor integration. The predicate stays
  separate from the October 16 original initiative-review predicate
  (BI-7906C73E), whose request and fence have a different owner. Consolidate
  overlapping synchronous route and adapter proof handling, not initiative
  review policy.
- Add explicit AC-1/AC-2 test rows for a known-unavailable route being
  recorded as not-dispatched without a provider call, and for the same route
  later reading healthy while a prior ambiguous attempt stays UNKNOWN.
  Exercise each UNKNOWN reason across restart and race two differing
  authenticated terminal observations, expecting one winner and one mismatch.

### BI-346EF529 medium-fix coverage

The atomic deliverable is synchronous provider settlement. Its flow is
`#ordered-implementation` and its contract is
`#settlement-storage-ownership-and-acceptance-detail`.

Medium acceptance criteria as recorded on the implementation item:

- AC-1 / OBJ-1: A durable immutable node/attempt binding exists before dispatch; failed binding prevents the effect. Fallbacks retain all attempts.
- AC-2 / OBJ-2: Response completion, acknowledged cancellation, client-only abort and unavailable provider observation remain distinct across restart.
- AC-3 / OBJ-3: Mismatched digest, node, account, generation, source, incomplete attempt set or stale proof refuses recovery; concurrency admits at most the existing single successor.
- AC-4 / OBJ-4: Historical missing proof remains UNKNOWN and can receive only an authorized non-accepting terminal disposition; it never earns a review pass.
- AC-5 / OBJ-1,OBJ-2,OBJ-3,OBJ-4: First-failing regression tests, targeted tests, both typechecks, canonical exact-tree integration, independent review and served acceptance demonstrate the contract. Unrun checks stay unrun.

Verification references:
- `apps/web/lib/routing/fallback-account-isolation.test.ts` (AC-1, AC-2)
- `apps/web/lib/change-review/semantic-review-attempt-store.test.ts` (AC-1, AC-2, AC-3)
- `apps/web/lib/change-review/semantic-review-recovery-readback.test.ts` (AC-3, AC-4)
- `apps/web/lib/change-review/semantic-review-background.test.ts` (AC-1, AC-3, AC-5)

AC-5 also requires both typechecks, the exact-tree pregate, independent
review and served acceptance. These references describe planned evidence,
not a claim that the gates have run.

### Returned responses and proof limits

- The synchronous call's return records completion against the attempt ID
  already assigned to adapter telemetry. A truncated or empty response, or a
  response whose producer does not match, is completed but unusable as a
  verdict. An upstream response ID is retained when provided. Otherwise the
  bound local attempt ID is the stable completion reference, not a claim
  about an upstream identifier. An unexpected asynchronous start is not a
  terminal response and remains UNKNOWN.
- The review path deliberately does not use ordinary fallback, rate-limit
  retry or auto-disable after an unresolved dispatched request. This includes
  a returned 401 or 429 error unless the adapter can prove a local pre-dispatch
  refusal. The tradeoff is reduced availability in exchange for not sending
  an unverified second request. The receiving routing owner can restore
  those behaviors only for qualified non-effect receipts.
- The store accepts only semantic review nodes with no deliberation run.
  Deliberation route writers require their own run ID in each update. The
  two writers cannot overwrite each other's `TaskNode.routeDecision`.
- No authenticated provider-cancellation acknowledgement source was found
  on the inspected synchronous adapters. An abort therefore cannot create
  a cancellation receipt. The positive cancellation case exercises the
  internal writer with a synthetic trusted observation. The compare-and-swap
  race is covered against a mock store. Real database concurrency and served
  acceptance remain owed under AC-5.
