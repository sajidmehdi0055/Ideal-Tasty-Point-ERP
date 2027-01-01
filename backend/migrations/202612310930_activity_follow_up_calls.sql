-- Up Migration
-- Mahir 11.1, follow-up calls in the Activity (owner 2027-01-01, PKQ-390; docs/engineering/mahir-11.1-activity-contract.md 3, 6).
-- One more part at the end of activity_log as it is now (the way of 11.5, 202612310900), so a part that another migration added is kept.
-- The part names only what was done, the person the call was given to and its day. The answer, the note, the reason of a cancel, the
-- subject, the kind and the customer's values never leave their tables, not even as "(hidden)"; an ANSWERED row holds nothing at all,
-- because a new day comes only with "no answer". Old values: the step before, by pos_follow_up_event_no_unique. No right changes.
CREATE INDEX pos_follow_up_event_activity_idx ON pos_follow_up_event (branch_id, created_at DESC, id DESC);

DO $$ BEGIN
  EXECUTE 'CREATE OR REPLACE VIEW activity_log AS ' || rtrim(pg_get_viewdef('activity_log'::regclass), E'; \n') || $view$
UNION ALL
SELECT 'pos_follow_up_event', a.id, a.branch_id, a.created_at, 'CUSTOMERS',
  CASE WHEN a.action = 'MADE' THEN 'CREATE' WHEN a.action IN ('CANCELLED', 'STOPPED') THEN 'CANCEL' ELSE 'CHANGE' END, false,
  a.created_by::text, NULL, 'FOLLOW_UP_CALL', a.action, a.call_id,
  CASE WHEN a.action = 'CHANGED' THEN jsonb_build_object('assigned_to', b.assigned_to, 'due_date', b.due_date) END,
  CASE WHEN a.action IN ('MADE', 'CHANGED') THEN jsonb_build_object('assigned_to', a.assigned_to, 'due_date', a.due_date) ELSE '{}'::jsonb END, NULL
FROM pos_follow_up_event a LEFT JOIN pos_follow_up_event b ON b.call_id = a.call_id AND b.event_no = a.event_no - 1$view$;
END $$;

-- Down Migration
-- Takes exactly this part away again; no row is lost (the steps stay in pos_follow_up_event). Refuses, and changes nothing, when the
-- view does not end with the part: then a later migration built on it and goes down first.
DO $$
DECLARE
  v_sql text := rtrim(pg_get_viewdef('activity_log'::regclass), E'; \n');
  v_union constant text := 'UNION ALL';
  v_part integer := strpos(v_sql, '''pos_follow_up_event''::text');
  v_rest text;
BEGIN
  v_rest := reverse(left(v_sql, v_part - 1));
  IF v_part = 0 OR strpos(v_rest, reverse(v_union)) = 0 OR strpos(substr(v_sql, v_part), v_union) > 0 THEN
    RAISE EXCEPTION 'Rollback of 202612310930 refused: activity_log does not end with the part of the follow-up calls';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW activity_log AS ' || left(v_sql, v_part - strpos(v_rest, reverse(v_union)) - length(v_union));
END $$;
DROP INDEX pos_follow_up_event_activity_idx;
