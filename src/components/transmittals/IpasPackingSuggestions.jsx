import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { transmittalService } from "@/services/transmittalService";
import { ipasErrorMessage } from "@/utils/ipas";
import { checkPackingFile } from "@/utils/packingFiles";

/**
 * Packing List files already on the slip's IPAS (#1537, spec #1534), each with Use this file. Nothing is
 * added until it is clicked; the slip then keeps its own copy (`onUse` gets the fetched File). The read goes
 * through the IPAS tables' own policies, so a person who may not read an IPAS (the Warehouse) sees nothing.
 *
 *   ipas   `[{ id, number }]` the IPAS on the slip's lines
 *   used   ids of the IPAS files already copied onto the slip (never matched by name)
 *   onUse  `async (file: File) => void`
 */
export default function IpasPackingSuggestions({ ipas, used, onUse }) {
  const ids = [...new Set(ipas.map((i) => i.id).filter(Boolean))].sort();
  const [busyId, setBusyId] = useState(null);
  const { data: files = [] } = useQuery({
    queryKey: ["ipas-packing-files", ids],
    queryFn: () => transmittalService.ipasPackingFiles(ipas),
    enabled: ids.length > 0,
  });
  if (ids.length === 0 || files.length === 0) return null;

  const use = async (file) => {
    setBusyId(file.id);
    try {
      await onUse(await transmittalService.fetchIpasFile(file));
    } catch (error) {
      toast.error(`${file.fileName} could not be used. ${ipasErrorMessage(error, "Try again.")}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-1 rounded-md border border-dashed border-border p-2" data-testid="ipas-packing-suggestions">
      <p className="text-muted-foreground">On the IPAS</p>
      <ul className="space-y-1">
        {files.map((file) => {
          const added = used.includes(file.id);
          const problem = checkPackingFile({ name: file.fileName, size: 0 });
          return (
            <li key={file.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">
                {file.ipasNumber} · <span className="font-medium">{file.fileName}</span>
              </span>
              {added ? (
                <span className="shrink-0 text-muted-foreground">Added</span>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={Boolean(problem) || busyId !== null}
                  title={problem ?? undefined}
                  aria-label={`Use ${file.fileName}`}
                  onClick={() => use(file)}
                >
                  <Copy size={14} />
                  Use this file
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
