import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { CalendarDays, X } from 'lucide-react';
import ModalShell from '@/components/ui/ModalShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { FieldBox } from '@/components/ui/FieldBox';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { SelectField } from '@/components/ui/SelectField';
import PeoplePicker from '@/components/ui/PeoplePicker';
import { useMeetingRealtime } from '@/hooks/useMeetingRealtime';
import { useAuth } from '@/context/AuthContext';
import { useCalendarEntries, refreshActivityQueries } from '@/hooks/activityQueries';
import { useEmployees } from '@/hooks/useEmployees';
import { formTypeOptions } from '@/utils/activityFiling';
import { ACTIVITY_TYPE, MEETING_TYPE, MEETING_TYPE_LABEL, guestList, meetingRequestService, needsLink, needsVenue, requestDays } from '@/services/meetingRequestService';
import { SELECTOR_TYPES } from '@/utils/resolvePeople';
import { isIsoDate } from '@/utils/dateUtils.js';
import { manilaDate, manilaToday, manilaTime } from '@/lib/manilaDate.js';
import { PURPOSE_MAX, activityFingerprint, defaultSlot, draftProblems, latestDate, manilaInstant } from './meetingDraft.js';
import { useActivitySettings } from '@/hooks/useActivitySettings';
import { enabledMeetingTypes, timeOptions } from '@/utils/activitySettings';
import ActivityDayRows from './ActivityDayRows.jsx';
import { groupTaskDays } from '@/utils/groupTaskActivity';
import { daysFromSaved, daysPayload, formatDayLabel, keptDays } from './activityDays.js';
import ActivityTemplatePicker from './ActivityTemplatePicker.jsx';
import SaveAsTemplate from './SaveAsTemplate.jsx';
import { endFromStart, lengthBetween } from '@/utils/activityTemplates';
import { clashMessage, findClash, rangeWarnings, venueMeetings } from './meetingPreview.js';
import RepeatControl from './RepeatControl.jsx';
import { INITIAL_REPEAT, repeatFromSeries, ruleFromRepeat, ruleProblem, seriesDates } from '@/utils/activitySeries.js';
import { changedOnOwn, followingChoices, liveFollowing, rhythmFrom } from '@/utils/seriesScope.js';
import { NO_CHOICES, keptDates, pruneChoices, setDateVenue, toggleSkip } from '@/utils/bookedDates.js';
import BookedDateRow from './BookedDateRow.jsx';
import { useBookedDates } from './useBookedDates.js';

/** The types that can repeat (#1592). A Group Task Activity never does. */
const REPEATING_TYPES = [ACTIVITY_TYPE.MEETING, ACTIVITY_TYPE.ADMIN_TASK, ACTIVITY_TYPE.OPERATIONS_TASK, ACTIVITY_TYPE.EVENT];
const NO_SERIES_DATES = [];

/**
 * The Activity form (#619, #1055). Mounted only while open, so it starts blank each time.
 * The database refuses a clash; this form only asks and shows what the service says.
 * `clock` answers "what time is it now"; a test passes a fixed one.
 */
export default function MeetingRequestDialog({ open, onClose, initial, editing = null, resend = false, scope = 'one', seriesRows = null, clock = systemClock }) {
  if (!open) return null;
  return <MeetingRequestForm onClose={onClose} initial={initial} editing={editing} resend={resend} scope={scope} seriesRows={seriesRows} clock={clock} />;
}

const systemClock = () => new Date();

/** The reason a box is wrong, under that box. */
function FieldProblem({ field, message }) {
  return message ? (
    <p className="mt-1 text-xs text-destructive" data-testid={`problem-${field}`}>
      {message}
    </p>
  ) : null;
}

const NO_DATES = new Set();

