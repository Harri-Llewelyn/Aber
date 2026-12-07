-- 0371: A site's own template takes a later release.
--
-- A template the site added (0353) was fixed at its release once a schema version was built from it.
-- add_site_template() refused a second release of an id the site held, and told the site to remove the
-- template first, which remove_site_template() refuses while any version is built from it.
--
--   * add_site_template() adds a later release of a template the site holds, under the same id. The release
--     the template was at goes to site_template_releases, with its elements, and the later one takes its
--     place in site_templates and site_template_elements. It refuses a release the site holds already, and
--     one whose numbers come before the release the template is at (idta_template_release(), 0354), each
--     saying so. SITE_TEMPLATE_ADDED names the release it `revises`.
--   * schemas.template_version is the release of a site's template a version is built from, written by
--     trg_schemas_template. NULL for a version built before 0371, which is built from the template's first
--     release the site holds, and for one built from a seeded template or from none.
--   * A version keeps the release it was built from, as it keeps its elements: a copy of its parent and an
--     edit that changes neither its metrics, its semantic id nor its template. A new schema, a draft moved
--     to the template or to the release it is at, and a save that builds a draft again are built from the
--     release the template is at.
--   * remove_site_template() names the release each version is built from, where it is an earlier one.
--
-- Why a table of earlier releases, rather than a copy in each version: every reader of the release a
-- template is at (template_elements, Build Schema from Template, the checks of a save, a document of device
-- schemas) reads what it read, and a version already holds the elements its metrics fill
-- (schemas.template_elements), which the export reads. Only the release it was built from was missing, so
-- a version gains one column, and a version built before 0371 reads the release it was built from with
-- nothing written to it.
--
-- Reasoning: supabase/README.md, "A site's own template takes a later release (0371)". Idempotent.
--
-- Redefines public.add_site_template: 0371 adds a later release of a held template, and refuses only a
--   release the site holds or an earlier one. The rest is 0353's
-- Redefines public.remove_site_template: 0371 names the release each version is built from where it is an
--   earlier one, and files how many earlier releases went. The rest is 0353's
-- Redefines public.schemas_fill_their_template: 0371 writes template_version beside template_elements. The
--   rest is 0342's

-- -------------------------------------------------------------------------------------------------
-- 1. The earlier releases
-- -------------------------------------------------------------------------------------------------
-- One row for each release of a site's template that a later one replaced: site_templates' columns, when it
-- was replaced, and its elements as site_template_elements held them, in the template's order. Removing the
-- template removes them.
CREATE TABLE IF NOT EXISTS public.site_template_releases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    template_id text NOT NULL,
    name text NOT NULL,
    number text,
    version text NOT NULL,
    source_format text NOT NULL,
    sha256 text NOT NULL,
    added_by uuid,
    added_at timestamp with time zone NOT NULL,
    replaced_at timestamp with time zone DEFAULT now() NOT NULL,
    elements jsonb NOT NULL,
    CONSTRAINT site_template_releases_pkey PRIMARY KEY (id),
    CONSTRAINT site_template_releases_template_id_version_key UNIQUE (template_id, version),
    CONSTRAINT site_template_releases_template_id_fkey FOREIGN KEY (template_id)
        REFERENCES public.site_templates(template_id) ON DELETE CASCADE,
    CONSTRAINT site_template_releases_elements_listed
        CHECK (((jsonb_typeof(elements) = 'array'::text) AND (jsonb_array_length(elements) >= 1)))
);

ALTER TABLE public.site_template_releases OWNER TO postgres;
ALTER TABLE public.site_template_releases ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.site_template_releases IS
  'The earlier releases of the submodel templates a site added: one row for each release a later one replaced, '
  'with site_templates'' columns, when it was replaced, and its elements as site_template_elements held them, '
  'in the template''s order. A schema version built from one names it in schemas.template_version. Written only '
  'by add_site_template(); removing the template removes them (0371).';

-- Every signed-in role reads it, as it reads site_templates. Nobody writes it: add_site_template() runs as the
-- owner. anon is revoked by name.
REVOKE ALL ON TABLE public.site_template_releases FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.site_template_releases TO authenticated, service_role;

