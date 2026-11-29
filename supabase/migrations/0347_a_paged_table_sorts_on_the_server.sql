-- 0347: A paged table sorts on the server. The Backups list and the Capture page's Captures and
-- Playbacks tabs load a page at a time, so a sort in the browser would sort only the rows on screen.
-- Each now reads a view that gives every row the value each sortable column shows, and the query
-- orders by it.
--
--   * natural_sort: an ICU collation in natural order, blind to case and accents, as the browser's
--     sort compares text ("Line 9" before "Line 10").
--   * backup_run_list: backup_jobs, one row per run, with the backup it produced as one object and a
--     sort key for When, Status, Note, Size and Off site. PostgREST cannot order a run by a column
--     of its backups embed, which is one-to-many.
--   * capture_job_list and playback_job_list: capture_jobs and playback_jobs, with the gateway,
--     device and capture each names, and a sort key for Subject and Status.
--
-- Each view runs security_invoker, so the tables' own policies decide who reads a row. The sort
-- keys come first and the table's columns last (j.*), so a column added to the table later joins the
-- view at its end on the next replay of this file, which CREATE OR REPLACE VIEW allows.
--
-- Reasoning: supabase/README.md, "A paged table sorts on the server (0347)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. Text in natural order
-- -------------------------------------------------------------------------------------------------
-- Numbers inside text compare as numbers (kn), and case and accents only break a tie, as
-- Intl.Collator with numeric: true and sensitivity: 'base' compares them in utils/tableSort.js.
CREATE COLLATION IF NOT EXISTS public.natural_sort (provider = icu, locale = 'en-US-u-kn');

COMMENT ON COLLATION public.natural_sort IS
  'Text in natural order, blind to case and accents: the order the dashboard sorts a text column in '
  '("Line 9" before "Line 10"). The sort keys of the paged lists use it (0347).';

-- -------------------------------------------------------------------------------------------------
-- 2. The Backups list
-- -------------------------------------------------------------------------------------------------
-- Each key is what the row's cell shows (BackupsTab.jsx), NULL where the cell is a dash:
--   sort_when     runWhen(): a completed run's backup's taken_at, or its start; any other run's end.
--   sort_status   severityRank() of the run's badge: Failed (danger) 0, Cancelled and any status the
--                 page has no badge for (neutral) 1, Completed (success) 2.
--   sort_note     the run's note, NULL when blank.
--   sort_size     the backup's size, NULL with no backup.
--   sort_offsite  OffsiteCell(): Failed, retrying 0, Waiting 1, Copied 2, NULL for a dash. A copy
--                 counts as Copied only at the current destination; with none set, a copy made
--                 before still reads Copied and every other backup a dash.
-- The destination is backup_offsite_base()'s, which reads the vault and runs for no API role, so
-- the six settings are read here and the secret key's presence through
-- backup_offsite_credential_is_set(). MATERIALIZED, so the destination is read once a query: inlined,
-- the credential check ran once a row, and a sort by Off site over 3,000 runs took 0.6 s, not 15 ms.
-- The run's backup is the one backup_finalise() recorded on both rows, so a run is never listed twice.
CREATE OR REPLACE VIEW public.backup_run_list WITH (security_invoker = true) AS
WITH destination AS MATERIALIZED (
       SELECT CASE WHEN coalesce(s.v ->> 'backup_offsite.endpoint', '') <> ''
                    AND coalesce(s.v ->> 'backup_offsite.region', '') <> ''
                    AND coalesce(s.v ->> 'backup_offsite.bucket', '') <> ''
                    AND coalesce(s.v ->> 'backup_offsite.prefix', '') <> ''
                    AND coalesce(s.v ->> 'backup_offsite.access_key_id', '') <> ''
                    AND coalesce(s.v ->> 'backup_offsite.recipient', '') <> ''
                    AND public.backup_offsite_credential_is_set()
                   THEN rtrim(s.v ->> 'backup_offsite.endpoint', '/') || '/' || (s.v ->> 'backup_offsite.bucket')
                        || '/' || (s.v ->> 'backup_offsite.prefix') || '/'
              END AS base
         FROM (SELECT jsonb_object_agg(key, value) AS v
                 FROM public.system_settings
                WHERE starts_with(key, 'backup_offsite.')) s
)
SELECT CASE WHEN j.status = 'COMPLETED' THEN coalesce(b.taken_at, j.started_at) ELSE j.finished_at END
           AS sort_when,
       CASE j.status WHEN 'FAILED' THEN 0 WHEN 'COMPLETED' THEN 2 ELSE 1 END
           AS sort_status,
       nullif(btrim(j.note), '') COLLATE public.natural_sort
           AS sort_note,
       b.size_bytes
           AS sort_size,
       CASE WHEN b.id IS NULL THEN NULL
            WHEN b.offsite_state = 'COPIED'
                 AND (d.base IS NULL OR starts_with(coalesce(b.offsite_location, ''), d.base)) THEN 2
            WHEN d.base IS NULL THEN NULL
            WHEN b.offsite_state = 'FAILED' THEN 0
            ELSE 1
       END
           AS sort_offsite,
       CASE WHEN b.id IS NULL THEN NULL ELSE to_jsonb(b) END
           AS backup,
       j.*
  FROM public.backup_jobs j
  LEFT JOIN public.backups b ON b.id = j.backup_id AND b.job_id = j.id
 CROSS JOIN destination d;

