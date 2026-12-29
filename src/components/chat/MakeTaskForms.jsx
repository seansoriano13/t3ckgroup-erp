import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { useAuth } from "@/context/AuthContext";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldBox } from "@/components/ui/FieldBox";
import { lazyWindow } from "@/lib/lazyWindow";
import { toDescriptor } from "@/utils/attachments";
import { employeeService } from "@/services/employeeService";
import { groupTaskService } from "@/services/groupTaskService";
import { groupTaskActivityService } from "@/services/groupTaskActivityService";
import { groupTaskReferenceService } from "@/services/groupTaskReferenceService";
import { kindLabel } from "@/services/chatReferenceService";
import { messageTaskService, messageTasksKey, splitReferences, taskDescriptionOf } from "@/services/messageTaskService";
import { ReferenceCards } from "./References";
import { useReferenceCards } from "./useChatReferences";

const LogTaskModal = lazyWindow(() => import("@/components/LogTaskModal"), { name: "LogTaskModal", prefetch: false });
const CreateGroupTaskModal = lazyWindow(() => import("@/pages/group-tasks/_components/CreateGroupTaskModal"), {
  name: "CreateGroupTaskModal",
  prefetch: false,
});

/** What the message brings along: its files, offered unticked, and what happens to its references. */
function FromMessage({ draft, ticked, onTick }) {
  const { held, linked } = splitReferences(draft.references, draft.as);
  const cards = useReferenceCards(useMemo(() => [{ metadata: { recordRefs: draft.references } }], [draft.references]));
  const files = draft.files.map(toDescriptor).filter(Boolean);
  return (
    <section aria-label="From the chat message" className="mb-2 flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
      <p className="text-muted-foreground">Made from a chat message. Nothing is saved until you press the save button.</p>
      {files.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-semibold text-foreground">Tick the files to add</p>
          {files.map((file, index) => (
            <FieldBox inline key={file.path || file.url} className="flex min-w-0 cursor-pointer items-center gap-2 py-0.5">
              <Checkbox checked={ticked.has(index)} onCheckedChange={(next) => onTick(index, next)} />
              <span className="min-w-0 truncate text-foreground">{file.name}</span>
            </FieldBox>
          ))}
          {draft.as === "GROUP_TASK" && <p className="text-muted-foreground">Ticked files are posted in the new task's chat.</p>}
        </div>
      )}
      {held.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-semibold text-foreground">Added as References</p>
          <ReferenceCards references={held} cards={cards} />
        </div>
      )}
      {linked.length > 0 && (
        <p className="text-muted-foreground">
          Kept as links in the description: {linked.map((r) => kindLabel(r.kind)).join(", ")}.
        </p>
      )}
    </section>
  );
}

function MakeTaskForm({ draft, onClose }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [ticked, setTicked] = useState(() => new Set());
  const onTick = (index, on) =>
    setTicked((now) => {
      const next = new Set(now);
      if (on) next.add(index);
      else next.delete(index);
      return next;
    });
  const chosen = () => draft.files.filter((_, index) => ticked.has(index));
  const fromMessage = { chatKind: draft.chatKind, messageId: draft.messageId };
  const done = () => {
    queryClient.invalidateQueries({ queryKey: messageTasksKey });
    onClose();
  };

  const [initialData] = useState(() => {
    const { linked } = splitReferences(draft.references, draft.as);
    const text = taskDescriptionOf(draft.text, linked);
    return draft.as === "GROUP_TASK" ? { description: text } : { taskDescription: text };
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: () => employeeService.getAllEmployees(),
    enabled: draft.as === "GROUP_TASK",
    staleTime: 5 * 60 * 1000,
  });

  const createGroup = useMutation({
    mutationFn: async (payload) => {
      const files = await messageTaskService.copyFiles(chosen());
      const task = await groupTaskService.createGroupTask({ ...payload, fromMessage });
      // The task is saved by now: what cannot be added to it is said, not undone.
      const missed = [];
      for (const reference of splitReferences(draft.references, draft.as).held) {
        await groupTaskReferenceService.add(task.id, reference.kind, reference.id).catch(() => missed.push(kindLabel(reference.kind)));
      }
      if (files.length) {
        await groupTaskActivityService
          .addComment(task.id, user.id, "Files from the chat message.", { attachments: files })
          .catch(() => missed.push("the files"));
      }
      return missed;
    },
    onSuccess: (missed) => {
      queryClient.invalidateQueries({ queryKey: ["groupTasks"] });
      toast.success("Group Task created!");
      if (missed.length) toast.error(`Could not add ${missed.join(", ")}. Add them on the task.`, { duration: 8000 });
      done();
    },
    onError: (err) => toast.error(err.message),
  });

  const extra = <FromMessage draft={draft} ticked={ticked} onTick={onTick} />;

  if (draft.as === "GROUP_TASK") {
    return (
      <CreateGroupTaskModal
        isOpen
        onClose={onClose}
        user={user}
        employees={employees}
        initialData={initialData}
        onSubmit={(payload) => createGroup.mutate(payload)}
        isSubmitting={createGroup.isPending}
        layer="dialog-over"
        step={draft.step}
        extra={extra}
      />
    );
  }
  return (
    <LogTaskModal
      isOpen
      onClose={done}
      initialData={initialData}
      layer="dialog-over"
      step={draft.step}
      extra={extra}
      keepDraft={false}
      openOnSave={false}
      prepare={async (payload) => {
        const files = await messageTaskService.copyFiles(chosen());
        return { ...payload, fromMessage, attachments: [...(payload.attachments || []), ...files.map((f) => f.url)] };
      }}
    />
  );
}

/** The Log Task or Group Task form for the message `useMakeTask` was started on. */
export default function MakeTaskForms({ make }) {
  return make.draft ? <MakeTaskForm key={make.draft.key} draft={make.draft} onClose={make.close} /> : null;
}
