import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ACCREDITATION_GROUPS } from "@/constants/accreditation";
import { accreditationService } from "@/services/accreditationService";
import { formatDateOnly } from "@/utils/formatDate";

/**
 * The application's papers in their three groups. A group this person may not open shows no file
 * name (the database returns none). #1549 puts the verdicts on these rows.
 */
export default function AccreditationPapers({ papers, openGroups }) {
  const [error, setError] = useState(null);
  const openFile = async (path) => {
    setError(null);
    try {
      window.open(await accreditationService.openUrl(path), "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm font-semibold text-destructive">
          {error}
        </p>
      )}
      {ACCREDITATION_GROUPS.map((group) => {
        const inGroup = papers.filter((p) => p.group_no === group.no);
        if (inGroup.length === 0) return null;
        const mayOpen = openGroups.includes(group.no);
        return (
          <section key={group.no} className="space-y-1">
            <h3 className="text-sm font-bold text-foreground">{group.label}</h3>
            <ul className="divide-y divide-border rounded-xl border border-border">
              {inGroup.map((paper) => (
                <li key={paper.id} data-testid={`paper-${paper.label}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground">
                      {paper.label}
                      {!paper.required && <span className="text-muted-foreground"> (optional)</span>}
                    </p>
                    <p className="break-all text-xs text-muted-foreground">
                      {mayOpen ? (
                        <>
                          <span>{paper.file?.file_name ?? "No file"}</span>
                          {paper.file?.expiry_date && <span>{` · expires ${formatDateOnly(paper.file.expiry_date)}`}</span>}
                        </>
                      ) : (
                        <span title="Only the roles set to open this group see its files.">Hidden</span>
                      )}
                    </p>
                  </div>
                  {mayOpen && paper.file && (
                    <Button type="button" variant="outline" size="sm" onClick={() => openFile(paper.file.path)}>
                      Open
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
