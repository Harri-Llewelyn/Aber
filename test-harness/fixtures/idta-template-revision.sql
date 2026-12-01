-- >>> RELEASE 1.0.0
INSERT INTO public.idta_template_elements (template_id, template_name, template_number, template_version, path, parent_path, ordinal, id_short, model_type, value_type, semantic_id, semantic_id_type, supplemental_semantic_ids, cardinality, definition, example_value)
SELECT 'https://example.com/aber/fixture/0354/Template', 'Fixture Template', 'FIXTURE 0354', '1.0.0',
       e.path::text, e.parent_path::text, e.ordinal::integer, e.id_short::text, e.model_type::text, e.value_type::text, e.semantic_id::text, e.semantic_id_type::text, e.supplemental_semantic_ids, e.cardinality::text, e.definition::text, e.example_value::text
  FROM (VALUES
('Name', NULL, 1, 'Name', 'Property', 'xs:string', 'urn:aber:fixture:0354:Name', 'IRI', ARRAY[]::text[], 'One', 'The name.', NULL),
('Serial', NULL, 2, 'Serial', 'Property', 'xs:string', 'urn:aber:fixture:0354:Serial', 'IRI', ARRAY[]::text[], 'ZeroToOne', NULL, NULL),
('Address', NULL, 3, 'Address', 'SubmodelElementCollection', NULL, 'urn:aber:fixture:0354:Address', 'IRI', ARRAY[]::text[], 'One', NULL, NULL),
('Address.Street', 'Address', 4, 'Street', 'Property', 'xs:string', 'urn:aber:fixture:0354:Street', 'IRI', ARRAY[]::text[], 'One', NULL, NULL)
  ) AS e (path, parent_path, ordinal, id_short, model_type, value_type, semantic_id, semantic_id_type, supplemental_semantic_ids, cardinality, definition, example_value)
ON CONFLICT (template_id, path) DO UPDATE SET
  template_name = EXCLUDED.template_name,
  template_number = EXCLUDED.template_number,
  template_version = EXCLUDED.template_version,
  parent_path = EXCLUDED.parent_path,
  ordinal = EXCLUDED.ordinal,
  id_short = EXCLUDED.id_short,
  model_type = EXCLUDED.model_type,
  value_type = EXCLUDED.value_type,
  semantic_id = EXCLUDED.semantic_id,
  semantic_id_type = EXCLUDED.semantic_id_type,
  supplemental_semantic_ids = EXCLUDED.supplemental_semantic_ids,
  cardinality = EXCLUDED.cardinality,
  definition = EXCLUDED.definition,
  example_value = EXCLUDED.example_value
 WHERE (idta_template_elements.template_name, idta_template_elements.template_number, idta_template_elements.template_version, idta_template_elements.parent_path, idta_template_elements.ordinal, idta_template_elements.id_short, idta_template_elements.model_type, idta_template_elements.value_type, idta_template_elements.semantic_id, idta_template_elements.semantic_id_type, idta_template_elements.supplemental_semantic_ids, idta_template_elements.cardinality, idta_template_elements.definition, idta_template_elements.example_value)
       IS DISTINCT FROM (EXCLUDED.template_name, EXCLUDED.template_number, EXCLUDED.template_version, EXCLUDED.parent_path, EXCLUDED.ordinal, EXCLUDED.id_short, EXCLUDED.model_type, EXCLUDED.value_type, EXCLUDED.semantic_id, EXCLUDED.semantic_id_type, EXCLUDED.supplemental_semantic_ids, EXCLUDED.cardinality, EXCLUDED.definition, EXCLUDED.example_value);
-- >>> RELEASE 1.0.1
INSERT INTO public.idta_template_elements (template_id, template_name, template_number, template_version, path, parent_path, ordinal, id_short, model_type, value_type, semantic_id, semantic_id_type, supplemental_semantic_ids, cardinality, definition, example_value)
SELECT 'https://example.com/aber/fixture/0354/Template', 'Fixture Template', 'FIXTURE 0354', '1.0.1',
       e.path::text, e.parent_path::text, e.ordinal::integer, e.id_short::text, e.model_type::text, e.value_type::text, e.semantic_id::text, e.semantic_id_type::text, e.supplemental_semantic_ids, e.cardinality::text, e.definition::text, e.example_value::text
  FROM (VALUES
('Name', NULL, 1, 'Name', 'Property', 'xs:string', 'urn:aber:fixture:0354:Name', 'IRI', ARRAY[]::text[], 'One', 'The name the maker gives it.', NULL),
('Address', NULL, 2, 'Address', 'SubmodelElementCollection', NULL, 'urn:aber:fixture:0354:Address', 'IRI', ARRAY[]::text[], 'One', NULL, NULL),
('Address.Street', 'Address', 3, 'Street', 'Property', 'xs:string', 'urn:aber:fixture:0354:Street', 'IRI', ARRAY[]::text[], 'One', NULL, NULL),
('Label', NULL, 4, 'Label', 'MultiLanguageProperty', NULL, 'urn:aber:fixture:0354:Label', 'IRI', ARRAY[]::text[], 'One', NULL, NULL)
  ) AS e (path, parent_path, ordinal, id_short, model_type, value_type, semantic_id, semantic_id_type, supplemental_semantic_ids, cardinality, definition, example_value)
