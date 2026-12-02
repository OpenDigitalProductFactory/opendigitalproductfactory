---
status: active
---

# Approval cards distinguish AI recommendation from human authorization

- Backlog: `BI-F95B0795`
- Epic: `EP-31815F97`
- Workroom: `WC-B809341F`
- Profile: fix — this document is the research record and the ordered fix sequence

## Problem

The live `Needs you` card for a governed initiative-research receipt asks “Approve this coworker action?” and leads with TaskRun, agent, repository, commit, path, blob, status, and expiry. It does not tell the authorizing person the proposed decision or its effect. It also uses “approval” for two different acts: the coworker’s judgment and the employee’s authority to persist that judgment.

## Research — defect on a named ref

Confirmed on `origin/main` `91f50bcc65eacc3f9518a16d5302eda9d591bda5`.

| Cause candidate | How it was ruled out |
| --- | --- |
| Envelope never reaches the inbox | Ruled out by running the colocated projector tests: `coworker-envelope.ts` already projects `coworker-envelope` items into `needs-you-now`. |
| Cross-identity invisibility | Ruled out as a different defect: `BI-06AE037F` / PR #4908 names the approval owner and location. This item is about a *visible* envelope that is unintelligible. |
| Proposed arguments missing from the database | Ruled out: `ToolExecution.parameters` stores `{ decision: "pass" }` on the `approval_required` audit row (`mcp-governed-execute.ts` writes that audit). `CoworkerActionEnvelope.argsJson` deliberately stores only `{ approvalBinding }` (`authority-approval-envelope.ts:116-119`). |
| Owner card has no AI-recommendation slot | Ruled out: `OwnerDecisionCard.recommendation.lead` is already `"AI recommendation"`. The text is a generic “check the exact record and the time left”. |

Actual cause, cited on that ref:

- `apps/web/lib/attention/sources/coworker-envelope.ts` does not load `ToolExecution.parameters` or `argsJson`.
- `apps/web/lib/attention/owner-decision-copy.ts:26` hard-codes `"Approve this coworker action?"`.
- `apps/web/components/attention/CoworkerEnvelopeApproval.tsx:73-95` puts coworker, action, TaskRun, commit, path, and blob in the primary surface.
- Colocated tests require that plumbing to be visible, so the defect is locked in.

The bound handler (`initiative-readiness-pack.ts`) fills `gate`, `itemId`, `artifactRef`, empty `findings`, and reviewer `reason` for research receipts. The card must project that recorded effect, not invent a friendlier one.

## Research & benchmarking

Compared three HITL leaders for the owner-copy contract only:

| Product | Adopt | Reject |
| --- | --- | --- |
| GitHub pull-request review | The primary surface states the proposed change and the reviewer’s verdict; SHAs and blob ids stay in the diff header / commits tab. | Do not copy GitHub’s “Approve” for the second act — DPF’s second act is authorization to *record* a receipt. |
| Linear issue triage | Decision-first headline; identifiers live in a details drawer. | Do not add a second inbox. |
| Slack workflow approval | Separate “what will happen” copy from the confirm/deny controls. | Do not add a Slack-shaped modal. |

DPF already has the progressive-disclosure shell (`OwnerDecisionCards` + `Technical detail`). This fix reuses it.

## Design

1. Keep `CoworkerActionEnvelope.argsJson` as the approval-binding store. Do not start persisting raw tool arguments there.
2. Project the exact proposed call from the pending `ToolExecution.parameters` (same join `resumeApprovedRemoteTask` already uses: `taskRunId` + tool name + `result.data.envelopeId`). Fall back to `argsJson` minus `approvalBinding` for envelopes that do store action args (browser-drive).
3. A pure summarizer maps known `record_initiative_evidence` shapes (pass / fail / not-applicable, with or without findings) plus bound gate/subject semantics into owner copy. Unknown tool shapes fail closed to a truthful generic summary.
4. Owner copy labels the first act **AI recommendation** and the second **human authorization**. Buttons are **Authorize** and **Decline**, each with a one-line effect. Neither stage is called “approval”.
5. Agent id, TaskRun, repository, commit, blob, fingerprints, and routing metadata move under Technical detail.

Acceptance shape for the live research-pass receipt:

> AI recommendation: research passes with no findings. Human authorization needed: record that receipt so implementation planning may continue.

## Ordered fix sequence

1. Add `coworker-envelope-decision.ts` and tests for pass / fail / not-applicable, findings, unknown shapes, and recommendation-versus-authorization labels.
2. Load proposed parameters in `coworker-envelope.ts` and attach a `decision` summary to `AttentionEnvelopeApproval`.
3. Drive headline, situation, recommendation, and consequence from that summary.
4. Render decision-first facts and Authorize/Decline copy on `CoworkerEnvelopeApproval`; collapse identity plumbing into `technicalFields`.
5. Update colocated tests so they fail if plumbing returns to the primary surface.

## UX fit

- Owning area: Workspace inbox (`/workspace/inbox`).
- Persona: the employee who must authorize a coworker HITL envelope.
- Navigation layer: contextual action on an existing card. No new route.
- Reuse: `OwnerDecisionCards`, `ExpandableCard`, `StatusBadge`, existing envelope endpoints.
- Source truth: `CoworkerActionEnvelope` + pending `ToolExecution.parameters` + `TaskRun.a2aMetadata.initiativeReviewBinding`.
- AI boundary: Authorize/Decline remain explicit confirmation; they do not send a prompt.

## Documentation impact

This spec is the design/plan artifact. User-guide copy is unchanged: `/workspace/inbox` remains the Needs-you home. No migration.

## Verification

- Unit: summarizer + projector + card tests listed above.
- UX: drive a research-pass envelope on `/workspace/inbox` and confirm the primary card states the verdict and authorization effect before Technical detail is opened.

## Successor: handover approvals that cannot run, stall, or loop (BI-F4EB23C1)

