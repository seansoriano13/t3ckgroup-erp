import { useState } from "react";
import { Download } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { companyFormsService } from "@/services/companyFormsService";

/** Downloads a form's file (current or earlier), asking for its link at the click. */
export default function FormDownload({ file, label, children = "Download" }) {
  const [busy, setBusy] = useState(false);
  const download = async (e) => {
    e.stopPropagation();
    setBusy(true);
    try {
      window.open(await companyFormsService.downloadUrl(file), "_blank", "noopener,noreferrer");
    } catch {
      toast.error("This file could not be opened.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant="outline" size="xs" onClick={download} disabled={busy} aria-label={label} title={file.file_name}>
      <Download size={12} /> {children}
    </Button>
  );
}
