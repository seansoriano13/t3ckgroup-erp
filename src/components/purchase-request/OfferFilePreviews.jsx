import { useState } from "react";
import { FileText } from "lucide-react";

import { AttachmentList } from "@/components/ui/Attachments";
import { ExternalLink } from "@/components/ui/external-link";
import { Image } from "@/components/ui/image";
import { cloudinaryFirstPage } from "@/lib/cloudinaryThumb";

/** One file as a small picture of its first page; a file Cloudinary cannot draw shows an icon. */
function FilePreview({ file, tag }) {
  const [broken, setBroken] = useState(false);
  const picture = broken ? null : cloudinaryFirstPage(file.url);
  return (
    <li className="w-[5.25rem]">
      <ExternalLink
        href={file.url}
        aria-label={`Open ${file.name}, ${tag}`}
        title={file.name}
        className="group block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
      >
        <span className="block h-[6.5rem] overflow-hidden rounded-md border border-border bg-muted transition-colors group-hover:border-mauve-8">
          {picture ? (
            <Image src={picture} alt="" loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-cover object-top" />
          ) : (
            <span className="grid h-full place-items-center text-muted-foreground">
              <FileText size={20} aria-hidden="true" />
            </span>
          )}
        </span>
        <span className="mt-1 block truncate text-[11px] font-semibold text-foreground group-hover:underline">{file.name}</span>
      </ExternalLink>
    </li>
  );
}

/**
 * The Offer's Files under its price on the Canvass grid: the supplier's quotation, a brochure. Each
 * shows its first page and opens in a new tab, so the Boss reads it without opening the Offer.
 * The grid shows this only to whoever may see the Canvass's prices: a quotation shows its prices.
 */
export default function OfferFilePreviews({ files, tag }) {
  const linked = (files ?? []).filter((f) => f?.url);
  const privateOnes = (files ?? []).filter((f) => f && !f.url && f.path);
  if (linked.length === 0 && privateOnes.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="cell-files" role="group" aria-label={`Files, ${tag}`}>
      {linked.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {linked.map((file) => (
            <FilePreview key={file.url} file={file} tag={tag} />
          ))}
        </ul>
      )}
      {privateOnes.length > 0 && <AttachmentList attachments={privateOnes} compact />}
    </div>
  );
}
