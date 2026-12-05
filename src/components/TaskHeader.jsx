import { ShieldCheck, MessageCircle, X } from "lucide-react";
import { Button } from "./ui/button";
import StatusBadge from "./StatusBadge";
import CopyLinkButton from "./ui/CopyLinkButton";
import { RECORD_HEADER_BUTTON } from "./ui/record-modal";

// View mode leads with the task's own name — the thing the assignee came for —
// with status above it, the same order the Group Task modal uses.
const TaskHeader = ({ isEditing, isHrVerified, title, status, onClose, onOpenChat, extraButtons }) => (
  <div className="flex justify-between items-start gap-3 px-6 max-sm:px-4 pt-5 pb-4 border-b border-border bg-card shrink-0">
    {isEditing ? (
      <h2 className="text-xl font-extrabold tracking-tight text-foreground mt-1.5">
        Edit Task
      </h2>
    ) : (
      <div className="min-w-0 flex-1 max-w-3xl mt-1">
        <div className="flex items-center gap-2 mb-2.5">
          {status && <StatusBadge status={status} />}
          {isHrVerified && (
            <span className="flex items-center gap-1.5 text-label font-bold text-green-10 bg-green-2 px-2.5 py-1 rounded-full border border-green-6 uppercase tracking-widest">
              <ShieldCheck size={12} /> Verified
            </span>
          )}
        </div>
        <h2 className="text-2xl font-black tracking-tight leading-tight text-foreground text-balance break-words">
          {title || "Task Details"}
        </h2>
      </div>
    )}
    <div className="flex items-center gap-1 shrink-0">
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
);

export default TaskHeader;