SELECT public.replay_policy('public.site_template_releases', 'site_template_releases_select_authenticated', $ddl$
CREATE POLICY site_template_releases_select_authenticated ON public.site_template_releases FOR SELECT TO authenticated USING (true);
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 2. The release a version is built from
-- -------------------------------------------------------------------------------------------------
ALTER TABLE public.schemas ADD COLUMN IF NOT EXISTS template_version text;

COMMENT ON COLUMN public.schemas.template_version IS
  'The release of the site''s template (site_templates.version, or site_template_releases.version once a later '
  'one replaced it) this version was built from, written by trg_schemas_template. NULL for a version built '
  'before 0371, which is built from the first release of the template the site holds, and for one built from '
  'a seeded template or from none. Part of the version: fixed once it is published (0371).';

-- 0342's trigger function, writing the release beside the elements. A version keeps both while it keeps its
-- elements; one built again is built from the release the template is at.
CREATE OR REPLACE FUNCTION public.schemas_fill_their_template() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_base     public.schemas;
  v_problems text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.parent_schema_id IS NOT NULL THEN
      SELECT * INTO v_base FROM public.schemas p WHERE p.id = NEW.parent_schema_id;
      -- Neither given: the parent's. template_elements given alone says none, and is cleared below.
      IF NEW.template_id IS NULL AND NEW.template_elements IS NULL THEN
        NEW.template_id := v_base.template_id;
      END IF;
    END IF;
  ELSE
    v_base := OLD;
  END IF;

  IF NEW.template_id IS NULL THEN
    NEW.template_elements := NULL;
    NEW.template_version := NULL;
    RETURN NEW;
  END IF;

  -- A copy of its parent, and an edit that changes none of what the elements follow from, keeps the
  -- elements it has and the release they were read from. Create Version must not be refused by what a
  -- published version says, since nobody can edit that. An edit that names another release than the
  -- version's moves it to the release the template is at.
  IF NEW.template_id = v_base.template_id AND NEW.schema_definition = v_base.schema_definition
     AND NEW.semantic_id IS NOT DISTINCT FROM v_base.semantic_id
     AND (TG_OP = 'INSERT' OR NEW.template_version IS NOT DISTINCT FROM v_base.template_version) THEN
    NEW.template_elements := v_base.template_elements;
    NEW.template_version := v_base.template_version;
    RETURN NEW;
  END IF;

  NEW.template_elements := public.schema_template_elements(NEW.template_id, NEW.schema_definition);
  -- The release the site's template is at, which template_elements holds. None for a seeded template.
  NEW.template_version := (SELECT t.version FROM public.site_templates t
                            WHERE t.template_id = NEW.template_id
                              AND NOT EXISTS (SELECT 1 FROM public.idta_template_elements i
                                               WHERE i.template_id = t.template_id));
  SELECT string_agg(p.problem, ' ' ORDER BY p.ord) INTO v_problems
    FROM public.schema_template_problems(NEW.template_id, NEW.semantic_id, NEW.template_elements)
         WITH ORDINALITY AS p(problem, ord);
  IF v_problems IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problems USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

ALTER FUNCTION public.schemas_fill_their_template() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.schemas_fill_their_template() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.schemas_fill_their_template() IS
  'BEFORE INSERT, and BEFORE UPDATE of schema_definition, semantic_id, template_id, template_elements or '
  'template_version, on schemas: writes template_elements from schema_template_elements() and template_version '
  'from the release the site''s template is at, and refuses the row with every reason schema_template_problems() '
  'gives. A version inserted with neither template column takes its parent''s template. A copy of its parent, '
  'and an edit that changes neither the template, the definition, the semantic id nor the release, keeps the '
  'elements and the release it has and is not checked again. An edit that names another release moves the '
  'version to the release the template is at (0342, 0371).';

-- What a caller sends for template_version is replaced, as what it sends for template_elements is: another
-- release than the version's moves it to the one the template is at. 0342's trigger does not fire on the
-- column alone, so this one fires the same function on it.
SELECT public.replay_trigger('public.schemas', 'trg_schemas_template_release', $ddl$
CREATE TRIGGER trg_schemas_template_release BEFORE UPDATE OF template_version ON public.schemas FOR EACH ROW EXECUTE FUNCTION public.schemas_fill_their_template();
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 3. The two acts
-- -------------------------------------------------------------------------------------------------
-- 0353's, a held template taking a later release. SECURITY DEFINER: they write tables no application role
-- may, and the Audit Trail. The role check is the first statement, and the second factor follows. A refusal
-- before anything is written leaves nothing behind, and one after it rolls back what was written.
CREATE OR REPLACE FUNCTION public.add_site_template(p_template jsonb, p_elements jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
DECLARE
    c_max_elements  CONSTANT integer := 5000;
    c_template_keys CONSTANT text[] := ARRAY['template_id', 'name', 'number', 'version', 'source_format', 'sha256'];
    c_element_keys  CONSTANT text[] := ARRAY['path', 'parent_path', 'ordinal', 'id_short', 'model_type', 'value_type',
                                             'semantic_id', 'semantic_id_type', 'supplemental_semantic_ids',
                                             'cardinality', 'definition', 'example_value'];
    v_uid       uuid := auth.uid();
    v_key       text;
    v_item      jsonb;
    v_ord       bigint;
    v_problem   text;
    v_problems  text[] := ARRAY[]::text[];
    v_template  text;
    v_title     text;
    v_existing  record;
    v_held      record;
    v_revises   text;
    v_id        uuid;
    v_added     integer;
    v_rule      text;
BEGIN
    IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator']) THEN
        RAISE EXCEPTION 'Only an Administrator may add a template.'
              USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM public.require_mfa();
    -- One at a time, so two of one template cannot both pass the checks below.
    PERFORM pg_advisory_xact_lock(hashtextextended('aber.site_template_add', 0));

    -- The template.
    IF p_template IS NULL OR jsonb_typeof(p_template) <> 'object' THEN
        RAISE EXCEPTION 'The template''s description must be an object.' USING ERRCODE = '22023';
    END IF;
    FOR v_key IN SELECT jsonb_object_keys(p_template) LOOP
        IF NOT v_key = ANY (c_template_keys) THEN
            RAISE EXCEPTION 'The template''s description has `%`, which a template does not take. It takes %.',
                  v_key, array_to_string(c_template_keys, ', ') USING ERRCODE = '22023';
        END IF;
    END LOOP;
    FOREACH v_problem IN ARRAY ARRAY[
        public.site_vocabulary_text_problem(p_template, 'template_id', 'The template''s id', 2000, true),
        public.site_vocabulary_text_problem(p_template, 'name', 'The name', 200, true),
        public.site_vocabulary_text_problem(p_template, 'number', 'The IDTA number', 100, false),
        public.site_vocabulary_text_problem(p_template, 'version', 'The version', 100, true)
    ] LOOP
        IF v_problem IS NOT NULL THEN
            RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
        END IF;
    END LOOP;
    v_template := p_template ->> 'template_id';
    IF public.semantic_id_shape(v_template) IS DISTINCT FROM 'IRI' THEN
        RAISE EXCEPTION 'The template''s id, %, is not an IRI. A submodel template is named by one.', v_template
              USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(p_template ->> 'source_format', '') = ANY (ARRAY['aasx', 'aas-json', 'aas-xml']) THEN
        RAISE EXCEPTION 'The file''s format must be aasx, aas-json or aas-xml.' USING ERRCODE = '22023';
    END IF;
    IF coalesce(p_template ->> 'sha256', '') !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'The file''s SHA-256 must be 64 lowercase hexadecimal characters.' USING ERRCODE = '22023';
    END IF;

    SELECT e.template_name || ' ' || e.template_version INTO v_title
      FROM public.idta_template_elements e WHERE e.template_id = v_template LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'Aber already holds this template, as %. The Templates tab lists it.', v_title
              USING ERRCODE = '23505';
    END IF;
    -- A template the site holds takes a later release: not one it holds, the release it is at or an earlier
    -- one, and not one whose numbers come before the release it is at.
    SELECT t.id, t.name, t.version, t.added_at INTO v_existing
      FROM public.site_templates t WHERE t.template_id = v_template FOR UPDATE;
    IF FOUND THEN
        SELECT h.name, h.version, h.added_at INTO v_held
          FROM (SELECT v_existing.name AS name, v_existing.version AS version, v_existing.added_at AS added_at
                UNION ALL
                SELECT r.name, r.version, r.added_at FROM public.site_template_releases r WHERE r.template_id = v_template) h
         WHERE h.version = p_template ->> 'version'
         LIMIT 1;
        IF FOUND THEN
            RAISE EXCEPTION 'This site holds this release of the template already, as % % (added on %). A later release has another version.',
                  v_held.name, v_held.version, to_char(v_held.added_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
                  USING ERRCODE = '23505', DETAIL = v_existing.id::text;
        END IF;
        IF public.idta_template_release(p_template ->> 'version') < public.idta_template_release(v_existing.version) THEN
            RAISE EXCEPTION 'Release % comes before %, the release of % this site holds. Only a later release is added.',
                  p_template ->> 'version', v_existing.version, v_existing.name
                  USING ERRCODE = '23505', DETAIL = v_existing.id::text;
        END IF;
        v_revises := v_existing.version;
    END IF;

    -- The elements, every one again.
    IF p_elements IS NULL OR jsonb_typeof(p_elements) <> 'array' THEN
        RAISE EXCEPTION 'The elements must be a list.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_elements) = 0 THEN
        RAISE EXCEPTION 'The template has no elements.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_elements) > c_max_elements THEN
        RAISE EXCEPTION 'A template takes at most % elements, not %.', c_max_elements, jsonb_array_length(p_elements)
              USING ERRCODE = '22023';
    END IF;
    FOR v_ord, v_item IN SELECT t.o, t.e FROM jsonb_array_elements(p_elements) WITH ORDINALITY AS t(e, o) LOOP
        EXIT WHEN cardinality(v_problems) >= 5;
        v_problem := NULL;
        IF jsonb_typeof(v_item) <> 'object' THEN
            v_problem := 'It must be an object.';
        ELSE
            FOR v_key IN SELECT jsonb_object_keys(v_item) LOOP
                IF NOT v_key = ANY (c_element_keys) THEN
                    v_problem := format('It has `%s`, which an element does not take.', v_key);
                    EXIT;
                END IF;
            END LOOP;
            v_problem := coalesce(
                v_problem,
                public.site_vocabulary_text_problem(v_item, 'path', 'Its path', 1000, true),
                public.site_vocabulary_text_problem(v_item, 'model_type', 'Its model type', 100, true),
                CASE WHEN jsonb_typeof(v_item -> 'ordinal') IS DISTINCT FROM 'number'
                       THEN format('Its ordinal must be %s, its place in the template.', v_ord)
                     WHEN (v_item ->> 'ordinal') !~ '^[0-9]+$'
                       THEN format('Its ordinal must be %s, its place in the template.', v_ord)
                     WHEN (v_item ->> 'ordinal')::numeric <> v_ord
                       THEN format('Its ordinal must be %s, its place in the template.', v_ord) END,
                CASE WHEN v_item ? 'supplemental_semantic_ids'
                          AND (jsonb_typeof(v_item -> 'supplemental_semantic_ids') <> 'array'
                               OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_item -> 'supplemental_semantic_ids') s
                                           WHERE jsonb_typeof(s) <> 'string'))
                     THEN 'Its further semantic ids must be a list of text.' END,
                CASE WHEN v_item ->> 'semantic_id' IS NOT NULL
                          AND public.semantic_id_shape(v_item ->> 'semantic_id') IS DISTINCT FROM (v_item ->> 'semantic_id_type')
                     THEN format('Its semantic id is not the %s it is declared as.', coalesce(v_item ->> 'semantic_id_type', 'type')) END);
        END IF;
        IF v_problem IS NOT NULL THEN
            v_problems := v_problems || format('Element %s%s: %s', v_ord,
                                               CASE WHEN jsonb_typeof(v_item) = 'object' AND v_item ->> 'path' IS NOT NULL
                                                    THEN ' (' || left(v_item ->> 'path', 120) || ')' ELSE '' END,
                                               v_problem);
        END IF;
    END LOOP;
    IF cardinality(v_problems) > 0 THEN
        RAISE EXCEPTION '%', array_to_string(v_problems, E'\n') USING ERRCODE = '22023';
    END IF;
    -- Each element after the one it is inside, as a seeded template's are.
    SELECT format('Element %s (%s) is inside %s, which no element before it is.', t.o, t.e ->> 'path', t.e ->> 'parent_path')
      INTO v_problem
      FROM jsonb_array_elements(p_elements) WITH ORDINALITY AS t(e, o)
     WHERE t.e ->> 'parent_path' IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_elements) WITH ORDINALITY AS p(e, o)
                        WHERE p.o < t.o AND p.e ->> 'path' = t.e ->> 'parent_path')
     ORDER BY t.o LIMIT 1;
    IF v_problem IS NOT NULL THEN
        RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
    END IF;

    IF v_revises IS NULL THEN
        INSERT INTO public.site_templates (template_id, name, number, version, source_format, sha256, added_by)
        VALUES (v_template, p_template ->> 'name', p_template ->> 'number', p_template ->> 'version',
                p_template ->> 'source_format', p_template ->> 'sha256', v_uid)
        RETURNING id INTO v_id;
    ELSE
        -- The release the template is at goes beside the earlier ones, with its elements, and the later one
        -- takes its place under the same row, so the template keeps its id and its Audit Trail.
        INSERT INTO public.site_template_releases (template_id, name, number, version, source_format, sha256, added_by,
                                                   added_at, elements)
        SELECT t.template_id, t.name, t.number, t.version, t.source_format, t.sha256, t.added_by, t.added_at,
               (SELECT jsonb_agg(to_jsonb(e) - 'template_id' ORDER BY e.ordinal)
                  FROM public.site_template_elements e WHERE e.template_id = t.template_id)
          FROM public.site_templates t WHERE t.id = v_existing.id;
        DELETE FROM public.site_template_elements WHERE template_id = v_template;
        UPDATE public.site_templates
           SET name = p_template ->> 'name', number = p_template ->> 'number', version = p_template ->> 'version',
               source_format = p_template ->> 'source_format', sha256 = p_template ->> 'sha256',
               added_by = v_uid, added_at = now()
         WHERE id = v_existing.id
        RETURNING id INTO v_id;
    END IF;

    -- A row a rule of the table refuses is named by the rule, and nothing is written.
    BEGIN
        INSERT INTO public.site_template_elements (template_id, path, parent_path, ordinal, id_short, model_type, value_type,
                                                   semantic_id, semantic_id_type, supplemental_semantic_ids, cardinality,
                                                   definition, example_value)
        SELECT v_template, t.e ->> 'path', t.e ->> 'parent_path', (t.e ->> 'ordinal')::integer, t.e ->> 'id_short',
               t.e ->> 'model_type', t.e ->> 'value_type', t.e ->> 'semantic_id', t.e ->> 'semantic_id_type',
               coalesce(ARRAY(SELECT jsonb_array_elements_text(t.e -> 'supplemental_semantic_ids')), '{}'::text[]),
               t.e ->> 'cardinality', t.e ->> 'definition', t.e ->> 'example_value'
          FROM jsonb_array_elements(p_elements) WITH ORDINALITY AS t(e, o);
        GET DIAGNOSTICS v_added = ROW_COUNT;
    EXCEPTION
        WHEN check_violation OR unique_violation OR not_null_violation THEN
            GET STACKED DIAGNOSTICS v_rule = CONSTRAINT_NAME;
            RAISE EXCEPTION 'An element breaks a rule a template''s elements keep (%): %', coalesce(v_rule, 'a column'), SQLERRM
                  USING ERRCODE = '22023';
    END;

    -- `name` labels the lane, as every audit row's does. `revises` is the release a later one replaced.
    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source, causation_id, recorded_at
    ) VALUES (
        'site_templates', v_id, 'SITE_TEMPLATE_ADDED', NULL,
        jsonb_strip_nulls(jsonb_build_object(
            'name', p_template ->> 'name',
            'number', p_template ->> 'number',
            'version', p_template ->> 'version',
            'revises', v_revises,
            'template_id', v_template,
            'source_format', p_template ->> 'source_format',
            'sha256', p_template ->> 'sha256',
            'elements', v_added,
            'added_by_email', nullif(auth.jwt() ->> 'email', ''))),
        v_uid, public.audit_actor_source(), txid_current(), now()
    );

    RETURN jsonb_strip_nulls(jsonb_build_object('id', v_id, 'template_id', v_template, 'elements', v_added,
                                                'revises', v_revises));
