import { describe, expect, it } from 'vitest';
import { approvalWordClash, canSetActivityStatus, cleanStatus, isNewWord, suggestWords, toldText } from './activityStatus';

/**
 * An Activity's Status is free text in the team's words, offered back to everyone once used. It is never the
 * Approval's word: "Cancelled" typed as a Status would tell the Calendar the opposite of what happened.
 */
describe('Activity Status rules', () => {
  it('keeps a Status trimmed, with one space between words', () => {
    expect(cleanStatus('  Shipped   (Supplier to  Forwarder) ')).toBe('Shipped (Supplier to Forwarder)');
  });

  it.each(['Approved', ' cancelled ', 'CANCEL', 'Pending', 'declined', 'Returned'])('refuses the Approval word %s', (word) => {
    expect(approvalWordClash(word)).toBe(word.trim());
  });

  it.each(['Delivered', 'Done', 'Not delivered', 'Cancelled by supplier'])('takes %s', (word) => {
    expect(approvalWordClash(word)).toBeNull();
  });

  it('offers the most used words that contain what is typed, not the word itself', () => {
    const words = [{ word: 'Delivered' }, { word: 'Done' }, { word: 'Partly delivered' }, { word: 'In transit' }];
    expect(suggestWords(words, '')).toEqual(['Delivered', 'Done', 'Partly delivered', 'In transit']);
    expect(suggestWords(words, 'deliv')).toEqual(['Delivered', 'Partly delivered']);
    expect(suggestWords(words, 'delivered')).toEqual(['Partly delivered']);
    expect(isNewWord(words, 'delivered')).toBe(false);
    expect(isNewWord(words, 'Collected already')).toBe(true);
  });

  it('lets the people on the Activity, HR and Super Admins set it, never on a declined or cancelled one', () => {
    const on = { stage: 'APPROVED', applicantId: 'filer', facilitatorId: 'lead', participantIds: ['p1'] };
    expect(canSetActivityStatus({ ...on, user: { id: 'filer' } })).toBe(true);
    expect(canSetActivityStatus({ ...on, user: { id: 'lead' } })).toBe(true);
    expect(canSetActivityStatus({ ...on, user: { id: 'p1' } })).toBe(true);
    expect(canSetActivityStatus({ ...on, user: { id: 'hr', accessRights: { hr: 'full' } } })).toBe(true);
    expect(canSetActivityStatus({ ...on, user: { id: 'boss', accessRights: { super_admin: 'full' } } })).toBe(true);
    expect(canSetActivityStatus({ ...on, user: { id: 'someone' } })).toBe(false);
    expect(canSetActivityStatus({ ...on, stage: 'PENDING_HR', user: { id: 'filer' } })).toBe(true);
    expect(canSetActivityStatus({ ...on, stage: 'CANCELLED', user: { id: 'filer' } })).toBe(false);
    expect(canSetActivityStatus({ ...on, stage: 'DECLINED', user: { id: 'hr', accessRights: { hr: 'full' } } })).toBe(false);
  });

  it('says how many people heard about it', () => {
    expect(toldText(0)).toBe('Status saved.');
    expect(toldText(1)).toBe('Status saved. 1 person is told.');
    expect(toldText(3)).toBe('Status saved. 3 people are told.');
  });
});
