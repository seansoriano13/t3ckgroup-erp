import { useState } from "react";
import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import { buildAccreditationCertificate } from "@/lib/pdf/accreditationCertificate";
import { openPrintWindow, printIntoWindow } from "@/lib/pdf/htmlPrinter";
import { cn } from "@/lib/utils";

/**
 * Prints the Certificate of Accreditation (#1550); the browser's print dialog also saves it as a PDF.
 * `certificate()` returns the facts, or a promise of them, so the window opens while the click is fresh.
 */
export default function CertificateButton({ certificate, className }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const print = async () => {
    setError(null);
    const printWindow = openPrintWindow("Certificate");
    if (!printWindow) {
      setError("The certificate window was blocked. Allow pop-ups for this site, then try again.");
      return;
    }
    setBusy(true);
    try {
      await printIntoWindow(printWindow, buildAccreditationCertificate(await certificate()));
    } catch (e) {
      printWindow.close();
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1">
      <Button type="button" variant="outline" className={cn("gap-1.5", className)} disabled={busy} onClick={print}>
        <Printer size={14} />
        Print certificate
      </Button>
      {error && (
        <p role="alert" className="text-xs font-semibold text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