END;
$fn$;

ALTER FUNCTION public.add_site_template(jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.add_site_template(jsonb, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.add_site_template(jsonb, jsonb) TO authenticated;

COMMENT ON FUNCTION public.add_site_template(jsonb, jsonb) IS
  'Adds a submodel template read from an AAS file, or a later release of one the site holds: p_template '
  'describes it (template_id, name, number, version, source_format, sha256) and p_elements lists its elements in '
  'the template''s order, in site_template_elements'' columns. A later release replaces the one the template is '
  'at, which goes to site_template_releases with its elements. Checks every element again and refuses the '
  'template on one it would not store (22023), an id Aber seeds, a release the site holds and one before the '
  'release the template is at (23505), and a caller who is not an Administrator behind the second factor (42501). '
  'Returns { id, template_id, elements, revises }, and files SITE_TEMPLATE_ADDED (0353, 0371).';

CREATE OR REPLACE FUNCTION public.remove_site_template(p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
DECLARE
    v_uid      uuid := auth.uid();
    v_row      public.site_templates%ROWTYPE;
    v_elements integer;
    v_earlier  integer;
    v_first    text;
    v_versions text;
BEGIN
    IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator']) THEN
        RAISE EXCEPTION 'Only an Administrator may remove a template.'
              USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM public.require_mfa();

    SELECT * INTO v_row FROM public.site_templates WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        -- PostgREST answers 404 with code P0002 (supabase/README.md, "Saying \"not found\"").
        PERFORM public.raise_not_found('No template the site added has that id. It may have been removed already.');
    END IF;

    -- The first release the site holds, which a version built before 0371 names by naming none.
    SELECT count(*), (array_agg(r.version ORDER BY r.added_at))[1] INTO v_earlier, v_first
      FROM public.site_template_releases r WHERE r.template_id = v_row.template_id;
    v_first := coalesce(v_first, v_row.version);

    -- A version built from any release keeps it, whatever its status: a published version is frozen, and a
    -- draft is somebody's work. A copy the seed has set aside is no version's template.
    IF NOT EXISTS (SELECT 1 FROM public.idta_template_elements e WHERE e.template_id = v_row.template_id) THEN
        SELECT string_agg(format('%s v%s%s', coalesce(s.lineage_name, s.schema_name), s.version,
                                 CASE WHEN coalesce(s.template_version, v_first) <> v_row.version
                                      THEN ' from ' || coalesce(s.template_version, v_first) ELSE '' END), ', '
                          ORDER BY coalesce(s.lineage_name, s.schema_name), s.version)
          INTO v_versions
          FROM public.schemas s
         WHERE s.template_id = v_row.template_id;
        IF v_versions IS NOT NULL THEN
            RAISE EXCEPTION '% % stays: schema versions are built from it (%). A template a version is built from is not removed.',
                  v_row.name, v_row.version, v_versions
                  USING ERRCODE = '23503';
        END IF;
    END IF;

    SELECT count(*) INTO v_elements FROM public.site_template_elements WHERE template_id = v_row.template_id;
    -- Its elements and its earlier releases go with it.
    DELETE FROM public.site_templates WHERE id = p_id;

    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source, causation_id, recorded_at
    ) VALUES (
        'site_templates', p_id, 'SITE_TEMPLATE_REMOVED',
        jsonb_strip_nulls(jsonb_build_object(
            'name', v_row.name,
            'number', v_row.number,
            'version', v_row.version,
            'template_id', v_row.template_id,
            'source_format', v_row.source_format,
            'sha256', v_row.sha256,
            'elements', v_elements,
            'earlier_releases', nullif(v_earlier, 0))),
        NULL, v_uid, public.audit_actor_source(), txid_current(), now()
    );

    RETURN jsonb_build_object('id', p_id, 'name', v_row.name, 'version', v_row.version, 'elements', v_elements);
END;
$fn$;

ALTER FUNCTION public.remove_site_template(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.remove_site_template(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.remove_site_template(uuid) TO authenticated;

COMMENT ON FUNCTION public.remove_site_template(uuid) IS
  'Removes a template the site added, its elements and its earlier releases. Refuses one a schema version is '
  'built from, naming the versions and the earlier release each is built from (23503), unless the seed holds '
  'the same id and the site''s copy is set aside. Administrator only, behind the second factor (42501); an id '
  'that is not held is P0002, through raise_not_found(). Returns { id, name, version, elements }, and files '
  'SITE_TEMPLATE_REMOVED (0353, 0371).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- Structure only. Nothing is planted and no site's rows are read.
DO $check$
DECLARE
  v_fn   text;
  v_def  text;
  v_role text;
BEGIN
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.site_template_releases'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = 'public.site_template_releases'::regclass AND p.polcmd = 'r') THEN
    RAISE EXCEPTION '0371: site_template_releases has no row security or no read policy';
  END IF;
  IF has_table_privilege('anon', 'public.site_template_releases', 'SELECT')
     OR has_table_privilege('authenticated', 'public.site_template_releases', 'INSERT')
     OR has_table_privilege('authenticated', 'public.site_template_releases', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.site_template_releases', 'DELETE')
     OR has_table_privilege('authenticated', 'public.site_template_releases', 'TRUNCATE')
     OR NOT has_table_privilege('authenticated', 'public.site_template_releases', 'SELECT') THEN
    RAISE EXCEPTION '0371: site_template_releases is readable by anon, writable by authenticated, or unreadable by it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'site_template_releases_template_id_fkey' AND confdeltype = 'c'
                    AND conrelid = 'public.site_template_releases'::regclass) THEN
    RAISE EXCEPTION '0371: site_template_releases does not go with its template';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
                  WHERE attrelid = 'public.schemas'::regclass AND attname = 'template_version'
                    AND atttypid = 'text'::regtype AND NOT attisdropped) THEN
    RAISE EXCEPTION '0371: schemas.template_version is missing or of another type';
  END IF;
  -- tgtype 19: FOR EACH ROW (1), BEFORE (2), UPDATE (16).
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.schemas'::regclass AND t.tgname = 'trg_schemas_template_release'
                    AND t.tgenabled <> 'D' AND t.tgtype = 19
                    AND t.tgfoid = 'public.schemas_fill_their_template()'::regprocedure) THEN
    RAISE EXCEPTION '0371: trg_schemas_template_release is missing, disabled or of another kind';
  END IF;

  SELECT p.prosrc INTO v_def FROM pg_proc p
   WHERE p.oid = 'public.schemas_fill_their_template()'::regprocedure AND p.prosecdef
     AND p.proconfig = ARRAY['search_path=public'];
  IF v_def IS NULL OR position('NEW.template_version := v_base.template_version;' IN v_def) = 0 THEN
    RAISE EXCEPTION '0371: schemas_fill_their_template() is not pinned, or does not keep the release a version keeps';
  END IF;
  IF has_function_privilege('anon', 'public.schemas_fill_their_template()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.schemas_fill_their_template()', 'EXECUTE') THEN
    RAISE EXCEPTION '0371: a browser-facing role may execute schemas_fill_their_template()';
  END IF;

  FOREACH v_fn IN ARRAY ARRAY['public.add_site_template(jsonb, jsonb)', 'public.remove_site_template(uuid)'] LOOP
    SELECT p.prosrc INTO v_def FROM pg_proc p
     WHERE p.oid = v_fn::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=public'];
    IF v_def IS NULL OR position('public.has_role(ARRAY[''Administrator''])' IN v_def) = 0
       OR position('PERFORM public.require_mfa();' IN v_def) = 0
       OR position('public.site_template_releases' IN v_def) = 0 THEN
      RAISE EXCEPTION '0371: % is not SECURITY DEFINER and pinned, does not ask for an Administrator and the second factor, or does not read the earlier releases', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'service_role'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0371: % may execute %', v_role, v_fn;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0371: authenticated may not execute %; the dashboard calls it', v_fn;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
