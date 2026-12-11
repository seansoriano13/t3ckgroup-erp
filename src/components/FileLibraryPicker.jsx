import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Spinner from "./ui/Spinner";
import { fileLibraryService, fileToAttachment, moduleLabel } from "../services/fileLibraryService";

/**
 * The "Files" source of the shared file picker (spec #1399, #1402). Collapsed to a single button; opened, it shows
 * the files people attached lately, searches them by name and hands the pick back as a linked attachment (never
 * an upload). The database lists only files from records the person can open.
 */
export default function FileLibraryPicker({ onPick, disabled = false, compact = false }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);

  const results = useQuery({
    queryKey: ["fileLibraryPicker", query],
    queryFn: () => fileLibraryService.list({ query, limit: 30 }),
    enabled: open,
    staleTime: 30_000,
  });
  // A Packing List file has no public link, so it cannot be attached again.
  const files = (results.data?.files ?? []).filter((file) => file.url);

  if (!open) {
    return (
      <Button
        type="button"
        variant={compact ? "ghost" : "outline"}
        size={compact ? "xs" : undefined}
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={compact ? "gap-1 text-[11px] text-muted-foreground" : "mb-1 w-full justify-start gap-1.5 text-sm"}
      >
        <FolderOpen size={compact ? 12 : 14} /> Files
      </Button>
    );
  }

  return (
    <div className="mb-2 space-y-1.5 rounded-lg border border-border p-2">
      <div className="flex gap-1.5">
        <Input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              setQuery(text.trim());
            }
          }}
          placeholder="Search by file name"
          aria-label="Search files"
        />
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
      <div className="max-h-48 space-y-0.5 overflow-y-auto">
        {results.isFetching && <Spinner size="sm" />}
        {results.isError && <p className="px-1 text-xs text-destructive">{results.error.message}</p>}
        {!results.isFetching && !results.isError && files.length === 0 && (
          <p className="px-1 py-2 text-center text-xs text-muted-foreground">No files found.</p>
        )}
        {files.map((file) => (
          <Button
            key={`${file.module}:${file.recordId}:${file.url}`}
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              onPick(fileToAttachment(file));
              setOpen(false);
            }}
            className="h-auto w-full flex-col items-start gap-0 rounded-lg px-2.5 py-1.5 text-left"
          >
            <span className="block w-full truncate text-sm">{file.name}</span>
            <span className="block w-full truncate text-[11px] font-normal text-muted-foreground">
              {moduleLabel(file.module)}
              {file.recordLabel ? ` · ${file.recordLabel}` : ""}
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
}
