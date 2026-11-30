-- 0353: A site adds its own submodel templates.
--
-- A site could build a schema only from the templates Aber seeds (0320, 0324): a template IDTA publishes
-- after a release, or one of the site's own, had nowhere to go. idta_template_elements is generated and no
-- role writes it, and stays so. What a site adds lives in two tables of its own, as an imported
-- vocabulary does beside the seeded ones (0306).
--
--   * site_templates: one row for each template a site added, with its id (the submodel's semantic id), its
--     name, IDTA number and version, the file's format and SHA-256, and who added it and when.
--     site_template_elements: its elements, one row each, as idta_template_elements holds a seeded
--     template's, with the same rules. Removing a template removes its elements.
--   * template_elements: every template Aber holds, the seeded ones and the site's, marked by
--     site_template_id. A template Aber seeds is the seeded one: a site's copy of an id a later release
--     seeds is set aside, and stays listed so it can be removed.
--   * add_site_template() and remove_site_template(): an Administrator's, behind the second factor, as an
--     imported vocabulary's acts are, each writing one Audit Trail row in the asset lane:
--     SITE_TEMPLATE_ADDED and SITE_TEMPLATE_REMOVED. The dashboard reads the file with the reader the
--     generator seeds IDTA's templates with (frontend/src/utils/submodelTemplate.js), and the database
--     checks every element again. A template a schema version is built from is not removed, and the
--     refusal names the versions.
--   * Build Schema from Template, a document of device schemas and the editor's checks read
--     template_elements, so a site's template builds a schema as a seeded one does.
--
-- Reasoning: supabase/README.md, "A site adds its own submodel templates (0353)". Idempotent.
--
-- Redefines public.schema_template_elements: 0353 reads every template Aber holds. The rest is 0342's
-- Redefines public.template_required_paths: 0353 reads every template Aber holds. The rest is 0342's
-- Redefines public.schema_template_problems: 0353 reads every template Aber holds. The rest is 0342's
-- Redefines public.device_schemas_parse: 0353 takes a `template` the site added, and names a submodel
--   template where it said an IDTA one. The rest is 0343's
-- Redefines public.audit_domain_for: 0306 files site_vocabularies in the asset lane. 0353 files
--   site_templates there too, and carries 0306's other arms unchanged
-- Redefines public.audit_event_class: 0306 classes an imported vocabulary's three acts. 0353 classes a
--   template's two (created, lifecycle) after them, and carries 0306's rules unchanged
-- Redefines public.audit_trail_action_kinds: 0306 lists the Audit Trail's acts by kind. 0353 lists a
--   template's two after the imported vocabulary's, and carries 0306's rows unchanged

-- -------------------------------------------------------------------------------------------------
-- 1. The template
-- -------------------------------------------------------------------------------------------------
-- One row for each template a site added. template_id is its key: a submodel names it to claim the
-- template, and a schema built from it holds it (schemas.template_id).
CREATE TABLE IF NOT EXISTS public.site_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    template_id text NOT NULL,
    name text NOT NULL,
    number text,
    version text NOT NULL,
    source_format text NOT NULL,
    sha256 text NOT NULL,
    added_by uuid,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT site_templates_pkey PRIMARY KEY (id),
    CONSTRAINT site_templates_template_id_key UNIQUE (template_id),
    -- A template's id is an IRI, as every seeded one is.
    CONSTRAINT site_templates_template_id_valid
        CHECK (((template_id = btrim(template_id)) AND (char_length(template_id) <= 2000)
                AND (template_id ~* '^(https?://|urn:)'::text))),
    CONSTRAINT site_templates_name_valid
        CHECK (((name = btrim(name)) AND (char_length(name) >= 1) AND (char_length(name) <= 200))),
    CONSTRAINT site_templates_number_valid
        CHECK (((number IS NULL) OR ((number = btrim(number)) AND (char_length(number) >= 1) AND (char_length(number) <= 100)))),
    CONSTRAINT site_templates_version_valid
        CHECK (((version = btrim(version)) AND (char_length(version) >= 1) AND (char_length(version) <= 100))),
    CONSTRAINT site_templates_source_format_valid
        CHECK ((source_format = ANY (ARRAY['aasx'::text, 'aas-json'::text, 'aas-xml'::text]))),
    CONSTRAINT site_templates_sha256_valid CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE public.site_templates OWNER TO postgres;
ALTER TABLE public.site_templates ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.site_templates IS
  'One row for each submodel template a site added from an AAS file: its id (the submodel''s semantic id), '
  'name, IDTA number where it has one, version, the file''s format and SHA-256, and who added it and when. '
  'Its elements are in site_template_elements. Written only by add_site_template() and '
  'remove_site_template() (0353).';
COMMENT ON COLUMN public.site_templates.template_id IS
  'The template''s id, which a submodel names to claim it and a schema built from it holds. One template '
  'Aber seeds is never added: a site''s copy of an id a later release seeds is set aside (0353).';
COMMENT ON COLUMN public.site_templates.number IS
  'IDTA''s number for the specification, such as IDTA 02017. NULL for a template IDTA did not publish (0353).';

-- -------------------------------------------------------------------------------------------------
-- 2. Its elements
-- -------------------------------------------------------------------------------------------------
-- idta_template_elements' columns and rules after the template's own four, which are site_templates'.
-- The lengths are bounded, as a seeded file's never needed to be.
CREATE TABLE IF NOT EXISTS public.site_template_elements (
    template_id text NOT NULL,
    path text NOT NULL,
    parent_path text,
    ordinal integer NOT NULL,
    id_short text,
    model_type text NOT NULL,
    value_type text,
    semantic_id text,
    semantic_id_type text,
    supplemental_semantic_ids text[] DEFAULT '{}'::text[] NOT NULL,
    cardinality text,
    definition text,
    example_value text,
    CONSTRAINT site_template_elements_pkey PRIMARY KEY (template_id, path),
    CONSTRAINT site_template_elements_template_id_fkey FOREIGN KEY (template_id)
        REFERENCES public.site_templates(template_id) ON DELETE CASCADE,
    -- A path is its parent's, then a dot and an idShort, or [n] for an item of a list.
    CONSTRAINT site_template_elements_path_under_parent
        CHECK (((parent_path IS NULL) AND (strpos(path, '.'::text) = 0) AND (strpos(path, '['::text) = 0))
               OR ((parent_path IS NOT NULL)
                   AND ("left"(path, length(parent_path)) = parent_path)
                   AND (substr(path, length(parent_path) + 1) ~ '^([.][A-Za-z][A-Za-z0-9_-]*|[[][0-9]+[]])$'::text))),
    -- An item of a list has no idShort.
    CONSTRAINT site_template_elements_id_short_shape
        CHECK (((id_short IS NULL) AND ("right"(path, 1) = ']'::text))
               OR ((id_short IS NOT NULL) AND (id_short ~ '^[A-Za-z][A-Za-z0-9_-]*$'::text))),
    CONSTRAINT site_template_elements_ordinal_positive CHECK ((ordinal > 0)),
    CONSTRAINT site_template_elements_model_type_valid
        CHECK ((model_type = ANY (ARRAY['AnnotatedRelationshipElement'::text, 'BasicEventElement'::text, 'Blob'::text,
                                        'Capability'::text, 'Entity'::text, 'File'::text, 'MultiLanguageProperty'::text,
                                        'Operation'::text, 'Property'::text, 'Range'::text, 'ReferenceElement'::text,
                                        'RelationshipElement'::text, 'SubmodelElementCollection'::text,
                                        'SubmodelElementList'::text]))),
    CONSTRAINT site_template_elements_semantic_id_type_valid
        CHECK (((semantic_id IS NULL) AND (semantic_id_type IS NULL))
               OR ((semantic_id IS NOT NULL) AND (semantic_id_type IS NOT NULL)
                   AND (semantic_id_type = ANY (ARRAY['IRI'::text, 'IRDI'::text])))),
    CONSTRAINT site_template_elements_supplemental_ids_shape
        CHECK ((array_position(supplemental_semantic_ids, NULL::text) IS NULL)),
    CONSTRAINT site_template_elements_cardinality_valid
        CHECK ((cardinality = ANY (ARRAY['One'::text, 'ZeroToOne'::text, 'ZeroToMany'::text, 'OneToMany'::text]))),
    CONSTRAINT site_template_elements_lengths_valid
        CHECK (((char_length(path) <= 1000) AND (char_length(id_short) <= 128) AND (char_length(value_type) <= 100)
                AND (char_length(semantic_id) <= 2000) AND (char_length(definition) <= 4000)
                AND (char_length(example_value) <= 2000) AND (cardinality(supplemental_semantic_ids) <= 20)))
);

ALTER TABLE public.site_template_elements OWNER TO postgres;
ALTER TABLE public.site_template_elements ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.site_template_elements IS
  'The elements of the submodel templates a site added, nested ones included, as idta_template_elements '
  'holds a seeded template''s and by the same rules: one row each, keyed by the template and the element''s '
  'idShortPath. Removing the template in site_templates removes them (0353).';

-- Every signed-in role reads both, as it reads the seeded templates. Nobody writes them: the two functions
-- below run as the owner. anon is revoked by name.
REVOKE ALL ON TABLE public.site_templates FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.site_template_elements FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.site_templates TO authenticated, service_role;
GRANT SELECT ON TABLE public.site_template_elements TO authenticated, service_role;

SELECT public.replay_policy('public.site_templates', 'site_templates_select_authenticated', $ddl$
CREATE POLICY site_templates_select_authenticated ON public.site_templates FOR SELECT TO authenticated USING (true);
$ddl$);
SELECT public.replay_policy('public.site_template_elements', 'site_template_elements_select_authenticated', $ddl$
CREATE POLICY site_template_elements_select_authenticated ON public.site_template_elements FOR SELECT TO authenticated USING (true);
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 3. Every template Aber holds
-- -------------------------------------------------------------------------------------------------
-- The seeded templates, then the site's, in idta_template_elements' columns and site_template_id, NULL for
-- a seeded one. A site's template whose id the seed holds is left out: the seeded one is the template, and
-- the site's copy waits in site_templates to be removed. security_invoker: the caller reads it under the
-- tables' own policies.
CREATE OR REPLACE VIEW public.template_elements WITH (security_invoker='true') AS
 SELECT e.template_id, e.template_name, e.template_number, e.template_version, e.path, e.parent_path, e.ordinal,
    e.id_short, e.model_type, e.value_type, e.semantic_id, e.semantic_id_type, e.supplemental_semantic_ids,
    e.cardinality, e.definition, e.example_value, NULL::uuid AS site_template_id
   FROM public.idta_template_elements e
UNION ALL
 SELECT s.template_id, t.name, t.number, t.version, s.path, s.parent_path, s.ordinal,
    s.id_short, s.model_type, s.value_type, s.semantic_id, s.semantic_id_type, s.supplemental_semantic_ids,
    s.cardinality, s.definition, s.example_value, t.id
   FROM public.site_template_elements s
   JOIN public.site_templates t ON t.template_id = s.template_id
  WHERE NOT EXISTS (SELECT 1 FROM public.idta_template_elements i WHERE i.template_id = s.template_id);

ALTER VIEW public.template_elements OWNER TO postgres;
REVOKE ALL ON TABLE public.template_elements FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.template_elements TO authenticated, service_role;

COMMENT ON VIEW public.template_elements IS
  'Every element of every submodel template Aber holds: the seeded ones (idta_template_elements) and the '
  'ones the site added (site_template_elements), with site_template_id the site_templates row of an added '
  'one and NULL for a seeded one. A site''s template whose id the seed holds is left out, since the seeded '
  'one is that template. Build Schema from Template, the Templates tab and a document of device schemas '
  'read it (0353).';

-- -------------------------------------------------------------------------------------------------
-- 4. The two acts
-- -------------------------------------------------------------------------------------------------
-- SECURITY DEFINER: they write tables no application role may, and the Audit Trail. The role check is the
-- first statement and names the one role, as every writer here does (mirror check 90's rule), and the
-- second factor follows. A refusal before anything is written leaves nothing behind.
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
    SELECT t.id, t.name, t.version, t.added_at INTO v_existing FROM public.site_templates t WHERE t.template_id = v_template;
    IF FOUND THEN
        RAISE EXCEPTION 'This site already added this template, as % % (on %). Remove it first to add another release of it.',
              v_existing.name, v_existing.version, to_char(v_existing.added_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
              USING ERRCODE = '23505', DETAIL = v_existing.id::text;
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

    INSERT INTO public.site_templates (template_id, name, number, version, source_format, sha256, added_by)
    VALUES (v_template, p_template ->> 'name', p_template ->> 'number', p_template ->> 'version',
            p_template ->> 'source_format', p_template ->> 'sha256', v_uid)
    RETURNING id INTO v_id;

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

    -- `name` labels the lane, as every audit row's does.
    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source, causation_id, recorded_at
    ) VALUES (
        'site_templates', v_id, 'SITE_TEMPLATE_ADDED', NULL,
        jsonb_strip_nulls(jsonb_build_object(
            'name', p_template ->> 'name',
            'number', p_template ->> 'number',
            'version', p_template ->> 'version',
            'template_id', v_template,
            'source_format', p_template ->> 'source_format',
            'sha256', p_template ->> 'sha256',
            'elements', v_added,
            'added_by_email', nullif(auth.jwt() ->> 'email', ''))),
        v_uid, public.audit_actor_source(), txid_current(), now()
    );

    RETURN jsonb_build_object('id', v_id, 'template_id', v_template, 'elements', v_added);
END;
$fn$;

ALTER FUNCTION public.add_site_template(jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.add_site_template(jsonb, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.add_site_template(jsonb, jsonb) TO authenticated;

COMMENT ON FUNCTION public.add_site_template(jsonb, jsonb) IS
  'Adds a submodel template read from an AAS file: p_template describes it (template_id, name, number, version, '
  'source_format, sha256) and p_elements lists its elements in the template''s order, in '
  'site_template_elements'' columns. Checks every element again and refuses the template on one it would not '
  'store (22023), an id Aber seeds or the site already added (23505), and a caller who is not an '
  'Administrator behind the second factor (42501). Returns { id, template_id, elements }, and files '
  'SITE_TEMPLATE_ADDED (0353).';

CREATE OR REPLACE FUNCTION public.remove_site_template(p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
DECLARE
    v_uid      uuid := auth.uid();
    v_row      public.site_templates%ROWTYPE;
    v_elements integer;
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

    -- A version built from it keeps it, whatever its status: a published version is frozen, and a draft is
    -- somebody's work. A copy the seed has set aside is no version's template.
    IF NOT EXISTS (SELECT 1 FROM public.idta_template_elements e WHERE e.template_id = v_row.template_id) THEN
        SELECT string_agg(format('%s v%s', coalesce(s.lineage_name, s.schema_name), s.version), ', '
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
    -- Its elements go with it.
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
            'elements', v_elements)),
        NULL, v_uid, public.audit_actor_source(), txid_current(), now()
    );

    RETURN jsonb_build_object('id', p_id, 'name', v_row.name, 'version', v_row.version, 'elements', v_elements);
END;
$fn$;

ALTER FUNCTION public.remove_site_template(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.remove_site_template(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.remove_site_template(uuid) TO authenticated;

COMMENT ON FUNCTION public.remove_site_template(uuid) IS
  'Removes a template the site added, and its elements. Refuses one a schema version is built from, naming '
  'the versions (23503), unless the seed holds the same id and the site''s copy is set aside. Administrator '
  'only, behind the second factor (42501); an id that is not held is P0002, through raise_not_found(). Returns { id, name, version, '
  'elements }, and files SITE_TEMPLATE_REMOVED (0353).';

-- -------------------------------------------------------------------------------------------------
-- 5. A schema is built from any template Aber holds
-- -------------------------------------------------------------------------------------------------
-- 0342's three, reading template_elements where they read the seeded ones. Nothing else changes, so a
-- version built from a seeded template is filled and checked as it was.
CREATE OR REPLACE FUNCTION public.schema_template_elements(p_template_id text, p_definition jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(jsonb_object_agg(f.metric_name, jsonb_build_object('path', f.path, 'semantic_id', f.semantic_id)), '{}'::jsonb)
    FROM (SELECT DISTINCT ON (m.name) m.name AS metric_name, e.path, e.semantic_id
            FROM unnest(public.schema_modelled_metrics(p_definition)) AS m(name)
            JOIN public.metric_catalog c ON c.name = m.name
            JOIN public.template_elements e
              ON e.template_id = p_template_id
             AND e.model_type IN ('Property', 'MultiLanguageProperty')
             AND e.semantic_id IS NOT NULL
             AND (e.semantic_id = c.semantic_id
                  OR EXISTS (SELECT 1 FROM public.metric_semantic_ids s
                              WHERE s.metric_id = c.id AND s.semantic_id = e.semantic_id))
           ORDER BY m.name, (e.semantic_id IS NOT DISTINCT FROM c.semantic_id) DESC, e.ordinal) f;
$$;

ALTER FUNCTION public.schema_template_elements(text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.schema_template_elements(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.schema_template_elements(text, jsonb) IS
  'The element of a template each metric a definition models fills: {"<metric>": {"path", "semantic_id"}}. '
  'A metric fills the first Property or MultiLanguageProperty, in the template''s order, whose semantic id '
  'is its own id, or else one of its further ids. A metric that fills none is not in it. The template is '
  'one Aber seeds or one the site added (0342, 0353).';

CREATE OR REPLACE FUNCTION public.template_required_paths(p_template_id text) RETURNS text[]
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT ARRAY(
    SELECT e.path
      FROM public.template_elements e
     WHERE e.template_id = p_template_id
       AND e.model_type IN ('Property', 'MultiLanguageProperty')
       AND e.semantic_id IS NOT NULL
       AND e.cardinality IN ('One', 'OneToMany')
       AND NOT EXISTS (SELECT 1 FROM public.template_elements a
                        WHERE a.template_id = e.template_id
                          AND (starts_with(e.path, a.path || '.') OR starts_with(e.path, a.path || '['))
                          AND a.cardinality IS DISTINCT FROM 'One' AND a.cardinality IS DISTINCT FROM 'OneToMany')
     ORDER BY e.ordinal);
$$;

ALTER FUNCTION public.template_required_paths(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.template_required_paths(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.template_required_paths(text) IS
  'The paths of the elements a submodel of the template must hold that a metric can fill, in the '
  'template''s order: a Property or MultiLanguageProperty with a semantic id, of cardinality One or '
  'OneToMany, inside no element of another cardinality. The template is one Aber seeds or one the site '
  'added (0342, 0353).';

CREATE OR REPLACE FUNCTION public.schema_template_problems(p_template_id text, p_semantic_id text, p_elements jsonb)
RETURNS TABLE (problem text)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_title   text;
  v_missing text;
BEGIN
  SELECT e.template_name || ' ' || e.template_version INTO v_title
    FROM public.template_elements e
   WHERE e.template_id = p_template_id
   LIMIT 1;
  IF v_title IS NULL THEN
    problem := format('%s is not a template Aber holds. Choose one on the Vocabulary page''s Templates tab.', p_template_id);
    RETURN NEXT;
    RETURN;
  END IF;
  IF p_semantic_id IS DISTINCT FROM p_template_id THEN
    problem := format('A schema built from %s carries the template''s id as its semantic id: %s.', v_title, p_template_id);
    RETURN NEXT;
  END IF;
  SELECT string_agg(r.path, ', ' ORDER BY r.ord) INTO v_missing
    FROM unnest(public.template_required_paths(p_template_id)) WITH ORDINALITY AS r(path, ord)
   WHERE NOT EXISTS (SELECT 1 FROM jsonb_each(coalesce(p_elements, '{}'::jsonb)) f WHERE f.value ->> 'path' = r.path);
  IF v_missing IS NOT NULL THEN
    problem := format('No metric here fills %s, which %s requires. A metric fills an element when the element''s semantic id is the metric''s own or one of its further ids.', v_missing, v_title);
    RETURN NEXT;
  END IF;
END
$$;

ALTER FUNCTION public.schema_template_problems(text, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.schema_template_problems(text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.schema_template_problems(text, text, jsonb) IS
  'Every reason a version built from a template may not be saved, in words: a template Aber does not '
  'hold, seeded or added by the site, a semantic id that is not the template''s, and the elements the '
  'template requires that no metric fills (template_required_paths()). No row means it may be (0342, 0353).';

-- 0343's definition, reading every template Aber holds (template_elements) where it read the seeded ones.
-- Reads the catalogue and the schemas and writes nothing. A file is bounded: 200 schemas and 1,000
-- metrics each. For each schema, in order: {index, key, reasons, canon}. `canon` is the schema as it
-- would be stored, every value typed and every metric resolved to the catalogue's own semantic id,
-- and null when there is any reason to refuse it. It is checked field by field and every reason is
-- collected, so a person fixes a file in one pass. The reasons are the shape automations_parse()
-- gives (automation_reason() and automation_path() are the shared helpers).
CREATE OR REPLACE FUNCTION public.device_schemas_parse(p_doc jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_max_schemas CONSTANT integer := 200;
  c_max_metrics CONSTANT integer := 1000;
  v_out      jsonb := '[]'::jsonb;
  v_seen     jsonb := '{}'::jsonb;
  v_item     jsonb;
  v_path     text;
  v_reasons  jsonb;
  v_key      text;
  v_val      jsonb;
  v_name     text;
  v_stem     text;
  v_lineage  text;
  v_by_lineage boolean;
  v_roots    uuid[];
  v_head_id  uuid;
  v_desc     text;
  v_sid      text;
  v_stype    text;
  v_change   text;
  v_list     jsonb;
  v_rows     jsonb;
  v_metric   jsonb;
  v_mpath    text;
  v_mname    text;
  v_mnames   text[];
  v_cat      public.metric_catalog;
  v_found    boolean;
  v_heads    integer;
  v_head_def jsonb;
  v_known    boolean;
  v_kept     boolean;
  v_numeric  boolean;
  v_min      jsonb;
  v_max      jsonb;
  v_ok       boolean;
  v_listed   text[];
  v_dnames   text[];
  v_dname    text;
  v_dpath    text;
  v_kept_derived text[];
  v_problem  text;
  v_template text;
BEGIN
  IF jsonb_typeof(p_doc) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_array(jsonb_build_object('index', NULL, 'key', NULL, 'reasons', jsonb_build_array(
      public.automation_reason('$', 'A file holds a list of schemas. Start each one with `- name:`.')), 'canon', NULL));
  END IF;
  IF jsonb_array_length(p_doc) > c_max_schemas THEN
    RETURN jsonb_build_array(jsonb_build_object('index', NULL, 'key', NULL, 'reasons', jsonb_build_array(
      public.automation_reason('$', format('A file holds at most %s schemas. Split it.', c_max_schemas))), 'canon', NULL));
  END IF;

  FOR i IN 0 .. jsonb_array_length(p_doc) - 1 LOOP
    v_item := p_doc -> i;
    v_path := format('$[%s]', i);
    v_reasons := '[]'::jsonb;
    v_rows := '[]'::jsonb;
    v_name := NULL;
    v_stem := NULL;
    v_lineage := NULL;
    v_head_id := NULL;
    v_desc := '';
    v_sid := NULL;
    v_stype := NULL;
    v_change := NULL;
    v_head_def := NULL;
    v_listed := ARRAY[]::text[];
    v_dnames := ARRAY[]::text[];
    v_kept_derived := ARRAY[]::text[];
    v_template := NULL;

    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      v_out := v_out || jsonb_build_object('index', i, 'key', NULL, 'canon', NULL, 'reasons', jsonb_build_array(
        public.automation_reason(v_path, 'A schema is a set of keys: name and metrics at least.')));
      CONTINUE;
    END IF;

    -- A key nothing here means is refused, never ignored.
    FOR v_key IN SELECT jsonb_object_keys(v_item) LOOP
      IF NOT v_key = ANY (ARRAY['name', 'description', 'semantic_id', 'semantic_id_type', 'template', 'change_description', 'metrics', 'derived_metrics']) THEN
        v_reasons := v_reasons || public.automation_reason(public.automation_path(v_path, v_key), format(
          '`%s` is not a key a schema takes. Remove it. The keys are name, description, semantic_id, semantic_id_type, template, change_description, metrics and derived_metrics.', v_key));
      END IF;
    END LOOP;

    -- name: the schema's, which a version's _v2 is not part of
    v_val := v_item -> 'name';
    IF v_val IS NULL OR jsonb_typeof(v_val) <> 'string'
       OR char_length(v_val #>> '{}') NOT BETWEEN 1 AND 120
       OR (v_val #>> '{}') !~ '^\S' OR (v_val #>> '{}') !~ '\S$' OR (v_val #>> '{}') ~ '[[:cntrl:]]'
       OR public.schema_version_base_name(v_val #>> '{}') = '' THEN
      v_reasons := v_reasons || public.automation_reason(v_path || '.name',
        '`name` is the schema''s name: 1 to 120 characters, with no space or control character at either end.');
    ELSE
      v_name := v_val #>> '{}';
      v_stem := public.schema_version_base_name(v_name);

      -- Found by its lineage's name, which every version carries; the one in force is what this is
      -- compared with. A name no lineage has is found as a file written before 0316 names one: a
      -- version's name with one trailing _v<n> taken off. That version names its lineage, whose
      -- version in force is named from the lineage and may not share the name.
      v_by_lineage := EXISTS (SELECT 1 FROM public.schemas s WHERE s.lineage_name = v_name);
      v_lineage := CASE WHEN v_by_lineage THEN v_name ELSE v_stem END;
      v_roots := ARRAY(SELECT s.lineage_root_id FROM public.schemas s
                        WHERE CASE WHEN v_by_lineage THEN s.lineage_name = v_name
                                   ELSE public.schema_version_base_name(s.schema_name) = v_stem END);
      v_known := cardinality(v_roots) > 0;
      SELECT count(*)::integer INTO v_heads
        FROM public.schemas s
       WHERE s.status = 'active' AND s.lineage_root_id = ANY (v_roots);
      IF v_heads > 1 THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.name', format(
          'More than one schema here is called `%s`, so Aber cannot tell which the file means.', v_lineage));
      ELSIF v_heads = 1 THEN
        SELECT s.id, s.lineage_name, s.schema_definition
          INTO v_head_id, v_lineage, v_head_def
          FROM public.schemas s
         WHERE s.status = 'active' AND s.lineage_root_id = ANY (v_roots);
        SELECT s.derived_metrics INTO v_kept_derived FROM public.schemas s WHERE s.id = v_head_id;
      ELSIF v_known THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.name', format(
          '`%s` has no version in force. Publish its draft on the Schemas page first.', v_lineage));
      ELSIF v_name <> v_stem THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.name', format(
          '`%s` ends in a version, which Aber adds itself when it versions a schema. Name the schema `%s`.', v_name, v_stem));
      END IF;

      -- Once a lineage: two names that find one lineage are one schema twice.
      IF v_seen ? v_lineage THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.name', format(
          '`%s` is already the name of the schema at %s. Give each schema its own name.', v_lineage, v_seen ->> v_lineage));
      ELSE
        v_seen := v_seen || jsonb_build_object(v_lineage, v_path);
      END IF;
    END IF;

    -- description
    IF v_item ? 'description' THEN
      v_val := v_item -> 'description';
      IF jsonb_typeof(v_val) <> 'string' OR char_length(v_val #>> '{}') > 4000 THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.description',
          '`description` is text of at most 4,000 characters.');
      ELSE
        v_desc := regexp_replace(v_val #>> '{}', '^\s+|\s+$', '', 'g');
      END IF;
    END IF;

    -- semantic_id and its type: the type only with an id
    IF v_item ? 'semantic_id' THEN
      v_val := v_item -> 'semantic_id';
      IF jsonb_typeof(v_val) <> 'string' OR char_length(v_val #>> '{}') NOT BETWEEN 1 AND 1000
         OR (v_val #>> '{}') !~ '^\S' OR (v_val #>> '{}') !~ '\S$' OR (v_val #>> '{}') ~ '[[:cntrl:]]' THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.semantic_id',
          '`semantic_id` is the id of the standard Submodel the schema matches: 1 to 1,000 characters, with no space or control character at either end.');
      ELSE
        v_sid := v_val #>> '{}';
      END IF;
    END IF;
    IF v_item ? 'semantic_id_type' THEN
      v_val := v_item -> 'semantic_id_type';
      IF jsonb_typeof(v_val) <> 'string' OR NOT (v_val #>> '{}') = ANY (ARRAY['IRI', 'IRDI', 'ExpandedNodeId']) THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.semantic_id_type',
          '`semantic_id_type` is IRI, IRDI or ExpandedNodeId.');
      ELSIF NOT (v_item ? 'semantic_id') THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.semantic_id_type',
          'Give `semantic_id` too, or remove `semantic_id_type`.');
      ELSE
        v_stype := v_val #>> '{}';
      END IF;
    END IF;

    -- template: the id of a template Aber holds. The schema carries it as its semantic id, so a
    -- semantic_id the file gives is that id.
    IF v_item ? 'template' THEN
      v_val := v_item -> 'template';
      IF jsonb_typeof(v_val) <> 'string' THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.template',
          '`template` is the id of a submodel template, as the Vocabulary page''s Templates tab lists it. Leave it out for a schema built from the catalogue alone.');
      ELSIF NOT EXISTS (SELECT 1 FROM public.template_elements e WHERE e.template_id = v_val #>> '{}') THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.template', format(
          '`%s` is not a template Aber holds. The Vocabulary page''s Templates tab lists them.', v_val #>> '{}'));
      ELSE
        v_template := v_val #>> '{}';
        IF v_sid IS NOT NULL AND v_sid <> v_template THEN
          v_reasons := v_reasons || public.automation_reason(v_path || '.semantic_id', format(
            'A schema built from a template carries the template''s id as its semantic id. Leave `semantic_id` out, or make it `%s`.', v_template));
        ELSIF v_sid IS NULL AND NOT (v_item ? 'semantic_id') THEN
          v_sid := v_template;
          v_stype := 'IRI';
        END IF;
      END IF;
    END IF;

    -- change_description: why a new version exists. Used only when the file makes one.
    IF v_item ? 'change_description' THEN
      v_val := v_item -> 'change_description';
      IF jsonb_typeof(v_val) <> 'string' OR char_length(v_val #>> '{}') > 1000 THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.change_description',
          '`change_description` is text of at most 1,000 characters.');
      ELSE
        v_change := nullif(regexp_replace(v_val #>> '{}', '^\s+|\s+$', '', 'g'), '');
      END IF;
    END IF;

    -- metrics: catalogue names, each with an optional range
    v_list := v_item -> 'metrics';
    IF v_list IS NULL OR jsonb_typeof(v_list) <> 'array' OR jsonb_array_length(v_list) = 0 THEN
      v_reasons := v_reasons || public.automation_reason(v_path || '.metrics',
        '`metrics` is the list of catalogue metrics the schema models. A schema with none constrains nothing: give at least one.');
    ELSIF jsonb_array_length(v_list) > c_max_metrics THEN
      v_reasons := v_reasons || public.automation_reason(v_path || '.metrics',
        format('A schema takes at most %s metrics.', c_max_metrics));
    ELSE
      v_mnames := ARRAY[]::text[];
      FOR j IN 0 .. jsonb_array_length(v_list) - 1 LOOP
        v_metric := v_list -> j;
        v_mpath := format('%s.metrics[%s]', v_path, j);
        IF jsonb_typeof(v_metric) <> 'object' THEN
          v_reasons := v_reasons || public.automation_reason(v_mpath,
            'A metric is a set of keys: name, and for a number minimum and maximum.');
          CONTINUE;
        END IF;
        FOR v_key IN SELECT jsonb_object_keys(v_metric) LOOP
          IF NOT v_key = ANY (ARRAY['name', 'minimum', 'maximum', 'semantic_id']) THEN
            v_reasons := v_reasons || public.automation_reason(public.automation_path(v_mpath, v_key), format(
              '`%s` is not a key a metric takes. Remove it. The keys are name, minimum, maximum and semantic_id.', v_key));
          END IF;
        END LOOP;

        -- name: in the catalogue, measured, and not retired
        v_mname := NULL;
        v_val := v_metric -> 'name';
        IF v_val IS NULL OR jsonb_typeof(v_val) <> 'string' THEN
          v_reasons := v_reasons || public.automation_reason(v_mpath || '.name',
            '`name` is the metric''s catalogue name, such as Spindle/LOAD.');
        ELSE
          v_mname := v_val #>> '{}';
          v_listed := v_listed || v_mname;
          SELECT * INTO v_cat FROM public.metric_catalog m WHERE m.name = v_mname;
          v_found := FOUND;
          v_kept := coalesce(jsonb_typeof(v_head_def -> 'properties') = 'object' AND (v_head_def -> 'properties') ? v_mname, false);
          IF NOT v_found THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.name', format(
              '`%s` is not in the metric catalogue. Register it on the Metrics page first.', v_mname));
            v_mname := NULL;
          ELSIF v_cat.derivation IS NOT NULL THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.name', format(
              '`%s` is a derived metric. Nothing publishes one, so a schema does not model it: name it under `derived_metrics`.', v_mname));
            v_mname := NULL;
          ELSIF v_cat.deprecated AND NOT v_kept THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.name', format(
              '`%s` is deprecated. A schema may keep it but not add it.', v_mname));
            v_mname := NULL;
          ELSIF v_mname = ANY (v_mnames) THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.name', 'This metric is listed twice.');
            v_mname := NULL;
          ELSE
            v_mnames := v_mnames || v_mname;
          END IF;
        END IF;

        -- minimum and maximum: numbers, for a number metric only
        v_min := NULL;
        v_max := NULL;
        v_numeric := v_mname IS NOT NULL AND (
          public.schema_property_type(v_cat.datatype) = 'number'
          OR coalesce(v_head_def -> 'properties' -> v_mname ->> 'type', '') IN ('number', 'integer'));
        FOREACH v_key IN ARRAY ARRAY['minimum', 'maximum'] LOOP
          IF NOT (v_metric ? v_key) THEN CONTINUE; END IF;
          v_val := v_metric -> v_key;
          IF NOT public.schema_bound_is_number(v_val) THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.' || v_key, format(
              '`%s` is a number, in the metric''s catalogue unit. Leave it out for no bound.', v_key));
          ELSIF v_mname IS NOT NULL AND NOT v_numeric THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.' || v_key, format(
              '`%s` is for a number, and `%s` is not one. Remove it.', v_key, v_mname));
          ELSIF v_key = 'minimum' THEN
            v_min := v_val;
          ELSE
            v_max := v_val;
          END IF;
        END LOOP;
        IF v_min IS NOT NULL AND v_max IS NOT NULL AND (v_min #>> '{}')::numeric > (v_max #>> '{}')::numeric THEN
          v_reasons := v_reasons || public.automation_reason(v_mpath || '.minimum', 'The minimum is above the maximum.');
        END IF;

        -- semantic_id: the catalogue's own, so the same name cannot mean another thing here
        IF v_metric ? 'semantic_id' THEN
          v_val := v_metric -> 'semantic_id';
          IF v_mname IS NULL THEN
            NULL;
          ELSIF jsonb_typeof(v_val) <> 'string' THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.semantic_id',
              '`semantic_id` is text: the id the catalogue gives the metric.');
          ELSIF (v_val #>> '{}') IS DISTINCT FROM v_cat.semantic_id THEN
            v_reasons := v_reasons || public.automation_reason(v_mpath || '.semantic_id', format(
              'The catalogue gives `%s` the semantic id %s. Remove this line, or correct the metric on the Metrics page.',
              v_mname, coalesce('`' || v_cat.semantic_id || '`', 'none')));
          END IF;
        END IF;

        IF v_mname IS NOT NULL THEN
          v_rows := v_rows || jsonb_build_object(
            'name', v_mname, 'minimum', v_min, 'maximum', v_max, 'semantic_id', v_cat.semantic_id);
        END IF;
      END LOOP;
    END IF;

    -- derived_metrics: the derived metrics the schema's devices get, by name. Absent names none. Each is
    -- held to the metrics the file lists, whatever else is wrong with those; a state is held to the
    -- permitted values of the definition to be written, which apply_device_schemas() makes.
    IF v_item ? 'derived_metrics' THEN
      v_list := v_item -> 'derived_metrics';
      IF jsonb_typeof(v_list) <> 'array' THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.derived_metrics',
          '`derived_metrics` is the list of derived metrics the schema''s devices get, by name. Leave it out for none.');
      ELSIF jsonb_array_length(v_list) > c_max_metrics THEN
        v_reasons := v_reasons || public.automation_reason(v_path || '.derived_metrics',
          format('A schema names at most %s derived metrics.', c_max_metrics));
      ELSE
        FOR j IN 0 .. jsonb_array_length(v_list) - 1 LOOP
          v_val := v_list -> j;
          v_dpath := format('%s.derived_metrics[%s]', v_path, j);
          IF jsonb_typeof(v_val) <> 'string' THEN
            v_reasons := v_reasons || public.automation_reason(v_dpath,
              'A derived metric is named by its catalogue name, such as Controller/PARTS_PER_HOUR.');
            CONTINUE;
          END IF;
          v_dname := v_val #>> '{}';
          IF v_dname = ANY (v_dnames) THEN
            v_reasons := v_reasons || public.automation_reason(v_dpath, 'This derived metric is listed twice.');
            CONTINUE;
          END IF;
          v_dnames := v_dnames || v_dname;
          FOR v_problem IN
            SELECT p.problem FROM public.schema_derived_metric_problems(
              jsonb_build_object('required', to_jsonb(v_listed)), ARRAY[v_dname], v_kept_derived) p
          LOOP
            v_reasons := v_reasons || public.automation_reason(v_dpath, v_problem);
          END LOOP;
        END LOOP;
      END IF;
    END IF;

    -- Every element the template requires is filled by a metric the file lists, as trg_schemas_template
    -- asks when the version is written.
    IF v_template IS NOT NULL THEN
      FOR v_problem IN
        SELECT p.problem FROM public.schema_template_problems(v_template, v_template,
          public.schema_template_elements(v_template, jsonb_build_object('required', to_jsonb(v_listed)))) p
      LOOP
        v_reasons := v_reasons || public.automation_reason(v_path || '.template', v_problem);
      END LOOP;
    END IF;

    v_ok := jsonb_array_length(v_reasons) = 0;
    v_out := v_out || jsonb_build_object(
      'index', i, 'key', v_name, 'reasons', v_reasons,
      'canon', CASE WHEN v_ok THEN
                 jsonb_build_object('name', v_name, 'lineage', v_lineage, 'head', v_head_id,
                                    'description', v_desc,
                                    'semantic_id', v_sid, 'semantic_id_type', v_stype,
                                    'change_description', v_change, 'metrics', v_rows,
                                    'derived_metrics', to_jsonb(v_dnames), 'template', v_template)
               END);
  END LOOP;
  RETURN v_out;
END
$$;

ALTER FUNCTION public.device_schemas_parse(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.device_schemas_parse(jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.device_schemas_parse(jsonb) IS
  'Checks a document of device schemas and writes nothing: for each, {index, key, reasons, canon}. '
  'canon is the schema as it would be stored, typed and with each metric resolved to the catalogue, '
  'and null when there is any reason to refuse it; it carries the version in force it is compared '
  'with (head) and its lineage''s name (lineage), which a new version is named from. A schema is found '
  'by its lineage_name, and a name no lineage has by the lineage of a version whose name without a '
  'trailing _v<n> is it, as a file written before 0316 names one. Every reason is collected, each with '
  'a JSON path. Refuses a key it does not know, a metric the catalogue lacks, a derived metric among '
  '`metrics`, a deprecated one the schema does not already model, a range on a metric that is not a '
  'number, a metric semantic id the catalogue does not give, two schemas that find one lineage, and in '
  '`derived_metrics` a metric the catalogue lacks, a measured one, a deprecated one the version in force '
  'does not name and one with an input the file does not list, a `template` Aber does not hold, a '
  '`semantic_id` that is not the template''s, and a template that requires an element no metric the '
  'file lists fills. A template is one Aber seeds or one the site added. Called by apply_device_schemas() (0295, 0316, 0318, '
  '0336, 0343, 0353).';

-- -------------------------------------------------------------------------------------------------
-- 6. The Audit Trail's lane, class and map of kinds
-- -------------------------------------------------------------------------------------------------
-- Each function is redeclared whole, unchanged but for a template's two acts: the files before replay
-- first on every boot, and the last declaration stands.
CREATE OR REPLACE FUNCTION public.audit_domain_for(p_entity_type text, p_action text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    -- Identity and authority. Every act on these is Administrator-only to perform AND the table
    -- itself is Administrator-only to read, which is what makes the lane agree with its contents.
    WHEN p_entity_type IN ('service_principals', 'user_roles', 'system_settings')
      THEN 'security'

    -- The asset trail: the shopfloor's own history. CREDENTIAL_ISSUED lands here on `gateways`
    -- deliberately: a Manager may mint a host-run gateway's broker credential. `schemas` and
    -- `metric_catalog` are Administrator-only writes to tables every authenticated user reads.
    -- The capture and playback acts are a Manager's, on tables the same three roles read. An
    -- alert's acknowledgement is an Operator's, a Manager's or an Administrator's. An automation is
    -- written by a Manager or an Administrator, and read by every role. An export of readings is a
    -- Manager's or an Administrator's, and an Auditor reads it with them. A metric's further semantic ids are
    -- written by the catalogue's writers, so they are filed beside it. An imported vocabulary is imported,
    -- removed and shared by an Administrator, and read by every role, as the catalogue is, and so is a
    -- template the site added.
    WHEN p_entity_type IN ('areas', 'cells', 'devices', 'gateways', 'links',
                           'schemas', 'device_nameplate', 'device_submodels', 'change_proposals',
                           'cell_links', 'gateway_links', 'device_links',
                           'metric_catalog', 'metric_semantic_ids', 'captures', 'capture_jobs', 'playback_jobs',
                           'platform_alerts', 'automations', 'telemetry', 'site_vocabularies', 'site_templates')
      THEN 'asset'

    -- Fail-closed: a new entity_type nobody classified is restricted rather than exposed.
    ELSE 'security'
  END
$$;

ALTER FUNCTION public.audit_domain_for(p_entity_type text, p_action text) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.audit_event_class(p_action text, p_entity_type text, p_audit_domain text,
                                                    p_old_data jsonb, p_new_data jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE
    WHEN p_action IN ('SERVICE_LOGS_READ', 'CREDENTIAL_SHOWN', 'CAPTURE_DOWNLOAD_ISSUED', 'EXPORTED',
                      'TELEMETRY_EXPORTED')
      THEN 'read'
    -- An alert acknowledged or its acknowledgement withdrawn, in either lane.
    WHEN p_action IN ('ALERT_ACKNOWLEDGED', 'ALERT_ACKNOWLEDGEMENT_WITHDRAWN')
      THEN 'operational'
    -- An automation: written, changed, switched on or off, or deleted, whatever its snapshots say.
    WHEN p_action = 'AUTOMATION_CREATED'
      THEN 'created'
    WHEN p_action = 'AUTOMATION_CHANGED'
      THEN 'configuration'
    WHEN p_action IN ('AUTOMATION_ENABLED', 'AUTOMATION_DISABLED')
      THEN 'operational'
    WHEN p_action = 'AUTOMATION_DELETED'
      THEN 'lifecycle'
    -- A site's imported vocabulary: imported, shared or not, or removed, whatever its snapshots say.
    WHEN p_action = 'SITE_VOCABULARY_IMPORTED'
      THEN 'created'
    WHEN p_action = 'SITE_VOCABULARY_SHARING_CHANGED'
      THEN 'configuration'
    WHEN p_action = 'SITE_VOCABULARY_REMOVED'
      THEN 'lifecycle'
    -- A template the site added, or removed.
    WHEN p_action = 'SITE_TEMPLATE_ADDED'
      THEN 'created'
    WHEN p_action = 'SITE_TEMPLATE_REMOVED'
      THEN 'lifecycle'
    WHEN p_audit_domain = 'security'
      THEN 'configuration'
    WHEN p_action IN ('SCHEMA_REJECTION', 'TOKEN_MINTED', 'TOKEN_REVOKED', 'ROLE_GRANTED', 'ROLE_REVOKED')
      THEN 'configuration'
    -- The capture lane: a start makes the row its lane is about, a deletion ends it.
    WHEN p_action IN ('CAPTURE_STARTED', 'CAPTURE_RECORDED', 'CAPTURE_UPLOADED', 'PLAYBACK_STARTED')
      THEN 'created'
    WHEN p_action = 'CAPTURE_DELETED'
      THEN 'lifecycle'
    WHEN p_action IN ('CAPTURE_STOPPED', 'PLAYBACK_STOPPED')
      THEN 'operational'
    -- A schema attached to or detached from a device, whatever its verb.
    WHEN p_entity_type = 'device_submodels'
      THEN 'configuration'
    WHEN p_action = 'DELETE'
      THEN 'lifecycle'
    WHEN p_action = 'INSERT'
      THEN 'created'
    -- Archived, quarantined, or a metric deprecated: the flag is true now and was not before.
    WHEN (p_new_data -> 'is_archived') = 'true' AND (p_old_data -> 'is_archived') IS DISTINCT FROM 'true'
      OR (p_new_data -> 'is_quarantined') = 'true' AND (p_old_data -> 'is_quarantined') IS DISTINCT FROM 'true'
      OR (p_new_data -> 'deprecated') = 'true' AND (p_old_data -> 'deprecated') IS DISTINCT FROM 'true'
      THEN 'lifecycle'
    -- A configuration field changed. A missing field and a JSON null are the same value.
    WHEN CASE
           WHEN jsonb_typeof(p_old_data) IN ('object', 'array') AND jsonb_typeof(p_new_data) IN ('object', 'array') THEN
                nullif(p_old_data -> 'schema_id', 'null') IS DISTINCT FROM nullif(p_new_data -> 'schema_id', 'null')
             OR nullif(p_old_data -> 'asset_config', 'null') IS DISTINCT FROM nullif(p_new_data -> 'asset_config', 'null')
             OR nullif(p_old_data -> 'connection_method', 'null') IS DISTINCT FROM nullif(p_new_data -> 'connection_method', 'null')
             OR nullif(p_old_data -> 'grafana_url', 'null') IS DISTINCT FROM nullif(p_new_data -> 'grafana_url', 'null')
             OR nullif(p_old_data -> 'access_url', 'null') IS DISTINCT FROM nullif(p_new_data -> 'access_url', 'null')
           WHEN jsonb_typeof(p_new_data) IN ('object', 'array') THEN
                coalesce((p_new_data -> 'schema_id') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'asset_config') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'connection_method') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'grafana_url') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'access_url') NOT IN ('null', '""'), false)
           WHEN jsonb_typeof(p_old_data) IN ('object', 'array') THEN
                coalesce((p_old_data -> 'schema_id') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'asset_config') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'connection_method') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'grafana_url') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'access_url') NOT IN ('null', '""'), false)
           ELSE false
         END
      THEN 'configuration'
    ELSE 'operational'
  END
