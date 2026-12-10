-- 20270103110000_sign_out_sessions_from_unencrypted_backups.sql
-- Security hotfix: sign out every session whose sign-in token may sit in an old prod backup.
--
-- Until 2026-12-03 the prod backup workflow uploaded an unencrypted pg_dump (auth schema included) as a
-- 1-day artifact on a public repo. The last one was taken 2026-12-02 00:37 UTC. A session that has not
-- renewed its sign-in token since then still holds a token that may be in one of those dumps, so it is
-- removed here; its tokens go with it (refresh_tokens.session_id is ON DELETE CASCADE). Anyone who has
-- used the app since then has a newer token and is not affected. Removed sessions just sign in again.
--
-- Data only, no schema change. Guarded so a database without the auth tables (the migration gate's
-- stack runs without the auth server) skips it. Safe to run twice: the second run finds nothing.

do $$
declare
  v_cutoff   constant timestamptz := timestamptz '2026-12-02 01:00:00+00';
  v_sessions integer := 0;
  v_tokens   integer := 0;
begin
  if to_regclass('auth.sessions') is not null and to_regclass('auth.refresh_tokens') is not null then
    delete from auth.sessions s
     where s.created_at < v_cutoff
       and not exists (
         select 1 from auth.refresh_tokens t
          where t.session_id = s.id
            and t.revoked is not true
            and t.created_at >= v_cutoff
       );
    get diagnostics v_sessions = row_count;

    -- Tokens not tied to a session (older sign-ins), issued before the cutoff and never used since.
    update auth.refresh_tokens
       set revoked = true, updated_at = now()
     where revoked is not true
       and created_at < v_cutoff;
    get diagnostics v_tokens = row_count;
  end if;
  raise notice 'Signed out % session(s); revoked % other token(s).', v_sessions, v_tokens;
end $$;
