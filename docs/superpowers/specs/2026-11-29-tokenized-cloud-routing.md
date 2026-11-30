---
status: active
---

# Tokenized cloud routing for coworker work

Status: author-submitted canonical design candidate; independent approval,
implementation and live validation remain outstanding.
Owner: BI-7903B3E2 / WC-6D8EAB3F.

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

## Author disposition of IF-E9AB5D82B2B469BC

The author selects this document as the single design candidate for this item,
replacing its earlier exploratory draft status. This is an author submission,
not a passing review or an approved scope baseline. The independent design-spec
gate evaluates whether this is a complete canonical design; the subsequent
spec-approval gate approves its scope and mints the baseline. Neither depends on
the author claiming that approval already exists. The finding remains open until
an eligible reviewer disposes it against this corrected immutable artifact.

The decisions below bind the candidate: use existing classifier/PDP/PEP and
recipient-authorized restoration; no new router, no unconditional cloud escape,
no authority from request prose, no real-data pilot. AC-1 through AC-5 remain
unchanged. Prior failed writes and the completed FAIL receipt are retained.

## Concrete integration contract

The first workflow is a private authenticated coworker drafting turn with one
authorized synthetic account/contact subject. The server resolves the acting
human and coworker from the authenticated invocation and resolves the subject
from the authorized retrieval result. A subject-free arbitrary text turn cannot
invent an account binding merely because it contains an email address.

The input owner passes responseRehydration with that actor, coworker-assistance
purpose, private-customer surface, subject and exact covered message paths.
createRoutedInferenceScreen performs the existing authorized transform and
re-screens its result; provider dispatch uses only that returned payload.
The output owner invokes the existing response-rehydration PEP with fresh actor,
subject access and policy-version evidence before rendering or retaining the
restored reply. A changed recipient or policy, missing map or failed provider
cannot restore. No plaintext or token map enters a route receipt. Streaming must
buffer protected output until this response check; partial tokens are not
rendered or restored incrementally. Follow-up history uses authorized restored
text and receives a new screen rather than reusing a prior permit.

Classifier repair must require evidence of an actual value/fact for the three
generic design cases, while preserving genuine possessive employee facts,
structured hints and mixed data. It must not exempt a request on the presence of
words such as template or synthetic. Existing semantic-memory masking and all
four routing constraints must use the same evidence distinction. Any broader
policy change requires a separate scope decision.

DPF2 EQ/ES supplies comparison cases, not runtime authority: its current contract
describes synthetic outgoing/restore fixtures, versioned company rules and
residue limitations; ES does not lower restricted data. No DPF2 fixture success
is counted as DPF adapter acceptance. This pilot tests the DPF path above under
its own PDP with synthetic data only.

## Objective and evidence

**OBJ-1:** Ordinary discussion must not consume the only local GPU because it names an HR
domain. Protected values may use an external model only after the existing PDP
authorizes a covering transform, and restoration must remain recipient-bound.

At source d0869dbd068eb8c9fa75f596da154c36aec29e25, five synthetic seam tests
execute: three ordinary schema/workflow/template requests incorrectly return
local-only; a concrete employee compensation record stays local-only; a contact
value with recipient-bound responseRehydration is tokenized and allowed. Without
that binding, the contact remains untransformed. This is correct fail-closed
behavior for an unbound request, but no production coworker caller supplies the
binding: source occurrences are limited to option declaration, forwarding and
screening consumer. No adapter invocation or live success is inferred.

Windows trace f7e5ad6f7ed4d664fd38f69bda65eb9b, decision
cmx29yba30owc0en2eavvx2o2, screen screen_25ce88fbb909a51c and PDP ddp_ddc810fc
show a public current turn inferred employee-record-text, then local-only.
The raw message was not inspected; the exact live false positive remains
unproven. The separate provider_error fallback is not explained by this case.

## Existing work

- BI-67CAF494 shipped bare-payroll precision; it intentionally retained the
  broad employee phrases involved here.
- BI-12CD3010 / PR6601 shipped committed-review prose handling. Its historical
  approval recovery is separate and must not be replayed for this repair.
- BI-40EF7C44 shipped origin labels and records rejected broad demotion and
  instruction relabeling approaches. Preserve genuine data in briefings/history.
- BI-F9E1A9CB owns uncovered source masking. Do not silently absorb its scope.
- This existing BI owns the synthetic tokenization/restoration pilot, not blanket
  permission to export all data or change provider policies.

Reuse the July 26 pre-dispatch routing and July 27 response authorization plans,
the current classifier/PDP/PEP, maskForContext, token vault and response PEP.
DPF2 company-rule EQ/ES compatibility still needs a current source comparison.

## Proposed acceptance and sequence

| Acceptance ID | Objective IDs | Statement |
| --- | --- | --- |
| AC-1 | OBJ-1 | Classifier distinguishes generic HR design discussion from concrete employee values. Preserve structured hints, explicit floors, mixed content, possessive employee facts and real record values. A word such as schema or synthetic must never exempt a paragraph containing actual protected values. Reconcile prior invariant tests explicitly; do not simply demote every match. |
| AC-2 | OBJ-1 | One existing private coworker drafting workflow derives actor, purpose, surface and subject bindings from authenticated server context and authorized data provenance. Request text cannot supply its own authority. Reuse the route option and response PEP rather than a second tokenization pipeline. |
| AC-3 | OBJ-1 | Actual adapter payload carries allowed text and placeholders only; authorized output restores values. Wrong recipient, expired/altered token, revoked authority, failed provider and mixed sensitive content deny unsafe restoration/egress. No raw values or token maps in telemetry. |
| AC-4 | OBJ-1 | Safe receipts distinguish no mask obligation, no transformation, missing restoration binding, unsupported coverage and materiality refusal. Record bounded reasons, not payloads, and use those reasons to explain local routing. Tokenizer availability alone is not transformation evidence. |
| AC-5 | OBJ-1 | Verify synthetic cases on the canonical governed nonproduction Windows release and actual eligible cloud adapter. Record release identity, joined routing/transform/restore evidence and local-only cases with reasons. Preserve provider eligibility, quotas and fallback boundaries. Stop on denial. |

Implementation order: classifier reproduction and narrow precision repair;
authorized coworker input/output binding; safe transformation diagnostics;
negative tests and actual adapter pilot; protected merge, canonical release,
Windows acceptance and DPF outcome reconciliation. Map independently shippable
repairs to existing carriers before implementation; this draft is not coverage.

## Current boundary

Design admission IRD-65DBD4E46DC1; research receipt
initiative-b910437d-ee58-42d7-8056-ba950ef9b8fc. No implementation admission,
independent design approval or canonical plan coverage yet. Funding owner profile
mark-dpf-platform-v1 exists, but this room reports funding allocation unresolved.
No new spend, live policy change, raw-data export, original-operation replay,
release or successful runtime acceptance has been performed.

## Scope notation correction

The existing objective is now marked OBJ-1 and the unchanged AC-1 through AC-5
statements use the canonical scope table. This corrects the spec-approval
preflight manifest-invalid refusal; it adds or removes no delivery obligation.
Design and architecture PASS receipts on 7f6b0ed remain historical evidence,
not a claim that this new immutable artifact is independently approved.
