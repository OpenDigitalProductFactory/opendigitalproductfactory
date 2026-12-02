---
title: "Business Operations"
area: workspace
order: 1
---

## Overview

**Operations** is the day-to-day business home inside the platform. Its stable
address remains `/workspace`, so existing bookmarks continue to work. It gives
you a cross-cutting view of what is happening now without requiring you to open
every business area. It also hosts managed documents when an operator needs the
maintained copy of a guide, note, policy, or imported source.

Open a Workroom to inspect its process and supporting evidence, including rooms
that have no separate work item. Reviewer failures can require attention even
when the room's recorded status has not changed. Missing or incomplete evidence
is labeled rather than treated as verified completion. See [Workrooms](work-rooms.md)
for access, process inspection and boundary details.

Opening a room by its ID retains that selection within its parent case. Process,
room evidence and workforce use the same room; shared messages are labelled as
case context. A missing or mismatched room selection does not substitute another room.

Process pauses appear in the room's attention summary. Observed execution
separates activity events from receipts, and the header shows the same recorded
or inherited human accountability as the workforce panel.

## Before you decide

A coworker request shows what would change, the affected work and its consequence.
Amounts, recipients, permission changes and deadlines stay visible when they
matter. An unresolved effect is labelled so you can hold the request until it is
clear. A reported result is the coworker's claim, not proof that the work passed.

The card opens with the one sentence you are saying yes to, then four short
lines: **If you authorize**, **If you decline or don't answer**, **Can it be
undone** and **Limited to**. **Authorize** and **Decline** come right after, so
one press answers it. Why now, who asked, and **Details** (the full proposal,
ids and supporting records, kept collapsed) come after the buttons. A link to a
request puts that request first in your inbox. Authorizing one request covers
that exact change once.

## Connecting business mail

The coworker beside the Mailroom can see the **Connect a mailbox** form and
which mailboxes are connected. Ask it to help, and it fills in everything
except the password or client secret, which you type yourself. For Gmail, use
IMAP, server `imap.gmail.com`, port 993 and an app password.

Mailroom tests the mailbox connection before saving it, then attempts a first
read. A successful connection test alone does not finish setup. If the first
read fails, setup stays incomplete; the saved connection remains available for
recovery. Use **Check now** after the provider recovers. A successful read then
completes setup, including when the selected folder is empty. An empty folder
does not prove a real business message has been processed or a reply delivered.

### Bills that arrive by email

When a supplier's invoice arrives in a connected mailbox, **Needs you** shows it
straight away as a bill to record and pay. It doesn't wait for the usual
acknowledgement window. **Record the bill** opens a new bill in Bills, where it
is approved and paid. **Open in Mailroom** shows the email. Mailroom doesn't copy
amounts out of the email, so check the figures against the invoice when you
record it. Acknowledge the email once the bill is recorded.

### Mail from your lawyers

Mail from your counsel, or about a legal matter, goes to its own **Legal** room,
which the business owner answers. Mailroom treats it as privileged. The
notification and the room name the sender and the reason, not what the letter
says. Open the item to read it. Mailroom does not draft replies to legal
correspondence, so **Draft a reply** says so instead of writing one. Answer
your lawyer directly.

## Checking an approval result

