import { describe, expect, it } from 'vitest';
import { dueLineText, isFinishedDue, isOverdue, taskStatusLabel } from './dueDate.js';

const due = (task_status, manila_date = '2026-03-10') => ({ kind: 'GROUP_TASK_DUE', title: 'Stand', manila_date, details: { task_status } });

describe('a Due Date', () => {
  it('is overdue from the day after it, in Manila', () => {
    expect(isOverdue(due('ACTIVE'), '2026-03-10')).toBe(false);
    expect(isOverdue(due('ACTIVE'), '2026-03-11')).toBe(true);
  });

  it('is never overdue once handed in or finished', () => {
    for (const status of ['AWAITING_EVALUATION', 'HR_PENDING', 'HR_VERIFIED']) expect(isOverdue(due(status), '2026-04-01')).toBe(false);
    expect(isFinishedDue(due('HR_PENDING'))).toBe(true);
    expect(isFinishedDue(due('AWAITING_EVALUATION'))).toBe(false);
  });

  it('names the status the way the Group Task screens do', () => {
    expect(taskStatusLabel(due('HR_VERIFIED'))).toBe('Completed');
    expect(taskStatusLabel(due('AWAITING_EVALUATION'))).toBe('Awaiting Evaluation');
    expect(dueLineText(due('HR_VERIFIED'))).toBe('Due: Stand');
  });
});
