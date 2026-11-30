---
title: "Build Studio"
area: build-studio
order: 1
relatedCode:
  - apps/web/lib/build/build-orchestrator.ts
  - apps/web/lib/work-capsules/delivery-task-hub.ts
  - apps/web/lib/queue/functions/async-operation-task-hub.ts
  - apps/web/lib/build/escalate-build-to-human.ts
---

## Overview

Build Studio is the platform's guided way to turn a plain-language outcome into a tested, documented, and deployable platform change. You do not need to manage its internal delivery process. The main workspace stays focused on four questions: what you asked for, what is happening now, whether Build Studio needs a decision, and what evidence has accumulated.

If review shows **Implementation missing**, only the QA check ran and no changed files were recorded. Choose **Return to implementation** to run the approved plan before requesting review again.

Build Studio is not a separate code universe. It works from the install's shared development workspace. In customizable installs, that means Build Studio and VS Code operate on the same source tree while the portal continues to own review, evidence, and governed promotion.

You do not need separate Claude or Codex apps to use embedded Build Studio for
supported changes. It needs a configured AI provider and development workspace.
Builds, tests, previews, and local coding models still consume resources wherever
they execute, so size enabled build work separately from everyday business
operations. The [hardware guide](../../install/hardware.md) distinguishes those
workloads; a 32 GB operations configuration is not a guarantee for a full
development workload.

### Reading saved proof without a runner

Existing saved builds remain available when no suitable AI runner is available.
Expand **Saved builds** to select another result, then open **Review proof** to inspect recorded documents,
verification and raw output. Missing or conflicting evidence stays unverified.

Building remains unavailable. Setup guidance is under **Runner setup**; reading
saved results does not enable a provider or start work. Formatting, decomposition,
editing, deletion and release actions are absent from this saved-reader view.
If saved records cannot be loaded, use **Try again**; this is different from
having no saved builds.

### Development Workrooms

From `/build/work`, open **Delivery outcomes** for the visible Workrooms created
in the last 30 days. The view shows cycle, recorded process and waiting times,
source coverage, usage, estimated cost, and links to the underlying evidence.
Open **Cohort and sources** before comparing periods. Missing milestones remain
unavailable; a merged PR or completed Workroom alone does not establish a verified
outcome. Use the separate [flow review](../workspace/work-rooms.md) to investigate
queues and improvement actions.

Open `/build/work` when you need the engineering context behind Build Studio. The **Delivery task hub** groups recent Workrooms as Ready, Working, Waiting, Needs attention, or Complete and keeps the outcome, owner, current stage, age, progress, branch, and next action together. A card may also show the authorized durable async-operation status and platform handle; provider handles, prompts, raw results, and private failure detail stay out of this view. These groups come from the same room-health definition as **Operations > Workrooms**, so a room reads the same on both pages. A room ready to promote is waiting on a person to close it out, so it appears under **Needs attention** on both.

The hub refreshes through one live connection and retains confirmed cards while reconnecting. **Inspect** opens the canonical Workroom, while **Resume**, **Review**, **Handoff**, and pull-request links appear only when the recorded Workroom facts support them. Use **Load older tasks** for the next signed, bounded page. Completion, failure, expiry, approval, review, and takeover attention link back to the same Workroom and are deduplicated, so reading or dismissing a notification does not recreate it. Create/adopt controls remain below the hub. Use **Operations > Workrooms** for every live room plus retained history, and **Architecture > Workrooms** for reusable definitions, participants, queues, and human triggers.

The phase-cost table in **Technical details** retains phase order, active-state
labels, duration, input/output tokens, calls and estimated USD cost. It adapts to
narrow screens. Missing estimates remain unavailable, including the total when
any phase is missing an estimate; subscription fees and invoices stay separate.

## The operator workspace

Open **Build Studio** under **Delivery**, then:

1. Choose **Start a new outcome** and describe what should be different, who it helps, and any constraint that matters.
2. Choose **Continue**, review the captured outcome, and explicitly start the governed build.
3. Follow the plain-language status. Build Studio continues routine research, planning, implementation, and checking without asking you to operate each internal stage.
4. Respond when the workspace says **Needs you**. Human attention is reserved for consequence, unresolved product judgment, elevated risk, or a blocked prerequisite.
5. Open **Technical details** when you need the process graph, source branch, work warrant, canonical documents, review evidence, queue diagnostics, or build-runtime information.

