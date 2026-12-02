---
status: ready
backlog: BI-8E42D349
source-base: e5d13a17d6f43d79f731ae029360ff61ea17293d
---

# Deliver the synthetic pilot's exact Workroom-result join

The [join design](../specs/2026-12-02-dpf-pilot-exact-workroom-result-join-design.md) applies the [parent design and pilot](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/c10eadeb18361aee1891d99b465ef89be01ecffc/docs/superpowers/plans/2026-11-29-dpf-related-result-composer-windows-pilot.md) to Work Management's missing live callers and the ordinary signed-in receiving read. Only an exact accepted placement can be offered in the related adopter-follow-up draft.

## Backlog coverage

Atomic for BI-8E42D349. None of the three phases has a safe independent pilot outcome. A review path without its issuer changes tools without providing a usable review. Acceptance without a checked receiver does not fulfill the item, and a receiver without authenticated acceptance cannot offer anything. The parent BI-904D56D3 owns the separate installed outcome and its Windows-first and independent Mac evidence for AC-RRC-4. It is not a second source writer for this item.

| Deliverable key | BI | Depends on | Requirements | Contracts | Flow | Completion evidence |
| --- | --- | --- | --- | --- | --- | --- |
| issue-review | BI-8E42D349 | — | OBJ-1 | C-PILOT-ISSUE | F-PILOT-REVIEW | AC-PILOT-1 |
| accept-withdraw | BI-8E42D349 | issue-review | OBJ-1 | C-PILOT-EFFECT | F-PILOT-DECIDE | AC-PILOT-2 |
| receive-and-insert | BI-8E42D349 | accept-withdraw | OBJ-2 | C-PILOT-READ | F-PILOT-REUSE | AC-PILOT-3, AC-PILOT-4 |

**OBJ-1:** Work Management can assign independent review and separately authorize acceptance or withdrawal of one exact synthetic result through the existing Workroom lifecycle.

**OBJ-2:** An ordinary signed-in reader in the receiving Workroom can choose whether to reuse the still-current result without losing their draft or sending a message.

| Acceptance | Objective | Statement |
| --- | --- | --- |
| AC-PILOT-1 | OBJ-1 | An actual Workroom stage dispatch binds the independent reviewer to the producing room, task, execution fence and exact current managed document version and digest. That reviewer reads the document through the governed path and records an exact verdict. A failed or missing read, a failed verdict or an author acting as reviewer cannot create acceptance. |
| AC-PILOT-2 | OBJ-1 | The producing room's resolved approver separately decides to accept or withdraw a binding for the organization, producing room, outcome, document version, digest and expected predecessor. The approver is the accountable human, not the author or reviewer. A review verdict or ordinary completion cannot accept. Generic evidence, generic stage decisions and the legacy evidence alias cannot introduce reserved proof. |
| AC-PILOT-3 | OBJ-2 | An authenticated receiving read checks the current conversation, one directed relation, both Workroom grants, document grant, current revision and accepted outcome again at resolution. Discovery returns only display metadata and an opaque reference. Replaced, withdrawn, revoked, foreign or ambiguous results resolve as absent. |
| AC-PILOT-4 | OBJ-2 | The reader explicitly chooses to insert editable text into the latest matching draft once. Refocus and withdrawal preserve the draft, and the joined sequence sends zero messages. |

DPF recorded atomic coverage `cmx6kbwm00g0f0emlsovwuzyr` for plan blob `8ca6bde3` at `ade79e72` under baseline `baseline-8c89caab-0650-4e7c-998a-c82f1ecb4932`. The independent approach check narrowed the effect authority in AC-PILOT-2. The objectives, remaining acceptance statements and three deliverable mappings are unchanged. The previous coverage is historical. Independently approve the superseding design and bind the same atomic graph to this exact plan revision before admitting slice 2.

The previous review findings `IF-C054E4F616F4008C` and `IF-7B0586EC081E8DA8` are retained in review history. The earlier plan is not the current source of authority. This revision is ready for independent review, not code admission.

## Publication decision

