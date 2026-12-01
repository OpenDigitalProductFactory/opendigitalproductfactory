---
title: "Enable the exact E2 present-assessment policy"
status: draft
backlog: BI-652100C7
---

# Enable the exact E2 present-assessment policy

> **For agentic workers:** execute this plan one independently reviewable backlog item at a time — one BI, one branch, one PR. Use `dpf-tdd` for red-green implementation, `dpf-local-merge-ci-before-push` plus the plan's completion gate before any success claim, and `dpf-pr-with-dco` for handoff.

Design: [E2 exact present spec assessment](../specs/2026-11-30-e2-present-assessment-policy-design.md).
The immutable policy is not authority until independently approved and
retained. The scope is atomic: the decoder alone would expose an unusable
policy, while changing admission or lineage without the exact decoder would
be unsafe. Every phase below maps to BI-652100C7. BI-A3D63948 is the affected
subject, not an additional implementation deliverable.

## 1. Pin the authorization and prepare the failing tests

- Requirement references: OBJ-E2-POLICY, AC-E2-P1, AC-E2-P2, AC-E2-P3,
  AC-E2-P4.
- **CONTRACT-E2-POLICY** — signed and retained E2 authorization artifact,
  fixed authorization item, subject, gate, original digest and one allocation.
  Keep the approved spec bytes unchanged as the branch advances.
- **FLOW-E2-ISSUE** — normal bounded spec-approval recovery reads the approved
  E2 item and exact existing room, resolves the current baseline and original
  owner, and issues a packet without allocating or dispatching the assessment.
- **VERIFY-E2-POLICY** — existing consent and S5 fixtures remain unchanged;
  E2 fails before implementation and succeeds only for the exact tuple.
  Wrong gate, digest, subject, authority source, document, baseline, room or
  original requester refuse. No template or generic run-all path may pass.

Before editing code, claim the exact files and consume the Workroom's
change-impact contract. Resolve every required test, guard and documentation
impact. The docs-only impact contract does not classify the future code diff.

## 2. Implement the shared exact shape and transactional fences

Add the closed E2 version in `mcp-task-reassessment-policy.ts`. Keep legacy
formats, document-byte and digest validation, and cap semantics unchanged.
In `mcp-task-review-reassessment.ts`, validate the exact authorization
item, original digest and source/room binding with the existing retained
policy and lineage reader. Reuse the same shape validation in
`mcp-task-reassessment-admission.ts`. Align the single-assessment branches
in `mcp-task-reassessment-lineage.ts` and `mcp-task-reassessment-authority.ts`
so every consumed allocation remains visible across aliases and keys.
Reuse the existing current actor, qualification, capture, reservation and
writer fence. Do not relabel E2 as S5 or treat a version increase as a generic
permission.

Run the affected policy, admission, lineage, worker and capture tests and
the existing PostgreSQL concurrent-admission controls. Run both web
TypeScript programs and the applicable source gates. Verify a second
allocation, ambiguous lineage or stale current authority cannot qualify;
no rejected fixture may publish a writer receipt. Runtime-bound evidence
must come from the approved test environment and canonical served revision,
not from a live write or a source-only test.

## 3. Publish, enable and verify issuance

Use normal DCO/PR, protected queue, and governed release paths. Verify the
containing served install and that the exact policy baseline remains approved
and retained. Use normal same-owner E2 Workroom reconciliation for actual
verification if its expired lease blocks the current issuer projection.
Call the bounded E2 `get_backlog_item` issuer with the exact Workroom,
`spec-approval` and BI-652100C7. Check the returned packet has the right
reviewer lane, workroom, source, original request link and accepted policy
baseline. Do not submit it. Read the original by saved digest to verify its
state was not changed. Treat a route refusal as a failed issuance
verification with the exact predicate reported, not as a successful enablement.

## Risks and backout

A broadened decoder, task cap or changed authorization locator could expose
other held reviews. Concurrent admission or alias drift could allow double
allocation. Regression controls close both paths. On an unexpected result,
hold issuance through the canonical owner and keep the original and any
evidence intact. Do not manually edit task rows or restore to a binary
lacking the generation fence. No schema migration or separate service.

## Backlog coverage

The sole independently deliverable outcome is BI-652100C7. Phases 1–3 are
internal sequencing on one deliverable, not independent changes. The Workroom
must record and verify server-issued coverage on these immutable plan bytes
before implementation is admitted.
