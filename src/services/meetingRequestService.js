import { supabase } from '../lib/supabase';
import { notificationService } from './notificationService';
import { systemAuditLogService } from './systemAuditLogService';
import { approvalService } from './approvalService';
import { formatManilaDateTime, formatManilaTime, manilaTime } from '../lib/manilaDate.js';
import { ruleParams } from '../utils/activitySeries.js';
import { signalActivityNotification } from '../lib/activityBannerSignal.js';

/**
 * Activities (#619, #1055; the table and functions keep the old meeting_requests names).
 *
 * Writes go through database functions only (`file_meeting_request`, and the
 * decision functions later tickets add). The service never inserts into the
 * tables itself, and turns the database's double-booking refusal into a plain
 * message naming the request that holds the slot.
 */

export const MEETING_STATUS = {
  PENDING_HEAD: 'PENDING_HEAD',
  PENDING_HR: 'PENDING_HR',
  RETURNED: 'RETURNED',
  APPROVED: 'APPROVED',
  DECLINED: 'DECLINED',
  CANCELLED: 'CANCELLED',
};

export const MEETING_STATUS_LABEL = {
  PENDING_HEAD: 'Waiting for head',
  PENDING_HR: 'Waiting for HR',
  RETURNED: 'Returned',
  APPROVED: 'Approved',
  DECLINED: 'Declined',
  CANCELLED: 'Cancelled',
};

const DECISION_VERB = {
  HR_APPROVED: 'approved',
  HR_DECLINED: 'declined',
  HR_RETURNED: 'returned',
};

export const ACTIVITY_TYPE = { MEETING: 'MEETING', ADMIN_TASK: 'ADMIN_TASK', OPERATIONS_TASK: 'OPERATIONS_TASK', EVENT: 'EVENT', GROUP_TASK: 'GROUP_TASK' };
export const ACTIVITY_TYPE_LABEL = { MEETING: 'Meeting', ADMIN_TASK: 'Admin Task', OPERATIONS_TASK: 'Operations Task', EVENT: 'Event', GROUP_TASK: 'Group Task' };

/** Lays the names HR set in Settings > Activities (#1064) over the labels, in place. `types` is settings.types. */
export function applyActivityTypeNames(types) {
  for (const key of Object.keys(ACTIVITY_TYPE_LABEL)) if (types?.[key]?.name) ACTIVITY_TYPE_LABEL[key] = types[key].name;
}

export const MEETING_TYPE = { ONSITE: 'ONSITE', ONLINE: 'ONLINE', HYBRID: 'HYBRID' };
export const MEETING_TYPE_LABEL = { ONSITE: 'Onsite', ONLINE: 'Online', HYBRID: 'Hybrid' };

/**
 * What each type holds. Onsite and Hybrid hold a Venue; Online holds none (so it
 * never clashes with a room booking). Online and Hybrid carry a pasted meeting link.
 */
const MEETING_TYPE_TRAITS = {
  ONSITE: { holdsVenue: true, carriesLink: false },
  ONLINE: { holdsVenue: false, carriesLink: true },
  HYBRID: { holdsVenue: true, carriesLink: true },
};
export const needsVenue = (type) => MEETING_TYPE_TRAITS[type]?.holdsVenue ?? false;
export const needsLink = (type) => MEETING_TYPE_TRAITS[type]?.carriesLink ?? false;

/** Guests as [{ name, email }] from the two saved lists (email is '' when none). */
export const guestList = (names = [], emails = []) => (names ?? []).map((name, i) => ({ name, email: emails?.[i] ?? '' }));

/** Where a meeting is held, for one-line text: the Venue, the word Online, or both. */
export function meetingPlace(request) {
  if (request?.activity_type && request.activity_type !== ACTIVITY_TYPE.MEETING) return '';
  const venue = request?.venue?.name;
  if (request?.meeting_type === MEETING_TYPE.ONLINE) return 'Online';
  if (request?.meeting_type === MEETING_TYPE.HYBRID) return venue ? `${venue} + Online` : 'Hybrid';
  return venue ?? 'a Venue';
}

/** "Place, time" for a Meeting; just the time for an Activity with no place. A series says how many dates it holds. */
const slotText = (request, when, seriesDates = null) => {
  const place = meetingPlace(request);
  const text = place ? `${place}, ${when}` : when;
  return seriesDates > 1 ? `${text} (repeats on ${seriesDates} dates)` : text;
};

const SERIES_STATUS_ORDER = ['PENDING_HR', 'RETURNED', 'APPROVED'];

/** The reason the database writes on every date that "this and the following" replaces (change_activity_series_from). */
const REPLACED_REASON = 'Replaced when the series was changed';

/**
 * My Activities lists a series once (#1592). Each series becomes ONE of its dates, carrying `series_dates` (every
 * date: id, start, end, status), `series_next` (the next date's own time) and the series status. The date it
 * becomes is one that has the series status (the first of them still ahead, else the last), so the id the actions
 * use is always the date whose status the row shows. A series that "this and the following" replaced in full is
 * left out: its dates were cancelled only to make way for the new series (#1602). A single Activity passes
 * through unchanged. Newest first, as before.
 */
