# T3CK Group ERP

The operational system and enterprise resource planning portal for T3CK Group, consolidating task workflows, workforce management, sales opportunities, and procurement.

## Language

### Addresses

**Address** (of a window or page): the URL that opens exactly what is on screen (spec #1013). Open a window, copy the link, paste it in another tab, and the same window opens. Every window that can be opened has one, and the Copy link button in its header copies it.

- A record window opens over the current page with `?open=<kind>:<id>`, where kind is `task`, `group-task`, `sor`, `sor-quick` or `pr`. The open tab is `&view=<tab>` (an SOR tab, or `chat` / `items` on a Purchase Request). Written by `src/utils/recordLink.js`, opened by GlobalDetailManager.
- On `/sors`, `?view=` is only the open SOR's tab. The register's own My work view is `?scope=mine` (the old `/sors?view=mine`, with no `open=`, is rewritten to it once). A row click opens the SOR through `?open=sor:<id>`, the same window a shared link opens.
- A conversation is `?chat=<kind>:<id>` or `?chat=inbox`. A Calendar entry is `?entry=<kind>:<id>`.
- A big record has a page of its own: the PMS file is `/purchasing/pms/<sor id>`.
- The old shapes keep working forever, because notifications and bookmarks still carry them: `/purchasing?request=<id>`, `/sors?record=<id>` (with `&view=<tab>`) and `/opportunities?record=<id>` (which goes on to `/sors`). Each is rewritten once, as a replace so Back does not return to it, to the new `?open=` address.
- A new window or page gets an address in the same change. A window's tab, a chosen row or a step goes in the address; an unsaved draft does not. Nothing in an address changes who can read the record; a person without access gets the "no access" toast.
- The SOR brochure share link is a different thing (a public link to the quotation) and keeps its name.
_Avoid_: Deep link, Permalink

### Navigation & Workspaces

**Workspace**:
The personal domain for an authenticated employee containing their own daily execution items, personal schedule, and self-service requests.
_Avoid_: Main, Home

**Self-Service**:
Actions and records where the acting user is the subject (e.g., logging individual tasks, applying for personal leaves or offset hours).
_Avoid_: Management, Admin

**Module**:
A cohesive business capability domain (e.g., Operations, Sales, Human Resources, Procurement, Administration) containing operational registers and administrative views.
_Avoid_: Category, Tab, Page Group

**Approval**:
Any yes or no that a named person owes on a record before it counts, across every module. Each module keeps its own word for its step: an IPAS section's Sign-off, a task's Grade, HR's Verification, a Transmittal's Check by, a Costing Matrix's Bid Decision, a Purchase Request's Request approval. A Decline is a no, with a reason, and the record stays where it is; a Return, also with a reason, sends it back to its author to fix and send again. A Packing List's Packed by and an SOR's Optional Action are not Approvals: nobody owes a yes.
_Avoid_: Sign-off, Grade, Verification or Check by as the umbrella word (each names one module's step)

**Approval type**:
One kind of Approval, with its steps in order and who may answer each: Time off, an IPAS section, Request approval.
_Avoid_: Workflow, approval flow (a Flow is the SOR's path of Stages)

**Approver list**:
The named people who may answer one step of an Approval type. A step answered by a person's own department head or by HR has no list.
_Avoid_: Signer list, decider list (one module's word for its own)

**Access Group**:
A named set of rights that people are put in, such as Sales, Purchasing or Finance. A person can be in several, and their access is everything their groups give; what no group gives is refused. The only way to get access: a department or sub-department never gives any, and nobody holds a right outside a group. Not an Employee Group, which only names people for a Sales Flow, and not an Approver list, which says who answers an Approval.
_Avoid_: Role, Permission set, Access flag

**Approval Center**:
A centralized cross-cutting hub where supervisors, department heads, and HR officers review and act on pending submission queues across domains.
_Avoid_: Approvals Tab, Verification Page

### Domain Modules & Entities

**SOR (Sales Opportunity Registration)**:
One registered commercial deal — the record tracking a potential sale, its client requirements, quotations, and special procurement requests. Named by Policy CCPR-2026-001, Annex C. Earlier drafts of this glossary expanded it as "Sales Opportunity Record", which the policy does not say.
_Avoid_: Opportunity, Lead, Deal, Sales Opportunity Record

**SOR number**:
The ERP's own number for an SOR (SOR-198), given when it is registered. Every
SOR has one.
_Avoid_: SO number, Sales Reference

**S0 card**:
The box at the top of the SOR window that shows the SOR's S0: the number, whether
Odoo found it, when it was last read, how many products came from it, an Edit
button while the S0 can still change, and a lock icon once it cannot. The S0
changes only through it (and the registration form and the Sales Reference Stage
Field, which use the same input and the same save). Why it is locked shows on
hover only (see Hover detail).
_Avoid_: Sales Reference box, SO field

**Locked S0**:
An S0 that can no longer be changed by the people who work the SOR. It is free
to change or clear in the deal's first Stage (Lead on the old pipeline). Past the
first Stage an empty S0 can be filled once; after that it is locked. Only a Super
Admin can change a Locked S0, and must give a reason, which goes in the deal's
history. No one can give an S0 that is on another SOR that is not deleted.
_Avoid_: frozen S0, read-only S0

**SO number**:
The Odoo sales order number of an SOR (S04081), kept as its Sales Reference. An
SOR may not have one yet. Purchasing writes it before the project name ("S04081
BFP Command Bus"), so an SOR is found by its SO number, its SOR number or its
project name.
_Avoid_: SOR number, Order ID

**SOR Register**:
The centralized index and management table of all registered SORs.
_Avoid_: Opportunities Page, Opportunity Registration

**SORS (Sales Opportunity Registration System)**:
Where the whole commercial process runs — the SOR Register, its board, and every SOR's journey through its Sales Flow. The SOR is the entry point; SORS is the process it enters. The company's own name for this system, from Policy CCPR-2026-001, Annex C, and the name the first migration was written under. It was briefly renamed "CRM" (issue #206) and renamed back; see ADR 0024 for why an imported industry word was the wrong one for a thing the board had already named.
_Avoid_: CRM, SOR / CRM, SOR system

**Retail Order**:
One Odoo sale order placed through a Marketplace Storefront. Not an SOR: it has no proposal, bidding, negotiation or award, so it runs no Sales Flow and stays out of the SOR Register, the pipeline and the commission engine. Seen only on the Retail screen.
_Avoid_: Retail SOR, Retail deal, Shopee deal, Online order

**Marketplace**:
The platform a Retail Order was placed on — Shopee or Lazada.
_Avoid_: Channel, Platform, Storefront

**Storefront**:
One shop on a Marketplace, held in Odoo as the order's customer (e.g. Shopee T3ck Outdoor). A Marketplace can have several.
_Avoid_: Marketplace, Shop, Partner

**Marketplace Order ID**:
The Marketplace's own number for a Retail Order (e.g. 2609020BTB5E8F) — the key the Marketplace's own income reports use.
_Avoid_: Order ID, Sales Reference, SO number

**Order Amount**:
A Retail Order's Odoo total — list price, sometimes typed lower. Never what the buyer paid on the Marketplace.
_Avoid_: SRP, Sales, Gross, Total sales

**Order Income**:
What the Marketplace pays out for a Retail Order after its fees, as typed by the salesperson from the Marketplace's own breakdown. The figure the Retail screen totals.
_Avoid_: Actual income, Net, Payout, Revenue

**Marketplace Fee**:
What the Marketplace deducts from a Retail Order, as typed beside its Order Income. Marketplace Fee plus Order Income routinely differs from Order Amount, because Order Amount is not what the buyer paid.
_Avoid_: Commission, Charges

**Fee rate**:
A Marketplace's cut of what its Retail Orders brought in: Marketplace Fee ÷ (Marketplace Fee + Order Income), over the orders that have both. Not a share of Order Amount, which is not what the buyer paid. Blank when no order has both.
_Avoid_: Commission rate, Take rate

**Income Note**:
The To-Do a salesperson logs on the Odoo order carrying its Marketplace Order ID, Marketplace Fee and Order Income. Usually left open, never marked done.
_Avoid_: Log note, Activity, Remarks

**Missing Income**:
A Retail Order whose Income Note gives no Order Income.
_Avoid_: Unverified, Incomplete

**Suspect Income**:
A Retail Order whose Order Income exceeds its Order Amount, or whose Marketplace Fee is at least its Order Amount — a sign the Income Note belongs to another order.
_Avoid_: Mismatch, Unreconciled

**Shared Marketplace Order ID**:
Two or more counted Retail Orders carrying the same Marketplace Order ID, usually one sale entered twice in Odoo. Both stay in the totals; the Retail report lists each under its salesperson to chase, as "Same Marketplace Order ID as S0xxxx". Not Suspect Income.
_Avoid_: Duplicate, Double entry

**Company**:
The organization an SOR is being sold to — the account, not a human. Verified against Odoo's commercial partner whenever the SOR carries a Sales Reference.
_Avoid_: Client, Client Name, Customer, Account

**Client record**:
One Company as the ERP keeps it, with its own page (`/clients/<id>`). The database links each SOR to one: by the Odoo partner when the SOR has one, else by the exact text typed; names that only look alike are suggested to a Super Admin, who can merge them. A merged record stays, hidden, and its address opens the winner. Retail and practice SORs have none. Its page shows only the SORs the reader may open.
_Avoid_: Account, Customer record

**Contact Person**:
The individual at the Company that the salesperson actually deals with. Free text by design — it routinely carries a mobile number or a working nickname that Odoo does not hold.
_Avoid_: Client, Contact Name

**Group Task**:
A collaborative project or shared task assignment involving multiple team members with defined roles and templates.
_Avoid_: Project, Shared Task

**Evaluator** (of a Group Task):
The person who rates the members once the work is done. Set on the Group Task
(by the Stage Action that created it, or changed later by the creator, a head or
a super admin); when none is set, the creator rates. Not the creator: the
creator is whoever made the task, which for a Stage Action is whoever moved the
Stage.
_Avoid_: Rater, Reviewer, Approver

**Awaiting Evaluation** (a Group Task status):
Every member has marked their assignment done and the Evaluator has not rated yet.
Reached on its own when the last member is done, and left again if a member
un-marks. It is not Completed: Completed means the task was rated and handed to
HR, so a task that is done but unrated can never look finished. A task made
before this flow keeps moving by hand only, and gets no reminders.
A creator, Evaluator, head or super admin can also send a task here by hand when
some members will never finish. A task left unrated is chased: the Evaluator is
reminded, and at the end the creator and the Evaluator's department heads are told.
_Avoid_: Done, Ready to Rate, Pending Rating

**Start Date** (of a Group Task):
The day a Group Task's work begins. Independent of when the task was created
and of its Due Date — neither is derived from the other. Required.
_Avoid_: Start Time

**Due Date** (of a Group Task):
The day a Group Task's work must be finished; what its countdown counts down
to, and what it is overdue against. Required, as is the Start Date. "End date"
and "deadline" mean this same date.
_Avoid_: End Date, Deadline

**Checklist Item**:
One step on a task's checklist, ticked when done. It may carry its own due
date, never later than the task's Due Date, and remarks: a short note anyone
on the task may write.
_Avoid_: Subtask, To-do

**Lead Time** (of a Group Task):
A free-text note on how long a Group Task's work is given — "120 calendar
days", or "Extended" once the client grants more. Never computed: an extension
is recorded by moving the Due Date by hand. Not an Offer's lead time, which is
how fast a supplier delivers to us.
_Avoid_: Duration, Contract Duration

**Individual Task**:
A task with one owner, tracked on that person's own list rather than as
shared work. The other kind of task a Stage Action can create, alongside a
Group Task: same trigger, same fire-once rule, but no members and no roles —
it says what one person must do. Its kind of work is named by its Category,
not by a Tag. It has no title of its own: its Project / Campaign Title stands
in as one, and its Category when that is blank.
_Avoid_: Personal Task, My Task, Solo Task

**Tag**:
A label from one managed list, put on a Group Task by hand or by the Stage Action that created it, saying what kind of work it is. Individual tasks say that with their Category instead. Where a task came from — an SOR — is its source, not a Tag.
_Avoid_: Label, Category (when meaning a Group Task's kind)

**Employee Directory**:
The workforce register and profile repository for company personnel.
_Avoid_: HR Management, User List

**Call Sign**:
The short number each person goes by inside the company — 101 is the boss, so "as per 101" means the boss asked for it — kept on their employee record. Paper forms name signers by it ("Check by … 1001"), so printed forms print it under a signature, and signer lists are seeded by it. The IPAS sheet's "Created By" column is the raiser's call sign. An identifier people say aloud, not a login or payroll number. The list of who holds which call sign is private and is never kept in this repo.
_Avoid_: Employee code, Employee ID

### Time Off & Overtime

**Time Off**:
Any time an employee is away from work that HR keeps a record of: SIL, LWOP, an Offset, or undertime. Overtime is not Time Off; the HR area covers both under the name "Time Off & Overtime".
_Avoid_: Leaves (as the name for all of them)

**Company holiday**:
A day on HR's holiday list (Settings > HR & Schedule > Holidays), taken from HR's yearly holiday memo. A Regular holiday is a paid day off; a Special non-working day closes the office, no work no pay; a Special working day is a normal work day that is still marked. A leave filed over several days skips the days the whole office is closed. A regional holiday names its place and is shown on the Calendar, but not skipped, because the app does not know who works where.
_Avoid_: Day off (for a holiday), Non-working day (for a holiday)

**Offset**:
Time off an employee pays for with their Offset Credits. Not a leave: it spends overtime already worked, not a leave entitlement, though it is filed on the same paper form as a leave (TG-11).
_Avoid_: Offset Leave, Leave credit, OT slip

**Offset Credit**:
Overtime hours HR approved to be banked instead of paid, held in the employee's offset balance until an Offset spends them.
_Avoid_: Comp time, Offset leave balance

**Service Incentive Leave (SIL)**:
Paid leave drawn from the employee's SIL balance. The printed form calls it Leave With Pay (LWP).
_Avoid_: Paid leave (as a separate type)

**Meal Break**:
The unpaid hour taken off a filed time window that covers a meal hour —
lunch is 12–1pm. Dinner and breakfast are meal hours HR may switch on
later; until then only lunch counts. Taken off by the clock, not by the window's length; HR may
keep the hour in on review when no break was taken, giving a reason.
_Avoid_: Lunch deduction, Break time

**LWOP (Leave Without Pay)**:
Time an employee was away with no pay and no balance spent, whether they filed for it ahead or simply did not come in. Kept for records only. HR may record one after the fact for an employee who never filed, and it stands as approved.
_Avoid_: Absent, AWOL, Unpaid leave

### Memos

**Memo**:
A numbered notice HR posts to everyone or to chosen departments. What HR uploads is the Memo itself, not an attachment to it: a Word or PDF document, pictures, or both. HR can add, replace, remove and reorder the pictures later, as a small fix or a new version. It stays pinned on every page for a set number of hours (24 unless HR picks another), then lives on the Memos page. HR prints it, or saves it as a PDF, with who signed the current version and who has not. Not a Broadcast, which is a short system message that expires.
_Avoid_: Announcement, Broadcast, Notice

**Memo Acknowledgement**:
An employee's e-signature on a Memo, saying they have read and understood it. A small fix to a Memo keeps the acknowledgements; a new version asks everyone again. Anyone who can open a Memo can see who has signed it and who has not; the signatures themselves are for HR only.
_Avoid_: Read receipt, Seen

### Company Forms

**Forms list**:
The company's one list of its paper forms, on the Forms tab of the Files page: each form's name, code, revision, department and blank file. Everyone reads it and downloads the blank; HR and Super Admins keep it. A form the app prints takes its printed code and revision from here. A missing value reads "Not set".
_Avoid_: Form library, Templates, Document control

**Revision** (of a form):
Which issue of a form is current, typed as the company writes it on the paper, with the blank file that goes with it. Putting up a new revision replaces both; the earlier one is kept with the dates it was in use, for HR and Super Admins to open. Correcting a typo in a form's details is not a new revision.
_Avoid_: Version

**Retired form**:
A form taken off the Forms list because the company no longer uses it. Nothing is deleted: HR and Super Admins can still show it, read-only, with its earlier revisions, files and history. It cannot be put back, and a form the app prints cannot be retired.
_Avoid_: Deleted form, Archived form

### Meetings & Calendar

**Calendar**:
The one company-wide calendar every dated record shows on: Activities, Time Off and overtime, the SOR dates a Sales Flow marks "Show on Calendar" (seen only by those who can read the SOR), and the Due Dates of Group Tasks; more kinds later. Each thing drawn on it is a Calendar entry. A Group Task's Due Date shows by itself, without anyone filing it, to the task's members, creator and Evaluator; others who can open the task see it only on asking. It is not the Activity filed with "Add to Calendar", and a task can show both. HR's view and an employee's own view are filtered views of it, never separate calendars.
_Avoid_: TG Calendar, Central Calendar, Leave Calendar

**Activity**:
One thing the company does at a set time, filed by an employee: a Meeting, an Admin Task, an Operations Task or an Event. It names its Lead, Participants and purpose. The same record from filing, through approval, to the day itself; it holds its slot from the moment it is filed until it is declined or cancelled. It stays editable after its day, all of it, by the person who filed it, so it can record what really happened; such a change goes back to no one for approval and notifies nobody, and cancelling it after its day means it did not happen. An Activity that happened is never cancelled to say so: its Status says how it went. It replaces the old Meeting Request. The code still says `meeting_requests` for the table, its functions and its notification types; only the words on screen changed.
An Activity can be filed from a Group Task ("Add to Calendar") and stays linked to it. Its title is the Group Task's own, always current, never typed over. The form starts with the Group Task's members as Participants (copied once; later member changes do not follow) and its Start Date, or today if that has passed, to its Due Date as the days; all of that can be changed. A Group Task has at most one such Activity at a time; once that Activity is declined or cancelled, it can be added again. Anyone who can open the Group Task can add it. Everyone sees it on the Calendar, like any Activity, but only those who can open the Group Task can follow it back there. Cancelling the Group Task asks whether to cancel its Activity too.
_Avoid_: Meeting Request, Booking, Task (alone)

**Status** (of an Activity):
A short word or phrase saying where an Activity stands, in the team's own words: "Shipped", "Delivered", "Done". Anyone named on it (the person who filed it, its Lead, a Participant), HR or a Super Admin sets it, changes it or clears it at any time, before, during or after its days. One at a time: a change replaces it, and the Activity's history keeps every earlier one with who set it and when. A word anyone has used is offered again to everyone, most used first, so nobody types it twice; HR can take a misspelt one off the list without changing the Activities that carry it. It never touches the Activity's approval and never frees its slot, so the approval's own words (Approved, Pending, Returned, Declined, Cancelled) cannot be a Status: an Activity that did not happen is cancelled instead. It shows on the Calendar entry, in its panel and in My Activities. Each change tells the person who filed it, the Lead and the Participants, except whoever made it.
_Avoid_: Done state, Completion, Outcome, Status (for the approval)

**Approval** (of an Activity):
Where an Activity stands with HR: Pending, Returned, Approved, Declined or Cancelled. The badge on its card. Not its Status.
_Avoid_: Status

**Activity type**:
Which of the five an Activity is: Meeting, Admin Task, Operations Task, Event or Group Task. Group Task is the type of an Activity filed from a Group Task, and of no other: the ordinary form never offers it, and Add to Calendar always uses it. It has no Venue and no meeting link, may run several days, and is filed by anyone who can open its Group Task; it waits for HR only when HR switches "Waits for HR" on for it (off by default). Switching the type off hides Add to Calendar on every Group Task; Activities already filed stay. Only a Meeting has a Venue, a meeting type (Onsite, Online or Hybrid) and a meeting link. Only a department head can file an Event. HR approves a Meeting with a Venue (Onsite or Hybrid). An Event waits for HR only when HR switches "Waits for HR" on for Events in Settings > Activities; the app default is off, so an Event is approved the moment a head files it. Every other Activity is approved the moment it is filed.
_Avoid_: Category, Kind

**Venue**:
A room an Activity is held in: today the Conference Room, the Admin Office or Reception (HR adds it in Settings). Each Venue is booked on its own, so two Venues may host Activities at the same time, but one Venue never hosts two.
_Avoid_: Room, Location

**Lead**:
The employee who runs an Activity. Any employee can be the Lead, not only a department head; the form fills in the person filing by default. Not its approver: HR alone approves an Activity that needs approval. Replaces Facilitator.
_Avoid_: Facilitator, Host, Organizer, Chair

**Participant**:
An employee named on an Activity as attending. People from outside the company are Guests, typed in by name, never Participants.
_Avoid_: Attendee, Invitee

**Return** (of an Activity):
HR sending an Activity that needs HR back to its applicant with a note to fix it. Only HR returns one. Sending it again puts it back in front of HR. Not a decline, which ends the Activity.
_Avoid_: Reject, Send back

### Facilities

**Area**:
A place that gets cleaned, such as a room, the comfort rooms or the railings. Each has a floor, a schedule (every day or chosen weekdays) and a place in the list. HR and Super Admins set them up in Settings > Facilities; one that is no longer cleaned is retired and keeps its history. It is not a Venue, which is a room that gets booked.
_Avoid_: Room, Zone, Location, Venue

**Facilities staff**:
The people with the Facilities right, given by the Facilities Access Group. They tick areas clean; every employee can read the Facilities page. A Super Admin is not one unless in the group.
_Avoid_: Janitor, Cleaner, Utility

**Status** (of an Area):
Where an Area stands on one Manila day: Clean, Not yet, Needs cleaning, Skipped or Not due today. A new day starts with nothing done. On a past day "Not yet" reads "Not cleaned".
_Avoid_: Done, Dirty, Pending

**Report** (of an Area):
An employee's word that an Area needs cleaning, with an optional note and photos. An Area has one open Report at most; whoever reports while it is open joins it. It stays until Facilities staff mark it clean or everyone on it takes it back.
_Avoid_: Ticket, Complaint, Request

**Skip** (of an Area):
Facilities staff setting an Area aside for one day, such as a room in use, with a reason if they give one. It counts as handled, so the day's list can finish, and the Area can still be marked clean that day.
_Avoid_: Cancel, Ignore

**Extra job**:
Work of Facilities staff that is not an Area, such as an errand, logged by name on the day it is done. Only its own person changes it, until that day's cleaning task is graded.
_Avoid_: Errand, Side task

### Commission

Terms introduced by the Commission Pool feature (issue #10 and its tickets #11–#17). Commission Department/Position/Split are a standalone vocabulary scoped to this feature — deliberately not linked to an employee's Department or Role fields, which stay freeform text used throughout the rest of the app.

**Commission Rate**:
One of three dated percentages — VAT, Withholding, or the Pool rate itself. Takes effect from a stated date; an Opportunity uses whichever Commission Rate was in force on its Contract Date, so a later change never moves an already-priced Opportunity's figures.
_Avoid_: Tax Rate

**Commissionable Revenue**:
A contract's value with VAT divided out, then Withholding applied to the VAT-exclusive amount. The base every commission figure is calculated from.
_Avoid_: Net Revenue, Taxable Amount

**Commission Pool**:
The Pool Rate applied to an Opportunity's Commissionable Revenue — everything the Commission Pool feature computes as available to split. A live, derived estimate; never stored as a payout.
_Avoid_: Payout, Bonus Pool

**Department Allocation**:
A Commission Department's fixed percentage of the Commission Pool (starting values: Sales 50, Operations 25, Administration 15, Human Resources 5, Finance & Accounting 5). Edited in place by a Super Admin on the Commission page's Formula tab (Commission Rates and position splits too; a Sales Director edits Commission Splits); the set must always sum to 100. One SOR may override the company set for itself; the company set stays the default.
_Avoid_: Department Share

**Commission Department** / **Commission Position**:
Standalone tables holding the names and allocation percentages the Commission Pool splits across. Not the same thing as an employee's Department or Role — those are freeform fields used throughout the rest of the app; these exist only to drive commission math.
_Avoid_: Department, Position, Role (when meaning the employee-record fields)

**Position Holder**:
An employee named as holding a Commission Position. Set once per person, with the days it started and ended, and used on every SOR whose Contract Date falls in them, unless one SOR names someone else for it. Several holders of one Position split its share evenly unless other percentages are typed. The holder of a Commission Department's **manager position**, which a Super Admin marks on the Formula tab, is its head for commission; Sales has none, since its head is the Sales Director named on the SOR.
_Avoid_: Assignee, Member

**Commission Split**:
The percentage of the Sales Department's share attributed to each Sales role for a given Project Type:
- **SSP (Single Salesperson Project)**: 80% Deal Owner, 20% Sales Director.
- **CP (Collaborative Project)**: 60% Deal Owner, 20% Supporting Sales Team (combined), 20% Sales Director.
- **Strategic Project**: 40% Deal Owner / Originator, 20% Closing Salesperson, 20% Supporting Sales Team (combined), 20% Sales Director.
Supporting Sales Team is one combined percentage for up to 2 support-salesperson slots on an Opportunity, split evenly between however many are actually filled. Unassigned roles on any project leave their percentage share explicitly unattributed rather than redistributed.
_Avoid_: Role Split

**Contract Date**:
The day of the client's PO or contract (the Client PO), kept on the SOR; on paper, "Date of P.O. or Contract". Filled in by itself the first time the SOR reaches the Stage its Sales Flow names for it (CA / PO on the Project flow), or typed in by Sales before then. Anchors which dated Commission Rate applies to that Opportunity going forward. Before an Opportunity has a Contract Date, its Commission Pool figure is a moving estimate priced off whatever rate is effective today.
_Avoid_: Award Date (that is the Date of Award), Sign Date, Date of P.O.

**Commission Share**:
What one employee is attributed from one Opportunity — their role's (or position's) percentage of their Department's Allocation. Calculated live, never entered or stored.
_Avoid_: Payout, Earnings

**Commission** (the page; once "Commission Dashboard"):
The page with the Pool, Formula, Computation and Releases tabs. Its Pool tab is the centralized analytics interface and register aggregating live Commission Pool and Commissionable Revenue across SORs, providing date range filtering, stage scopes, sales rep attribution, department distribution, and role-based privacy masking.
_Avoid_: Commission Dashboard, Commission Pool (that is an amount), Money Tab

**Commission Computation**:
One commission worked out by hand on the Computation tab for a contract that may not be in the app: its contract value, rates, and every department's and person's share. Saved with the rates and shares it used, so a later change on the Formula tab does not move it. Only the full view (ADR 0065) reads or makes one. Printed as the **Commission Computation Sheet**, formal or in colour, both on the TG form.
_Avoid_: Calculator, Voucher, Statement

**My commission**:
One person's own commission page: their Releases, their Commission Shares per SOR and their task summary, with only that person's amounts and their Commission Department's total. A full viewer may open anyone's. Not the Commission page, which adds up commission across SORs.
_Avoid_: Commission Dashboard, Person Dashboard

**Realized Commission Pool**:
The accumulated Commission Pool derived strictly from deals that have a Contract Date (ADR 0006: Realized is a property of the deal, not of a stage), where each deal is priced using the Commission Rate effective on its Contract Date.
_Avoid_: Paid Commission, Settled Pool

**Projected Commission Pool**:
The estimated future Commission Pool derived from pipeline opportunities before the Awarded stage (Lead through Negotiation), priced off current effective Commission Rates as a moving forecast.
_Avoid_: Forecasted Bonus, Unearned Pool

**Privacy Masking**:
What a standard employee may see of commission: their own peso amount per SOR and per Commission Release, and their Commission Department's total; never a contract value, a pool total, or a co-worker's amount. A head, meaning the holder of their Commission Department's manager position (the Sales Director for Sales), also sees each person in it. Percentages may show, since the policy publishes them. Super Admin, Management (the **Commission Management list**), the **Commission Final Approvers** and Finance & Accounting (Finance access, not a department name) see everything. The database leaves the other amounts out of the data (ADR 0065).

**Commission Management list**:
The approver list of who counts as Management for commission. A Super Admin edits it in Settings > Approvers. It gives no other right.

**Commission Final Approvers**:
The approver list of exactly two people who both approve a whole Commission Release, in any order. Each has a place: the first decides scores and Negligence Cases, the second joins where two are needed. A Super Admin edits it in Settings > Approvers, but nobody, not even a Super Admin, approves in their place. They see every commission figure; it gives no other right.
_Avoid_: Signatories, Management approvers

**Commission Cycle**:
Half of the commission year, like a school semester: 1 April to 30 September, released in November, and 1 October to 31 March, released in May. An SOR belongs to the cycle its Contract Date falls in, whenever the client pays.
_Avoid_: Semester, Quarter, Coverage

**Collection Cut-off**:
The last day a client's payment counts for a Commission Release: 30 April for May, 31 October for November. An SOR collected later joins the next release; it is never dropped.
_Avoid_: Deadline, Cutoff period

**Commission Release**:
One of the company's two yearly releases of commission, May and November, plus a one-time 2026 catch-up. Holds one line per project (and one for the payments of its **Warranty Hold** that came back in time) whose Release Conditions are all met, whose Commission Cycle has reached its release, and whose Full Collection date is on or before the Collection Cut-off. Only an employee who is Regular on the day the release is approved is paid; the company keeps anyone else's share. The **Commission Final Approvers**, 101 and 201, both approve the whole release. Moves Draft → Approved → Released; approving keeps a fixed copy of each line's figures, so later rate changes never move them.
_Avoid_: Payout, Disbursement, Payroll

**Release Conditions**:
The five things a project needs before it can join a Commission Release: Full Collection and Finance Validation (ticked by Finance), Project Completion (Operations), HR Clearance (HR), and Management Approval, which is given by approving the project's line in a Commission Release rather than by a tick. Each keeps who and when. A Super Admin may tick any of them, and whoever may tick one may undo it with a reason, which stays on record. A project is **ready** when the four ticks are done and it has a Contract Date and a contract value above zero.
_Avoid_: Gates, Requirements

**Received Confirmation**:
An employee's own confirmation that they got their amount from a Released Commission Release. Together with the reference number Finance types when releasing, it is what makes the record trustworthy; the app never sees the bank.
_Avoid_: Proof of Payment, Receipt

**KPI Score**:
One person's result for a Commission Cycle, out of 100: half from the grades on their tasks and Group Tasks, half from marking their part of a Group Task done by its Due Date (an ordinary task has no due date). The policy's **KPI table**, typed on the Formula tab, turns it into the part of their commission they get; for a score in its lowest row 101 and 201 agree on a percentage, with a reason. A release uses one score per person, from the latest finished cycle. No score cuts anything before the cycle that starts on the day set there, 1 April 2027 at first. 201 gives a head's score, and anyone's with too few grades, with a reason. The person may question it for 7 days after the cycle ends, and 201 may change it with a reason the person can read.
_Avoid_: Rating, Performance grade, Grade (that is one task's)

**Negligence Case**:
A recorded fault on one SOR that takes a part off the commission of the person at fault, on that SOR only, at the rate of their Commission Department for its level (Minor, Moderate, Major, Critical), typed on the Formula tab. It names the whole department only when 101 and 201 find that no one person is to blame. A head or HR files it with proof, the person has 5 days to answer, and 201 decides; a Critical one also needs 101. One decided after the commission was paid is taken from that person's next release, down to zero, with the rest dropped, and never asked back in cash. Only a fault on or after the day cuts start counts.
_Avoid_: Penalty (alone), Violation, Offense

**Warranty Hold** (on screen and on paper, "Retention"):
The part of a contract the client keeps back until the warranty ends: the client's **Retention Money**, as it stands when Finance ticks Full Collection. An SOR counts as fully collected without it. The same part of each person's commission waits, and is paid as the client returns it, in one payment or several. Each payment joins the first open release whose Collection Cut-off it meets; those that reach the same release are one line there, apart from the line of the first part. A line pays the share up to its own payments less what the lines before it took, so all lines add up to the full share, to the centavo. Being Regular, the KPI Score and the other cuts are read again for each release. Finance records each payment, and gives a reason only to say that the rest will not come back; that rest is then never paid and the hold is finished. A payment can be undone, with a reason, until its line is on an Approved release or is marked paid outside the app; that also undoes that the rest will not come back. All parts are cut from the figures of the first one that was approved with its release or marked paid outside the app, whatever changes on the SOR later. Two equal payments on one day are recorded as one, with the total.
_Avoid_ in code, docs and tickets: Retention (alone: it is also a Stage), Commission retention

**Sales Target Deduction**:
The part taken off every Sales share in the May release when the company misses its yearly sales target, counted once a year from 1 April to 31 March by Contract Date. The result is the contract value sold as a percentage of the target, rounded down to a whole percent, and the policy's **deduction table** says what each result below 100% takes off. Both are typed on the Formula tab. Late sales count until that May release is approved. Retail sales count toward neither the target nor commission. Sales sees the percentage, and only the full view the amounts.
_Avoid_: Quota penalty, Sales quota

**Commission Adjustment**:
A percentage and a reason Management types onto a draft Commission Release line, for what no other cut covers. It is the last **cut**: KPI Score, Sales Target Deduction, Negligence Case, then this, each taken from what the one before left. What is cut stays with the company, and the cuts are fixed when the whole release is approved.
_Avoid_: Deduction (alone), Penalty (alone)

Out of scope for now: retention by project class, and any bank transfer.

### SORS Flow

Terms introduced by the Flow Canvas (issue #36). These supersede the Deal Type
vocabulary in ADR 0004 and deprecate `docs/crm-pipeline-redesign.md` as an
authority — that document is retained as history only.

**Phase**:
One of three spans of an SOR's life, named for the team that owns it: the Sales phase (Lead to Proposal Submitted, where Sales registers the opportunity); the Admin phase (from Qualified to NTP: Admin decides whether the SOR is Qualified and checks each product line's Compliance Requirements); and the Operations phase (from CA / PO, when buying, sourcing and fulfilling start). A Phase spans several Stages.
_Avoid_: Stage (for the span), Step

**Sale Type**:
What kind of sale an SOR is. The set is configured by Operations, never fixed
in code, and starts empty — the system proposes no values. Each Sale Type owns
exactly one Sales Flow. Chosen when an SOR is registered; changeable only while
the SOR still sits at its flow's first Stage, and locked from its first move
onward. Orthogonal to Commission Split (SSP / CP / Strategic), which selects
how money is divided and has nothing to do with which flow a deal follows.
_Avoid_: Deal Type, Project Type, Type

**Sales Flow**:
The whole process one Sale Type follows — its Stages and the moves permitted
between them. A directed graph, not an ordered list: a flow may loop back, skip
ahead, or branch, because deals are re-opened and fast-tracked in reality.
A flow's Stages live only on the Flow Canvas; no document lists them.
_Avoid_: Pipeline (when meaning a specific Sale Type's process), Workflow

**Stage** (within a Sales Flow):
A named point an SOR occupies. **Private to its Sales Flow** — two flows may
each contain a Stage named "Proposal Submitted" and they are unrelated objects.
Grouping SORs across Sale Types by Stage therefore requires an explicit
mapping; same-named Stages are genuinely two different things.
_Avoid_: Status, Step

**Terminal Stage**:
A Stage no SOR can leave — where a Sales Flow ends (Closed Won, Closed Lost).
Not the Won Stage, which usually sits mid-flow with PO, delivery and collection
still ahead of it. Each Terminal Stage says how deals end there, **Won** (Closed
Won) or **Lost** (Closed Lost, Cancelled), set on the Flow Canvas; one left
unset ends as neither, so it never counts as Lost. A Lost Terminal Stage is
left only by **Reopen**. SORs on a Terminal Stage sink to the bottom of the
register's default order.
_Avoid_: Last Stage, Final Stage, Closed

**Stage Visit**:
One stay of an SOR on a Stage — from the move that lands it there to the move
that takes it away. Because flows loop, one SOR can visit the same Stage more
than once, and each stay is its own Stage Visit. Access to a Stage's trail is
granted per Stage Visit, never per Stage.
_Avoid_: Stage Period, Stage Instance

**Deal Team**:
The people holding an SOR's own roles — registrar, Deal Owner, Closing
Salesperson, Support Sales 1 and 2, Sales Director. They see the SOR across its
Stage Visits, except on a Stage its Sales Flow closes to them. Anyone else sees
only what they were called into, unless the Sales Flow names them as always
seeing it.
_Avoid_: Participants, Members (when meaning these roles)

**Always sees**:
The people a Sales Flow names as reading every one of its SORs in full, as the
Deal Team does, without holding a role on any of them. It can name everyone.
They can read the SOR and move it between Stages, but not edit it; a Restricted
Stage still shuts them out. It is set per Sales Flow, so being open on one flow
never opens another.
_Avoid_: Viewers, Watchers, Read-all

**Always edits**:
The people a Sales Flow names as editing every one of its SORs, their details
and Product List, as the Deal Team can, without holding a role on any of them.
Set per Sales Flow beside Always sees and can name everyone. It widens editing
only; who can see or move an SOR is still Always sees.
_Avoid_: Editors, Write access

**Stage Participant**:
Someone outside the Deal Team called into an SOR — by a task a Stage Action
creates, by an Assignment condition, or as a purchasing member of a Purchase
Request opened there. Sees every Stage Visit inside their access window, which
opens when they are called and closes when the calling Stage is left, when a
chosen later Stage is entered or left, or at a Terminal Stage, as the Sales Flow
set it; a Terminal Stage always closes it. Cancelling the task that called them
in closes it too (reason "task cancelled") unless another live task from the same call-in still holds it. Each call-in opens its own window, so
one person named by two actions on the same Stage holds two at once and sees the
union of them. A window only ever reaches forward: someone called in at a Stage
never sees the visits before it. An Assignment on the entry Stage makes someone a
participant from the SOR's first day. Afterwards they get a locked view plus a
read-only look at the visits they worked on. A Mention never makes someone a
Stage Participant; it opens a Mention Window instead.
_Avoid_: Collaborator, Guest, Member, Lifeline (a window belongs to one call-in
on one SOR, not to a person)

**Restricted Stage**:
A Stage its Sales Flow closes to part of the Deal Team — by role, by an
excluded Employee Group, or both. Anyone shut out sees only that the SOR is
there and for how long; they cannot move it on, are not notified from it, and
stay shut out of that visit after the SOR leaves. Super Admins are never shut
out. The Stage's configuration stays readable on the Flow Canvas; only the
SOR's data on it is withheld.
_Avoid_: Hidden Stage, Private Stage

**History**:
One SOR's whole story as a single list — every Stage Visit, each carrying its
whole Stage Work: every condition and how it was met (the file given, who
ticked, who was assigned, the note), its custom Stage Field values, what each
of its Stage Actions did (the task it created, or that it was skipped, left
undecided, or failed), its Logged Follow-ups, and its Requested Items, with
their status and owner. The record of what happened, not a summary of it: a
past visit is read-only, but any task on it still opens. Work a Start fresh or
Revert closed off stays on its visit, marked closed off and saying why. Work a
Resume carried forward shows on the new visit only, and the earlier visit says
it was resumed. A
Restricted Stage appears as one line with no contents to anyone shut out of
it. Who may open an SOR's History is set by its Sales Flow. Named the Journey
until September 2026.
_Avoid_: Journey (its earlier name), Overview, Iceberg, Timeline, Version
history (a Sales Flow's Flow Snapshots, not an SOR's story)

**Stage Field**:
An input a Sales Flow defines on a Stage, filled in on the SOR under that
Stage. Either an **SOR field** — one of the SOR's own fields, written to the SOR
itself — or a **custom field** (text, number, date, or a choice) kept once per
Stage Visit. Not a Stage Condition, though a required one also blocks the way
out.
_Avoid_: Custom Condition, Field on record, Metadata

**Team**:
The unit an employee actually works in — Purchasing, Logistics, IT, and so on —
below the four broad Departments. What "a whole department" means wherever the
system picks people.
_Avoid_: Sub-department

**Employee Group**:
A named set of employees — hand-picked, or a whole Team — kept in one place and
pointed at by any "who" setting in a Sales Flow. Always means its current
members, so editing a group changes every flow that uses it. A Group Task is
the exception: picking a group or a Team as members copies in whoever is in
it at that moment, and later changes to the group leave the task alone.
_Avoid_: Distribution List, Roster

**Team Chat** (#1957):
The Chat of an Employee Group, turned on and off by a Super Admin. Being in the
group is being in the chat: there is no member list of its own and no other way
in. A person sees it from the day they joined the group, and loses it the moment
they leave. Off keeps the messages and makes it read-only.
_Avoid_: Channel, Room, Direct message

**Stage Action**:
Something that happens when an SOR *enters* a Stage — create a Group Task,
notify, stamp a date, start a countdown, raise a purchase request, or a note.
Fires once per (SOR, Stage): a Return creates nothing new unless it is a
Start fresh. A task it created goes **on hold** when the SOR leaves the
Stage — off everyone's list, and not workable by anyone, until a Return
decides it — unless the Sales Flow set that action to carry on past the Stage.
Reaching a Terminal Stage cancels every held task; a Resume revives them with
due dates pushed back by the time they spent on hold, and nothing else does. A
held, cancelled or closed-off task can still be opened and read, never worked
on. Distinct from a Stage Condition by
what it does — an Action *happens*, a Condition *blocks*.
_Avoid_: Trigger, Automation, Hook

**Stage Work**:
Everything done on an SOR during one Stage Visit — the tasks its Stage Actions
created, Optional Action decisions, ticked tickboxes, files given through
conditions, custom Stage Field values, and the Follow-up count. Not the SOR's
own fields, which belong to the SOR, and not notifications, which cannot be
taken back. Handled as one set, never item by item.

**Return**:
An SOR entering a Stage it already has an earlier Stage Visit on. Whoever makes
the move chooses **Resume** — the earlier Stage Work moves into the new visit,
its tasks reopened, and the earlier visit records that it was resumed — or **Start fresh** — the earlier Stage Work is
closed off, never deleted: its tasks cancelled, the rest left on the earlier
visit in the History, and the Stage's Actions fire again. Only a Return asks;
no other move does.
_Avoid_: Backward move, Re-entry, Revert (going back one step without an edge)

**Optional Action**:
A Stage Action that waits for its Decider — the Deal Owner unless the Sales
Flow names someone else — to create it or skip it after the SOR enters the
Stage. Never blocks leaving; leaving undecided counts as a skip, and a skip is
final for that Stage until a Start fresh.
_Avoid_: Manual Action, Conditional Action

**Stage Condition**:
Something that must be true before an SOR may *leave* a Stage. Verifiable kinds
— attachment, tickbox, assignment, deadline, purchasing settled (every
Requested Item closed), and costing settled (every Tender Line priced, no blank
cost, the evaluation approved, and the offer within ABC), goods checked (every
submitted Transmittal naming the SOR closed), orders filed (every uncancelled
IPAS naming the SOR filed) — plus Note Conditions. Something a
deal must fill in is a Stage Field, never a condition. An attachment condition
is met only by a file given through that condition, not by any matching file on
the SOR. A deadline never blocks; it warns on approach and marks the deal
overdue on breach. Conditions guard moving on, never going back: a Revert or a
Return is not blocked by them, nor by a required Stage Field. The same kind
may sit on several Stages of one Sales Flow; each checks the whole SOR again,
and the Flow Canvas warns that it is also checked at the other Stage.
_Avoid_: Gate, Requirement, Rule

**Goods checked**:
A Stage Condition, met when at least one submitted Transmittal has a line naming
the SOR and every such Transmittal is Closed (both Check by signatures) or
Cancelled. It exists because a Transmittal is per slip and cannot mount on a
Stage. A Draft is ignored, as it has not entered a check; an SOR no Transmittal
names does not meet it, since placing the condition is what says the Stage
needs one and nothing is ticked without a basis; a slip carrying lines for two
SORs counts for both. The Stage Checklist names each Transmittal it read, by
number and state, met or not. A line rated NA does not hold it open: the
check happened, and the replacement rides a new slip that must itself close.
Placed by Operations, on Government at the exit of Project Delivery.
_Avoid_: Goods received, Delivery checked

**Orders filed**:
A Stage Condition, met when every IPAS naming the SOR that is not cancelled
has been filed — section 4 approved, so its Landed Cost is final, and at least
one such IPAS exists. It exists because an IPAS is per Odoo PO and cannot mount
on a Stage. An SOR no IPAS names does not meet it, as with Goods checked; an
IPAS naming several SORs counts for each. The Stage Checklist names each IPAS
it read, by number and state. Built with the
IPAS block but not placed on Government yet: Finance does not file in the ERP
yet, and a gate on closing would stall deals and commission. Operations can
place it later.
_Avoid_: Orders closed, Orders settled

**Note Condition**:
A condition written in plain words because the system cannot express it, kept
verbatim in the author's own wording. Operations chooses per note whether it
blocks; a blocking note behaves as a tickbox — a human certifies it and the
system verifies nothing. Notes are the record of what was asked for and not yet
built, and they export as the implementation list.
_Avoid_: Comment, TODO, Placeholder

**Follow-up Cadence**:
A Stage setting — neither a Condition nor an Action — that reminds chosen
people, the Deal Owner by default, every N days while an SOR sits on that
Stage. A **Logged Follow-up**, a note with proof attached, restarts the count,
so reminders chase silence rather than the calendar. Every reminder and every
Logged Follow-up lands on the SOR's timeline.
_Avoid_: Reminder (unqualified), Recurring Notification

**Date of Award**:
The day the client's Notice of Award was given, kept on the SOR. Filled in by
itself when the SOR reaches its Notice of Award Stage, or typed in earlier by
Sales; either way, a filled-in Date of Award is what makes an SOR **Awarded**,
whatever Stage it sits at. Purchasing is told the moment it is filled in.
_Avoid_: Award Date, NOA date

**Date of PDI**:
The day of the client's Pre-Delivery Inspection, kept on the SOR.
_Avoid_: Inspection Date

**Date of Delivery**:
The day the contract requires delivery, kept on the SOR. A promise, not an
event: when goods actually went out is recorded by Transmittals.
_Avoid_: Delivery Date (unqualified), Actual Delivery

**Won Stage**:
The one Stage per Sales Flow that means the deal has been won. It does not stamp
the Contract Date; the Stage that holds the client's contract does.
Exactly one per flow; a Sales Flow cannot be published without one. Set by the
developer, never presented to Operations in commission vocabulary.
_Avoid_: Anchor, Anchor Stage, Award Stage

**Revert**:
Taking an SOR back to the Stage its latest move came from, whether that move
was a mistake or the deal really went back. Not a move: it needs no drawn edge
and can take an SOR off a Terminal Stage. If Stage Work was already done on the
Stage being left, whoever reverts chooses to **keep progress** — held, so a
later Return can Resume it — or **remove progress** — closed off, never
deleted; with no Stage Work there, nothing is asked and the stay is undone
outright, the earlier Stage Visit simply continuing. Otherwise the SOR starts a
new visit on the earlier Stage with that Stage's old work resumed. One step
only: a Revert cannot itself be reverted, and going further back takes a
move. Anything the reverted move stamped (a Contract Date included) is
cleared, and anyone it notified is told to disregard it. Reverting a Return
also undoes its Resume or Start fresh. Made only by whoever made the move, the
Deal Owner, or a Super Admin — a Restricted Stage does not stop them, but one
shut out of it is not asked and keeps progress. On screen: **Revert to last
stage**. Unrelated
to reverting a Sales Flow to an earlier Flow Snapshot on the Flow Canvas.
_Avoid_: Correction, Stage Correction, Rollback, Undo

**Mark as Lost**:
The one way to close a deal as lost. Works from any open Stage, with no edge
drawn to the Lost Stage, and skips Stage Fields and Stage Conditions, the way a
Return does. The person picks a **Lost reason**; the deal moves to the flow's
Lost Stage (the person picks when a flow has two), remembers the Stage it was
lost from, and the history records who, when, the reason and the note. A
Purchase Request chat on the deal is told "Deal marked Lost: <reason>". Nothing
is cancelled. Made by anyone who can move the deal's Stage. A flow with no Lost
Stage refuses: "This flow has no Lost Stage. Add one in Flow Canvas." On screen:
**Mark as Lost**. Unlike Delete, a Lost deal stays in reports.
_Avoid_: Close Lost, Drop, Archive, Cancel the SOR

**Reopen**:
Putting a Lost deal back on the Stage it was lost from. The only way out of a
Lost Terminal Stage; skips Stage Fields and Stage Conditions. The Lost history
and its reason stay; the deal's current Lost reason clears, so a second loss
records afresh. On screen: **Reopen**, in the spot Mark as Lost held.
_Avoid_: Restore (that is bringing back a deleted SOR), Undo Lost

**Archived** (an SOR):
An SOR put away from the daily lists and the Board, kept as history. It still
counts in every register, report, dashboard and commission total, and it still
opens. Unlike Delete, which is for SORs made by mistake and drops them out of
every total. Unlike Lost, which is an outcome. The first to be archived are the
Legacy Pipeline's SORs that never got past Qualified.
_Avoid_: Deleted, Hidden, Closed

**Lost reason**:
Why a deal was lost: one reason from a fixed list, plus an optional note
(required for **Other**). In order: No response from client; Price too high;
Lost to competitor; Client cancelled the project; No budget / not approved; Did
not meet the requirements; Other. Stored as a reason code with the note in the
deal's free-text loss reason. An old free-text reason with no code reads as
"Other: <text>". The list lives in the app and the database checks it.
_Avoid_: Loss reason, Close reason

**Try again day**:
The optional day a Lost SOR comes back. On that day its Deal Owner sees it under
Needs me today, or the head of Sales when the Deal Owner has left. **Reopen** or
any other way out of Lost clears it; **Close for good** clears it and leaves the
SOR Lost.
_Avoid_: Follow-up date, Reminder date

**Won** (or **Realized**):
An SOR counts as booked money when its current Stage is its Sales Flow's designated Won Stage, any non-terminal post-won Stage downstream from it, or a Terminal Stage that ends as Won. For legacy SORs with no Sales Flow, it means occupying the Awarded stage or beyond. Labelled **Won** on screen.
_Avoid_: Booked, Closed (when meaning the money pool)

**Open Pipeline**:
The value of active SORs currently sitting on pre-won Stages (Stages preceding the Won Stage in the flow graph) that have not yet reached Won. Excludes terminal Stages; a lost SOR counts toward neither Open Pipeline nor Won.
_Avoid_: Closed Pipeline, Total Pipeline

**Registration Form**:
What a salesperson fills in to register an SOR, defined per Sale Type and
built on the Flow Canvas. Always the SOR's built-in default fields — which can
be renamed and reordered, and, where they are not required to register at all,
hidden — plus any **custom fields** that Sale Type adds. Choosing the Sale Type
at registration is what chooses the form. Frozen into the Flow Snapshot on
Publish, so an SOR was registered against the form its version defined, and
**Restore** means going back to the built-in default, not to a previous edit.
_Avoid_: Intake Form, SOR Form (when meaning the Details card), Form Template

**Flow Canvas**:
The module in which the developer and Operations build Sales Flows together,
on staging — a long-lived feature, not a one-time build: the business's SORS
process keeps changing after a Sales Flow is published, so the canvas keeps
being used to revise it, each revision landing as its own Flow Snapshot. One
editing surface, editing `sales_flows` directly; the Flow Snapshot history
opens from it.
_Avoid_: Builder, Planner, Designer, Flow Plan (a sandbox mode removed by #186 —
the canvas edits the live flow only)

**View as**:
A Flow Canvas preview of what one role, group or person can do at each Stage.
Off by default; while on, every Stage answers with one verdict for that
identity: no access (dimmed — shut out, or named nowhere on the flow), called
in, Deal Team, can view and edit (Always edits, which implies view), or can
view but not edit (Always sees). A Restricted Stage still shuts out Always sees
and Always edits; being called in wins over being shut out. A person shows no
access even if they hold a Deal Team role on some SOR, because the canvas has
no SOR. It changes what the canvas shows, never what anyone can actually do.

**Publish**:
The action that freezes the current draft into a new Flow Snapshot new SORs
of that Sale Type are registered against, and — for a Sales Flow that already
has one — makes it the one live deals can be moved onto. The database decides
the version it creates, `vX.Y` (issue #188, ADR 0020): a Stage removed or the
Won Stage changed starts a new major; anything else is a minor. The button
shows the number the click will create, taken from the same rule, before it is
pressed.
_Avoid_: Lock, Lock this flow, Freeze

**draft**:
A Sales Flow's editable state — the one the Flow Canvas draws and lets the
developer or Operations change. Every Sales Flow starts here; Publish moves it
to `locked`, and Edit draft moves it back. The database column keeps the
`draft`/`locked` values (and the `lock_sales_flow` function keeps its name);
"draft" and "published" are what the screen calls those two states.
_Avoid_: Unlocked, Editable

**Edit draft**:
Reopens a published Sales Flow for editing. The reopening itself is always
recorded, because repeated reopening is a pattern about how the process is
being agreed and has to stay visible (issue #36) — but it asks for no reason:
what changed is said on the Publish note instead, at the point where it is
actually known. Deals already pinned to an earlier Flow Snapshot are
unaffected — Edit draft only changes what the *next* Publish will produce.
_Avoid_: Unlock, Reopen (as a button label — used only in prose about what
Edit draft does)

**Scratch SOR**:
An SOR that exists only to be pushed through a Sales Flow so its behaviour can
be observed. An ordinary SOR carrying a scratch flag, running identical code to
a real one — which is what makes "it works" an observation rather than a claim.
Excluded from every register, dashboard, and commission total.
_Avoid_: Test Deal, Dummy, Fixture

**Legacy Pipeline**:
The Sale Type that holds every SOR registered before Sales Flows existed. It
gives those SORs a Sales Flow to belong to, not a new process. They keep their
Stages and behave as they always did, and they have no link to Government or
Outright. Its Always sees and Always edits are both Everyone, as before Sales
Flows existed; only the Government and Outright flows are private. Closed to
new SORs: every new SOR names a Sale Type with a Sales Flow, so the Legacy
Pipeline only ever holds the SORs it was made for.
_Avoid_: Standard Pipeline (its old name), Default flow

**Flow Snapshot**:
The entire Sales Flow captured at the moment it was published. Answers "what
did we agree on the day of the meeting" by being opened. A snapshot is also
importable as a new flow's starting point, so the baseline template and the
version history are one thing. Its on-screen label is lower-case **version**
— the SOR's badge, the version page, the history dialog and per-deal history
notes all read `vX.Y` (issue #188, ADR 0020) rather than naming the entity;
"Flow Snapshot" is the vocabulary for talking about the record, not for what
appears on screen.
_Avoid_: Backup, Export

**Outdated SOR**:
An SOR still pinned to an older Flow Snapshot of its Sales Flow than the
latest published one. It keeps working on its own version until it is
updated — in bulk (all, chosen ones, or all but chosen ones) or one at a time
when someone opens it and is offered the update. An SOR may also be put back
on an older version, but never on one that lacks the Stage it sits at.
Updating runs the Stage Actions the newer version added to the Stage the SOR
sits at — never those of Stages it already passed — and the update names them
before it is confirmed, since a notification cannot be taken back.
Changing an SOR's version is an update, never a "move": moving is going
between Stages.
_Avoid_: Stale SOR, Old-version SOR, Move (when meaning a version change)

**Auto-move** (of a Stage):
A Stage set to move an SOR on by itself the moment its last Stage Condition is
met. Only a Stage with exactly one next Stage may have it. It counts as a
normal move — its Stage Actions fire — and History records it as moved
automatically, by no one.
_Avoid_: Auto-advance, Auto-progress

### Purchasing

Terms for purchasing's work against SORs (issue #38 and its tickets #39–#50). The go/no-go Project Evaluation that issue also introduced is retired: the business keeps that judgment in its own linked sheet.

**Purchasing**:
The Module carrying purchasing's own work — buying against Purchase Requests, and later the Purchasing Dashboard. Purchasing access is granted per employee by an access flag, alongside Sales and Task access; deliberately not inferred from the freeform `department` field, which a typo would silently break. Without it an employee still opens and follows their own Purchase Requests.
_Avoid_: Procurement, PMS (when meaning the Module)

**Purchase Request**:
Every request for Purchasing to buy something — whether it comes from a project or not. Holds Requested Items, its own members, and its own Chat, so each request's buying talk stays apart from every other's. Every request has a short number in the Canvass style, PR_0042, from a sequence so a number is never reused; it shows on the request and in the list (searchable by "PR_0042" or "0042"), and Purchasing writes it in a P0's Source Document for a Direct request. A Buyer from Purchasing takes it and buys, once its items have Request approval; buying before it only warns. Every Purchase Request, Project ones included, makes every Purchasing holder a member.
_Avoid_: Procurement Request, Requisition, PR Batch, Non-SOR Purchase Request

**Request approval**:
A yes from the Request approver list (Ma'am Grace, and whoever covers for her) that what a Purchase Request asks for should be bought — the need, not the price. One yes per request, asked for the moment the request is opened (a Project request when its Stage Action opens it), so it comes before Purchasing canvasses; the approvers are told then and find it in the Approval Center. She approves, or declines with a reason, and may change her answer; the Requesters and the Buyer are told either way. A yes is final for the request: items added or edited later are covered. A request an approver opens is approved by opening it. A request stops waiting only when she answers or its deal is Lost; an item being in stock (Available) does not settle it. Every Purchase Request has it, Project and Direct alike, in its own approval section, and being on the list lets one open every Purchase Request. It never stops the Buyer: buying without a yes, or after a decline, asks first and records who went ahead. Given in the app, not on paper.
_Avoid_: PR sign, Canvass sign-off (a removed step), Payment Approval (an IPAS step), Section 1 approval (the IPAS's)

**Project** (a Purchase Request's kind):
A Purchase Request for one SOR — at most one per SOR, opened by a Stage Action, showing the SOR's reference. Opened as early as Sales' first "do we carry this?" and at the latest by award; the same request then carries the buying after award, so a product question and the order it becomes stay on one record. Its purchasing members also see the SOR's Stage Visit it was opened in; any other member sees only the request and the SOR's locked header.

**Direct** (a Purchase Request's kind):
A Purchase Request with no SOR, opened by any employee to buy something outside a project — stock, supplies, tools. Has a title instead of an SOR reference and new-product Requested Items only; any number may exist. The kind is never chosen or stored: a request is Project when it has an SOR and Direct when it has none. It may optionally name the SOR it is for, a separate link from a Project request's own SOR: it stays Direct, does not join the project's product list, and shows on that SOR under "Direct requests for this project" (title, PR number, P0 and status; no money) to whoever can read the SOR.
_Avoid_: Internal, Standalone, Non-SOR

**Requester**:
Whoever opened a Purchase Request or added a Requested Item to it. Status changes and chat reach them. On a Direct request the one who opened it has the rights a Deal Team has on a Project request — add Requested Items, cancel them, chat — and nothing more; only Purchasing adds members. A Requester who also has Purchasing access may take and buy their own request.
_Avoid_: Sales side (when the person is not on a Deal Team), Owner

**Buyer**:
The one purchaser who owns a Purchase Request — named by the Stage Action that opens a Project request, or taken from the Purchase Requests list by anyone with Purchasing access. Once there is a Buyer, the request's status changes and chat notify only the Buyer and the Requesters. Setting or changing the Buyer, by taking the request or by naming someone, tells the Requesters who is now buying.
_Avoid_: Assignee, Purchaser (when meaning this role)

**Requested Item**:
One product a Purchase Request asks for, and the one product line Sales and
Purchasing share. Every S0 line has exactly one Requested Item on the SOR's
project request, made by itself (no picking, no typing) and kept in step with the
line (name, quantity, unit) whenever the S0 is read; it is unique per SOR line,
starts at Not checked, and stays with a "Removed from S0" note if Odoo drops the
line, so a bought product is never lost. The request shows two sections, From the
S0 and Other requests, with each product's status beside it. A Component reaches
its item through its SOR line. Once Purchased it records the P0 line (zero, the Odoo purchase order line) as well as its
number, which is how Landed Cost finds its way back. The server checks the PO
number against Odoo itself: a PO Odoo doesn't know is refused, and when Odoo
doesn't answer the PO is saved as "Not checked". Purchasing can Correct PO while
the item is Purchased, which is checked again. An attach picks the P0 lines for the item's Odoo product automatically: every P0 row with that product (matched by Odoo product id, never by name), so a product split over two rows is counted whole. Nothing is picked when another open item on the request has the same product, when the P0 has no row for it (a warning says the P0 may be wrong), or when the item has no Odoo product. Carries its own status: Not checked, then Available, or To purchase → Still canvassing → Purchased → Received; or out via Cannot source or Cancelled. There is no Substituted status: a substitute cancels the old item and keeps the "substitute for" link.
_Avoid_: Line Item, Procurement Request

**Other request**:
A Requested Item with no SOR line: a product that is not on the S0, or material for the job, picked from Odoo or asked for in the asker's own words (brand, spec, photos). Several can be asked for in one go. It sits in the Other requests section of the project request, starts at Not checked, and reaches the S0 Evaluation only once it joins the S0 (a later ticket); materials never do. Not the same as a Direct request, which is a whole Purchase Request with no SOR.
_Avoid_: Free-text item, Extra item

**Is this yours?**:
The question on a new S0 line whose Odoo product is the one on the P0 attached to an Other request on the same project: "Is this from your purchase request?". Yes moves the P0, its delivery, status and history onto the S0 line and closes the Other request as Cancelled ("Closed · {P0} and its delivery moved onto {S0 line}"); nothing is deleted. No clears the question and changes nothing else (ADR 0046).

**Requested Item Status**:
The stage of sourcing for a Requested Item (Not checked, Available, To purchase, Still canvassing, Purchased, Received, Cannot source, Cancelled), rendered as an interactive status pill consolidating the status indicator and action controls into one element, allowing permitted members to advance the item along its path or cancel it.
_Avoid_: Status dropdown, Outcome selector, Status button

**Purchase Requests** (the list):
Every Purchase Request the viewer may read, Project and Direct together, filterable by kind — all of them for Purchasing, one's own for everyone else. Where a new Direct request is opened.
_Avoid_: Procurement Queue, Sourcing List, Purchasing Dashboard (a different thing: the list shows requests, the Dashboard groups all buying by what is outstanding)

**Purchasing Dashboard**:
Where every project's buying is seen at once, grouped by what is outstanding
rather than by which record holds it — **Not checked**, **To purchase**,
**Still canvassing**, **Purchased (not received)**: exactly four. A Component still
needing its Acquire price or a Bid Decision counts under Still canvassing, and a
Transmittal being checked is not a Dashboard group. The item groups
read the stored line status, one word for one thing: a line turned Purchased by Odoo
sits under Purchased (not received) with its delivery note ("Not received yet · ETA …",
"x of y received") and leaves the groups once it is Received. The groups are derived and never stored, and one SOR
sits in as many as apply, because purchasing is not a line: components are
canvassed while others are already ordered and others are on a truck. One page
with three tabs: **Projects** (those groups), then Order Monitoring's **What needs
doing** and **Register**; it opens on What needs doing. The tabs stay separate views
— Projects answers where everything is, Order Monitoring what to do today — and
the Purchase Requests list stays its own page.
_Avoid_: Purchasing Stages, Sourcing (the Inclusion field of that name), Pipeline

**Inclusion**:
One item that comes with a bundle Component in the S0 Evaluation — the cabinet or beacon lights that come with a vehicle, the registration that comes with it. Carries no price of its own; it is listed so it can be checked as actually included. Exists because Odoo bundles a complex product into a single order line whose inclusions are free text in the description, making the item-by-item check impossible there. Anything bought or taken from stock on its own is a Component, not an Inclusion, however a sheet lists it.
_Avoid_: Line item, Product, BOM entry, Accessory

**Completeness**:
Whether an Inclusion is answered — Covered, Missing, Substituted, or Not required. Not required drops out of both sides of the fraction rather than counting as answered. An SOR with no Inclusions has no completeness figure at all, which is a different statement from 0%. A bid-time judgement about the offer: whether each inclusion physically arrived is asked again, separately, in the Technical inspection of the Transmittal that brings it.
_Avoid_: Status, Progress

**Sourcing**:
How an Inclusion would be obtained — In stock, Stocked but needs ordering, or Source out. Three values rather than a boolean: a stockable item with none on hand still needs ordering and is explicitly not source-out, and that middle case is most of purchasing's work. Null until somebody assesses it.
_Avoid_: Source out (as a boolean), Availability

**Stock Availability**:
Odoo's count of a product that is on hand and not reserved, per warehouse, as of the last fetch — always shown with the time it was fetched and never presented as live. When a fresh stock check shows an Available product line no longer has enough free stock, the line warns "Now x free of y"; the warning holds the line open in the folded list and clears when someone chooses a status again. A fact read from Odoo, where Sourcing is purchasing's own judgment.
_Avoid_: Inventory (unqualified), Live Stock

**Canvass**:
The comparison of suppliers for one Purchase Request (a project's request or a Direct request), holding every line of it in one grid: lines down, suppliers across. One Canvass per request, never more, and never one with no request (ADR 0053, ADR 0047). It gets its number (CNV_0001 and up) when its first supplier is saved, not when it is opened. A supplier is added once, with its currency, rate, how long the quote holds, lead time and quality note, then quotes the lines it wants (an Offer each), and may skip lines. Each line has its own winner and its own written reason, required with the winner, because the cheapest offer often isn't the one taken; "this supplier wins every line" and "same reason for all" are shortcuts. A winner on any line needs three suppliers on the Canvass, or "No other supplier" notes covering the missing ones. A line moves to Still canvassing when its first supplier price is typed. A winner on a project line fills the Acquire, Offer Specification and documents of the Component linked to the line's SOR line, and proposes its Brand. A Canvass is not signed off: only "Canvassed by" signs (ADR 0047). Saving half-finished is fine: research happens over days, and only a winner is gated. Nothing forces an item through one, but an item ordered without a Canvass says so on its S0 Evaluation row and on the printed sheet. The old per-line Canvasses are deleted, not converted (ADR 0053).
_Avoid_: Comparison Sheet, RFQ, Sourcing Sheet, Canvass per line

**No other supplier**:
A note saying why the Canvass has fewer than three suppliers: the reason, who wrote it and when. It counts toward the three suppliers a winner needs, for as many missing places as it covers, and stops counting for a place once a supplier fills it. The first supplier cannot be explained away. Shown on the screen and on the print. See ADR 0047 and ADR 0053.

**Locked Canvass**:
A line of a Canvass locks when it is marked Purchased: its prices, winner and reason stop changing, while attachments and printing stay open. The rest of the Canvass stays open for the other lines. A Super Admin can unlock a line, always with a reason kept in the Canvass history, and an unlocked line stays unlocked. The grid marks the locked lines; the Canvasses page does not mark a whole Canvass locked (ADR 0053). Replaces the old lock that came from making a Purchase Request out of a Canvass.
_Avoid_: Frozen, Closed Canvass

**Canvasses** (the page):
The Purchasing page listing Canvasses, one row per Purchase Request, project ones and Direct request ones alike. It starts nothing: a Canvass belongs to a request and is opened from the request or from an S0 Evaluation line. A row shows how many lines have a winner and how many are Purchased. There is no "New Canvass", no "Create Purchase Request" from picked Canvasses and no "Add a Canvass" on a request (ADR 0047, ADR 0053).
_Avoid_: Canvass tool, Sourcing page

**Offer**:
One supplier's answer on one line of a Canvass: the brand, description, source link, Files, remarks and unit price in the currency quoted. Its Files (up to three: the supplier's quotation, a brochure) show under its price on the grid, so the Boss opens them without opening the Offer; whoever may not see the Canvass's prices does not see its Files either, because a quotation shows its prices. The supplier's comparison rate (never the rate actually paid), how long the quote holds, lead time and quality note belong to the supplier and are typed once for the Canvass (ADR 0053). Mirrors the stated policy of comparing on price, delivery speed and quality rather than price alone. At most one Offer per line may be the winner; marking a new one clears whichever held it before. The winner can be un-picked, leaving none: that leaves what the winner filled in place until a new winner replaces it. Winning fills the line's Component Acquire, Offer Specification and documents, and proposes its Brand for Sales to accept.
_Avoid_: Quote, Bid, Supplier Response; Brochure (for the Offer's Files, which also hold quotations)

**Reference Rate**:
The PHP value of one unit of a foreign currency on a given day, fetched once a
day and always shown with the day it is for and its source: the BSP's
reference rate for US dollars, the European Central Bank's for every other currency. It pre-fills an
Offer's comparison rate, and nowhere else does it fill anything. It is not
shown on an IPAS payment any more (the team pays at their own bank's rate, and
ours is not argued with); it is used only for the blank-pesos estimate and for a
quiet typo check that warns when a payment's worked-out rate is under a tenth or
over ten times it. The rate that reaches a final Landed Cost is always the one
actually paid (the IPAS's Forex rate); until a foreign-currency payment's pesos are
recorded, its Landed Cost may be shown at the Reference Rate, marked as a Draft
and never stored. With nothing paid yet, the Draft Landed Cost uses the rate of the
day the IPAS was raised, and an ask in a third currency the rate of the day it was
asked (ADR 0060).
Never presented as live — a bid that revalued itself overnight could not
be signed — so it is a fact with a date on it, the way Stock Availability is,
and a failed fetch keeps the last good rate under its own stale date rather than
showing nothing.
_Avoid_: Exchange Rate (unqualified), Live Rate, Forex, Comparison Rate (the
Offer's own figure, which a Reference Rate only suggests)

**Offer Projection**:
What a Component's costing would become if a given Offer won, shown beside every
Offer in a Canvass so the choice can be judged before it is made. Split the way
the matrix itself is: the purchaser sees the projected Acquire in PHP and the
Markup Price that follows — enough to compare three suppliers — and the Closed
Book adds the projected margin and what the matrix summary would become.
Arithmetic over the live matrix, computed on the fly and never stored: there is
one S0 Evaluation, and a Projection is a look at it, not a copy of it. Exists
only where the Canvass has a Component; a Canvass on a bare Requested Item has
no row to project.
_Avoid_: Draft Matrix, Scenario, What-if, Alternative Costing

**Canvasser**:
The purchaser who owns a Canvass, defaulting to the Purchase Request's Buyer, changeable by Purchasing, and the name printed as "Canvassed by". Ownership, not access: every employee with Purchasing access reads every Canvass, and the Canvasser is who answers for this one. Research runs over days and people go on leave, so the paper names whoever holds it now rather than whoever opened it; the creator stays in the audit trail.
_Avoid_: Assignee, Creator, Canvassed by (as the field name), Buyer (a Purchase Request's role)

**Accreditation**:
An outside company's application to be trusted by T3CK: the documents it sends, our
checks of them, and the decision. A Supplier Accreditation is for a company we buy
from; a Dealer Accreditation is for a company that buys from us. Construction
Supplier is a kind of supplier that owes extra papers. It starts only from an
Accreditation Invite. Accreditation never stops a purchase: an unaccredited
supplier shows a "Not accredited" warning only.
_Avoid_: SAP (the name of another ERP), DAP, Vendor accreditation, Registration

**Accreditation Invite**:
The private link Purchasing sends one company so it can apply, tied to its Odoo
supplier when it has one. The same link lets the company follow its Accreditation
Status and send papers again. There is no open sign-up.
_Avoid_: Registration link, Sign-up, Portal account

**Dealer**:
A company that buys from T3CK, applying through Dealer Accreditation, tied to the
planned online store. Not a supplier.
_Avoid_: Reseller, Partner, Customer (alone)

**Accreditation Status**:
Where an Accreditation stands: Draft (invited, not yet submitted), Submitted, Under
Review, Returned (the applicant must fix and send again), For Approval, Approved,
Rejected, or Expired (a required document passed its expiry date). One whose invite
was cancelled reads Cancelled.
_Avoid_: In Progress, For Review, Pending

**Accreditation Document**:
One paper an applicant sends, in one of three groups: Legal & Business
Registration, Tax & Financial Documents, or Company Profile, Capabilities &
Compliance. Each is required or optional per applicant kind, may carry an expiry
date, and comes from a list the business edits. A reviewer Approves each one, or Declines
it with Remarks the applicant reads. Distinct from a Compliance Requirement, a
government clearance an order needs.
_Avoid_: Requirement (alone), Attachment

**Certificate of Accreditation**:
The printable proof an Approved Accreditation gives: company, kind, certificate
number, approval date and valid-until date.
_Avoid_: Certification, Accreditation letter

### Philippine Government Procurement

Terms the system models. The full acronym list from the bidding documents is
reference material in [docs/procurement-glossary.md](docs/procurement-glossary.md).

**ABC (Approved Budget for the Contract)**:
The ceiling a government client publishes for a project. A bid above it is
disqualified, so it is a constraint on the offer, never merely a column. It can be
typed per Tender Line, or as one total when the client publishes only a total
(an evaluation's "Total only" mode). Per-line values typed earlier are kept and
come back in "By line"; a typed total is never spread over the lines.
_Avoid_: Budget, Client Budget

**Notice of Award**:
Written notice that a bid was accepted. Starts a statutory ten-day clock inside
which the performance security must be posted and the contract signed. Receipt
must be confirmed in writing within two days.
_Avoid_: Award Letter, NOA (in UI copy — spell it out)

**Performance Security**:
Posted by the winner before the contract is signed, as a percentage of the
total contract price — 5% in cash or manager's check, 30% for a bank guarantee
or surety bond. Called a Performance Bond in conversation.
_Avoid_: Bond, Guarantee (unqualified)

**Post-Qualification**:
A non-discretionary pass/fail examination of the lowest bidder's documents,
completed within twelve calendar days. Failing it disqualifies the bidder and
passes the process to the next-ranked one.
_Avoid_: Verification, Vetting

**Retention Money**:
Between 1% and 5% withheld from **every progress payment** as warranty cover,
released only after the warranty period lapses. Distinct from the **Retention
stage**, which is the deal waiting out that period. The commission on it waits as
a **Warranty Hold**.
_Avoid_: Retention (unqualified — it is ambiguous between the money and the stage)

**Retention release date**:
The day an SOR's warranty period ends, so its Retention Money can be collected.
Typed on the SOR while it sits at the Retention stage, as a date Stage Field its
Sales Flow defines; optional, so it never blocks a move. It shows on the
Calendar, to those who can read the SOR. The Flow marks which field it is. One person is named to collect the
money and is reminded 30 days before, on the day and each week after, until it is collected. Where the SOR has a
Warranty Hold, what Finance records there as returned counts as collected.
_Avoid_: Warranty date, Retention date (unqualified)

**Liquidated Damages**:
A per-day deduction for late delivery, needing no proof of actual loss. At 10%
of the total contract price the client may rescind the contract.
_Avoid_: Penalty, Late Fee

**Purchase Order**:
T3CK's order to a supplier, raised in Odoo and numbered there (P02552). What an
IPAS records, what a Requested Item is Purchased on, and what a Transmittal line
names. On screen it is the "Odoo PO", never the client's paper.
_Avoid_: PO (unqualified, where the Client PO could be meant), Order (unqualified)

**Client PO**:
The government client's own purchase order or contract to T3CK — the paper
attached at the CA / PO Stage. Revenue coming in, where a Purchase Order is cost
going out.
_Avoid_: PO (unqualified), Purchase Order (which is always T3CK's, to a supplier)

**IPAS (Integrated Purchasing and Shipping Form)**:
The company's record of one Odoo purchase order end to end — supplier and
payment details, sales operations, documentation, logistics, finance, and final
filing — so the purchase is recorded, monitored, and approved in one place.
Every split payment and shipment of that order sits inside its one IPAS, and an
order has at most one. Purchasing raises one when a purchase needs it, not for
every order, and never without an order, though the order may still be an
unconfirmed RFQ. A Project purchase names the SOR or SORs it buys for and
appears in each one's PMS; an Inventory, Supplies or Events purchase names none.
Numbered in one series across all four entities, carrying on from the sheet's.
Anyone who can read an SOR sees a summary of each Project IPAS naming it on
that SOR (number, PO, supplier, state, IPAS Status, costing and sign-off
progress) and never its payments, charges, bank details or Landed Cost; the full
IPAS opens only for its own readers.
Its fields are defined by the company's own IPAS sheet, not by this glossary.
_Avoid_: ILPAS, Import Form, Payment Request, Shipment Form

**P.I (Proforma Invoice)**:
The supplier's advance bill for an order, sent before the goods ship and often
what a down payment is paid against. An IPAS keeps its number (P.I #) and the
amount on it or on the supplier's quotation (P.I/QT Amount), typed from the
supplier's document.
_Avoid_: Pro-forma, Invoice (unqualified, which is the supplier's final bill)

**Supplier bill check**:
The comparison of the Odoo purchase order's total, plus any Freight billed by the
supplier, with the P.I/QT Amount typed on the IPAS, to the centavo, in the PO's
currency. It answers matches, differs
(by how much, and which side is higher) or cannot be checked (no P.I/QT Amount
typed yet, or an older Odoo copy that states no total). It only warns: the
warning shows beside section 1's Approve, in the Approval Center review and in
the record's money summary, and it never blocks an approval.
_Avoid_: Bill match, Invoice check, Three-way match

**Pesos taken from the bank**:
What a foreign-currency payment actually cost in pesos, read off the bank
statement (the column is still called `php_debited`). Optional: Finance may
record the payment the day it is made and fill this in when the statement
arrives. While it is blank, that payment is taken at its payment date's
Reference Rate and the Landed Cost is an estimate. The Computation status may
still reach LC Odoo Done with an estimate, and a payment can still be added or
blanked at LC Odoo Done; it is Filing that waits for the pesos (it names each
payment still blank), and only then does Landed Cost go final. A PHP payment has
no such figure, since its amount is already pesos. It is typed on the paid form
beside USD sent (#1278), and the payment's rate comes from it (pesos divided by
the amount, shown read-only): there is no rate box. Typed pesos are stored with
no rate; an old payment with a stored rate and blank pesos shows its pesos as
amount times that rate, and keeps that rate until pesos are typed.
_Avoid_: PHP debited (the old label), Peso equivalent, Converted amount

**Payment scheme**:
How an IPAS was paid, as the payment methods used joined in the order they were
first used ("Bank TT + Cash"), worked out from its payments and never typed.
Empty while nothing is paid. A column of the IPAS list and its Excel export,
beside the Down Payment and Full Payment totals.
_Avoid_: Payment terms (what the supplier agreed to, not what was done), Payment mode

**Withholding (2307)** (on an IPAS):
Whether the company withholds 1% or 2% of a Local supplier's payment for the BIR,
picked once on the IPAS (1%, 2% or Not applicable) and shown on the Payment
Forecast so the GM knows to pay less. An Import IPAS has none. The BIR 2307 form
itself is a filing document, attached later.
_Avoid_: EWT, W/ Less (the sheet's column title)

**Payment Forecast**:
The General Manager's (201) list of what is still to be paid on purchases, to the
supplier and for Charges alike (a forwarder's freight, duties and taxes, brokerage):
to whom, for which order, how much, and how urgent. One place that answers "what do
we pay next", replacing the company's Payment Forecast sheet. It is the IPAS list
showing the IPAS whose Payment status is For payment; a purchase with no IPAS is
not on it. Kept by the people who already keep the IPAS: the General Manager does
the paying, and Purchasing records the payment afterwards (she may record it herself).
Anyone who can open an IPAS can open it; only the Payers see its count.
_Avoid_: Forecast Payment (the sheet's other title), Payables, Payment schedule

**Payers**:
The list, kept in the IPAS settings beside the sign-off lists, of who pays what is
asked for on an IPAS: the General Manager (201). Each new ask notifies them, and only
they see the For payment count on the sidebar. Being on it gives no other right.
_Avoid_: Approvers, Releasers, Finance (Finance records payments; the Payers pay)

**Payment status**:
Where an IPAS's payment to its supplier stands, shown beside its IPAS Status and
separate from it: Not due yet, For payment, DP paid, Fully paid. For payment is the one
step a person sets: Purchasing, Finance or a Super Admin asks for a payment, saying how
much and what for: a down payment, the balance, or a Charge of any kind. Anything that
needs paying is asked for, and an IPAS may have several asks open at once. People
make an ask by adding a payment or Charge as "For payment" (not paid yet) rather than
"Paid already", and see it in the Payment queue until it is paid; its amount, priority
and note can be changed meanwhile. It has no due date: its priority says how urgent. A supplier
ask is in the PO's currency; a Charge's ask is in the currency it is billed in.
Recording the payment or Charge that pays an ask clears it, even for less than was asked
(the rest is asked again); a different payment recorded meanwhile does not. A payment
may also be recorded with no ask. Every ask, and every payment or Charge added, changed
or removed, is written in the IPAS Chat with its amounts. It shows while an ask is
open, whatever was paid before, as the amount and what it is for in plain text: the
words "For payment" are the IPAS Status's to say, once. DP paid (some paid, a balance left) and Fully paid (nothing left) are
worked out from the payments recorded, never picked. On-Hold is the IPAS's own.
_Avoid_: Pending (an old IPAS Status step; here it is Not due yet), Paid (the
team says Fully paid), Payment Approval (an old IPAS Status step)

**Payment queue**:
Everything asked for on one IPAS and not paid yet, for the product and for Charges
alike, most urgent first, in its Payments section. Recording the payment or Charge
that pays an ask takes it off at once, even while its proof is still missing, and even
when less was paid than asked. It is one IPAS's own; the Payment Forecast is the list
across all of them.
_Avoid_: Payables, Pending payments

**Paid summary**:
Everything already paid on one IPAS, the product payments and the Charges, with one
total in pesos, in its Costs section above the Landed Cost. Nothing is added there: a
new payment or Charge starts in the Payments section, and one that is Paid already
goes straight here. A paid one is corrected or removed here, by whoever may record
payments. The Draft Landed Cost under it still counts the unpaid asks (ADR 0059).
_Avoid_: Payment history, Costs list

**Freight** (on an IPAS):
What it cost to ship an order, kept in the IPAS's Charges in the currency it was
billed in. Shipping the supplier puts on its own bill is Freight ticked "billed by
the supplier": it is part of what the supplier is owed, is checked against the
P.I, and reaches the Landed Cost once. It is never a line on the Odoo purchase
order and never recorded as a payment.
_Avoid_: Shipping fee (the old payment kind), Shipping Cost (as an Odoo line)

**Filing**:
The last sign-off on an IPAS — section 4's Approved, given once Finance has
received the IPAS and it has been noted and checked, and only after sections 1,
2 and 3 are approved, the Computation status is LC Odoo Done, every foreign-currency payment has its pesos and no ask is
open, since filing freezes a Landed Cost that would otherwise still be a Draft, and
an ask left open on a frozen IPAS could never be paid there. Section 4 does
not open until sections 1, 2 and 3 are all approved; sign-offs already given on
an IPAS before the gate existed stay, and only the ones still to be given wait. A filed IPAS is frozen: its copy of the Odoo purchase order,
its payments and charges, its Purpose and its SORs no longer change. Earlier
approvals block nothing; filing is the one point that locks. Required documents
that nobody has ticked only warn. A Super Admin can reopen a filed IPAS with a
reason, which clears section 4 and leaves sections 1, 2 and 3 approved; a filed IPAS
can't be cancelled until it is reopened.
_Avoid_: Closing, Archiving, Final Approval (when meaning sections 1 or 2)

**Return** (an IPAS section):
A signer on the section's approval list sends the section back to its preparer
with a reason, to be redone: the section's Prepared and Approved sign-offs are
cleared and kept as history, the section's data is untouched. Offered while the
section is prepared and not yet approved; once approved the move is Undo
approval. Section 3 can be returned too. Returning section 1, 2 or 3 after section 4 has begun also clears section
4's open sign-offs, which the signer confirms first, naming who gave them.
_Avoid_: Send back, Reject, Reopen (that is a filed IPAS)

**Undo approval**:
A signer on the section's approval list takes back an Approved on section 1, 2 or 3
with a reason. Only the Approved sign-off is cleared; the Prepared stays, so the
section waits for an approver again and the preparer redoes nothing. Same
section 4 consequence and confirmation as a Return.
_Avoid_: Unapprove, Revert

**IPAS Status**:
Where an IPAS's order stands, set by hand by anyone with Purchasing access or
Logistics access, in the team's own words: Order-Draft, For Payment, Ordered, In Production, Ready for Shipment, Shipped / Picked Up, In Transit,
Customs / Port Hold, Arrived at Local Hub, Out for Delivery, Delivered, Done. A Local purchase has
no Customs / Port Hold, Arrived at Local Hub or Out for Delivery. Customs / Port
Hold is the normal customs step, not trouble. The local hub is the forwarder's or
courier's warehouse in the Philippines; Out for Delivery is leaving it for our
warehouse, or for the client on a Direct delivery; Delivered is reaching our
warehouse, or the client on a Direct delivery. For Payment is the one step that is
not about the goods: money is asked at any point of the journey, so it sits over
the step the goods are at without wiping that step or its date, and goes back to it
by itself once no payment request is left open (the Chat says the app moved it).
Picking it opens "Ask for payment" when nothing is asked yet; a step picked by hand
meanwhile stays. Done comes only from Filing and leaves only on
Reopen. When the IPAS already knows a fact that matches a step (raised, the Odoo PO
confirmed, the goods received), it suggests that step; it never
moves on its own. Any step may be picked, forward or back, and skipped steps stay
blank: the status is the step last picked, not the furthest one. Each step keeps
the date it was reached, today unless changed to an earlier day. One status covers
the whole order: a step counts once all of the order has reached it. On-Hold sits
on top of whatever step the order is at ("On-Hold · In Transit"), and clearing it
leaves that step. A cancelled IPAS has none. An IPAS's status, never an SOR Stage:
an SOR reads it on its IPAS summary. Replaces the old six-step status, the buyer
track and the Supplier Origin dates. Separate from the IPAS's state (open, filed,
cancelled) and from its Computation status.
_Avoid_: Shipping status, Buyer track, Supplier Origin (the old dates), Pending,
Requested, Ongoing or Paid (the old steps), Processing / Preparing Shipment (now
In Production and Ready for Shipment), Payment Approval (an old step), Payment
status, Progress, PMS status
(the sheet put "PMS" before each step; screens do not)

**Compliance Requirement**:
A clearance an order's goods need from a government agency, named by its kind: DENR, MARINA, OMB, NTC or FDA (a managed list that anyone with Purchasing access or a Super Admin edits, like the other IPAS lists; a kind is retired, never deleted). Every IPAS raised from its release asks once whether its order needs any; a Yes names one or more kinds, and each stays open on the IPAS until it is ticked done. Anyone with Purchasing access or Logistics access answers and ticks, and may change the answer, the kinds or a tick until the IPAS is filed; every change is in the IPAS history. Done keeps the day it was done (today unless an earlier day is picked) and an optional note, such as the permit number. Open ones show in Your move; all of them show at the top of the IPAS and on the SOR's IPAS summary. Nobody is notified. It blocks nothing: Filing only warns while one is open, and a cancelled IPAS's open ones simply leave Your move. IPAS raised before it ask nothing. Not Compliance, which is whether our offer matches the client's specification.
_Avoid_: Compliance (alone), Compliance notice

**Direct delivery**:
An IPAS whose goods go from the supplier straight to the client and never reach
our warehouse. Set for the whole order, by whoever may set its IPAS Status, until
it is filed; an order split between our warehouse and the client is not one, and
its remarks say which part went direct. It asks for no Item Location and expects
no Transmittal or Warehouse and Technical check, so Order Monitoring never chases
one. The Logistics sign-off is still given before Filing, confirming the client
has the goods.
_Avoid_: Drop ship, Dropship, Direct to site

**IPAS document**:
One paper an order needs on its IPAS's document list — a kind from the list the
business edits, or one named by hand — holding any number of files, with one
"Purchasing has it" and one "Finance has it" tick for the paper as a whole. A
document a sign-off requires counts as there once it holds at least one file.
Payment proofs and charge files are not IPAS documents and hold one file each.
_Avoid_: Attachment (when meaning the paper), Filing item

**Computation status**:
Where an IPAS's cost work stands, in order: Encoding, Encoded, LC GS Done, LC
Odoo Done. Only Purchasing moves it, to any step, forward or back; LC Odoo Done
may be reached while Landed Cost is still a Draft (a payment's pesos still
blank, or an ask not paid yet), which is also when section 3 can be submitted.
Landed Cost is called final only once every payment has its pesos and no ask is
open. The old last step,
Checked by, is gone: section 3's sign-off is the check. Shown on the record, the
IPAS list (with a filter, plus "Section 3 approved") and the printed IPAS.
_Avoid_: Costs complete (the old name for LC Odoo Done), Costing status, Checked by (the old step)

**Section 3 sign-off**:
The sign-off on an IPAS's Computation status & Landed Cost part, with Submitted
and Approved like sections 1 and 2. Purchasing submits it once the Computation
status is LC Odoo Done; a member of the "Section 3 Approved" list approves it,
never the person who submitted it, and a Super Admin only if listed. The database
stores it as sign-off section 6 and shows it as section 3 (`ipasSectionNo` is the
one mapping). The list starts with everyone who has Finance access. "Checked" now
means only section 4's Checked step.
_Avoid_: Checked by, Costing approval

**Finance access**:
Who counts as Finance — granted per employee by its own access flag, the way
Purchasing access is, and never inferred from the freeform department or
sub-department text. Finance receives an IPAS for Filing, records its payments
and charges, and sees supplier bank details. A Super Admin records payments too,
so the General Manager can record a payment the moment she releases it.
_Avoid_: Accounting (as a role), Finance department (when meaning who has access)

**Logistics access**:
Who counts as Logistics — granted per employee by its own access flag, the way
Finance access is, and never inferred from the department text. With it an
employee sets an IPAS's Status and its Direct delivery, as Purchasing does. Not the
"Sign Logistics" signer list, which says only who gives the Logistics sign-off;
the flag starts out on the people that list names.
_Avoid_: Logistics department (when meaning who has access), Logistics signer (when meaning who may set the status)

**Charge**:
An amount an IPAS pays to bring the goods in, apart from the goods themselves —
an importation charge such as brokerage, destination charges or duties, or the
bank's charge fee on a payment. Its kinds come from a list the business edits.
Every charge counts toward Landed Cost, spread over the purchase's lines; a
charge that covers several purchases is recorded as each one's share. Shipping
fees paid to the supplier are payments, not charges, but count the same way.
Adding, changing or removing a charge or payment never clears an IPAS's section 1
or 2 approval. Its one exception is section 3, which vouches for the Landed Cost:
a change that moves the Landed Cost clears section 3's Submitted and Approved.
_Avoid_: Fee (unqualified), Expense, Importation (as a noun)

**Not asked yet** (a charge):
A kind of Charge an import usually has, listed under the Payment queue from the day the
IPAS is raised so nobody forgets it, until someone asks for its payment, records it as
paid, or says it is not needed. It has no amount, so it counts as zero in the Draft
Landed Cost, which names it, and is never shown as paid. It hides while its kind is
asked for or paid, and comes back if that ask is withdrawn. Marking the Landed Cost
final asks about the ones left and takes them off the list.
_Avoid_: Blank Charge (the old name), Preset charge, Empty charge, Missing charge

**Transmittal**:
The numbered slip goods travel on after they are bought — the company's
Transmittal Form, numbered TG03-525, TG03-526 and on — from where they came
(Purchasing, Logistics, the Warehouse) through the checks they need. Its Checking
boxes decide those: Warehouse checking, Warehouse releasing when the goods leave
for Technical (optional on a Warehouse-only slip, required when Technical
follows), and Technical inspection. At each check the in-charge rates every
line GC or NA, and the stage has two signature slots with its remarks and
pictures; one person may fill both (spec #251). Received in Odoo by and two Check by signatures close it. It stands on its own, each line
naming the purchase order line and the SOR (Project Name) it is for, because one
delivery is often split across slips and one slip often carries several orders. A
line rated NA still lets the slip close — the check happened — and a replacement
comes on a new Transmittal. It carries goods, not papers; the one paper it
holds is the supplier's Packing List that came with them. Documents for
Finance travel on the IPAS document list. Deliveries to the client are not transmittals;
they stay in Odoo.
_Avoid_: Transmittal Form (when meaning the record), Delivery Receipt, Gate Pass,
TSR or Technical Service Report (Technical's check is the Transmittal's Technical
inspection, not a record of its own), hand-off (when meaning the whole slip)

**GC / NA**:
The rating the Warehouse and Technical give each line of a Transmittal at their
check — GC, Good Condition, or NA, Need Attention, which always carries a remark.
Given once per check by that check's in-charge, so a line can be GC at the
Warehouse and NA at Technical. Not a pass/fail on the supplier: an NA says
someone has to act, and a later GC on a replacement settles it.
_Avoid_: Pass / Fail, Received / Short / Damaged, Condition (unqualified)

**Order Monitoring**:
The two Purchasing Dashboard tabs that show every open IPAS across every SOR with the one next
thing it is waiting on, who owes it and how long it has waited, and the SOR's
own IPAS section shows the same line. Opens on What needs doing; the Register
behind it lists every order, filed ones included. Order Monitoring reads the
IPAS and its Transmittals; it keeps no record of its own beyond the Ageing
rules.
_Avoid_: Tracker, Board, PMS (when meaning this page)

**Ageing rule**:
The number of days an order may wait at one step before it counts as late — one
rule per step of an order's life (the IPAS Status steps, a delivery with no
Transmittal, an open Transmittal check, and costs ready to file). Purchasing sets
them in Settings > Purchasing. A step with no rule never goes late. A late order
says how many days past its rule it is.
_Avoid_: SLA, Deadline, Due date (the supplier's delivery deadline is a separate,
unbuilt setting)

**Needs chasing**:
The Order Monitoring group of orders that have waited past their step's Ageing
rule, whoever owes the next thing. The other groups are Waiting on us, Waiting on
someone else (the supplier, forwarder or port) and Filed.
_Avoid_: Overdue, Late list

**Owner (of an order's next thing)**:
Who has to act next on an open IPAS: Purchasing, Finance, the Warehouse,
Technical, the Check by signers, the section 4 signers, or someone else (the
supplier, forwarder or port). Only someone else puts an order in Waiting on
someone else; every other owner is "us". Where one order has Transmittals waiting
on different checks the owner is the Warehouse, the earlier check, and the line
reads "Warehouse or Technical". Until an order is Delivered its IPAS Status step
names the owner: Order-Draft is Purchasing's, Payment Approval the section 1
approvers', and every step from Ordered to Out for Delivery someone else's.
_Avoid_: Assignee, Responsible

**Packing List**:
The supplier's own list of what is in each box, which the Warehouse checks the
arriving goods against. In the app it is files (PDF, JPG or PNG) held on a
**Transmittal**, uploaded there or taken from a linked IPAS's "Packing List"
document, and printed after the slip in one print job. Never required. It is
the same paper as the "Packing List / Picking List" ticked on a Transmittal's
Reference Checklist. The Warehouse-made Packing List (a PKL_ record of boxes
and contents, signed "Packed by") is retired as of #1539: it is gone from the
menu, the SOR and its PMS tab, the database refuses a new one, and the rows
saved before stay unseen. An old link or notification opens a plain "Packing
Lists are no longer used" page with a way to Transmittals.
_Avoid_: Packing Slip, Box List, Delivery Note

**Request Packing List**:
A retired **Stage Action** that asked the Warehouse to pack by creating a draft
Warehouse-made Packing List. No flow can add it any more and live ones were
archived (#1538). A flow version saved earlier may still carry it; moving an SOR
through such a stage skips it without a question, a draft or a notification.
_Avoid_: Packing task, Pack request

**Forex rate** (on an IPAS):
The one PHP rate shown for a whole foreign-currency IPAS, worked out and never
typed: the pesos taken from the bank for its payments divided by what those
payments paid, so a bigger payment weighs more (300 at 50 and 700 at 51 is
50.70, not 50.50). The Landed Cost uses it. It moves as payments are recorded;
a payment whose pesos are still blank counts at its day's Reference Rate, and the
rate is marked as an estimate until every payment has its pesos. Replaces the
team's old sheet habit of copying the 1st payment's rate down. A payment's own
rate is never typed either: it comes from the pesos taken from the bank (#1278).
A PHP IPAS has none.
_Avoid_: Exchange rate (unqualified), Fixed rate, Average rate, Reference Rate
(the daily figure used only for a payment with no pesos yet)

**Landed Cost**:
An item's true unit cost once everything is apportioned onto it —
`unit price + duties/item + freight/item + other charges/item` — worked out the
same way for Local and Import purchases. The unit price is the purchase order's,
before VAT and withholding, turned into PHP at the IPAS's Forex rate;
Charges and Freight are spread over the order's lines. One figure, the same on
every screen, in one of two states: the **Draft Landed Cost** until it is
confirmed, then the **Final Landed Cost**. The draft also counts every Charge or
Freight asked for and not paid yet, at the amount asked; once it is paid, the
amount paid takes its place. An ask in the PO's currency is turned into pesos at
the IPAS's Forex rate; one in any other currency at the Reference Rate of the day
it was asked, and it is left out only when that currency has no rate, which the
draft says. A charge Not asked yet counts as zero in the draft. A foreign-currency PO with
nothing paid yet is converted at the Reference Rate of the day the IPAS was
raised, so the draft always has a figure unless that currency has no rate (ADR
0060). It is final only while all of these hold: Purchasing has marked it final
(Computation status LC Odoo Done), at least one payment is recorded and every
payment has its pesos, no ask is open, and no charge is Not asked yet. Purchasing may mark it final with an ask still open; it reads Draft until
that ask is paid. An ask opened after it is final turns it back into a Draft.
The screen says only Draft or Final, with one line saying why a draft is still a
draft, naming each open ask and the charges Not asked yet. The basis every
markup and income figure is taken from. Section 3's approval vouches for one
Landed Cost: when it changes, section 3 is cleared and approved again.
_Avoid_: Cost, Unit Cost, Acquire Cost, Local Cost, Provisional and Estimate (the
old words for the draft), Confirmed Landed Cost (the team's "final and confirmed"
is the Final Landed Cost)

**PMS (Purchasing Monitoring System)**:
One SOR's whole purchasing file — Sales asking Purchasing about products, the
S0 Evaluation, the Purchase Request, each purchase's IPAS, the Transmittals
whose Warehouse and Technical checks follow the goods (each carrying the
supplier's Packing List). What
people mean by "PMS" whether they are asking about a product, costing a bid, or
buying after award. Purchasing is the Module that works every SOR's PMS.
_Avoid_: Purchasing (when meaning one SOR's file), Sales Offer Matrix

**S0 Evaluation**:
Formerly called the Costing Matrix; only the on-screen name changed (tables, functions, permissions and files keep "costing_matrix"). The part of PMS in which Sales, Purchasing and Management cost one SOR's offer
item by item — what the client asked for and its ABC, how each item is sourced
and what it costs, the markup, and the Final Offer — closing on a summary of
tax, retention, collected amount and revenue. The company's "PMS sheet". Every
column belongs to one side — Sales meaning the Deal Team, Purchasing,
Management, or Technical for the compliance verdict — and only that side writes
it. Each side reads only its own money: Purchasing the costs, the Deal Team the
prices, and only the Closed Book the summary and the spread between the two;
anyone else called into the SOR sees the matrix without money. Besides its place
on each SOR, the Closed Book has an S0 Evaluation page listing every SOR's
matrix with its Planned and Actual Revenue.
It can also stand alone (ADR 0052): started from just an S0 number, with the lines and
quantities pulled from that sale order in Odoo, one evaluation per S0 and no SOR. A
standalone evaluation names a Sales in-charge and a Purchasing in-charge when it is started
(changeable after). Its readers: the person who started it and the Sales in-charge
read the price side; the Purchasing in-charge and anyone with Purchasing access read the cost
side; the decider list and Super Admins read everything (the Closed Book); the
Technical in-charge and the Evaluation list read it without money. Anyone else reads
nothing. "Link to a SOR" attaches it to a SOR that has none; from then on the SOR's
rules decide and the standalone readers no longer apply. The list marks standalone
ones "No SOR" and filters on it.
_Avoid_: Costing Matrix (the old name), PMS (when meaning only the grid), PMS sheet, Sales Offer Matrix, Project Evaluation, Costing Sheet

**Revenue**:
The S0 Evaluation summary's bottom line, worked the way the sheet works it:
the VAT-exclusive offer (Final Offer ÷ 1.12) less OPEX (planned) less ITR. The bid goes
ahead when Revenue is 20% of the Final Offer or more (the Go line, set in S0
Evaluation Settings); under it the Bid Decision shows "Revenue ÷ Final Offer"
with a warning, and a Go is never blocked. A blank input blanks Revenue and the
summary says why; a blank is never zero.
_Avoid_: Margin, Profit, Net

**OPEX (planned)**:
In the S0 Evaluation summary, worked out and never typed: the retention plus
the Landed Cost (planned) plus the project expenses plus Marketing. Marketing is
the only part typed on the summary. An estimate made before buying; what was
really spent is the Actual OPEX on the OPEX Report. The old typed OPEX field is
gone; its values stay in the database but nothing reads them.
_Avoid_: OPEX (unqualified), OPEX Forecast, OPEX (Estimated), Operational Expenses (the old line, which was the cost total alone)

**Planned Revenue / Actual Revenue**:
The S0 Evaluation summary's Revenue worked two ways, side by side, by the same
formula. Planned Revenue takes the Landed Cost (planned), the Final Acquire total
of the Components, what Purchasing expected to pay; Actual Revenue swaps in the
Landed Cost of the items bought, what was really paid. Project expenses and
Marketing are the same in both. Actual is an
estimate while any of the SOR's IPAS has not reached LC Odoo Done, and an item
nobody has bought yet counts at its Final Acquire, marked not bought yet. The
gap between the two is what buying cost or saved against the plan.
_Avoid_: Margin, Profit, Projected Revenue (the Offer's projected margin is a Canvass figure)

**Item Road**:
Where one Component is on its way from plan to warehouse: Planned, Go, Requested,
Ordered (a P0 is on it), Paying (its P0 has an IPAS), Cost final (the Landed Cost
is final) and Received, or From stock when the warehouse already holds it. A
Tender Line is as far along as its slowest Component. A Requested Item counts for
a Component when it names it, or, naming none, when it buys the same SOR line as
a Tender Line that has only that one Component. Shown on the S0 Evaluation; the
IPAS is where one supplier's share of the road is paid. Not a record of its own:
worked out from the Requested Items, P0s and IPAS that already exist.
_Avoid_: Status (a Requested Item's own word), Progress, Pipeline

**Tender Line**:
One thing the client asked for in the S0 Evaluation — its specification,
quantity, ABC and Final Offer. The offer price is quoted per tender line. Typed,
or picked from an SOR line whose name, quantity and unit it then keeps. It points
at that SOR line by the line's fixed id (a real reference), which an SOR save
never changes (ADR 0041).
_Avoid_: Line item, Item, SOR line (a different thing)

**Removed from S0**:
An SOR product line whose Odoo S0 line is gone. The line is kept (a purchase may
hang off it), marked, and left out of Estimated Value. An SOR line keeps the
Odoo S0 line's own id, so a line is the same line across reads (ADR 0041).
_Avoid_: Deleted line

**Component**:
One thing T3CK supplies toward a Tender Line, with its own brand, sourcing,
costs and markup. Cost is tracked per component, so a tender line's margin is
its Final Offer against its components. A component priced as a whole is a
bundle, and lists its Inclusions. What gets bought: a Requested Item names the
component it buys for, and the Landed Cost of the purchase arrives beside the
component's estimates without replacing any of them.
_Avoid_: Offer component, Part, Sub-item, Child row

**Odoo SRP**:
The ODOO column of the S0 Evaluation: the product's Sales Price in Odoo
(`list_price`), taken as is, pulled from Odoo for every line linked to an Odoo
product and typed by Sales where there is none. Shown per unit and as a total.
It is not a cost: no cost, markup or Final Acquire reads it as one. Acquire
filled from Odoo still reads Odoo's cost (`standard_price`), a separate figure.
_Avoid_: Odoo cost, Odoo unit cost

**Final Acquire**:
The cost Management sets on a Component — the figure the S0 Evaluation summary
reads as the Landed Cost (planned), and the OPEX (planned) and Revenue that follow. It is filled by a rule,
per line, from the Status: Stockable is the Odoo SRP plus or minus a percent
(the evaluation has one default, starting at minus 20%, and a line may carry its
own); Source Out is the line's Acquire as is, the attached P0's price when
there is one, with no percent; no Status yet is blank, and the cell says to pick
one. A rule-filled value is worked again whenever the SRP, the percent, the
Status or the Acquire changes. Anyone on the list Super Admins keep for it can
type over a line; a typed value wins over the rule, is marked typed, never
moves, and goes back to the rule on "Back to the rule". Values stored before the
rule are kept as typed. A blank on any line makes the total unknown, never
smaller. Written only by the people on that list, never by a whole role. Neither
Acquire, which is Purchasing's proposed cost and the one markup is taken from,
nor Landed Cost, which is what the item turned out to cost once bought.
_Avoid_: Final Cost, Approved Cost, Management Price

**Closed Book**:
The figures that reveal the spread between what T3CK pays and what it charges —
Final Acquire, the markup factor, the S0 Evaluation summary, achieved markup,
the projected margin on an Offer, and the numbers a Bid Decision was taken
against — read only by Super Admins and the Final Acquire list. The rest of the
matrix stays open to the people who fill it, because the two sides never meet:
Purchasing proposes Acquire and never sees the Final Offer; Sales reads the peso
Markup Price, types the Final Offer, and sees neither the cost nor the factor
that produced it. Neither side can derive the margin alone, which is the whole
point, and the database serves each side its own column list rather than the
browser hiding what it was sent. Whoever a Sales Flow names as Always sees reads
what the Deal Team reads — the price side — since they already read the SOR's
quoted prices. Landed Cost and a supplier's Offer prices are cost, not price:
they reach the Closed Book and Purchasing, never the price side, and the database
refuses the price side, not just the screen. The ABC is in the public tender
papers, so Purchasing and the price side read it. The Final Acquire list and the
Evaluation list can each open any SOR that has an S0 Evaluation, at any stage;
the Evaluation list reads it with no money at all. Distinct from the write bands, which say who may *change* a
column and grant no reading.
_Avoid_: Margin Tier, Confidential, Management View, Band (which is the write rule)

**In-charge**:
The salesperson and the purchaser who answer for an S0 Evaluation row — set once
for the matrix, and overridable row by row. Names only: being in-charge grants no
access and sends no notifications. The Purchasing in-charge is the purchasing
assistant the Purchasing Manager assigns to a bid — the person a sheet or a
Stage Field once recorded as "Purchasing Involved" — named when the bid enters
sourcing, before any Canvass opens.
_Avoid_: Assignee, Owner, Buyer (a Purchase Request's role)

**Markup**:
A factor on a Component's Acquire cost that suggests its Markup Price. The
S0 Evaluation has one default factor, typed or picked from presets the business
edits, which any component or cost-only row can override; cost-only rows start
at ×1.00. Set by the Final Acquire list and part of the Closed Book, because the
factor and the Markup Price together give away the Acquire behind them. Only ever
a suggestion: Sales reads the peso Markup Price, sets the Final Offer, and each
tender line's achieved markup is reported back to the Closed Book alone.
_Avoid_: Margin, Auto Pricing, Mark-up percentage (as the stored form)

**Evaluation of Specification**:
The item-by-item comparison of what the client's specification requires with
what is offered, deciding whether each offered item complies. Not a document of
its own: it is the S0 Evaluation row read across, the Tender Line's ask against
its Components' offer, approved once for the whole matrix. Not the retired
Project Evaluation, which judged whether a deal was worth pursuing at all.
_Avoid_: Project Evaluation, Spec Check, Compliance Matrix

**Compliance**:
Whether an offer answers the client's specification — Complies, Deviates, or
unjudged. The Technical in-charge judges each product on the Technical sheet,
with a remark; the whole S0 Evaluation's verdict (the one "Evaluation approved"
waits for) is never picked by hand but follows from the products: Complies only
when every product complies, Deviates as soon as one deviates, otherwise
unjudged. The in-charge still writes the offer-level note. A deviation is always written
down (a deviating product needs its remark; the offer-level note names the lines
that deviate and any compliant alternative); it records the gap and blocks
nothing. Only the in-charge writes either, at any time, seeing the S0 Evaluation
without its money; lines that don't yet say what we offer are flagged beside the
verdict, not blocked. Changing a verdict or remark clears "Evaluation approved".
Distinct from Completeness, which asks the same question of one Inclusion inside
a bundle, and from a Compliance Requirement, which is a government clearance an
IPAS's goods need.
_Avoid_: Compliant (as a status name), Conformity, Spec match

**Compliance Requirement**:
A government clearance (DENR, MARINA, OMB, NTC, FDA) that an order needs before
the goods move or are handed over. Each IPAS asks once, in section 5 · Documents, whether its
order needs one; a Yes picks the kinds, and each kind stays a to-do until it is
ticked done. It blocks nothing: Filing only warns while a kind is open. Earlier,
in the Admin Phase, Admin marks on the S0 Evaluation which kinds each product line
needs, or none. Distinct
from **Compliance**, whether our offer matches the client's specification; screens
never say "Compliance" on its own, always "Compliance Requirement(s)". The kinds are
kept in Settings > Purchasing, on the "Compliance kinds" tab.

**Compliance Officer**:
The one Admin employee named on an SOR to mark, on the S0 Evaluation, which
Compliance Requirements each product line needs, or none. Starts as whoever holds
the Compliance Officer Commission Position; can be changed per SOR. A person, not a team.
_Avoid_: Admin (alone), Admin in-charge, BAC

**Technical in-charge**:
The one employee named on an SOR to give its Compliance verdict, picked by
Sales or Purchasing from the employees whose sub-department is Technical. A
person, not a team. Cannot also approve the Evaluation of Specification.
_Avoid_: Technical team, RRD, IOE, evaluating team

**Evaluation list**:
The people a Super Admin names to approve an Evaluation of Specification, once for
the whole S0 Evaluation. A role never approves by itself: a Super Admin approves
only when on the list, and the Technical in-charge never approves the evaluation
they judged. The list reads any SOR's S0 Evaluation with no money shown, and its
members find the evaluations waiting on them on the Technical page.
_Avoid_: Evaluation team, Evaluators, Approver role

**Technical Evaluation Remarks & Recommendations**:
The Technical in-charge's written verdict note on the S0 Evaluation, at bid
time. Not the Transmittal's "Technical: Inspection Remarks & Recommendations",
which is written after the goods arrive.
_Avoid_: Inspection remarks (for the bid-time note)

**ITR**:
The income tax the S0 Evaluation deducts from an offer — 8% of the Final Offer above
₱250,000, as the company's sheets compute it. A different figure from the
Commission Rate called Withholding, even though that rate is labelled
"Withholding (ITR)" on screen.
_Avoid_: Withholding, Income Tax (unqualified)

**Bid Decision**:
Whether the company bids the offer it has just priced — Go, No-go or Revise —
recorded on the S0 Evaluation against the Final Offer total and the ABC it was
taken at, with the reason in the decider's own words. What the S0 Evaluation
exists to produce: the judgement of whether this price can win this project.
Cleared by any later change to a Final Offer or a Final Acquire, so a Go always
refers to numbers that still stand. The decider may be the one who set the Final
Acquire: it is the boss's own judgement on the boss's own numbers, not a sign-off
on someone else's work, so the no-self-approval rule of the IPAS, Canvass and
Evaluation does not apply. Not the retired Project Evaluation, which
judged whether a deal was worth chasing before anything was costed; this judges
one priced offer.
_Avoid_: Approval, Go/No-go (as the record's name), Project Evaluation, Sign-off

### Finance

**OPEX Report**:
Finance's record of what one S0 really cost, read from Odoo: every P0 line and
every expense carrying that S0's Project tag. One per S0. It stands alone, with
no link to an SOR, so it lists P0 lines as Odoo has them, not the S0
Evaluation's tender items. Its bottom line is the Actual OPEX. It never locks:
it always shows what Odoo says now and when Odoo was last read. Replaces the
Finance tabs and the DASHBOARD tab of each project's Google Sheet.
_Avoid_: OPEX Dashboard, Finance Opex (as the record's name)

**Actual OPEX**:
What a project really spent, worked out on its OPEX Report: the retention the
client really kept, plus the Product cost, plus Operation & Admin, plus Marketing.
The counterpart of OPEX (planned); its Revenue is worked the way the S0
Evaluation works Revenue, so the two compare like for like. The Commission Pool
is not part of it.
_Avoid_: Finance Opex, OPEX (unqualified, when the real spending is meant)

**Product cost** (on an OPEX Report):
What the P0 lines that count for the S0 cost in pesos, as Odoo has them: the
bill, or the ordered amount while a line is not billed yet. A line counts its
Project tag's percent for the S0; a line with no tag counts in full when its P0
names the S0 in its Source Document or Finance added the P0; a draft or
cancelled P0 never counts. Finance may type a price for a line Odoo has at zero.
Not the Landed Cost: shipping and import costs count as Typed costs or Odoo
expenses instead, so nothing is counted twice.
_Avoid_: Landed Cost (on the OPEX Report), Acquire Cost

**Operation & Admin** / **Marketing** (on an OPEX Report):
The two groups the OPEX Report sorts Odoo's expenses into. Marketing is
whatever Odoo books to its Marketing Expense account; Operation & Admin is every
other expense carrying the S0's Project tag (transportation, meals, delivery,
fuel, Odoo's own "Admin Expense"). VAT, withholding and costs already counted
through a P0 are never expenses.
_Avoid_: Finance Opex, Operation Expenses and Admin Expenses (as two groups)

**Typed cost** (on an OPEX Report):
A cost Finance adds by hand, with a note, for money Odoo does not show under the
Project tag, such as a forwarder paid by card. It joins the Product cost unless
Finance files it under Operation & Admin or Marketing. Always shown as typed.

**Contract price** (on an OPEX Report):
What the client pays for the S0, VAT included. Filled in from Odoo's S0 (its
amount before VAT plus 12%) and corrected by Finance to the contract's exact
figure, since Odoo's rounding can leave it a few centavos off.

**Project tag**:
Odoo's analytic account in its "Projects" plan, named after one S0 (for example
"S06637 DRR Life Saving Search and Rescue Equipment"). Staff put it on P0 lines
and on expenses to say which project a cost belongs to. One line can split its
cost over several Project tags by percent, which Odoo calls the line's analytic
distribution.
_Avoid_: Analytic account, Analytic distribution (on screen), Cost center

### UI

**Primitive**:
Anything in the shared UI folder (`src/components/ui/`): one shared building block per job — Button, Dialog, Input, Select, Dropdown and so on. Raw HTML for a covered element (button, input, textarea, select, label, table, img, a, hand-rolled modal) is banned outside that folder, enforced by lint; feature code uses the Primitive. If none fits, ask the maintainer rather than hand-rolling. Catalogued in DESIGN.md.
_Avoid_: Component (already means an S0 Evaluation row), Widget, Shared component

**Hover detail**:
The short explanation of why something is in the state it shows (locked, switched off, not checked, and so on), such as "Locked after Lead". It is shown on hover, as a tooltip on the icon, badge or control, and never as standing text on the screen. The screen shows the state (a lock icon, a badge); the hover says why.
_Avoid_: Helper text, Caption (when meaning this)

**Beta tag**:
A small "Beta" badge on a screen or nav item that is live but not finished, such as Purchasing in the 2026-11 release. The screen stays usable, never locked. The hover says why (a Hover detail), for example "Still being built. Keep using group tasks for purchasing."
_Avoid_: Hidden module, Feature flag, Coming soon

**Release Reel**:
A portrait walkthrough of one change, under a minute, on Release Notes. Drawn by the app from recorded screens of made-up people, not a video file. People can save it, share it, and comment on it for the whole company to read.
_Avoid_: Video, Story, Clip

**Release Notes**:
The page every employee can open to see what changed in the ERP over a window of time, grouped by screen. Each change is shown with the real screen fed Sample Data, never live records.
_Avoid_: Presentation, Deck, Changelog, What's new

**What's new popup**:
The one-time popup showing only the latest changelog entry, the first time an employee signs in after a release. It points to Release Notes; it is not a list of every change.
_Avoid_: Release Notes, Changelog modal

**Sample Data**:
Made-up records used only to render a real screen on Release Notes. It never reaches or reflects the database, and nothing on it can be saved.
_Avoid_: Mock data, Demo data, Seed data

### Chat & Mentions

One vocabulary for a thing the code currently spells four ways. A Chat is the
same concept whether it hangs off a Task, a Group Task, an SOR, or a Purchase
Request, even though each stores its Messages in its own table.

**Chat**:
A single conversation bound to exactly one Task, Group Task, SOR, or Purchase
Request. There is
no standalone Chat and no Chat between people — a Chat always belongs to the
record it discusses, and is reached either from that record or from the chat
list, which is the set of Chats an employee is currently party to.
A Chat opens on its newest 30 Messages and loads 30 older ones each time you
reach the top, so a long Chat costs what is on screen.
_Avoid_: Thread, Conversation, Discussion, Comments

**Message**:
One entry in a Chat, whichever table it lives in. The code says `task_activity`,
`committee_task_activity`, and `sales_opportunity_logs`; those are three
storage locations for one concept, not three concepts. Not editable and not
deletable by design — a Chat is an append-only record of what was said.
_Avoid_: Note, Comment, Log, Activity, Post

**Mention**:
A deliberate address of one employee inside a Message, captured when it is
written rather than inferred from the text afterwards. Carries who was meant,
not merely the name that was typed — so a Mention survives the mentioned
employee later being renamed. Mentioning someone notifies them and suppresses
the ordinary new-message notification they would otherwise receive, so a Mention
replaces that notice rather than adding a second one.
_Avoid_: Tag, @, Callout

**Mention Window**:
The access a Mention in an SOR's notes opens for someone who could not already
reach the Stage: everything in the Stage Visit the SOR is on when they are
mentioned — notes, tasks, Stage Fields, attachments — to read and reply to,
without Expected Value or commission. It opens even on a Restricted Stage, and
the person may mention others in. It closes when the SOR leaves that visit,
leaving a locked view plus a read-only look at that visit. Each Mention on a
later visit opens its own window. On an SOR with no Stage Visit it opens the
record header only, with no end.
_Avoid_: Mention grant, Shared access

**Mention Target**:
The one Message a mention notification takes the recipient to — the most recent
Message in that Chat that mentions them. Resolved when the notification is
opened, not recorded when it is sent, so a Mention Target is always the latest
thing said to that employee in that Chat rather than the specific Message that
raised the notification. Where an employee has been mentioned several times in
one Chat, every one of those notifications leads to the same Mention Target.
_Avoid_: Anchor, Deep link, Jump target

### Task Logging & Dictation

**DTAR (Daily Task Accomplishment Report)**:
The organizational name for an employee's logged task record — the same artifact the codebase calls a task and surfaces through the Log Task flow. Used in conversation and policy; the code and schema say `task`.
_Avoid_: Accomplishment, Daily Report, Timesheet Entry

**Dictation**:
The transient act of an employee speaking a task description aloud instead of typing it. Bounded by a single start and stop; produces exactly one Transcript and leaves no durable artifact of its own.
_Avoid_: Recording, Voice Note, Voice Memo

**Transcript**:
The verbatim text a Dictation produces, appended to the task description as ordinary editable text. Indistinguishable from typed text once it lands — a task description carries no record of how it was entered.
_Avoid_: Transcription, Speech Result, Voice Text

No audio is retained. A Dictation's audio exists only for the duration of the Dictation itself; there is no stored recording to play back, attach, review, or delete, and consequently no audio retention policy.

### Yearly Record

**Yearly record** (#1847, spec #1845):
A copy of the records created in one year (Manila time), for filing away or handing
over: one Excel file per module and a PDF of each approved or signed form
(#1848), made by a Super Admin in Settings and kept in private storage. Making a year again replaces its files once the new set is
complete. It removes nothing from the app and is not a backup: it cannot restore
the app.
_Avoid_: Backup, Archive, Export

### Bug Reports

**Bug Report**:
Something broken in the ERP, sent in by any employee from whichever page they
are on: a plain-text description plus optional attachments (image, video or any
file). Read by Super Admins and the IT Team (and anyone else given the same
access), and by its sender. It is for broken things, not feature requests or access
requests. Open or Resolved, nothing in between. Never deleted; its attachments
are, a year after it was sent. A file no report lists (uploaded without sending,
or left by a send that failed) is deleted a day after it was uploaded.
_Avoid_: Ticket, Feedback, Issue

**Resolved** (of a Bug Report):
Dealt with, as judged by anyone who reads Bug Reports. Can go back to Open.
_Avoid_: Closed, Done, Fixed

**Note** (on a Bug Report):
A short message on a Bug Report's thread, written by a reader or by the sender
(e.g. "Fixed, can you check?" / "Yes, works now"). Each one notifies the other
side; not real time. The thread also shows when the report was ticked Resolved
or Reopened. The sender sees their own reports, and only those, under My Bug
Reports so they can reply.
_Avoid_: Comment, Chat, Message

**Project expenses (#963, spec #955):** the sum of every Other costs row, Equipment & Tools included. An Other costs row can be typed as a **% of ABC** (`costing_cost_rows.abc_pct`, same tiers and Purchasing band as its Acquire): its amount is the percent times the ABC total (the typed total in Total only, the sum of the lines in By line), worked again whenever the ABC changes, and blank (never zero) while the ABC is unknown. Typing the peso amount by hand clears the percent. "Add the usual rows" adds one blank row for each of Labor, Logistics, Equipment & Tools, Permits and Overhead that has none.
