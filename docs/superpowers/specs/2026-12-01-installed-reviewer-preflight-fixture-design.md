---
status: draft
---

# Installed reviewer preflight fixture

BI-3C9C3D46 · WC-D3341942 · research receipt `initiative-4f75ae0e-1341-44e9-bc43-24edf05e55b6`.

## Scope and evidence

**OBJ-1:** An authorized verifier can exercise the installed review preparation and verdict fences on an exact synthetic current head without invoking a model, then read back one durable disposition for each required role.

At `6a864425fbb769547707b38832b61171cf2c5979`, `dispatchRoutedSemanticReview` in `apps/web/lib/change-review/routed-semantic-review.ts` constructs the reviewer and specialists at lines 89–105 and immediately invokes `routeAndCall` at lines 107–151. Calling that function is not a no-provider fixture. `previewRoute` in `apps/web/lib/inference/routed-inference.ts:309–319` sets `skipRecipe: true` and supplies an optional screening prompt. Its answer is not equivalent to full review preparation. The installed-operation gap is recorded in `cmx404vrn16500es4luwjn9bw`.

This bounded slice does not change reviewer policy, allow a new provider, reopen expired review, or prove automatic dispatch or merge. Keep broader BI acceptance open until separately witnessed. In particular, the existing BI acceptance says:

> Exercise an unavailable reviewer followed by verified recovery on the exact PR head. Confirm an eligible independent reviewer publishes a verdict. Test required and advisory policies separately and verify the merge queue and displayed reason agree.

The no-provider fixture supplies only the pre-dispatch and negative-verdict evidence for that objective. The ordinary independently authorized review and protected-queue evidence remain separate.

## Ordered fix

1. **REQ-1 / FLOW-1 — Share the real contract.** Add Red coverage for differing generic-preview and production inputs. Extract role construction and request-option construction from `routed-semantic-review.ts` for ordinary review and the fixture. Exercise Change Reviewer plus the one required specialist for the fixture's fixed content scope, each with the actual system prompt, context calculation, screening, workload class, budget and payload ceiling. Do not relax any contract so the fixture can pass.
2. **CON-1 / FLOW-2 — Stop before transport.** Expose a narrow, authorization-checked installed fixture using server-owned, non-sensitive input. Reuse the routing preparation and effective policy up to the transport boundary, not the generic preview. First audit the recipe, suitability and screening preparation for provider-capable operations. Prove they cannot call providers on the fixture path and fail closed on any unproven preparation rather than silently skipping normal policy processing. Reject arbitrary packet input, caller-trusted head or role overrides, and any request outside the admitted fixture. Return minimized per-role dispositions, never provider credentials, prompts or candidate source.
3. **CON-2 / FLOW-3 — Keep evidence distinct.** Use existing case evidence, exact repo/head/role binding, and idempotency. Re-read current head before finalizing a disposition. An eligible endpoint is not a reviewer verdict. A typed exclusion records reason, accountable owner and event to recheck, and remains valid test evidence when no endpoint is eligible. A malformed test verdict stays inconclusive. Stale head yields no current acceptance, no replay and zero dispatch. Do not write a genuine review result, GitHub status, or authorization through this path.
4. **VER-1 — Prove the bounds before shipping.** Add tests for same real contract, both roles, per-role exclusions, unauthorized fixture access, attempted cloud and local transports, malformed verdict, head change between reads, and duplicate fixture execution. Assert zero provider attempts with an independent transport assertion, not by absence of warning logs. Check the ordinary review path still dispatches only under its existing gates. Run scoped tests then the exact merged-tree gate and protected review. If preparation cannot be isolated without changing ordinary review semantics, stop on that design issue rather than exposing a partial preview as proof.
5. **VER-2 — Verify on both installs.** After gated merge and promotion, run the native live preflight against the containing merge SHA on Mac and Windows. On each host use an ordinary authorized installed fixture, not a source-only or mocked test. Record served SHA, case and fixture receipt, two per-role results, independent zero-attempt readback, malformed verdict inconclusive, and stale-head no acceptance. Use the existing Windows verifier. If the fixture or its admission is missing on either install, report the exact hold and do not count that host as passed.

## Failure and rollback

Contract drift, a stale head, absent role, unreadable routing evidence, or any potential provider attempt must leave a typed hold or refusal, never success. The fixture must be removable without changing normal routing, published review status or protected merge policy. If the shared preparation regresses ordinary review, revert the whole bounded slice through the usual protected path.

## Backlog coverage

Atomic slice under BI-3C9C3D46. The fixture contract, installed access and evidence are not independently shippable because a fixture without its zero-transport and head checks cannot establish the acceptance witness. The immutable plan coverage receipt is recorded separately by the platform after publication of this exact artifact.