export function collapseSeries(rows, now = new Date()) {
  const single = [];
  const bySeries = new Map();
  for (const row of rows) {
    if (!row.series_id) single.push(row);
    else bySeries.set(row.series_id, [...(bySeries.get(row.series_id) ?? []), row]);
  }
  const series = [...bySeries.values()]
    .filter((dates) => !dates.every((d) => d.status === MEETING_STATUS.CANCELLED && String(d.cancel_reason ?? '').startsWith(REPLACED_REASON)))
    .map((dates) => {
      dates.sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));
      const live = dates.filter((d) => d.status !== MEETING_STATUS.DECLINED && d.status !== MEETING_STATUS.CANCELLED);
      const pool = live.length ? live : dates;
      const next = pool.find((d) => new Date(d.starts_at) > now) ?? pool[pool.length - 1];
      const wanted = SERIES_STATUS_ORDER.find((st) => live.some((d) => d.status === st)) ?? dates[dates.length - 1].status;
      const ofStatus = pool.filter((d) => d.status === wanted);
      const shown = ofStatus.find((d) => new Date(d.starts_at) > now) ?? ofStatus[ofStatus.length - 1] ?? next;
      return {
        ...shown,
        series_next: { starts_at: next.starts_at, ends_at: next.ends_at },
        series_dates: dates.map((d) => ({ id: d.id, starts_at: d.starts_at, ends_at: d.ends_at, status: d.status })),
        series_total: pool.length,
      };
    });
  return [...single, ...series].sort((a, b) => String(b.starts_at).localeCompare(String(a.starts_at)));
}

/** The saved days of a request, first to last. A request with no day rows reads as one day. */
export function requestDays(request) {
  const days = [...(request?.days ?? [])].sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));
  return days.length ? days : request?.starts_at ? [{ starts_at: request.starts_at, ends_at: request.ends_at }] : [];
}

/** When an Activity runs, for one line of text: one day, or the first day to the last. */
export function activityWhen(request) {
  const days = requestDays(request);
  if (days.length > 1) return `${formatManilaDateTime(days[0].starts_at)} to ${formatManilaDateTime(days[days.length - 1].ends_at)}`;
  return `${formatManilaDateTime(request.starts_at)} to ${formatManilaTime(request.ends_at)}`;
}

/** The start of the last day: an Activity can still be changed or cancelled while this is ahead. */
export const lastDayStart = (request) => requestDays(request).at(-1)?.starts_at ?? request?.starts_at;

/** One Guest as text: "Name <email>" or just the name. */
export const guestText = (g) => (g.email ? `${g.name} <${g.email}>` : g.name);