/** The chosen Venue's day: held slots listed, pending ones faded. */
function VenuePreview({ venueName, meetings }) {
  return (
    <div className="sm:col-span-2" data-testid="venue-preview">
      <FieldBox label={`${venueName} on this day`} className="mb-1.5 block" />
      {meetings.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nothing is held yet. The whole day is free.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {meetings.map((m) => {
            const pending = m.status !== 'APPROVED';
            return (
              <li
                key={m.id}
                className={`flex min-w-0 flex-wrap items-baseline gap-x-2 rounded border px-2 py-1 text-xs ${pending ? 'border-dashed opacity-60' : 'border-border bg-muted/40'}`}
              >
                <span className="font-semibold">
                  {manilaTime(m.starts_at)} to {manilaTime(m.ends_at)}
                </span>
                <span className="min-w-0 truncate">
                  {m.title} · {m.employee?.name}
                </span>
                <span className="text-muted-foreground">{pending ? 'Pending' : 'Approved'}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * `editing` is a saved request (from getRequest) to change; `resend` also sends a returned one again.
 * `scope` (#1602) is 'one' (this date only) or 'following' (this date and the later ones: the rule can change, and
 * `seriesRows` are the series' rows, so the form can say which later dates it overwrites).
 */
function MeetingRequestForm({ onClose, initial = {}, editing = null, resend = false, scope = 'one', seriesRows = null, clock = systemClock }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  useMeetingRealtime();
  // The rules HR set in Settings > Activities: types, meeting types, hours, default times, longest range, Guests.
  const settings = useActivitySettings();
  const rules = settings.general;
  const times = useMemo(() => timeOptions(rules), [rules]);
  const meetingTypeKeys = enabledMeetingTypes(rules);

  // Once Send is pressed the new entry reaches this form's own preview (realtime refresh), and would show as a clash with itself. The preview stops refetching from then on.
  const [sending, setSending] = useState(false);
  // #1250: a Group Task Activity (new from Add to Calendar, or an edit) has its type fixed and takes its title from the Group Task.
  const groupTask = initial.groupTask ?? (editing?.activity_type === ACTIVITY_TYPE.GROUP_TASK ? { id: editing.group_task_id, title: editing.purpose } : null);
  const [activityType, setActivityType] = useState(groupTask ? ACTIVITY_TYPE.GROUP_TASK : editing?.activity_type ?? ACTIVITY_TYPE.MEETING);
  const [meetingType, setMeetingType] = useState(editing?.meeting_type ?? (meetingTypeKeys.includes(MEETING_TYPE.ONSITE) ? MEETING_TYPE.ONSITE : meetingTypeKeys[0] ?? MEETING_TYPE.ONSITE));
  const [meetingLink, setMeetingLink] = useState(editing?.meeting_link ?? '');
  const [venuePick, setVenueId] = useState(editing?.venue_id ?? initial.venueId ?? '');
  // A saved request's days: the range, each day's own times, and the days that have already started.
  const saved = useMemo(() => (editing ? daysFromSaved(requestDays(editing)) : null), [editing]);
  // A new Activity opens on a time that can still be filed: the default start, the next slot today, or tomorrow.
  const [slot] = useState(() => defaultSlot(rules, clock(), initial.date));
  // A new Group Task Activity runs from the Group Task's Start Date (or today) to its Due Date.
  const [groupRange] = useState(() => (initial.groupTask && !editing ? groupTaskDays(initial.groupTask, rules, clock()) : null));
  const [date, setDate] = useState(() => saved?.from ?? groupRange?.date ?? (initial.start ? initial.date : undefined) ?? slot.date);
  const [dateTo, setDateTo] = useState(() => saved?.to ?? groupRange?.dateTo ?? '');
  const [dayEdits, setDayEdits] = useState(() => saved?.edits ?? {});
  const [start, setStart] = useState(saved?.start ?? initial.start ?? slot.start);
  const [end, setEnd] = useState(saved?.end ?? initial.end ?? slot.end);
  // #1194: once its day has started the filer may still change all of it, so no day is frozen and a past day is allowed.
  const afterDay = (saved?.frozen.size ?? 0) > 0;
  const frozenDates = NO_DATES;
  const [facilitatorPick, setFacilitatorId] = useState(editing?.facilitator_id ?? '');  // the Lead
  const [participants, setParticipants] = useState(() =>
    (editing ? (editing.participants ?? []).map((p) => p.employee_id) : initial.groupTask?.memberIds ?? []).map((id) => ({ type: SELECTOR_TYPES.EMPLOYEE, id })),
  );
  const [guests, setGuests] = useState(() => guestList(editing?.guests, editing?.guest_emails));
  const [guestDraft, setGuestDraft] = useState('');
  const [guestEmailDraft, setGuestEmailDraft] = useState('');
  const [guestNote, setGuestNote] = useState('');
  const [purpose, setPurpose] = useState(editing?.purpose ?? [...(groupTask?.title ?? '').trim()].slice(0, PURPOSE_MAX).join(''));
  // #1592: how a new Activity repeats. Only a new, one-day Activity of a type that can repeat offers it.
  // #1602: "this and the following" starts from the series' own rule, ending on its last live date; a later date
  // that was cancelled on its own starts skipped, so it stays cancelled unless the person puts it back.
  const following = Boolean(editing?.series_id) && scope === 'following' && !resend;
  const laterDates = useMemo(() => (following ? liveFollowing(seriesRows, editing.starts_at, clock()) : []), [following, seriesRows, editing, clock]);
  const [repeat, setRepeat] = useState(() =>
    following ? repeatFromSeries(editing.series, laterDates.length ? manilaDate(laterDates[laterDates.length - 1].starts_at) : '') : INITIAL_REPEAT,
  );
  // #1597: what the person chose for the booked dates: skip one, or another Venue for that date only.
  // Dates the series never had start skipped, and a date at its own Venue keeps it (#1584 review).
  const [dateChoices, setDateChoices] = useState(() =>
    following
      ? followingChoices({
          rows: seriesRows,
          startsAt: editing.starts_at,
          rule: ruleFromRepeat(repeat),
          latest: latestDate(clock()),
          homeVenueId: editing.venue_id,
          now: clock(),
          gridFrom: rhythmFrom({ rows: seriesRows, startsAt: editing.starts_at, series: editing.series, rule: ruleFromRepeat(repeat) }),
        })
      : NO_CHOICES,
  );
  const [repeatAtOpen] = useState(() => JSON.stringify([repeat, dateChoices]));
  const overwritten = changedOnOwn(laterDates);

  // #1593: a template fills the form; its length keeps the end at start plus length while the person sets the start.
  const [templateLength, setTemplateLength] = useState(null);
  // A template that names no Venue (or one that was removed) leaves it empty: the last-used Venue never fills in behind it.
  const [fromTemplate, setFromTemplate] = useState(false);
  const applyTemplateFields = (f) => {
    setFromTemplate(true);
    setActivityType(f.activityType);
    if (f.meetingType) setMeetingType(f.meetingType);
    setMeetingLink(f.meetingLink);
    setVenueId(f.venueId);
    setPurpose(f.purpose);
    setParticipants(f.participantIds.map((id) => ({ type: SELECTOR_TYPES.EMPLOYEE, id })));
    setTemplateLength(f.length);
    const e = endFromStart(start, f.length, times);
    if (e) setEnd(e);
  };
  const changeStart = (v) => {
    setStart(v);
    const e = templateLength ? endFromStart(v, templateLength, times) : null;
    if (e) setEnd(e);
  };
  const changeEnd = (v) => {
    setEnd(v);
    setTemplateLength(null);
  };

  // Anything typed or picked since the form opened: closing then asks first (#1086). An untouched form closes at once.
  const draftNow = JSON.stringify([activityType, meetingType, meetingLink, venuePick, date, dateTo, dayEdits, start, end, facilitatorPick, participants, guests, guestDraft, guestEmailDraft, purpose, repeat, dateChoices]);
  const [draftAtOpen] = useState(draftNow);
  const touched = draftNow !== draftAtOpen;
  const [discarding, setDiscarding] = useState(false);
  const askToClose = () => (touched ? setDiscarding(true) : onClose());

  const { data: venues = [] } = useQuery({ queryKey: ['calendar-venues'], queryFn: () => meetingRequestService.listVenues() });
  const { data: employees = [] } = useEmployees();
  const people = useMemo(() => [...employees].sort((a, b) => a.name.localeCompare(b.name)), [employees]);
  // The form offers only what the viewer may file; the database refuses the rest (#1063).
  const typeOptions = formTypeOptions(user, editing?.activity_type, settings).map((t) => ({ value: t, label: settings.types[t].name }));
  const isMeeting = activityType === ACTIVITY_TYPE.MEETING;
  // Whether this type can run over several days is a setting, not a rule of the Meeting.
  // A date of a repeating series is one day, so it never offers a range (#1602).
  const multiDay = !editing?.series_id && Boolean(settings.types[activityType]?.multiDay);
  const meetingTypeOptions = Object.values(MEETING_TYPE)
    .filter((t) => meetingTypeKeys.includes(t) || t === editing?.meeting_type)
    .map((t) => ({ value: t, label: MEETING_TYPE_LABEL[t] }));

  const { data: lastPicks } = useQuery({
    queryKey: ['meeting-last-picks', user?.id],
    queryFn: () => meetingRequestService.lastPicks(user.id),
    enabled: Boolean(user?.id),
  });
  // Remembered picks fill in until the applicant chooses something else.
  const venueId = !isMeeting || !needsVenue(meetingType) ? '' : venuePick || (!fromTemplate && venues.some((v) => v.id === lastPicks?.venueId) ? lastPicks.venueId : '');
  // The Lead defaults to the person filing; anyone can be picked instead.
  const facilitatorId = facilitatorPick || user?.id || '';

  // A date box hands over '' while cleared and a too-long year as typed. Nothing below works
  // out a time from a date that is not real: that threw "Invalid time value" and took the page down.
  const dateOk = isIsoDate(date);
  // A type that is one day is one row. A type that can run over several days goes From to To, one row per day.
  const rangeEnd = multiDay && isIsoDate(dateTo) && dateTo > date ? dateTo : date;
  const days = !multiDay
    ? [{ date, start, end, frozen: false }]
    : keptDays(date, rangeEnd, dayEdits, start, end, frozenDates);
  // Every day of the range, so the soft warnings cover each day. A Meeting's range is its one day.
  const { data: rangeAll = [] } = useCalendarEntries({ from: date, to: rangeEnd, enabled: dateOk && !sending });
  // Editing: the request's own slot is not a clash with itself.
  const rangeEntries = useMemo(() => (editing ? rangeAll.filter((e) => (e.group_id ?? e.id) !== editing.id) : rangeAll), [rangeAll, editing]);
  const setDayEdit = (day, edit) => setDayEdits((prev) => ({ ...prev, [day]: edit }));
  const venueName = !isMeeting || !needsVenue(meetingType) ? undefined : venues.find((v) => v.id === venueId)?.name;
  const startsAt = dateOk ? manilaInstant(date, start) : null;
  const endsAt = dateOk ? manilaInstant(date, end) : null;
  const windowOk = dateOk && end > start;
  const clash = venueName && windowOk ? findClash(rangeEntries, venueName, startsAt, endsAt) : null;
  const participantIds = participants.filter((p) => p.type === SELECTOR_TYPES.EMPLOYEE).map((p) => p.id);
  const pickedIds = [facilitatorId, ...participantIds];
  // Days that have started cannot change, so only the days still ahead are checked. The day is
  // named whenever the form shows more than one, even if only one is left to check.
  const warnings = dateOk
    ? rangeWarnings(rangeEntries, {
        people: employees.filter((e) => pickedIds.includes(e.id)).map((e) => ({ id: e.id, name: e.name })),
        days: days.filter((d) => !saved?.frozen.has(d.date) && d.end > d.start),
        nameDays: days.length > 1,
      })
    : [];

  // Each problem shows under its own box (`problemAt`), and the first one again just above the buttons.
  const now = clock();
  const problems = draftProblems({ activityType, meetingType, meetingLink, venueId, date, dateTo, start, end, days, facilitatorId, purpose, guests, allowPast: afterDay, multiDay, typeName: settings.types[activityType]?.name, maxDays: rules.maxDays }, now);
  // #1592: the dates a repeating Activity will create. Worked out here; the database files exactly this list.
  const canRepeat = (!editing || following) && !groupTask && REPEATING_TYPES.includes(activityType) && dateOk && days.length === 1;
  const rule = canRepeat ? ruleFromRepeat(repeat) : null;
  // #1663: "this and the following" keeps the series' own days, even when the chosen date was moved off them.
  const gridFrom = following && rule ? rhythmFrom({ rows: seriesRows, startsAt: editing.starts_at, series: editing.series, rule }) : null;
  const series = rule ? seriesDates({ startDate: date, rule, latest: latestDate(now), gridFrom }) : null;
  const seriesProblem = rule ? ruleProblem(rule, { dates: series.dates, startDate: date, allowOne: following }) : null;
  // A series checks every date's Venue itself (below), so the first date's clash is not held against it twice.
  if (clash && !rule) problems.unshift({ field: 'time', message: clashMessage(clash) });
  // #1597: the booked dates, read in one call. The database rule still decides when the series is sent.
  const seriesList = series && !seriesProblem ? series.dates : NO_SERIES_DATES;
  const choices = pruneChoices(dateChoices, seriesList);
  // Earlier dates of the same series are not replaced, but they are on earlier days than every new date, so they can never
  // clash with one: the whole series is left out of the check (#1602).
  const bookings = useBookedDates({ dates: seriesList, start, end, formVenueId: venueId, choices, excludeSeriesId: following ? editing.series_id : null, enabled: Boolean(rule) && windowOk });
  const keptList = keptDates(seriesList, choices);
  // #1602 Send again on a returned series: every returned date still ahead takes the form's times (and Venue, when the Venue
  // was changed), so a time or Venue change shows the booked dates again. Nothing to skip here: the series goes as one,
  // so a booked date holds Send back until the time or Venue is changed.
  const resendRows = resend && editing?.series_id ? (seriesRows ?? []).filter((d) => d.status === 'RETURNED' && new Date(d.starts_at) > now) : [];
  const venueMoved = venueId !== (editing?.venue_id ?? '');
  const timeMoved = Boolean(editing) && windowOk && (new Date(startsAt).getTime() !== new Date(editing.starts_at).getTime() || new Date(endsAt).getTime() !== new Date(editing.ends_at).getTime());
  const resendChoices = { skipped: [], venues: venueMoved ? {} : Object.fromEntries(resendRows.filter((d) => d.venue?.id).map((d) => [manilaDate(d.starts_at), d.venue.id])) };
  const resendDates = resendRows.map((d) => manilaDate(d.starts_at));
  const resendBookings = useBookedDates({
    dates: resendDates, start, end, formVenueId: venueId, choices: resendChoices, excludeSeriesId: editing?.series_id ?? null,
    enabled: resendRows.length > 0 && windowOk && (venueMoved || timeMoved),
  });
  const resendBooked = [...resendBookings.booked.values()];
  let repeatProblem = seriesProblem;
  // "This and the following" may keep a single date (the database files it as one Activity); a new series needs two.
  if (!repeatProblem && rule && keptList.length < (following ? 1 : 2)) {
    repeatProblem = following ? 'Keep at least one date. Add one back, or turn Repeat off.' : 'A repeating Activity needs at least two dates. Add one back, or turn Repeat off.';
  }
  if (!repeatProblem && bookings.unresolved > 0) {
    repeatProblem = `${bookings.unresolved} ${bookings.unresolved === 1 ? 'date is' : 'dates are'} already booked. Skip ${bookings.unresolved === 1 ? 'it' : 'them'} or pick another Venue for ${bookings.unresolved === 1 ? 'it' : 'each'}.`;
  }
  if (repeatProblem) problems.push({ field: 'repeat', message: repeatProblem });
  if (resendBooked.length > 0) {
    problems.push({ field: 'resend-booked', message: `${resendBooked.length} ${resendBooked.length === 1 ? 'date is' : 'dates are'} already booked. Change the time or the Venue.` });
  }
  const problem = problems[0]?.message ?? null;
  const purposeLength = [...purpose.trim()].length;
  const problemAt = (field) => problems.find((p) => p.field === field)?.message;

  // Editing: "Save changes" stays off until something differs from the saved Activity (#1084). Send again is not held back.
  const dirty = !editing || resend || !dateOk || (following && JSON.stringify([repeat, dateChoices]) !== repeatAtOpen) || activityFingerprint({
    activityType, meetingType, meetingLink: isMeeting && needsLink(meetingType) ? meetingLink : '', venueId, days: daysPayload(days), facilitatorId, participantIds, guests, purpose,
  }) !== activityFingerprint({
    activityType: editing.activity_type,
    meetingType: editing.meeting_type,
    meetingLink: editing.meeting_link,
    venueId: editing.venue_id,
    days: requestDays(editing).map((d) => ({ startsAt: d.starts_at, endsAt: d.ends_at })),
    facilitatorId: editing.facilitator_id,
    participantIds: (editing.participants ?? []).map((p) => p.employee_id),
    guests: guestList(editing.guests, editing.guest_emails),
    purpose: editing.purpose,
  });

  // A Guest is the pair name plus email (#1087): the same name with another email is another Guest.
  const sameGuest = (a, b) => a.name === b.name && (a.email ?? '').toLowerCase() === (b.email ?? '').toLowerCase();
  const addGuest = () => {
    const guest = { name: guestDraft.trim(), email: guestEmailDraft.trim() };
    if (!guest.name) return;
    if (guests.some((g) => sameGuest(g, guest))) {
      // A true repeat is told to the person; what they typed stays so they can change the email.
      setGuestNote('Already added.');
      return;
    }
    setGuests([...guests, guest]);
    setGuestNote('');
    setGuestDraft('');
    setGuestEmailDraft('');
  };

  const mutation = useMutation({
    onMutate: () => setSending(true),
    mutationFn: async () => {
      if (editing && following) {
        return meetingRequestService.changeSeriesFrom({
          requestId: editing.id,
          activityType,
          meetingType,
          meetingLink,
          venueId,
          dates: rule
            ? keptList.map((d) => ({ date: d, startsAt: manilaInstant(d, start), endsAt: manilaInstant(d, end), venueId: choices.venues[d] }))
            : [{ date, startsAt, endsAt }],
          rule: rule && choices.skipped.length && rule.ends?.kind === 'after' ? { ...rule, ends: { kind: 'on', date: keptList[keptList.length - 1] } } : rule,
          facilitatorId,
          purpose,
          guests,
          participantIds,
          actor: user,
        });
      }
      // #1602: a returned series is fixed and sent again in ONE call: every returned date still ahead takes the same
      // details (each keeps its own day), or none does, and the series goes back to HR as one.
      if (editing && resend && editing.series_id) {
        return meetingRequestService.resendSeries({
          requestId: editing.id,
          activityType,
          meetingType,
          meetingLink,
          venueId,
          startsAt,
          endsAt,
          facilitatorId,
          purpose,
          guests,
          participantIds,
          actor: user,
        });
      }
      if (editing) {
        const saved = await meetingRequestService.editRequest({
          requestId: editing.id,
          activityType,
          meetingType,
          meetingLink,
          venueId,
          startsAt,
          endsAt,
          days: daysPayload(days),
          facilitatorId,
          purpose,
          guests,
          participantIds,
          actor: user,
        });
        if (resend) await meetingRequestService.resend({ requestId: editing.id, actor: user });
        return saved;
      }
      if (rule) {
        return meetingRequestService.fileSeries({
          activityType,
          meetingType,
          meetingLink,
          venueId,
          dates: keptList.map((d) => ({ date: d, startsAt: manilaInstant(d, start), endsAt: manilaInstant(d, end), venueId: choices.venues[d] })),
          // With dates skipped, "N times" would be wrong, so the series ends on its last kept date instead.
          rule: choices.skipped.length && rule.ends?.kind === 'after' ? { ...rule, ends: { kind: 'on', date: keptList[keptList.length - 1] } } : rule,
          facilitatorId,
          purpose,
          guests,
          participantIds,
          applicant: user,
        });
      }
      return meetingRequestService.fileRequest({
        activityType,
        meetingType,
        meetingLink,
        venueId,
        startsAt,
        endsAt,
        days: daysPayload(days),
        facilitatorId,
        purpose,
        guests,
        participantIds,
        groupTaskId: groupTask?.id ?? null,
        applicant: user,
      });
    },
    onSuccess: () => {
      toast.success(editing ? (resend ? 'Activity sent again.' : following ? 'This and the following dates updated.' : 'Activity updated.') : rule ? `Activity filed on ${keptList.length} dates.` : 'Activity filed.');
      refreshActivityQueries(queryClient);
      onClose(true);
    },
    onError: (err) => {
      setSending(false);
      toast.error(err.message);
    },
  });

  return (
    <>
    <ModalShell
      open
      onOpenChange={(next) => !next && askToClose()}
      badge={<CalendarDays size={11} />}
      crumbs={['Calendar', editing ? 'Edit Activity' : 'New Activity']}
      title={editing ? 'Edit Activity' : 'New Activity'}
      actions={
        <Button disabled={Boolean(problem) || !dirty || mutation.isPending} onClick={() => mutation.mutate()}>
          {mutation.isPending ? 'Sending…' : resend ? 'Send again' : editing ? 'Save changes' : 'Send request'}
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {resend && editing?.series_id && (
          <p className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground sm:col-span-2" data-testid="series-resend-note">
            This Activity repeats. What you change here applies to every returned date of the series (each keeps its own day), and the whole series goes back to HR as one.
          </p>
        )}
        {editing?.series_id && !resend && (
          <p className="rounded-md bg-muted/60 px-3 py-2 text-xs sm:col-span-2" data-testid="series-scope-note">
            {following
              ? 'You are changing this date and the dates after it. Earlier dates stay as they are, and the series is saved again from this date.'
              : 'Only this date changes. It stays in its series, marked as changed. To change how it repeats, choose "This and the following".'}
          </p>
        )}
        {following && !rule && laterDates.length > 1 && (
          <p className="rounded-md border border-amber-6 bg-amber-2 px-3 py-2 text-xs sm:col-span-2" data-testid="series-repeat-off-warning">
            Repeat is off. This date is kept as a single Activity, and the {laterDates.length - 1} later {laterDates.length === 2 ? 'date is' : 'dates are'} cancelled.
          </p>
        )}
        {following && overwritten.length > 0 && (
          <p className="rounded-md border border-amber-6 bg-amber-2 px-3 py-2 text-xs sm:col-span-2" data-testid="series-overwrite-warning">
            {overwritten.length} later {overwritten.length === 1 ? 'date was' : 'dates were'} changed on {overwritten.length === 1 ? 'its' : 'their'} own
            ({overwritten.slice(0, 4).map((d) => formatDayLabel(manilaDate(d.starts_at))).join(', ')}
            {overwritten.length > 4 ? ' and more' : ''}). Saving overwrites {overwritten.length === 1 ? 'it' : 'them'} with this change.
          </p>
        )}
        {!editing && !groupTask && <ActivityTemplatePicker settings={settings} meetingTypes={meetingTypeKeys} onApply={applyTemplateFields} />}
        <div className="sm:col-span-2">
          <FieldBox label="Activity type" required className="mb-1.5 block" />
          {groupTask ? (
            <p className="text-sm" data-testid="activity-type-fixed">{settings.types.GROUP_TASK?.name ?? 'Group Task'}</p>
          ) : (
            <SelectField value={activityType} onChange={setActivityType} options={typeOptions} className="w-full" />
          )}
        </div>
        {isMeeting && (
          <div className="sm:col-span-2">
            <FieldBox label="Meeting type" required className="mb-1.5 block" />
            <SelectField
              value={meetingType}
              onChange={setMeetingType}
              options={meetingTypeOptions}
              className="w-full"
            />
          </div>
        )}
        {isMeeting && needsVenue(meetingType) && (
          <div>
            <FieldBox label="Venue" required className="mb-1.5 block" />
            <SelectField
              value={venueId || null}
              onChange={setVenueId}
              options={venues.map((v) => ({ value: v.id, label: v.name }))}
              placeholder="Select Venue..."
              className="w-full"
            />
            <FieldProblem field="venue" message={problemAt('venue')} />
          </div>
        )}
        {isMeeting && needsLink(meetingType) && (
          <div className={needsVenue(meetingType) ? '' : 'sm:col-span-2'}>
            <FieldBox label="Meeting link" required className="mb-1.5 block" />
            <Input
              type="url"
              value={meetingLink}
              onChange={(e) => setMeetingLink(e.target.value)}
              placeholder="Paste the link, e.g. https://meet.google.com/..."
              containerClassName="w-full"
              className="h-[46px]"
            />
            <FieldProblem field="link" message={problemAt('link')} />
            <p className="mt-1 text-xs text-muted-foreground" data-testid="link-hint">The link must start with http:// or https://</p>
          </div>
        )}
        <div>
          <FieldBox label={multiDay ? 'From' : 'Date'} required className="mb-1.5 block" />
          <Input
            type="date"
            value={date}
            min={following ? saved.from : afterDay ? undefined : manilaToday(now)}
            max={latestDate(now)}
            onChange={(e) => setDate(e.target.value)}
            containerClassName="w-full"
            // 46px like this form's pickers, so Date sits level with Venue beside it (and To with Date).
            className="h-[46px] font-semibold"
          />
          <FieldProblem field="date" message={problemAt('date')} />
        </div>
        {multiDay && (
          <div>
            <FieldBox label="To" required className="mb-1.5 block" />
            <Input
              type="date"
              value={dateTo || rangeEnd}
              min={date || undefined}
              max={latestDate(now)}
              onChange={(e) => setDateTo(e.target.value)}
              containerClassName="w-full"
              className="h-[46px] font-semibold"
            />
            <FieldProblem field="dateTo" message={problemAt('dateTo')} />
          </div>
        )}
        {venueName && dateOk && <VenuePreview venueName={venueName} meetings={venueMeetings(rangeEntries, venueName)} />}
        <div className="grid grid-cols-2 gap-4 sm:col-span-2">
          <div className="min-w-0">
            <FieldBox label="Start" required className="mb-1.5 block" />
            <SelectField value={start} onChange={changeStart} options={times} className="w-full" />
          </div>
          <div className="min-w-0">
            <FieldBox label="End" required className="mb-1.5 block" />
            <SelectField value={end} onChange={changeEnd} options={times} className="w-full" />
          </div>
          <FieldProblem field="time" message={problemAt('time')} />
        </div>
        {multiDay && <ActivityDayRows from={date} to={rangeEnd} edits={dayEdits} onEdit={setDayEdit} start={start} end={end} frozen={frozenDates} timeOptions={times} />}
        {multiDay && problemAt('days') && <div className="sm:col-span-2"><FieldProblem field="days" message={problemAt('days')} /></div>}
        {resendBooked.length > 0 && (
          <div className="sm:col-span-2" data-testid="resend-booked">
            <p className="mb-1.5 text-xs text-destructive">
              {resendBooked.length} of the dates this sends again {resendBooked.length === 1 ? 'is' : 'are'} already booked. Change the time or the Venue.
            </p>
            <ul className="flex max-h-44 flex-col divide-y divide-border overflow-y-auto rounded-md border border-border text-xs">
              {resendBooked.map((r) => (
                <li key={r.date} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5" data-testid={`resend-booked-${r.date}`}>
                  <span className="font-semibold">{formatDayLabel(r.date)}</span>
                  <span className="min-w-0 flex-1 truncate text-destructive" title={`${r.holder.venueName} ${manilaTime(r.holder.startsAt)} to ${manilaTime(r.holder.endsAt)}`}>
                    {r.holder.purpose} ({r.holder.applicantName})
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {canRepeat && (
          <RepeatControl
            value={repeat}
            onChange={setRepeat}
            startDate={date}
            gridFrom={gridFrom}
            series={series}
            rule={rule}
            problem={seriesProblem}
            timeText={`${start} to ${end}`}
            latest={latestDate(now)}
            skipped={choices.skipped}
            notice={repeatProblem !== seriesProblem ? repeatProblem : null}
            renderDate={venueId ? (d) => (
              <BookedDateRow
                date={d.date}
                booked={bookings.booked}
                choices={choices}
                venues={venues}
                onSkip={(day, skip) => setDateChoices(toggleSkip(choices, day, skip))}
                onVenue={(day, id) => setDateChoices(setDateVenue(choices, day, id))}
              />
            ) : undefined}
          />
        )}
        <div className="sm:col-span-2">
          <FieldBox label="Lead" required className="mb-1.5 block" />
          <SelectField
            value={facilitatorId || null}
            onChange={setFacilitatorId}
            options={people.map((h) => ({ value: h.id, label: h.name }))}
            placeholder="Select the Lead..."
            className="w-full"
          />
          <FieldProblem field="lead" message={problemAt('lead')} />
        </div>
        <div className="sm:col-span-2">
          <FieldBox label="Participants" className="mb-1.5 block" />
          <PeoplePicker value={participants} onChange={setParticipants} types={[SELECTOR_TYPES.EMPLOYEE]} placeholder="Add participants" />
        </div>
        {(rules.guestsAllowed || guests.length > 0) && (
        <div className="sm:col-span-2">
          <FieldBox label="Guests (outside the company)" className="mb-1.5 block" />
          {rules.guestsAllowed ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={guestDraft}
              onChange={(e) => {
                setGuestDraft(e.target.value);
                setGuestNote('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addGuest();
                }
              }}
              placeholder="Name"
              containerClassName="w-full sm:flex-1"
            />
            <Input
              type="email"
              value={guestEmailDraft}
              onChange={(e) => {
                setGuestEmailDraft(e.target.value);
                setGuestNote('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addGuest();
                }
              }}
              placeholder="Email (optional)"
              containerClassName="w-full sm:flex-1"
            />
            {/* h-10 is the Input's height: on one line from sm, full width under the boxes below it. */}
            <Button type="button" variant="outline" className="h-10 rounded-xl" onClick={addGuest} disabled={!guestDraft.trim()}>
              Add
            </Button>
          </div>
          ) : (
            <p className="text-xs text-muted-foreground">Guests are not allowed now. You can remove the ones already listed.</p>
          )}
          {guestNote && (
            <p className="mt-1 text-xs text-destructive" data-testid="guest-note">
              {guestNote}
            </p>
          )}
          {guests.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {guests.map((g) => (
                <li key={`${g.name}\n${g.email}`} className="flex items-center gap-1 break-words rounded-full border border-border px-2 py-0.5 text-xs">
                  {g.email ? `${g.name} <${g.email}>` : g.name}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${g.name}`}
                    onClick={() => setGuests(guests.filter((x) => !sameGuest(x, g)))}
                  >
                    <X size={12} />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <FieldProblem field="guests" message={problemAt('guests')} />
        </div>
        )}
        <div className="sm:col-span-2">
          <FieldBox label={groupTask ? 'Title' : 'Purpose'} required className="mb-1.5 block" />
          {groupTask ? (
            <p className="whitespace-pre-wrap break-words text-sm" data-testid="group-task-title">{purpose}</p>
          ) : (
            <Textarea value={purpose} onChange={(e) => setPurpose(e.target.value)} rows={3} placeholder="What is the Activity for?" />
          )}
          <div className="mt-1 flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <FieldProblem field="purpose" message={problemAt('purpose')} />
            </div>
            {!groupTask && <p
              className={`ml-auto shrink-0 text-xs ${purposeLength > PURPOSE_MAX ? 'text-destructive' : 'text-muted-foreground'}`}
              data-testid="purpose-counter"
            >
              {purposeLength} / {PURPOSE_MAX}
            </p>}
          </div>
        </div>
        {!groupTask && (
          <div className="sm:col-span-2">
            <SaveAsTemplate
              draft={
                activityType !== ACTIVITY_TYPE.GROUP_TASK && windowOk
                  ? { activityType, purpose, venueId, meetingType, meetingLink, participantIds, length: lengthBetween(start, end) }
                  : null
              }
              why="Set a valid start and end time first."
            />
          </div>
        )}
      </div>
      {warnings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1 rounded border border-amber-6 bg-amber-2 p-2 text-xs" data-testid="soft-warnings">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
          <li className="text-muted-foreground">You can still send it.</li>
        </ul>
      )}
      {/* Pinned to the bottom of the scrolling body, so it sits just above the buttons even on a phone.
          -bottom-3/-mb-3 reach past the body's 12px bottom padding, so form fields no longer peek out below the line. */}
      {problem && (
        <p className="sticky -bottom-3 -mx-5 -mb-3 mt-auto border-t border-border bg-background px-5 py-2 text-xs text-muted-foreground" data-testid="form-problem">
          {problem}
        </p>
      )}
    </ModalShell>
    <ConfirmDialog
      open={discarding}
      onOpenChange={setDiscarding}
      title="Discard this Activity?"
      description="What you entered will be lost."
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      tone="destructive"
      onConfirm={() => onClose()}
    />
    </>
  );
}
