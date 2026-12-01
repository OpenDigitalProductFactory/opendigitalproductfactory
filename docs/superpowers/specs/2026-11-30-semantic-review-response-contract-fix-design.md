---
status: draft
---

# Semantic review response transport fix

**Backlog item:** BI-3959B73A

## Evidence and design grounding

Review TR-GATE-19FDD96C1FF146E00CC76800 for BI-5CB57A07 never dispatched.
The two RouteDecisionLog rows cmx2pqb8z0gmo0ekhvchxovw7 and
cmx2pqb950gmp0ekhke2024uw each record 20 missing structuredOutput exclusions
and 27 active quota holds. The route does not need a provider schema.
The request prompts for JSON, receives completion text, and
parseSemanticReviewResponse validates it before use. The current activity
JSON shape constructs an empty provider schema in route-contract-builder
and asserts strict schema mode again in harness-recipe and execution-plan.

This extends [prompt-only review routing](2026-08-26-prompt-only-semantic-review-routing-design.md)
and the [shared reviewer control](2026-07-27-shared-change-reviewer-control-design.md).
Reuse ActivityContract's existing text shape to describe the transport
accurately for this caller. Keep the JSON prompt and fail-closed parser as
the verdict contract. No shared router default, capability profile, schema,
quota hold, sensitivity clearance, spending control, or independence rule
changes. Roll back by reverting this single delivery commit.

## Objective and acceptance

**OBJ-RRC-001:** Route both review branches according to the completion
features they actually use without weakening the verdict contract.

| Acceptance | Objective | Observable behavior |
| --- | --- | --- |
| AC-RRC-001 | OBJ-RRC-001 | Change Reviewer and Architecture Guardrail build a non-strict text request and can use an otherwise eligible endpoint without provider-enforced JSON. |
| AC-RRC-002 | OBJ-RRC-001 | Full valid JSON is parsed as before and malformed or truncated output cannot yield a passing review. |
| AC-RRC-003 | OBJ-RRC-001 | Provider-schema callers still demand structuredOutput and review retains its existing output allowance, role fan-out, data clearance, residency and quota checks. |

## Ordered implementation plan

- Write the failing real request-contract regression for the two review
  branches and use the pipeline fixture to show the same endpoint excluded
  by provider schema mode but admissible for text. Assert the existing
  parsing, malformed and truncation outcomes.
- Change only the semantic-review caller's transport shape and clarify why.
  Run the review, route-contract, execution-plan and eligibility tests.
- Run package typechecks and the exact integration gate. Use independent
  semantic review or the existing audited bounded infrastructure-recovery
  procedure. Verify supported publication and served deployment before
  reading the waiting code-review task. No replay of original E2.

**CONTRACT-RRC-001:** Transport-level schema enforcement must be used by
the caller before it can exclude endpoints. **FLOW-RRC-001:** Build the
route, run the required branches, and validate each completion before
producing the merged verdict. The failing test, caller change, and
compatibility checks form one atomic deliverable mapped to BI-3959B73A.
