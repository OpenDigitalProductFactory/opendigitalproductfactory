---
title: "The \"Needs You\" Inbox"
area: workspace
order: 2
relatedCode:
  - apps/web/lib/attention/owner-projection.ts
  - apps/web/components/attention/OwnerDecisionCards.tsx
  - apps/web/components/attention/AttentionInbox.tsx
---

## Overview

The **"Needs you" inbox** is the one place for decisions that need *you*, right now — kept deliberately separate from the work backlog. It answers a different question than the backlog does:

| | Backlog | "Needs you" inbox |
| --- | --- | --- |
| Holds | Work to **schedule** — features, bugs, chores | Business decisions to **make now** — money, public actions, and judgment calls |
| Answers | "What should we build next?" | "What needs *me*, and why can't my digital team finish it?" |
| Cadence | Planned, prioritized, eventually built | Blocking, time-sensitive, perishable |
| Lives on | Operations | Your Workspace |

Folding "a human must decide this now" into the backlog is a category error: the two have different owners, cadence, and half-lives. The inbox gives time-sensitive decisions their own home so they don't get buried under planned work.

## Key Concepts

- **Only owner decisions reach the daily count.** Routine platform recovery, missing credentials, stalled builds, and service health stay with your digital team. They appear only if they create a real business choice for you.
- **The platform stopping is the other exception.** If the platform was down for more than half an hour outside a planned upgrade, the next time it runs you see one item saying how long it was down, when, and the likely cause, such as the computer restarting or going to sleep. It links to the computer's setup checks on the installation page and closes itself after three days. If work sync with your paired installation has been failing for more than six hours, you see one item naming the other installation, when it last synced, and what to check. It clears itself once sync works again.
- **Lost AI capacity is the exception.** If an AI provider needs you to sign in again, has hit its spending limit, or every AI subscription is out of capacity, it appears in the daily count under its own title. A provider's usage limit that lifts on its own is named, with its reset time, in the line about what your digital team is handling.
- **Money and public actions always come to you.** A proactivity setting can change how routine work is handled, but it cannot bypass approval when money leaves the business or something goes public.
- **Every card explains the decision.** The top of the card gives a short question; for a blocked coworker, a plain line saying **what it was doing and why it stalled**; a concrete **impact** ("if ignored…"); and no more than three plain choices. A recommendation appears only when it adds advice specific to that decision. It never invents a confidence score.
- **Technical detail is preserved.** Open **Technical detail** to see the original title, source, work fields, linked identifiers, detection details, and builder actions. That information is moved one click down, not deleted.
- **A projection, not another queue.** The inbox is a read-only view *over* each area's own records; it is not a second backlog or ticket tracker. Acting on an item updates the record in its home area.
- **A card never shows a button it cannot honour.** Some items — a paused governance gate, a failed customer journey — have no action an owner can take from the inbox; their record lives on a builder or platform screen. In **Simple** view those cards show a plain sentence saying your digital team holds it, with the record one click down under **Technical detail**, rather than a button that goes nowhere. In **Full** view, where builder and platform tools are visible by choice, the real record is the card's own action.
- **Items retire themselves when the question goes away.** If a decision was raised to unblock a build and that build is later abandoned, finished, or folded into an epic, nobody needs to answer it any more. Those cards clear automatically and stop counting toward your daily total. They are marked as closed on their own — never as though a person answered them.
- **An empty inbox is a good day.** When nothing needs a decision, the inbox shows **"You're all caught up"** — and, when relevant, a short summary of what your digital team is handling on its own. An empty inbox is reassurance, not an unfinished list.

## What Shows Up Here

- **Approvals** — bills and expense claims awaiting sign-off, outbound messages pending review, and regulatory submissions with a filing deadline.
- **Business judgment** — a coworker cannot continue safely without your choice.
- **Bounded coworker proposals** — a coworker recommends taking more initiative within a stated limit; you can accept it, keep the current level, or ask for a narrower limit.
- **Coworker actions held for your approval** — a coworker was told to stop and ask before taking a specific action. The card leads with the one sentence you are saying yes to (for a recorded answer, your own words in quotes), a consequence badge (such as **Internal · Reversible**, **Reaches outside**, **Changes access**, **Cannot be undone**, or **Effect unverified**), and four lines: **If you authorize**, **If you decline or don't answer**, **Can it be undone** and **Limited to**. The **Authorize** and **Decline** buttons follow; why now, who asked and a collapsed **Details** with ids and the full proposal come after them. What it does, what it covers and whether it can be undone always come from the platform; a coworker's own description of its request appears after the buttons, labelled as theirs. A recorded answer is quoted in full. When the request is for an unverified action or carries unexpected fields, it stays visibly on hold with every material fact shown up front. Only you can answer your own; nobody else sees it.
- **Approvals nobody is answering** *(administrators only)*. AI coworker approvals keep going to an account that is not using the portal: it is deactivated, has not been seen for three days, or has never been seen. The card names the account, how many requests went unanswered in the last week, and which actions they were for. You cannot answer them for that person. The usual cause is an AI connection set up while the wrong account was signed in. Open **Review AI connections**, revoke that connection, and reconnect under the right account.
- **Friday review** — low-urgency research and improvement suggestions are grouped into one collapsed summary instead of interrupting the daily inbox. Open that summary when you want the individual items.
- **Compliance evidence review** — an expiring source card shows the exact published source and the claims DPF cites. After reading them, confirm they remain valid to renew the evidence date, or flag the source as changed so it stays open for correction.

