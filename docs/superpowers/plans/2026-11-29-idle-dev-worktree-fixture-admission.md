---
status: draft
---

# Idle DEV worktree fixture admission

BI-8E153310 implements the bounded fixture admission needed by BI-FCEB5C22.
The existing design amendment is under §3 of the GPP worktree provisioning
spec. Author research receipt is initiative-f276c35c-9093-410c-a746-8bd55c9602cf.

> **For agentic workers:** execute this plan one independently reviewable backlog item at a time — one BI, one branch, one PR. Use `dpf-tdd` for red-green implementation, `dpf-local-merge-ci-before-push` plus the plan's completion gate before any success claim, and `dpf-pr-with-dco` for handoff.

## Acceptance

- AC-IDLE-1: An otherwise-authorized DEV caller without the exact one-use admission is refused before provisioning. Existing source-inquiry remains refused under AC-WPG-1/2.
- AC-IDLE-2: An authorized issuer binds one reservation to the authenticated operator, current DEV installation, public repository, canonical path, branch, base and head, exact permitted operation and expiry. The governing provision and attach path consumes it once and returns a durable receipt; an exact replay reads the original disposition without a second checkout.
- AC-IDLE-3: Stale, foreign, production, changed-source and broadened calls refuse before mutation. Fixture setup does not create or enqueue a runner, Workroom task or provider operation, including after restart or replay.
- AC-IDLE-4: On authorized Windows DEV, a single supported idle T3 existing_worktree attachment returns the exact reserved path, branch and pins, no message or provider run, and unchanged Git worktree inventory after attachment. Record the result against BI-FCEB5C22. This does not prove S8 or authorize BI-A77BCB15.

## Sequence

1. **FLOW-IDLE-GATE / VERIFY-IDLE-RED.** Under ordinary exact test scope,
   run a fixture against the existing provision gate with a known DEV delivery
   shape and no idle admission. Assert typed refusal before effects for this
   fixture purpose. It currently reaches ordinary worktree admission. Keep
   the existing source-inquiry refusal and normal delivery as controls.
   Start with `apps/web/lib/gpp/worktree-provision-reach.test.ts`.
2. **CONTRACT-IDLE-ISSUANCE / FLOW-IDLE-CONSUME.** Under exact implementation
   scope, bind authority at the existing Workroom/GPP gate, with the existing
   receipt and source path contract. Only an authenticated actor with current
   exact issuance authority may issue the admission. Current grants remain
   required. Verify receipt CAS and replay by reservation, purpose and exact
   checkout identity. Keep ordinary adoption and the fixture effect path
   separate so setup cannot enqueue or start work. Primary candidates are
   `worktree-provision-admission.ts` and `worktree-provision-gate.ts` under
   `apps/web/lib/work-capsules`; claim any necessary consumer only after proving
   the named path and resolving its impact contract. No general new grants,
   shared Drive/pack change, or unshaped fallback.
3. **VERIFY-IDLE-RECOVERY.** Exercise concurrent consumption, duplicate delivery,
   tampered pins, revoked issuer, expired or production admission, and crash
   before/after filesystem creation. Reconcile original checkout identity
   before retrying. Run the exact graph-linked tests and guards on all changed
   paths, including worktree and Workroom command receipt controls as applicable.
   Record derived doc-index and doc-impact dispositions, then use ordinary
   exact-tree gate, independent acceptance and protected delivery.
4. **VERIFY-IDLE-ATTACH.** After the exact served Windows DEV issuer can bind
   the one-use reservation, capture installation, operator/issuer, branch,
   base, head, canonical path and initial Git inventory. Provision once and
   attach the exact checkout to one idle T3 thread using supported
   `existing_worktree` with no message. Capture actual thread idle/no run,
   unchanged pins and no second checkout. No PROD or alternate fixture.

## Backlog coverage

One atomic deliverable on BI-8E153310. The gate without no-effects recovery
cannot ship as an idle fixture, and a T3 fixture without that gate would not
satisfy the authorized purpose. No downstream BI can substitute for this
receipt. Record immutable live coverage against the published plan revision
before implementation handoff.

## Risk and rollback

A false admission could reach ordinary Workroom setup, and an ambiguous
replay could create a second checkout. Keep the idle path default-denied
and stop on ambiguity. Roll back by disabling issuance of new idle fixture
reservations and settling or expiring existing exact receipts. Do not alter
ordinary worktree admissions, room grants, or unrelated checkouts.
