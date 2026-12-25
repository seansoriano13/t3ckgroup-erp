import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "fs";
import path from "path";

/**
 * Every edge function must check who is calling. The platform's own token
 * check accepts the public anon key, so it is not a gate on its own. This test
 * reads each function's source (they run in Deno and cannot be imported) and
 * fails, naming the function, when none of the known checks is present.
 */
const FUNCTIONS_DIR = path.resolve(process.cwd(), "supabase/functions");

const CHECKS = [
  "requireEmployee(req)",
  "callerEmail(req)",
  'rpc("get_employee_id")',
  "isAuthorizedCaller(",
  "adminTokenRejection(req)",
  'callerClient.rpc("is_super_admin")', // manage-employee-password: role check through the caller's own JWT
];

// Adding a name here needs a written reason beside it.
const ALLOWED_WITHOUT_CHECK = [
  // #1548: the caller is a supplier with no login. The invite token is the credential, checked and rate
  // limited by accreditation_supplier_file_ticket(), which alone says which storage path is signed.
  "accreditation-files",
];

const EMPLOYEE_GATED = [
  "cloudinary-upload-sign",
  "brochure-search",
  "odoo-po-rollup",
  "odoo-po-suggest",
  "odoo-product-search",
  "odoo-product-stock",
  "odoo-quotation-file",
  "odoo-quotation-link",
  "odoo-quotation-manifest",
  "odoo-sor-lookup",
  "odoo-supplier-search",
];

const read = (name) => readFileSync(path.join(FUNCTIONS_DIR, name, "index.ts"), "utf8");

const functionNames = readdirSync(FUNCTIONS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "_shared")
  .map((d) => d.name)
  .filter((name) => existsSync(path.join(FUNCTIONS_DIR, name, "index.ts")))
  .filter((name) => !ALLOWED_WITHOUT_CHECK.includes(name));

describe("edge functions check the caller", () => {
  it.each(functionNames)("%s checks who is calling", (name) => {
    const source = read(name);
    const found = CHECKS.some((check) => source.includes(check));
    expect(found, `edge function "${name}" does not check the caller`).toBe(true);
  });

  it.each(EMPLOYEE_GATED)("%s checks the caller before reading the body or calling Odoo", (name) => {
    const source = read(name);
    const gate = source.indexOf("requireEmployee(req)");
    expect(gate, `edge function "${name}" is missing requireEmployee(req)`).toBeGreaterThan(-1);
    const body = source.indexOf("await req.json()");
    if (body !== -1) expect(gate, `"${name}" reads the body before the check`).toBeLessThan(body);
    // Helpers are declared above the handler, so only calls made inside it count.
    const handler = source.indexOf("Deno.serve(");
    const odoo = source.slice(handler).search(/await (callOdoo|readTree|readP0s|find\w+|fetch\w+)\(/);
    if (odoo !== -1) expect(gate, `"${name}" calls Odoo before the check`).toBeLessThan(handler + odoo);
  });
});
