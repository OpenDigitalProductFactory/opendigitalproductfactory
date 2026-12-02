---
title: "Platform Wiki"
area: wiki
order: 1
---

## Use This Doc For

- `/wiki`
- `/wiki/[...slug]`
- `/admin/wiki/lint`
- `/coworker-decisions/decisions` and `/coworker-decisions/decisions/[interactionId]`
- Founder-kernel pages, platform principles, entity notes, stances, heuristics, and source-backed knowledge

## Workflow

1. Use the wiki to inspect the platform knowledge that coworkers can cite or retrieve.
2. Open a page to review its body, kind, lifecycle status, source citations, and related links.
3. Treat lint findings as stewardship work: fix broken links, missing citations, unsupported claims, or conflicting pages before relying on the content broadly.
4. Keep public-facing statements, user-guide procedures, and design-history notes separate from wiki pages that are meant to guide coworker reasoning.

## Authoritative State

The wiki is authoritative for governed platform knowledge that has been imported, authored, linted, and published. It is not a substitute for runtime state, backlog state, or source code when those are the current evidence source.

A page only counts in a coworker's decision once it is **embedded** for retrieval, which normally happens the moment you publish it. The Governing material section of `/coworker-decisions` shows a **retrieval coverage** line — how many of your published overlay pages are embedded — so "published" can never overstate "counting". If a page is published but not yet embedded (for example, if the embedding service was briefly unavailable when you published), it is flagged there, and the platform re-embeds it automatically on the next upgrade.

## AI Coworker Support

Coworkers can retrieve wiki context, propose edits, and use principles as governance context. They must keep source-backed knowledge separate from guesses and should surface missing citations as stewardship issues.

WWMD uses the same wiki substrate for decision support. It retrieves relevant principles, compares candidate options against multiple dimensions, and returns a recommendation, arbitration, escalation, or deferral with confidence and sources attached. See [Autonomy, WWMD, and trusted coworker decisions](../../architecture/autonomy-and-wwmd.md).

How much each coworker acts on its own — its proactivity — is set from your industry's risk posture and can be confirmed or adjusted per coworker. See [Coworker Proactivity](../ai-workforce/coworker-proactivity.md).

## Your Business Stances

`/coworker-decisions/stance` is where your business's own answers live. Onboarding seeds a starting
set from your mission and business type — money and quality, how you handle personal information,
what the team gets on with unasked, and which decisions are yours to make at all. They are starting
positions, not rulings: confirm them, or adjust any one first.

Which stances you see depends on what your business actually does. A firm whose people work at
customer premises gets a stance about conduct there; one whose people never leave the office does
not, and is not asked whether it has field staff — that follows from your business type.

Each card shows the sentence that carries the decision, with the rest a click away, and the list of
published stances below shows the opening line of anything not already summarised in a card above. That is deliberate — a page of full stances
is not one anyone reads before confirming, and confirming without reading is worse than a longer
page. Open any stance to read it whole.

## Reading The Decision Log

The decision log at `/coworker-decisions/decisions` is the record of what your AI workforce actually decided, split into three tiers: **WWMD** (platform doctrine), **WWWD** (your business), and **WSID** (role craft). Open a row for the options weighed, the rationale, the principles that pulled which way, and whether a human still needs to resolve it.

Each row is filed under **the gate that made the decision**, not the doctrine it happened to consult. This distinction matters when you are judging coverage: a role-craft (WSID) decision falls back to platform doctrine whenever that profession's corpus has nothing to say about the question, and it is still a WSID decision. Rows decided that way are marked as having used a fallback — read them as "the role decided, but not from its own craft yet", which is a signal to grow that profession's corpus rather than evidence the tier is working well.

A tier reading **"never used"** means that gate has recorded nothing. Treat it as a question, not a conclusion: it can mean the gate genuinely is not exercised, or that nothing is wired to call it. Compare it against the **Consults by caller** panel on the same page — a coworker that never appears there has never consulted the kernel at all.

## Escalated And Deferred Decisions: What To Do

Rows marked **escalate** or **defer** carry an "awaiting review" chip until a human answers. Escalated means the AI stopped short of deciding alone — the call was high-risk, its confidence was low, two principles conflicted, or the consult carried no scoreable options. Deferred means it found no recorded guidance at all, so it declined to guess.

Neither outcome silently blocks work. The coworker that asked handled its own moment and moved on; the one exception is a Build Studio build paused at a decision gate, and that row says so. The log header totals what is waiting per tier, and each decision's drill-in now explains, in plain language, what its outcome means, whether anything is waiting on you, and the next steps with links.

Each decision opens with **Where this came from**: the work room the coworker was inside and what that room is for, the coworker by name and role, what it was doing at the time, and how that link was established. When the same question has come back before, the record says how many times and how many are still waiting on you. If the work behind a decision cannot be traced, the record says that plainly rather than showing you an agent id and a token.

