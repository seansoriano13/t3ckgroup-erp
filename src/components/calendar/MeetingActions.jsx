import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useAuth } from '@/context/AuthContext';
import { meetingRequestService } from '@/services/meetingRequestService';
import { refreshActivityQueries } from '@/hooks/activityQueries';
import { getPermissionContext } from '@/utils/permissions';
import { manilaDate } from '@/lib/manilaDate.js';
import { changedOnOwn, followingAllowed, liveFollowing } from '@/utils/seriesScope.js';
import MeetingRequestDialog from './MeetingRequestDialog';
import SeriesScopeChoice from './SeriesScopeChoice.jsx';
import { formatDayLabel } from './activityDays.js';
import { meetingActions } from './meetingActions.js';

/**
 * Edit, Send again and Cancel for one Activity (#628). Each button shows only when allowed.
 * `request` is { id, status, startsAt, applicantId, hasVenue }; `onDone` runs after any action succeeds. `size` is the
 * buttons' size: small in a list row, the standard size in the detail panel's footer.
 * `hasVenue` is true only for an Activity that holds a Venue, so the cancel question names a Venue only then.
 * `inSeries` (#1592) marks a date of a repeating series. Edit and Cancel then ask "This meeting only" or "This and
 * the following" (#1602); a date that has started offers only the first. Send again opens the form, applies the
 * fixes to every returned date and sends the whole series again, as one database call.
 */
export default function MeetingActions({ request, onDone, allowHr = true, size = 'sm' }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const ctx = getPermissionContext(user);
  const allowed = meetingActions({ ...request, viewerId: user?.id, isHr: allowHr && (ctx.isHr || ctx.isSuperAdmin) });
  const [form, setForm] = useState(null); // { mode: 'edit' | 'resend', scope: 'one' | 'following' }
  const [choosing, setChoosing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [scope, setScope] = useState('one');
  const [reason, setReason] = useState('');

  const inSeries = Boolean(request.inSeries);
  const canFollow = followingAllowed(request.startsAt);
  const followingOff = canFollow ? '' : 'This date has passed, so only this meeting can change.';

  const { data: full } = useQuery({
    queryKey: ['meeting-requests', 'one', request.id],
    queryFn: () => meetingRequestService.getRequest(request.id),
    enabled: Boolean(form),
  });
  // The dates of the series: how many later ones a choice reaches, and which were changed on their own.
  // Send again reads them too: its form lists the returned dates that are booked at a new time or Venue.
  const needsRows = inSeries && (form?.scope === 'following' || form?.mode === 'resend');
  const { data: seriesDates } = useQuery({
    queryKey: ['meeting-requests', 'series-dates', request.id],
    queryFn: () => meetingRequestService.seriesDates(request.id),
    enabled: inSeries && (choosing || cancelling || needsRows),
  });
  const following = liveFollowing(seriesDates, request.startsAt);
  const laterCount = Math.max(0, following.length - 1);
  const dateText = formatDayLabel(manilaDate(request.startsAt));

  const refresh = () => {
    refreshActivityQueries(queryClient);
    onDone?.();
  };

  const cancel = useMutation({
    mutationFn: () =>
      scope === 'following' && inSeries
        ? meetingRequestService.cancelSeriesFrom({ requestId: request.id, reason: reason.trim(), actor: user })
        : meetingRequestService.cancel({ requestId: request.id, reason: reason.trim(), actor: user }),
    onSuccess: () => {
      toast.success(scope === 'following' && inSeries ? 'This and the following dates cancelled.' : 'Activity cancelled.');
      setReason('');
      refresh();
    },
    onError: (err) => toast.error(err.message),
  });

  if (!allowed.edit && !allowed.resend && !allowed.cancel && !allowed.hrCancel) return null;

  const pickScope = (next) => setScope(canFollow ? next : 'one');
  const startEdit = () => {
    if (!inSeries) return setForm({ mode: 'edit', scope: 'one' });
    setScope('one');
    setChoosing(true);
  };
  const startCancel = () => {
    setScope('one');
    setCancelling(true);
  };
  const choice = (verb) => (
    <SeriesScopeChoice
      value={scope}
      onChange={pickScope}
      verb={verb}
      dateText={dateText}
      laterCount={laterCount}
      overwriteCount={changedOnOwn(following).length}
      followingOff={followingOff}
    />
  );

  return (
    <div className="flex flex-wrap gap-2" data-testid="meeting-actions">
      {allowed.resend && (
        <Button size={size} onClick={() => setForm({ mode: 'resend', scope: 'one' })}>
          Send again
        </Button>
      )}
      {allowed.edit && (
        <Button size={size} variant="outline" onClick={startEdit}>
          Edit
        </Button>
      )}
      {(allowed.cancel || allowed.hrCancel) && (
        <Button size={size} variant="outline" onClick={startCancel}>
          Cancel
        </Button>
      )}
      {form && full && (!needsRows || seriesDates) && (
        <MeetingRequestDialog
          open
          editing={full}
          resend={form.mode === 'resend'}
          scope={form.scope}
          seriesRows={seriesDates}
          onClose={(saved) => {
            setForm(null);
            if (saved) refresh();
          }}
        />
      )}
      <ConfirmDialog
        open={choosing}
        onOpenChange={setChoosing}
        title="Change which dates?"
        description="This Activity repeats."
        confirmLabel="Continue"
        cancelLabel="Back"
        onConfirm={() => setForm({ mode: 'edit', scope })}
      >
        {choice('change')}
      </ConfirmDialog>
      <ConfirmDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title={inSeries ? 'Cancel which dates?' : 'Cancel this Activity?'}
        description={`${request.hasVenue ? 'The Venue is freed at once.' : 'It comes off the Calendar at once.'} This cannot be undone.`}
        confirmLabel="Cancel request"
        cancelLabel="Keep it"
        tone="destructive"
        confirmDisabled={allowed.hrCancel && !reason.trim()}
        onConfirm={() => cancel.mutate()}
      >
        {inSeries && choice('cancel')}
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          placeholder={allowed.hrCancel ? 'Reason (required)' : 'Reason (optional)'}
        />
      </ConfirmDialog>
    </div>
  );
}