**Split by caller, then publish one joined behavior change.** Do not land or rebase the held BI-904D56D3 head as a prerequisite. At `15b33c11d2ae236b926e74aac542aa6b6cc340e5`, both reservations in `work-capsules-pack.ts`, the `doc_load` schema and handler, and the broad unknown-field rejection in `room-cycle-store.ts` already affect callable behavior. Rebasing on slice 1 would still leave the authenticated effect and receiver absent. Landing everything with slice 1 would present unfinished capabilities and muddy path custody.

1. The coordinator and parent writer first record an exact transfer of overlapping source claims to a single eventual joined writer, using the held diff from `a6a926327487` through `15b33c11d2ae` as the inventory. The held branch and its checkpoint stay unchanged. The original author retains responsibility for the parent installed acceptance.
2. Reuse the held implementation as a source reference. Bring exact document and evidence behavior with the issuing stage. Bring lifecycle/cycle changes with the authorized effect. Bring shell and composer changes with the authenticated server read. Verify normal `doc_load` modes, nonreserved legacy evidence calls and existing valid outcome packets; audit actual ordinary packet call sites before accepting the held blanket unknown-field check. Protect reserved proof without silently changing unrelated packet compatibility. If strict validation beyond reserved proof is needed, record the callers and migration or leave that independent contract change out.
3. Keep phase commits private as source candidates until the whole caller-compatible tree is reviewable. The exact prior Grok pass is historical for the old diff. Rerun independent review and verification on the actual joined merge result based on fresh main. No PR or live offer exposure from these docs. If a later independently reviewed draft-only change is useful, it needs its own scope and must exclude the three callable behavior changes and any live offer.

## Start-of-work checks

- Workroom impact on these two docs resolved with no test-impact rows or guard obligations. Include docs links and derived checks; do not edit generated files unless the repository generators prove a required delta.
- After the exact code ownership transfer, claim actual edit paths and reread the new Workroom impact contract. Every test-impact row, guard obligation and affected doc maps to the appropriate phase before Red. If unresolved, resolve the exact paths and expand verification rather than assuming an exemption.
- Record the exact persisted Workroom stage, actor and decision source this pilot will use. Prove that the ordinary app signs the receiver into the exact conversation. Keep synthetic DEV provisioning and installed acceptance separate from any production changes.

## 1. Issue the exact review under normal Workroom control

**C-PILOT-ISSUE · F-PILOT-REVIEW · AC-PILOT-1**

- Red first in `apps/web/lib/queue/functions/workroom-drive-scheduling.test.ts` and the held `exact-outcome-stage-mandate.server.test.ts` and `exact-outcome-review.server.test.ts` suites. Drive a real versioned room shape with the existing stage scheduler to issue the exact task. The failing integrated check must reach dispatch and show the missing mandate, not fail because a mock fixture did not exist. A representative PostgreSQL/served DEV test must use the scheduler's persisted task, audit and current role grants.
- Reuse `apps/web/lib/work-management/work-shapes.ts`, `room-stage-mandate.ts` and `apps/web/lib/queue/functions/workroom-drive-scheduling.ts`. Fold in the held exact outcome mandate and reviewer ports, Documents' managed current-text reader, `apps/web/lib/mcp/packs/document-pack.ts`, the exact `record_workroom_evidence` dispatch and its compatible legacy reservation from `work-capsules-pack.ts`. Keep ordinary calls unchanged. Add an isolated synthetic producer and receiver through the existing fixture/shape and relation writers, not by inserting proof into the ledger.
- Green when normal issuance gives the distinct reviewer a fenced task, `doc_load` reads the exact assigned immutable version, and the persisted evidence call records the exact pass/fail. Check wrong actor, author as reviewer, missing read, false receipt, expired/canceled/reassigned task and superseded document. Check that no review can accept. Include document-pack projection and governed-tool audit regression tests.

## 2. Exercise separate accept and withdraw decisions

**C-PILOT-EFFECT · F-PILOT-DECIDE · AC-PILOT-2**

