import { Button } from '@/components/ui/button';

/** One of the two answers: a title and what it does, picked like a radio button. */
function Choice({ checked, disabled, title, children, onPick, testId }) {
  return (
    <Button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      variant={checked ? 'default' : 'outline'}
      onClick={onPick}
      data-testid={testId}
      className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-3 py-2.5 text-left"
    >
      <span className="text-sm font-semibold">{title}</span>
      <span className={`text-xs font-normal ${checked ? 'opacity-80' : 'text-muted-foreground'}`}>{children}</span>
    </Button>
  );
}

/**
 * "This meeting only" or "This and the following" (#1602) for Change and Cancel on a date of a series.
 * `verb` is 'change' or 'cancel'; `dateText` names the date; `laterCount` is how many later dates it would reach;
 * `overwriteCount` how many of them were changed on their own (a change overwrites them, and says so here);
 * `followingOff` is the reason the second answer is closed (the date has started), or ''.
 */
export default function SeriesScopeChoice({ value, onChange, verb = 'change', dateText, laterCount = 0, overwriteCount = 0, followingOff = '' }) {
  const cancel = verb === 'cancel';
  const later = laterCount === 1 ? '1 later date' : `${laterCount} later dates`;
  const cancelText = laterCount === 0 ? `${dateText} is the last date. It is cancelled.` : `${dateText} and ${later} are cancelled. Earlier dates stay.`;
  const changeText = `${laterCount === 0 ? dateText : `${dateText} and ${later}`} change. Earlier dates stay as they are. You can also change how it repeats.`;
  return (
    <div role="radiogroup" aria-label={cancel ? 'Cancel which dates' : 'Change which dates'} className="flex flex-col gap-2" data-testid="series-scope">
      <Choice checked={value === 'one'} onPick={() => onChange('one')} title="This meeting only" testId="scope-one">
        {cancel ? `Only ${dateText} is cancelled. The rest of the series stays.` : `Only ${dateText} changes. It stays in the series, marked as changed.`}
      </Choice>
      <Choice checked={value === 'following'} disabled={Boolean(followingOff)} onPick={() => onChange('following')} title="This and the following" testId="scope-following">
        {followingOff || (cancel ? cancelText : changeText)}
      </Choice>
      {!cancel && !followingOff && overwriteCount > 0 && value === 'following' && (
        <p className="rounded-md bg-muted/60 px-3 py-2 text-xs" data-testid="scope-overwrite-warning">
          {overwriteCount} later {overwriteCount === 1 ? 'date was' : 'dates were'} changed on {overwriteCount === 1 ? 'its' : 'their'} own. Saving overwrites {overwriteCount === 1 ? 'it' : 'them'}.
        </p>
      )}
    </div>
  );
}
