"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { cn } from "@/lib/utils";
import { layerClass } from "@/lib/layers";
import { Button } from "@/components/ui/button";
import { ArrowLeft, XIcon } from "lucide-react";
import { useWindow, useWindowRoot, WindowContext } from "@/hooks/useWindow";

function Dialog({ onOpenChange, ...props }) {
  const shell = useWindowRoot({ ...props, onOpenChange });
  return (
    <WindowContext value={shell.context}>
      <DialogPrimitive.Root data-slot="dialog" {...props} onOpenChange={shell.onOpenChange} />
    </WindowContext>
  );
}

function DialogTrigger({ ...props }) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({ className, layer = "dialog", ...props }) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      forceRender
      className={cn(
        "fixed inset-0 isolate bg-black/30 backdrop-blur-sm transition-opacity duration-200 ease-out-expo starting:opacity-0 data-starting-style:opacity-0 data-ending-style:opacity-0",
        className,
        layerClass(layer),
      )}
      {...props}
    />
  );
}

// `starting:` (CSS @starting-style) sits beside every `data-starting-style:` because Base UI sets
// that attribute only when `open` flips to true. A window drawn already open (any record opened
// from its address) never gets it, and appeared with no animation.
function DialogContent({
  className,
  children,
  showCloseButton = true,
  sheet = true,
  layer = "dialog",
  windowKind = "panel",
  step,
  ...props
}) {
  // `windowKind` and `step` are for the window limit (ADR 0068, src/lib/windows.js): what this
  // window counts as ("record", "panel", "confirm", or null for not counted), and, for the next
  // step of the form beneath, the name its Back goes to.
  const tucked = useWindow({ kind: windowKind, step: Boolean(step) });
  // `layer` is a name from the stacking ladder (src/lib/layers.js, ADR 0058). Every
  // dialog sits on `dialog`, above the record windows (`record`) and the side panels
  // opened over them (`record-drawer`), so one opened from a record window shows on
  // top of it (#929). Menus, tooltips and toasts sit above every dialog.
  // The backdrop and the dialog get the same layer, and it goes last so a z class in
  // `className` cannot override it: the backdrop never covers its own dialog.
  const z = layerClass(layer);
  return (
    <DialogPortal>
      {/* A step keeps the backdrop of the form it belongs to. */}
      <DialogOverlay layer={layer} className={step ? "bg-transparent backdrop-blur-none" : undefined} />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 max-h-[calc(100vh-2rem)] supports-[height:1dvh]:max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none sm:max-w-lg transition-[opacity,scale,transform] duration-200 ease-out-expo starting:opacity-0 data-starting-style:opacity-0 data-ending-style:opacity-0 md:starting:scale-95 md:data-starting-style:scale-95 md:data-ending-style:scale-95",
          // Phones (below 640px): a full-height sheet, inset 0, rounded top corners (#980).
          // Header and footer stay pinned (they are sticky) while the body scrolls. A
          // flex column here so the footer can sit at the bottom of a short form.
          sheet &&
            "max-md:duration-300 max-md:ease-[cubic-bezier(0.32,0.72,0,1)] max-md:starting:[transform:translateY(100%)] max-md:data-starting-style:[transform:translateY(100%)] max-md:data-ending-style:[transform:translateY(100%)] max-md:!top-0 max-md:!left-0 max-md:!translate-x-0 max-md:!translate-y-0 max-md:!bottom-0 max-md:!h-auto max-md:!max-h-none max-md:!w-full max-md:!max-w-none max-md:flex max-md:flex-col max-md:rounded-t-2xl max-md:rounded-b-none max-md:[&>*]:shrink-0",
          className,
          z,
          tucked && "!invisible",
        )}
        {...props}
      >
        {step && showCloseButton && (
          <DialogPrimitive.Close render={<Button variant="outline" size="sm" className="gap-1.5 self-start justify-self-start" />}>
            <ArrowLeft />
            Back to {step}
          </DialogPrimitive.Close>
        )}
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-2 right-2 z-20"
                size="icon-sm"
              />
            }
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        // Pinned (#980). `pr-10` keeps the title clear of Close, which sits above this bar (z-20, #1482).
        "sticky -top-4 z-10 -mx-4 -mt-4 flex flex-col gap-2 bg-popover px-4 pt-4 pr-10 pb-2",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "sticky -bottom-4 z-10 -mx-4 -mb-4 mt-0 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted p-4 max-md:mt-auto max-md:rounded-b-none max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] md:flex-row md:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({ className, ...props }) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