- Backlog: `BI-F4EB23C1` (epic `EP-31815F97`). Workroom `WC-15D6C8CE`. TTL policy stays with `BI-0012E6CA`.
- Incident: `WC-D72FAD2A`. AGT-EXT-CODEX, connected as `admin@dpf.local`, asked to take the room over. Envelope `cmuqe2lxw0nvl01p719rvyzdb` was approved, then its run failed with `workroom_access_denied` (ToolExecution `cmuqe2pe80nw301p75dtuqpv0`). The identical replay minted `cmuqe3j2p0nyv01p7uthk59oo`. Earlier, `cmuqdae6p0bo001p73ets7zib` stayed grey and its row is still `proposed`.

### Research — defect on a named ref (`origin/main` 79f4b9492)

Live rows were read with a read-only SQL transaction, a stated direct-DB fallback because the room refuses MCP reads to this assistant.

- **The refusal is correct.** `admin@dpf.local` resolves to principal "admin", which created the room. "Mark Bodman" (`markdbodman@gmail.com`) is its only participant, as an active `coordinator`. `ownsRoom` (`workroom-agent-access.server.ts`) says a creator owns a room only when no other person oversees it. The existing test case "someone else oversees a legacy room" covers this exact situation. The approving account was never the owner, so the handover had to be refused.
- **Defect 1, the approval was asked for anyway.** `governedExecuteTool` runs the authority gate, which mints the envelope, before `callExecuteTool` checks room access (`mcp-governed-execute.ts:197`). A person is asked to authorize a call that is certain to be refused.
- **Defect 2, the refusal gives no reason.** `workroomTargetAccessRefusal` collapses "you are not the owner" and "this assistant was removed from the room" into "Ask its owner to invite you", even when the asking person is admitted to the room and is told nothing new.
- **Defect 3, a failed approval is invisible to replay.** `findExecutedAuthorityOutcome` (`authority-approval-envelope.ts:250`) matches only `executed`. A failed approval therefore mints a new card, although `approvalPendingResult` promises that "calling it again afterwards returns that recorded outcome".
- **Defect 4, the card can stay grey forever.** `CoworkerEnvelopeApproval.decide` awaits `fetch` with no timeout and never reconciles. A request that never answers leaves both buttons disabled with "Waiting for your decision".
- **Defect 5, the handover card is a wall of text.** `reassign_workroom_executor` falls to the generic `exact` summary. Its `handoffManifest` JSON, raw IDs, and the two effect sentences fill the primary block.
- Ruled out: credential or consent drift (the run reached the room check, which is after `verifyApprovalCredential`), a mismatched input fingerprint (same reason), and an id-shape mismatch between principal row id and `principalId` (holders store row ids, and the live rows match).

### Design

1. **Room access before approval.** For an OAuth call that targets a room, `workroomTargetAccessRefusal` runs before the authority gate. A refusal is audited and returned, and no envelope is minted. #5914 (BI-061D7192) landed this as `runGovernedToolPreflight` while this work was in flight, and this branch adopts it. The one exception is an approved run (`callerClient` `approval-completion`). It is room-checked after the gate, inside `callExecuteTool`, so a refusal closes its approval as `failed` instead of leaving it `approved`. Every path is checked exactly once.
2. **Handover refusals name their cause.** `resolveAgentWorkroomAccess` reports why a handover was refused, but only to a person who is admitted to the room: `not-owner` or `assistant-in-room`. The tool returns `workroom_handover_not_owner` or `workroom_handover_assistant_in_room`, each with a supported recovery: connect the assistant as the room owner's own account, or have the owner invite or re-admit the assistant. Nothing is revealed to a person outside the room. No access is granted by the message.
3. **A failed approval settles its replay.** Replay finds `executed` and `failed` envelopes for the same binding within the existing 15-minute window. A failed one returns `approval_outcome_failed` with the recorded error, and no new card. After the window, the coworker may ask again, which is a new, deliberate request. The pending-result copy says this.
   - *Amended by BI-5B34D277.* An approval the gate reserved is settled even when the call is refused before its tool runs. That covers a pre-tool hook, the alignment and precondition gates, permit enforcement, receipt reservation, an approved-task resume failure, and any exception. The refusal's disposition in `governed-rejection-disposition.ts` decides the outcome. A settled no (`refused`) closes the envelope as `failed`, and that refusal is the recorded outcome. Replay reports it as "refused before it ran", not "already ran". Every other disposition (`inconclusive`, `awaiting-input`, `awaiting-person`) releases the reservation with a compare-and-set on the run's own `resolvedAt`. Nothing ran, so the approval stands, and a retry spends it once. A run that loses the reservation returns the winner's recorded outcome, if the winner has one, before it reports "already used". Code: `lib/govern/authority/approval-reservation.ts`.
4. **Bounded pending state on the card.** The decision POST is aborted after 30 seconds. The card then reads the envelope's recorded state from a new owner-only GET `/api/agent/envelope/:id`, which uses the same `loadApprovalOutcomes` projection as the Inbox. If the state is still `waiting`, nothing was saved and the buttons return, with that explained. Any other state is shown with its next step. If the state cannot be read, the card says the result is unknown, says not to approve again, and links to the Inbox result. Nothing is ever resubmitted automatically.
5. **Plain handover card.** A known handover reads as follows. Who takes over which room, and for which work. What the assistant can then do: act in that one room, on its branch, worktree and evidence. What it cannot do: other rooms, or widening its permissions. What Decline leaves unchanged. Authorize and Decline effects are separate lines. Tool name, IDs, the reason, the full arguments and the handoff manifest move into a collapsed Technical details block. The original exact-content visibility rule is superseded by the progressive-disclosure amendment below. Unknown effects remain explicit.

### Ordered fix sequence

1. Red tests: pre-approval refusal, handover refusal causes, failed-outcome replay, card timeout and reconcile, handover summary.
2. Server: deliverables 1–3. 3. Status route and card: deliverables 4–5. 4. Gates, independent review, PR, merge queue, runtime check on the live install.

