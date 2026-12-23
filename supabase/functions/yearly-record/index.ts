// Makes a year's record as Excel files and hands out links to them (#1847).
// All of it is in _shared/yearlyRecordRun.ts.
//
// Deployed with verify_jwt = false (supabase/config.toml): it calls itself with
// the service-role key for each next file, and checks every other caller in the
// database (is_super_admin, yearly_record_download).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { isAuthorizedCaller } from "../_shared/cronAuth.ts";
import { handleYearlyRecord, type YearlyRecordDeps } from "../_shared/yearlyRecordRun.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

const deps: YearlyRecordDeps = {
  isItself: (authorization) => isAuthorizedCaller(authorization, { serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }),
  admin: createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY),
  caller: (authorization) =>
    createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authorization } } }),
  background: (work) => EdgeRuntime.waitUntil(work.catch((error) => console.error("yearly-record:", error))),
  next: async (runId) => {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/yearly-record`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "run", runId }),
    });
    if (!res.ok) throw new Error(`Could not start the next file (${res.status})`);
    await res.body?.cancel();
  },
};

Deno.serve((req) => handleYearlyRecord(req, deps));
