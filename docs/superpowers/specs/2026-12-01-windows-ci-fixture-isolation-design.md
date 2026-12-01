---
status: active
---

# Windows CI fixture isolation

Backlog item: BI-4625E6A5.

## Problem and evidence

On the Windows host, the isolated console harness sets an absent synthetic
DPF2 reservation path. The real observer cannot open an explicit path safely
without O_NOFOLLOW and correctly reports it as unreadable. The synthetic wait
then consumes the harness deadline. The queue-resume integration fixture has a
second explicit synthetic default and can also inherit a real source credential
when its mock server expects a fixture token.

**OBJ-WCF-001:** Let Windows CI fixtures reach the operation they test without
reading another runtime's reservation or credentials.

| Acceptance | Objectives | Statement |
| --- | --- | --- |
| AC-WCF-001 | OBJ-WCF-001 | The exact native Windows console cancellation suite executes with pinned Node and retains its existing non-success and settlement assertions. |
| AC-WCF-002 | OBJ-WCF-001 | The resume suite reaches the queued-cancellation path without inheriting the outer credential or an unsupported synthetic reservation. |
| AC-WCF-003 | OBJ-WCF-001 | Explicit fixture overrides and supported POSIX fixture isolation remain available. The production observer still blocks an unreadable real reservation. |

## Ordered fix

1. Reproduce the native console case and resume cancellation on Windows with
   the repository-pinned Node and an isolated stub service.
2. In the existing fixture environment builders, leave the reservation unset
   on Windows unless the test explicitly opts in. Keep the POSIX fixture isolation.
   Give the resume fixture its own nonexistent credential path and fixture bearer.
3. Run both Windows test files, then the normal committed preflight and
   publication checks. Verify the original release candidate separately.

## Backlog coverage

Receipt `cmx458le30msx0eltphfcp2b9` binds the ordered fix at
`579c479123f410de1ec03bda65c7e06d26d42cc6` to BI-4625E6A5. The
`windows-fixture-isolation` deliverable is atomic with no separate backlog
dependencies. Both test entry paths must preserve the same reservation policy.

## Boundaries and rollback

Only test harnesses change. There is no new lock, permission, scheduler, or
runtime behavior. Do not edit or clear a real reservation, weaken the production
observer, or treat an experiment as a passing release gate. Revert the fixture
change if it alters unrelated test isolation or control settlement.
