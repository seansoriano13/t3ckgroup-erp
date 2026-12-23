import { formatContractDate } from "../commissionView";

// The words a Negligence Case is shown with. Neutral to the person it is about: a case is a claim until decided.

export const LEVELS = [
  { value: "minor", label: "Minor" },
  { value: "moderate", label: "Moderate" },
  { value: "major", label: "Major" },
  { value: "critical", label: "Critical" },
];
export const levelLabel = (level) => LEVELS.find((l) => l.value === level)?.label ?? "";

const STATUS = {
  answering: { label: "Waiting for an answer", theme: "amber" },
  deciding: { label: "Waiting for a decision", theme: "amber" },
  confirming: { label: "Waiting for a second decision", theme: "amber" },
  decided: { theme: "blue" },
  dismissed: { label: "Dismissed", theme: "gray" },
  withdrawn: { label: "Withdrawn", theme: "gray" },
};
/** The one badge of a case. A decided one says its level. */
export const caseBadge = (status, level) => (status === "decided" ? { ...STATUS.decided, label: `Decided: ${levelLabel(level)}` } : STATUS[status]);

/** Who the case is about: one person, or a whole department. */
export const caseAbout = ({ wholeDepartment, department, people }, name = (p) => p.name) => (wholeDepartment ? `everyone in ${department}` : name(people[0]));

const names = (people) => people.map((p) => p.employee.name).join(", ");
const daysLeft = (days) => (days === 0 ? "Today is the last day." : days === 1 ? "1 day left." : `${days} days left.`);

/** What happens next, in one line. `missing` when a Super Admin has to set someone first. */
export function nextLine(data) {
  const until = formatContractDate(data.answerUntil);
  switch (data.status) {
    case "answering":
      return data.canAnswer
        ? { text: `Give your side by ${until}. ${daysLeft(data.daysLeft)}` }
        : { text: `${names(data.people.filter((p) => !p.answeredAt))} can answer until ${until}. ${daysLeft(data.daysLeft)}` };
    case "deciding":
    case "confirming":
      if (!data.asked) return { text: "Nobody is set to decide this. A Super Admin sets both Commission Final Approvers in Settings > Approvers.", missing: true };
      return { text: data.canDecide ? "It waits for your decision." : `Waiting for ${data.asked.name} to ${data.status === "confirming" ? "agree or send it back" : "decide"}.` };
    case "decided":
      return { text: `Decided as ${levelLabel(data.decision.level)}.` };
    case "dismissed":
      return { text: "Dismissed. It stays on record and changes nothing." };
    default:
      return { text: "Withdrawn by the person who filed it. It changes nothing." };
  }
}

const asLevel = (level) => (level ? `decided: ${levelLabel(level)}` : "dismissed it");
/** What one history line says after the person's name. */
export const HISTORY = {
  filed: (d) => `filed the case as ${levelLabel(d.level)}`,
  reminded: () => "sent a reminder to answer",
  answered: () => "answered",
  time_over: () => "closed the time to answer",
  decided: (d) => (d.final || !d.level ? asLevel(d.level) : `${asLevel(d.level)}, waiting for the second decision`),
  agreed: (d) => (d.level ? `agreed: ${levelLabel(d.level)}` : "agreed to dismiss it"),
  sent_back: () => "sent the decision back",
  withdrawn: () => "withdrew the case",
};
