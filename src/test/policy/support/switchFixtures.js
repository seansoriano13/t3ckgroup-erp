/**
 * Lets a test describe a person by the old access switches (`is_hr: true`), which the real
 * `employees` no longer has (#1853, ADR 0064).
 *
 * The test database gets the columns back with a pair of triggers: a switch the service role writes
 * puts the person in the right's starting Access Group, and the columns follow the groups. Nothing in
 * the application may read them: 1846-nothing-reads-old-switches.test.js holds that, and it leaves
 * out only the two functions made here.
 *
 * Service role and plain SQL only. A signed-in person who writes a switch is refused, as they are by
 * the missing column: give access with trySetAccess, or access_create_employee.
 */
import { serviceClient, sql } from "./stack.js"

/** right -> the switch a fixture may use for it. */
export const FIXTURE_SWITCHES = {
    sales: "has_sales_flow",
    retail: "has_retail_access",
    bug_reports: "has_bug_report_access",
    purchasing: "has_purchasing_flow",
    finance: "has_finance_flow",
    logistics: "has_logistics_flow",
    task_flow: "has_task_flow",
    leave_management: "can_manage_leaves",
    flow_editor: "can_edit_sales_flows",
    hr: "is_hr",
    super_admin: "is_super_admin",
}

/** The functions this adds, for the check that nothing else names a switch. */
export const FIXTURE_FUNCTIONS = ["_test_switches_to_groups", "_test_groups_to_switches"]

const rights = Object.entries(FIXTURE_SWITCHES)
const asJson = (row) => `jsonb_build_object(${rights.map(([right, column]) => `'${right}', coalesce(${row}.${column}, false)`).join(", ")})`

// Task Flow was on unless a row said otherwise, and many fixtures still lean on it.
const INSTALL = `
    alter table public.employees
      ${rights.map(([right, column]) => `add column if not exists ${column} boolean default ${right === "task_flow"}`).join(",\n      ")};

    create or replace function public._test_switches_to_groups() returns trigger
    language plpgsql security definer set search_path = public, pg_temp as $$
    declare
      v_new jsonb := ${asJson("new")};
      v_old jsonb := case when tg_op = 'UPDATE' then ${asJson("old")} else '{}' end;
      v_on text[];
      v_off text[];
    begin
      if coalesce(current_setting('test.filling', true), '') = 'on' then return null; end if;
      select coalesce(array_agg(key) filter (where value = 'true' and v_old -> key is distinct from value), '{}'),
             coalesce(array_agg(key) filter (where value = 'false' and v_old -> key = 'true'), '{}')
        into v_on, v_off from jsonb_each(v_new);
      if v_on = '{}' and v_off = '{}' then return null; end if;
      if public.get_employee_id() is not null then
        if tg_op = 'INSERT' and v_on = '{task_flow}' then return null; end if;
        raise exception 'employees has no access switches: they are for fixtures only' using errcode = '42501';
      end if;
      perform set_config('access.copying', 'on', true);
      insert into public.access_group_members (group_id, employee_id)
        select id, new.id from public.access_groups where key = any(v_on) on conflict do nothing;
      delete from public.access_group_members m using public.access_groups g
        where g.id = m.group_id and g.key = any(v_off) and m.employee_id = new.id;
      perform set_config('access.copying', '', true);
      perform public._access_sync(new.id);
      return null;
    end $$;
    drop trigger if exists test_switches_to_groups on public.employees;
    create trigger test_switches_to_groups after insert or update on public.employees
      for each row execute function public._test_switches_to_groups();

    create or replace function public._test_groups_to_switches() returns trigger
    language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      perform set_config('test.filling', 'on', true);
      update public.employees set
        ${rights.map(([right, column]) => `${column} = '${right}' = any(new.full_rights)`).join(",\n        ")}
      where id = new.employee_id;
      perform set_config('test.filling', '', true);
      return null;
    end $$;
    drop trigger if exists test_groups_to_switches on public.access_last_synced;
    create trigger test_groups_to_switches after insert or update on public.access_last_synced
      for each row execute function public._test_groups_to_switches();

    notify pgrst, 'reload schema';
`

export async function installSwitchFixtures() {
    await sql().query(INSTALL)
    // PostgREST learns the new columns a moment after the notice. A write is checked against what it
    // knows, a read is not, so ask with an update that matches nobody.
    const nobody = Object.fromEntries(Object.values(FIXTURE_SWITCHES).map((column) => [column, false]))
    for (let tries = 0; ; tries++) {
        const { error } = await serviceClient().from("employees").update(nobody).eq("email", "nobody@switch.fixtures")
        if (!error) return
        if (tries >= 50) throw new Error(`The API never saw the fixture switches: ${error.message}`)
        await new Promise((resolve) => setTimeout(resolve, 200))
    }
}
