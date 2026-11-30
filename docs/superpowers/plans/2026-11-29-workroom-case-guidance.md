---
status: draft
---
# Workroom case guidance — bounded implementation and acceptance

BI-6DAF8A1D; WC-86AF7B11. Research receipt initiative-bbf1ade3-ac77-4f55-a9e9-efc082f182cd; implementation admitted IRD-AF70E157E825. Source base427031489b3e4161e367a29a2dc859051184399e. Design DOC-321E0DC2; original RED DOC-A94B76DE; in-memory GREEN DOC-760BA531. This plan records the admitted bounded slice; no plan coverage or completed acceptance is invented.

## Design grounding

Reviewed existing 2026-10-02-workroom-flow-map-and-measurement-design and 2026-10-27-work-atlas-design. Canonical guidance is workroom-operator-summary, consumed by Atlas and held-workroom projections. Case header/inspector currently read room.work fields. Adapt those fields on the existing authorized case read using exact selected-room inventory, canonical accountability and the same summary. Do not add a status store, authority route or per-view decision rule. Preserve qualified stageDecision and shapeRebind controls, private recovery boundary and server command checks.

## Ordered slice

1. Reproduce empty decisions with recorded attention: summary advertises decision while canonical action says unknown/no decision. Preserve the offline RED and GREEN research.
2. Derive summary decision classification from the canonical action's decisionRecorded value; retain generic holds in attention without asserting a person must decide.
3. Adapt the already-authorized selected case's room.work guidance from the same projection and translator. Reuse request-scoped room content admission; no new lookup authority. Load only the selected room, retain mutation gates and do not expose raw recovery packets.
4. Verify focused summary, Atlas, adapter and authorized-loader tests; web typecheck, style/whitespace/preflight guards. Commit with DCO. Use pnpm land when publication prerequisites, actual reviews and evidence are satisfied.
5. Served Windows nonproduction parity after current custodian admission: case/header/inspector/attention agree; true decision, unknown hold, missing owner, requester-only result, stale/reconnect, narrow/keyboard/themes. Source tests are not served/operator acceptance.

## Scope and remaining acceptance

Atomic source slice: canonical decision/hold correction plus authorized case adapter; either alone leaves joined view inconsistent. Broader refresh transport, complete inspector parity, routine permission cleanup and unrelated scheduler refactor remain existing owned obligations, not silently done. Read-only snapshots must remain readable and cannot write; reconnect must use current authorized read and recheck actions. This patch adds no mutation control or retry.

Regression controls preserve genuine decisions/owner, owner setup priority, held and missing-result visibility, requester/privacy and terminal history. Existing qualified shape/stage controls are untouched. Rollback is a governed source revert; no runtime data is rewritten.

Producer qualification reports verified synthetic decision/hold consistency, narrow-viewport controls, keyboard navigation, offline zero-write behavior and reconnect replacement. Only sanitized behavior is retained here; private source/artifact identifiers remain in the private handoff. This is comparison evidence, not a runtime grant, DPF served acceptance or automatic deployment. DPF Windows target admission remains separate.
