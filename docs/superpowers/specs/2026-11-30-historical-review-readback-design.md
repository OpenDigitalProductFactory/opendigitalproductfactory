---
title: Historical initiative review readback after Workroom progress
status: draft
backlog: BI-5CB57A07
---

# Historical initiative review readback after Workroom progress

## Observed failure

E2 policy BI-652100C7 architecture task 6A2BEABB1732 became unreadable through
its exact original-owner result after WC-F0ABA5FD moved from 7ac7cbef6eea to
a02772db3b0d. The only change was adding a plan file, and the reviewed
policy blob stayed f5eb6210c94a183a766210a0119bcbf67ba3f118. Current result
reports `current-original-owner-content-access-required`. The original
request is intact and uncertain. This repair restores visibility, not a
verdict or permission to run it again.

## Design grounding and boundary

The [Initiative Readiness runbook](../../architecture/initiative-readiness-runbook.md)
already separates a historical task's artifact from the current Workroom
source. Keep the existing TaskRun and result carrier. The public result read
may report original, bounded evidence if the original human and canonical
coworker still have current token scopes, grants and content admission for
the same Workroom, repository, branch and item. Both source identities
must be well formed, the saved artifact must still match the immutable
request, and the caller must pin the exact saved request digest.

Keep the live-head check in all dispatch, recovery, reassessment and writer
lanes. Classify a past-head projection explicitly as historical and do not
surface it as a current approval action or gate verdict. Receipt identity,
scope binding, before/after authorization checks, redaction and output
bounds remain enforced. No task state change, writer, replay, data
migration, new permission or new route is introduced. Treat possible
same-obligation re-dispatch across head drift separately in BI-7906C73E.

## Acceptance

- AC-HISTORY: Exact owner-authorized tasks/result for a real prior head on the same admitted room returns bounded historical evidence without authorizing any action.
- AC-DENY: Wrong original human/coworker, lacking present content/scope, moved room subject, foreign repository or branch, and malformed or conflicting immutable binding stay denied or unknown. Historical receipt is never represented as a current gate verdict.
- AC-NO-REPLAY: Existing execution-sensitive callers remain fail-closed on stale head and no writer, dispatch, retry, rekey or settlement side effect occurs. Test source and verify on the containing canonical runtime via read-only E2 architecture task lookup.

## Ordered fix plan and traceability

One atomic delivery under BI-5CB57A07. Separate execution and history checks
within the existing reader. An explicit read-only operation may select
historical readback, while its default stays exact-current for internal
callers. Use `mcp-task-original-result.ts` and `mcp/tasks-lifecycle.ts` with
their existing tests. Confirm affected-scope and docs impact before edits.

- CONTRACT-HISTORY: exact request digest, authority, item and Workroom remain
  bound before and after collecting evidence.
- FLOW-HISTORY: exact tasks/result exposes bounded original evidence after an
  unrelated head change, with no recovery or approval action.
- VERIFY-HISTORY: reproduce AC-HISTORY red on the old behavior, then green.
  Exercise AC-DENY and AC-NO-REPLAY regressions plus the current-head read.
  Run affected tests, typecheck, DCO and normal delivery gates. Verify the
  deployed remedy with the observed E2 TaskRun without submitting a review.

## Backout

Revert only the bounded historical read behavior through the same governed
release path if authorization or evidence projection regresses. Do not
rewind Workroom source or alter historical tasks as a workaround.