ALTER VIEW public.backup_run_list OWNER TO postgres;

COMMENT ON VIEW public.backup_run_list IS
  'backup_jobs as the Backups page lists it: one row per run, its backup as one object (NULL for a '
  'run without one, or one the retention window pruned), and the value each sortable column shows as '
  'sort_when, sort_status, sort_note, sort_size and sort_offsite, NULL where the cell is empty. '
  'Administrator only, as the tables are (0347).';

-- As the tables: read, never written, and nothing to anon.
REVOKE ALL ON TABLE public.backup_run_list FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.backup_run_list TO authenticated, service_role;

-- -------------------------------------------------------------------------------------------------
-- 3. The Captures and Playbacks tabs
-- -------------------------------------------------------------------------------------------------
-- gateways, devices and captures are the objects the tabs embedded before, with the same fields.
-- sort_subject is the Subject cell (CaptureHistory.jsx): a recording's device or gateway by name, or
-- its Sparkplug ID; a playback's subject is named by the Sparkplug ID its capture recorded, from the
-- gateways and devices the Capture page lists (not archived, not a replay lane, a device bound to a
-- gateway), and is that ID where none has it. sort_status ranks the badge as backup_run_list does:
-- Failed 0, Cancelled or Stopped 1, Stored or Completed 2.
CREATE OR REPLACE VIEW public.capture_job_list WITH (security_invoker = true) AS
SELECT coalesce(nullif(dv.name, ''), nullif(gw.name, ''), j.subject_sparkplug_id) COLLATE public.natural_sort
           AS sort_subject,
       CASE j.status WHEN 'FAILED' THEN 0 WHEN 'COMPLETED' THEN 2 ELSE 1 END
           AS sort_status,
       CASE WHEN gw.id IS NULL THEN NULL ELSE jsonb_build_object('name', gw.name, 'sparkplug_id', gw.sparkplug_id) END
           AS gateways,
       CASE WHEN dv.id IS NULL THEN NULL ELSE jsonb_build_object('name', dv.name, 'sparkplug_id', dv.sparkplug_id) END
           AS devices,
       j.*
  FROM public.capture_jobs j
  LEFT JOIN public.gateways gw ON gw.id = j.gateway_id
  LEFT JOIN public.devices dv ON dv.id = j.device_id;

ALTER VIEW public.capture_job_list OWNER TO postgres;

COMMENT ON VIEW public.capture_job_list IS
  'capture_jobs as the Capture page''s Captures tab lists it: each job with its gateway and device '
  '(name, sparkplug_id), and the value the Subject and Status columns sort on as sort_subject and '
  'sort_status. Read under the tables'' own policies (0347).';

REVOKE ALL ON TABLE public.capture_job_list FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.capture_job_list TO authenticated, service_role;

