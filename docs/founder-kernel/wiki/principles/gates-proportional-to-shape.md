---
title: Gates are proportional to the shape of the work
slug: gates-proportional-to-shape
pageKind: principle
status: published
abstract: Governance asks a unit of work only for the artifacts it naturally produces. The delivery shape (break-fix, small, medium, large, xlarge) plus sensitivity decides which gates it owes before delivery; delivery closes every non-contractual item, and no artifact is produced solely to satisfy a gate.
principleTier: core
principleDirection: Select the delivery shape at the claim, declared or derived and never guessed; gate by (shape, sensitivity, target); raise for sensitivity and never lower silently; treat a demand for an artifact the work would not otherwise produce as a defect in the gate table, not in the work.
principleDimensionVector: {"governance_compliance": 0.7, "speed_to_value": 0.7, "human_cognitive_load": -0.5, "evidence_density": 0.5, "legibility_of_consequence": 0.6, "long_term_maintainability": 0.4}
principleAppliesTo:
  - in_platform_coworker
  - external_coding_agent
  - human
principleRingScope:
  - ring-2-workflow
principleConsumerArchetype: universal
principleConsumerContexts:
  - engineering-flow
  - build-studio
principlePublic: false
authoredAt: 2026-09-06
authoredBy: mark-bodman
---

# Gates are proportional to the shape of the work

**Governance asks a unit of work only for the artifacts it naturally produces.**
A one-file operational repair and a new archetype do not answer to the same
gauntlet. The delivery shape — `break-fix`, `small`, `medium`, `large`,
`xlarge` — together with the deliverable's sensitivity decides which gates the
work owes and who signs them.

## The rule

- **The shape is an explicit act.** It is declared at the claim, or derived
  only when every classification rule agrees. An implementation claim with no
  derivable shape is refused with the pick list; the agent puts the list to a
  person and re-claims. Nobody guesses a shape.
- **Gates follow the shape.** A small fix owes a reproduction, the PR gate, a
  merged SHA on main. A medium item owes a design note and acceptance criteria
  in the item body. A large item owes an approved spec, a plan with live backlog coverage and
  architecture review. An xlarge initiative only ever decomposes. A break-fix
  skips pre-authorisation and owes a post-implementation review within 48
  hours by someone other than the declarer.
- **Existing scope keeps its authority.** A medium repair retaining an
  independently approved repository baseline does not turn that scope into
  author-owned body criteria. A changed design uses its existing independent
  amendment writer and preserves the prior baseline. Body-only medium work
  gains no spec requirement, and inherited scope stays owned by its parent.
- **Sensitivity raises, never lowers.** High sensitivity takes a small or
  medium item to the large gates; elevated raises one step. Lowering a shape
  is a recorded override, visible on the item and in the gate decision.
- **Sensitivity is read from the change, never the prose.** What the change
  touches decides it: the declared edit scope, else the files a Build Studio
  plan lists, else the paths the item cites. Schema, migrations, routes and
  external surfaces elevate; the access-control boundary is high; a domain word
  in a module name is not substrate. A word is not evidence: with no change
  fact the shape stays as declared, and the plan-to-build gate reads the plan's
  files once they exist. Every raise names its trigger. A precise defect report
  must never cost more gates than a vague one (operator direction 2026-10-07,
  superseding DI-52BAAB9E6835's prose fallback).
- **A raise stops at the ceiling the work can satisfy.** A fix, or a
  behavior-preserving refactor, is raised at most to medium; the part of a
  raise that would owe a gate with no reachable route is refused on the
  record, never owed.
- **Delivery evidence is the trunk.** A SHA reachable from main with green
  required checks is delivery for every shape; no manifest is built to prove
  what git already knows.
- **A tracked defect or break-fix needs prevention before it can close.**
  Link accountable hardening or redesign work, verify the change that landed,
  or record a scoped decision explaining why no prevention is possible.
  Confirmed recurrence reopens the original and any linked prevention.
  A landed change or earlier exception stays in history and must be reassessed.
- **Delivery closes the item by default** (founder direction 2026-10-27,
  BI-B1B44777). For an item not tagged `contractual`, the merge through the
  gates also satisfies the acceptance and reconciliation lanes above, and no
  design or review gate is owed after the change has landed. A recorded
  failure still blocks. A different fault becomes a new item. The
  independent acceptance receipt is owed only by contractual work
  (`submitting-work-is-not-accepting-it`).
- **Post-delivery verification is automated or one customer question**
  (operator direction 2026-10-27, BI-C899BB40). A check declared at filing and
  run by the platform may hold a delivered item until it runs. Customer-reported,
  non-contractual work gets one question to its submitter, with a bounded
  window. Nothing else waits on a person after delivery, and a closed item is
  never re-selected for acceptance.
- **No artifact is produced solely to satisfy a gate.** When a gate asks for a
  document the work did not naturally produce, the gate table is wrong, not
  the work. Writing a plan after the fact to placate a projector converts a
  reporting defect into falsified governance history.

## Where it lives

Design: `docs/superpowers/specs/2026-09-02-work-shape-taxonomy-and-proportional-gates-design.md`.
Registry: `apps/web/lib/work-management/delivery-shapes.ts`. Policy:
`apps/web/lib/backlog/initiative-readiness/shape-requirements.ts`
(`initiative-readiness.v3`). Kernel rulings 2026-09-03 and DI-C0989B8514AF.
Sensitivity source: `apps/web/lib/backlog/initiative-readiness/delivery-sensitivity.ts`
(`docs/superpowers/specs/2026-09-25-shape-raise-reads-the-change-design.md`,
DI-52BAAB9E6835, DI-B9DCC3F456F9). Closure on delivery: `deliveryClosesItem`
in `apps/web/lib/backlog/initiative-readiness/backlog-completion-evaluation.ts`
(`docs/superpowers/specs/2026-10-27-outcomes-define-done-design.md`,
DI-1263D968DC26); the bounded obligation and the customer question:
`docs/superpowers/specs/2026-09-24-acceptance-accountability-design.md` §9.
