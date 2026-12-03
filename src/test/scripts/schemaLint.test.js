import { describe, it, expect } from "vitest"
import {
  findOpenWritePolicies,
  findDefinerWithoutSearchPath,
  findUncheckedDefiner,
} from "../../../scripts/schema-lint.mjs"

const policy = (name, cmd, body) => `create policy "${name}" on public."t1"
  as permissive
  for ${cmd}
  to authenticated
  ${body};
`

const fn = (name, attrs, body, returns = "jsonb") => `CREATE OR REPLACE FUNCTION public.${name}(p uuid)
 RETURNS ${returns}
 LANGUAGE plpgsql
 ${attrs}
AS $function$
${body}
$function$
;
`

describe("findOpenWritePolicies", () => {
  it("finds an open insert policy", () => {
    expect(findOpenWritePolicies(policy("p_ins", "insert", "with check (true)"))).toEqual(["t1:p_ins"])
  })
  it("finds an open policy on all", () => {
    expect(findOpenWritePolicies(policy("p_all", "all", "using (true)\n  with check (true)"))).toEqual(["t1:p_all"])
  })
  it("ignores a select policy with using (true)", () => {
    expect(findOpenWritePolicies(policy("p_sel", "select", "using (true)"))).toEqual([])
  })
  it("ignores a write policy with a real check", () => {
    expect(findOpenWritePolicies(policy("p_ok", "update", "using (owner = get_employee_id())"))).toEqual([])
  })
})

describe("definer functions", () => {
  it("finds a definer function without search_path", () => {
    expect(findDefinerWithoutSearchPath(fn("f_a", "SECURITY DEFINER", "select 1;"))).toEqual(["f_a"])
  })
  it("accepts a definer function with search_path", () => {
    expect(findDefinerWithoutSearchPath(fn("f_b", "SECURITY DEFINER\n SET search_path TO 'public'", "select 1;"))).toEqual([])
  })
  it("lists a definer function that never checks the caller", () => {
    expect(findUncheckedDefiner(fn("f_c", "SECURITY DEFINER", "select 1;"))).toEqual(["f_c"])
  })
  it("does not list a definer function that calls get_employee_id()", () => {
    expect(findUncheckedDefiner(fn("f_d", "SECURITY DEFINER", "select public.get_employee_id();"))).toEqual([])
  })
  it("ignores a trigger function", () => {
    expect(findUncheckedDefiner(fn("f_e", "SECURITY DEFINER", "select 1;", "trigger"))).toEqual([])
  })
})
