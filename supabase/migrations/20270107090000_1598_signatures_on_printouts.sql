-- ==============================================================================
-- 20270107090000_1598_signatures_on_printouts.sql
--
-- Spec #1587, ticket #1598: anyone who can open a record prints it with every
-- signer's signature.
--
-- The `signatures` bucket is readable by the file's owner, by HR and Super
-- Admins, and (since #241) by whoever reads IPAS, for the files signed with.
-- That left a Transmittal, a Canvass, an S0 Evaluation, a TSR and an HR form
-- printing names only for everyone else. This adds one more read rule, built
-- like the IPAS one: a file may be read when the caller can read a record whose
-- printout uses exactly that file.
--
--   S0 Evaluation   the signature kept on a sign-off that was not declined, on
--                   an S0 Evaluation the caller can read (costing_can_read)
--   HR forms        the employee's, Head's and HR's signatures kept on the form
--                   (Service Incentive Leave, Offset, LWOP, Overtime, Undertime),
--                   on a form the caller can read (the tables' own select rules:
--                   own form, the form's Head, HR / Super Admin / leave managers)
--   Transmittal     the current signature of a person who signed a stage, or a
--   and TSR         Check by slot, without declining it, on a slip the caller
--                   can read (transmittal_can_read). These records keep no copy.
--                   A TSR is the Technical inspection stage of a slip, so its
--                   Checked by is covered here.
--   Canvass         the current signature of the Canvasser of a Canvass the
--                   caller can read (canvass_request_can_read)
--
-- Bucket paths are `<owner employee id>/<uuid>.png`, and some of the columns read
-- here can be written by a client, so every match also requires the file's first
-- folder to be the person the record names: the sign-off's signer, the Canvasser
-- or Transmittal signer, the form's employee (employee column), its Head
-- (head_id) and the HR officer who processed it (hr_processed_by). A forged
-- path in someone else's folder opens nothing. The guard triggers at the end stop
-- a client writing such a path in the first place.
--
-- Nothing else is opened: not a signer's older versions, not a file only on
-- records the caller cannot read, not a declined signature. No record becomes
-- readable to anyone new, and the own-or-HR and IPAS rules are untouched.
--
-- Security definer with a fixed search_path, like ipas_signature_readable: the
-- answer must not depend on what the caller may read in the tables it looks at.
-- Re-runnable: create or replace for the function, drop-then-create for the policy.
-- ==============================================================================

create or replace function public.printed_signature_readable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_name is not null
     and (
       -- S0 Evaluation: the signature kept on a sign-off that was not declined.
       exists (
         select 1
           from public.costing_signoffs s
          where s.signature_version = p_name
            and split_part(p_name, '/', 1) = s.signed_by::text
            and not s.signature_declined
            and public.costing_can_read(public.costing_matrix_opp(s.matrix_id))
       )
       -- Canvass: the Canvasser's current signature.
       or exists (
         select 1
           from public.employees e
           join public.request_canvasses c on c.canvasser_id = e.id
          where e.signature_path = p_name
            and split_part(p_name, '/', 1) = e.id::text
            and public.canvass_request_can_read(c.request_id)
       )
       -- Transmittal and TSR: a stage signer's current signature, not declined.
       or exists (
         select 1
           from public.employees e
           join public.transmittal_stages g
             on (g.first_signer_id = e.id and g.first_signed_at is not null and not g.first_signature_declined)
             or (g.second_signer_id = e.id and g.second_signed_at is not null and not g.second_signature_declined)
          where e.signature_path = p_name
            and split_part(p_name, '/', 1) = e.id::text
            and public.transmittal_can_read(g.transmittal_id)
       )
       -- Transmittal: a Check by signer's current signature, not declined.
       or exists (
         select 1
           from public.employees e
           join public.transmittals t
             on (t.check_by_first_id = e.id and t.check_by_first_at is not null and not t.check_by_first_signature_declined)
             or (t.check_by_second_id = e.id and t.check_by_second_at is not null and not t.check_by_second_signature_declined)
          where e.signature_path = p_name
            and split_part(p_name, '/', 1) = e.id::text
            and public.transmittal_can_read(t.id)
       )
       -- HR forms: the employee's, Head's and HR's kept signatures, on a form the caller can read.
       or exists (
         with me as (
           select e.id,
                  (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)) as wide
             from public.employees e
            where e.id = public.get_employee_id()
         )
         select 1
           from me, public.sil_leaves f
          where (
                  (f.employee_signature_version = p_name and split_part(p_name, '/', 1) = f.employee_id::text)
               or (f.head_signature_version = p_name and split_part(p_name, '/', 1) = f.head_id::text)
               or (f.hr_signature_version = p_name and split_part(p_name, '/', 1) = f.hr_processed_by::text)
              )
            and (me.wide or f.employee_id = me.id or f.head_id = me.id)
       )
       or exists (
         with me as (
           select e.id,
                  (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)) as wide
             from public.employees e
            where e.id = public.get_employee_id()
         )
         select 1
           from me, public.offset_leaves f
          where (
                  (f.employee_signature_version = p_name and split_part(p_name, '/', 1) = f.employee_id::text)
               or (f.head_signature_version = p_name and split_part(p_name, '/', 1) = f.head_id::text)
               or (f.hr_signature_version = p_name and split_part(p_name, '/', 1) = f.hr_processed_by::text)
              )
            and (me.wide or f.employee_id = me.id or f.head_id = me.id)
       )
       or exists (
         with me as (
           select e.id,
                  (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)) as wide
             from public.employees e
            where e.id = public.get_employee_id()
         )
         select 1
           from me, public.lwop_leaves f
          where (
                  (f.employee_signature_version = p_name and split_part(p_name, '/', 1) = f.employee_id::text)
               or (f.head_signature_version = p_name and split_part(p_name, '/', 1) = f.head_id::text)
               or (f.hr_signature_version = p_name and split_part(p_name, '/', 1) = f.hr_processed_by::text)
              )
            and (me.wide or f.employee_id = me.id or f.head_id = me.id)
       )
       or exists (
         with me as (
           select e.id,
                  (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)) as wide
             from public.employees e
            where e.id = public.get_employee_id()
         )
         select 1
           from me, public.overtime_requests f
          where (
                  (f.employee_signature_version = p_name and split_part(p_name, '/', 1) = f.employee_id::text)
               or (f.head_signature_version = p_name and split_part(p_name, '/', 1) = f.head_id::text)
               or (f.hr_signature_version = p_name and split_part(p_name, '/', 1) = f.hr_processed_by::text)
              )
            and (me.wide or f.employee_id = me.id or f.head_id = me.id)
       )
       or exists (
         with me as (
           select e.id,
                  (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)) as wide
             from public.employees e
            where e.id = public.get_employee_id()
         )
         select 1
           from me, public.undertime_requests f
          where (
                  (f.employee_signature_version = p_name and split_part(p_name, '/', 1) = f.employee_id::text)
               or (f.head_signature_version = p_name and split_part(p_name, '/', 1) = f.head_id::text)
               or (f.hr_signature_version = p_name and split_part(p_name, '/', 1) = f.hr_processed_by::text)
              )
            and (me.wide or f.employee_id = me.id or f.head_id = me.id)
       )
     );
