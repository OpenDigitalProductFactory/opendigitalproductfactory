---
title: An organization's recorded environment policy is a steering fact
pageKind: principle
status: published
abstract: An organization's recorded policy can steer non-damaging work wholly within an installation it opens to coworkers, without widening their authority.
principleTier: core
principleDirection: Use the owning organization's recorded policy to steer a non-damaging action when its exact effects stay inside an installation that policy opens to the coworker.
principleWeight: 0.3
principleWeightRationale: >-
  Procedural guidance about where to find a decision, not a reason to prefer
  an action with broader reach. The recorded policy supplies the actual choice.
principleDimensionVector: {"governance_compliance": 0.5, "human_cognitive_load": -0.4}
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

The organization's own policy (WWWD) determines which work it opens to coworkers on its installations. When the platform can verify that current policy covers the coworker, the action and its full effects on the exact installation, it is steering for a non-damaging action. Do not ask a person to decide it again.

## Why

Two organizations can use the same platform and choose different operating policies. WWMD owns the mechanism. WWWD owns the organization's choices about how to use it, including how it manages its installations and approvals. See [[principles/decisions-belong-to-their-scope]].

## How to apply

Resolve the installation and the policy from authoritative records. An environment label, a caller assertion or a corpus match alone does not establish permission. If the policy is missing, stale, disputed or does not cover the exact effects, use the existing escalation path.

Steering does not grant capabilities or override GPP, a required review, an operator's explicit approval policy, or a damaging consequence. For example, permission to refresh synthetic fixtures in a development installation does not cover changes to production, real credentials, spending or external communication. See [[principles/escalation-is-a-gate-not-a-trust-tier]].