Where the AI scored the options against real criteria, each option also carries what it is best at and what it costs, relative to the alternatives. An option that was never scored shows no such claim — a made-up consequence would be worse than none.

A business decision that is waiting for your answer opens answer-first: one plain sentence saying what you are deciding, then the answer box on the same page with what answering and not answering do, whether it can be undone and what it covers, all stated by the platform. Nothing is chosen for you: pick an option (the button then names it), and tick **Make this the standing answer** only if you want it published as business policy for equivalent future questions; it starts unticked. Your coworker's own summary follows the button, labelled as theirs. The tier, risk, ids, caller, options, principles and the full recorded wording sit under a collapsed **Details**. The sentence is the one the asking coworker wrote for you; a coworker that packs ids into it, or writes more than 60 words, is refused when it asks. When no usable sentence was given, the page says so and points to Details rather than showing you a wall of ids. Review & adjust leads its cards with the same sentence, with the recorded wording under **Full question**.

Following **Answer it once** from a decision now opens that finding on Review & adjust with your answer box already open and the question restated, so you never restart from a blank field.

Do not work the log line by line. Review & adjust groups the waiting rows into themes; answering a theme once — or adding a stance or craft guidance that covers it — teaches your AI so that question stops needing a human. Exact repeated asks appear once with a matching-ask count. Marking that item reviewed or dismissed applies the same disposition to every exact match, so the completed cluster leaves the queue while each original interaction remains in the audit ledger.

## Suggestions Your Coworkers Drafted

Every few hours your coworkers look at the decisions waiting on you, take the most consequential ones first, and draft what they think you should do. You do not have to go looking: a decision with a suggestion waiting shows up in your inbox saying what they suggest, rather than asking you to go work it out.

They are deliberately bounded — a pass only takes on a few decisions, and it says how many it left for next time rather than quietly stopping. When they cannot ground a recommendation, they draft nothing and say so.


When your coworkers have worked out what you should do about a decision, the record carries their suggestion: what they recommend, what accepting it would change, and whether any of them disagreed. You can accept it as written, edit the wording and accept your version, or reject it with a reason so it does not come back.

When a suggestion came from a panel of your coworkers, the card names which specialists weighed in — and says plainly when none applied, so a recommendation weighed on general judgement never looks like one your finance or legal coworker signed off.

Nothing is applied behind you. Accepting a business answer still saves it as draft doctrine for you to review, exactly as answering a gap does, and a suggestion whose decision gets settled somewhere else quietly expires instead of waiting to be accepted later. Suggestions still waiting on you are listed at the top of Review & adjust.

## Review & Adjust Findings

`/coworker-decisions/review` surfaces findings over the accumulating decision ledger so you can keep governance sharp without reading every row: conflicting principles, gaps where the doctrine has no settled answer yet, a canonical decision that quietly drifted under a doctrine change, and stale decision material. It shows only findings with enough recorded context and a real owner action. Open a finding to see the specific evidence, why it needs attention, the available resolution, and what completion will change. Empty or internal-only records stay in audit history instead of becoming unusable work.

The same page carries **Craft doctrine waiting on you**. Some craft areas are high-stakes — anything touching money or compliance — and their expertise is written for your AI coworkers but deliberately not switched on. Until you approve it, that coworker answers from general platform judgement rather than its own specialist knowledge. Open one to see which pages are waiting, then approve the area to put its expertise to work. Nothing appears here unless something is genuinely waiting on you.

It also lists **Craft questions your specialists answered from platform defaults**: for each profession and decision class, how many times in the last 30 days a specialist coworker was asked a craft question with no confirmed page of its own covering that class, so general platform doctrine answered instead. That is the demand signal for publishing a page on that craft; the row links straight to the craft page, and nothing here needs a ruling on the individual consult.

**Weight-adjustment proposals** are a fifth finding type: when your recorded decisions in one class systematically separate from the kernel's recommendation on a specific axis (e.g. consistently favoring speed over long-term maintainability), the platform proposes adjusting how much that axis should weigh — never automatically. Each proposal shows the axis, direction, how many decisions it's based on, and how consistent the pattern is. Accept it to record it at the same `ruled` authority a real human ruling on stance material reaches, or reject it (with an optional reason) so it stops resurfacing. Accepting does not yet change any live decision score by itself — it is evidence the platform is confident enough to name, not an automatic rule change.

## What To Watch

Coworkers can save observations about a screen as draft UX critiques. Native capture refuses an existing title instead of replacing its content; read that entry before retrying, or use a distinct title for a new observation. A coworker's proposed verdict is advisory: it does not publish guidance or count as a founder or designer ruling. Review the recorded route and evidence before relying on a critique; missing screenshots or an unknown rendered version limit what it proves.

- pages marked draft being cited as established policy
- useful imported content that has no source citation
- principle pages that conflict with current `AGENTS.md` or architecture standards
- wiki context being treated as a runtime database query
