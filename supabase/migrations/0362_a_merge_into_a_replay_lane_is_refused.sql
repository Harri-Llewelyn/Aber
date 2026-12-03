-- 0362: A merge into a replay lane is refused.
--
-- approve_quarantined_device()'s merge refused a target that was archived, in Quarantine or seen, but
-- not a replay lane. A lane stands in for a device a capture recorded and publishes only while a
-- playback plays it, so a lane never played passed every check. A real device's birth merged into one
-- would file the plant's readings under the recording. Only the dashboard kept lanes out of the
-- matches it offers, so a merge sent through the API, or naming a lane by its id, was made.
--
--   * The merge refuses a target that is a replay lane: shadow_of set, or a device on a Playback
--     gateway whose shadow_of was lost. The refusal is raise_exception with a sentence a person reads,
--     which approve-quarantine answers as it is worded (409). It comes before the target's other
--     states: a lane that is archived or has played is still a lane.
--   * Nothing else changes: the actor re-check, the other five refusals, what the merge writes, the
--     straight approval and the grants are 0328's.
--
-- No other path makes a lane the target of a held birth. approve-quarantine is the one caller, and a
-- proposal may not write is_quarantined, so the Quarantine drawer, the API and a proposal all come here.
--
-- Redefines public.approve_quarantined_device: its merge refuses a replay lane as the device it keeps.
--   The rest is 0328's
--
-- Reasoning: supabase/README.md, "A merge into a replay lane is refused (0362)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. approve_quarantined_device()
-- -------------------------------------------------------------------------------------------------
-- 0328's, with the lane refused after both rows are locked and before the target's other refusals.
CREATE OR REPLACE FUNCTION public.approve_quarantined_device(p_device_id uuid, p_actor_id uuid, p_gateway_id uuid DEFAULT NULL::uuid, p_merge_into_device_id uuid DEFAULT NULL::uuid, p_asset_name text DEFAULT NULL::text, p_cell_id uuid DEFAULT NULL::uuid, p_location_scope text DEFAULT NULL::text, p_set_cell boolean DEFAULT false, p_set_location_scope boolean DEFAULT false, p_area_id uuid DEFAULT NULL::uuid, p_set_area boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_quarantined public.devices%ROWTYPE;
  v_candidate   public.devices%ROWTYPE;
  v_result      public.devices%ROWTYPE;
  v_actor_role  text;
  v_cell        uuid := p_cell_id;
  v_area        uuid := p_area_id;
  v_lane        boolean;
BEGIN
  -- Authorization is re-derived from the database rather than taken on trust. The edge function
  -- checks too; this is the check that still holds if the RPC is ever reached another way.
  SELECT r.name INTO v_actor_role
    FROM public.user_roles ur
    JOIN public.roles r ON r.id = ur.role_id
   WHERE ur.user_id = p_actor_id
   LIMIT 1;

  IF v_actor_role IS NULL OR v_actor_role NOT IN ('Administrator', 'Shopfloor_Manager') THEN
    RAISE EXCEPTION 'actor % is not permitted to approve quarantined devices', p_actor_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Attribute every trigger-written audit row in this transaction to the operator. SET LOCAL, so
  -- it is discarded at COMMIT and cannot bleed into the connection's next user.
  PERFORM set_config('aber.actor_id', p_actor_id::text, true);

  SELECT * INTO v_quarantined FROM public.devices WHERE id = p_device_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM public.raise_not_found(format('quarantined device %s not found', p_device_id));
  END IF;

  -- ---------------------------------------------------------------------------------------
  -- Merge path: absorb a discovered duplicate into the row that was already provisioned.
  -- ---------------------------------------------------------------------------------------
  IF p_merge_into_device_id IS NOT NULL THEN
    IF p_merge_into_device_id = p_device_id THEN
      RAISE EXCEPTION 'cannot merge device % into itself', p_device_id
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- Two named ids and a short transaction; the FOR UPDATE is what stops a concurrent approval
    -- racing this one into two live rows.
    SELECT * INTO v_candidate FROM public.devices WHERE id = p_merge_into_device_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM public.raise_not_found(format('target device %s not found', p_merge_into_device_id));
    END IF;

    -- Both rows are locked, so what is read here is what the merge acts on, however old the list a
    -- person chose from. A device that was registered carries more than its identity, and a target
    -- that has been seen is another machine. The sentences are shown as they are worded.
    IF v_quarantined.is_quarantined IS NOT TRUE THEN
      RAISE EXCEPTION '"%" is not in Quarantine, so it was not merged. It may have been approved since the list was read.',
        v_quarantined.name USING ERRCODE = 'raise_exception';
    END IF;
    IF v_quarantined.requarantined_at IS NOT NULL THEN
      RAISE EXCEPTION '"%" was registered before it was held in Quarantine, so it was not merged. Merging deletes what is set on it, such as its schemas and nameplate. Approve it instead.',
        v_quarantined.name USING ERRCODE = 'raise_exception';
    END IF;
    -- A replay lane stands in for a device a capture recorded, and plays only while a playback plays
    -- it: shadow_of names that device. A lane whose device was deleted before lanes went with their
    -- devices has lost its shadow_of and keeps only its Playback gateway. It is refused before its
    -- other states, since restoring a lane would not make it a device.
    v_lane := v_candidate.shadow_of IS NOT NULL
              OR EXISTS (SELECT 1 FROM public.gateways g WHERE g.id = v_candidate.gateway_id AND g.is_shadow IS TRUE);
    IF v_lane IS TRUE THEN
      RAISE EXCEPTION '"%" is a replay lane, a recording''s stand-in, so nothing was merged into it. Merge into the device it replays instead.',
        v_candidate.name USING ERRCODE = 'raise_exception';
    END IF;
    IF v_candidate.is_archived IS TRUE THEN
      RAISE EXCEPTION '"%" is archived, so nothing was merged into it. Restore it first.',
        v_candidate.name USING ERRCODE = 'raise_exception';
    END IF;
    IF v_candidate.is_quarantined IS TRUE THEN
      RAISE EXCEPTION '"%" is in Quarantine itself, so nothing was merged into it.',
        v_candidate.name USING ERRCODE = 'raise_exception';
    END IF;
    IF v_candidate.first_dbirth_at IS NOT NULL THEN
      RAISE EXCEPTION '"%" has already sent its first birth, so nothing was merged into it. It is a device of its own.',
        v_candidate.name USING ERRCODE = 'raise_exception';
    END IF;

    -- asset_config is keyed by sparkplug_id, not by row id, so the recorded birth parameters
    -- have to be re-keyed onto the surviving row.
    UPDATE public.asset_config
       SET asset_id = v_candidate.sparkplug_id
     WHERE asset_id = v_quarantined.sparkplug_id;

    -- reported_identity carries over deliberately: the physical device keeps publishing under
    -- the id it announced, and that is what ingestion has to keep resolving. Without it the
    -- merged device is re-quarantined on its very next birth. The candidate's deliberately
    -- provisioned fields (gateway_id, its device_submodels) are left alone.
    UPDATE public.devices
       SET status            = v_quarantined.status,
           first_dbirth_at   = COALESCE(v_candidate.first_dbirth_at, v_quarantined.first_dbirth_at),
           reported_identity = v_quarantined.reported_identity,
           identity_source   = v_quarantined.identity_source,
           quarantine_reason = NULL,
           is_quarantined    = false
     WHERE id = v_candidate.id
    RETURNING * INTO v_result;

    DELETE FROM public.devices WHERE id = v_quarantined.id;

    RETURN jsonb_build_object(
      'merged', true,
      'device', to_jsonb(v_result),
      'discarded_device_id', v_quarantined.id
    );
  END IF;

  -- ---------------------------------------------------------------------------------------
  -- Straight approval.
  -- ---------------------------------------------------------------------------------------
  -- Mirrors the scope CHECKs: a site-wide asset, or one that follows its gateway, names neither
  -- cell nor area, an area-wide one names its area and no cell, a cell-scoped one names its cell and
  -- no area. Cleared here rather than left to a constraint violation the caller cannot interpret.
  IF p_set_location_scope AND p_location_scope IN ('site_wide', 'gateway') THEN
    v_cell := NULL;
    v_area := NULL;
  ELSIF p_set_location_scope AND p_location_scope = 'area_wide' THEN
    v_cell := NULL;
    IF v_area IS NULL THEN
      RAISE EXCEPTION 'an area_wide device must name its area'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  ELSIF p_set_location_scope THEN
    v_area := NULL;
    -- The cell the row will hold: the one named when the call answers the cell, else the one it has.
    IF p_location_scope = 'cell'
       AND ((p_set_cell AND v_cell IS NULL) OR (NOT p_set_cell AND v_quarantined.cell_id IS NULL)) THEN
      RAISE EXCEPTION 'a cell device must name its cell'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  UPDATE public.devices
     SET is_quarantined    = false,
         quarantine_reason = NULL,
         gateway_id        = p_gateway_id,
         -- LOCATION IS OMITTED WHEN NOT ANSWERED, NEVER DEFAULTED. A device arrives following its
         -- gateway, so writing a value the operator did not choose would pin it to a place of its
         -- own for every device approved this way. The p_set_* flags are what distinguish "not
         -- supplied" from "explicitly cleared" -- a plain NULL argument cannot express the
         -- difference. Any scope but cell clears the cell whether or not one was supplied, since
         -- the CHECK would refuse the pair.
         cell_id           = CASE WHEN p_set_cell OR (p_set_location_scope AND p_location_scope <> 'cell')
                                  THEN v_cell ELSE cell_id END,
         area_id           = CASE WHEN p_set_area OR p_set_location_scope THEN v_area ELSE area_id END,
         location_scope    = CASE WHEN p_set_location_scope THEN p_location_scope ELSE location_scope END,
         name              = COALESCE(NULLIF(btrim(COALESCE(p_asset_name, '')), ''), name)
   WHERE id = p_device_id
  RETURNING * INTO v_result;

  RETURN jsonb_build_object('merged', false, 'device', to_jsonb(v_result));
END;
$$;
ALTER FUNCTION public.approve_quarantined_device(p_device_id uuid, p_actor_id uuid, p_gateway_id uuid, p_merge_into_device_id uuid, p_asset_name text, p_cell_id uuid, p_location_scope text, p_set_cell boolean, p_set_location_scope boolean, p_area_id uuid, p_set_area boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.approve_quarantined_device(p_device_id uuid, p_actor_id uuid, p_gateway_id uuid, p_merge_into_device_id uuid, p_asset_name text, p_cell_id uuid, p_location_scope text, p_set_cell boolean, p_set_location_scope boolean, p_area_id uuid, p_set_area boolean) FROM PUBLIC, anon;

COMMENT ON FUNCTION public.approve_quarantined_device(p_device_id uuid, p_actor_id uuid, p_gateway_id uuid, p_merge_into_device_id uuid, p_asset_name text, p_cell_id uuid, p_location_scope text, p_set_cell boolean, p_set_location_scope boolean, p_area_id uuid, p_set_area boolean) IS 'Atomically approves or merges a quarantined device. Re-checks the actor role against public.user_roles and attributes the resulting audit_trail rows to that actor. Takes the four location scopes (gateway, cell, area_wide, site_wide); location is written only when answered. A scope of gateway clears the cell and the area, and a cell scope that names no cell is refused. A merge is refused, with a sentence a person reads (raise_exception), when the device is not in Quarantine or was registered before it was held, and when the target is a replay lane, archived, in Quarantine or has been seen (0328, 0362).';

-- -------------------------------------------------------------------------------------------------
-- 2. Self-check: structure only.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_proc  regprocedure := 'public.approve_quarantined_device(uuid, uuid, uuid, uuid, text, uuid, text, boolean, boolean, uuid, boolean)'::regprocedure;
  v_src   text := (SELECT prosrc FROM pg_proc WHERE oid = v_proc);
  v_lane  integer;
  v_reads text;
BEGIN
  -- The lane is refused before the merge writes anything, and before the target's other refusals.
  v_lane := position('IF v_lane IS TRUE THEN' IN v_src);
  IF v_lane = 0 OR position('v_candidate.shadow_of IS NOT NULL' IN v_src) NOT BETWEEN 1 AND v_lane
     OR position('g.is_shadow IS TRUE' IN v_src) NOT BETWEEN 1 AND v_lane THEN
    RAISE EXCEPTION '0362: approve_quarantined_device() does not refuse a replay lane by its shadow_of and its gateway';
  END IF;
  FOREACH v_reads IN ARRAY ARRAY['v_candidate.is_archived IS TRUE', 'v_candidate.is_quarantined IS TRUE',
                                 'v_candidate.first_dbirth_at IS NOT NULL', 'UPDATE public.asset_config'] LOOP
    IF position(v_reads IN v_src) <= v_lane THEN
      RAISE EXCEPTION '0362: approve_quarantined_device() reads % before it refuses a replay lane', v_reads;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_proc AND prosecdef AND proconfig = ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0362: approve_quarantined_device() is not SECURITY DEFINER with its search_path pinned';
  END IF;

  IF has_function_privilege('anon', v_proc, 'EXECUTE') OR has_function_privilege('authenticated', v_proc, 'EXECUTE') THEN
    RAISE EXCEPTION '0362: an API role may execute approve_quarantined_device()';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