The compact activity story is evidence, not a wizard. It shows what Build Studio has understood, shaped, built, and checked; it does not turn each internal phase into another button the operator must click.

## Current Maturity

Build Studio is real and can now run fully autonomously for explicitly enabled, evidence-cleared
lower-risk lanes. It remains a governed self-development surface rather than blanket developer
authority: high-risk, regulatory, ambiguous, or evidence-incomplete work still pauses for a
decision, and complex unsupported source workflows may still use an external development surface.

Recent hardening work includes plan-review trajectory, design-time decomposition for oversized builds, activity quiescence for safer portal upgrades, and voice/follow-up guards in coworker chat. Complex source changes may still need VS Code in customizable installs while Build Studio keeps the design, review, test, and promotion record.

Build Studio also has a governed experimentation substrate for reviewed Living Playbook candidates.
Eligible immutable replay lanes can run autonomously in shadow to compare method and model
factors. A separately enabled active Living Playbook binding can then govern a contained
lower-risk Build Studio lane through phase transitions, bounded recovery, exact-head PR checks,
the merge queue, and deployed completion. Unsupported or higher-authority cases remain
escalations.

## Key Concepts

- **Activity story** — The operator-facing evidence trail: outcome understood, approach shaped, solution built, quality checked, and ready to use. It compresses routine internal work into a readable history.
- **Technical phases** — Ideate, Plan, Build, Review, and Ship remain the canonical governed states. They appear in technical details and audit evidence rather than dominating the operator workspace.
- **Feature Brief** — The structured output of the Ideate phase. It captures the problem, desired outcome, constraints, and acceptance criteria. Everything downstream is built from this.
- **AI Coworker** — The Software Engineer agent that works with you through each phase. It searches the codebase, writes code, runs tests, and deploys features. You guide it with plain language.
- **Change Reviewer** — An independent, read-only coworker for governed Workrooms. It inspects committed source, tests, architecture, and evidence, but cannot edit the change, advance the build, waive findings, or publish a release. The Software Engineer remains the authoring coworker on the main Build Studio surface.
- **Build runtime** — The isolated execution environment where the AI Coworker generates and tests code. Has its own database, file system, and network — completely separated from the live platform. The Build Studio canvas surfaces it as **Live preview**; the technical name *sandbox* still appears in diagnostics. See [Build Runtime](sandbox.md) for the full operating model.
- **Shared Workspace** — The durable source workspace for this install. Build Studio reads and writes here, and in customizable installs VS Code uses the same codebase.
- **Live Preview** — During the Build phase, a real-time preview shows the generated UI in an iframe. The preview updates automatically as the AI Coworker writes code.
- **Documentation Specialist** — The cross-cutting coworker that checks whether a change affects the user guide, public site, architecture docs, `AGENTS.md`, prompts, route maps, or other human-readable docs. Docs updates, or a concrete no-docs-needed attestation, are part of done.

New coworkers enter the roster as drafts. They are not available for normal
work until their definition has landed, a read-only golden journey has passed
through the real execution path, and the coworker factory explicitly promotes
them. A normal seed or upgrade preserves that lifecycle state; deployment alone
does not certify or activate a coworker.
- **Quality Gates** — Automated checks between phases. Each gate requires specific evidence before the feature can advance (design review, plan review, documentation impact, test results, typecheck). After Build Studio assembles the task outputs, Change Reviewer independently checks that committed change before UX verification or promotion. Its receipt appears in the same Workroom activity story; no separate review workspace is added.
  A review may be **inconclusive** when reviewer capacity or transport is unavailable. It is not displayed or counted as a code defect. A refusal before execution may be retried within its existing budget. When a native execution's effects remain unknown, the same task is held for reconciliation: it cannot automatically resume or switch reviewers, even with retry budget remaining. Diagnostics distinguish the local process closing from verified remote settlement and omit raw model output and credentials. A verified receipt for the original immutable request can settle that task without another model call. Once calibrated enforcement is enabled, publication requires a fresh exact-change receipt or an explicit policy-versioned exemption. The publication check is local and deterministic, so it never waits for another AI call.
