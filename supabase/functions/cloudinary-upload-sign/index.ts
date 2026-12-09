// Signs a Cloudinary upload so only a signed-in, active employee can upload to
// the company account (#1621). Deploy with JWT verification ON. The API key and
// secret live only in function secrets CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET.

import { corsHeaders } from "../_shared/odoo.ts";
import { requireEmployee } from "../_shared/caller.ts";
import { handleSignRequest } from "../_shared/cloudinarySign.ts";

Deno.serve((req) =>
  handleSignRequest(
    req,
    {
      requireEmployee: (req: Request) => requireEmployee(req),
      apiKey: Deno.env.get("CLOUDINARY_API_KEY") || "",
      apiSecret: Deno.env.get("CLOUDINARY_API_SECRET") || "",
    },
    corsHeaders,
  ),
);
