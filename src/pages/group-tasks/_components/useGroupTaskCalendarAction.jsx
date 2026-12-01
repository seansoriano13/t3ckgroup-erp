import { useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarPlus, CalendarCheck } from "lucide-react";
import MeetingRequestDialog from "@/components/calendar/MeetingRequestDialog";
import { meetingRequestService } from "@/services/meetingRequestService";
import { useActivitySettings } from "@/hooks/useActivitySettings";
import { dueDateInputValue } from "../utils/dueCountdown";
import { calendarButtonState, dayToOpen } from "@/utils/groupTaskActivity";

/**
 * The Calendar action for one Group Task: `{ action, dialog }`. `action` is `{ label, icon, onSelect }` or null
 * when there is nothing to offer; `dialog` is the Add to Calendar form, to render once. #1361: the header
 * button and the phone More menu share this, so the menu item opens the same form.
 */
export function useGroupTaskCalendarAction(task) {
  const navigate = useNavigate();
  const settings = useActivitySettings();
  const [adding, setAdding] = useState(false);
  const { data: live = null, isSuccess } = useQuery({
    queryKey: ["group-task-live-activity", task?.id],
    queryFn: () => meetingRequestService.liveGroupTaskActivity(task.id),
    enabled: Boolean(task?.id),
  });
  const state = isSuccess
    ? calendarButtonState({
        liveActivity: live,
        typeOn: settings.types.GROUP_TASK?.active,
        taskStatus: task.status,
      })
    : null;

  let action = null;
  if (state === "open") {
    const dayId = dayToOpen(live.days);
    action = {
      label: "Open in Calendar",
      icon: CalendarCheck,
      onSelect: () =>
        navigate(
          `/calendar?entry=meeting:${encodeURIComponent(dayId ?? live.id)}`,
        ),
    };
  } else if (state) {
    action = {
      label: "Add to Calendar",
      icon: CalendarPlus,
      onSelect: () => setAdding(true),
    };
  }

  const dialog =
    adding && task ? (
      <MeetingRequestDialog
        open
        onClose={() => setAdding(false)}
        initial={{
          groupTask: {
            id: task.id,
            title: task.title,
            memberIds: (task.members ?? []).map((m) => m.employee_id),
            startDate: task.start_date || "",
            dueDate: dueDateInputValue(task.due_date),
          },
        }}
      />
    ) : null;

  return { action, dialog };
}
