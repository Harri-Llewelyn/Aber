-- 0344: An uploaded capture names its devices.
--
-- register_uploaded_capture() kept whatever manifest it was given, after the 50-name cap and the 64 KiB limit.
-- A capture uploaded through the API without `device_ids` was stored, and could not be played back from the
-- dashboard: ensure_shadow_devices() makes the replay lanes from that list, and the playback dialog maps the
-- devices from it, never from the file. So the mistake was found at playback, not at upload.
--
--   * It refuses a manifest whose `device_ids` is missing or is not an array of strings, with
--     invalid_parameter_value, before the row is repointed. An empty array is valid: a recording with no
--     device messages has no devices to list.
--   * The object already uploaded is deleted by the caller, as after any other refused register, or by the
--     ingestion daemon's sweep. Captures already stored without the list are left as they are.
--   * Every other step is 0193's.
--
-- Redefines public.register_uploaded_capture: it refuses a manifest whose device_ids is missing or is not an
--   array of strings, before the row is repointed.
--
-- Reasoning: supabase/README.md, "An uploaded capture names its devices (0344)".
-- Idempotent.

CREATE OR REPLACE FUNCTION public.register_uploaded_capture(p_subject_kind text, p_subject_id uuid, p_storage_path text, p_size_bytes bigint, p_message_count integer, p_manifest jsonb DEFAULT '{}'::jsonb, p_note text DEFAULT NULL::text, p_replace boolean DEFAULT false) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    c_min_message_bytes CONSTANT integer := 50;
    c_max_manifest_bytes CONSTANT integer := 65536;
    v_gateway_id  uuid;
    v_device_id   uuid;
    v_sparkplug   text;
    v_archived    boolean;
    v_shadow      boolean;
    v_upload      public.capture_uploads;
    v_existing    public.captures;
    v_size        bigint;
    v_manifest    jsonb;
    v_note        text := nullif(btrim(coalesce(p_note, '')), '');
    v_capture_id  uuid;
