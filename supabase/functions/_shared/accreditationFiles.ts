// Pure and runtime-agnostic: imported by the accreditation-files edge function (Deno)
// and by the frontend test runner. No Deno/Node/browser imports here.

export interface FileRequest {
  token: string;
  action: "upload" | "open";
  paperId: string;
  mimeType: string | null;
  sizeBytes: number | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request body, or null when it is not one. The database checks the token and the paper. */
export function parseFileRequest(body: unknown): FileRequest | null {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.token !== "string" || !b.token || b.token.length > 200) return null;
  if (b.action !== "upload" && b.action !== "open") return null;
  if (typeof b.paperId !== "string" || !UUID.test(b.paperId)) return null;
  return {
    token: b.token,
    action: b.action,
    paperId: b.paperId,
    mimeType: typeof b.mimeType === "string" ? b.mimeType : null,
    sizeBytes: Number.isInteger(b.sizeBytes) ? (b.sizeBytes as number) : null,
  };
}

/** The LAST entry of x-forwarded-for, the one the caller cannot set. */
export function callerAddress(forwardedFor: string | null | undefined): string {
  return (forwardedFor ?? "").split(",").pop()?.trim() || "unknown";
}
