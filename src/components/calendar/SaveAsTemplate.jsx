import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { BookmarkPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldBox } from '@/components/ui/FieldBox';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useAuth } from '@/context/AuthContext';
import { activityTemplateService } from '@/services/activityTemplateService';
import { ACTIVITY_TYPE, meetingRequestService, requestDays } from '@/services/meetingRequestService';
import { getPermissionContext } from '@/utils/permissions';
import { lengthBetween, templateFields } from '@/utils/activityTemplates';
import { manilaTime } from '@/lib/manilaDate.js';

import { TEMPLATES_KEY } from './templatesKey.js';

/**
 * "Save as template" (#1593): asks for a name, then keeps the Activity type, purpose, Venue, meeting type, meeting link,
 * Participants and length. `draft` is what templateFields() takes, or null while the form cannot be saved as one
 * (`why` says what is missing). HR and Super Admins also see "Share with everyone".
 */
export default function SaveAsTemplate({ draft, why, label = 'Save as template', variant = 'outline' }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const ctx = getPermissionContext(user);
  const canShare = ctx.isHr || ctx.isSuperAdmin;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);

  const save = useMutation({
    mutationFn: () => activityTemplateService.create({ ownerId: user.id, name, shared: canShare && shared, fields: templateFields(draft) }),
    onSuccess: () => {
      toast.success(shared ? 'Template saved and shared.' : 'Template saved.');
      queryClient.invalidateQueries({ queryKey: TEMPLATES_KEY });
      setOpen(false);
      setName('');
      setShared(false);
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <>
      <Button type="button" variant={variant} size="sm" disabled={!draft} title={!draft ? why : undefined} onClick={() => setOpen(true)}>
        <BookmarkPlus size={14} />
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Save as template"
        description="It keeps the type, purpose, Venue, meeting type, link, Participants and length. You set the date each time."
        confirmLabel={save.isPending ? 'Saving…' : 'Save template'}
        confirmDisabled={!name.trim() || save.isPending}
        onConfirm={() => save.mutate()}
      >
        <div className="flex flex-col gap-3">
          <div>
            <FieldBox label="Template name" required className="mb-1.5 block" />
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Weekly sales meeting" containerClassName="w-full" />
          </div>
          {canShare && (
            <FieldBox inline label="Share with everyone">
              <Checkbox checked={shared} onCheckedChange={(v) => setShared(Boolean(v))} />
              <span className="text-sm">Share with everyone</span>
            </FieldBox>
          )}
        </div>
      </ConfirmDialog>
    </>
  );
}

/** "Save as template" on a filed Activity: reads the saved Activity when pressed, so the list stays light. */
export function SaveFiledAsTemplate({ requestId, activityType }) {
  const [wanted, setWanted] = useState(false);
  const { data: full } = useQuery({
    queryKey: ['meeting-requests', 'one', requestId],
    queryFn: () => meetingRequestService.getRequest(requestId),
    enabled: wanted,
  });
  if (activityType === ACTIVITY_TYPE.GROUP_TASK) return null;
  const day = full ? requestDays(full)[0] : null;
  const length = day ? lengthBetween(manilaTime(day.starts_at), manilaTime(day.ends_at)) : null;
  const draft = full && length
    ? {
        activityType: full.activity_type,
        purpose: full.purpose,
        venueId: full.venue_id,
        meetingType: full.meeting_type,
        meetingLink: full.meeting_link,
        participantIds: (full.participants ?? []).map((p) => p.employee_id),
        length,
      }
    : null;
  return (
    <div onPointerEnter={() => setWanted(true)} onFocusCapture={() => setWanted(true)}>
      <SaveAsTemplate draft={draft} why="Loading the Activity…" />
    </div>
  );
}