BEGIN
    IF NOT public.may_manage_captures() THEN
        RAISE EXCEPTION 'register_uploaded_capture: requires Administrator or Shopfloor_Manager'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF p_subject_kind = 'gateway' THEN
        SELECT g.id, g.sparkplug_id, g.is_archived, g.is_shadow
          INTO v_gateway_id, v_sparkplug, v_archived, v_shadow
          FROM public.gateways g WHERE g.id = p_subject_id;
    ELSIF p_subject_kind = 'device' THEN
        SELECT d.id, d.sparkplug_id, d.gateway_id, d.is_archived,
               d.shadow_of IS NOT NULL OR coalesce(g.is_shadow, false)
          INTO v_device_id, v_sparkplug, v_gateway_id, v_archived, v_shadow
          FROM public.devices d LEFT JOIN public.gateways g ON g.id = d.gateway_id
         WHERE d.id = p_subject_id;
    ELSE
        RAISE EXCEPTION 'register_uploaded_capture: p_subject_kind must be ''gateway'' or ''device'''
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF v_sparkplug IS NULL THEN
        RAISE EXCEPTION 'register_uploaded_capture: no % %', p_subject_kind, p_subject_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF v_archived THEN
        RAISE EXCEPTION 'register_uploaded_capture: % % is archived.', p_subject_kind, v_sparkplug
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_shadow THEN
        RAISE EXCEPTION 'register_uploaded_capture: % is the Playback gateway or one of its replay '
          'lanes, which publish only replays. File the capture against the gateway or device it was '
          'recorded from.', v_sparkplug
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- The path is one begin_capture_upload() issued, for this subject, to this caller.
    SELECT * INTO v_upload FROM public.capture_uploads u WHERE u.storage_path = p_storage_path FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'register_uploaded_capture: no upload was begun for %. Call '
          'begin_capture_upload() first: it decides whether the upload may replace the stored '
          'capture, and issues the path to upload to.', coalesce(p_storage_path, '<null>')
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_upload.subject_kind <> p_subject_kind
       OR v_upload.gateway_id IS DISTINCT FROM (CASE WHEN p_subject_kind = 'gateway' THEN v_gateway_id END)
       OR v_upload.device_id IS DISTINCT FROM v_device_id THEN
        RAISE EXCEPTION 'register_uploaded_capture: % was issued for another subject', p_storage_path
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_upload.created_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'register_uploaded_capture: % was issued to someone else', p_storage_path
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- A repeated call after a lost answer gets the capture it made, and records nothing more.
    IF v_upload.capture_id IS NOT NULL THEN
        RETURN v_upload.capture_id;
    END IF;
    IF v_upload.closed_at IS NOT NULL THEN
        RAISE EXCEPTION 'register_uploaded_capture: a later upload of this subject replaced this one. '
          'Upload the file again if it is the one to keep.'
            USING ERRCODE = 'unique_violation';
    END IF;
    IF v_upload.created_at <= now() - interval '1 hour' THEN
        RAISE EXCEPTION 'register_uploaded_capture: this upload began more than an hour ago and has '
          'expired. Upload the file again.'
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.capture_jobs j
         WHERE j.status IN ('PENDING', 'RECORDING')
           AND ((p_subject_kind = 'gateway' AND j.subject_kind = 'gateway' AND j.gateway_id = v_gateway_id)
             OR (p_subject_kind = 'device'  AND j.subject_kind = 'device'  AND j.device_id  = v_device_id))
    ) THEN
        RAISE EXCEPTION 'register_uploaded_capture: % is being recorded right now. Its finish would '
          'replace this upload, so it is not stored. Upload again when the recording has finished.',
          v_sparkplug
            USING ERRCODE = 'unique_violation';
    END IF;

    SELECT * INTO v_existing FROM public.captures c
     WHERE (p_subject_kind = 'gateway' AND c.subject_kind = 'gateway' AND c.gateway_id = v_gateway_id)
        OR (p_subject_kind = 'device'  AND c.subject_kind = 'device'  AND c.device_id  = v_device_id)
       FOR UPDATE;
    IF FOUND AND v_existing.id IS DISTINCT FROM v_upload.replaces_capture_id THEN
        RAISE EXCEPTION
          'register_uploaded_capture: another capture of this subject was stored after this upload '
          'began (recorded %). It is kept. Upload again to replace it.',
          to_char(v_existing.recorded_at, 'DD Mon YYYY HH24:MI') || coalesce(' -- ' || v_existing.note, '')
            USING ERRCODE = 'unique_violation';
    END IF;
    IF FOUND AND NOT coalesce(p_replace, false) THEN
        RAISE EXCEPTION
          'register_uploaded_capture: a capture of this subject already exists. Uploading replaces '
          'it. Call with p_replace := true to confirm.'
            USING ERRCODE = 'unique_violation';
    END IF;

    -- The object's size, as storage-api recorded it; the browser's is not used.
    v_size := public.capture_object_size(p_storage_path);
    IF v_size IS NULL THEN
        PERFORM public.raise_not_found(format(
          'register_uploaded_capture: there is no object at %s in broker-captures. Upload the file '
          'first.', p_storage_path));
    END IF;
    IF p_message_count IS NULL OR p_message_count < 1
       OR p_message_count::bigint > v_size / c_min_message_bytes THEN
        RAISE EXCEPTION 'register_uploaded_capture: a file of % bytes cannot hold % messages',
            v_size, coalesce(p_message_count::text, '<null>')
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_manifest := public.capped_capture_manifest(coalesce(p_manifest, '{}'::jsonb));
    IF octet_length(v_manifest::text) > c_max_manifest_bytes THEN
        RAISE EXCEPTION 'register_uploaded_capture: the manifest is % bytes, and at most % are kept',
            octet_length(v_manifest::text), c_max_manifest_bytes
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- Playback makes the replay lanes from device_ids and maps the devices from it, never from the
    -- file, so a list it cannot read is refused here rather than found at playback. CASE, not OR:
    -- jsonb_array_elements() raises on anything but an array. The parentheses keep IF from ending
    -- at the CASE's THEN.
    IF (CASE jsonb_typeof(v_manifest -> 'device_ids')
          WHEN 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_manifest -> 'device_ids') AS e(id)
                                     WHERE jsonb_typeof(e.id) <> 'string')
          ELSE true
        END) THEN
        RAISE EXCEPTION 'register_uploaded_capture: the manifest''s device_ids must be an array of '
          'strings: the id of each device the file records, or [] for a file with none. Playback '
          'makes its replay lanes from it.'
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- The swap, in one transaction. The object the old row named is deleted by the caller after
    -- this commits, or by the ingestion daemon's sweep. The setting tells the deletion's audit row
    -- what replaced it.
    PERFORM set_config('aber.capture_replaced_by',
                       jsonb_build_object('reason', 'replaced by an upload', 'upload_id', v_upload.id)::text,
                       true);
    DELETE FROM public.captures c
     WHERE (p_subject_kind = 'gateway' AND c.subject_kind = 'gateway' AND c.gateway_id = v_gateway_id)
        OR (p_subject_kind = 'device'  AND c.subject_kind = 'device'  AND c.device_id  = v_device_id);
    PERFORM set_config('aber.capture_replaced_by', '', true);

    INSERT INTO public.captures (
        subject_kind, gateway_id, device_id, subject_sparkplug_id, storage_path,
        size_bytes, message_count, note, manifest, source, created_by
    ) VALUES (
        p_subject_kind, v_gateway_id, v_device_id, v_sparkplug, p_storage_path,
        v_size, p_message_count, v_note,
        v_manifest, 'uploaded', auth.uid()
    )
    RETURNING id INTO v_capture_id;

    UPDATE public.capture_uploads SET closed_at = now(), capture_id = v_capture_id WHERE id = v_upload.id;

    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
        causation_id, recorded_at
    ) VALUES (
        'captures', v_capture_id, 'CAPTURE_UPLOADED', NULL,
        public.capture_subject_identity(p_subject_kind, v_gateway_id, v_device_id, v_sparkplug)
          || jsonb_build_object('storage_path', p_storage_path, 'size_bytes', v_size,
                                'message_count', p_message_count, 'note', v_note,
                                'replaced_capture_id', v_existing.id),
        auth.uid(), public.audit_actor_source(), txid_current(), now()
    );

    RETURN v_capture_id;
