// Print preview: the IPAS as it prints, without leaving the page. The frame
// holds the very document Print sends to the browser (the same view model, the
// same composer, the same stylesheet), built from the IPAS on screen, so what
// is seen here is what comes out of the printer. Printing from the preview
// prints that frame. The grey desk and the page shadows are screen only; they
// never reach the paper.

import { useEffect, useRef, useState } from "react";
import { Eye, FileLock2, Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import ModalShell from "@/components/ui/ModalShell";
import Spinner from "@/components/ui/Spinner";
import { buildIpasDocument } from "@/lib/pdf/ipasDocument";
import { hydrateIpasSignatures } from "@/lib/pdf/ipasPrinter";
import { buildIpasViewModel } from "@/lib/pdf/ipasViewModel";
import { loadPrintedForms } from "@/lib/pdf/printedForms";

// The desk and the sheet's lift are the `--preview-desk` and `--preview-sheet-shadow`
// tokens (index.css). The frame is its own document with no app CSS, so the
// token values are read here and written into it.
function deskStyle() {
  const root = getComputedStyle(document.documentElement);
  const desk = root.getPropertyValue("--preview-desk").trim();
  const lift = root.getPropertyValue("--preview-sheet-shadow").trim();
  return `<style>@media screen {
  html, body { background: ${desk}; }
  body { padding: 24px 0 4px; }
  .sheet { margin: 0 auto 24px; box-shadow: ${lift}; }
}</style>`;
}

// The IPAS is one long sheet on screen. Its footer sits at the end of the flow, so it is the last sheet's footer:
// "Page N of N", with N the number of A4 sheets the flow fills (the printable height is the page less its margins).
const PRINTABLE_MM = 297 - 9 - 8;
const MARGINS_MM = 9 + 8;
function fitPageCount(event) {
  const doc = event.currentTarget.contentDocument;
  const sheet = doc?.querySelector(".sheet");
  const footer = doc?.querySelector(".tgf-pg");
  if (!sheet || !footer) return;
  const mm = 96 / 25.4;
  const pages = Math.max(1, Math.ceil((sheet.scrollHeight - MARGINS_MM * mm) / (PRINTABLE_MM * mm) - 0.02));
  footer.textContent = `Page ${pages} of ${pages}`;
}

export function PreviewFrame({ ctx, filingCopy, frame }) {
  const { ipas, refresh, printedBy } = ctx;
  const [html, setHtml] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const vm = buildIpasViewModel({ ...ipas, refresh: refresh ?? null }, { filingCopy, printedAt: new Date().toISOString(), printedBy });
        const [forms] = await Promise.all([loadPrintedForms(), hydrateIpasSignatures(vm)]);
        if (live) setHtml(buildIpasDocument(vm, { forms }).replace("</head>", `${deskStyle()}</head>`));
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [ipas, refresh, printedBy, filingCopy]);

  if (failed) {
    return <p className="p-10 text-center text-sm text-muted-foreground">The preview couldn&apos;t be prepared. Print still works.</p>;
  }
  if (!html) {
    return (
      <div className="grid h-full place-items-center">
        <Spinner text="Preparing the preview…" />
      </div>
    );
  }
  return <iframe ref={frame} title={`Print preview of ${ipas.number}`} srcDoc={html} onLoad={fitPageCount} className="h-full w-full border-0" />;
}

/** The header's Preview button, and the dialog it opens. */
export function PrintPreviewButton({ ctx, open: openProp, onOpenChange, showButton = true }) {
  const [openState, setOpenState] = useState(false);
  // Controlled when the host opens it from elsewhere (the phone's More menu).
  const open = openProp ?? openState;
  const setOpen = onOpenChange ?? setOpenState;
  const [filingCopy, setFilingCopy] = useState(false);
  const frame = useRef(null);
  const { ipas, can } = ctx;

  return (
    <>
      {showButton && (
        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setOpen(true)}>
          <Eye size={14} />
          Preview
        </Button>
      )}

      <ModalShell
        open={open}
        onOpenChange={setOpen}
        size="wide"
        expandable
        className="h-[90dvh]"
        bodyClassName="gap-0 p-0"
        crumbs={["IPAS", ipas.number, "Print preview"]}
        headerActions={
          can.printFiling && (
            <Button
              size="sm"
              variant={filingCopy ? "secondary" : "ghost"}
              aria-pressed={filingCopy}
              className="h-auto gap-1.5 px-2 py-1.5 text-xs"
              onClick={() => setFilingCopy(!filingCopy)}
            >
              <FileLock2 size={14} />
              Filing copy
            </Button>
          )
        }
        cancelLabel="Close"
        actions={
          <Button className="gap-1.5" onClick={() => frame.current?.contentWindow?.print()}>
            <Printer size={16} />
            Print this
          </Button>
        }
      >
        <p className="border-b border-border px-5 py-2 text-xs text-muted-foreground">
          <span className="font-mono">{ipas.number}</span> exactly as it prints.
        </p>
        <div className="min-h-0 flex-1 bg-mauve-4">
          {open && <PreviewFrame key={String(filingCopy)} ctx={ctx} filingCopy={filingCopy} frame={frame} />}
        </div>
      </ModalShell>
    </>
  );
}