$$;

comment on function public.printed_signature_readable(text) is
  '#1598: whether the caller may read a file in the signatures bucket because a record they can read prints exactly that file: a kept signature on an S0 Evaluation sign-off (not declined) or HR form, or the current signature of a Transmittal stage or Check by signer (not declined) or a Canvass Canvasser. Each record kind uses its own module read check.';

revoke all on function public.printed_signature_readable(text) from public, anon;
grant execute on function public.printed_signature_readable(text) to authenticated;

drop policy if exists "signatures_select_printed_records" on storage.objects;
create policy "signatures_select_printed_records"
on storage.objects for select
to authenticated
using (
  bucket_id = 'signatures'
  and public.printed_signature_readable(name)
);


-- ------------------------------------------------------------------------------
-- Guards: a client may only write its own signature files
-- ------------------------------------------------------------------------------
-- A direct write from the app (role `authenticated`) may set or change a
-- signature column only to null or a path in a folder it may vouch for. A write
-- from a security definer function (the decide and approve paths, the approval
-- engine, copying the signer's own file), the service role or a migration runs
-- as another role and is not touched. These functions are security invoker on
-- purpose: current_user must be the caller's role, not the owner's.

create or replace function public.signature_path_is_own_folder(p_path text, p_folder uuid)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_folder is not null
     and p_path like p_folder::text || '/%'
$$;

create or replace function public.time_off_signature_paths_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_me uuid;
  v_wide boolean;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  v_me := public.get_employee_id();
  select coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)
    into v_wide
    from public.employees e where e.id = v_me;

  -- The employee's copy: their own file, or (HR filing for them) the employee's file.
  if new.employee_signature_version is not null
     and (tg_op = 'INSERT' or new.employee_signature_version is distinct from old.employee_signature_version)
     and not (
       public.signature_path_is_own_folder(new.employee_signature_version, v_me)
       or (coalesce(v_wide, false) and public.signature_path_is_own_folder(new.employee_signature_version, new.employee_id))
     ) then
    raise exception 'You can only apply your own signature to this form.' using errcode = '42501';
  end if;

  if new.head_signature_version is not null
     and (tg_op = 'INSERT' or new.head_signature_version is distinct from old.head_signature_version)
     and not public.signature_path_is_own_folder(new.head_signature_version, v_me) then
    raise exception 'You can only apply your own signature to this form.' using errcode = '42501';
  end if;

  if new.hr_signature_version is not null
     and (tg_op = 'INSERT' or new.hr_signature_version is distinct from old.hr_signature_version)
     and not public.signature_path_is_own_folder(new.hr_signature_version, v_me) then
    raise exception 'You can only apply your own signature to this form.' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists time_off_signature_paths_guard on public.sil_leaves;
