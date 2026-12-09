# Approval engine: switch day on the live site (#1525, spec #1508, ADR 0057)

Rehearsed on staging on 2026-12-09 with all 17 Approval types. Every call below ran in about 2 seconds.
Run each SQL step as the service role (Supabase SQL editor on the live project). Never put it in a migration.

## Before the window

1. Take the usual encrypted backup.
2. Check that every type is Off and nothing is half done:
   `select key, mode from approval_types order by key;` → every row `off`.
3. Tell staff the window time. Answers given during the window are kept either way.

## 1. Silent (the engine fills in, staff see no change)

```sql
do $$ declare r record; begin
  for r in select key from approval_types where mode = 'off' order by key loop
    perform approval_set_mode(r.key, 'silent');
  end loop;
end $$;
```

## 2. Agreement check

```sql
select type_key, kind, count(*) from approval_agreement_check() group by 1, 2 order by 1, 2;
```

No rows means the engine and the old pages agree. Any row: stop, stay Silent, and look at that type before going on.

## 3. Switch (all or nothing)

```sql
select approval_go_live();   -- 'every type is live'
```

It refuses, and switches nothing, while step 2 shows any difference.

## 4. Check it

- Sign in as an approver and as HR. Open Approvals > All: the list loads (about 2.5 s with 750 waiting) and the
  sidebar count matches it.
- Answer one item of each kind you can: a task grade, a time-off request, a Bid Decision, a Transmittal Check by.
- Run step 2 again: no rows.

## The way back (if anything is wrong)

```sql
select approval_go_silent();   -- 'every live type is silent'
```

Answers given while Live stay, with their result; the old pages show them. Staff reload the page.
To switch again later, run step 2, then step 3.

## Fully off (only if the engine itself must stop)

```sql
do $$ declare r record; begin
  for r in select key from approval_types where mode <> 'off' loop
    perform approval_set_mode(r.key, 'off');
  end loop;
end $$;
```

## What the rehearsal showed

- Each person's waiting count was the same after the switch, after the way back, and after switching again.
- Leave balances and task and Group Task grades were the same before and after the switches.
- The agreement check showed no difference with every type Live, and none after each answer.
