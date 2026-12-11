import { useEffect, useRef, useState } from "react";
import { FileWarning } from "lucide-react";
import Spinner from "@/components/ui/Spinner";
import { memoFileKind } from "@/services/memoService";
import { cleanWordPages } from "./cleanWordPages";

/** The widest a page is drawn: US Letter at 96 dpi. */
const PAGE_WIDTH = 816;
/** Narrower than this, a Word page wraps to the screen. */
const PHONE_WIDTH = 520;

/** One PDF page. Drawn only when it comes near the screen, so a long Memo opens fast. */
function PdfPage({ page, number, total }) {
  const boxRef = useRef(null);
  const canvasRef = useRef(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const [text, setText] = useState("");
  const base = page.getViewport({ scale: 1 });

  useEffect(() => {
    if (near || !boxRef.current) return undefined;
    const watcher = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), {
      root: boxRef.current.closest("[data-modal-shell-body]"),
      rootMargin: "1000px 0px",
    });
    watcher.observe(boxRef.current);
    return () => watcher.disconnect();
  }, [near]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!near || !canvas) return undefined;
    const density = Math.min(2, Math.max(1.5, window.devicePixelRatio || 1));
    const viewport = page.getViewport({ scale: (PAGE_WIDTH / page.getViewport({ scale: 1 }).width) * density });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const task = page.render({ canvasContext: canvas.getContext("2d"), viewport });
    task.promise.catch(() => {}); // a page closed while drawing
    let live = true;
    page
      .getTextContent()
      .then((c) => live && setText(c.items.map((i) => i.str).join(" ")))
      .catch(() => {});
    return () => {
      live = false;
      task.cancel();
    };
  }, [near, page]);

  return (
    <div
      ref={boxRef}
      className="relative mx-auto w-full bg-white shadow-sm ring-1 ring-black/10"
      style={{ maxWidth: PAGE_WIDTH, aspectRatio: `${base.width} / ${base.height}` }}
    >
      <canvas ref={canvasRef} className="block size-full" role="img" aria-label={`Page ${number} of ${total}`} />
      <span className="sr-only">{text}</span>
    </div>
  );
}

function PdfPages({ blob, onStatus }) {
  const [pages, setPages] = useState([]);

  useEffect(() => {
    let live = true;
    let task = null;
    (async () => {
      const [pdfjs, worker, data] = await Promise.all([
        import("pdfjs-dist"),
        import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
        blob.arrayBuffer(),
      ]);
      if (!live) return;
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      task = pdfjs.getDocument({ data: new Uint8Array(data) });
      const doc = await task.promise;
      const list = [];
      for (let n = 1; n <= doc.numPages; n += 1) list.push(await doc.getPage(n));
      if (!live) return;
      setPages(list);
      onStatus("ready");
    })().catch((e) => {
      if (live) onStatus("error", e?.name === "PasswordException" ? "This PDF has a password, so it cannot be shown." : undefined);
    });
    return () => {
      live = false;
      task?.destroy();
    };
  }, [blob, onStatus]);

  return pages.map((page, i) => <PdfPage key={i} page={page} number={i + 1} total={pages.length} />);
}

const WORD_CSS = `
  :host { display: block; }
  .memo-pages { display: flex; flex-direction: column; align-items: center; gap: 16px; }
  section.memo-word { background: #fff; color: #000; box-shadow: 0 1px 3px rgba(0,0,0,.1), 0 0 0 1px rgba(0,0,0,.1); margin: 0 !important; }
  /* On a phone the words keep their size and wrap, instead of the whole page shrinking. */
  .memo-phone section.memo-word { width: 100% !important; min-height: 0 !important; padding: 24px 20px !important; }
  .memo-phone :is(header, footer) { margin: 0 !important; min-height: 0 !important; }
  .memo-phone table { width: 100% !important; margin-left: 0 !important; }
  .memo-phone col { width: auto !important; }
  .memo-phone img { max-width: 100%; }
`;

/** A Word document, drawn in its own shadow root so the app's styles and the document's never mix. */
function WordPages({ blob, onStatus }) {
  const hostRef = useRef(null);

  useEffect(() => {
    const host = hostRef.current;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    let live = true;
    let resize = null;
    (async () => {
      const { renderAsync } = await import("docx-preview");
      const styles = document.createElement("div");
      const pages = document.createElement("div");
      pages.className = "memo-pages";
      await renderAsync(blob, pages, styles, {
        className: "memo-word",
        inWrapper: false,
        breakPages: true,
        ignoreLastRenderedPageBreak: false,
        useBase64URL: true,
        renderAltChunks: false,
        renderComments: false,
        renderChanges: false,
      });
      if (!live) return;
      cleanWordPages(pages);
      const own = document.createElement("style");
      own.textContent = WORD_CSS;
      root.replaceChildren(styles, own, pages);
      const natural = Math.max(1, ...[...pages.querySelectorAll("section")].map((s) => s.offsetWidth));
      const fit = () => {
        const room = host.clientWidth || natural;
        const phone = room < PHONE_WIDTH;
        pages.classList.toggle("memo-phone", phone);
        pages.style.zoom = phone ? "1" : String(Math.min(1, room / natural));
      };
      fit();
      resize = new ResizeObserver(fit);
      resize.observe(host);
      onStatus("ready");
    })().catch(() => live && onStatus("error"));
    return () => {
      live = false;
      resize?.disconnect();
    };
  }, [blob, onStatus]);

  return <div ref={hostRef} className="w-full" />;
}

/**
 * A Memo's document (Word or PDF) as clean paper pages. `onStatus` hears "ready" or "error", so the window
 * around it knows when the pages can be read. Give it a new `key` for another file.
 */
export default function MemoDocument({ blob, name, onStatus }) {
  const [status, setStatus] = useState("loading");
  const [message, setMessage] = useState("");
  const tell = useRef(onStatus);
  useEffect(() => {
    tell.current = onStatus;
  });
  // One function for the life of the pages, so a parent's re-render never draws them again.
  const [report] = useState(() => (next, why) => {
    setStatus(next);
    setMessage(why || "This document could not be shown.");
    tell.current?.(next);
  });

  if (status === "error") {
    return (
      <div role="alert" className="flex flex-col items-center gap-2 py-16 text-center">
        <FileWarning size={28} className="text-muted-foreground" aria-hidden="true" />
        <p className="text-sm font-semibold text-foreground">{message}</p>
      </div>
    );
  }

  const Pages = memoFileKind(name) === "docx" ? WordPages : PdfPages;
  return (
    <div className="relative">
      {status === "loading" && (
        <div
          role="status"
          className="mx-auto flex w-full justify-center bg-white pt-24 shadow-sm ring-1 ring-black/10"
          style={{ maxWidth: PAGE_WIDTH, aspectRatio: "8.5 / 11" }}
        >
          <Spinner size="sm" />
          <span className="sr-only">Opening the document</span>
        </div>
      )}
      {/* Laid out while hidden, so a Word page can be measured before it shows. */}
      <div className={status === "loading" ? "invisible absolute inset-x-0 top-0 h-0 overflow-hidden" : "space-y-4"}>
        <Pages blob={blob} onStatus={report} />
      </div>
    </div>
  );
}