create trigger time_off_signature_paths_guard before insert or update on public.sil_leaves
  for each row execute function public.time_off_signature_paths_guard();
drop trigger if exists time_off_signature_paths_guard on public.offset_leaves;
create trigger time_off_signature_paths_guard before insert or update on public.offset_leaves
  for each row execute function public.time_off_signature_paths_guard();
drop trigger if exists time_off_signature_paths_guard on public.lwop_leaves;
create trigger time_off_signature_paths_guard before insert or update on public.lwop_leaves
  for each row execute function public.time_off_signature_paths_guard();
drop trigger if exists time_off_signature_paths_guard on public.overtime_requests;
create trigger time_off_signature_paths_guard before insert or update on public.overtime_requests
  for each row execute function public.time_off_signature_paths_guard();
drop trigger if exists time_off_signature_paths_guard on public.undertime_requests;
create trigger time_off_signature_paths_guard before insert or update on public.undertime_requests
  for each row execute function public.time_off_signature_paths_guard();

-- An employee's saved signature must sit in their own folder, since the forms
-- copy it. (The upload code already writes `<employee id>/<uuid>.png`.)
create or replace function public.employees_signature_path_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user = 'authenticated'
     and new.signature_path is not null
     and (tg_op = 'INSERT' or new.signature_path is distinct from old.signature_path)
     and not public.signature_path_is_own_folder(new.signature_path, new.id) then
    raise exception 'A signature must be saved in the employee''s own folder.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists employees_signature_path_guard on public.employees;
create trigger employees_signature_path_guard before insert or update of signature_path on public.employees
  for each row execute function public.employees_signature_path_guard();
