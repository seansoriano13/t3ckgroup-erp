import { ShieldCheck, MessageCircle, X } from "lucide-react";
import { Button } from "./ui/button";
import StatusBadge from "./StatusBadge";
import CopyLinkButton from "./ui/CopyLinkButton";
import { RECORD_HEADER_BUTTON } from "./ui/record-modal";
import { RecordBackButton } from "@/components/record/recordBack";

// View mode leads with the task's own name — the thing the assignee came for —
// with status above it, the same order the Group Task modal uses.
// Phones: the buttons share the status line and the title takes the full width under them,
// instead of wrapping a word at a time in the narrow column beside the buttons ("onboardi / ng").
const TaskHeader = ({ isEditing, isHrVerified, title, status, onClose, onOpenChat, extraButtons }) => (
  <>
  {/* Phones: Back has its own line, where the name it goes to can be read. */}
  <RecordBackButton className="mx-4 mt-3 max-w-[calc(100%-2rem)] self-start max-sm:-mb-2 sm:hidden max-sm:max-w-[calc(100%-2rem)]" />
  <div className={`flex justify-between items-start gap-3 px-6 max-sm:px-4 pt-5 pb-4 border-b border-border bg-card shrink-0 ${isEditing ? "" : "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-y-0"}`}>
    {isEditing ? (
      <h2 className="text-xl font-extrabold tracking-tight text-foreground mt-1.5">
        Edit Task
      </h2>
    ) : (
      <div className="min-w-0 flex-1 max-w-3xl mt-1 max-sm:contents">
        <div className="flex items-center gap-2 mb-2.5 max-sm:mb-0 max-sm:min-w-0 max-sm:self-center">
          <RecordBackButton className="max-sm:hidden" />
          {status && <StatusBadge status={status} />}
          {isHrVerified && (
            <span className="flex items-center gap-1.5 text-label font-bold text-green-10 bg-green-2 px-2.5 py-1 rounded-full border border-green-6 uppercase tracking-widest">
              <ShieldCheck size={12} /> Verified
            </span>
          )}
        </div>
        <h2 className="text-2xl font-black tracking-tight leading-tight text-foreground text-balance break-words max-sm:col-span-2 max-sm:mt-2.5">
          {title || "Task Details"}
        </h2>
      </div>
    )}
    <div className={`flex items-center gap-1 shrink-0 ${isEditing ? "" : "max-sm:col-start-2 max-sm:row-start-1"}`}>
      {!isEditing && onOpenChat && (
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenChat}
          title="Open Conversation"
          aria-label="Open Conversation"
          className={`${RECORD_HEADER_BUTTON} text-mauve-9 hover:bg-mauve-3 hover:text-mauve-11`}
        >
          <MessageCircle size={16} />
        </Button>
      )}
      {!isEditing && extraButtons}
      {!isEditing && <CopyLinkButton size="icon" iconSize={16} className={RECORD_HEADER_BUTTON} />}
      <Button
        variant="ghost"
        size="icon"
        onClick={onClose}
        aria-label="Close"
        className={`${RECORD_HEADER_BUTTON} text-muted-foreground hover:bg-muted hover:text-foreground`}
      >
        <X size={16} />
      </Button>
    </div>
  </div>
  </>
);

export default TaskHeader;
