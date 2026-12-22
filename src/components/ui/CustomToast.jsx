import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from "lucide-react";
import { toast, resolveValue } from "react-hot-toast";
import Spinner from "@/components/ui/Spinner";

export function CustomToast({ 
  t, 
  title, 
  description, 
  variant = "default", 
  onConfirm, 
  onCancel, 
  confirmText = "Confirm", 
  cancelText = "Cancel" 
}) {
  // Try to infer variant from t.type if not explicitly passed
  let resolvedVariant = variant;
  if (!resolvedVariant || resolvedVariant === "default") {
    if (t.type === "success") resolvedVariant = "success";
    else if (t.type === "error") resolvedVariant = "error";
    else if (t.type === "loading") resolvedVariant = "loading";
    else resolvedVariant = "info";
  }

  // Derive message from t.message
  const content = resolveValue(t.message, t);
  let displayTitle = title;
  let displayDescription = description || content;
  if (!displayDescription && resolvedVariant === "error") {
    displayDescription = "Something went wrong. Please try again.";
  }

  // Provide sensible default titles
  if (!displayTitle) {
    if (resolvedVariant === "success") displayTitle = "Success";
    else if (resolvedVariant === "error") displayTitle = "Error";
    else if (resolvedVariant === "loading") displayTitle = "Processing...";
    else if (resolvedVariant === "info") displayTitle = "Information";
    else if (resolvedVariant === "warning") displayTitle = "Warning";
    else if (resolvedVariant === "confirm") displayTitle = "Confirm Action";
  }

  const configs = {
    success: {
      icon: CheckCircle2,
      color: "text-green-9",
      bg: "bg-green-9/10",
      border: "border-green-9/20",
    },
    error: {
      icon: AlertCircle,
      color: "text-destructive",
      bg: "bg-destructive/10",
      border: "border-red-500/20",
    },
    loading: {
      color: "text-violet-9",
      bg: "bg-primary/10",
      border: "border-violet-9/20",
      spin: true,
    },
    info: {
      icon: Info,
      color: "text-violet-9",
      bg: "bg-primary/10",
      border: "border-violet-9/20",
    },
    warning: {
      icon: AlertTriangle,
      color: "text-amber-11",
      bg: "bg-amber-a3",
      border: "border-amber-a5",
    },
    confirm: {
      icon: AlertTriangle,
      color: "text-destructive",
      bg: "bg-destructive/10",
      border: "border-red-600/20",
    }
  };

  const config = configs[resolvedVariant] || configs.info;
  const Icon = config.icon;

  return (
    <div
      role={resolvedVariant === "confirm" ? "alertdialog" : undefined}
      aria-label={resolvedVariant === "confirm" ? displayTitle || "Confirm" : undefined}
      className={`${
        t.visible ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0 motion-reduce:translate-y-0"
      } starting:-translate-y-2 starting:opacity-0 bg-card shadow-2xl rounded-2xl p-4 flex flex-col gap-4 min-w-[320px] max-w-[420px] pointer-events-auto border border-border transition-[opacity,translate] duration-400 ease-[ease]`}
    >
      <div className="flex items-start gap-4 relative">
        <div className={`${config.bg} p-2.5 rounded-xl border ${config.border} shrink-0`}>
          {config.spin ? (
            <Spinner size="sm" />
          ) : (
            <Icon className={config.color} size={24} />
          )}
        </div>
        <div className="flex flex-col justify-center min-h-[44px] pr-6">
          <span className="font-extrabold text-[15px] text-foreground tracking-tight">
            {displayTitle}
          </span>
          {displayDescription && (
            <p className="text-xs font-bold text-muted-foreground leading-relaxed mt-0.5">
              {displayDescription}
            </p>
          )}
        </div>
        <button
          onClick={() => toast.dismiss(t.id)}
          className="absolute top-0 right-0 text-muted-foreground hover:text-foreground p-1 rounded-md transition-colors"
        >
          <X size={16} />
        </button>
      </div>

      {t.action && (
        <div className="flex items-center justify-end pt-1">
          <button
            className="bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 rounded-xl text-xs font-black transition-all shadow-xs uppercase tracking-widest"
            onClick={() => {
              t.action.onClick();
              toast.dismiss(t.id);
            }}
          >
            {t.action.label}
          </button>
        </div>
      )}
      
      {resolvedVariant === "confirm" && (
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            className="px-4 py-2 rounded-xl text-xs font-black text-muted-foreground hover:bg-muted/80 transition-all uppercase tracking-widest"
            onClick={() => {
              if (onCancel) onCancel();
              toast.dismiss(t.id);
            }}
          >
            {cancelText}
          </button>
          <button
            className="bg-destructive hover:bg-red-700 text-primary-foreground px-5 py-2.5 rounded-xl text-xs font-black transition-all shadow-[0_8px_16px_-4px_rgba(220,38,38,0.3)] uppercase tracking-widest flex items-center gap-2"
            onClick={() => {
              if (onConfirm) onConfirm();
              toast.dismiss(t.id);
            }}
          >
            {confirmText}
          </button>
        </div>
      )}
    </div>
  );
}

// Global utility for triggering delete confirmations
// eslint-disable-next-line react-refresh/only-export-components
export const confirmDeleteToast = (title, description, onConfirm) => {
  toast.custom(
    (t) => (
      <CustomToast
        t={t}
        variant="confirm"
        title={title}
        description={description}
        onConfirm={onConfirm}
        confirmText="Confirm Deletion"
      />
    ),
    { duration: Infinity, id: "delete-confirm" }
  );
};

// Global utility for triggering generic action confirmations
// eslint-disable-next-line react-refresh/only-export-components
export const confirmActionToast = (title, description, confirmText, actionType, onConfirm) => {
  toast.custom(
    (t) => (
      <CustomToast
        t={t}
        variant="confirm"
        title={title}
        description={description}
        onConfirm={onConfirm}
        confirmText={confirmText}
      />
    ),
    { duration: Infinity, id: `action-confirm-${Date.now()}` }
  );
};

/**
 * Shows a success toast with a timed Undo button.
 *
 * react-hot-toast's `toast.success` ignores any `action` option — it is not
 * part of the library's public API. This helper uses `toast.custom` instead so
 * the action reaches `CustomToast`, which already renders `t.action` when
 * present. All three call sites that previously used the dead pattern now go
 * through this single function (closes #96).
 *
 * @param {string}   message  - The success message to display
 * @param {string}   label    - The undo button label (e.g. "Undo")
 * @param {function} onUndo   - Called when the button is clicked; toast is
 *                              dismissed immediately after, so this handler
 *                              should fire-and-forget async work.
 * @param {number}   [duration=6000] - Auto-dismiss after this many ms
 */
// eslint-disable-next-line react-refresh/only-export-components
export const undoableSuccessToast = (message, label, onUndo, duration = 6000) => {
  const id = `undoable-${Date.now()}`;
  toast.custom(
    (t) => (
      <CustomToast
        t={{ ...t, action: { label, onClick: onUndo } }}
        variant="success"
        description={message}
      />
    ),
    { duration, id },
  );
};

/**
 * A warning toast: the action went through, but something needs a second look.
 * Stays up longer than a success so it is read.
 *
 * @param {string} message
 * @param {number} [duration=8000] - Auto-dismiss after this many ms
 */
// eslint-disable-next-line react-refresh/only-export-components
export const warningToast = (message, duration = 8000) => {
  toast.custom((t) => <CustomToast t={t} variant="warning" description={message} />, { duration });
};
