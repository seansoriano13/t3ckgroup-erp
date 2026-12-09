import { useState } from "react";
import toast from "react-hot-toast";

import { transmittalService } from "@/services/transmittalService";
import { ipasErrorMessage } from "@/utils/ipas";
import IpasPackingSuggestions from "./IpasPackingSuggestions";
import PackingListFiles from "./PackingListFiles";

/**
 * A saved Transmittal's Packing List files (#1535): adds upload at once, remove and open work in place.
 * A file that fails says which one, and the others still go. `onChanged` runs after any change so the
 * record re-reads the slip.
 */
export default function PackingListSection({ transmittal, canChange, onChanged }) {
  const [busy, setBusy] = useState(false);
  const files = (transmittal.packingFiles ?? []).map((f) => ({ ...f, key: f.id, fileName: f.file_name }));

  const add = async (picked) => {
    setBusy(true);
    try {
      const { added, failed } = await transmittalService.attachPackingFiles(transmittal.id, picked);
      for (const { file, error } of failed) {
        toast.error(`${file.name} could not be added. ${ipasErrorMessage(error, "Try again.")}`);
      }
      if (added.length > 0) toast.success(added.length === 1 ? "File added." : `${added.length} files added.`);
      if (added.length > 0) onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (file) => {
    setBusy(true);
    try {
      await transmittalService.removePackingFile(file);
      onChanged?.();
    } catch (error) {
      toast.error(ipasErrorMessage(error, "The file could not be removed."));
    } finally {
      setBusy(false);
    }
  };

  const open = async (file) => {
    try {
      window.open(await transmittalService.packingFileUrl(file.storage_path), "_blank", "noopener");
    } catch (error) {
      toast.error(ipasErrorMessage(error, "The file could not be opened."));
    }
  };

  // Use this file (#1537): only for someone who may change the slip's files; the IPAS read is policy-gated.
  const ipas = [...new Map((transmittal.lines ?? []).map((l) => [l.ipas_id, { id: l.ipas_id, number: l.ipas?.number }])).values()].filter((i) => i.id);
  const use = async (file) => {
    await transmittalService.attachPackingFile(transmittal.id, file);
    onChanged?.();
  };
  const suggestions = canChange ? (
    <IpasPackingSuggestions ipas={ipas} used={files.map((f) => f.source_ipas_document_file_id).filter(Boolean)} onUse={use} />
  ) : null;

  return <PackingListFiles files={files} canChange={canChange} busy={busy} onAdd={add} onRemove={remove} onOpen={open} footer={suggestions} />;
}
