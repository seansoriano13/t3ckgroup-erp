-- #1851 (spec #1830): "Super Admin" is a level of access, not a department. Its people move to
-- Executive; HR moves them on the employee form. This only carries over what was filed under the
-- old department name, so they find it again after the move. Safe to run twice.

-- Task categories follow their people. The app still gives them to someone not yet moved.
update public.categories
   set department = 'EXECUTIVE'
 where upper(btrim(department)) = 'SUPER ADMIN';

-- A Memo for the old department is also for Executive. The old name stays, so it still covers
-- anyone HR has not moved yet.
update public.memos
   set audience_departments = array_append(audience_departments, 'EXECUTIVE')
 where exists (select 1 from unnest(audience_departments) as d where upper(btrim(d)) = 'SUPER ADMIN')
   and not exists (select 1 from unnest(audience_departments) as d where upper(btrim(d)) = 'EXECUTIVE');