$$;

ALTER FUNCTION public.audit_event_class(text, text, text, jsonb, jsonb) OWNER TO postgres;

COMMENT ON FUNCTION public.audit_event_class(text, text, text, jsonb, jsonb) IS
  'Which class an audit_trail row is in: created, operational, configuration, lifecycle or read (0228). '
  'Read is a row that records access and changes nothing, decided before the security lane''s rule, and '
  'an alert''s acknowledgement and its withdrawal are operational in either lane (0232), and an imported vocabulary''s three acts are created, configuration and lifecycle (0306), '
  'and a template the site added or removed is created or lifecycle (0353). '
  'Unpinned on purpose: a SET clause stops the planner inlining it, and the class indexes on audit_trail '
  'are built on it. It reads no table and calls only built-in operators. A change to its rules rebuilds '
  'those indexes in the same file.';

-- The new rules class two actions no row has been written for, so no class index can hold an entry the
-- rules now answer differently, and a site with none rebuilds nothing. The rebuild is the one 0306 makes,
-- each index a statement of its own, in case a row of the new actions exists from a boot between the two
-- files.
SELECT EXISTS (SELECT 1 FROM public.audit_trail
                WHERE action IN ('SITE_TEMPLATE_ADDED', 'SITE_TEMPLATE_REMOVED'))
       AS aber_0353_rebuild_class_indexes
