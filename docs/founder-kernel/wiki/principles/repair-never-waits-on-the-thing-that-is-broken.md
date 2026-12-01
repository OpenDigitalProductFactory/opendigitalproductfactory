---
title: Repair never waits on the thing that is broken
pageKind: principle
status: published
abstract: Restore a failed admission, scheduling or review system through an authorized route that does not depend on that system.
principleTier: core
principleDirection: Give restoration one owner and use an authorized recovery route independent of the failed dependency, preserving all applicable controls.
principleWeight: 0.3
principleWeightRationale: >-
  A recovery routing rule. It removes a circular dependency without deciding
  the merits of a particular repair or weakening its acceptance criteria.
principleDimensionVector: {"long_term_maintainability": 0.5, "governance_compliance": 0.4}
principleAppliesTo:
  - in_platform_coworker
  - external_coding_agent
  - human
principleRingScope:
  - universal-ring
principleConsumerArchetype: universal
principlePublic: false
principlePublicRationale: ""
---

## Rule

When a system that admits, schedules or reviews work fails, it must not be the only way to admit, schedule or review its own repair. Use an independent route allowed by the organization's recorded environment policy and the governing action controls.

## Why

A failed dependency cannot reliably admit the work that restores it. Retrying the same queue adds no evidence and leaves all dependent work stalled. Authorization denial is different from a failure and does not authorize another route to the denied effect.

## How to apply

Name the failed dependency, give restoration one owner and define a check that proves the service works again. Preserve the required review, production and data controls. If no independent authorized route exists, report the missing route or authority instead of bypassing a gate. Park dependent work until restoration is verified, then resume it once. Work that does not need the failed dependency continues normally.

See [[principles/recorded-environment-policy-is-a-steering-fact]] and [[principles/escalation-is-a-gate-not-a-trust-tier]].
