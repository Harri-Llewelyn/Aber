-- 0361: A proposal's decider is named, as its proposer is.
--
-- The Approvals drawer draws who decided a proposal by the name display_names_for() answers, beside
-- the address 0222 stamps from their token. display_names_for() answered for a proposal's proposer
-- and not its decider, so a manager who had never proposed anything was drawn by address alone, or,
-- for a decision from before 0222, by a fragment of their id.
--
-- display_names_for() answers for one link more, for what the CALLER may read: the person who
-- approved, rejected or withdrew a change proposal that change_proposals_select_own_or_approver
-- shows the caller, which is their own proposals, or every proposal for an Administrator or a
-- Shopfloor_Manager. The function is SECURITY DEFINER, so the arm states the policy's predicate, as
-- the proposer arm does. An expiry names no decider, so it names nobody here either.
--
-- Everything 0290 declares is as it was: the caller's own name, the proposer, the retirer, the
-- person who started a capture or playback job, who acknowledged an alert, who scheduled or ended
-- a suppression window, and a person with no name left out.
--
-- Reasoning: supabase/README.md, "A proposal's decider is named (0361)". Idempotent.
--
-- Redefines public.display_names_for: 0361 also names the person who decided a change proposal the
--   caller may read (their own, or any for an Administrator or a Shopfloor_Manager); every arm 0290
--   gave it is as it was

CREATE OR REPLACE FUNCTION public.display_names_for(p_ids uuid[]) RETURNS TABLE(user_id uuid, display_name text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT p.user_id, p.display_name
    FROM public.person_profiles p
   WHERE p.user_id = ANY (p_ids)
     AND p.display_name IS NOT NULL
     AND (p.user_id = auth.uid()
          OR ((SELECT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']))
              AND EXISTS (SELECT 1 FROM public.change_proposals cp WHERE cp.proposed_by = p.user_id))
          OR EXISTS (SELECT 1 FROM public.change_proposals cp
                      WHERE cp.decided_by = p.user_id
                        AND (cp.proposed_by = (SELECT auth.uid())
                             OR (SELECT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']))))
          OR ((SELECT public.has_authority(ARRAY['archive:manage', 'audit_trail:read']))
              AND EXISTS (SELECT 1 FROM public.retired_entities r WHERE r.retired_by = p.user_id))
          OR ((SELECT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager', 'Auditor']))
              AND (EXISTS (SELECT 1 FROM public.capture_jobs j WHERE j.requested_by = p.user_id)
                   OR EXISTS (SELECT 1 FROM public.playback_jobs j WHERE j.requested_by = p.user_id)))
          OR EXISTS (SELECT 1 FROM public.platform_alerts a
                      WHERE a.acknowledged_by = p.user_id
                        AND (a.entity_type <> 'service_identity'
                             OR (SELECT public.has_role(ARRAY['Administrator']))))
          OR EXISTS (SELECT 1 FROM public.alert_suppression_windows w
                      WHERE w.created_by = p.user_id OR w.ended_by = p.user_id));
$$;

ALTER FUNCTION public.display_names_for(p_ids uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.display_names_for(uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.display_names_for(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.display_names_for(p_ids uuid[]) IS
  'The display names of the given people that the caller can already see: their own, the '
  'proposer and the decider of a change proposal they may read (change_proposals_select_own_or_approver), the '
  'retirer of a retired entity they may read (retired_entities_select_privileged), the person '
  'who started a capture or playback job they may read (capture_jobs_select_privileged, '
  'playback_jobs_select_privileged), the person who acknowledged an alert they may read '
  '(platform_alerts_select_authenticated: a machine identity''s alert is an Administrator''s alone), '
  'and the person who scheduled or ended a suppression window, which every signed-in role reads '
  '(alert_suppression_windows_select_authenticated). Any other id is left out rather than refused, '
  'and a person with no name has no row, whether or not they have a picture (0203, 0213, 0290, 0361).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_src text;
BEGIN
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.display_names_for(uuid[])'::regprocedure;
  -- The decider arm states the read policy: the caller's own proposal, or an approver's role.
  IF v_src !~ 'cp\.decided_by = p\.user_id\s+AND \(cp\.proposed_by = \(SELECT auth\.uid\(\)\)\s+OR \(SELECT public\.has_role\(ARRAY\[''Administrator'', ''Shopfloor_Manager''\]\)\)\)' THEN
    RAISE EXCEPTION '0361: display_names_for() does not name the decider of a proposal the caller may read, by change_proposals_select_own_or_approver';
  END IF;
  -- Every arm 0290 gave it, each tied to the table it reads.
  IF v_src !~ 'display_name IS NOT NULL' THEN
    RAISE EXCEPTION '0361: display_names_for() answers a row with no name, which tells the caller a picture exists';
  END IF;
  IF position('cp.proposed_by = p.user_id' IN v_src) = 0 OR position('retired_entities' IN v_src) = 0
     OR position('capture_jobs' IN v_src) = 0 OR position('playback_jobs' IN v_src) = 0
     OR position('a.acknowledged_by = p.user_id' IN v_src) = 0 OR position('service_identity' IN v_src) = 0
     OR position('w.created_by = p.user_id OR w.ended_by = p.user_id' IN v_src) = 0 THEN
    RAISE EXCEPTION '0361: display_names_for() has lost an arm 0290 gave it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.display_names_for(uuid[])'::regprocedure
                  AND prosecdef AND 'search_path=public' = ANY (proconfig)) THEN
    RAISE EXCEPTION '0361: display_names_for() is not SECURITY DEFINER with its search_path pinned';
  END IF;
  IF has_function_privilege('anon', 'public.display_names_for(uuid[])', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.display_names_for(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.display_names_for(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION '0361: display_names_for() is not for the signed-in roles alone';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