END;
$$;

ALTER FUNCTION public.register_uploaded_capture(p_subject_kind text, p_subject_id uuid, p_storage_path text, p_size_bytes bigint, p_message_count integer, p_manifest jsonb, p_note text, p_replace boolean) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.register_uploaded_capture(text, uuid, text, bigint, integer, jsonb, text, boolean) FROM PUBLIC, anon;

COMMENT ON FUNCTION public.register_uploaded_capture(p_subject_kind text, p_subject_id uuid, p_storage_path text, p_size_bytes bigint, p_message_count integer, p_manifest jsonb, p_note text, p_replace boolean) IS
  'Store an uploaded capture as the subject''s capture. p_storage_path must be the open path '
  'begin_capture_upload() issued this caller for this subject. Refuses an archived or shadow subject, '
  'a subject being recorded, and a stored capture other than the one the upload began against. The '
  'size recorded is the object''s own (p_size_bytes is not used); a message count the file cannot '
  'hold, a manifest over 64 KiB and a manifest whose device_ids is not an array of strings are '
  'refused. Repoints the row in one transaction; the caller then deletes the replaced object (0190). '
  'Writes a CAPTURE_UPLOADED audit row, and the replaced capture''s CAPTURE_DELETED says an upload '
  'replaced it (0193). device_ids is what playback makes the replay lanes from (0344).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_register regprocedure := to_regprocedure(
    'public.register_uploaded_capture(text, uuid, text, bigint, integer, jsonb, text, boolean)');
  v_src      text;
BEGIN
  IF v_register IS NULL THEN
    RAISE EXCEPTION '0344: register_uploaded_capture() is missing';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = v_register AND p.prosecdef AND p.proconfig @> ARRAY['search_path=public'];
  IF v_src IS NULL THEN
    RAISE EXCEPTION '0344: register_uploaded_capture() is not SECURITY DEFINER with its search_path pinned';
  END IF;
  -- The refusal comes before the swap: a refused upload leaves the stored capture as it was.
  IF position('''device_ids''' IN v_src) = 0
     OR position('''device_ids''' IN v_src) > position('DELETE FROM public.captures' IN v_src) THEN
    RAISE EXCEPTION '0344: register_uploaded_capture() does not check the manifest''s device_ids before it '
                    'repoints the row';
  END IF;
  IF position('public.may_manage_captures()' IN v_src) = 0 THEN
    RAISE EXCEPTION '0344: register_uploaded_capture() no longer asks may_manage_captures() first';
  END IF;
  IF NOT has_function_privilege('authenticated', v_register, 'EXECUTE') THEN
    RAISE EXCEPTION '0344: authenticated cannot execute %; the Capture page uploads through it', v_register;
  END IF;
  IF has_function_privilege('anon', v_register, 'EXECUTE') THEN
    RAISE EXCEPTION '0344: anon may execute %', v_register;
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