- Red first at the existing authenticated room-page action and Work Management effect seam. Exercise a signed-in synthetic accountable human, an independent review from phase 1, and the displayed exact expectation. A verdict alone, complete-cycle, verify-cycle, generic stage decision and generic evidence must not accept. Check ordinary packet compatibility and the exact reserved-proof refusal separately.
- Add `accept-result` as a governed-decision stage in a new version of the pilot shape. Preserve the prior version. Use `role:result-approver`, decision scope `exact-result-acceptance` and `decision-record` evidence. A negative review stops acceptance. Do not give the reviewer, author or room executor the accepting action. Reserve the stage from generic writers. Use the existing authenticated room-page server action and Work Management lifecycle; add no public route, registry verb, grant or invented approval authority.
- Bind displayed version, digest, review receipt, expected predecessor and approver in the command. Re-derive actor, current decider, pending stage, authorized room and document, independent current verdict and predecessor inside `beforeReceiptRead` after the room lock. A newer negative verdict defeats an earlier pass for the same version even if the ordinary shape budgets only one cycle. The native atomic write stores the acceptance and stage decision evidence together.
- For a separate withdrawal, use WWMD decision `DI-E1FCCC5C96FD`. Resolve the same current accountable human and require the exact accepted predecessor after taking the same lock, without demanding a pending stage or reopening the room. Treat any different actor, predecessor or displayed target as a refusal. Test known replay, conflict, contradictory or absent proof, stale generation, cross-company scope and rollback. Use a real DB test where version 2 commits while version 1 is accepted, then prove the existing receiver returns absent instead of reviving the prior result.

## 3. Resolve and insert through the ordinary signed-in session

**C-PILOT-READ · F-PILOT-REUSE · AC-PILOT-3 · AC-PILOT-4**

- Red first at the authenticated receiving boundary and in `AgentCoworkerShell.test.tsx` and the held `useRelatedResultOffer.test.tsx` and `AgentMessageInput.test.tsx` suites. Set up two admitted synthetic rooms, the exact one-way native relation and an accepted managed result through phases 1–2. Demonstrate main's missing server source for the ordinary shell.
- Work Management composes the bounded discover/resolve read using `room-relations.ts`, `workroom-agent-access.server.ts`, the exact result state and `apps/web/lib/documents/document-access.ts`. Bind the authenticated active conversation in the existing agent API family, without a send or initialization side effect. Provide the source from `AgentCoworkerShell.tsx` to the existing `AgentCoworkerPanel` and held draft-only hook. Check both room grants and current document access at exact resolve, not just at offer time. Return absent across wrong context, stale generation, replaced/withdrawn version, lost grant, missing relation or ambiguity. Test token replay against another authorized room as well as a foreign or unauthenticated caller.
- Green when discover is metadata-only, explicit selection resolves the original reference and appends once to the latest editable draft. Test typing while pending, double click, refocus, loss of access, withdrawal and late replies after a thread switch. Run the joined journey with the independent reviewer, synthetic accountable approver and signed-in reader. Read the message dispatch record to prove zero sends through the sequence.

## Verification and handoff

On a compile-ready governed source worktree, run the focused unit/integration suites above, web typecheck and the resolved impact gates. Whenever a module gains an import, run the Vitest file `apps/web/lib/verify/dockerfile-build-context.guard.test.ts` and `node scripts/check-fixture-copied-script-imports.mjs`. Use the shared governed nonproduction lane for PostgreSQL/served checks and the consolidated local merge gate on the joined tree. Keep the exact reviewed head, merge target, synthetic fixture scope and runtime/check identities with each result. Do not equate a source-only pass with a served or installed proof. Windows-first and separate independent Mac installed readback belong to BI-904D56D3, not this source handoff.

The main blast radius is legacy tool compatibility, ordinary cycle write behavior and cross-Workroom metadata or text disclosure. If the joined test or independent review fails, keep publication held. If a released change must be reversed, stop exposing the pilot source and revert the joined behavior together through its prior verified baseline. Keep immutable receipts as history, never delete them or backfill ordinary completion as acceptance. A rollback must suppress old offers, leave ordinary Send and existing drafts intact, and preserve valid unrelated document, evidence and cycle calls.
