import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { BookmarkPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldBox } from '@/components/ui/FieldBox';
import { SelectField } from '@/components/ui/SelectField';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useAuth } from '@/context/AuthContext';
import { activityTemplateService } from '@/services/activityTemplateService';
import { ACTIVITY_TYPE, meetingRequestService, requestDays } from '@/services/meetingRequestService';
import { getPermissionContext } from '@/utils/permissions';
import { canChangeTemplate, lengthBetween, templateFields } from '@/utils/activityTemplates';
import { manilaTime } from '@/lib/manilaDate.js';

import { TEMPLATES_KEY } from './templatesKey.js';

const NEW_TEMPLATE = 'new';

/**
 * "Save as template" (#1593): asks for a name, then keeps the Activity type, purpose, Venue, meeting type, meeting link,
 * Participants and length. `draft` is what templateFields() takes, or null while the form cannot be saved as one
 * (`why` says what is missing). HR and Super Admins also see "Share with everyone".
 * A viewer who can change a template may instead update it with this form (a new name is optional): the owner for a
 * private one, HR or a Super Admin for a shared one (#1584 review, story 35).
 * `lazy` keeps the button on while the draft is still being read (a filed Activity): it opens at once and Save waits for the draft.
 */
export default function SaveAsTemplate({ draft, why, label = 'Save as template', variant = 'outline', size = 'sm', lazy = false, onOpen }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const ctx = getPermissionContext(user);
  const canShare = ctx.isHr || ctx.isSuperAdmin;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [target, setTarget] = useState(NEW_TEMPLATE);

  const { data: templates = [] } = useQuery({ queryKey: TEMPLATES_KEY, queryFn: () => activityTemplateService.list(), enabled: open, retry: false });
  const changeable = templates.filter((t) => canChangeTemplate(t, user, { isHr: ctx.isHr, isSuperAdmin: ctx.isSuperAdmin }));
  const replacing = target !== NEW_TEMPLATE && changeable.some((t) => t.id === target);

  const done = (message) => {
    toast.success(message);
    queryClient.invalidateQueries({ queryKey: TEMPLATES_KEY });
    setOpen(false);
    setName('');
    setShared(false);
    setTarget(NEW_TEMPLATE);
  };
  const save = useMutation({
    mutationFn: () =>
      replacing
        ? activityTemplateService.update(target, { name, fields: templateFields(draft) })
        : activityTemplateService.create({ ownerId: user.id, name, shared: canShare && shared, fields: templateFields(draft) }),
    onSuccess: () => done(replacing ? 'Template updated.' : shared ? 'Template saved and shared.' : 'Template saved.'),
    onError: (err) => toast.error(err.message),
  });

  const blocked = lazy ? false : !draft;
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={blocked}
        title={blocked ? why : undefined}
        onClick={() => {
          onOpen?.();
          setOpen(true);
        }}
      >
        <BookmarkPlus size={14} />
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Save as template"
        description={draft ? 'It keeps the type, purpose, Venue, meeting type, link, Participants and length. You set the date each time.' : why}
        confirmLabel={save.isPending ? 'Saving…' : replacing ? 'Update template' : 'Save template'}
        confirmDisabled={!draft || (!replacing && !name.trim()) || save.isPending}
        onConfirm={() => save.mutate()}
      >
        <div className="flex flex-col gap-3">
          {changeable.length > 0 && (
            <div>
              <FieldBox label="Save as" className="mb-1.5 block" />
              <SelectField
                value={target}
                onChange={setTarget}
                options={[{ value: NEW_TEMPLATE, label: 'A new template' }, ...changeable.map((t) => ({ value: t.id, label: `Update: ${t.name}${t.shared ? ' (shared)' : ''}` }))]}
                className="w-full"
              />
            </div>
          )}
          <div>
            <FieldBox label={replacing ? 'New name (optional)' : 'Template name'} required={!replacing} className="mb-1.5 block" />
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={replacing ? 'Keep the name it has' : 'e.g. Weekly sales meeting'} containerClassName="w-full" />
          </div>
          {canShare && !replacing && (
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

/** "Save as template" on a filed Activity: always on; it reads the saved Activity when pressed, so the list stays light. */
export function SaveFiledAsTemplate({ requestId, activityType, size }) {
  const [wanted, setWanted] = useState(false);
  const { data: full, isError } = useQuery({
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
  const why = isError ? 'The Activity could not be read. Close this and try again.' : full ? 'This Activity has no time that can be kept as a length.' : 'Loading the Activity…';
  return <SaveAsTemplate draft={draft} why={why} size={size} lazy onOpen={() => setWanted(true)} />;
}
