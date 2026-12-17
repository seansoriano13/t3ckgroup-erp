/**
 * The Dashboard headline's chart: one bar split by task status, with a small
 * legend under it. `segments` are `{ label, value, className }`; a zero is left
 * out of the bar but kept in the legend, so the colours never change meaning.
 */
export default function TaskStatusBar({ segments, label = "Tasks by status" }) {
  const total = segments.reduce((sum, s) => sum + (s.value || 0), 0);
  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <figcaption className="text-xs text-muted-foreground">
        {label} · {total} {total === 1 ? "task" : "tasks"}
      </figcaption>
      <div role="img" aria-label={segments.map((s) => `${s.label}: ${s.value || 0}`).join(", ")} className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
        {total > 0 &&
          segments
            .filter((s) => s.value > 0)
            .map((s) => <div key={s.label} className={s.className} style={{ width: `${(s.value / total) * 100}%` }} />)}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span aria-hidden className={`size-2 rounded-full ${s.className}`} />
            {s.label} <span className="tabular-nums text-foreground">{s.value || 0}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