- **Promotion** — The governed process for moving a completed feature from the Build runtime into production where the install is configured for it. Includes evidence capture, backup/rebuild/health-check discipline, and rollback planning.

## What You Can Do

- Start a new outcome in plain language
- See one current status and the next meaningful action
- Respond to product, risk, or consequence decisions when Build Studio needs you
- Follow a compact story of completed and current work
- Open technical details for the full design, source, test, review, runtime, and promotion evidence
- Prepare the outcome for governed promotion with recorded evidence, health checks, and rollback planning

## What happens behind the activity story

### Ideate

Build Studio turns the requested outcome into an evidence-backed problem statement and acceptance criteria. It searches the existing codebase and platform guidance before proposing change.

Independent reviewers also check the design before building starts. If one of them fails it, Build Studio revises the design from the reviewer's findings, rewrites the plan to match, and the reviewer checks the new version. It does this at most twice. If the reviewer still fails the design, the build comes to you with the findings that are still open.

### Plan

The AI Coworker creates or refines the implementation plan, including affected files, tests, documentation impact, dependencies, and risk controls. Routine plan progression can remain under coworker custody; unresolved product judgment or elevated consequence returns to you as a clear decision.

Each plan task names the acceptance criteria it delivers. When the work is large, or the files the plan touches make it so, the platform checks that every approved acceptance criterion is covered by some task, records that coverage against the reviewed plan, and asks an independent reviewer to approve the plan before building starts. If a plan cannot be traced to the criteria, the activity log says which criteria no task covers. A plan written before tasks named their criteria is regenerated once so it can be traced. None of this waits on you.

### Build

The AI Coworker generates code inside the isolated Build runtime. It runs tests and typecheck, gathers concrete evidence, and can use bounded disposable spikes to answer uncertain UX or implementation questions. A spike is evidence, not production code: the normal design, review, and release gates still decide what may ship.

Test totals count cases that actually ran. **No tests ran** can mean that no
test covers the change, or that the platform could not establish what to test;
the evidence distinguishes those situations. A clean type check alone never
counts as a passing test. If the source changes during checking, the observed
counts remain in the record but do not qualify the new source. A passing scoped
run cannot resolve an earlier report whose complete failure scope is unknown;
that report stays visible for independent reconciliation. Saved
evidence retains that report, the commands and the source identity after reload.
Checks requested by a coworker use the same build and evidence record. If a
repair stops before a new check, earlier counts remain observations and current
verification stays unknown. Saved review sections, evidence summaries and the
owner's proof view show **Unverified** for incomplete or conflicting checks.
A confirmed exemption says **Typecheck only** and that no tests ran. The existing
raw-output disclosure retains the earlier QA report, source identity and commands.
The platform saves that invalidation before allowing
the repair to change files, so an interrupted process cannot leave an old check
looking current. If that save fails, the repair does not start.

If a task stops before it finishes, Build Studio distinguishes *why*. When the coding session died on infrastructure — a timeout, a provider outage, a rate limit, the process being killed — that is not a verdict on your feature, so the same task is re-run once automatically and you see a "retrying" note in the activity feed. When the session instead stopped because it needs something only you can supply — an unresolved product question, a contradiction in the spec — it is **not** retried, because re-running will not answer the question. That one surfaces as a blocked task for you to resolve.

### Review

Quality gates apply the change's existing verification requirements, including
documentation, typecheck, acceptance and accessibility. Test failures remain
advisory where the delivery policy says so. Where shallow or deep verification
requires tests, unknown or unrun tests and unresolved conflicting evidence do
not satisfy that requirement; a confirmed no-covering-test exemption remains
distinct. The AI Coworker presents a plain-language summary of the results.

If the repository's automated checks, the independent code review, or the build's own risk analysis find problems in the build's own change, such as a missing data-impact note, out-of-date generated files, a bug the reviewer spotted, or a risk the change does not guard against, Build Studio hands the build back to the AI Coworker with the findings to fix, then reviews it again. This happens at most twice. If the checks still fail, the build is escalated to you with the remaining findings instead of retrying forever.

### Ship