CREATE OR REPLACE VIEW public.playback_job_list WITH (security_invoker = true) AS
SELECT coalesce(nullif(sd.name, ''), nullif(sg.name, ''), p.played) COLLATE public.natural_sort
           AS sort_subject,
       CASE j.status WHEN 'FAILED' THEN 0 WHEN 'COMPLETED' THEN 2 ELSE 1 END
           AS sort_status,
       CASE WHEN gw.id IS NULL THEN NULL ELSE jsonb_build_object('name', gw.name, 'sparkplug_id', gw.sparkplug_id) END
           AS gateways,
       CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('note', c.note, 'subject_sparkplug_id', c.subject_sparkplug_id) END
           AS captures,
       j.*
  FROM public.playback_jobs j
  LEFT JOIN public.gateways gw ON gw.id = j.target_gateway_id
  LEFT JOIN public.captures c ON c.id = j.capture_id
 -- A deleted capture leaves its file's path, whose first segment is the subject.
 CROSS JOIN LATERAL (
       SELECT coalesce(nullif(c.subject_sparkplug_id, ''), nullif(split_part(j.capture_storage_path, '/', 1), ''))
                  AS played
       ) p
  LEFT JOIN public.devices sd
         ON sd.sparkplug_id = p.played AND sd.is_archived IS NOT TRUE
        AND sd.gateway_id IS NOT NULL AND sd.shadow_of IS NULL
  LEFT JOIN public.gateways sg
         ON sg.sparkplug_id = p.played AND sg.is_archived IS NOT TRUE AND sg.is_shadow IS NOT TRUE;

ALTER VIEW public.playback_job_list OWNER TO postgres;

COMMENT ON VIEW public.playback_job_list IS
  'playback_jobs as the Capture page''s Playbacks tab lists it: each job with its target gateway '
  '(name, sparkplug_id) and its capture (note, subject_sparkplug_id), and the value the Subject and '
  'Status columns sort on as sort_subject and sort_status. Read under the tables'' own policies (0347).';

REVOKE ALL ON TABLE public.playback_job_list FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.playback_job_list TO authenticated, service_role;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_view text;
  v_role text;
  v_column text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_collation WHERE oid = to_regcollation('public.natural_sort')
                    AND collprovider = 'i' AND collisdeterministic) THEN
    RAISE EXCEPTION '0347: public.natural_sort is not a deterministic ICU collation';
  END IF;

  FOREACH v_view IN ARRAY ARRAY['backup_run_list', 'capture_job_list', 'playback_job_list'] LOOP
    -- The view runs as the reader, or it would read the tables with its owner's rights.
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('public.' || v_view)
                      AND relkind = 'v' AND 'security_invoker=true' = ANY (reloptions)) THEN
      RAISE EXCEPTION '0347: % is not a security_invoker view', v_view;
    END IF;
    IF has_table_privilege('anon', 'public.' || v_view, 'SELECT')
       OR NOT has_table_privilege('authenticated', 'public.' || v_view, 'SELECT') THEN
      RAISE EXCEPTION '0347: % must be readable by authenticated and by no one signed out', v_view;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_table_privilege(v_role, 'public.' || v_view, 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
        RAISE EXCEPTION '0347: % may write %; it is a read of its tables', v_role, v_view;
      END IF;
    END LOOP;
  END LOOP;

  -- The columns the dashboard orders by and reads, by name: a rename fails the boot, not the page.
  FOREACH v_column IN ARRAY ARRAY['backup_run_list.sort_when', 'backup_run_list.sort_status',
      'backup_run_list.sort_note', 'backup_run_list.sort_size', 'backup_run_list.sort_offsite',
      'backup_run_list.backup', 'backup_run_list.finished_at', 'backup_run_list.origin',
      'capture_job_list.sort_subject', 'capture_job_list.sort_status', 'capture_job_list.gateways',
      'capture_job_list.devices', 'capture_job_list.created_at', 'capture_job_list.elapsed_seconds',
      'playback_job_list.sort_subject', 'playback_job_list.sort_status', 'playback_job_list.gateways',
      'playback_job_list.captures', 'playback_job_list.created_at', 'playback_job_list.elapsed_seconds'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute
                    WHERE attrelid = to_regclass('public.' || split_part(v_column, '.', 1))
                      AND attname = split_part(v_column, '.', 2) AND attnum > 0 AND NOT attisdropped) THEN
      RAISE EXCEPTION '0347: % has no column %', split_part(v_column, '.', 1), split_part(v_column, '.', 2);
    END IF;
  END LOOP;

  -- Text keys compare in natural order.
  FOREACH v_column IN ARRAY ARRAY['backup_run_list.sort_note', 'capture_job_list.sort_subject',
      'playback_job_list.sort_subject'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute
                    WHERE attrelid = to_regclass('public.' || split_part(v_column, '.', 1))
                      AND attname = split_part(v_column, '.', 2)
                      AND attcollation = to_regcollation('public.natural_sort')) THEN
      RAISE EXCEPTION '0347: %.% does not compare in natural order', split_part(v_column, '.', 1), split_part(v_column, '.', 2);
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