### Research & benchmarking

GitHub's protected-environment reviews and Argo CD's sync windows both check eligibility before asking a reviewer. A request that cannot run is refused up front rather than queued for approval. DPF adopts that ordering. Stripe's idempotency keys return the stored result, success or failure, for a replayed request within a window. DPF adopts this for failed approvals, where it previously did so only for successes. It rejects automatic client retries of the consequential POST, which Stripe permits only with a key that DPF's card does not hold.

### Verification

Unit tests for each deliverable. Production build. Runtime check after merge, on the live install: an OAuth replay of the incident's call by a non-owner returns `workroom_handover_not_owner` and mints no envelope.

## As built — approval lifetime (BI-0012E6CA, 2026-10-07)

Design §3 above says replay looks back over "the existing 15-minute window". That window was the single envelope lifetime, `AUTHORITY_APPROVAL_TTL_MS`. BI-0012E6CA split it into two:

- **Replay window.** `APPROVAL_REPLAY_WINDOW_MS` in `apps/web/lib/coworker/approval-lifetime.ts` is still 15 minutes. §3 behaves exactly as written.
- **Decision lifetime.** This is how long a person has to answer. It is now `approvalLifetimeMs(consequence)`: 15 minutes for an `outward` or unclassified call, seven days for everything else. Execution re-checks it against the call's current classification.

So "after the window, the coworker may ask again" refers to the replay window. A request that closes unanswered no longer disappears. It shows as **Expired unanswered**, and the delegating person can choose **Ask again** (`POST /api/agent/envelope/:id/reraise`). Deep links now open the request's own card instead of the outcome panel. The original text above is unchanged.

BI-130120F1 repairs the remaining status-read projection of this contract: a
`waiting` outcome returned by exact lookup or pending discovery uses the shared
`envelopeInboxRoute`, so the link opens that request's actionable card among
unrelated requests. Other outcomes keep `envelopeResultRoute`. The shared
projector remains read-only; identity checks, decision state, expiry, authorization
and execution are unchanged. Regression coverage joins the projected link to the
rendered card and preserves result-panel links for every non-waiting state.


## As built — the chat card raises approval requests (BI-7BCC87BB, 2026-10-07)

Approval convergence PR-B (spec `2026-10-07-approval-convergence-on-envelope-design.md`, D2 S1) moved the chat card from the AgentActionProposal to the CoworkerActionEnvelope. A coworker's proposal-mode call in chat now goes to the governed executor, which raises an approval request bound to the exact call; the assistant message lists the requests it raised, each with the shared Authorize / Decline (`EnvelopeDecisionButtons`, extracted from the Needs-you card). The same request is the Needs-you card. Authorize runs the call once through the monitor and the chat sends the "Result: <id>" follow-up. The recommendation/authorization split this spec set stays: the card names what the coworker recommends and what the person authorizes. An admin who is not the person asked can decide on their behalf with a recorded reason (plan B8, AC-OVERRIDE).


## Progressive disclosure amendment — BI-038AA4BC, 2026-10-25

The operator reported that approvals were too verbose and exposed internal IDs.
Live reproduction on served lineage `64e03a9f` found 258–298 default-visible words
on representative routine cards despite collapsed Technical detail. The action
renderer lived outside that disclosure and repeated the policy, identity grid
and report. Immutable source `74bebe9d`,
`CoworkerEnvelopeApproval.tsx:175–246`, establishes the same defect. Live baseline
activity: `cmvojwd5g5lm901qf8qk3yybo`. Three new behavior tests failed against the
unchanged renderer; name-access tests separately failed before enrichment.

The [working prototype](2026-10-25-approval-progressive-disclosure-prototype.html)
preceded implementation. Its buttons send no approval. It covers a blocked
report, a review result, a handover and an unresolved effect. The recorded item
body supplies the medium delivery shape's problem, options, choice, ordered work
and acceptance baseline; this amendment reconciles the earlier expanded-content
rule with that baseline.

### Presentation contract

- One decision block shows the specific question, affected work name, actual
  change, consequence, attributed recommendation and Authorize/Decline controls.
  Known report and research operations use their existing handler semantics;
  recorded claims remain claims, rather than proof the work succeeded.
- Reuse Surface, StatusBadge, the existing decision projection and shared
  EnvelopeDecisionButtons. Other attention sources keep their current shell.
  One deliberate Technical evidence disclosure contains the original identity,
  policy, proposed values and lineage. Why am I being asked? supplies brief help.
- Focus and deep links locate the decision without opening technical evidence.
  Native disclosure retains keyboard semantics. The controls remain outside
  disclosure, and decision, execution and completion remain separate states.
- Known report contents are evidence, not new payment or access instructions.
  Unsupported operations stay visibly unresolved and recommend holding. Their
  recorded recipients, amounts, currencies, recurrence, destinations, access
  changes, irreversible effects and deadlines remain visible without truncation,
  including nested and empty values. Full parameters remain available and bound
  to execution. No model-generated summary substitutes for exact consequences.
- Readable names are presentation enrichment. Canonical human Workroom content
  access is checked for the actual viewer, including an admin deciding on
  another person's behalf. Only then may the related backlog title be read for
  display. Missing access or enrichment yields an explicit unavailable name;
  no ID or fabricated label substitutes for it. Historical mixed backlog keys
  resolve through the existing id/itemId identities. No schema changes.
- No approval eligibility, grants, endpoint, stored binding, timeout, replay or
  scheduler rule changes. BI-E458A9CB owns the approval producer repair.

### Research and fit

