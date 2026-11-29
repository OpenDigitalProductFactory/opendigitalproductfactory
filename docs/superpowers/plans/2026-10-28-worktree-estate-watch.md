---
status: draft
backlog: BI-328AE7BE
---

# Delivery estate refactor implementation plan

Workroom WC-5656DB2E · Research receipt `initiative-9be43384-e6ac-4e7d-b12e-f67b69bd5e2d`

[Owning design and acceptance criteria](../specs/2026-10-28-worktree-estate-watch-design.md)

## First deliverable — see the owning estate without changing it

On 2026-11-29 the DEV portal's janitor failed its Git read because `/host-dpf` is the runtime install. Its separate worktrees mount also does not contain all registered paths. The actual Windows source checkout listed 684 registrations, 373 in its current sibling base and 304 in the older base. It held 2,161 local branches, 1,490 without a checkout. Of 899 local-integration refs, 896 had no checkout. These figures are an inventory, not an eligibility decision.

1. Bind an observe-only procedure to the existing native host identity and the registered owning checkout under CT-ESTATE-1. Use the current signed action admission and execution boundary in `packages/db/src/remote-action-dispatch.ts` and `services/edge-node-go/internal/action/`. Do not give the portal a writable source mount or accept executable paths or commands in a request. Check the platform support watchlist before adding host configuration.
2. Add failing fixtures for the installed non-Git root, wrong host/repository/common directory, inaccessible alternate base, and incomplete ownership reads. A missing legacy or T3-managed path is unknown, not cleared. Cover normal success with disposable registered Git worktrees, a detached tree, a worktree-less branch, and a stash.
3. Converge the current inventory and classifier in `scripts/worktree-janitor.mjs` and `scripts/branch-reaper.mjs` behind one read-only path. Prove that the path skips the janitor's best-effort fetch as well as prune, remove, ref writes and stash changes. Capture Git, Workroom and exact PR read coverage independently. Report candidate and unknown counts separately, including generated local-CI refs as their own class.
4. Connect the observation to the existing Workroom drive and its result evidence, with one cycle identity. Verify in the canonical DEV runtime that the observation reaches the actual Windows source estate without any client thread running and leaves checkout paths, Git refs and stash identities unchanged. If the host or pinned procedure is unavailable, record the exclusion and do not report a completed reconciliation.

This slice addresses OBJ-ESTATE-1 and the observe-only parts of OBJ-ESTATE-3, CT-ESTATE-1 through CT-ESTATE-6, AC-ESTATE-1, AC-ESTATE-2 and AC-ESTATE-7. Live cleanup and AC-ESTATE-3 through AC-ESTATE-6 as a whole remain unproved. Rollback disables observation dispatch without touching work or deleting recorded results.

## Workroom proactivity acceptance

BI-3159AEEE owns the dispatch and recovery regression, coordinated with BI-756C899D for canonical effective progress. Use WC-5656DB2E as a reproduction, not as a test that mutates its live capacity. Its drive observed the same spec hold 1,734 times, reported no active task, and still projected Ready. The overseer concluded that an owner was needed. The absent stall notification timestamp is not evidence about delivery through other channels.

- **AC-PROACTIVE-1 — advance:** With no client connected, the existing drive assigns the next already-authorized planning step. It routes independent review to an eligible reviewer after plan coverage exists. Verify both the resulting task and the exact recorded artifact or receipt. A planned or requested transition alone is not a pass.
- **AC-PROACTIVE-2 — surface a decision:** With a fixture that reproduces a genuine Foundational capacity hold, do not dispatch. Project Held in the existing Workroom view, name the authorized portfolio decision owner, and show the clearing condition and next eligible stage. Route routine agent recovery to its custodian rather than the portfolio owner.
- **AC-PROACTIVE-3 — resume once:** Repeat the drive tick and deliver the same capacity-change event twice. Assert at most one actionable decision for the hold. After a legitimate recorded clearance, assert exactly one dispatch of the next eligible stage without a new chat. A missing review, expired authority, or unreadable capacity result still refuses dispatch.
- **AC-PROACTIVE-4 — verify where users see it:** In canonical DEV, verify the held state in the served Workroom and a client-off resume through the existing drive and task result. Capture owner, stage, reason, clearing event and resulting task IDs. Keep simulated fixture evidence distinct from served behavior.

## Later deliverables — preserve existing owners and gates

| Deliverable | Existing coverage or coordination | Verification before delivery |
| --- | --- | --- |
| Worktree and branch closeout | BI-328AE7BE with BI-88D75BA3 for branch-only retirement | Use the existing Tier-A classifier. Prove that new claims/checkouts fence branch retirement and that moved tips, dirty trees, unknown outcomes, open PRs, and unpublished work survive. Separate GitHub head retention from remote-tracking ref pruning. No deletion in the observation slice. |
| Work Atlas disposition | Existing Workroom read model and the estate watch | Show Active, Waiting, Safe to retire, or Needs recovery with owner, reason, evidence freshness and next action. Keep missing observations distinct from empty results. Verify served light/dark and wide/narrow states. |
| Substrate health watch | BI-328AE7BE and the existing substrate reconciler | AC-WATCH-1/2/5. A stopped-service fixture creates one finding and a permitted restart. Unreadable state and VM approval retain their current boundaries. |
| Local-CI pool watch | BI-328AE7BE and the current lease/pool owner | AC-WATCH-1/3/5. A disposable orphan lease is handled once. Disputed, live, and unknown owners are kept. CI ref retention is evaluated separately from lease recovery. |
| Merge flow watch | BI-328AE7BE and existing PR flow/protected merge | AC-WATCH-1/4/5. Report merge-group failure, dequeue and conflict once without bypassing protections or requeuing uncertainty. |
| Standing-watch acceptance | BI-328AE7BE | AC-WATCH-6. Record the 14-day measure with case evidence and explicitly unknown detector provenance. |

## DPF2 receiving boundary

No DPF2 edits or activation are in this delivery. When its owning lane adopts the result, consume exact T3 settlement and OS execution evidence as distinct inputs to the existing Workroom closeout. A PR merging after client exit must settle without that client returning. A dirty workspace or uncertain effect remains recoverable. Do not introduce a second ownership ledger or copy DPF1's Git mount assumptions into the OS.

## Backlog coverage

Draft only. The umbrella acceptance is not decomposed or satisfied by this document. Before implementation, resolve the standalone observation and successor mappings in the live backlog, publish the immutable plan artifact, record and verify the decomposed coverage receipt, and obtain plan review. Recheck the Workroom's recorded funding hold before dispatching work. No claim is made that code, deployment, or cleanup has run.
