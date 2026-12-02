-- Tightened database rules for condition ticks, chat reactions and the FAQ.

-- 1. Condition ticks: row level security on; writes only through SECURITY DEFINER functions.
alter table public.sor_condition_status enable row level security;
revoke insert, update, delete on public.sor_condition_status from anon, authenticated;
revoke select on public.sor_condition_status from anon;

-- 2. Chat reactions.
create or replace function public.task_activity_visible(p_activity_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  -- Same rule as the policy "Task activity follows the task read rule" on task_activity. Keep them in step.
  select exists (
    select 1 from public.task_activity ta
    where ta.id = p_activity_id
      and (
        public.is_super_admin()
        or ta.author_id = public.get_employee_id()
        or exists (
          select 1 from public.tasks t
          where t.id = ta.task_id
            and (
              t.logged_by = public.get_employee_id()
              or t.reported_to = public.get_employee_id()
              or t.evaluated_by = public.get_employee_id()
              or public.is_hr()
              or (public.is_head() and exists (
                    select 1 from public.employees me join public.employees creator on creator.id = t.logged_by
                    where me.id = public.get_employee_id() and not (me.department is distinct from creator.department)))
            )
        )
      )
  )
$$;
revoke all on function public.task_activity_visible(uuid) from public, anon;
grant execute on function public.task_activity_visible(uuid) to authenticated;

create or replace function public.toggle_chat_reaction(p_table text, p_message_id uuid, p_user_id uuid, p_emoji text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
DECLARE
    v_me uuid := public.get_employee_id();
    v_task_id uuid;
    v_metadata jsonb;
    v_reactions jsonb;
    v_users jsonb;
    v_user_idx int;
BEGIN
    IF v_me IS NULL THEN RAISE EXCEPTION 'Sign in first' USING ERRCODE = '42501'; END IF;
    IF p_user_id IS NOT NULL AND p_user_id <> v_me THEN
        RAISE EXCEPTION 'You can only react as yourself' USING ERRCODE = '42501';
    END IF;

    IF p_table = 'task_activity' THEN
        IF NOT public.task_activity_visible(p_message_id) THEN RAISE EXCEPTION 'Message not found' USING ERRCODE = '42501'; END IF;
        SELECT COALESCE(metadata, '{}'::jsonb) INTO v_metadata
        FROM public.task_activity WHERE id = p_message_id;
    ELSIF p_table = 'committee_task_activity' THEN
        SELECT COALESCE(metadata, '{}'::jsonb), task_id INTO v_metadata, v_task_id
        FROM public.committee_task_activity WHERE id = p_message_id;
        IF v_task_id IS NULL OR NOT public.committee_task_visible(v_task_id) THEN RAISE EXCEPTION 'Message not found' USING ERRCODE = '42501'; END IF;
    ELSE
        RAISE EXCEPTION 'Invalid table %', p_table;
    END IF;

    IF v_metadata IS NULL THEN
        RAISE EXCEPTION 'Message not found';
    END IF;

    v_reactions := COALESCE(v_metadata->'reactions', '{}'::jsonb);
    v_users := COALESCE(v_reactions->p_emoji, '[]'::jsonb);

    -- Find if user is in the array
    SELECT position - 1 INTO v_user_idx
    FROM jsonb_array_elements_text(v_users) WITH ORDINALITY arr(elem, position)
    WHERE elem = v_me::text;

    IF v_user_idx IS NOT NULL THEN
        -- Remove user
        v_users := v_users - v_user_idx;
        IF jsonb_array_length(v_users) = 0 THEN
            v_reactions := v_reactions - p_emoji;
        ELSE
            v_reactions := jsonb_set(v_reactions, ARRAY[p_emoji], v_users);
        END IF;
    ELSE
        -- Add user
        v_users := v_users || to_jsonb(v_me::text);
        v_reactions := jsonb_set(v_reactions, ARRAY[p_emoji], v_users);
    END IF;

    -- If reactions is empty, we can just remove the key, or leave it empty {}
    IF v_reactions = '{}'::jsonb THEN
        v_metadata := v_metadata - 'reactions';
    ELSE
        v_metadata := jsonb_set(v_metadata, ARRAY['reactions'], v_reactions);
    END IF;

    IF p_table = 'task_activity' THEN
        UPDATE public.task_activity SET metadata = v_metadata WHERE id = p_message_id;
    ELSIF p_table = 'committee_task_activity' THEN
        UPDATE public.committee_task_activity SET metadata = v_metadata WHERE id = p_message_id;
    END IF;

    RETURN v_metadata;
END;
$function$;

revoke all on function public.toggle_chat_reaction(text, uuid, uuid, text) from public, anon;
grant execute on function public.toggle_chat_reaction(text, uuid, uuid, text) to authenticated;

-- 3. FAQ: Super Admin or HR may change it; everyone signed in may still read it.
drop policy if exists "faq_data_upsert" on public.faq_data;
drop policy if exists "faq_data_write" on public.faq_data;
create policy "faq_data_write" on public.faq_data
  for all to authenticated
  using (public.is_super_admin() or public.is_hr())
  with check (public.is_super_admin() or public.is_hr());

-- 4. Legacy revenue notes: no open read, no open insert. Head/HR read policies stay.
drop policy if exists "Allow all read" on public.revenue_activity_logs;
drop policy if exists "authenticated_insert_revenue_activity_logs" on public.revenue_activity_logs;
revoke all on public.revenue_activity_logs from anon;