## What You Can Do

- **Review the business decision** using the plain action on the card. In Simple view, builder-only links never appear as the main owner action — and neither does a placeholder button in their place.
- **Accept, keep, or narrow a proactivity boundary** without leaving the workspace.
- **Approve or decline a held coworker action** on the card. Once the answer is saved, or the time runs out, the buttons go away and the record stays readable. Pressing twice, or reloading and pressing again, cannot answer it twice.
- **Inspect the complete proposal** before deciding. Open **Technical evidence** for one clean drawer holding the human-labeled request parameters, destination (when named), governing reason, validity window, authorization scope, and compact audit identifiers (plus repository, commit, file, and blob for bound file reviews). Open **Complete proposed content** inside it to read the exact raw JSON proposal. Authorizing an evidence record permits that write. It does not independently attest that its tests passed or replace a required specialist review. If consequences are not established, the card says so and recommends holding.
- **Ask again** on a request that expired before anyone answered it. The same request comes back to you for a fresh decision.
- **Open Technical detail** when a builder or specialist needs the full source record.
- **Clear or snooze the Friday review** as one batch, or review an item individually.
- Ask your [digital coworker](../getting-started/ai-coworker.md) for a briefing on what is in the inbox and why.

An external assistant can also find its pending requests without a saved request
ID. Ask it to check its pending approvals; each result names the approval owner,
expiry, exact Inbox link and, for a saved-file review, the immutable file version
and check. The list contains only requests for the connected user and that
assistant. A long list reports when more requests remain in the Inbox. An exact
request ID still lets the assistant check whether that request completed. These
reads do not approve anything, transfer ownership or change permissions. If the
connection belongs to another account, reconnect under the intended account;
administrator privileges do not let you answer someone else's request.

## Not being asked the same thing again

Some requests are routine: nothing leaves your business, nothing is permanent, and nobody's access changes. On those, the card shows **Don't ask me again when this coworker does this**. Tick it before you choose **Authorize** and your answer stands for that coworker doing that same kind of action for you, so the request no longer comes to your inbox.

The choice is narrow. It covers only that coworker, that one kind of action, and only requests made on your behalf. A different coworker, a different action, or someone else's request still asks. Anything that reaches outside, cannot be undone, or changes someone's access still comes to you every time, even when the same action was ruled routine before. If your administrator has set a coworker to always ask, it still asks.

Right after you authorize, the card shows **Ask me again next time**. Choose it and you will be asked again from then on. An administrator deciding on your behalf cannot make your answer standing.

## How long a coworker's request waits

Scheduled Workroom coworkers can record an assigned stage's blocked report themselves. When a required action does need approval, the task waits on that request instead of asking again on its next run or on a new day. See [Workroom reports and approval waits](../workroom-approval-recovery.md).

A request that sends something outside your business, such as an email, a post, an ad or a pull request, waits 15 minutes. What it was going to send can go out of date, and it cannot be recalled once it is sent. Every other request waits up to seven days, so a request raised while you are away is still there when you come back. Before an approved request runs, it is checked again. An approval that is too old for what the action now is does not run.

If nobody answers in time, the request is not lost. It comes back in the Friday review as **Expired unanswered**, with no Authorize or Decline buttons, so a closed request can never be approved by accident. Choose **Ask again** and the same request returns to you for a fresh decision. Nothing is asked again unless you or your coworker choose to. A link to a request opens that request's own card, even when it is in the Friday review.

Deadline-bearing items show a plain tag such as **Due in 10 minutes**, **Due in 6 hours**, or **Due in 3 days** — always in the largest unit that is still accurate, so a short window is never dressed up as a long one. A window that has closed reads **Past due**. Impact tags call out exceptions that change the decision, such as **Costs money**, **Goes public**, and **Irreversible**; routine reversibility is left unstated.

---

*Derived from the [Attention Surface foundation](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/main/docs/superpowers/specs/2026-06-23-human-attention-surface-design.md) and the [cognitive-load redesign](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/main/docs/superpowers/specs/2026-07-17-needs-you-cognitive-load-redesign-design.md). This user guide is the owner-facing view; the specs hold the full rationale and non-goals.*
