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
            and not s.signature_declined
            and public.costing_can_read(public.costing_matrix_opp(s.matrix_id))
       )
       -- Canvass: the Canvasser's current signature.
       or exists (
         select 1
           from public.employees e
           join public.request_canvasses c on c.canvasser_id = e.id
          where e.signature_path = p_name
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
          where p_name in (f.employee_signature_version, f.head_signature_version, f.hr_signature_version)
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
          where p_name in (f.employee_signature_version, f.head_signature_version, f.hr_signature_version)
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
          where p_name in (f.employee_signature_version, f.head_signature_version, f.hr_signature_version)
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
          where p_name in (f.employee_signature_version, f.head_signature_version, f.hr_signature_version)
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
          where p_name in (f.employee_signature_version, f.head_signature_version, f.hr_signature_version)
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
