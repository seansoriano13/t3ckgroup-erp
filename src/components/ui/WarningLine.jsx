/**
 * One short amber warning line under a field or in a row ("Long overtime: 14
 * hrs. Check the times."). Amber text uses step 12, since step 11 falls short
 * of 4.5:1 at small sizes (DESIGN.md, Chips and badges).
 */
export default function WarningLine({ children, className = "" }) {
  if (!children) return null;
  return <p className={`text-xs font-semibold text-amber-12 ${className}`.trim()}>{children}</p>;
}
