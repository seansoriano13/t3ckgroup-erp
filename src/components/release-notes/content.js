/**
 * Release Notes content: the one hand-written source for /release-notes
 * (ADR 0030 and its 2026-11 amendment). Replace it for the next release, and
 * delete the samples and scenes it no longer names; git keeps the old ones.
 *
 * Written for every employee, not for developers: plain words, what changed
 * on their screen, no ticket numbers. Each item says who uses it.
 *
 * How each kind is shown (the page groups them in this order):
 * kind "new"     a feature. `sample` names a demo to try (sampleRegistry.js
 *                SAMPLES): the real screen fed Sample Data where there is one.
 *                `flow` or `highlights` instead animate its steps or points.
 * kind "change"  how something works now. `scene` names an animation
 *                (sampleRegistry.js SCENES); `flow`, `highlights` or `renames`
 *                animate what is written here; a `sample` lets you try it.
 * kind "removed" something gone, shown like a change.
 * kind "fix"     a bug fixed. `before` and `after` say what it was like and
 *                what it is like now; `scene` names the Before and After pair.
 * points         optional detail lines under the text.
 * alsoFixed      small fixes, one line each; `before` adds what it used to do.
 * beta           the whole tab is still being built (shows the Beta tag).
 *
 * This release (11 to 14 December 2026) teaches each new feature as steps
 * (`flow`), so people can use it without being shown.
 */

export const RELEASE = {
  title: "What's new: mid-December",
  window: "Everything that changed in the ERP from 11 to 15 December 2026, with the steps to use each new feature.",
}

