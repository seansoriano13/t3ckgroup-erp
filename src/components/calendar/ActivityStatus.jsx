import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Pencil, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import WarningLine from '@/components/ui/WarningLine';
import { refreshActivityQueries } from '@/hooks/activityQueries';
import { formatManilaDateTime } from '@/lib/manilaDate.js';
import { meetingRequestService } from '@/services/meetingRequestService';
import { STATUS_WORDS_KEY, useStatusWords } from './activityStatusWords';
import {
  STATUS_MAX,
  STATUS_NOTE_MAX,
  approvalWordClash,
  approvalWordMessage,
  cleanStatus,
  isNewWord,
  suggestWords,
  toldText,
} from '@/utils/activityStatus';

/**
 * An Activity's Status (CONTEXT.md, Status): how it went, in the team's own words. A pill beside the Approval's
 * badge; whoever may set it clicks the pill to open the box under it. The words used before are offered to
 * everyone, most used first, so nobody types "Delivered" twice.
 */

const PILL = 'h-5 max-w-[min(12rem,100%)] rounded-full px-2 text-[11px]';

/** The pill: the Status, or "+ Status" for someone who may set it. A reader who may not set it sees it plain. */
export function StatusPill({ status, note, editable, open = false, onToggle, label }) {
  if (!status && !editable) return null;
  const title = note ? `${status} · ${note}` : status;
  if (!editable) {
    return (
      <span
        title={title}
        className={cn(PILL, 'inline-flex items-center truncate border border-sky-7 bg-sky-2 font-semibold leading-[18px] text-sky-12')}
        data-testid="activity-status-pill"
      >
        {status}
      </span>
    );
  }
  if (!status) {
    return (
      <Button
        type="button"
        variant="outline"
        size="xs"
        aria-expanded={open}
        aria-label={label ? `Set the Status, ${label}` : 'Set the Status'}
        onClick={onToggle}
        className={cn(PILL, 'border-dashed font-medium text-muted-foreground')}
      >
        <Plus aria-hidden />
        Status
      </Button>
    );
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      aria-expanded={open}
      aria-label={`Status: ${status}. Change it${label ? `, ${label}` : ''}`}
      title={title}
      onClick={onToggle}
      className={cn(PILL, 'border-sky-7 bg-sky-2 font-semibold text-sky-12 hover:bg-sky-3 hover:text-sky-12')}
      data-testid="activity-status-pill"
    >
      <span className="truncate">{status}</span>
      <Pencil aria-hidden className="size-2.5 opacity-60" />
    </Button>
  );
}

/** The small pill before an Activity's title on the Calendar. Read-only: the entry opens to change it. */
export function StatusTag({ status, className }) {
  if (!status) return null;
  return (
    <span
      title={`Status: ${status}`}
      className={cn('shrink-0 truncate rounded-full border border-sky-7 bg-sky-2 px-1.5 text-[10px] font-bold leading-[14px] text-sky-12', className)}
      data-testid="activity-status-tag"
    >
      {status}
    </span>
  );
}

/** The box: type or pick a word, an optional note, Save; Clear status takes it off. */
export function StatusEditor({ requestId, status, note, onDone }) {
  const queryClient = useQueryClient();
  const words = useStatusWords();
  const [text, setText] = useState(status ?? '');
  const [noteText, setNoteText] = useState(note ?? '');
  const clash = approvalWordClash(text);
  const typed = cleanStatus(text);
  const shown = suggestWords(words.data, text);
  const fresh = isNewWord(words.data, text);

  const save = useMutation({
    mutationFn: ({ value, withNote }) => meetingRequestService.setStatus(requestId, value, withNote),
    onSuccess: (result, { value }) => {
      if (result?.changed) toast.success(value ? toldText(result.told) : 'Status cleared.');
      queryClient.invalidateQueries({ queryKey: STATUS_WORDS_KEY });
      queryClient.invalidateQueries({ queryKey: ['activity-status-history', requestId] });
      refreshActivityQueries(queryClient);
      onDone?.();
    },
    onError: (err) => toast.error(err.message),
  });

  const submit = (value = text) => {
    const word = cleanStatus(value);
    if (!word || approvalWordClash(word) || save.isPending) return;
    save.mutate({ value: word, withNote: noteText.trim() || null });
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5" data-testid="activity-status-editor">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          aria-label="Status"
          placeholder="Type a status, like Delivered"
          value={text}
          maxLength={STATUS_MAX}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') {
              e.stopPropagation();
              onDone?.();
            }
          }}
          containerClassName="flex-1"
          className="h-8 text-sm"
        />
        <Button type="button" size="sm" disabled={!typed || Boolean(clash) || save.isPending} onClick={() => submit()}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>
      {clash ? (
        <WarningLine>{approvalWordMessage(clash)}</WarningLine>
      ) : (
        (shown.length > 0 || fresh) && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Used before">
            {shown.map((word) => (
              <Button
                key={word}
                type="button"
                variant="outline"
                size="xs"
                disabled={save.isPending}
                onClick={() => submit(word)}
                className="rounded-full font-medium"
              >
                {word}
              </Button>
            ))}
            {fresh && <span className="px-1 text-xs text-muted-foreground">New: offered to everyone after you save it.</span>}
          </div>
        )
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Note"
          placeholder="Note, optional: DR 1234, received at BM"
          value={noteText}
          maxLength={STATUS_NOTE_MAX}
          onChange={(e) => setNoteText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          containerClassName="min-w-40 flex-1"
          className="h-7 text-xs"
        />
        {status && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={save.isPending}
            onClick={() => save.mutate({ value: '', withNote: null })}
            className="text-muted-foreground"
          >
            Clear status
          </Button>
        )}
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Close" onClick={() => onDone?.()}>
          <X aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** One line of the Status history: who changed it, when, and from what. */
function historyLine(event) {
  const change = event.changed_fields?.activity_status;
  const who = event.actor?.name ?? 'The system';
  const when = formatManilaDateTime(event.created_at);
  if (event.action === 'STATUS_CLEARED') return `${who} cleared “${change?.from ?? ''}” · ${when}`;
  if (!change) return `${who} changed the note · ${when}`;
  return `${who} set “${change.to}”${change.from ? ` (was “${change.from}”)` : ''} · ${when}`;
}

/** The Status row of the Calendar panel: the pill, its box, and the history the Activity keeps. */
export function ActivityStatusField({ requestId, status, note, by, at, editable }) {
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: ['activity-status-history', requestId],
    queryFn: () => meetingRequestService.statusHistory(requestId),
    enabled: Boolean(requestId && (status || open)),
  });
  // The newest line is the Status shown beside the pill; the rest is what it was before.
  const earlier = status ? (history.data ?? []).slice(1) : history.data ?? [];
  return (
    <div className="flex flex-col gap-1.5" data-testid="activity-status-field">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusPill status={status} note={note} editable={editable} open={open} onToggle={() => setOpen((v) => !v)} />
        {status && (by?.name || at) && (
          <span className="text-xs text-muted-foreground">
            {[by?.name, at && formatManilaDateTime(at)].filter(Boolean).join(' · ')}
          </span>
        )}
        {!status && !editable && <span className="text-muted-foreground">None</span>}
      </div>
      {status && note && <p className="break-words text-xs">{note}</p>}
      {open && <StatusEditor requestId={requestId} status={status} note={note} onDone={() => setOpen(false)} />}
      {earlier.length > 0 && (
        <ul className="space-y-0.5 text-xs text-muted-foreground" aria-label="Earlier statuses">
          {earlier.map((event) => (
            <li key={event.id} className="break-words">
              {historyLine(event)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