\gset
\if :aber_0353_rebuild_class_indexes
REINDEX INDEX public.idx_audit_trail_class_created;
REINDEX INDEX public.idx_audit_trail_class_operational;
REINDEX INDEX public.idx_audit_trail_class_configuration;
REINDEX INDEX public.idx_audit_trail_class_lifecycle;
REINDEX INDEX public.idx_audit_trail_class_read;
\endif

CREATE OR REPLACE FUNCTION public.audit_trail_action_kinds()
RETURNS TABLE (action text, entity_type text, classes text[])
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT m.action, k.kind, m.classes
    FROM (VALUES
      -- The audit trigger, on every table it is attached to.
      ('INSERT', ARRAY['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'],
                 ARRAY['created']),
      ('INSERT', ARRAY['device_submodels', 'system_settings', 'service_principals', 'broker_accounts'],
                 ARRAY['configuration']),
      ('UPDATE', ARRAY['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'],
                 ARRAY['operational', 'configuration', 'lifecycle']),
      ('UPDATE', ARRAY['device_submodels', 'system_settings'], ARRAY['configuration']),
      ('DELETE', ARRAY['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'],
                 ARRAY['lifecycle']),
      ('DELETE', ARRAY['device_submodels', 'system_settings', 'broker_accounts'], ARRAY['configuration']),
      -- The plant and the model.
      ('SCHEMA_REJECTION', ARRAY['devices'], ARRAY['configuration']),
      ('PROPOSAL_APPLIED', ARRAY['areas', 'cells', 'devices', 'device_nameplate', 'gateways', 'schemas'],
                           ARRAY['operational', 'configuration', 'lifecycle']),
      ('PROPOSAL_EXPIRED', ARRAY['change_proposals'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('EXPORTED', ARRAY['devices'], ARRAY['read']),
      -- Readings exported from History (0279): one row an export, in the one lane for readings.
      ('TELEMETRY_EXPORTED', ARRAY['telemetry'], ARRAY['read']),
      ('FLOW_DEPLOYED', ARRAY['gateways'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('CREDENTIAL_ISSUED', ARRAY['gateways'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('CREDENTIAL_SHOWN', ARRAY['gateways'], ARRAY['read']),
      -- Capture and playback.
      ('CAPTURE_STARTED', ARRAY['capture_jobs'], ARRAY['created']),
      ('CAPTURE_STOPPED', ARRAY['capture_jobs'], ARRAY['operational']),
      ('CAPTURE_RECORDED', ARRAY['captures'], ARRAY['created']),
      ('CAPTURE_UPLOADED', ARRAY['captures'], ARRAY['created']),
      ('CAPTURE_DOWNLOAD_ISSUED', ARRAY['captures'], ARRAY['read']),
      ('CAPTURE_DELETED', ARRAY['captures'], ARRAY['lifecycle']),
      ('PLAYBACK_STARTED', ARRAY['playback_jobs'], ARRAY['created']),
      ('PLAYBACK_STOPPED', ARRAY['playback_jobs'], ARRAY['operational']),
      -- People and access, in the person's lane.
      ('PERSON_ADDED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ROLE_GRANTED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ROLE_REVOKED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ACCESS_REMOVED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ACCESS_RESTORED', ARRAY['user_roles'], ARRAY['configuration']),
      ('PASSWORD_SET', ARRAY['user_roles'], ARRAY['configuration']),
      ('DISPLAY_NAME_CHANGED', ARRAY['user_roles'], ARRAY['configuration']),
      ('EMAIL_CHANGED', ARRAY['user_roles'], ARRAY['configuration']),
      ('SESSIONS_ENDED', ARRAY['user_roles'], ARRAY['configuration']),
      ('MFA_RESET', ARRAY['user_roles'], ARRAY['configuration']),
      ('APP_APPROVED', ARRAY['user_roles'], ARRAY['configuration']),
      ('APP_APPROVAL_REVOKED', ARRAY['user_roles'], ARRAY['configuration']),
      -- Apps, in the app's lane.
      ('APP_REGISTERED', ARRAY['oauth_clients'], ARRAY['configuration']),
      ('APP_REMOVED', ARRAY['oauth_clients'], ARRAY['configuration']),
      ('APP_RESTORED', ARRAY['oauth_clients'], ARRAY['configuration']),
      -- Machine identities and credentials.
      ('PRINCIPAL_REVOKED', ARRAY['service_principals'], ARRAY['configuration']),
      ('PRINCIPAL_REINSTATED', ARRAY['service_principals'], ARRAY['configuration']),
      ('PRINCIPAL_DESCRIBED', ARRAY['service_principals'], ARRAY['configuration']),
      ('TOKEN_MINTED', ARRAY['service_principals'], ARRAY['configuration']),
      ('TOKEN_REVOKED', ARRAY['service_principals'], ARRAY['configuration']),
      -- Backups: the request, then the backup it took.
      ('BACKUP_REQUESTED', ARRAY['backup_jobs'], ARRAY['configuration']),
      ('BACKUP_CANCELLED', ARRAY['backup_jobs'], ARRAY['configuration']),
      ('BACKUP_FAILED', ARRAY['backup_jobs'], ARRAY['configuration']),
      ('BACKUP_TAKEN', ARRAY['backups'], ARRAY['configuration']),
      ('BACKUP_RELEASED', ARRAY['backups'], ARRAY['configuration']),
      ('BACKUP_PRUNED', ARRAY['backups'], ARRAY['configuration']),
      -- The System page.
      ('SERVICE_LOGS_READ', ARRAY['service_logs'], ARRAY['read']),
      -- Alerts, in the alert's lane, or a machine identity's alert in the identity's.
      ('ALERT_ACKNOWLEDGED', ARRAY['platform_alerts', 'service_principals'], ARRAY['operational']),
      ('ALERT_ACKNOWLEDGEMENT_WITHDRAWN', ARRAY['platform_alerts', 'service_principals'], ARRAY['operational']),
      -- A suppression window's acts, in its subject's lane. Named acts on an asset row, so the
      -- snapshots decide the class.
      ('SUPPRESSION_WINDOW_SCHEDULED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('SUPPRESSION_WINDOW_CHANGED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('SUPPRESSION_WINDOW_ENDED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('SUPPRESSION_WINDOW_CANCELLED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      -- An automation's acts, in its own lane (0232 files the lane and the classes). Each is one row
      -- per automation, naming who did it.
      ('AUTOMATION_CREATED', ARRAY['automations'], ARRAY['created']),
      ('AUTOMATION_CHANGED', ARRAY['automations'], ARRAY['configuration']),
      ('AUTOMATION_ENABLED', ARRAY['automations'], ARRAY['operational']),
      ('AUTOMATION_DISABLED', ARRAY['automations'], ARRAY['operational']),
      ('AUTOMATION_DELETED', ARRAY['automations'], ARRAY['lifecycle']),
      -- The webhook's signing key, issued or rotated, in the webhook's lane.
      ('SIGNING_KEY_ISSUED', ARRAY['notification_channels'], ARRAY['configuration']),
      -- A site's imported vocabulary, in its own lane (0306): imported, removed, and shared or not.
      ('SITE_VOCABULARY_IMPORTED', ARRAY['site_vocabularies'], ARRAY['created']),
      ('SITE_VOCABULARY_REMOVED', ARRAY['site_vocabularies'], ARRAY['lifecycle']),
      ('SITE_VOCABULARY_SHARING_CHANGED', ARRAY['site_vocabularies'], ARRAY['configuration']),
      -- A template the site added, in its own lane (0353): added and removed.
      ('SITE_TEMPLATE_ADDED', ARRAY['site_templates'], ARRAY['created']),
      ('SITE_TEMPLATE_REMOVED', ARRAY['site_templates'], ARRAY['lifecycle'])
    ) AS m(action, kinds, classes)
   CROSS JOIN LATERAL unnest(m.kinds) AS k(kind)
$$;

ALTER FUNCTION public.audit_trail_action_kinds() OWNER TO postgres;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- Structure, and what the pure classifiers answer. Nothing is planted and no site's rows are read.
DO $check$
DECLARE
  v_tbl  text;
  v_fn   text;
  v_def  text;
  v_role text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['public.site_templates', 'public.site_template_elements'] LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = v_tbl::regclass) THEN
      RAISE EXCEPTION '0353: % has no row security', v_tbl;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = v_tbl::regclass AND p.polcmd = 'r') THEN
      RAISE EXCEPTION '0353: % has no read policy', v_tbl;
    END IF;
  END LOOP;
  FOREACH v_tbl IN ARRAY ARRAY['public.site_templates', 'public.site_template_elements', 'public.template_elements'] LOOP
    IF has_table_privilege('anon', v_tbl, 'SELECT')
       OR has_table_privilege('authenticated', v_tbl, 'INSERT')
       OR has_table_privilege('authenticated', v_tbl, 'UPDATE')
       OR has_table_privilege('authenticated', v_tbl, 'DELETE')
       OR has_table_privilege('authenticated', v_tbl, 'TRUNCATE') THEN
      RAISE EXCEPTION '0353: % is readable by anon or writable by authenticated', v_tbl;
    END IF;
    IF NOT has_table_privilege('authenticated', v_tbl, 'SELECT') THEN
      RAISE EXCEPTION '0353: authenticated cannot read %', v_tbl;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.template_elements'::regclass
                  AND 'security_invoker=true' = ANY (c.reloptions)) THEN
    RAISE EXCEPTION '0353: template_elements does not run as its reader';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'site_template_elements_template_id_fkey' AND confdeltype = 'c') THEN
    RAISE EXCEPTION '0353: site_template_elements does not go with its template';
  END IF;

  FOREACH v_fn IN ARRAY ARRAY['public.add_site_template(jsonb, jsonb)', 'public.remove_site_template(uuid)'] LOOP
    SELECT p.prosrc INTO v_def FROM pg_proc p
     WHERE p.oid = v_fn::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=public'];
    IF v_def IS NULL OR position('public.has_role(ARRAY[''Administrator''])' IN v_def) = 0
       OR position('PERFORM public.require_mfa();' IN v_def) = 0 THEN
      RAISE EXCEPTION '0353: % is not SECURITY DEFINER and pinned, or does not ask for an Administrator and the second factor', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'service_role'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0353: % may execute %', v_role, v_fn;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0353: authenticated may not execute %; the dashboard calls it', v_fn;
    END IF;
  END LOOP;

  -- The rule for a schema reads every template, and stays the owner's.
  FOREACH v_fn IN ARRAY ARRAY['public.schema_template_elements(text, jsonb)', 'public.template_required_paths(text)',
                              'public.schema_template_problems(text, text, jsonb)', 'public.device_schemas_parse(jsonb)'] LOOP
    SELECT p.prosrc INTO v_def FROM pg_proc p
     WHERE p.oid = v_fn::regprocedure AND NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'];
    IF v_def IS NULL OR position('public.template_elements' IN v_def) = 0
       OR position('public.idta_template_elements' IN v_def) > 0 THEN
      RAISE EXCEPTION '0353: % does not read every template Aber holds, or lost its pin', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0353: a browser-facing role may execute %', v_fn;
    END IF;
  END LOOP;

  -- The new acts, in the asset lane and their classes, and each map row once.
  IF public.audit_domain_for('site_templates', 'SITE_TEMPLATE_ADDED') <> 'asset' THEN
    RAISE EXCEPTION '0353: audit_domain_for() files site_templates in the % lane; it must be asset',
      public.audit_domain_for('site_templates', 'SITE_TEMPLATE_ADDED');
  END IF;
  IF public.audit_event_class('SITE_TEMPLATE_ADDED', 'site_templates', 'asset', NULL, '{"name": "x"}') <> 'created'
     OR public.audit_event_class('SITE_TEMPLATE_REMOVED', 'site_templates', 'asset', '{"name": "x"}', NULL) <> 'lifecycle' THEN
    RAISE EXCEPTION '0353: audit_event_class() does not class an added template as created and a removed one as lifecycle';
  END IF;
  FOREACH v_def IN ARRAY ARRAY['SITE_TEMPLATE_ADDED', 'SITE_TEMPLATE_REMOVED'] LOOP
    IF (SELECT count(*) FROM public.audit_trail_action_kinds() m
         WHERE m.action = v_def AND m.entity_type = 'site_templates') <> 1 THEN
      RAISE EXCEPTION '0353: audit_trail_action_kinds() does not list % on site_templates once', v_def;
    END IF;
  END LOOP;
  -- The arms of the files before are carried over.
  IF public.audit_domain_for('site_vocabularies', 'SITE_VOCABULARY_IMPORTED') <> 'asset'
     OR public.audit_domain_for('metric_semantic_ids', 'INSERT') <> 'asset'
     OR public.audit_domain_for('automations', 'AUTOMATION_CREATED') <> 'asset'
     OR public.audit_domain_for('telemetry', 'TELEMETRY_EXPORTED') <> 'asset'
     OR public.audit_domain_for('user_roles', 'ROLE_GRANTED') <> 'security'
     OR public.audit_domain_for('notification_channels', 'SIGNING_KEY_ISSUED') <> 'security' THEN
    RAISE EXCEPTION '0353: audit_domain_for() files a kind of an earlier file in another lane';
  END IF;
  FOR v_def IN SELECT unnest(ARRAY['SITE_VOCABULARY_SHARING_CHANGED', 'SIGNING_KEY_ISSUED', 'AUTOMATION_DELETED',
                                   'TELEMETRY_EXPORTED', 'SUPPRESSION_WINDOW_CANCELLED', 'ALERT_ACKNOWLEDGEMENT_WITHDRAWN',
                                   'CAPTURE_DELETED', 'SERVICE_LOGS_READ', 'BACKUP_PRUNED', 'PROPOSAL_EXPIRED']) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.audit_trail_action_kinds() m WHERE m.action = v_def) THEN
      RAISE EXCEPTION '0353: audit_trail_action_kinds() lost %', v_def;
    END IF;
  END LOOP;
  IF public.audit_event_class('SITE_VOCABULARY_REMOVED', 'site_vocabularies', 'asset', '{"name": "x"}', NULL) <> 'lifecycle'
     OR public.audit_event_class('TELEMETRY_EXPORTED', 'telemetry', 'asset', NULL, '{"name": "Readings"}') <> 'read'
     OR public.audit_event_class('AUTOMATION_DELETED', 'automations', 'asset', '{"alias": "x"}', NULL) <> 'lifecycle'
     OR public.audit_event_class('ALERT_ACKNOWLEDGED', 'service_principals', 'security', NULL, NULL) <> 'operational' THEN
    RAISE EXCEPTION '0353: audit_event_class() lost a rule of an earlier file';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