The AI Coworker prepares the promotion record and evidence. Where promotion is enabled, the platform backs up the database, builds a new version with the feature, swaps it into production, and verifies health. Where the surface is still hardening, keep the promotion record honest and finish through the supported source workflow. See [Feature Deployment](deployment.md) for the full process.

Build Studio opens the build's pull request by itself. When a publication check refuses it, the build's activity trail names the reason and what Build Studio did next:

- **The change was not verified as it stands now.** The build goes back to Review, where its checks run again on the current code. If an earlier check was interrupted and left the build's workspace on the wrong version, that is put right first.
- **Main has moved on.** The build is refreshed onto the latest main and reviewed again.
- **A repository check needs a fix in the change**, for example a missing user-guide update. The findings go back to the AI Coworker to fix, then the build is reviewed again.
- **Something outside the change failed**, such as the workspace running out of memory or GitHub limiting requests. Build Studio waits and tries again: after 1 hour, then 2 hours, then 4, and so on up to once a day.
- **The change is set to stay on your system.** Build Studio checks again less and less often, down to once a day, and opens the pull request after you mark the change shareable.

Build Studio tries at most three fixes that move the build. If the pull request still cannot open after that, or the same unexplained refusal comes back, the build is escalated to you once with the last reason, and Build Studio stops retrying it.

Once the pull request is open, a required check can still fail on the change itself, for example a failing test. When that happens, Build Studio sends the build back to the AI Coworker with the name of the failing check and the relevant part of its log. After the fix is reviewed again, Build Studio adds it to the same pull request as a new commit. It never rewrites what is already there. Build Studio makes at most two such repairs per pull request. If the checks are still red after that, or a repair changes nothing, you are told once, with the failing check named. A check that failed because of an outage rather than the change is re-run, not repaired.

## When a build is escalated to you

When Build Studio cannot settle a question on its own, for example whether a page is public or needs sign-in, it escalates the build to you. You get a notification that opens the escalation report under **Admin > Issue Reports**. The report names the build, the stage it stopped at, what Build Studio tried, and the open findings.

An escalated build is waiting on you. It is not abandoned:

- It stays at the stage it reached, with its design, plan, review and activity trail intact.
- It no longer counts toward the work Build Studio has in progress, so other builds can start.
- Build Studio does not re-run, age out or clean up a waiting build, however long it waits.
- Builds that depend on it keep waiting for it. They are not blocked permanently.
- Its backlog item is deferred until the escalation is answered.

A waiting build resumes when its wait is cleared. The build record holds the wait in its `waitingOnOwnerSince` field; clearing that field makes the build active again, and Build Studio picks it up from the stage it stopped at. A screen for answering the escalation and resuming the build in one step is not available yet. Until it is, ask an agent with build authority to clear the wait once you have answered.

## Related

- [Feature Deployment](deployment.md) — How the deployment pipeline works, safety guarantees, and rollback
- [Autonomous Build Studio lanes](autonomous-builds.md) — Eligibility, visible custody states, bounded recovery, and attention boundaries
- [Development Workspace](../development-workspace.md) — How Build Studio, VS Code, policy states, and validation environments fit together
- [Market Archetypes And Coworkers](../market-archetypes.md) — Why user-facing docs should lead with business work before Build Studio internals

## Documentation Deliverables

When a feature adds a new route or materially changes how an existing route works, the Build Studio deliverable is not complete until the matching `docs/user-guide` page exists or is updated. The same rule applies beyond routes: changes to setup, operations, architecture, AI coworkers, prompts, public positioning, external-agent workflows, or contributor doctrine must update the correct docs surface or record why no docs changed.

- Route-level docs should explain the actual workflow of that page, not just the parent area.
- Internal shell routes should ship with a contextual docs target so the page-level Docs link lands on the right guide.
- Public, portal, auth, token-action, and customer-auth routes still need an explicit documentation policy decision even when they intentionally do not expose internal docs links.
- Public evaluator copy belongs in `docs/index.html`; day-to-day operator guidance belongs in `docs/user-guide/`; architecture and contributor explanations belong in `docs/architecture/`; durable agent doctrine belongs in `AGENTS.md`; implementation history belongs in `docs/superpowers/`.
