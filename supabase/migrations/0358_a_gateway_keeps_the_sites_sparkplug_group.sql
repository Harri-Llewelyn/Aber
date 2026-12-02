-- 0358: A gateway keeps the site's Sparkplug group.
--
-- Aber runs one site under one group: the ISA-95 enterprise, set at install as sparkplug.group_id.
-- A gateway takes it when it is created (sparkplug_group_default()), but a writer could name another
-- group, and anyone who could edit a gateway could move it to one, from Edit Details or through the
-- API. That gave it a Factory+ Directory address and topics under a group nobody else uses.
--
--   * refuse_a_gateway_outside_the_sites_group() refuses, for every role, an INSERT that names a group
--     other than the site's, and an UPDATE that changes sparkplug_group to one. It names the gateway,
--     the group asked for and the site's. So a PATCH, a POST, a proposal and a function that runs as
--     the owner are held alike.
--   * An INSERT that names no group takes the column's default, the site's, and passes. An UPDATE
--     that sends the group the row has passes, as a whole-row PATCH does.
--   * One change passes: to the site's own group. A gateway moved before this release can be brought
--     back, and the procedure that changes the site's group moves each gateway after the setting.
--   * The column's comment says so. 0001 said it was editable per row.
--
-- No row is changed here, and an UPDATE that leaves the column out runs nothing.
--
-- Reasoning: supabase/README.md, "A gateway keeps the site's Sparkplug group (0358)". Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The refusal
-- -------------------------------------------------------------------------------------------------
-- SECURITY DEFINER so the site's group is read whoever writes.
CREATE OR REPLACE FUNCTION public.refuse_a_gateway_outside_the_sites_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_site text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.sparkplug_group IS NOT DISTINCT FROM OLD.sparkplug_group THEN
    RETURN NEW;
  END IF;

  -- The site's own group is the one admitted, new or changed.
  v_site := public.sparkplug_group_default();
  IF NEW.sparkplug_group = v_site THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'gateway "%" cannot be created under the Sparkplug group "%". Every gateway on this site publishes under the site''s group, "%".',
      NEW.name, NEW.sparkplug_group, v_site
      USING ERRCODE = 'check_violation',
            HINT = format('Leave sparkplug_group out of the new gateway: it takes "%s".', v_site);
  END IF;

  RAISE EXCEPTION 'the Sparkplug group of gateway "%" cannot be changed to "%". Every gateway on this site publishes under the site''s group, "%".',
    OLD.name, NEW.sparkplug_group, v_site
    USING ERRCODE = 'check_violation',
          HINT = format('Leave sparkplug_group out of the change. A gateway under another group may be set back to "%s".', v_site);
END $$;

ALTER FUNCTION public.refuse_a_gateway_outside_the_sites_group() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.refuse_a_gateway_outside_the_sites_group() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.refuse_a_gateway_outside_the_sites_group() IS 'Refuses, for every role, a gateway INSERTed under a Sparkplug group other than the site''s (sparkplug_group_default()), and an UPDATE that changes gateways.sparkplug_group to one, so a gateway under another group can only be brought back. Names the gateway, the group asked for and the site''s. An INSERT that names no group takes the site''s, and an UPDATE that sends the group the row has passes (0358).';

-- UPDATE OF sparkplug_group, so an update that leaves the column out of its SET list runs none of it.
SELECT public.replay_trigger('public.gateways', 'trg_gateways_keep_the_sites_group', $ddl$
CREATE TRIGGER trg_gateways_keep_the_sites_group BEFORE INSERT OR UPDATE OF sparkplug_group ON public.gateways FOR EACH ROW EXECUTE FUNCTION public.refuse_a_gateway_outside_the_sites_group();
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 2. The column says so
-- -------------------------------------------------------------------------------------------------
-- 0001 states the comment on every boot, so this file states it again after it.
COMMENT ON COLUMN public.gateways.sparkplug_group IS 'Sparkplug B Group ID -- the second topic segment. With sparkplug_id it forms the edge node address Factory+ resolves as (group, node). A gateway takes the site''s group when it is created (0131) and keeps it: a gateway created under any other group is refused, as is a change to one, and a change back to the site''s is admitted (0358).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_def text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.gateways'::regclass
                    AND t.tgname = 'trg_gateways_keep_the_sites_group'
                    AND t.tgfoid = 'public.refuse_a_gateway_outside_the_sites_group()'::regprocedure
                    AND t.tgenabled = 'O' AND NOT t.tgisinternal
                    AND position('BEFORE INSERT OR UPDATE OF sparkplug_group' IN pg_get_triggerdef(t.oid)) > 0) THEN
    RAISE EXCEPTION '0358: public.gateways has no enabled trg_gateways_keep_the_sites_group before an INSERT or an UPDATE of sparkplug_group';
  END IF;

  SELECT p.prosrc INTO v_def FROM pg_proc p
   WHERE p.oid = 'public.refuse_a_gateway_outside_the_sites_group()'::regprocedure
     AND p.prosecdef AND p.proconfig = ARRAY['search_path=public'] AND p.proowner = 'postgres'::regrole;
  IF v_def IS NULL OR position('public.sparkplug_group_default()' IN v_def) = 0
     OR position('TG_OP = ''INSERT''' IN v_def) = 0 THEN
    RAISE EXCEPTION '0358: refuse_a_gateway_outside_the_sites_group() is not SECURITY DEFINER, pinned and the owner''s, or does not hold a new gateway to the site''s group';
  END IF;
  IF has_function_privilege('anon', 'public.refuse_a_gateway_outside_the_sites_group()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.refuse_a_gateway_outside_the_sites_group()', 'EXECUTE') THEN
    RAISE EXCEPTION '0358: an API role may execute refuse_a_gateway_outside_the_sites_group()';
  END IF;

  IF position('(0358)' IN coalesce(col_description('public.gateways'::regclass,
       (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.gateways'::regclass AND attname = 'sparkplug_group')), '')) = 0 THEN
    RAISE EXCEPTION '0358: gateways.sparkplug_group''s comment still says a gateway may be under another group';
  END IF;
END
$check$;
