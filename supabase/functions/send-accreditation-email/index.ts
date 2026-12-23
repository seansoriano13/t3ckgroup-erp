// Supplier Accreditation: deliver the queued supplier emails (spec #1547, ticket #1551).
//
// Scheduled every 5 minutes by pg_cron (migration 20270126120000_1551_accreditation_emails.sql)
// through invoke_cron_edge_function, authenticated by Bearer CRON_SECRET or the
// service-role key (_shared/cronAuth.ts).
//
// It sends nothing until ACCREDITATION_EMAIL_MODE is "test" or "live" and the key,
// sender and app address are set: see docs/accreditation-email-setup.md. The rules
// are in _shared/accreditationEmail.ts; claiming a row is the database's job, so two
// runs at once never take the same one.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { isAuthorizedCaller } from "../_shared/cronAuth.ts";
import { sendQueued, type EmailRow } from "../_shared/accreditationEmail.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function claim(limit: number): Promise<EmailRow[]> {
  const { data, error } = await admin.rpc("accreditation_email_claim", { p_limit: limit });
  if (error) throw new Error(`Claiming emails failed: ${error.message}`);
  return (data ?? []) as EmailRow[];
}

async function done(row: EmailRow, outcome: { sentTo: string | null; error: string | null }) {
  const { error } = await admin.rpc("accreditation_email_done", {
    p_id: row.id,
    p_attempt: row.attempts,
    p_sent_to: outcome.sentTo,
    p_error: outcome.error,
  });
  // Carry on: the row stays "sending" and is taken up again later under the same key.
  if (error) console.error(`[send-accreditation-email] recording ${row.id} failed: ${error.message}`);
  else if (outcome.error) console.error(`[send-accreditation-email] ${row.id} (${row.kind}): ${outcome.error}`);
}

Deno.serve(async (req: Request) => {
  if (
    !isAuthorizedCaller(req.headers.get("Authorization"), {
      cronSecret: Deno.env.get("CRON_SECRET"),
      serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
    })
  ) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const result = await sendQueued(Deno.env.toObject(), {
      claim,
      done,
      post: (url, init) => fetch(url, init),
      pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    console.log(`[send-accreditation-email] ${result.skipped ?? `sent ${result.sent}, failed ${result.failed}`}`);
    return jsonResponse({ success: true, ...result });
  } catch (err) {
    console.error("[send-accreditation-email] Error:", err);
    return jsonResponse({ success: false, error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
