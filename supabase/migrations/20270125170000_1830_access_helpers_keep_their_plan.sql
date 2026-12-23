-- ==============================================================================
-- Spec #1830 (docs/adr/0064): the access helpers keep their query plan.
--
-- A SQL function called from inside another function is planned again on every
-- call. The helpers now join the access engine's tables, which made that costly:
-- on staging's data, reading Purchase Request lines and Group Task activity took
-- about twice as long. plpgsql keeps the plan for the session. Same names,
-- signatures, answers and grants; only the language changes.
--
-- get_employee_id() stays SQL on purpose: `notifications` reads were four times
-- slower with it in plpgsql.
--
-- SAFE TO RUN more than once.
-- ==============================================================================

create or replace function public.is_super_admin()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full'
                      and h.right_key = 'super_admin')
      from public.employees e where e.email = auth.jwt() ->> 'email');
end;
$function$;

create or replace function public.is_hr()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full'
                      and h.right_key = 'hr')
      from public.employees e where e.email = auth.jwt() ->> 'email');
end;
$function$;

create or replace function public.can_manage_leaves()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full'
                      and h.right_key = 'leave_management')
      from public.employees e where e.email = auth.jwt() ->> 'email');
end;
$function$;

create or replace function public.can_edit_sales_flows()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full'
                      and h.right_key = 'flow_editor')
      from public.employees e where e.email = auth.jwt() ->> 'email');
end;
$function$;

create or replace function public.auth_uid_is_hr()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = auth.uid() and h.level = 'full'
                      and h.right_key = 'hr'));
end;
$function$;

create or replace function public._employee_has_purchasing_access(p_employee_id uuid)
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = p_employee_id and h.level = 'full'
                      and h.right_key = 'purchasing'));
end;
$function$;

create or replace function public.has_purchasing_access()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key = 'purchasing'));
end;
$function$;

create or replace function public.has_finance_access()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key = 'finance'));
end;
$function$;

create or replace function public.has_logistics_access()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key = 'logistics'));
end;
$function$;

create or replace function public.can_handle_retail_queue()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key in ('super_admin', 'retail')));
end;
$function$;

create or replace function public.can_read_bug_reports()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key in ('super_admin', 'bug_reports')));
end;
$function$;

create or replace function public.can_manage_venues()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key in ('hr', 'super_admin')));
end;
$function$;

create or replace function public.can_manage_activity_settings()
returns boolean language plpgsql stable security definer set search_path = ''
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key in ('hr', 'super_admin')));
end;
$function$;

create or replace function public.can_manage_group_tasks()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select coalesce(
      (select e.is_head
           or exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full'
                      and h.right_key in ('hr', 'super_admin'))
         from public.employees e
        where e.id = public.get_employee_id() and e.is_deleted is not true),
      false
    ));
end;
$function$;

create or replace function public._ipas_employee_can_read(p_employee_id uuid)
returns boolean language plpgsql stable security definer set search_path = public
as $function$

  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  return (select exists (
      select 1 from employees e
      where e.id = p_employee_id
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

create or replace function public.ipas_can_read()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

create or replace function public.ipas_can_read_bank_details()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
            where l.employee_id = e.id
              and l.list_key in ('s1_approved', 's3_approved')
          )
        )
    ));
end;
$function$;

-- Runs once per row of a Purchase Request's lines, messages and members.
create or replace function public.can_read_purchase_request(p_request_id uuid)
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (
    select not exists (
        select 1 from purchase_requests r
        where r.id = p_request_id and r.deleted_at is not null
      )
      and (
        coalesce(is_super_admin(), false)
        or is_purchase_request_member(p_request_id)
        or public._is_request_approver(get_employee_id())
        or (
          has_purchasing_access()
          and exists (
            select 1 from purchase_requests r
            where r.id = p_request_id and r.buyer_id is null
          )
        )
      )
  );
end;
$function$;