ON CONFLICT (template_id, path) DO UPDATE SET
  template_name = EXCLUDED.template_name,
  template_number = EXCLUDED.template_number,
  template_version = EXCLUDED.template_version,
  parent_path = EXCLUDED.parent_path,
  ordinal = EXCLUDED.ordinal,
  id_short = EXCLUDED.id_short,
  model_type = EXCLUDED.model_type,
  value_type = EXCLUDED.value_type,
  semantic_id = EXCLUDED.semantic_id,
  semantic_id_type = EXCLUDED.semantic_id_type,
  supplemental_semantic_ids = EXCLUDED.supplemental_semantic_ids,
  cardinality = EXCLUDED.cardinality,
  definition = EXCLUDED.definition,
  example_value = EXCLUDED.example_value
 WHERE (idta_template_elements.template_name, idta_template_elements.template_number, idta_template_elements.template_version, idta_template_elements.parent_path, idta_template_elements.ordinal, idta_template_elements.id_short, idta_template_elements.model_type, idta_template_elements.value_type, idta_template_elements.semantic_id, idta_template_elements.semantic_id_type, idta_template_elements.supplemental_semantic_ids, idta_template_elements.cardinality, idta_template_elements.definition, idta_template_elements.example_value)
       IS DISTINCT FROM (EXCLUDED.template_name, EXCLUDED.template_number, EXCLUDED.template_version, EXCLUDED.parent_path, EXCLUDED.ordinal, EXCLUDED.id_short, EXCLUDED.model_type, EXCLUDED.value_type, EXCLUDED.semantic_id, EXCLUDED.semantic_id_type, EXCLUDED.supplemental_semantic_ids, EXCLUDED.cardinality, EXCLUDED.definition, EXCLUDED.example_value);
DELETE FROM public.idta_template_elements
 WHERE template_id = 'https://example.com/aber/fixture/0354/Template'
   AND public.idta_template_release(template_version) < public.idta_template_release('1.0.1');
-- >>> RELEASE 1.0.2
INSERT INTO public.idta_template_elements (template_id, template_name, template_number, template_version, path, parent_path, ordinal, id_short, model_type, value_type, semantic_id, semantic_id_type, supplemental_semantic_ids, cardinality, definition, example_value)
SELECT 'https://example.com/aber/fixture/0354/Template', 'Fixture Template', 'FIXTURE 0354', '1.0.2',
       e.path::text, e.parent_path::text, e.ordinal::integer, e.id_short::text, e.model_type::text, e.value_type::text, e.semantic_id::text, e.semantic_id_type::text, e.supplemental_semantic_ids, e.cardinality::text, e.definition::text, e.example_value::text
  FROM (VALUES
('Name', NULL, 1, 'Name', 'Property', 'xs:string', 'urn:aber:fixture:0354:Name', 'IRI', ARRAY[]::text[], 'One', 'The name the maker gives it.', NULL),
('Address', NULL, 2, 'Address', 'SubmodelElementCollection', NULL, 'urn:aber:fixture:0354:Address', 'IRI', ARRAY[]::text[], 'One', NULL, NULL),
('Address.Street', 'Address', 3, 'Street', 'Property', 'xs:string', 'urn:aber:fixture:0354:Street', 'IRI', ARRAY[]::text[], 'One', NULL, NULL),
('Label', NULL, 4, 'Label', 'MultiLanguageProperty', NULL, 'urn:aber:fixture:0354:Label', 'IRI', ARRAY[]::text[], 'One', NULL, NULL),
('Note', NULL, 5, 'Note', 'Property', 'xs:string', 'urn:aber:fixture:0354:Note', 'IRI', ARRAY[]::text[], 'ZeroToOne', NULL, NULL)
  ) AS e (path, parent_path, ordinal, id_short, model_type, value_type, semantic_id, semantic_id_type, supplemental_semantic_ids, cardinality, definition, example_value)
ON CONFLICT (template_id, path) DO UPDATE SET
  template_name = EXCLUDED.template_name,
  template_number = EXCLUDED.template_number,
  template_version = EXCLUDED.template_version,
  parent_path = EXCLUDED.parent_path,
  ordinal = EXCLUDED.ordinal,
  id_short = EXCLUDED.id_short,
  model_type = EXCLUDED.model_type,
  value_type = EXCLUDED.value_type,
  semantic_id = EXCLUDED.semantic_id,
  semantic_id_type = EXCLUDED.semantic_id_type,
  supplemental_semantic_ids = EXCLUDED.supplemental_semantic_ids,
  cardinality = EXCLUDED.cardinality,
  definition = EXCLUDED.definition,
  example_value = EXCLUDED.example_value
 WHERE (idta_template_elements.template_name, idta_template_elements.template_number, idta_template_elements.template_version, idta_template_elements.parent_path, idta_template_elements.ordinal, idta_template_elements.id_short, idta_template_elements.model_type, idta_template_elements.value_type, idta_template_elements.semantic_id, idta_template_elements.semantic_id_type, idta_template_elements.supplemental_semantic_ids, idta_template_elements.cardinality, idta_template_elements.definition, idta_template_elements.example_value)
       IS DISTINCT FROM (EXCLUDED.template_name, EXCLUDED.template_number, EXCLUDED.template_version, EXCLUDED.parent_path, EXCLUDED.ordinal, EXCLUDED.id_short, EXCLUDED.model_type, EXCLUDED.value_type, EXCLUDED.semantic_id, EXCLUDED.semantic_id_type, EXCLUDED.supplemental_semantic_ids, EXCLUDED.cardinality, EXCLUDED.definition, EXCLUDED.example_value);
DELETE FROM public.idta_template_elements
 WHERE template_id = 'https://example.com/aber/fixture/0354/Template'
   AND public.idta_template_release(template_version) < public.idta_template_release('1.0.2');
