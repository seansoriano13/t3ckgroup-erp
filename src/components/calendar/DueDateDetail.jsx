import { SlideOverBody } from '@/components/ui/SlideOver';
import { DetailRow, DetailSection, PersonChip } from '@/components/ui/DetailParts';
import { Button } from '@/components/ui/button';
import { openRecordWindow } from '@/utils/recordLink';
import { formatEntryDate } from './entryFormat.js';
import { isOverdue } from './dueDate.js';

/**
 * A Group Task's Due Date (#1840): when, whether it is overdue, the members, and the way into the task.
 * The title and status are the panel's header. The database sends the entry only to people who can open the
 * task, so the button needs no check of its own.
 */
export default function DueDateDetail({ entry }) {
  const members = entry.details?.members ?? [];
  return (
    <SlideOverBody>
      <DetailSection title="Group Task">
        <dl>
          <DetailRow label="Due Date">{formatEntryDate(entry)}</DetailRow>
          {isOverdue(entry) && <DetailRow label="Overdue">The Due Date has passed and the task is not finished.</DetailRow>}
        </dl>
      </DetailSection>
      <DetailSection title="Members">
        {members.length === 0 ? (
          <p className="text-sm text-muted-foreground">No members.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {members.map((m) => (
              <PersonChip key={m.id} person={{ id: m.id, name: m.name, dept: m.department }} />
            ))}
          </div>
        )}
      </DetailSection>
      <Button type="button" variant="outline" size="sm" onClick={() => openRecordWindow({ id: entry.id, type: 'GROUP_TASK' })}>
        Open Group Task
      </Button>
    </SlideOverBody>
  );
}
