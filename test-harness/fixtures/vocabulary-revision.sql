-- >>> RELEASE opcua 1
INSERT INTO public.opcua_vocabulary VALUES ('Alpha', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9001', 'The first point.', 'Double', 'MILLIMETER', 'nsu=http://example.com/aber/fixture/0370/;i=9001')
ON CONFLICT (companion_spec, name) DO UPDATE SET
  node_id     = EXCLUDED.node_id,
  description = EXCLUDED.description,
  datatype    = EXCLUDED.datatype,
  unit        = EXCLUDED.unit,
  semantic_id = EXCLUDED.semantic_id;
INSERT INTO public.opcua_vocabulary VALUES ('Beta', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9002', 'The second point.', 'String', NULL, 'nsu=http://example.com/aber/fixture/0370/;i=9002')
ON CONFLICT (companion_spec, name) DO UPDATE SET
  node_id     = EXCLUDED.node_id,
  description = EXCLUDED.description,
  datatype    = EXCLUDED.datatype,
  unit        = EXCLUDED.unit,
  semantic_id = EXCLUDED.semantic_id;
INSERT INTO public.opcua_vocabulary VALUES ('Gamma', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9003', 'The third point.', 'Boolean', NULL, 'nsu=http://example.com/aber/fixture/0370/;i=9003')
ON CONFLICT (companion_spec, name) DO UPDATE SET
  node_id     = EXCLUDED.node_id,
  description = EXCLUDED.description,
  datatype    = EXCLUDED.datatype,
  unit        = EXCLUDED.unit,
  semantic_id = EXCLUDED.semantic_id;
-- >>> RELEASE opcua 2
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Alpha', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9001', 'The first point, measured along the axis.', 'Double', 'MILLIMETER', 'nsu=http://example.com/aber/fixture/0370/;i=9001', 2)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Gamma', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9003', 'The third point.', 'Boolean', NULL, 'nsu=http://example.com/aber/fixture/0370/;i=9003', 2)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Delta', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9004', 'The fourth point.', 'Int32', 'COUNT', 'nsu=http://example.com/aber/fixture/0370/;i=9004', 2)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
DELETE FROM public.opcua_vocabulary
 WHERE companion_spec = 'OPC 99999 Fixture' AND seed_release < 2;
-- >>> RELEASE opcua 3
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Alpha', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9001', 'The first point, measured along the axis.', 'Double', 'MILLIMETER', 'nsu=http://example.com/aber/fixture/0370/;i=9001', 3)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Gamma', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9003', 'The third point.', 'Boolean', NULL, 'nsu=http://example.com/aber/fixture/0370/;i=9003', 3)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Delta', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9004', 'The fourth point.', 'Int32', 'COUNT', 'nsu=http://example.com/aber/fixture/0370/;i=9004', 3)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Epsilon', 'OPC 99999 Fixture', 'nsu=http://example.com/aber/fixture/0370/;i=9005', 'The fifth point.', 'String', NULL, 'nsu=http://example.com/aber/fixture/0370/;i=9005', 3)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
DELETE FROM public.opcua_vocabulary
 WHERE companion_spec = 'OPC 99999 Fixture' AND seed_release < 3;
-- >>> RELEASE machinery 2
INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release) VALUES ('Manufacturer', 'OPC 40001 Machinery', 'nsu=http://opcfoundation.org/UA/Machinery/;i=6001', 'Name of the machine manufacturer, as a fixture of a later release says it.', 'LocalizedText', NULL, 'nsu=http://opcfoundation.org/UA/Machinery/;i=6001', 2)
ON CONFLICT (companion_spec, name) DO UPDATE SET node_id = EXCLUDED.node_id, description = EXCLUDED.description, datatype = EXCLUDED.datatype, unit = EXCLUDED.unit, semantic_id = EXCLUDED.semantic_id, seed_release = EXCLUDED.seed_release
 WHERE (opcua_vocabulary.node_id, opcua_vocabulary.description, opcua_vocabulary.datatype, opcua_vocabulary.unit, opcua_vocabulary.semantic_id, opcua_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.node_id, EXCLUDED.description, EXCLUDED.datatype, EXCLUDED.unit, EXCLUDED.semantic_id, EXCLUDED.seed_release);