/** Only web links are made clickable. */
export const safeLink = (url) => (/^https?:\/\//i.test(String(url ?? '').trim()) ? String(url).trim() : null);

const isMeeting = (activityType) => activityType === ACTIVITY_TYPE.MEETING;

const guestParams = (guests) => ({
  p_guests: guests.map((g) => (typeof g === 'string' ? g : g.name)),
  p_guest_emails: guests.map((g) => (typeof g === 'string' ? '' : (g.email ?? '').trim())),
});

const EXCLUSION_VIOLATION = '23P01';
/** The queue and its count list a series once: through its anchor date (#1592). */
const ONE_PER_SERIES = 'series_id.is.null,series_anchor.eq.true';
const REQUEST_SELECT = `*,
  venue:calendar_venues(id, name),
  applicant:employees!meeting_requests_applicant_id_fkey(id, name, department),
  facilitator:employees!meeting_requests_facilitator_id_fkey(id, name),
  series:activity_series(*),
  participants:meeting_request_participants(employee_id, employee:employees(id, name)),
  days:meeting_request_days(id, starts_at, ends_at)`;

/** Rows per page when a person's own Activities are read (the API stops at 1000 rows a call), and ids per Participant read. */
const MINE_PAGE = 500;
const MINE_CHUNK = 100;

/** Reads every page of a query: `build()` makes a fresh, ordered query each time; a short page is the last. */
async function readPages(build) {
  const rows = [];
  for (let from = 0; ; from += MINE_PAGE) {
    const { data, error } = await build().range(from, from + MINE_PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < MINE_PAGE) return rows;
  }
}

/** Ids per read: a long queue's ids in one `in (...)` would pass the URL length limit. */
const EVENT_READ_CHUNK = 100;

/** The events of these requests, oldest first within each request (#1085). Read in chunks of ids. */
async function loadEvents(requestIds) {
  const chunks = [];
  for (let i = 0; i < requestIds.length; i += EVENT_READ_CHUNK) chunks.push(requestIds.slice(i, i + EVENT_READ_CHUNK));
  const reads = await Promise.all(
    chunks.map((ids) => supabase.from('meeting_request_events').select('*, actor:employees(id, name)').in('request_id', ids).order('created_at')),
  );
  return reads.flatMap(({ data, error }) => {
    if (error) throw new Error(error.message);
    return data ?? [];
  });
}

const timeRange = (startsAt, endsAt) => `${manilaTime(startsAt)} to ${manilaTime(endsAt)}`;

async function describeHolder({ venueId, startsAt, endsAt, days = null }) {
  if (!venueId) return 'That time clashes with another booking. Pick another time.';
  const { data } = await supabase.rpc('meeting_request_holder', {
    p_venue_id: venueId,
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_days: days?.map((d) => ({ starts_at: d.startsAt, ends_at: d.endsAt })) ?? null,
  });
  const holder = Array.isArray(data) ? data[0] : data;
  if (!holder) return 'That Venue is already booked at that time. Pick another time.';
  return (
    `${holder.venue_name ?? 'That Venue'} is already held ${timeRange(holder.starts_at, holder.ends_at)} ` +
    `for "${holder.purpose}" (requested by ${holder.applicant_name}). Pick another time.`
  );
}

async function pendingRows({ isHr = false, isSuperAdmin = false } = {}) {
  if (!isHr && !isSuperAdmin) return [];
  const { data, error } = await supabase.from('meeting_requests').select(REQUEST_SELECT).eq('status', MEETING_STATUS.PENDING_HR).or(ONE_PER_SERIES).order('created_at');
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** How many are waiting on HR: a head-only count, so no row and none of its joins are read. */
async function pendingCount({ isHr = false, isSuperAdmin = false } = {}) {
  if (!isHr && !isSuperAdmin) return 0;
  const { count, error } = await supabase.from('meeting_requests').select('id', { count: 'exact', head: true }).eq('status', MEETING_STATUS.PENDING_HR).or(ONE_PER_SERIES);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * True once Activities are Live in the approval engine (#1515). Then the database tells HR a request needs
 * answering, tells the person who filed it each answer, tells the Lead and Participants it is on, and writes the
 * audit line, so the app's own notices for those stop and nobody is told twice. A failed read counts as Off.
 */
const engineLive = async () => (await approvalService.mode('activity')) === 'live';

export const meetingRequestService = {
  /** Open Venues by default (what the request form offers); `includeInactive` is for Settings. */
  async listVenues({ includeInactive = false } = {}) {
    let query = supabase.from('calendar_venues').select('id, name, active, sort_order');
    if (!includeInactive) query = query.eq('active', true);
    const { data, error } = await query.order('sort_order').order('name');
    if (error) throw error;
    return data ?? [];
  },

  async auditVenue(venue, event, content, actorId, metadata = {}) {
    await systemAuditLogService.addSystemEvent(
      'HR_SETTINGS',
      venue.id,
      content,
      { event, venue: venue.name, ...metadata },
      actorId,
    );
  },

  async addVenue(name, actorId) {
    const label = String(name ?? '').trim();
    if (!label) throw new Error('Give the Venue a name.');
    const { data: last } = await supabase
      .from('calendar_venues')
      .select('sort_order')
      .order('sort_order', { ascending: false })
      .limit(1);
    const sortOrder = (last?.[0]?.sort_order ?? 0) + 1;
    const { data, error } = await supabase
      .from('calendar_venues')
      .insert({ name: label, sort_order: sortOrder })
      .select('id, name, active, sort_order')
      .single();
    if (error) throw new Error(error.code === '23505' ? 'A Venue with that name already exists.' : error.message);
    await this.auditVenue(data, 'VENUE_CREATED', `Added Venue "${label}"`, actorId);
    return data;
  },

  async renameVenue(venue, name, actorId) {
    const label = String(name ?? '').trim();
    if (!label) throw new Error('Give the Venue a name.');
    const { error } = await supabase.from('calendar_venues').update({ name: label }).eq('id', venue.id);
    if (error) throw new Error(error.code === '23505' ? 'A Venue with that name already exists.' : error.message);
    await this.auditVenue({ id: venue.id, name: label }, 'VENUE_RENAMED', `Renamed Venue "${venue.name}" to "${label}"`, actorId, { from: venue.name });
  },

  async setVenueActive(venue, active, actorId) {
    const { error } = await supabase.from('calendar_venues').update({ active }).eq('id', venue.id);
    if (error) throw new Error(error.message);
    await this.auditVenue(
      venue,
      active ? 'VENUE_SWITCHED_ON' : 'VENUE_SWITCHED_OFF',
      `Switched ${active ? 'on' : 'off'} Venue "${venue.name}"`,
      actorId,
    );
  },

  /** `ordered` is the full list in its new order; only Venues whose position changed are written. */
  async reorderVenues(ordered, actorId) {
    const changed = ordered.map((v, i) => ({ v, order: i + 1 })).filter(({ v, order }) => v.sort_order !== order);
    for (const { v, order } of changed) {
      const { error } = await supabase.from('calendar_venues').update({ sort_order: order }).eq('id', v.id);
      if (error) throw new Error(error.message);
    }
    if (changed.length) {
      await this.auditVenue(
        { id: ordered[0].id, name: ordered[0].name },
        'VENUES_REORDERED',
        `Reordered Venues: ${ordered.map((v) => v.name).join(', ')}`,
        actorId,
        { order: ordered.map((v) => v.name) },
      );
    }
  },

  /** A Venue with Activities is refused by the database; the message tells HR to switch it off instead. */
  async deleteVenue(venue, actorId) {
    const { data, error } = await supabase.from('calendar_venues').delete().eq('id', venue.id).select('id');
    if (error) {
      if (error.code === '23503') throw new Error('This Venue has Activities, so it cannot be deleted. Switch it off instead.');
      throw new Error(error.message);
    }
    if (!data?.length) throw new Error('Could not delete the Venue.');
    await this.auditVenue(venue, 'VENUE_DELETED', `Deleted Venue "${venue.name}"`, actorId);
  },

  /** The applicant's most recent Activity's Lead and Venue, or null when there is none. */
  async lastPicks(applicantId) {
    const { data, error } = await supabase
      .from('meeting_requests')
      .select('facilitator_id, venue_id')
      .eq('applicant_id', applicantId)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw new Error(error.message);
    const row = data?.[0];
    return row ? { facilitatorId: row.facilitator_id, venueId: row.venue_id } : null;
  },

  /**
   * Files an Activity. `startsAt` / `endsAt` are ISO instants (the form builds
   * them from a Manila date and times). Returns the saved request.
   */
  async fileRequest({ activityType = ACTIVITY_TYPE.MEETING, meetingType = MEETING_TYPE.ONSITE, meetingLink = null, venueId = null, startsAt, endsAt, facilitatorId, purpose, guests = [], participantIds = [], headId = null, days = null, groupTaskId = null, applicant }) {
    const { data: id, error } = await supabase.rpc('file_meeting_request', {
      p_activity_type: activityType,
      p_meeting_type: isMeeting(activityType) ? meetingType : null,
      p_meeting_link: isMeeting(activityType) && needsLink(meetingType) ? meetingLink : null,
      p_venue_id: isMeeting(activityType) && needsVenue(meetingType) ? venueId : null,
      p_starts_at: days?.[0]?.startsAt ?? startsAt,
      p_ends_at: days?.[0]?.endsAt ?? endsAt,
      p_days: days?.map((d) => ({ starts_at: d.startsAt, ends_at: d.endsAt })) ?? null,
      p_facilitator_id: facilitatorId,
      p_purpose: purpose,
      ...guestParams(guests),
      p_participant_ids: participantIds,
      p_head_id: headId,
      p_group_task_id: groupTaskId,
    });
    if (error) {
      if (error.code === EXCLUSION_VIOLATION) {
        throw new Error(await describeHolder({ venueId, startsAt, endsAt, days }));
      }
      throw new Error(error.message);
    }

    const request = await this.getRequest(id);
    await this.afterFiled(request, applicant);
    return request;
  },

  /**
   * Files a repeating Activity (#1592): every date in one go, or none. `dates` is the list the form showed,
   * [{ startsAt, endsAt, venueId? }]; a date with its own `venueId` uses it, the rest use `venueId`. `rule` is the
   * form's rule (activitySeries.js). The database names the date it refuses. Returns the series' anchor date
   * (the one that waits for HR) with `series_dates`, the number of dates saved.
   */
  async fileSeries({ activityType = ACTIVITY_TYPE.MEETING, meetingType = MEETING_TYPE.ONSITE, meetingLink = null, venueId = null, dates, rule, facilitatorId, purpose, guests = [], participantIds = [], applicant }) {
    const holdsVenue = isMeeting(activityType) && needsVenue(meetingType);
    const { data, error } = await supabase.rpc('file_activity_series', {
      p_dates: dates.map((d) => ({ starts_at: d.startsAt, ends_at: d.endsAt, ...(holdsVenue && d.venueId ? { venue_id: d.venueId } : {}) })),
      ...ruleParams(rule),
      p_activity_type: activityType,
      p_meeting_type: isMeeting(activityType) ? meetingType : null,
      p_meeting_link: isMeeting(activityType) && needsLink(meetingType) ? meetingLink : null,
      p_venue_id: holdsVenue ? venueId : null,
      p_facilitator_id: facilitatorId,
      p_purpose: purpose,
      ...guestParams(guests),
      p_participant_ids: participantIds,
    });
    if (error) throw new Error(error.message);

    const request = await this.getRequest(data.anchor_id);
    await this.afterFiled(request, applicant, { seriesDates: data.ids?.length ?? dates.length });
    return { ...request, series_dates: data.ids?.length ?? dates.length };
  },

  /**
   * Which of these dates are already held at their Venue (#1597): ONE call for the whole list. `items` are
   * [{ date, startsAt, endsAt, venueId }]; a date with no Venue is left out. `excludeSeriesId` leaves out one
   * series' own dates, for when that series is being changed. Returns [{ date, venueId, holder }], where
   * `holder` is the Activity that holds it ({ id, purpose, startsAt, endsAt, applicantName, venueName }).
   * A convenience only: the database rule still decides when the series is filed (ADR 0038).
   */
  async bookedDates({ items, excludeSeriesId = null }) {
    const wanted = items.filter((i) => i.venueId);
    if (!wanted.length) return [];
    const { data, error } = await supabase.rpc('activity_booked_dates', {
      p_items: wanted.map((i) => ({ starts_at: i.startsAt, ends_at: i.endsAt, venue_id: i.venueId })),
      p_exclude_series: excludeSeriesId,
    });
    if (error) throw new Error(error.message);
    return (data ?? []).map((r) => ({
      date: r.item_date,
      venueId: r.venue_id,
      holder: { id: r.holder_id, purpose: r.purpose, startsAt: r.starts_at, endsAt: r.ends_at, applicantName: r.applicant_name, venueName: r.venue_name },
    }));
  },

  /** Every date of the series a request belongs to, first to last, with its Venue and status. Empty for a single Activity. */
  async seriesDates(requestId) {
    const { data: one, error: e1 } = await supabase.from('meeting_requests').select('series_id').eq('id', requestId).maybeSingle();
    if (e1) throw new Error(e1.message);
    if (!one?.series_id) return [];
    const { data, error } = await supabase
      .from('meeting_requests')
      .select('id, starts_at, ends_at, status, series_anchor, series_changed, venue:calendar_venues(id, name)')
      .eq('series_id', one.series_id)
      .order('starts_at');
    if (error) throw new Error(error.message);
    return data ?? [];
  },

  /**
   * Audit line plus the notifications. An Activity that needs HR goes to HR's queue; any other is
   * already approved, so its Lead and Participants hear about it at once. A series is told once
   * (`seriesDates` is how many dates it holds).
   */
  async afterFiled(request, applicant, { seriesDates = null } = {}) {
    const applicantName = applicant?.name ?? request.applicant?.name ?? 'An employee';
    const when = activityWhen(request);
    const slot = slotText(request, when, seriesDates);
    // The Activity banner reads again (its own throttle applies): the person just filed something.
    signalActivityNotification();

    if (request.status === MEETING_STATUS.PENDING_HR) {
      if (!(await engineLive())) await notificationService.broadcastToRole(['HR', 'SUPER_ADMIN'], {
        type: 'MEETING_REQUEST',
        title: 'Activity awaiting approval',
        message: `${applicantName} requested ${slot}: ${request.purpose}`,
        reference_id: request.id,
        sender_id: request.applicant_id,
      });
    } else if (request.status === MEETING_STATUS.APPROVED) {
      await this.notifyApproved(request, slot, request.applicant_id);
    }

    await this.mirrorEvent({
      request,
      action: 'FILED',
      content: `${applicantName} filed an Activity for ${slot}`,
      authorId: request.applicant_id,
      metadata: { event: 'MEETING_REQUEST_FILED', status: request.status },
    });
  },

  /**
   * Tells people "You're on an Activity" when it goes onto the Calendar (#1063): the type, the date or
   * dates, the time and who scheduled it. By default that is the Lead and every Participant; `only` narrows
   * it to the people an edit just added. The person filing is never told. The type stays MEETING_APPROVED
   * so older notifications still open.
   */
  async notifyApproved(request, slot, senderId, { only = null } = {}) {
    const invited = new Set(only ?? [request.facilitator_id, ...(request.participants ?? []).map((p) => p.employee_id)]);
    invited.delete(request.applicant_id);
    invited.delete(null);
    invited.delete(undefined);
    const typeLabel = ACTIVITY_TYPE_LABEL[request.activity_type] ?? 'Activity';
    const scheduler = request.applicant?.name ?? 'Someone';
    for (const recipient_id of invited) {
      await notificationService.createNotification({
        recipient_id,
        sender_id: senderId ?? null,
        type: 'MEETING_APPROVED',
        title: "You're on an Activity",
        message: `${typeLabel}: ${slot}: ${request.purpose}. Scheduled by ${scheduler}.`,
        reference_id: request.id,
      });
    }
  },

  /** Every event is also written to the system audit log under MEETING_REQUEST (shown in HR's Activity Log). */
  async mirrorEvent({ request, action, content, authorId, metadata = {} }) {
    await systemAuditLogService.addSystemEvent(
      'MEETING_REQUEST',
      request.id,
      content,
      { action, ...metadata },
      authorId,
    );
  },

  /** One request with its Venue, people and history. */
  async getRequest(id) {
    const { data, error } = await supabase.from('meeting_requests').select(REQUEST_SELECT).eq('id', id).single();
    if (error) throw new Error(error.message);
    const events = await loadEvents([id]);
    return { ...data, events };
  },

  /**
   * #1250: the Group Task's live Activity (not declined or cancelled; pending and returned count), with its days,
   * or null. The button in the Group Task window reads this.
   */
  async liveGroupTaskActivity(groupTaskId) {
    const { data, error } = await supabase
      .from('meeting_requests')
      .select('id, status, days:meeting_request_days(id, starts_at, ends_at)')
      .eq('group_task_id', groupTaskId)
      .not('status', 'in', '(DECLINED,CANCELLED)')
      .limit(1);
    if (error) throw new Error(error.message);
    return data?.[0] ?? null;
  },

  /** True when the signed-in viewer's own read rule on committee_tasks returns this Group Task. */
  async groupTaskOpenable(groupTaskId) {
    const { data, error } = await supabase.from('committee_tasks').select('id').eq('id', groupTaskId).limit(1);
    if (error) throw new Error(error.message);
    return (data?.length ?? 0) > 0;
  },

  /**
   * Requests where the employee is the applicant, the Lead or a Participant, newest first. A 400-date series is 400
   * rows, so every read is paged (the API returns at most 1000 rows a call) and the ids of the Participant reads go in
   * chunks, never all in one URL.
   */
  async listMine(employeeId) {
    const byId = new Map();
    const add = (rows) => rows.forEach((row) => byId.set(row.id, row));
    const mine = (column) => () => supabase.from('meeting_requests').select(REQUEST_SELECT).eq(column, employeeId).order('starts_at', { ascending: false }).order('id');
    add(await readPages(mine('applicant_id')));
    add(await readPages(mine('facilitator_id')));

    const asParticipant = await readPages(() => supabase.from('meeting_request_participants').select('request_id').eq('employee_id', employeeId).order('request_id'));
    const wanted = [...new Set(asParticipant.map((p) => p.request_id))].filter((id) => !byId.has(id));
    const chunks = [];
    for (let i = 0; i < wanted.length; i += MINE_CHUNK) chunks.push(wanted.slice(i, i + MINE_CHUNK));
    const invited = await Promise.all(chunks.map(async (ids) => {
      const { data, error } = await supabase.from('meeting_requests').select(REQUEST_SELECT).in('id', ids);
      if (error) throw new Error(error.message);
      return data ?? [];
    }));
    invited.forEach(add);
    return collapseSeries([...byId.values()]);
  },

  /**
   * Requests waiting on HR (#748). Only HR and Super Admins have a queue. Every approver sees the
   * same list and count (#1063): what HR or a Super Admin files is approved on filing, so nothing of
   * their own is left waiting to be hidden.
   */
  async listPendingForApprover({ isHr = false, isSuperAdmin = false } = {}) {
    const rows = await pendingRows({ isHr, isSuperAdmin });
    if (!rows.length) return rows;
    // The panel's History and the queue's Waiting time (#1085) both read the events, so the list carries them.
    const events = await loadEvents(rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, events: events.filter((e) => e.request_id === r.id) }));
  },

  /** The count behind the sidebar badge (same filter as the queue). */
  async countPendingForApprover(args) {
    return pendingCount(args);
  },

  /**
   * Applicant edit before the start (#628). Pending-HR and approved requests go back to the head;
   * the head is told, and the Lead and Participants when it was approved.
   */
  async editRequest({ requestId, activityType = ACTIVITY_TYPE.MEETING, meetingType = MEETING_TYPE.ONSITE, meetingLink = null, venueId = null, startsAt, endsAt, facilitatorId, purpose, guests = [], participantIds = [], headId = null, days = null, actor }) {
    const { data, error } = await supabase.rpc('edit_meeting_request', {
      p_request_id: requestId,
      p_activity_type: activityType,
      p_meeting_type: isMeeting(activityType) ? meetingType : null,
      p_meeting_link: isMeeting(activityType) && needsLink(meetingType) ? meetingLink : null,
      p_venue_id: isMeeting(activityType) && needsVenue(meetingType) ? venueId : null,
      p_starts_at: days?.[0]?.startsAt ?? startsAt,
      p_ends_at: days?.[0]?.endsAt ?? endsAt,
      p_days: days?.map((d) => ({ starts_at: d.startsAt, ends_at: d.endsAt })) ?? null,
      p_facilitator_id: facilitatorId,
      p_purpose: purpose,
      ...guestParams(guests),
      p_participant_ids: participantIds,
      p_head_id: headId,
    });
    if (error) {
      if (error.code === EXCLUSION_VIOLATION) throw new Error(await describeHolder({ venueId, startsAt, endsAt, days }));
      throw new Error(error.message);
    }
    // Nothing differed (#1084): the status stays, the database wrote no event, so there is nothing to tell anyone.
    if (data?.action === 'NO_CHANGE') return data;
    await this.afterChange(data, { actor });
    return data;
  },

  /**
   * "This and the following" (#1602): the chosen date and every later live date of its series are replaced by the
   * new dates (a new series, or one single Activity when one date is left), in one database call. `dates` are
   * [{ startsAt, endsAt, venueId? }] from the chosen day on; `rule` is the form's rule (null when only one date is left).
   * Each person is told once, whatever the number of dates. Returns the database result (id = the new anchor).
   */
  async changeSeriesFrom({ requestId, activityType = ACTIVITY_TYPE.MEETING, meetingType = MEETING_TYPE.ONSITE, meetingLink = null, venueId = null, dates, rule = null, facilitatorId, purpose, guests = [], participantIds = [], actor }) {
    const holdsVenue = isMeeting(activityType) && needsVenue(meetingType);
    const { data, error } = await supabase.rpc('change_activity_series_from', {
      p_request_id: requestId,
      p_dates: dates.map((d) => ({ starts_at: d.startsAt, ends_at: d.endsAt, ...(holdsVenue && d.venueId ? { venue_id: d.venueId } : {}) })),
      p_unit: rule?.unit ?? null,
      p_every: rule ? Math.max(1, Math.trunc(Number(rule.every) || 1)) : null,
      p_weekdays: rule?.unit === 'week' ? (rule.weekdays ?? []) : [],
      p_ends_on: rule?.ends?.kind === 'on' ? rule.ends.date : null,
      p_ends_after: rule?.ends?.kind === 'after' ? Math.trunc(Number(rule.ends.count)) : null,
      p_activity_type: activityType,
      p_meeting_type: isMeeting(activityType) ? meetingType : null,
      p_meeting_link: isMeeting(activityType) && needsLink(meetingType) ? meetingLink : null,
      p_venue_id: holdsVenue ? venueId : null,
      p_facilitator_id: facilitatorId,
      p_purpose: purpose,
      ...guestParams(guests),
      p_participant_ids: participantIds,
    });
    if (error) throw new Error(error.message);
    await this.afterChange(data, { actor });
    // A new series that waits for HR is a new item for HR, even when the old one was waiting too.
    if (data.to_status === MEETING_STATUS.PENDING_HR && data.from_status === MEETING_STATUS.PENDING_HR && !(await engineLive())) {
      const request = await this.getRequest(data.id);
      await notificationService.broadcastToRole(['HR', 'SUPER_ADMIN'], {
        type: 'MEETING_REQUEST',
        title: 'Activity awaiting approval',
        message: `${actor?.name ?? 'An employee'} requested ${slotText(request, activityWhen(request), data.series_dates)}: ${request.purpose}`,
        reference_id: request.id,
        sender_id: actor?.id ?? null,
      });
    }
    return data;
  },

  /**
   * "Send again" on a returned series (#1602): the form's changes go to every returned date still ahead and the whole
   * series goes back to HR, in one database call that is all or nothing. Each other date keeps its own day and takes
   * the form's times; it takes the form's Venue only when the Venue was changed. One notice per person.
   */
  async resendSeries({ requestId, activityType = ACTIVITY_TYPE.MEETING, meetingType = MEETING_TYPE.ONSITE, meetingLink = null, venueId = null, startsAt, endsAt, facilitatorId, purpose, guests = [], participantIds = [], actor }) {
    const { data, error } = await supabase.rpc('resend_activity_series', {
      p_request_id: requestId,
      p_activity_type: activityType,
      p_meeting_type: isMeeting(activityType) ? meetingType : null,
      p_meeting_link: isMeeting(activityType) && needsLink(meetingType) ? meetingLink : null,
      p_venue_id: isMeeting(activityType) && needsVenue(meetingType) ? venueId : null,
      p_starts_at: startsAt,
      p_ends_at: endsAt,
      p_facilitator_id: facilitatorId,
      p_purpose: purpose,
      ...guestParams(guests),
      p_participant_ids: participantIds,
    });
    if (error) throw new Error(error.message);
    await this.afterChange(data, { actor });
    return data;
  },

  /** Applicant sends a returned request again. */
  async resend({ requestId, actor }) {
    const { data, error } = await supabase.rpc('resend_meeting_request', { p_request_id: requestId });
    if (error) throw new Error(error.message);
    await this.afterChange(data, { actor });
    return data;
  },

  /** The applicant cancels (reason optional); HR / Super Admin cancel with a required reason. */
  async cancel({ requestId, reason = '', actor }) {
    const { data, error } = await supabase.rpc('cancel_meeting_request', {
      p_request_id: requestId,
      p_reason: reason || null,
    });
    if (error) throw new Error(error.message);
    await this.afterChange(data, { note: reason, actor });
    return data;
  },

  /**
   * "This and the following" for a cancel (#1602): this date and every later live date of its series, in one call
   * (the filer, or HR with a reason). Each person is told once.
   */
  async cancelSeriesFrom({ requestId, reason = '', actor }) {
    const { data, error } = await supabase.rpc('cancel_activity_series_from', { p_request_id: requestId, p_reason: reason || null });
    if (error) throw new Error(error.message);
    await this.afterChange(data, { note: reason, actor });
    return data;
  },

  /**
   * #1254: the Group Task is already Cancelled; cancel its live Activity too (anyone who may cancel the
   * Group Task, whoever filed it). The reason is fixed by the database.
   */
  async cancelForGroupTask({ groupTaskId, actor }) {
    const { data, error } = await supabase.rpc('cancel_group_task_activity', { p_group_task_id: groupTaskId });
    if (error) throw new Error(error.message);
    await this.afterChange(data, { note: 'Group Task cancelled', actor });
    return data;
  },

  /**
   * Notifications and the audit line for an edit, a resend or a cancel (the event row was written
   * by the database).
   *   - the head, when it lands back with them (HR when it lands at the HR step)
   *   - the Lead and Participants, when an approved request is changed or cancelled
   *   - the applicant, when HR cancels
   */
  async afterChange(result, { note = '', actor } = {}) {
    const request = await this.getRequest(result.id);
    const when = activityWhen(request);
    const slot = slotText(request, when, result.series_dates);
    const actorName = actor?.name ?? 'Someone';
    const senderId = actor?.id ?? null;
    // The Activity banner reads again (its own throttle applies): an edit, a cancel or a resend changes what is on today.
    signalActivityNotification();
    const cancelled = result.to_status === MEETING_STATUS.CANCELLED;
    // "This and the following" can replace approved dates after a date that was not approved itself: the people of
    // those dates are told too (the database says who), each once.
    const laterApproved = Number(result.approved_dates ?? 0) > 0;
    const wasApproved = result.from_status === MEETING_STATUS.APPROVED || laterApproved;
    const changed = Object.keys(result.changed_fields ?? {});
    const withNote = note ? ` Reason: ${note}` : '';

    if (!cancelled && [MEETING_STATUS.PENDING_HEAD, MEETING_STATUS.PENDING_HR].includes(result.to_status) && result.to_status !== result.from_status) {
      const message = `${actorName} ${result.action === 'RESENT' ? 'sent again' : 'changed'}: ${slot}: ${request.purpose}`;
      const base = { type: 'MEETING_REQUEST', title: 'Activity back for approval', message, reference_id: request.id, sender_id: senderId };
      if (result.to_status === MEETING_STATUS.PENDING_HR) {
        // Live: the engine opened a new round and told HR.
        if (!(await engineLive())) await notificationService.broadcastToRole(['HR', 'SUPER_ADMIN'], base);
      }
      else if (request.head_id) await notificationService.createNotification({ ...base, recipient_id: request.head_id });
    }

    // An edit that makes an Activity approved on the spot (it no longer needs HR) tells people it is on.
    if (result.action === 'EDITED' && result.to_status === MEETING_STATUS.APPROVED && !wasApproved) {
      await this.notifyApproved(request, slot, senderId);
    }

    if (wasApproved && (cancelled || result.action === 'EDITED')) {
      const invited = new Set([
        request.facilitator_id,
        result.old_facilitator_id,
        ...(request.participants ?? []).map((p) => p.employee_id),
        ...(result.old_participant_ids ?? []),
        ...(result.approved_people ?? []),
      ]);
      invited.delete(request.applicant_id);
      invited.delete(null);
      invited.delete(undefined);
      // Someone an edit just added is told they are on it, not that "an Activity changed".
      if (!cancelled) {
        const before = new Set([result.old_facilitator_id, ...(result.old_participant_ids ?? []), ...(result.approved_people ?? [])]);
        const added = [...invited].filter((id) => !before.has(id) && id !== request.applicant_id);
        if (added.length) await this.notifyApproved(request, slot, senderId, { only: added });
        for (const id of added) invited.delete(id);
      }
      for (const recipient_id of invited) {
        await notificationService.createNotification({
          recipient_id,
          sender_id: senderId,
          type: cancelled ? 'MEETING_CANCELLED' : 'MEETING_CHANGED',
          title: cancelled ? 'Activity cancelled' : 'Activity changed',
          message: `${slot}: ${request.purpose}.${withNote}`,
          reference_id: request.id,
        });
      }
    }

    if (result.action === 'HR_CANCELLED') {
      await notificationService.createNotification({
        recipient_id: request.applicant_id,
        sender_id: senderId,
        type: 'MEETING_REQUEST_DECISION',
        title: 'Activity cancelled by HR',
        message: `${actorName} cancelled your Activity for ${slot}.${withNote}`,
        reference_id: request.id,
      });
    }

    // #1254: the filer is told too when the Group Task's cancel took their Activity with it.
    if (result.action === 'GROUP_TASK_CANCELLED' && request.applicant_id !== senderId) {
      await notificationService.createNotification({
        recipient_id: request.applicant_id,
        sender_id: senderId,
        type: 'MEETING_CANCELLED',
        title: 'Activity cancelled',
        message: `${slot}: ${request.purpose}.${withNote}`,
        reference_id: request.id,
      });
    }

    const verb = { EDITED: 'edited', RESENT: 'sent again', CANCELLED: 'cancelled', HR_CANCELLED: 'cancelled', GROUP_TASK_CANCELLED: 'cancelled' }[result.action] ?? 'updated';
    await this.mirrorEvent({
      request,
      action: result.action,
      content: `${actorName} ${verb} the Activity for ${slot}.${withNote}${changed.length ? ` Changed: ${changed.join(', ')}.` : ''}`,
      authorId: senderId,
      metadata: {
        event: `MEETING_REQUEST_${result.action}`,
        from: result.from_status,
        to: result.to_status,
        changed_fields: result.changed_fields ?? null,
        note: note || null,
      },
    });
  },

  /** decision: 'APPROVE' | 'DECLINE' | 'RETURN'. Decline and return need a note. */
  async decide({ requestId, decision, note = '', actor }) {
    const { data, error } = await supabase.rpc('decide_meeting_request', {
      p_request_id: requestId,
      p_decision: decision,
      p_note: note || null,
    });
    if (error) throw new Error(error.message);
    await this.afterDecision(data, { note, actor });
    return data;
  },

  /**
   * Notifications and the audit line for one transition. The event row was written by the database;
   * this mirrors it into the system audit log under MEETING_REQUEST.
   *   - HR, when it reaches the HR step
   *   - the applicant, on every decision and return
   *   - the Lead and Participants, when it is approved
   */
  async afterDecision(result, { note = '', actor } = {}) {
    const request = await this.getRequest(result.id);
    const when = activityWhen(request);
    const slot = slotText(request, when, result.series_dates);
    const actorName = actor?.name ?? 'Someone';
    const senderId = actor?.id ?? null;
    const verb = DECISION_VERB[result.action] ?? 'updated';
    const withNote = note ? ` Note: ${note}` : '';

    // Live: the engine told the person who filed it and the Lead and Participants, and wrote the audit line.
    if (await engineLive()) return;

    if (result.to_status === MEETING_STATUS.PENDING_HR) {
      await notificationService.broadcastToRole(['HR', 'SUPER_ADMIN'], {
        type: 'MEETING_REQUEST',
        title: 'Activity awaiting HR',
        message: `${request.applicant?.name ?? 'An employee'} requested ${slot}: ${request.purpose}`,
        reference_id: request.id,
        sender_id: senderId,
      });
    }

    await notificationService.createNotification({
      recipient_id: request.applicant_id,
      sender_id: senderId,
      type: 'MEETING_REQUEST_DECISION',
      title: `Activity ${MEETING_STATUS_LABEL[result.to_status]?.toLowerCase() ?? 'updated'}`,
      message: `${actorName} ${verb} your Activity for ${slot}.${withNote}`,
      reference_id: request.id,
    });

    if (result.to_status === MEETING_STATUS.APPROVED) await this.notifyApproved(request, slot, senderId);

    await this.mirrorEvent({
      request,
      action: result.action,
      content: `${actorName} ${verb} the Activity for ${slot}.${withNote}`,
      authorId: senderId,
      metadata: { event: `MEETING_REQUEST_${result.action}`, from: result.from_status, to: result.to_status, note: note || null },
    });
  },
};
