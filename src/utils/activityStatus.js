import { getPermissionContext } from './permissions';

/**
 * An Activity's Status (CONTEXT.md, Status): how it went, in the team's own words ("Delivered", "Done").
 * Not its Approval. The database holds the same rules (set_activity_status); these say them before the click.
 */

/** The Approval's words. Typed as a Status they are refused: an Activity that did not happen is cancelled instead. */
export const APPROVAL_WORDS = ['approved', 'approve', 'pending', 'returned', 'declined', 'decline', 'cancelled', 'canceled', 'cancel'];
export const STATUS_MAX = 60;
export const STATUS_NOTE_MAX = 300;

/** The Status as the database keeps it: trimmed, one space between words. */
export const cleanStatus = (text) => String(text ?? '').trim().replace(/\s+/g, ' ');

/** The typed word when it is one of the Approval's words, else null. */
export function approvalWordClash(text) {
  const word = cleanStatus(text);
  return word && APPROVAL_WORDS.includes(word.toLowerCase()) ? word : null;
}

export const approvalWordMessage = (word) =>
  `“${word}” is the Activity’s approval, not a Status. If it did not happen, cancel the Activity instead.`;

/** A declined or cancelled Activity did not happen, so it carries no Status. */
export const statusAllowed = (stage) => stage !== 'DECLINED' && stage !== 'CANCELLED';

/** Who may set it: the person who filed it, its Lead, its Participants, HR and Super Admins. */
export function canSetActivityStatus({ user, stage, applicantId, facilitatorId, participantIds = [] }) {
  if (!user?.id || !statusAllowed(stage)) return false;
  const { isHr, isSuperAdmin } = getPermissionContext(user);
  return isHr || isSuperAdmin || [applicantId, facilitatorId, ...participantIds].includes(user.id);
}

/** The toast after a save: who heard about it. */
export function toldText(count) {
  if (!count) return 'Status saved.';
  return `Status saved. ${count} ${count === 1 ? 'person is' : 'people are'} told.`;
}

/**
 * The words offered while typing: the most used first, those that contain what is typed, never the exact
 * word already typed. With nothing typed, the most used ones.
 */
export function suggestWords(words, typed, limit = 6) {
  const t = cleanStatus(typed).toLowerCase();
  const pool = (words ?? []).map((w) => w.word ?? w);
  return (t ? pool.filter((w) => w.toLowerCase().includes(t) && w.toLowerCase() !== t) : pool).slice(0, limit);
}

/** True when the typed word is not on the shared list yet. */
export const isNewWord = (words, typed) => {
  const t = cleanStatus(typed).toLowerCase();
  return Boolean(t) && !(words ?? []).some((w) => (w.word ?? w).toLowerCase() === t);
};
