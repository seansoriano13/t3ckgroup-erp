import { formatPHP } from "../../../../constants/sor";
import { formatContractDate, formatPercent, releaseName } from "../commissionView";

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

/**
 * What a decided case did to the commission (#1910): one line everyone who reads the case gets, and one per person
 * whose amount this viewer may see (`outcome.people`, absent for HR).
 */
export function outcomeLines(data, viewerId) {
  const main = partOutcome(data, viewerId);
  const { warranty } = data.outcome;
  if (!warranty) return main;
  // The part kept back for the warranty is paid on releases of its own (#1912), one for each line and one for what is on none yet (#2028).
  const later = (outcome) => {
    const { text, lines } = partOutcome({ ...data, outcome }, viewerId);
    if (outcome.state === "paid_outside") return { text: "No amount: it was paid outside the app.", lines };
    if (outcome.state !== "not_on_release" || !(outcome.percent > 0)) return { text, lines };
    return { text: `It takes ${formatPercent(outcome.percent)} off ${warranty.length > 1 ? "the rest of the retention" : "the retention"} too, once it is on a release.`, lines };
  };
  return { ...main, warranty: warranty.map(later) };
}

function partOutcome(data, viewerId) {
  const { state, startsOn, percent, release, people, earlierCycle } = data.outcome;
  const rate = `${levelLabel(data.decision.level)} rate of ${data.department}`;
  const named = data.people[0].employee;
  const share = data.wholeDepartment ? `every ${data.department} share` : named.id === viewerId ? "your share" : `the share of ${named.name}`;
  const who = (p) => (p.employee.id === viewerId ? "You" : p.employee.name);
  const them = data.wholeDepartment ? "each person" : named.id === viewerId ? "you" : "them";
  // The SOR's own release is for a cycle from before cuts start, so it takes nothing (#1898).
  const noCuts = earlierCycle && `its Commission Cycle started before ${formatContractDate(startsOn)}, the day cuts start`;

  if (state === "before_start") return { text: `No amount: it happened before ${formatContractDate(startsOn)}, the day cuts start.`, lines: [] };
  if (state === "paid_outside") return { text: "No amount: this SOR was paid outside the app.", lines: [] };
  if (state === "before_cycle") return { text: `Nothing is taken on the ${releaseName(release)} release: ${noCuts}. The cut comes from the next release with cuts that pays ${them}. Without one, nothing is taken.`, lines: [] };
  if (state === "no_rate") return { text: `No amount yet: the ${rate} is not typed. A Super Admin types it on the Formula tab.`, lines: [] };
  if (state === "after_payment") {
    const paid = `This SOR was already paid on the ${releaseName(release)} release`;
    if (people?.length === 0) return { text: `${paid}, which paid ${data.wholeDepartment ? "this department" : named.id === viewerId ? "you" : "them"} nothing for it. Nothing is taken.`, lines: [] };
    if (percent === 0 && !people?.some((p) => p.release)) return { text: `No amount: the ${rate} is 0%.`, lines: [] };
    return {
      text: `${paid}${noCuts ? `, which takes no cuts: ${noCuts}` : ""}. The cut comes from the next release ${noCuts ? "with cuts " : ""}that pays ${them}. Without one, nothing is taken.`,
      lines: (people ?? []).map((p) => {
        if (!p.release) return `${who(p)}: ${p.amount == null ? "not known yet" : `${formatPHP(p.amount)} to be taken`}`;
        const dropped = p.amount - p.taken;
        return `${who(p)}: ${formatPHP(p.taken)} taken from the ${releaseName(p.release)} release${dropped > 0 ? `. There was no more to take, so the other ${formatPHP(dropped)} is dropped` : ""}`;
      }),
    };
  }
  if (percent === 0) return { text: `No amount: the ${rate} is 0%.`, lines: [] };
  if (state === "not_on_release") return { text: `It takes ${formatPercent(percent)} off ${share} on this SOR once the SOR is on a release.`, lines: [] };
  const draft = release.status === "draft";
  if (people?.length === 0) return { text: `No amount: ${data.wholeDepartment ? "nobody has" : named.id === viewerId ? "you have" : `${named.name} has`} no share in ${data.department} on this SOR.`, lines: [] };
  return {
    text: `It ${draft ? "takes" : "took"} ${formatPercent(percent)} off ${share} on this SOR, on the ${releaseName(release)} release.${draft ? " It is fixed when that release is approved." : ""}`,
    lines: (people ?? []).map((p) => `${who(p)}: ${formatPHP(p.amount)} less`),
  };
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
