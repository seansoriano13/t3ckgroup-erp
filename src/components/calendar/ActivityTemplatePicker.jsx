import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { LayoutTemplate, Trash2, Share2, Lock, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Input } from '@/components/ui/input';
import { FieldBox } from '@/components/ui/FieldBox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/context/AuthContext';
import { useEmployees } from '@/hooks/useEmployees';
import { activityTemplateService } from '@/services/activityTemplateService';
import { ACTIVITY_TYPE_LABEL, MEETING_TYPE_LABEL, meetingRequestService } from '@/services/meetingRequestService';
import { getPermissionContext } from '@/utils/permissions';
import { applyTemplate, canChangeTemplate, templateProblem } from '@/utils/activityTemplates';
import { TEMPLATES_KEY } from './templatesKey.js';

const summary = (t) =>
  [ACTIVITY_TYPE_LABEL[t.activity_type] ?? t.activity_type, t.meeting_type ? MEETING_TYPE_LABEL[t.meeting_type] : null, `${t.length_minutes} min`, (t.participant_ids ?? []).length ? `${t.participant_ids.length} Participants` : null]
    .filter(Boolean)
    .join(' · ');

/**
 * "Use a template" on the Activity form (#1593). Lists the viewer's own templates and, apart, the ones shared with everyone.
 * A template the viewer cannot file shows disabled with the reason. Picking one calls `onApply(fields)`; people who have left
 * and Venues that were removed are left out and said so in a note under the button. `meetingTypes` are the meeting types now on.
 */
export default function ActivityTemplatePicker({ settings, meetingTypes, onApply }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const ctx = getPermissionContext(user);
  const curator = ctx.isHr || ctx.isSuperAdmin;
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(null);
  const [notes, setNotes] = useState([]);
  const [removing, setRemoving] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [newName, setNewName] = useState('');

  const { data: templates = [] } = useQuery({ queryKey: TEMPLATES_KEY, queryFn: () => activityTemplateService.list(), retry: false });
  const { data: employees = [], isSuccess: staffLoaded } = useEmployees();
  const { data: venues = [], isSuccess: venuesLoaded } = useQuery({ queryKey: ['calendar-venues'], queryFn: () => meetingRequestService.listVenues() });
  // A pick is worked out against the staff and Venues now on file, so it waits until both are read.
  const ready = staffLoaded && venuesLoaded;

  const mine = useMemo(() => templates.filter((t) => !t.shared && t.owner_id === user?.id), [templates, user?.id]);
  const shared = useMemo(() => templates.filter((t) => t.shared), [templates]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: TEMPLATES_KEY });
  const toggleShare = useMutation({
    mutationFn: (t) => activityTemplateService.setShared(t.id, !t.shared),
    onSuccess: refresh,
    onError: (err) => toast.error(err.message),
  });
  const rename = useMutation({
    mutationFn: ({ id, name }) => activityTemplateService.update(id, { name }),
    onSuccess: () => {
      toast.success('Template renamed.');
      setRenaming(null);
      refresh();
    },
    onError: (err) => toast.error(err.message),
  });
  const remove = useMutation({
    mutationFn: (t) => activityTemplateService.remove(t.id),
    onSuccess: () => {
      toast.success('Template removed.');
      setRemoving(null);
      refresh();
    },
    onError: (err) => toast.error(err.message),
  });

  if (templates.length === 0) return null;

  const pick = (t) => {
    const { fields, notes: left } = applyTemplate(t, { people: employees, venues, meetingTypes });
    onApply(fields);
    setUsed(t.name);
    setNotes(left);
    setOpen(false);
  };

  const row = (t) => {
    const problem = templateProblem(t, user, settings);
    const changeable = canChangeTemplate(t, user, { isHr: ctx.isHr, isSuperAdmin: ctx.isSuperAdmin });
    // HR can share their own private template, and stop sharing one they own; nobody makes another person's template private.
    const canToggle = curator && changeable && (t.shared ? t.owner_id === user?.id : true);
    return (
      <li key={t.id} className="flex items-stretch gap-1" data-testid="template-row">
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(problem) || !ready}
          onClick={() => pick(t)}
          className="h-auto min-w-0 flex-1 flex-col items-start gap-0 whitespace-normal px-3 py-2 text-left"
        >
          <span className="w-full truncate text-sm font-semibold">{t.name}</span>
          <span className="w-full truncate text-xs text-muted-foreground">{problem ?? summary(t)}</span>
        </Button>
        {canToggle && (
          <Button type="button" variant="ghost" size="icon-xs" className="self-center" aria-label={t.shared ? `Stop sharing ${t.name}` : `Share ${t.name} with everyone`} onClick={() => toggleShare.mutate(t)}>
            {t.shared ? <Lock size={14} /> : <Share2 size={14} />}
          </Button>
        )}
        {changeable && (
          <Button type="button" variant="ghost" size="icon-xs" className="self-center" aria-label={`Rename ${t.name}`} onClick={() => { setRenaming(t); setNewName(t.name); }}>
            <Pencil size={14} />
          </Button>
        )}
        {changeable && (
          <Button type="button" variant="ghost" size="icon-xs" className="self-center" aria-label={`Remove ${t.name}`} onClick={() => setRemoving(t)}>
            <Trash2 size={14} />
          </Button>
        )}
      </li>
    );
  };

  const group = (title, list, testId) =>
    list.length > 0 && (
      <section data-testid={testId}>
        <h3 className="mb-1.5 text-xs font-bold uppercase tracking-widest text-muted-foreground">{title}</h3>
        <ul className="flex flex-col gap-1.5">{list.map(row)}</ul>
      </section>
    );

  return (
    <div className="sm:col-span-2" data-testid="template-picker">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <LayoutTemplate size={14} />
          Use a template
        </Button>
        {used && <span className="text-xs text-muted-foreground">From template: {used}. Set the date and start time.</span>}
      </div>
      {notes.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 rounded border border-amber-6 bg-amber-2 p-2 text-xs" data-testid="template-notes">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent sheet={false} step="the form" layer="dialog" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Use a template</DialogTitle>
            <DialogDescription>It fills the form. You still set the date and start time, and can change anything.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4 overflow-y-auto">
            {group('My templates', mine, 'templates-mine')}
            {group('Shared with everyone', shared, 'templates-shared')}
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={Boolean(renaming)}
        onOpenChange={(next) => !next && setRenaming(null)}
        title="Rename this template"
        description="To change what it keeps, fill the form and choose Save as template, then update this one."
        confirmLabel={rename.isPending ? 'Saving…' : 'Rename'}
        confirmDisabled={!newName.trim() || newName.trim() === renaming?.name || rename.isPending}
        onConfirm={() => rename.mutate({ id: renaming.id, name: newName })}
      >
        <FieldBox label="Template name" required className="mb-1.5 block" />
        <Input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={80} containerClassName="w-full" />
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(next) => !next && setRemoving(null)}
        title="Remove this template?"
        description={removing?.shared ? `"${removing.name}" is shared. It goes for everyone.` : `"${removing?.name}" will be removed.`}
        confirmLabel="Remove"
        tone="destructive"
        onConfirm={() => remove.mutate(removing)}
      />
    </div>
  );
}
