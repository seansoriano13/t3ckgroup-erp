import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { countResult, countsWholeThings, isCount } from "@/utils/transmittals";

/**
 * One line's blind count (#2010). While the line is still to be counted, the box stands where the expected
 * number would be; the database doesn't send that number. Once the count is final it says what was counted,
 * what was expected and the difference. Nothing for a line nobody counted.
 */
export default function CountCell({ line, value = "", onChange, onSave, busy = false }) {
  if (!line.quantityHidden) {
    const result = countResult(line);
    return result ? <p className="text-[13px] text-foreground">{result}</p> : null;
  }
  const again = line.counts?.length === 1;
  const whole = countsWholeThings(line.unit);
  return (
    <form
      className="space-y-2"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (isCount(value)) onSave();
      }}
    >
      <p className="text-[13px] font-semibold text-foreground">Type your count to see it</p>
      {again && (
        <p role="status" className="text-[13px] text-amber-11">
          Your count is different. Please count again.
        </p>
      )}
      <div className="flex items-center gap-2">
        <Input
          inputMode={whole ? "numeric" : "decimal"}
          autoComplete="off"
          containerClassName="w-32 shrink-0"
          aria-label={`Your count, line ${line.position}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        {line.unit && <span className="text-[13px] text-muted-foreground">{line.unit}</span>}
        <Button type="submit" variant="outline" className="h-10" disabled={busy || !isCount(value)}>
          Save count
        </Button>
      </div>
    </form>
  );
}
