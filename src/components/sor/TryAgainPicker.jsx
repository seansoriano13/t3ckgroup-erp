import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { TRY_AGAIN_CHOICES, formatTryAgain, tomorrow, tryAgainDay } from "../../utils/tryAgain";

/**
 * "When should we try again?" (#1985): 3 months, 6 months, next year, a day, or
 * Don't ask (left out with `allowNone={false}`, where a day has to be chosen).
 */
export default function TryAgainPicker({ choice, day, onChange, allowNone = true, label = "When should we try again?" }) {
  const picked = tryAgainDay(choice, day);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-label font-bold uppercase tracking-widest text-muted-foreground">{label}</p>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {TRY_AGAIN_CHOICES.filter((c) => allowNone || c.key !== "none").map((c) => (
          <Button
            key={c.key}
            type="button"
            size="sm"
            role="radio"
            aria-checked={choice === c.key}
            variant="outline"
            onClick={() => onChange(c.key, day)}
            className={cn(choice === c.key && "border-foreground bg-muted")}
          >
            {c.label}
          </Button>
        ))}
      </div>
      {choice === "day" && (
        <Input type="date" aria-label="Day to try again" min={tomorrow()} value={day} onChange={(e) => onChange("day", e.target.value)} />
      )}
      {picked && <p className="text-xs text-muted-foreground">Comes back on {formatTryAgain(picked)}.</p>}
    </div>
  );
}
