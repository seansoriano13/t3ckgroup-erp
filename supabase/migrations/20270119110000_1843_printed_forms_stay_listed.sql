-- ==============================================================================
-- 20270119110000_1843_printed_forms_stay_listed.sql
--
-- #1843 (spec #1838): printed forms take their code and revision from the company forms list, so a form the app
-- prints (print_key set) can no longer be retired while the app still prints it. Replaces retire_company_form()
-- from 20270119100000 with that one refusal added; the grants stay as they are. Changes no data. Safe to run twice.
-- ==============================================================================

create or replace function public.retire_company_form(p_form_id uuid)
returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_form public.company_forms;
begin
  if v_actor is null or not public.company_form_is_keeper() then
    raise exception 'Only HR and Super Admin can change the forms list.' using errcode = '42501';
  end if;
  select * into v_form from public.company_forms where id = p_form_id for update;
  if not found or v_form.retired_at is not null then
    raise exception 'This form is no longer on the list.' using errcode = '22023';
  end if;
  if v_form.print_key is not null then
    raise exception 'The app prints this form, so it cannot be retired.' using errcode = '22023';
  end if;

  update public.company_forms set retired_at = now(), retired_by = v_actor where id = p_form_id;

  perform public.company_form_log(
    p_form_id, 'RETIRED',
    format('retired the form “%s”.', v_form.name),
    jsonb_build_object('code', v_form.code, 'revision', v_form.revision));
end;
$function$;

notify pgrst, 'reload schema';
