import { useState } from "react";
import { Printer } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/AuthContext";
import { openMemoPrintWindow, printMemo } from "@/lib/pdf/memoPrinter";

/**
 * HR and Super Admin: prints the Memo, then who signed it and who has not. The print window's "Save as PDF" makes
 * the file. The window opens in the click (popup blockers); the Memo is read and written into it afterwards.
 */
export default function PrintMemoButton({ memo }) {
  const { user } = useAuth();
  const [printing, setPrinting] = useState(false);
  const print = async () => {
    const printWindow = openMemoPrintWindow();
    if (!printWindow) {
      toast.error("Popup blocked. Allow popups to print.");
      return;
    }
    setPrinting(true);
    try {
      await printMemo(memo.id, { printWindow, printedBy: user?.name ?? null });
    } catch (e) {
      toast.error(e.message || "The Memo could not be printed.");
    } finally {
      setPrinting(false);
    }
  };
  return (
    <Button variant="outline" size="sm" disabled={printing} onClick={print}>
      <Printer size={14} /> {printing ? "Preparing…" : "Print"}
    </Button>
  );
}