DELETE FROM public.opcua_vocabulary
 WHERE companion_spec = 'OPC 40001 Machinery' AND seed_release < 2;
-- >>> RELEASE mtconnect 2
INSERT INTO public.mtconnect_vocabulary (kind, name, category, semantic_id, description, seed_release) VALUES ('DATA_ITEM_TYPE', 'POSITION', 'SAMPLE', 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/POSITION', 'A point along an axis, as a fixture of a later release says it.', 2)
ON CONFLICT (kind, name) DO UPDATE SET category = EXCLUDED.category, description = EXCLUDED.description, seed_release = EXCLUDED.seed_release
 WHERE (mtconnect_vocabulary.category, mtconnect_vocabulary.description, mtconnect_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.category, EXCLUDED.description, EXCLUDED.seed_release);
INSERT INTO public.mtconnect_vocabulary (kind, name, category, semantic_id, description, seed_release) VALUES ('UNIT', 'MILLIMETER', NULL, 'https://aber.local/semantics/mtconnect/v2.0/Unit/MILLIMETER', NULL, 2)
ON CONFLICT (kind, name) DO UPDATE SET category = EXCLUDED.category, description = EXCLUDED.description, seed_release = EXCLUDED.seed_release
 WHERE (mtconnect_vocabulary.category, mtconnect_vocabulary.description, mtconnect_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.category, EXCLUDED.description, EXCLUDED.seed_release);
DELETE FROM public.mtconnect_vocabulary
 WHERE seed_release < 2;
-- >>> RELEASE mtconnect 3
INSERT INTO public.mtconnect_vocabulary (kind, name, category, semantic_id, description, seed_release) VALUES ('DATA_ITEM_TYPE', 'POSITION', 'SAMPLE', 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/POSITION', 'A point along an axis, as a fixture of a later release says it.', 3)
ON CONFLICT (kind, name) DO UPDATE SET category = EXCLUDED.category, description = EXCLUDED.description, seed_release = EXCLUDED.seed_release
 WHERE (mtconnect_vocabulary.category, mtconnect_vocabulary.description, mtconnect_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.category, EXCLUDED.description, EXCLUDED.seed_release);
INSERT INTO public.mtconnect_vocabulary (kind, name, category, semantic_id, description, seed_release) VALUES ('UNIT', 'MILLIMETER', NULL, 'https://aber.local/semantics/mtconnect/v2.0/Unit/MILLIMETER', NULL, 3)
ON CONFLICT (kind, name) DO UPDATE SET category = EXCLUDED.category, description = EXCLUDED.description, seed_release = EXCLUDED.seed_release
 WHERE (mtconnect_vocabulary.category, mtconnect_vocabulary.description, mtconnect_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.category, EXCLUDED.description, EXCLUDED.seed_release);
INSERT INTO public.mtconnect_vocabulary (kind, name, category, semantic_id, description, seed_release) VALUES ('DATA_ITEM_TYPE', 'FIXTURE_LEVEL', 'SAMPLE', 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/FIXTURE_LEVEL', 'A made-up type release 3 adds.', 3)
ON CONFLICT (kind, name) DO UPDATE SET category = EXCLUDED.category, description = EXCLUDED.description, seed_release = EXCLUDED.seed_release
 WHERE (mtconnect_vocabulary.category, mtconnect_vocabulary.description, mtconnect_vocabulary.seed_release) IS DISTINCT FROM (EXCLUDED.category, EXCLUDED.description, EXCLUDED.seed_release);
DELETE FROM public.mtconnect_vocabulary
 WHERE seed_release < 3;