An approved saved service check can also show its original observation and
classifications in **Request details**, for platform administrators. See
[Authority and audit](../platform/authority-and-audit.md#separate-the-failure-domains)
for the limits of that recorded report. Opening it does not rerun the check.

After you approve or decline a coworker's request, the Inbox keeps its result.
The request's link opens that result directly, including after a refresh. Open
**Recent approval results** to review recent decisions separately from work that
still needs you. Completed decisions do not increase the attention count.

The Inbox starts with three decisions. Choose **Show more** to reveal the rest,
or **Show fewer** to shorten the list again. A request's direct link reveals its
card automatically. Its approval summary shows how many requests
are waiting in total and how many are available in this view. Use **Older requests** to continue
through the queue and **Latest requests** to return to the newest requests.
After a decision, another request may fill the cleared place; the pending total
shows your progress. The displayed-item count also includes other notices and
is not the full approval total. If the queue cannot be read, it says unavailable.

A coworker's approval-status check sees requests from that coworker only. An
empty result does not mean your whole Inbox is empty; other coworkers may still
need your decision. Use the Inbox's pending total for the requests you can access.

An approval and a completed action are separate facts. The result says whether
the action completed, failed, could not run, or expired, and explains the next
step. Older decisions without a recorded result say the outcome is unknown.
Do not approve again just because the original card disappeared; your assistant
can check the result and the affected work first. You can only read your own
approval results.

For a failed handoff, a verified saved refusal explains why transfer stopped.
**Inspect original Workroom** opens the original room only when you still have
access. Missing or conflicting execution evidence stays explicit; a result or
inspection link does not authorize another attempt. Private handler text stays
out of the result.

Your assistant can also check the stored action evidence for an approved
provider-account test without running the test again. It reports the saved test
outcome separately from the approval status. Missing, conflicting or unsupported
evidence stays explicit. A saved test success alone does not prove a completed
Responses verification or a quota update. Private test output is not returned.

For service-setting changes, the result distinguishes the request's report from
verified evidence that the change ran. If the effect or recovery is unconfirmed,
your assistant must reconcile the original request before another attempt.
Viewing a result never retries it.

How long a coworker's request waits for you, and what happens if nobody
answers, is explained in [the attention inbox guide](attention-inbox.md#how-long-a-coworkers-request-waits).

## Operations and Performance

The main rail separates two different decisions:

- **Operations** answers “what is happening now, what conflicts exist, and what
  should happen next?” It contains current work, queues, physical resources, and
  immediate actions. The resource cards are also exposed as an accessible list,
  so the same current-state facts are available without relying on the spatial
  layout alone.
- **Performance** answers “how is the business doing over time, and what is
  driving the result?” It is available only to authorized owners and operations
  managers. The dashboard reads precomputed local-business-day snapshots so it
  does not slow current Operations work. Use the period choices to compare days,
  open a metric's **How this is calculated** disclosure to inspect its definition,
  version, source owner, and model-level lineage, or follow **Open source
  operations** to investigate the underlying work. The **Trends** section lets
  you switch among the headline measures; its chart has a **View trend as a
  table** alternative with the same period values. The **Owner brief** ranks the
  largest observed changes, identifies headline gaps that deserve review, and
  says plainly when connected lineage cannot yet prove why a result changed. It
  never labels movement good or bad without a target and business context. The
  freshness badge uses the oldest contributing source update, so one current
  metric cannot hide a stale sibling; a failed refresh keeps the previous valid
  result instead of replacing it with zeroes. Metrics whose canonical source is
  not connected say **Not available** and explain what is missing. **Export this
  period** downloads only aggregate metrics for the selected period, not customer,
  employee, booking, or physical-resource records.

Performance is a separate main destination, not a tab inside Operations. Simple
navigation keeps the day-to-day Operations surface and hides the manager view;
Full navigation exposes both when the signed-in role is permitted.

## Spatial operations for tables and rooms

Operations changes its primary visual model to match the business instead of
forcing every physical resource into the same card grid.

- Restaurants open into a compact **Host stand** that keeps the ranked waiting
  queue, two-dimensional floor plan, server load, active turns, and reservations
  to watch in one bounded working area. The floor shows table position,
  availability, service state, and server load; **Table list** exposes the same
  facts without relying on position or color alone.
- The restaurant coworker recommends a compatible table and explains capacity,
  timing, and server-load tradeoffs, but the host must choose **Confirm seating**
  before anything changes. The embedded floor is locked against accidental pan
  and zoom during service so selecting a table does not move the drawing.
- Hotels and other room-based businesses use a **Room rack** first: rooms run
  down the page and dates run across it, so continuous availability, arrivals,
  departures, and assignment conflicts remain visible together.
- **Floor & wing** answers a different question: where a room is and what needs
  attention nearby. **Accessible list** provides the complete semantic
  alternative for keyboard, assistive-technology, and dense scanning needs.

Room operations deliberately keep four state axes separate. **Occupancy** says
whether the space is vacant, reserved, occupied, or due to turn. **Readiness**
tracks cleaning and inspection. **Inventory** says whether the room may be sold
or assigned. **Privacy** warns whether staff may enter. Text labels accompany
color throughout, because a room can be occupied, dirty, sellable, and subject
to a do-not-enter restriction at the same time.

When the room view is marked **Demonstration**, it is an honest preview of the
operational grammar, not live hotel data. Live assignment, housekeeping, and
maintenance commands remain unavailable until the business's durable room
provider is connected.

## The ward, for a shelter

An animal rescue opens **Operations > Ward** to answer the two questions a
shelter asks all day: where an animal is, and how much room is left.

- The board states **occupied of total** and **free** before anything else, then
  draws kennels and foster homes grouped by your own area names. A free place is
  visible without counting rows.
- **List** shows the same units as a table when you want the area and state per
  row. It carries every unit the map does.
- A unit held out of service — a deep clean, a repair — shows its reason and is
  **not** counted as free.
- If the shelter is holding animals with no kennel recorded, the board names
  them and says the free count covers only the animals it can place.
- Each occupied place shows the animal's **photograph**, so you recognise who is
  in the run without reading every label. A unit shows the name alone when no
  photograph is on file.
- Where someone has applied, the place says so. **"Dana is coming for them"**
  means an approved adopter, a home check, or a meet-and-greet. **"Someone has
  applied"** means an enquiry nobody has answered yet.
- **Place or move** records the animal in an open kennel or foster home. Moving
  closes the prior stay and keeps it in history.
- **Release a current stay** closes housing without deleting the record.
- **Housing setup** adds, pauses, returns, or retires housing. It stays folded
  until the roster itself needs attention.

Two states are deliberately different. A shelter that has recorded **no
housing** sees "No housing recorded yet" and no free count at all, because
having told the system about no kennels is not the same as having no room. A
shelter whose units are all full sees a free count of zero.

The combined figure counts animal capacity rather than resource rows. A foster
home with three approved places contributes three; blocked and retired housing
contributes none. The same source feeds the Operations summary, so the number
used in a capacity conversation is the number the Ward is drawing.

## Rescue operations

A Pet Rescue installation opens **Operations > Rescue operations** for the
animal journey as a whole. The workspace follows three connected value streams:

1. **Intake and protect** records the animal's durable identity, admission,
   legal hold, and safe housing decision.
2. **Maintain health and welfare** brings daily work, appointments, medical and
   welfare facts, corrections, and exceptions together around that same animal.
3. **Place and support** tracks adoption applications, placements, returns, and
   the funding used for care.

Use **Animals**, **Intake**, **Housing**, **Daily care**, **Adoptions**, and
## When the ward is full

### Admitting an animal

**Intake** admits an animal in one step: identity, the intake source (stray,
owner relinquished, transfer, born in care, return, or seizure), an optional
legal or policy hold, and the housing it goes into. The admission either houses
the animal or refuses with the reason, so custody without a place, or a place
without custody, cannot exist.

Each animal in intake shows its checklist: identity and microchip check, intake
examination, weight, vaccination, parasite treatment, sterilization, behaviour
assessment, and housing. Every item is satisfied by a dated record with the
person or provider who did the work. A note that an animal "is spayed" does not
count; the sterilization record does, and it holds the animal back until its
recovery date has passed.

The page explains, in words, why an animal is not yet placement-ready. A hold is
released by a person with a reason. **Verify placement readiness** appears only
when every reason is gone, and it re-checks the same facts before the animal
moves on to Adoptions.

### Daily care rounds

**Daily care** is the list a volunteer opens in the morning. A routine (feed,
water, medication, walk, clean, weigh, welfare check) is set up once per animal
with a time of day, every day or on chosen weekdays, for a fixed course or
ongoing. The platform turns it into dated rounds two weeks ahead, so the list
exists whether or not anyone remembered.

Each round is recorded with what happened. Done or partly done closes it. Did
not eat, refused, or a concern needs a short observation and raises a welfare
follow-up that a person must take on and resolve with a note. A medication
round that is still open two hours after it was due can be escalated the same
way; the page shows how many are waiting. Nothing here decides treatment. It
makes sure a person sees it.

### Veterinary visits

Below the care rounds, **Veterinary visits** books an animal at a partner
practice. A practice is registered once with its contact and arrangement (a
charity rate, a monthly account, a credit limit) and becomes both a place a
visit can be booked at and a supplier that bills can be recorded against.

Each kind of visit carries a recovery period: a spay or neuter surgery holds
the animal for a week, a dental for a day, a check-up not at all. Until
recovery ends the animal cannot be placed, and the intake checklist says so.
Closing a done surgery records the vet who performed it straight onto the
checklist, so nobody re-types it. A missed or cancelled visit needs a reason
and lifts the recovery hold.

### Adoptions

**Adoptions** turns an enquiry into a decision. An application records the
applicant and the screening answers a rescue actually decides on: housing,
other pets, children, landlord permission, and experience. It moves through
screening, a meet-and-greet and a home check (each a dated visit on the
animal's work list), and then approval.

Approval reserves the animal for that one applicant. Nobody else can be
promised the same animal, and an animal that is not placement-ready, or is on a
hold, cannot be reserved. Completing the adoption records the adopter, closes
custody, withdraws the public listing, frees the kennel, and records the fee
as a donation toward that animal's care. It is never a price.

A returned animal always comes back. Recording the return keeps the placement
and its reason in history, reopens custody as a return, and puts the animal
back through the intake checklist before it can be placed again.

If every place is taken, the board adds a review. It is the only time it appears.

The review lists the animals that have waited longest with nobody waiting for
them, and prints the reason for each one. It also lists everybody it refused to
consider and why — an animal under a legal hold, one with an approved adopter or
an unanswered applicant, one still being assessed, or one that has already left
your care. Those are never on the list, however long they have waited.

**Nothing on the review acts.** There is no button. It exists so that the
reasoning is assembled and written down for you, not so the decision is made for
you. You decide, and you can disagree with it.

If every animal is protected, the review says so and asks you to find room
another way, rather than offering somebody up to fill the list.

**Stewardship** to move between those perspectives. Housing opens the existing
Ward board; it is not a second capacity record.

Every summary identifies its source state. **Current** means the source was
read, **No records yet** means it was read and contained no relevant facts, and
**Unavailable** means it could not be read. The workspace never turns an
unavailable source into a reassuring zero.

The public adoption listing is optional. It presents an animal to prospective
adopters, but it is not the animal's operational identity. Removing or changing
a listing therefore does not erase custody, care, placement, or cost history.

## Confirming an operational suggestion

An AI coworker can suggest an assignment, but the suggestion is not a completed
business action until the durable operations provider confirms it.

- **Assigning…** means the command is pending. Keep the page open while the
  current version and availability constraints are checked.
- **Confirmed** means the assignment was durably committed.
- **The operation changed** means another operator or process changed the same
  current state first. Operations rolls back the optimistic selection, shows
  safe alternatives when the provider returns them, and lets you retry against
  the latest version.
- **Command unavailable** means the current archetype has no durable command
  provider connected. The platform deliberately does not pretend the suggestion
  was applied.
- A rejected or failed command leaves the business state unchanged.

## Which installation you are on

Operations no longer opens with a panel describing this installation. The
arrival signal is now a short badge beside the logo, for example
**NORTHWIND DEV**, naming the company that operates this installation and the
job it does.

A production installation shows no badge. Production is the unmarked default, so
a badge always means "this is not production" — which is the one fact that stops
you acting on the wrong installation. If the platform cannot work out what this
installation is, it shows no badge rather than guessing.

Select the badge to open [what this installation is](../operations/index.md#what-this-installation-is),
where the full detail and the controls live.

## Correcting the identity

Open **Change what this installation is** to set its main job, its environment,
and the production installation it is paired with.

Choose **Show me the impact** first. The preview lists the fields you are
changing, what each stance becomes, any brake that gets looser, and the evidence
that stops describing this install. Nothing is saved until you confirm that
preview, and editing a field afterwards asks you to look again.

The installer owns the environment for this host. If the installer already set
one, your choice here is recorded but the installer's value stays in force, the
panel says so, and the record is marked **Needs review** until the two agree.
Re-run the installer with `--environment-class` to change the value in force.

## Key Concepts

- **Tiles** — Summary cards for each platform area showing the metrics most relevant to your role. Tiles update in real time and act as shortcuts into the area they represent.
- **Activity Feed** — A chronological stream of recent actions across the platform, filtered to things you're involved in or watching.
- **Calendar** — Upcoming dates pulled from your backlog items, leave requests, deadlines, and any scheduled events in the areas you have access to.
- **Managed Documents** — Maintained documents with lifecycle state, versions, references, and publication status.
- **"Needs you" inbox** — The one place for business decisions that need you now. Routine technical recovery stays with your digital team, while money leaving the business and public actions always come to you. Administrators also see when AI coworker approvals keep going to an account nobody is using.
- **Workrooms** — Active, access-controlled places where people and AI coworkers coordinate toward a named outcome. A case can contain several rooms. Select one to see its process and owners. Links by room ID retain that selection within the canonical case, including the operation and filter context.

## What You Can Do

- See a consolidated current-state snapshot across the business from one screen
- Click a tile to jump directly into the relevant area
- Review recent activity from colleagues and digital coworkers without leaving your workspace
- Access your calendar for today's events and upcoming deadlines
- See your calendar in Google Calendar, Outlook or Apple Calendar: on the business calendar, under **Subscribe from another calendar app**, select **Create link** and copy the private link into your calendar app. The link is shown once. It carries only what your role can see, and **Replace link** or **Turn off** stops the old link at once. Links from before this change, which used your account id, no longer work; create a new one.
- Open [Managed Documents](documents.md) to review document state, versions, and references
- Check [which file formats](supported-file-formats.md) coworker attachments, onboarding uploads, and Workbook imports can read
- Open [My Work and Workrooms](work-rooms.md) to see the outcome, accountable participants, current attention, activity, and next action for active company work. Room access is checked before internal context loads; participant details explain each person or AI coworker's role, current work, authority, and sponsorship. Connected communication channels link back to the same canonical room and cannot treat message delivery as completed work. Each room also states the pace it works at — how persistently the coworker follows up, whether it asks before acting, and why — which quietens outside your operating hours without ever changing what the coworker is allowed to do.
- Each room also names the human accountable for it and says where that answer came from, alongside the workers in the room and any subagents they delegated — see [who is accountable, and who is working](work-rooms.md#who-is-accountable-and-who-is-working)
- A Workroom that is not attached to a work item opens as [its own case](work-rooms.md#opening-a-workroom-that-has-no-work-item) instead of reporting that the page could not be found
- Use your digital coworker to get a personalized briefing on what needs your attention
- Select the installation badge beside the logo to open [what this installation is](../operations/index.md#what-this-installation-is) and correct it
- Open the ["Needs you" inbox](attention-inbox.md) to review plain-language decision cards, weekly batches, and the full technical record when needed
- Approve or decline a coworker action that is held waiting on you, with the exact record and the time left shown on the card
