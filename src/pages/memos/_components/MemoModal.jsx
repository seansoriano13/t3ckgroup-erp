import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ChevronDown, ChevronUp, Download, Megaphone, PenLine, Pencil, Users } from "lucide-react";
import MemoDocument from "@/components/memos/MemoDocument";
import MemoPictures from "@/components/memos/MemoPictures";
import SignatureCaptureModal from "@/components/profile/SignatureCaptureModal";
import StatusBadge from "@/components/StatusBadge";
import ModalShell from "@/components/ui/ModalShell";
import QueryError from "@/components/ui/QueryError";
import { Button } from "@/components/ui/button";
import { Image } from "@/components/ui/image";
import { useAuth } from "@/context/AuthContext";
import { audienceLabel, memoService } from "@/services/memoService";
import { signatureService } from "@/services/signatureService";
import AudienceDialog from "./AudienceDialog";
import EditMemoDialog from "./EditMemoDialog";
import PrintMemoButton from "./PrintMemoButton";
import SigningList from "./SigningList";
import { saveBlob } from "./memoExport";
import { formatWhen } from "./memoFormat";

// The heading, the pages and the signatures share one column, as wide as a page.
const COLUMN = "mx-auto w-full max-w-[816px]";

export function MemoMark({ memo }) {
  if (memo.toSign) return <StatusBadge theme="amber" label="To sign" />;
  if (memo.signedAt) return <StatusBadge theme="green" label="Signed" />;
  return null;
}

function Fact({ label, children, mono }) {
  return (
    <div className="min-w-0">
      <dt className="text-label font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className={`mt-1 break-words text-sm font-medium text-foreground ${mono ? "font-mono" : ""}`}>{children}</dd>
    </div>
  );
}

/** The last line of the document. Coming into view means the reader got to the end. */
function EndOfDocument({ onSeen }) {
  const ref = useRef(null);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      onSeen();
      return undefined;
    }
    // The tall margin above counts a fast scroll that jumps past the line.
    const watcher = new IntersectionObserver(([e]) => e.isIntersecting && onSeen(), {
      root: ref.current.closest("[data-modal-shell-body]"),
      rootMargin: "1000000px 0px 0px 0px",
    });
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, [onSeen]);
  return <div ref={ref} className="h-px" aria-hidden="true" />;
}

/** The reader's own signature and when they signed. */
function YourSignature({ memo }) {
  const { data: url } = useQuery({
    queryKey: ["signatureUrl", memo.signaturePath],
    queryFn: () => signatureService.getSignatureUrl(memo.signaturePath),
    enabled: !!memo.signaturePath,
  });
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
      <p className="text-sm font-medium text-foreground">Signed {formatWhen(memo.signedAt)}</p>
      {url && <Image src={url} alt="Your signature" className="max-h-12 max-w-40 rounded bg-white object-contain" />}
    </div>
  );
}

/** Sign with the saved signature; with none saved, the signature window opens first and signing follows the save. */
function SignButton({ memo, canSign }) {
  const { user, updateUserPreferences } = useAuth();
  const queryClient = useQueryClient();
  const [capturing, setCapturing] = useState(false);
  const signing = useMutation({
    mutationFn: () => memoService.sign(memo.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["memos"] });
      queryClient.invalidateQueries({ queryKey: ["memoSigning", memo.id] });
      toast.success("Memo signed.");
    },
    onError: (e) => toast.error(e.message || "The Memo could not be signed."),
  });
  return (
    <>
      <Button
        variant={canSign ? "primary" : "outline"}
        className={canSign ? undefined : "text-muted-foreground disabled:opacity-100"}
        disabled={!canSign || signing.isPending}
        onClick={() => (user?.signaturePath ? signing.mutate() : setCapturing(true))}
      >
        {canSign && <PenLine size={14} />}
        {!canSign ? "Read to the end to sign" : signing.isPending ? "Signing…" : "Sign"}
      </Button>
      <SignatureCaptureModal
        isOpen={capturing}
        onClose={() => setCapturing(false)}
        employeeId={user?.id}
        onSuccess={(updated) => {
          updateUserPreferences?.({ signaturePath: updated.signature_path });
          setCapturing(false);
          signing.mutate();
        }}
      />
    </>
  );
}