The original GitHub, Linear and Slack comparisons still apply. This amendment
also follows [GOV.UK Details](https://design-system.service.gov.uk/components/details/)
for optional supporting information and the
[WAI-ARIA disclosure pattern](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)
for operable expansion. Essential consequences stay outside disclosure, following
[progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/).

The design fits Workspace's existing inbox and operator persona, with contextual
controls only. It removes the duplicated default summary/grid and the forced
technical expansion on focused envelope cards. It adds no navigation home or
approval mechanism. The operator explicitly selected progressive disclosure.
Kernel comparison `DI-9C8C9D3CE3E2` ranked selective disclosure above shortening
the grid or hiding the action block, but returned low confidence and
`all-options-opposed` because the submitted feature coverage was incomplete.
That advisory is not an approval or a substitute for independent UX review.
Existing UX Design Critic engagement `CE-82A72FB4` remains requested; an advisory
handoff was refused for lack of an initiative-review packet. No completed
specialist critique is claimed.

### Required delivery evidence

Exercise representative cards against the served canonical shared preview at
320px and desktop, in light/dark themes and with keyboard/accessibility checks.
Measure real DOM budgets and commit the measured UX-fit manifest. Verify full
critical values, hidden technical reading order, focus, unchanged exact endpoints,
on-behalf identity, lost acknowledgements and failed execution. Canonical gate,
independent assessment, protected merge and live verification remain required.
A prototype or source-local pass alone is not runtime acceptance.

### Long inbox disclosure — observed 2026-10-29

The canonical full-size preview at d79d7c7 completed startup after the copier
repair. Its empty-approval baseline contained 18 real notices and measured 1,617
default-visible words against the frozen 428-word route baseline. This is a
regression, not qualifying UX evidence. Approval-case checks were incomplete
when the preview lease ended.

Extend the working prototype and reuse report-kit's CollapsibleList: show the
first three decisions in existing priority order, with a counted Show more
control at the foot and Show fewer after expansion. Preserve all data, actions,
material facts and existing explicit limit behavior. A deep link must reveal,
open and scroll to its target even beyond the initial three. Header counts name
items available in the view, rather than falsely saying every item is shown.
This applies to the shared decision list, including the weekly digest; the
cockpit's existing explicit preview limit remains authoritative.

Workspace remains the owning area, operator the persona, local disclosure the
only interaction change. No coworker request or approval is sent by expanding
the list. Existing specialist engagement remains requested, not completed. MCP
authentication is currently unavailable; source work follows the checked-in
recovery route and must be reconciled when connection access returns.

Add list expansion/collapse, explicit-limit and beyond-preview deep-link tests.
Repeat the real served DOM measurement and approval cases before publication;
no baseline relaxation or notice deletion is permitted. Source-local tests do
not establish that the 428-word runtime budget passes.

Independent review found that unmounting a collapsed approval could erase its
in-flight, settled or unknown-result lock and restore stale authorization
controls. The shared list must offer a state-preserving non-list mode: keep
rows mounted under hidden wrappers while collapsed, preserving stable row keys.
Use this mode for decisions; retain existing unmounting behavior for other
callers. Hidden rows must be excluded from the visible and accessible surface.
Regression tests must exercise a real fourth envelope through failed status
reconciliation and pending-to-completed submission, not only informational cards.
No request may be resubmitted or unknown-result lock reset by disclosure.

### Verification lane reconciliation — 2026-10-29

The e3c4 full-size copy completed twice, including the explicitly authorized
30-minute-startup attempt. The shared preview still yielded after twenty minutes
when unrelated pre-PR gates queued. Its local startup allowance does not change
that fair-share rule. No screen capture or UI pass came from those attempts.
Do not bypass the hold, change claim-key classification, cancel foreign jobs or
repeat a full clone without authorization.

Use the existing protected GitHub UX Route Sweep Runtime for pre-merge functional
verification: it serves the actual exact-tree production build with its declared
CI-only database and existing authenticated test session. Add nine presentation
cases after the normal frozen-budget sweep, across desktop/mobile and light/dark,
with keyboard access to full input and a fault-injected pending/unknown collapse
regression. Only this run's synthetic envelopes/room/run may be created or removed;
no server authorization is submitted. Guard the fixture before loading database
access with the explicit workflow opt-in, GitHub run/source identity, exact local
CI database and loopback target. Keep every failure diagnostic and normal gate.

DI-09A133C4952C compared purpose-first compact disclosure, label-only shortening
and whole-card collapse. It recommended the first with high confidence, strong
signal and no commandment conflict. The agent recorded that choice under the
operator's existing direction; it is a design decision, not human approval or
runtime evidence. The UX-fit manifest carries that real recorded choice through
the supported propose-n-pick evidence contract. It makes no measured-word claim.
The committed route baseline remains frozen, the normal real-DOM CI sweep still
blocks regressions, and scenario screenshots/results must pass before merge.
After protected release, use normal self-upgrade and CAN-TEST preflight, then
verify the canonical live Inbox and coworker happy path. Full-copy performance,
CI fixture presentation and live acceptance are separate claims.

## Readable requested actions — BI-038AA4BC, 2026-10-31

**OBJ-ACTION:** A person can identify the proposed operation before opening
technical evidence. **OBJ-INTEGRITY:** Naming the operation does not establish
its effects, disclose protected work, or change authorization.

Current owner Inbox evidence `cmvx5ar060w6d01pok72d87rg` found that an app-update
request and a duplicate-work merge both displayed “Review this coworker
request?” and an unavailable work name. Their actual operations appeared only
inside Technical evidence. Later lease-cleanup cards had the same problem.
The existing pure `envelopePrimaryDecision` recognizes reports, research and
handovers, then discards the readable operation for other exact proposals.
This is a presentation gap in the delivered projection, not evidence that
PR #6751 or its earlier live verification never shipped.

### Bounded presentation extension

- **RQ-ACTION:** Extend the existing localized primary copy with specific
  questions for registered operations, including requesting an app update,
  combining duplicate work requests and releasing a shared test reservation.
  Reuse the existing projection and renderer; add no action engine or endpoint.
- **RQ-UNCERTAINTY:** Operation identity and verified effect are separate facts.
  A readable question may name an exact operation while its effect stays
  unresolved and its recommendation stays on hold. Unknown/malformed proposals
  retain the existing generic fallback. Do not promote a tool name or an
  assistant's audit reason into proof of scope, completion or reversibility.
- **RQ-SCOPE:** Keep existing actual-viewer name admission. A missing or denied
  work name stays explicitly unavailable; never substitute an internal ID or a
  guessed title. A standard self-update request can name this app as its scope,
  but cannot claim a particular version is installed or promise immediate work.
  The handler may defer or decline admission under its normal release policy.
- **RQ-FACTS:** Keep every existing material fact outside optional disclosure,
  including nested, empty and false-valued payment/access/destination fields.
  Naming an operation must not turn off the unknown-effect fact traversal.
- **RQ-STATE:** Keep exact bindings, controls, endpoints, on-behalf decisions,
  pending/unknown handling and completion states unchanged. No permission,
  privacy, provider, scheduler or replay rule changes belong to this extension.
- **RQ-FIT:** Reuse existing theme-aware components and localization. Verify
  known named operations, unknown effects, report/research/handover regression
  cases, narrow viewports, keyboard access and both themes against served bytes.

The existing selective-disclosure decision and research above remain the design
baseline. This extension preserves the primary/technical boundary rather than
shortening raw IDs or collapsing the action controls. Model-written summaries
are rejected as a source of exact effects. A fully verified action registry or
new permission mechanism is outside this repair.

The inert [copy prototype](2026-10-31-approval-readable-actions-prototype.html)
and [ordered plan](../plans/2026-10-31-approval-readable-actions.md) distinguish
named operations from unresolved effects. The prototype is proposed copy, not a
live implementation or a passing UI result. After the initial design-only commit
was published, current native medium-work readiness admitted implementation
(`IRD-9803B3A7DD28`) and atomic plan coverage was recorded. Its current obligations
are delivery evidence and independent live acceptance; no spec/architecture/plan
review receipt is synthesized or required by that medium-work admission.


## Exact duplicate backlog requests — BI-B499CCB3

The [bounded repair](2026-11-25-needs-you-backlog-requests-design.md) extends the
same purpose-first card. An exact merge explains which request leaves active
work, which stays, and that recorded demand is combined. An exact duplicate
retirement explains the link without implying that demand is combined. Use
titles only after the existing viewer content check, otherwise show the
reference from the captured request. Do not resolve unknown argument shapes or
change the authority binding. The existing protected disclosure sweep covers
both effects without sending an approval.


## Registry-driven decision-first approval card — BI-CF03AA73, 2026-11-28

**OBJ-REGISTRY:** Any registered platform tool can declare its plain-language
approval presentation alongside its `consequence` and `inputSchema` so routine
and operational approvals stop falling into an unhelpful generic hold screen.
**OBJ-SCANNABLE:** An operator reviewing an approval card on mobile or desktop
can immediately scan what will happen, why they are being asked now, and the
action's real impact and reversibility without assembling clues from nested
technical disclosures.
**OBJ-FAIL-CLOSED:** Unregistered tools, unexpected or malformed arguments, and
undeclared consequences remain visibly unverified with a hold recommendation
and every material fact surfaced outside optional disclosure.

### Observed problem

Operator review of a live mobile approval card for `run_discovery_triage`
(with `{ trigger: "cadence", includeDecisions: false }`) exposed four
compounding structural defects:

1. **Per-tool hand-coding does not scale:** `envelopePrimaryDecision` in
   `apps/web/lib/attention/coworker-envelope-decision.ts` explicitly handles
   only ~8 of 283 side-effecting platform tools. Every other registered tool
   falls through to `"Review this coworker request?"`,
   `"Unresolved; review before authorizing."`, and
   `"Keep this on hold until its effect is clear."`.
2. **Ordinary internal tools are misreported as unknown reversibility:** On
   `ToolDefinition`, omitting `consequence` means the action is internal and
   ordinary (not `outward`, `irreversible`, or `authority`), yet
   `consequenceText(null)` prints `"Reversibility is not established."`
   identically to an unknown or unverified tool.
3. **"Why am I being asked?" renders static boilerplate:**
   `CoworkerEnvelopeApproval.tsx` renders static `COPY.whyPlain` in a separate
   disclosure while the actual gate/coworker reason (`envelope.rationale`) sits
   two disclosures deep inside `Technical evidence -> Technical details`.
4. **Expanded "Technical evidence" stacks three legacy blocks:** Expanding
   `Technical evidence` repeats the pre-progressive-disclosure card
   (`HUMAN AUTHORIZATION NEEDED`, `DESTINATION: Not named in the proposal`,
   `STATUS: Waiting for your decision`, `IF YOU AUTHORIZE`), a nested
   `Technical details` accordion, `Complete proposed content`, and
   `OwnerDecisionCards`'s 15-row `TechnicalDetail` (`Not attached` / `Not linked
   to backlog`).

### Research & benchmarking

Kernel comparison `DI-CC33A7978BBB` scored three options on the founder
platform profile (note: core/contextual retrieval ran `lexical-only` while
provider embeddings were disabled; all 24 feature axes and commandments scored
with 0 conflicts and 0 flipping principles):

- `registry-driven-decision-first` (composite **17.72**): co-locate optional
  typed `approvalPresentation` descriptors on `RegisteredToolDefinition`,
  restructure the card into labeled **What / Why now / Impact** rows with a
  semantic posture badge, and consolidate technical details into one clean
  drawer.
- `card-layout-only-raw-fallback` (composite **11.08**): clean up card markup
  only while leaving ~275 registered tools on the generic unresolved fallback.
- `per-tool-allowlist-expansion` (composite **8.10**): add one more hardcoded
  tool branch for `run_discovery_triage` without fixing the drawer or scaling
  model.

External comparators reviewed alongside the prior GitHub / Linear / Slack /
GOV.UK / WAI-ARIA benchmarks:

| Product | Adopt | Reject |
| --- | --- | --- |
| **GitHub Actions Deployment Protection Rules** | Lead with the concrete operation, environment/scope badge, and concise structured summary rows before Approve/Reject; keep workflow run IDs and payloads in one secondary inspection view. | Do not introduce multi-step modal confirmation dialogs for routine internal actions. |
| **Stripe Workbench / Radar Review Cards** | Pair a single semantic risk/reversibility pill with compact labeled key-value rows (`What`, `Why`, `Impact`) and omit empty metadata rows rather than printing `Not set` / `Not attached`. | Do not replace exact bound parameter inspection with an LLM-rewritten summary. |
| **Kubernetes / Argo CD Diff & Sync Preview** | Co-locate declarative presentation metadata with the resource/action definition rather than scattering per-action conditionals in the UI renderer. | Do not allow presentation metadata to weaken or override server-side consequence or admission checks. |

### Architectural alignment checklist

1. **Deployment contracts:** No public API route, install path, compose
   contract, or migration changes; envelope approve/decline/reraise/status
   endpoints remain untouched.
2. **Canonical identity:** Coworker role attribution continues to come from
   `formatAttentionByline` / `resolveAgentRoleLabel` and viewer-checked target
   names from `loadTargetLabels`.
3. **No parallel utilities:** Reuses `StatusBadge` + central `STATUS_INTENT`
   (`apps/web/lib/ui-model/statusColors.ts`), `Surface`, `EnvelopeDecisionButtons`,
   `coworker-envelope-decision.ts`, and `SOURCE_CATALOG.approvals`. Adds one
   dependency-free leaf type module (`apps/web/lib/tool-approval-presentation.ts`)
   so `mcp-tool-types.ts` stays acyclic.
4. **Rulebook & single source of truth:** Approval presentation lives once on
   the tool's `RegisteredToolDefinition` alongside `consequence` and
   `inputSchema`. A registry invariant test guarantees no descriptor may claim
   `"reversible"` when the tool declares `consequence: "irreversible"`,
   `"outward"`, or `"authority"`, and every `allowedParams` key must exist on
   the tool's `inputSchema`.

### Presentation contract

- **Header:** Plain-language action question (`h3`), semantic risk/reversibility
  posture `StatusBadge` (`domain="approvalPosture"`, `variant="soft"`,
  `textTone="body"`), deadline badge when present, and concise AI attribution
  byline.
- **Primary decision rows (`<dl>`):** Scannable labeled rows for **What**,
  **Why now** (real sanitized reason from descriptor context or
  `envelope.rationale`, never leaking internal IDs or raw tool names), and
  **Impact** (concrete scope and reversibility). Unresolved or unverified
  requests retain explicit material-fact rows and a visible hold recommendation.
- **Controls:** Existing `EnvelopeDecisionButtons`, standing-ruling checkbox
  (when server-eligible), on-behalf flow, and expired-unanswered `Ask again`
  stay outside disclosure with unchanged endpoint bindings.
- **Single flat `Technical evidence` drawer:** Removes the static boilerplate
  `Why am I being asked?` disclosure and replaces the three stacked technical
  blocks with one clean drawer containing:
  1. Human-labeled non-empty request parameters, target (only when named),
     findings (only when present), validity window, and single-request scope.
  2. Compact audit reference (tool name, coworker ID, request ID, accountable
     authorizer, and bound review/backlog identifiers only when attached — no
     `"Not named in the proposal"` or `"Not attached"` filler).
  3. Collapsed `Complete proposed content` (`<pre tabIndex={0}>`) with exact
     literal JSON parameters.

### UX fit review

- **Decision:** `fits-with-guardrails` (recorded under `DI-CC33A7978BBB`).
- **Owning area:** Workspace (`/workspace/inbox`).
- **Primary persona:** Operator/owner deciding coworker requests on mobile or
  desktop.
- **Navigation layer touched:** Contextual card layout and disclosure only; no
  route or nav change.
- **Source truth:** `CoworkerActionEnvelope`, pending `ToolExecution.parameters`,
  `RegisteredToolDefinition` (`consequence` + `approvalPresentation`), and
  viewer-checked `loadTargetLabels`.
- **AI boundary:** Authorize/Decline post directly to the existing envelope
  state-machine endpoints; no prompt is sent and no model-generated prose
  replaces exact parameters.
- **Prototype & plan:** Inert HTML prototype at
  [2026-11-28-decision-first-approval-card-prototype.html](2026-11-28-decision-first-approval-card-prototype.html)
  and ordered implementation plan at
  [2026-11-28-decision-first-approval-card.md](../plans/2026-11-28-decision-first-approval-card.md).

## Answer-first approvals and business decisions — BI-713DF34D, 2026-12-01

### Observed problem

An owner answering two requests the same evening reported that it took a lot
of click-through and boilerplate to reach what needed a yes, and that the
consequences were hard to understand. Measured on fixtures built from those
requests:

- **Inbox card (deep link).** 83 words sat above Authorize, none of which said
  what was being approved. The words being approved (the owner's own recorded
  answer) were inside a closed disclosure. The owner gave up on the card and
  answered on a second screen.
- **Decision record page.** The headline was the caller's whole question,
  about 170 words of record ids, receipts and negative clauses, under tier,
  outcome and risk chips and above caller/token metadata. There was no answer
  control on the page: 211 words and then a link to a second screen.

### Decision

Answer-first, recorded as `DI-DDC19ECBF795` (`answer-first-bounded-brief`,
over `platform-copy-only` and `required-plain-question`):

1. **Order.** One plain sentence (the ask), then four lines: if you authorize
   (or say yes), if you decline or don't answer, can it be undone, limited to.
   Then the control. Why now, recommendation and byline follow the control.
   Ids, tool names, parameters, provenance, caller, token, options and
   doctrine sit in one `<details>` (**Details**) that is closed on arrival,
   including on a deep link. A deep link renders the linked card first.
2. **Who writes what.** The platform writes everything at the control: the
   proposition, what the answer does, the actual scope, whether it can be
   undone, and the material terms.
   - For `record_owner_ruling` the `quote` parameter (the owner's own answer)
     is the proposition, in full and never cut. Its scope comes from the
     review the call actually targets: the registry's
     `resolveApprovalPresentation` reads the decision when the card is built.
     A coworker's proposal shows the owner one review, so it closes that
     review only (see 5). A business review is also published as standing
     business policy when `makeStanding` is set; a Build Studio review never
     is. An unknown target shows no
     presentation rather than the static terms. `materialParams` (the chosen
     option) are shown as exact terms.
   - On a decision page the proposition is the recorded question's own first
     sentence when it is plain (at most 25 words and 200 characters, no raw
     ids). Otherwise it is the recorded question itself, in full, above the
     control.
   - A caller may supply `approvalBrief` `{ask, ifApproved, ifDeclined, limit}`,
     at most 60 words in all, with no raw ids. All four sentences, the ask
     included, are explanation only: they appear after the control,
     attributed to the coworker, and never stand in for a platform line.
   - The brief is refused at the admission boundary every transport shares
     (`governedExecuteTool`, before capability, authority or any approval
     request), again at the coworker authority gate, and in the
     `record_owner_ruling` and `evaluate_org_business_decision` handlers.
     Before normalizing, the id check folds look-alike dashes, fullwidth
     forms, and zero-width and bidi format characters, and it catches ids
     split into any number of pieces by any run of spaces or dashes
     ("BI-00  00AA07", "BI-0 0 0 0 AA07"). The split check applies only after
     a platform prefix, so a standard's number ("ISO 27001", "EN 301 549",
     "NIST SP 800-53") is left alone. Terms that cannot apply are refused before a proposal
     exists: `makeStanding` on a Build Studio review.
3. **What a caller never writes.** Effect, scope, undo, posture and material
   terms come from the registry, the declared consequence and the exact
   parameters only. This keeps the rule above: no model-written summary
   substitutes for exact consequences.
4. **A question with no plain first sentence.** The page says "Your coworker
   needs your answer on this question, as recorded:" and shows the recorded
   question in full above the control, ids included. Truth outranks brevity
   here: the platform cannot shorten a caller's question without writing a
   summary of its own. `evaluate_org_business_decision` refuses a brief unless
   the question opens with a plain sentence, so a caller that writes for the
   owner gets the short form. Review & adjust leads its cards with the same
   proposition.
5. **Answer on the same page.** A WWWD decision waiting for a human answer
   renders the existing capture form on its own record page, with the same
   server action. One rule (`isOpenForOwnerRuling`: the owner-ruling queue
   predicate plus no retraction marker) decides what can be answered or
   closed. The page and Review & adjust offer only those rows. The capture
   action refuses any other row before it writes. The write enforces it too:
   each update, for the answered row and for every matching question one
   answer closes, carries the whole rule plus the stored payload it was read
   with. A withdrawal rewrites that payload, so a row answered, withdrawn or
   moved since it was read changes nothing. If the answered row loses that
   race, nothing is recorded and the owner is told it was already answered or
   withdrawn. The count of questions closed is the sum of the rows the
   database reports it changed. The SQL form and the in-process form agree on
   every row, checked on PostgreSQL by the real Prisma client: nullable
   columns (`gateKey`, `routeContext`) have explicit NULL branches, because
   SQL `NOT (col = x)` is not true for a NULL column and would refuse legacy
   rows the page still offers. An unanswered `humanOutcome` is SQL NULL or
   JSON null (`AnyNull`), and an `outcomePayload` read as null is compared as
   JSON null (the column is NOT NULL).

   An answer closes only what its owner was shown. Review & adjust shows its
   newest 20 open rows, clustered (BI-932C2A81), and each card lists the other
   questions one answer closes. The server signs that list when it renders
   the card (`lib/decision/review-disclosure.ts`): an HMAC over the session
   principal, the selected interaction id, each listed id with a SHA-256 of
   the exact question text shown, sorted by id, and the time issued. The card
   returns that signature, never an id list; a client-supplied id list is
   ignored. The decision page and a coworker's proposal show one question
   and send no list, and their scope line says "This question only."

   On the server the signature is checked first, under the established
   dedicated-key helper (`DPF_DECISION_DISCLOSURE_SECRET` when set, otherwise
   the session secret, with no grace fallback), then its age (30 minutes),
   then that it was issued to the person answering and for the question
   being answered. A listed row then closes only if it is still open under
   the rule above, is in the selected row's profile, still has the exact
   question text the owner was shown, and is still in the selected row's
   cluster. The cluster is re-derived with the page's clustering function,
   the selected row leading as the representative it was on the page, with
   the same exact-lexical fallback when embeddings are unavailable. A row the
   card did not list is never closed, however closely it matches, and no
   `take` limit applies to the write. A missing, altered, expired or
   mismatched list closes the selected question alone, and the receipt says
   that only this question closed and to reload. Otherwise the receipt states
   how many listed questions did not close (already answered or withdrawn, no
   longer open here, or no longer asking the same thing). The signature only
   narrows what an authenticated owner's own answer closes; it grants
   nothing, and it cannot be revoked before it expires, hence the short life.
6. **An explicit choice.** No option is preselected, the recommendation
   included. When options are offered, one must be chosen before the record
   button enables, and the button names it ("Record: Do not allow it").
   Declining is choosing the negative option, never an edit of a default.
   Making the answer standing is a separate checkbox, off by default; when
   checked, the scope line at the control adds publication as business
   policy. This replaces the pre-checked standing toggle of BI-9677364B on
   this form. After recording, the receipt is a polite status region and
   takes focus.
7. **An arrival budget, bounded at input.** Everything before the answer
   control, scored options included, is held to 160 words
   (`ANSWER_ARRIVAL_WORD_BUDGET`) for every decision whose question opens with
   a plain sentence, both on arrival and when ready to submit (option chosen,
   standing box checked; the owner's own typed answer is not counted).
   `evaluate_org_business_decision` bounds what feeds it:
   at most 4 options of 12 words or fewer, and a plain opening sentence of
   25 words or fewer whenever a brief is given (`OWNER_ANSWER_LIMITS`).
   Decisions recorded earlier with longer options, and questions with no
   plain first sentence, are shown in full and can exceed it.

Labels stay **Authorize** and **Decline** on coworker requests (this spec's
rule that neither stage is called approval).

### After (same fixtures)

| Surface | Words before control | Controls before | Clicks to approved words | Screens |
| --- | --- | --- | --- | --- |
| Inbox card, deep link (before → after) | 83 → 80 | 0 → 0 | 1 → 0 | 2 → 1 |
| Decision page, plain opening question with brief | 211 → 77 | 1 → 3 (back link, answer box, standing box) | n/a | 2 → 1 |
| Decision page, every input bound (25-word ask, 60-word brief, four 12-word options) | n/a → 143 | 7 | n/a | 1 |
| Same, ready to submit: option chosen | n/a → 143 | | n/a | 1 |
| Same, ready to submit: option chosen and standing checked | n/a → 147 | | n/a | 1 |
| Decision page, question with no plain first sentence | 211 → 178 (the recorded question in full) | 3 | n/a | 2 → 1 |

The decision page counts rose after independent review, because the platform
now states the proposition, effect, scope and undo at the control. At 390px
with the app stylesheet (page content only, without the app shell), no fixture
scrolls sideways. In the every-input-bound case the record button ends at
781px of an 844px viewport on arrival, at 801px with an option chosen (its
label then names the option on two lines), and at 821px with the standing box
also checked. With the recorded question in full it starts at 825px, inside
the viewport, and ends at 859px, just below it. The standing terms stay explicit at the control:
the checkbox says the answer becomes the standing answer for equivalent
future questions, published as business policy, and the scope line adds
"Also equivalent future questions." when it is checked.

Inside the app shell (real ShellLayout, Header, AppRail and breadcrumb around
the same page content, owner navigation, coworker panel not docked), the
every-input-bound case fits a desktop screen: at 1440×900 the record button
ends at 638px on arrival and in both ready states. The test render drops the
shell's `clamp()` page padding, so add up to 24px (at most 662px). On a phone
it does not fit yet: at 390×844 the header ends at 61px and the stacked
navigation rail at 214px, so the record button ends at about 1127px, below
the first screen. Acceptance
for this change is the route content at 390px and the full shell at desktop;
the phone shell is BI-12EC3794 (compact the stacked rail or keep Record in
view). Human comprehension time is unmeasured until an operator
trial runs.

### Non-goals

No change to authority, binding, fingerprints, expiry, on-behalf or
standing-ruling behaviour. Nothing is auto-approved. The `question` field of
the decision tool is unchanged: it still carries context for scoring.
Requiring a brief would break existing callers, so a missing brief degrades
to the fallback.

## Served check that an ordinary tool's effect is established — BI-5C5DF972, 2026-12-01

### Observed problem

The served approval script (`apps/web/scripts/approval-disclosure-verification.ts`,
run by the UX route sweep) asserted that the discovery-triage card did not
show "Reversibility is not established." After BI-713DF34D the card no longer
renders that sentence, so the assertion could not fail: a card that reverted
to an unverified effect would still pass.

### Decision

The discovery-triage branch fails on any primary-copy wording that says the
effect is not established: `effectUnknown`, `effectNotEstablished`,
`posture.unverified`, or `undo.unverified` as the value of the "Can it be
undone" row. The card text is the same `innerText` read the scenario already
makes, so text inside a closed Details or a hidden element is left out. The
undo value is the `innerText` of the row's own `dd`, read in the page, so text
the value keeps inside a closed Details does not count. Visibility is judged on
the undo term and value elements themselves: either one hidden by `display`,
`visibility` or `opacity` makes the row absent. Styling on elements inside the
value is not judged. The read skips extra terms but stops at another
recognised row label, matched by its markup text so that a hidden label still
counts, and a value is never borrowed from the next row.

The per-card checks are one function, `checkInitialCard`, called by the
scenario loop. Before the scenarios run, `verifyInitialCardChecks` drives that
same function in headless Chromium against seventeen local card fixtures. A
known effect must pass, and so must each wording kept only inside a closed
Details, in a hidden row, under a hidden label, as a hidden or transparent
value, inside a closed Details within the undo value, or before a hidden
next-row label. Each wording on view
must fail, as must an undo value read past an extra term or after a hidden
row. The served run records the number of fixtures it actually mounted and
checked as `initialCardSelfTest`.

`verifyScenarioRunner` then drives the scenario runner itself offline. CI
identity, the signed-in owner, fixture records and result files are stubbed
through one `ScenarioBoundaries` object; the browser, pages and checks are the
runner's own. Every fixture must mount before the first scenario page opens,
and a visibly bad first discovery-triage card must stop the run with the
triage failure before anything is measured or written. The served run starts
with this guard, and `--self-test` runs both without a running install.

Whatever the run acquires is released on any throw, last acquired first:
envelope removal, then the scoped fixture cleanup, then the browser, then the
database connection. Each release is attempted even when an earlier one
throws, and the run's own error is the one reported. A release error fails a
run that otherwise passed, so a cleanup failure never leaves a passing
receipt. Unit tests drive the served binding over a mocked database and
session with a failed browser launch, a failed first result write, and a
failed envelope removal.

### Non-goals

No change to card copy, budgets, fixtures, authority or the scenarios
themselves.
