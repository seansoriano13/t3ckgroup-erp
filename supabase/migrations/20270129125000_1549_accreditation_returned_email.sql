-- ==============================================================================
-- 20270129125000_1549_accreditation_returned_email.sql
--
-- The Returned email (#1551) lists the flagged papers and their notes (#1549).
-- Its own file because it has to run after 20270129120000, which creates the
-- function. With no flagged paper it keeps the note of the move.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public._accreditation_email_fix_text(p_accreditation_id uuid, p_note text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (select string_agg(p.label || ': ' || coalesce(
              (select f.verdict_note from accreditation_paper_files f
                where f.paper_id = p.id and f.verdict = 'needs_fix'
                order by f.verdict_at desc limit 1), 'needs fix'), E'\n' order by p.group_no, p.sort)
       from accreditation_papers p
      where p.accreditation_id = p_accreditation_id and p.flagged),
    nullif(btrim(p_note), ''));
$function$
;