export const SECTIONS = [
  {
    key: "calendar",
    label: "Calendar & Activities",
    intro: "Repeating Activities, templates, a reminder bar and SOR dates on the Calendar.",
    items: [
      {
        id: "repeat-activity",
        title: "Make an Activity repeat",
        body: "An Activity can now repeat every day, week or month. You file it once, and HR approves all its dates in one go.",
        who: ["Everyone"],
        flow: [
          {
            title: "Start a New Activity",
            text: "Open the + menu at the top and choose New Activity, or pick a free time on the Calendar. Fill in the type, purpose, Venue and people as usual.",
          },
          {
            title: "Choose how it repeats",
            text: "Under Repeat, pick Every day, Every week, Every month on the same day number, or Custom (for example every 2 weeks). For a weekly one, tick the days it falls on.",
          },
          {
            title: "Choose when it stops",
            text: "Under Ends, pick After a number of times or On a date. The form lists every date it will make.",
          },
          {
            title: "Sort out booked dates",
            text: "If the Venue is already taken on a date, that date is marked Booked and names who booked it. Press Skip this date, or choose Another Venue for that date only. Add back brings a skipped date back.",
          },
          {
            title: "Send it",
            text: "HR answers all the dates at once. Once approved, every date shows on the Calendar.",
          },
        ],
      },
      {
        id: "activity-templates",
        title: "Save an Activity as a template",
        body: "Keep an Activity you file often as a template, and fill the form in one click next time.",
        who: ["Everyone"],
        flow: [
          {
            title: "Save it",
            text: "On the New Activity form, or on an Activity you already filed, press Save as template and give it a name.",
          },
          {
            title: "Use it",
            text: "On a New Activity, press Use a template and pick it. The type, purpose, Venue, meeting type and link fill themselves in.",
          },
          {
            title: "Share it (HR)",
            text: "HR and Super Admins can tick Share with everyone. Shared templates show for all staff under Shared with everyone.",
          },
        ],
      },
      {
        id: "activity-banner",
        title: "A reminder bar before your Activity",
        body: "On the day of an approved Activity, a bar at the top of every page tells you when it starts. Close the bar to hide it for that Activity.",
        who: ["Everyone"],
        highlights: [
          {
            title: "Starts in 15 min",
            text: "From 15 minutes before, the bar counts down to the start.",
          },
          {
            title: "Happening now",
            text: "While it runs, the bar says so.",
          },
          {
            title: "Next at a time",
            text: "After one ends, the bar shows your next Activity that day.",
          },
        ],
      },
      {
        id: "sor-dates-calendar",
        title: "SOR dates on the Calendar",
        body: "The Calendar now shows each SOR's Date of Award, Date of PDI and Date of Delivery.",
        who: ["Sales", "Purchasing", "Management"],
        flow: [
          {
            title: "See them",
            text: "Open the Calendar. SOR dates show beside Meetings, Time Off and Overtime.",
          },
          {
            title: "Open the SOR",
            text: "Click an SOR date to open that SOR.",
          },
          {
            title: "Hide them",
            text: "Under Layers, turn SOR dates off. Turn it on again to bring them back.",
          },
        ],
      },
      {
        id: "change-one-date",
        kind: "change",
        title: "Change or cancel one date of a repeating Activity",
        body: "When you edit or cancel a date that belongs to a repeating Activity, you choose how far the change goes.",
        who: ["Everyone"],
        flow: [
          {
            title: "Open the date",
            text: "Click the date on the Calendar, then press Edit or Cancel.",
          },
          {
            title: "Pick how far",
            text: "Choose This meeting only to change just that date, or This and the following to change it and every later date.",
          },
          {
            title: "It stays in its series",
            text: "A date changed on its own is marked as changed, and HR answers it on its own.",
          },
        ],
      },
      {
        id: "calendar-easier",
        kind: "change",
        title: "The Calendar is easier to read",
        body: "Titles stay readable in the Month and Gantt views, and stay inside their day. The day panel gives the title more room and shows the date once. An open entry shows its status at the top, and its buttons stay at the bottom. Try it below: switch between the views and open an entry.",
        who: ["Everyone"],
        sample: "calendar",
      },
    ],
    alsoFixed: [
      {
        text: "After you change one date and then use This and the following, the later dates keep their own days.",
        before: "They could be rebuilt on the wrong days or cancelled.",
      },
      {
        text: "When HR answers a repeating Activity, a date you changed on its own still waits for its own answer.",
        before: "HR's answer also overwrote it.",
      },
      {
        text: "With This and the following, the line above the dates names the series' own day.",
      },
      {
        text: "On New Activity, the Repeat part scrolls as one area and the Every row lines up.",
      },
      {
        text: "My Activities shows a steady status badge, and it sits beside the other panel button. The month name is smaller.",
      },
      {
        text: "Codes and figures on the Calendar use the typewriter-style font; titles use the normal one.",
      },
      {
        text: "On phones, the Calendar's Full screen button is an icon.",
      },
    ],
  },
  {
    key: "memos",
    label: "Memos",
    intro: "Memos are now real documents, and everyone can see who has signed.",
    items: [
      {
        id: "memo-sign",
        title: "Read and sign a Memo",
        body: "When HR posts a Memo for you, a slim bar at the top of the page asks you to read and sign it.",
        who: ["Everyone"],
        flow: [
          {
            title: "Open it",
            text: "Press Read and sign on the bar at the top, or open the Memo from Memos in the menu.",
          },
          {
            title: "Read to the end",
            text: "The Memo opens with its document. Scroll to the end: the Sign button unlocks there.",
          },
          {
            title: "Sign",
            text: "Press Sign. Your saved e-signature is used. If you have none yet, you draw one first. A signed Memo cannot be changed.",
          },
        ],
      },
      {
        id: "memo-documents",
        title: "Post a Memo as a Word or PDF file",
        body: "HR posts a Memo by uploading its document, and checks its pages before posting.",
        who: ["HR"],
        flow: [
          {
            title: "New Memo",
            text: "Open Memos and press New Memo. Write the subject.",
          },
          {
            title: "Add the document",
            text: "Choose one Word (.docx) or PDF file. Its pages show, so you can check them before posting. Press Replace to swap the file.",
          },
          {
            title: "Pick who it is for",
            text: "Under Who is it for, pick Everyone or one or more departments.",
          },
          {
            title: "Post Memo",
            text: "Everyone it is for gets a notification and the Read and sign bar.",
          },
        ],
      },
      {
        id: "memo-signing-list",
        title: "See who has signed",
        body: "Under a Memo's document, a list shows everyone the Memo is for: who signed and when, and who has not signed yet. Everyone can see the list. Only HR and Super Admins see the drawn signatures.",
        who: ["Everyone", "HR"],
      },
      {
        id: "memo-bar",
        kind: "change",
        title: "A quieter bar for Memos to sign",
        body: "The black banner for a pinned Memo is now a slim white bar with a red Read and sign button.",
        who: ["Everyone"],
        highlights: [
          {
            title: "Slim and white",
            text: "It takes less room at the top of the page.",
          },
          {
            title: "Read and sign",
            text: "The red button opens the Memo at its document.",
          },
        ],
      },
    ],
    alsoFixed: [
      {
        text: "A Memo's PDF opens.",
        before: "The link was empty, so the file never opened.",
      },
      {
        text: "Editing a Memo keeps its document.",
        before: "Saving an edit dropped the PDF.",
      },
    ],
  },
  {
    key: "files-chat",
    label: "Files & Chat",
    intro: "A new Files page, files you can reuse in a Chat, and replies that take you to the message they answer.",
    items: [
      {
        id: "files-page",
        title: "The Files page",
        body: "One page lists the files attached in SORs, Purchase Requests, IPAS, Transmittals and Group Tasks. You only see files from records you can open.",
        who: ["Everyone"],
        flow: [
          {
            title: "Open Files",
            text: "In the menu, under Workspace, choose Files.",
          },
          {
            title: "Find a file",
            text: "Type part of its name in Search by file name, or pick a Module to narrow the list.",
          },
          {
            title: "See where it came from",
            text: "Each row shows the Record it is attached to, who put it there and when.",
          },
        ],
      },
      {
        id: "reuse-file",
        title: "Attach a file that is already in the app",
        body: "No need to download a file and upload it again: a Chat can link a file that is already attached somewhere else.",
        who: ["Everyone"],
        flow: [
          {
            title: "Start an attachment",
            text: "In a Chat on an SOR, Purchase Request, IPAS or Transmittal, press Files where you attach a file.",
          },
          {
            title: "Pick the file",
            text: "The files people attached lately show first. Type in Search files to find another one.",
          },
          {
            title: "Send",
            text: "The file is linked to your message, not uploaded again.",
          },
        ],
      },
      {
        id: "reply-quote",
        title: "Jump to the message a reply answers",
        body: "In any chat, tap or click the quote at the top of a reply. The chat scrolls to the original message and highlights it for a moment, loading older messages if it has to. If the original is no longer in the chat, a short note says so.",
        who: ["Everyone"],
      },
    ],
    alsoFixed: [
      {
        text: "On a phone, the Files search box and Module picker sit side by side.",
      },
    ],
  },
  {
    key: "tasks",
    label: "Home & Tasks",
    intro: "A simpler Home, and Group Tasks that point to the records they are about.",
    items: [
      {
        id: "group-task-references",
        title: "Pin records to a Group Task",
        body: "A Group Task made by hand can carry References: links to a Purchase Request, an SOR, an IPAS or a Canvass, pinned at the top of the task.",
        who: ["Group Task managers"],
        flow: [
          {
            title: "Open the Group Task",
            text: "Open a Group Task you made by hand and find References.",
          },
          {
            title: "Add a Reference",
            text: "Press Add a Reference. Pick the Kind of record, then search by Number or title.",
          },
          {
            title: "It is pinned",
            text: "The record shows at the top of the task. Anyone on the task clicks it to open the record.",
          },
        ],
      },
      {
        id: "home-layout",
        kind: "change",
        title: "A simpler Home",
        body: "Home opens with one headline figure and a status bar, then your team, your group tasks and your tasks.",
        who: ["Everyone"],
        highlights: [
          {
            title: "One headline figure",
            text: "The figure that matters most, with a status bar under it.",
          },
          {
            title: "Short team list",
            text: "A long team shows 8 people and a Show all button, instead of a small scroll box.",
          },
          {
            title: "Nothing logged yet?",
            text: "Home shows a short message and a Log a task button instead of a large empty box.",
          },
        ],
      },
      {
        id: "group-task-countdown",
        kind: "change",
        title: "Group Task countdowns change colour",
        body: "A Group Task's countdown warns you before it is late.",
        who: ["Everyone"],
        highlights: [
          {
            title: "Amber",
            text: "Due within a day.",
          },
          {
            title: "Light red",
            text: "Overdue.",
          },
        ],
      },
    ],
    alsoFixed: [
      {
        text: "Log Task opens in the same window as other forms, with Create more and Log Task in its footer.",
      },
      {
        text: "My Tasks has one page counter under the table, with Load older tasks beside it, and keeps its filters on one line on a tablet.",
      },
      {
        text: "Task Templates shows a labelled New Template button on phones.",
      },
      {
        text: "Clickable figures on the dashboard and reports line up with the plain ones.",
      },
    ],
  },
  {
    key: "purchasing",
    label: "Purchasing & S0 Evaluation (Beta)",
    beta: true,
    intro: "Still being built. Draft Landed Cost from day one, every IPAS file in one list, and signed printouts.",
    items: [
      {
        id: "ipas-files",
        title: "Every IPAS file in one list",
        body: "The History of an IPAS lists every file on it in one place: documents, Compliance Requirements, payments, charges and Chat.",
        who: ["Purchasing", "Finance"],
        flow: [
          {
            title: "Open the IPAS",
            text: "Open any IPAS from Purchasing, IPAS.",
          },
          {
            title: "Go to History",
            text: "The Files list there holds every file on the IPAS, whichever part it was added in.",
          },
        ],
      },
      {
        id: "draft-landed-cost",
        kind: "change",
        title: "A Draft Landed Cost before anything is paid",
        body: "An imported IPAS now shows a Draft Landed Cost from the start, and says what keeps it a Draft.",
        who: ["Purchasing", "Finance", "Sales"],
        flow: [
          {
            title: "Before the first payment",
            text: "The goods are converted at the Reference Rate of the day the IPAS was raised. The screen names the rate and the day.",
          },
          {
            title: "Charges not filled in yet",
            text: "A charge with no amount counts as zero. The Draft names it, and each Charge or Freight asked for but not paid yet.",
          },
          {
            title: "Other currencies",
            text: "A Charge or Freight asked for in a currency other than pesos or the P0's currency counts at that day's Reference Rate, instead of being left out.",
          },
          {
            title: "Final",
            text: "Landed Cost turns Final once every charge has an amount and is paid.",
          },
        ],
      },
      {
        id: "signed-printouts",
        kind: "change",
        title: "Printouts carry the signatures",
        body: "Printed forms now look the same and carry the signers' signatures.",
        who: ["Everyone"],
        highlights: [
          {
            title: "Signatures for everyone",
            text: "Anyone who can open a Transmittal, Canvass, S0 Evaluation, TSR or HR form prints it with the signers' signatures.",
          },
          {
            title: "Same top and bottom",
            text: "Every printed form has the same header and footer, with the form code and Page 1 of 2 on each sheet.",
          },
        ],
      },
      {
        id: "s0-other-costs",
        kind: "change",
        title: "A new S0 Evaluation starts its Other costs for you",
        body: "The five usual Other costs start at the cost guide's middle value, so the evaluation is not blank.",
        who: ["Sales", "Purchasing"],
        highlights: [
          {
            title: "Filled in",
            text: "Each of the five usual Other costs starts at the middle of the cost guide.",
          },
          {
            title: "Still yours",
            text: "Change any of them as you need.",
          },
        ],
      },
    ],
    alsoFixed: [
      {
        text: "The IPAS Landed cost table lists open For Payment requests in grey, under the totals.",
      },
      {
        text: "Only the person themselves can become a Canvass's Canvasser.",
        before: "Anyone who could edit a Canvass could name someone else.",
      },
      {
        text: "In a Purchase Request, Members and Chat open in a drawer on the right, and the item list stacks its rows when the window is narrow.",
      },
      {
        text: "On a phone, a Purchase Request's detail pills wrap, each requested item shows its status under its name, and IPAS payments show as a short list.",
      },
      {
        text: "On a tablet, IPAS shows the Odoo P0 under the supplier and the payment status under the status.",
      },
      {
        text: "Canvasses and IPAS keep their search and filters in one row on a laptop.",
      },
      {
        text: "The main button at the top of Purchase Requests, IPAS, Transmittals, OPEX and S0 Evaluation is the normal size.",
      },
      {
        text: "On phones, the Purchasing Dashboard's stage totals sit in two even columns.",
      },
      {
        text: "On a phone, S0 Evaluation shows each Other cost's range under it, and its step cards wrap their text. The S0 Evaluation list fits a smaller laptop.",
      },
      {
        text: "On OPEX, the search box fits a small tablet.",
      },
    ],
  },
  {
    key: "sors",
    label: "SORs",
    intro: "Stage colours, files on conditions, and the next move in view.",
    items: [
      {
        id: "stage-colours",
        kind: "change",
        title: "Stage colours and condition files",
        body: "The SOR window shows the flow's colours and opens condition files in one click.",
        who: ["Sales", "Deal Team"],
        highlights: [
          {
            title: "Coloured stages",
            text: "The stage picker on an SOR shows each Stage in the colour set in the Flow Canvas.",
          },
          {
            title: "Files on conditions",
            text: "A file attached to a condition on the current Stage opens straight from Now and the History tab.",
          },
        ],
      },
      {
        id: "your-move",
        kind: "change",
        title: "Your next move stays in view",
        body: "The SOR page shows what is next without an extra click.",
        who: ["Sales", "Deal Team"],
        highlights: [
          {
            title: "On a laptop",
            text: "The Your move card shows on the record page, not behind a button.",
          },
          {
            title: "On a tablet",
            text: "The record button says what is next, for example Next move · Waiting for an approver.",
          },
        ],
      },
    ],
    alsoFixed: [
      {
        text: "The commission pool shows a short note instead of an empty chart when there are no SORs or departments yet.",
      },
      {
        text: "On the SOR Board, the Sales Flow picker and card size switch sit in the filter row, and the message when every SOR is selected is plain text.",
      },
      {
        text: "The Archived and Deleted views keep the search box where the List has it, show page numbers, and fit a tablet.",
      },
      {
        text: "On a tablet, the SOR summary figures share one row.",
      },
      {
        text: "On phones, the SOR window title gets the full width, the expected value is not cut off, and window crumbs show only their last part.",
      },
      {
        text: "On a phone, the Notes drawer has its own Close button at the top.",
      },
      {
        text: "The Technical sheet and its Verdict and compliance columns fit a small laptop.",
      },
    ],
  },
  {
    key: "time-off",
    label: "Time Off & HR",
    intro: "Offset and Overtime approvals, the Document Center and HR Management.",
    items: [
      {
        id: "offset-over-request",
        kind: "change",
        title: "Approve more Offset hours than asked",
        body: "HR decides the Offset figure. An 8-hour request can be approved for 10 hours. The only limit is the employee's Offset balance.",
        who: ["HR", "Approvers"],
        flow: [
          {
            title: "Open the request",
            text: "Go to Approvals, Time Off & Overtime, and open the Offset.",
          },
          {
            title: "Type the Approved hours",
            text: "It can be more than was asked, up to the employee's Offset balance.",
          },
          {
            title: "Approve",
            text: "Those hours leave the balance, split across the days. The Calendar shows the approved hours, as it does for Overtime.",
          },
        ],
      },
      {
        id: "overtime-over-request",
        kind: "change",
        title: "Approve more Overtime hours than asked",
        body: "HR decides the Overtime figure too. A 4-hour request can be approved for 6 hours, or for fewer than asked.",
        who: ["HR", "Approvers"],
        flow: [
          {
            title: "Open the request",
            text: "Go to Approvals, Time Off & Overtime, and open the Overtime.",
          },
          {
            title: "Choose how the hours are credited",
            text: "Under Hours are, pick Credit as Offset or Pay as overtime.",
          },
          {
            title: "Type the Approved hours",
            text: "It can be more or less than was asked.",
          },
          {
            title: "Approve",
            text: "As Offset, all the approved hours go to the employee's Offset balance. Paid, the balance does not change. Undo takes back exactly what was added.",
          },
        ],
      },
      {
        id: "document-center",
        kind: "change",
        title: "Document Center in two columns",
        body: "On a laptop, the Document Center keeps the preview in view while you choose.",
        who: ["HR"],
        highlights: [
          {
            title: "Left",
            text: "Choose the documents and put them in order.",
          },
          {
            title: "Right",
            text: "The preview stays in view as you go.",
          },
        ],
      },
    ],
    alsoFixed: [
      {
        text: "HR Management: the Categories tab has its search where Employees has it, Add and Edit Employee and the Bulk forms open in the standard window, and on a tablet each employee's department shows under their role.",
      },
      {
        text: "Copy ID lines up under the name, and Profile shows the whole system ID.",
      },
      {
        text: "Avatar initials skip notes in brackets, so Ayla (local) shows A.",
      },
      {
        text: "Your Profile cards match the rest of the app, and on a phone the save bar no longer covers the last field.",
      },
      {
        text: "My Requests headings and the Profile figure boxes match the rest of the app.",
      },
    ],
  },
  {
    key: "everywhere",
    label: "Everywhere",
    intro: "Red main buttons, and screens that fit phones, tablets and small laptops.",
    items: [
      {
        id: "red-buttons",
        kind: "change",
        title: "Main buttons are red",
        body: "The main button on every screen is now red instead of black. Only the look changed: each button does what it did before.",
        who: ["Everyone"],
        highlights: [
          {
            title: "Every screen",
            text: "The button that does the main job of a screen is red.",
          },
          {
            title: "Sign in too",
            text: "Sign in and Save Password use the same red button.",
          },
        ],
      },
      {
        id: "fits-every-screen",
        kind: "change",
        title: "Screens fit phones, tablets and small laptops",
        body: "About 270 layout fixes, so nothing is cut off, squeezed or runs off the edge.",
        who: ["Everyone"],
        highlights: [
          {
            title: "Phones",
            text: "Windows fit the screen, the section menu that replaces tabs fills the width, and a long title ends with … instead of a cut word.",
          },
          {
            title: "Tablets",
            text: "Wide lists keep the State column in view, filter bars stay on one line, and tables no longer cut off their last column.",
          },
          {
            title: "Laptops",
            text: "Settings lists its sections in groups down the left, wide sheets fit without scrolling sideways, and boxes and buttons side by side are the same height.",
          },
        ],
      },
    ],
    alsoFixed: [
      {
        text: "Every Approval Center list has its own title, kept on screen while it loads, and the same filter bar as the rest of the app.",
      },
      {
        text: "An empty approval list names what it waits for in the singular, such as No Activity waiting.",
      },
      {
        text: "The page-not-found and no-access screens look like the rest of the app, with a Back to dashboard button.",
      },
      {
        text: "The notifications panel has a shorter header and shorter filter names.",
      },
      {
        text: "Release Notes text is the normal size.",
      },
      {
        text: "Empty Retail lists are no longer drawn as boxes.",
      },
      {
        text: "On phones, labels on cards share one column. On a tablet, toolbars stretch their last control to fill the row.",
      },
      {
        text: "The SOR Register's loading screen matches the rest of the app, and on a phone a costing record's title gets the full width.",
      },
    ],
  },
  {
    key: "admins",
    label: "For admins",
    intro: "Usage numbers, Stage notices and a tidier Settings.",
    items: [
      {
        id: "usage-tab",
        title: "See how the app is used",
        body: "Super Admins have a Usage tab in the Activity Log. It counts only which pages are opened, never what anyone types.",
        who: ["Super Admin"],
        flow: [
          {
            title: "Open Usage",
            text: "Open Activity Log in the menu, then the Usage tab. Pick the date range at the top.",
          },
          {
            title: "Read the headline",
            text: "Active people, the share of staff who opened the app, daily and weekly averages, and who was Not active, each compared with the 30 days before.",
          },
          {
            title: "Read the charts",
            text: "Active people per day, Most used pages, Busiest days of the week, Use by department and How often people came.",
          },
          {
            title: "Need the figures?",
            text: "Press Show table under a chart to see its numbers.",
          },
        ],
      },
      {
        id: "stage-notices",
        title: "Tell people when an SOR reaches a Stage",
        body: "A Stage in the Flow Canvas can list who gets told when an SOR reaches it.",
        who: ["Super Admin"],
        flow: [
          {
            title: "Open the Stage",
            text: "In Flow Canvas, open a Stage's settings.",
          },
          {
            title: "Add people",
            text: "Press Add people and pick who should be told. Tick The SOR's Purchasing people to include them.",
          },
          {
            title: "Purchasing on Award",
            text: "Purchasing is still told when an SOR is Awarded, as before.",
          },
        ],
      },
      {
        id: "settings-grouped",
        kind: "change",
        title: "Settings grouped down the left",
        body: "On a laptop, Settings lists its sections in groups down the left side.",
        who: ["Super Admin"],
        highlights: [
          {
            title: "Groups on the left",
            text: "Find a section by its group instead of a long row of tabs.",
          },
          {
            title: "One card per setting",
            text: "Each Purchasing setting is its own card, and rows line up with their descriptions on every screen size.",
          },
        ],
      },
    ],
    alsoFixed: [
      {
        text: "Lead sources show as a simple list with an on and off switch.",
      },
      {
        text: "Bug Reports switches between Open, Resolved and All with pills that show a count.",
      },
      {
        text: "The Flow Canvas top bar wraps neatly, and its lock warnings sit inside the bar instead of covering the canvas.",
      },
      {
        text: "Changing the Notice of Award Stage is saved in one step.",
      },
      {
        text: "The Commission Formula settings sit in one centered column, and Employee Groups show their labels above the boxes.",
      },
      {
        text: "On a phone, the Purchasing lists in Settings have shorter rows.",
      },
      {
        text: "The Usage numbers keep the pages opened just before a tab is closed.",
        before: "Pages opened right before closing the tab could be lost.",
      },
      {
        text: "Only people who can open a Group Task can add or remove its References.",
      },
    ],
  },
]
