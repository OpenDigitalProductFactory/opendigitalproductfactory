---
title: "E2 exact present spec assessment"
status: draft
backlog: BI-652100C7
---

# E2 exact present spec assessment

## 1. Decision and current boundary

Enable DPF to issue a single present spec-approval assessment request for the
frozen E2 design. This is not recovery of the original review execution. The
operator directed approval, enablement and verification of request issuance in
BI-652100C7 activity `cmx2m70b905x60epkmqayfpqz`. This direction does not
substitute for an independent approval receipt or authorize submission of an
assessment. The original owner readback is `input_required`, unknown,
nonresumable and not replayable. Evidence cannot attribute its launch, close
all descendants or exclude late effects. Its rejected writer invocation is
not a terminal settlement or a successful write.

The existing [restricted present-assessment design](2026-10-16-original-initiative-review-settlement-design.md)
and [issuer runbook](../../architecture/initiative-readiness-runbook.md#a-present-assessment-authorized-by-an-approved-policy)
govern capture, retention, qualification, transaction and restore behavior.
BI-7906C73E remains the shared mechanism. The E2 design and delivery Workroom
are not modified by this amendment.

## 2. Exact subject

| Identity | Required value |
| --- | --- |
| Authorization subject | BI-652100C7 |
| Assessment subject and room | BI-A3D63948 / WC-557937A2 |
| Gate | `spec-approval` only |
| Artifact | [E2 design](2026-11-12-delivery-engine-v2-design.md) in OpenDigitalProductFactory/opendigitalproductfactory |
| Commit | `b96ed566d50b603fd402305edf81aeb835a6f4fe` |
| Git blob | `f006acb3ade962caa6af61589af100660fbb1d3e` |
| Original task | `TR-MCP-b2F1dGgtZmFtaWx5OmMwYTQ3N2JmLTg0NjAtNDcyZC1hZWYzLWU5ZjQzMDBiYWJjNg-4FF90EF8BEA7` |
| Original request digest | `80aa6de75a96d506ce9929be59a5cd3fdb0582cccf3338af49baa34cfef6b46b` |

A different room, source version, gate or original lineage refuses. The
assessment still requires current issuer and reviewer authority plus an exact
baseline expectation from the server. A genuine already committed winner is
reconciled first. No policy migration follows source drift.

## 3. Policy and implementation boundary

Use a new closed version of the existing policy decoder for this exact subject.
Keep the v1 consent and v2 S5 shapes and their canonical bytes unchanged. Recognize
the E2-only version in the single validator shared by immutable policy read and
transaction admission. Do not add a wildcard, administrator override, second
task ledger, access path, provider or deployment actuator.

The block below is candidate authority data, not an approval. It is inert until
DPF retains these exact bytes with a current independent spec-approval baseline
and the compatible worker, admission and writer are canonically deployed.

```review-reassessment-policy-v3
{
  "schemaVersion": 3,
  "subjectItemId": "BI-A3D63948",
  "maxAssessments": 1,
  "historicalConsumption": "retain-unknown",
  "currentLimits": "normal-recorded",
  "originalReplay": false,
  "operatorEvidenceActivityIds": ["cmx2m70b905x60epkmqayfpqz"],
  "requirements": [
    {
      "gate": "spec-approval",
      "originalRequestDigest": "80aa6de75a96d506ce9929be59a5cd3fdb0582cccf3338af49baa34cfef6b46b",
      "maxAssessments": 1
    }
  ]
}
```

One accepted allocation across all keys, families and reviewers is the ceiling.
Pending, refused-at-qualification, failed, cancelled and uncertain accepted
work consume it. Preserve unknown historical consumption and all applicable
current budgets, provider restrictions, availability and actor grants.
Retain the old effects as unresolved and require the existing generation fence
against future publication. Do not claim that quarantine settles old effects.
Any actual assessment is a separate authorization and requires the existing
restricted execution capture/seal and canonical writer fence.

## 4. Research and design grounding

The shared design compares AWS Step Functions redrive and Temporal Activity
idempotency with DPF's evidence and authority requirements. Reuse their useful insistence on
stable execution identity and auditable lineage. Do not carry over a redrive,
reset, replay, budget refresh or deadline reset into an execution-uncertain DPF
review. The closer local comparison is BI-5EF67818, which added a closed S5
single-assessment shape without widening consent policy. S5's exact change is
precedent for decoder and admission composition, not authority to borrow its
subject or allocation. Holding indefinitely without a recoverable original
owner does not create a new unsafe effect, but yields no way to assess the
present design. Broad subject admission affects unrelated historical reviews
and is outside scope.

Ground changes on `mcp-task-reassessment-policy.ts`,
`mcp-task-reassessment-admission.ts`, and the retained baseline/lineage reader in
`mcp-task-review-reassessment.ts`. Follow the existing independent initiative
review packet contract and the [MCP authorization runbook](../../architecture/mcp-tool-authorization-runbook.md#explicitly-authorized-present-reassessments).
No new product standard is introduced by adding a named policy shape.

## 5. Objectives and acceptance

**OBJ-E2-POLICY:** DPF can issue the exact E2 present spec-assessment request
under an independently approved policy, without rerunning or settling the
original review.

| ID | Objective | Observable acceptance |
| --- | --- | --- |
| AC-E2-P1 | OBJ-E2-POLICY | Exact v3 E2 shape is accepted; duplicate keys, substituted subject, gate, digest, artifact or unauthorized policy source refuse. Existing consent and S5 stored bytes remain compatible. |
| AC-E2-P2 | OBJ-E2-POLICY | Independent retained baseline, reviewer independence, original requester, current Workroom content access and exact source/lineage are enforced. Missing or conflicting evidence refuses. |
| AC-E2-P3 | OBJ-E2-POLICY | Concurrent admission never accepts a second assessment and never reopens the original. Current declared limits, restricted Q/E capture and late-writer fences remain unchanged. |
| AC-E2-P4 | OBJ-E2-POLICY | On the containing served revision, the bounded issuer read with BI-652100C7 returns one complete E2 spec-approval packet. Verify its binding and non-allocation without submitting it. The same original readback remains held and nonreplayable. If DPF refuses, record the actual reason. |

## 6. Sequencing and compatibility

Publish and independently approve this immutable candidate; record plan
coverage before implementing. Use the existing combined decoder/admission,
lineage, capture, retention and writer tests. Include a failing exact-v3
acceptance and wrong-digest rejection, negative ownership checks, concurrency
controls and the regression cases for existing v1/v2. Merge and deploy only
through normal DPF delivery. Verify issuance with a read-only Workroom-bound
call to `get_backlog_item`; use its exact server-issued binding as evidence,
never as authority to submit. If room liveness blocks the read, reconcile it
through the existing same-owner Workroom route for actual verification work.

No data migration, executable rollback action or alternate install is added.
Older code refuses the new block. Do not use a fallback binary lacking required
effect fences after a candidate has been admitted. Renewing, approving,
canceling or replaying the historical review is out of scope.
