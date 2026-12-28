// The Sales Target Deduction (#1911) as its screens say it. Pure: the database works out every figure.

/** The deduction table for its form (bandRows, BandsEditor). Nothing is taken off from 100% on. */
export const DEDUCTION_TABLE = {
  top: 99,
  unit: "%",
  field: "take",
  lowestTyped: true,
  problems: { from: "Each row starts at a whole percent from 1 to 99.", value: "Type what each row takes off, from 0 to 100 percent." },
  words: { from: "first percent", value: "percent taken off", verb: "takes off", above: "100% and above: nothing is taken off." },
};

/** What the result of a target year does to Sales shares, and when. */
export function deductionLine({ result, take, isOver, releaseYear }) {
  const release = `the May ${releaseYear} release`;
  if (result == null) return `No target is typed yet. ${release[0].toUpperCase()}${release.slice(1)} needs it.`;
  if (take == null) return `Below 100%, Sales shares on ${release} are lowered. By how much is not typed yet.`;
  if (take === 0) return result >= 100 ? `The target is reached, so nothing is taken off ${release}.` : `At this result nothing is taken off ${release}.`;
  return `${isOver ? "This" : "If it stays here, this"} takes ${take}% off every Sales share on ${release}.`;
}
