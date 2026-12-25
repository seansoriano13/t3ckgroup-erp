// Signed storage links for a supplier holding an Accreditation Invite token (#1548, ADR 0062).
//
// The visitor has no login, so there is no employee to check: the token is checked, and rate
// limited, by accreditation_supplier_file_ticket(), which alone says which path may be signed.
// The bucket has no anonymous policy; these short-lived links are the only way in.
//
// verify_jwt = false (supabase/config.toml): the token is the credential.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { corsHeaders, jsonResponse } from "../_shared/odoo.ts";
import { callerAddress, parseFileRequest } from "../_shared/accreditationFiles.ts";

const BUCKET = "accreditation-papers";
const OPEN_SECONDS = 600;

const admin = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const request = parseFileRequest(await req.json().catch(() => null));
  if (!request) return jsonResponse({ ok: false, reason: "bad_request" });

  const { data: ticket, error } = await admin.rpc("accreditation_supplier_file_ticket", {
    p_token: request.token,
    p_action: request.action,
    p_paper_id: request.paperId,
    p_client_ip: callerAddress(req.headers.get("x-forwarded-for")),
    p_mime_type: request.mimeType,
    p_size_bytes: request.sizeBytes,
  });
  if (error) return jsonResponse({ ok: false, reason: "failed" });
  if (!ticket?.ok) return jsonResponse(ticket);

  const storage = admin.storage.from(BUCKET);
  if (request.action === "upload") {
    const signed = await storage.createSignedUploadUrl(ticket.path);
    if (signed.error) return jsonResponse({ ok: false, reason: "failed" });
    return jsonResponse({ ok: true, path: ticket.path, uploadToken: signed.data.token });
  }
  const signed = await storage.createSignedUrl(ticket.path, OPEN_SECONDS);
  if (signed.error) return jsonResponse({ ok: false, reason: "failed" });
  return jsonResponse({ ok: true, url: signed.data.signedUrl });
});