/** HR and Super Admin: what each Small fix changed. */
function EditRecord({ memo }) {
  const { data: edits = [] } = useQuery({
    queryKey: ["memoEdits", memo.id],
    queryFn: () => memoService.edits(memo.id),
    enabled: !!memo.edited_at,
  });
  if (edits.length === 0) return null;
  return (
    <section className="mt-8">
      <h3 className="text-base font-bold text-foreground">Small fixes</h3>
      <ul className="mt-2 divide-y divide-border text-sm text-muted-foreground">
        {edits.map((e) => (
          <li key={e.id} className="py-2">
            <span className="text-foreground">{e.editor?.name ?? "HR"}</span> · {formatWhen(e.edited_at)}
            <span className="block break-words">
              Before: {e.old_subject}
              {e.old_pdf_name ? ` (${e.old_pdf_name})` : ""}
              {e.old_pictures?.length > 0 && `, pictures: ${e.old_pictures.map((p) => p.name).join(", ")}`}
            </span>
            {e.old_body && <span className="block whitespace-pre-wrap break-words">{e.old_body}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function OpenMemo({ memo, index, total, onStep, onClose, canEdit }) {
  const version = memo.version;
  const hasFile = !!version?.pdf_path;
  const pictures = version?.pictures ?? [];
  const file = useQuery({
    queryKey: ["memoDocument", version?.pdf_path],
    queryFn: () => memoService.documentBlob(version.pdf_path),
    enabled: hasFile,
    staleTime: Infinity,
  });
  const [status, setStatus] = useState(hasFile ? "loading" : "ready");
  const [picturesReady, setPicturesReady] = useState(pictures.length === 0);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [markSeen] = useState(() => () => setReachedEnd(true));
  const [editing, setEditing] = useState(false);
  const [audience, setAudience] = useState(false);

  const broken = hasFile && status === "error";
  const download = async () => {
    try {
      saveBlob(file.data ?? (await memoService.documentBlob(version.pdf_path)), version.pdf_name || `${memo.number}.pdf`);
      // A file this screen cannot draw is read outside the app instead.
      if (broken) setReachedEnd(true);
    } catch (e) {
      toast.error(e.message || "The document could not be downloaded.");
    }
  };

  const newVersion = memo.toSign && memo.signedVersion != null && memo.signedVersion < memo.current_version;

  return (
    <ModalShell
      windowKind="record"
      open
      exitFirst
      onOpenChange={(next) => !next && onClose()}
      size="wide"
      className="h-[calc(100dvh-2rem)] !max-h-none w-[980px] max-md:h-auto"
      badge={<Megaphone size={11} />}
      badgeClassName="bg-muted text-muted-foreground"
      title={version?.subject}
      crumbs={["Memos", memo.number]}
      bodyClassName="gap-0 p-0"
      cancelLabel="Close"
      escLabel="to close"
      headerActions={
        <>
          {total > 1 && (
            <>
              <Button variant="ghost" size="icon-sm" className="max-sm:hidden" aria-label="Previous Memo" disabled={index === 0} onClick={() => onStep(-1)}>
                <ChevronUp />
              </Button>
              <Button variant="ghost" size="icon-sm" className="max-sm:hidden" aria-label="Next Memo" disabled={index >= total - 1} onClick={() => onStep(1)}>
                <ChevronDown />
              </Button>
            </>
          )}
          {hasFile && (
            <Button variant="ghost" size="icon-sm" aria-label="Download" title="Download" onClick={download}>
              <Download />
            </Button>
          )}
        </>
      }
      actions={memo.toSign && <SignButton memo={memo} canSign={reachedEnd} />}
    >
      <header className="shrink-0 border-b border-border bg-card px-5 py-5 sm:px-8 sm:py-6">
        <div className={COLUMN}>
          <div className="flex items-start justify-between gap-4">
            <h2 className="min-w-0 text-xl font-black tracking-tight text-balance break-words text-foreground">{version?.subject}</h2>
            <MemoMark memo={memo} />
          </div>
          <div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
            {/* Phones: the facts sit in two even columns, so From and For line up
                (wrapping each row on its own put them at different places). */}
            <dl className="flex flex-wrap gap-x-8 gap-y-3 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:gap-x-4">
              <Fact label="Memo no." mono>{memo.number}</Fact>
              <Fact label="From">{memo.poster?.name ?? "HR"}</Fact>
              <Fact label="Date">{formatWhen(memo.posted_at)}</Fact>
              <Fact label="For">{audienceLabel(memo)}</Fact>
              {memo.current_version > 1 && <Fact label="Version">{String(memo.current_version)}</Fact>}
              {memo.edited_at && <Fact label="Edited">{formatWhen(memo.edited_at)}</Fact>}
            </dl>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                  <Pencil size={14} /> Edit
                </Button>
                <Button variant="outline" size="sm" onClick={() => setAudience(true)}>
                  <Users size={14} /> Who it is for
                </Button>
                <PrintMemoButton memo={memo} />
              </div>
            )}
          </div>
          {newVersion && (
            <p className="mt-4 rounded-lg border border-amber-6 bg-amber-3 px-3 py-2 text-sm text-foreground">
              You signed Version {memo.signedVersion}. Version {memo.current_version} needs your signature.
            </p>
          )}
        </div>
      </header>

      <div className="shrink-0 bg-muted px-3 py-4 sm:px-8 sm:py-8">
        <div className={`${COLUMN} space-y-4`}>
          {version?.body && (
            <div className="bg-white px-6 py-10 text-neutral-900 shadow-sm ring-1 ring-black/10 sm:px-16 sm:py-16">
              <p className="max-w-[70ch] whitespace-pre-wrap break-words text-sm leading-relaxed">{version.body}</p>
            </div>
          )}
          {hasFile && file.isError && <QueryError title="The document could not be loaded." onRetry={file.refetch} />}
          {hasFile && file.isPending && (
            <div role="status" aria-label="Loading the document" className="aspect-[8.5/11] w-full animate-pulse bg-white ring-1 ring-black/10" />
          )}
          {file.data && <MemoDocument blob={file.data} name={version.pdf_name} onStatus={setStatus} />}
          {broken && <p className="text-center text-sm text-muted-foreground">Download the document to read it, then you can sign.</p>}
          {pictures.length > 0 && <MemoPictures pictures={pictures} onReady={() => setPicturesReady(true)} />}
          {status === "ready" && picturesReady && <EndOfDocument onSeen={markSeen} />}
        </div>
      </div>

      <div className="shrink-0 border-t border-border bg-card px-5 py-6 sm:px-8 sm:py-8">
        <div className={COLUMN}>
          {memo.signedAt && <YourSignature memo={memo} />}
          <SigningList memo={memo} canManage={canEdit} />
          {canEdit && <EditRecord memo={memo} />}
        </div>
      </div>

      <EditMemoDialog memo={memo} open={editing} onOpenChange={setEditing} />
      <AudienceDialog memo={memo} open={audience} onOpenChange={setAudience} />
    </ModalShell>
  );
}

/** What there is to read in a Version: the same Version with another file or other pictures starts afresh. */
const contentKey = (v) => [v?.id, v?.pdf_path, ...(v?.pictures ?? []).map((p) => p.path)].join(":");

/** One Memo: its document as pages and its pictures, then everyone asked to sign and who has. Each Version is read afresh. */
export default function MemoModal({ memo, ...props }) {
  if (!memo) return null;
  return <OpenMemo key={`${memo.id}:${contentKey(memo.version)}`} memo={memo} {...props} />;
}
