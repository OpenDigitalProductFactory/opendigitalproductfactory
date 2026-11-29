# Tokenized cloud routing for coworker work

Status: draft; implementation and live validation not approved or complete.
Owner: BI-7903B3E2 / WC-6D8EAB3F.

## Objective and evidence

Ordinary discussion must not consume the only local GPU because it names an HR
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

1. AC-1: Classifier distinguishes generic HR design discussion from concrete
   employee values. Preserve structured hints, explicit floors, mixed content,
   possessive employee facts and real record values. A word such as schema or
   synthetic must never exempt a paragraph containing actual protected values.
   Reconcile prior invariant tests explicitly; do not simply demote every match.
2. AC-2: One existing private coworker drafting workflow derives actor, purpose,
   surface and subject bindings from authenticated server context and authorized
   data provenance. Request text cannot supply its own authority. Reuse the
   route option and response PEP rather than a second tokenization pipeline.
3. AC-3: Actual adapter payload carries allowed text and placeholders only;
   authorized output restores values. Wrong recipient, expired/altered token,
   revoked authority, failed provider and mixed sensitive content deny unsafe
   restoration/egress. No raw values or token maps in telemetry.
4. AC-4: Safe receipts distinguish no mask obligation, no transformation,
   missing restoration binding, unsupported coverage and materiality refusal.
   Record bounded reasons, not payloads, and use those reasons to explain local
   routing. Tokenizer availability alone is not transformation evidence.
5. AC-5: Verify synthetic cases on the canonical governed nonproduction Windows
   release and actual eligible cloud adapter. Record release identity, joined
   routing/transform/restore evidence and local-only cases with reasons. Preserve
   provider eligibility, quotas and fallback boundaries. Stop on denial.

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
