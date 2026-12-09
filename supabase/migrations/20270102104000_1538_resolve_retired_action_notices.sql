-- #1538 (spec #1534): no leftover question waiting for an answer.
--
-- 20261231090000 closed the pending Request Packing List runs with a direct update, so the Create/Skip
-- prompt is gone (it reads pending runs). Their "needs your decision" notices were not touched and sit
-- unread in inboxes. Mark them read: for every SOR that has a Request Packing List run and no pending run
-- left, any unread OPPORTUNITY_ACTION_DECISION_DUE notice is stale. A SOR that still has another pending
-- run is left alone (the notice may be that one's). Safe to run twice.

update public.notifications n
   set is_read = true
 where n.type = 'OPPORTUNITY_ACTION_DECISION_DUE'
   and n.is_read = false
   and exists (
     select 1
       from public.sor_action_runs r
       join public.flow_stage_actions a on a.id = r.action_id
      where a.kind = 'request_packing_list'
        and r.opportunity_id::text = n.reference_id
   )
   and not exists (
     select 1 from public.sor_action_runs p
      where p.opportunity_id::text = n.reference_id
        and p.outcome = 'pending'
   );
