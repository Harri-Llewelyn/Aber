import { compare, lastDefinition, need, problems, read, SCHEMA } from './lib.mjs';

// 71. The automations vocabulary, one set of patterns, names, limits and types in four places (0255,
// 0256, 0360): the JSON Schema the dashboard serves, automations_parse()'s constants, the types each
// migration registers and their parse functions, and the CHECKs on the tables. A pattern the schema
// accepts and the database refuses is an editor that offers a file the database turns back; the
// reverse is one that refuses what the database would apply. The guard suites hold the two over
// fixtures; this holds the words, numbers and keys no fixture reaches, for every type there is.
export default function check() {
  const schema = JSON.parse(read('frontend/public/json-schema/automations.schema.json'));
  const parse = lastDefinition('CREATE OR REPLACE FUNCTION public.automations_parse(', '$$;', 'automations_parse()');
  const key = need(SCHEMA, /CONSTRAINT automations_key_format CHECK \(\(key ~ '([^']+)'::text\)\)/, 'automations_key_format in the migrations');
  const hold = need(SCHEMA, /CONSTRAINT automation_triggers_hold_valid CHECK \(\(\(hold_seconds >= 0\) AND \(hold_seconds <= (\d+)\)\)\)/,
    'automation_triggers_hold_valid in the migrations');
  const severity = need(SCHEMA, /CONSTRAINT automation_actions_alert_shape\s+CHECK \(\(\(kind <> 'alert'::text\) OR \(severity = ANY \(ARRAY\[([^\]]*)\]\)\)\)\)/,
    'automation_actions_alert_shape in the migrations');
  const platform = need(SCHEMA, /ADD CONSTRAINT platform_alerts_severity_valid CHECK \(\(severity = ANY \(ARRAY\[([^\]]*)\]\)\)\)/,
    'platform_alerts_severity_valid in the migrations');
  const constant = (name) => parse && need(parse.body.split('\n').find((line) => line.trim().startsWith(`${name} `)) ?? '',
    /CONSTANT (?:text|integer) := '?([^';]+)'?;/, `${name} in automations_parse() (${parse.file})`);
  const words = (list) => [...list.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).join(', ');
  const { automation, deviceId } = schema.$defs;
  const id = constant('c_id');
  const forPattern = constant('c_for');
  const uuid = constant('c_uuid');
  const limits = ['c_max_automations', 'c_max_triggers', 'c_max_devices'].map(constant);

  // The types: each migration that adds one registers it, and a later registration of a name wins, as
  // a replay leaves it. Each list's oneOf names a definition for each, titled with its name.
  const registered = new Map();
  for (const m of SCHEMA.matchAll(/register_automation_type\('([a-z_]+)', '([a-z]+)',\s*p_keys => ARRAY\[([^\]]*)\],\s*p_parse => '([a-z0-9_]+)'/g)) {
    registered.set(m[1], { list: m[2], keys: [...m[3].matchAll(/'([a-z_]+)'/g)].map((k) => k[1]), parse: m[4] });
  }
  if (registered.size === 0) problems.push('could not find a register_automation_type() call in the migrations — the file\'s shape changed, so this check is no longer checking anything');
  const definitions = new Map();
  for (const list of ['triggers', 'conditions', 'actions']) {
    for (const branch of automation.properties[list].items?.oneOf ?? []) {
      const name = branch.$ref?.split('/').pop();
      const def = schema.$defs[name];
      if (!def) problems.push(`automationsVocabulary: ${list}'s oneOf names ${branch.$ref}, which the schema does not define`);
      else definitions.set(def.title, { list, def, name });
    }
  }
  compare('automationsVocabulary', "the types the migrations register and the definitions the schema's lists name",
    [...definitions.keys()].sort().join(', '), [...registered.keys()].sort().join(', '));
  for (const [type, { list, keys, parse: fn }] of registered) {
    const found = definitions.get(type);
    if (!found) continue;
    compare('automationsVocabulary', `the list ${type} is in, in its registration and in the schema`, found.list, list);
    compare('automationsVocabulary', `the keys ${type} takes, in its registration and in its definition ${found.name}`,
      Object.keys(found.def.properties).sort().join(', '), [...keys].sort().join(', '));
    compare('automationsVocabulary', `the const of ${type}'s type key ${keys[0]} in ${found.name}`, found.def.properties[keys[0]]?.const, type);
    if (!lastDefinition(`CREATE OR REPLACE FUNCTION public.${fn}(`, '$$;', `${type}'s parse function ${fn}()`)) continue;
    // A device list a type takes is as long as the core lets one be.
    if (limits[2] && found.def.properties.device) {
      compare('automationsVocabulary', `the most devices in one ${type} ${list.replace(/s$/, '')}, in ${found.name} and in automations_parse()`,
        found.def.properties.device.oneOf?.[1]?.maxItems, limits[2][1]);
    }
    if (forPattern && found.def.properties.for && list === 'triggers') {
      compare('automationsVocabulary', `the pattern of for in ${found.name} and in automations_parse() (${parse.file})`,
        found.def.properties.for.pattern, forPattern[1]);
    }
  }

  if (id && key) {
    compare('automationsVocabulary', `the id pattern in the schema and in automations_parse() (${parse.file})`,
      automation.properties.id.pattern, id[1]);
    compare('automationsVocabulary', 'the id pattern in the schema and in the table CHECK',
      automation.properties.id.pattern, key[1]);
  }
  if (forPattern && hold) {
    // Three digits of an hour at most, and the table holds that many seconds.
    const digits = Number(forPattern[1].match(/\{0,(\d)\}/)?.[1]) + 1;
    compare('automationsVocabulary', 'the longest hold in hours the for pattern allows and the table CHECK holds',
      10 ** digits - 1, Number(hold[1]) / 3600);
  }
  if (uuid) {
    compare('automationsVocabulary', 'the device id pattern in the schema and in automations_parse()', deviceId.pattern, uuid[1]);
  }
  if (limits.every(Boolean)) {
    compare('automationsVocabulary', 'the most automations in a file and triggers in an automation, in the schema and in automations_parse()',
      [schema.maxItems, automation.properties.triggers.maxItems].join(', '), limits.slice(0, 2).map((m) => m[1]).join(', '));
  }
  const alert = registered.get('alert');
  const alertDef = definitions.get('alert')?.def;
  if (severity && platform && alertDef) {
    compare('automationsVocabulary', 'the severities of the schema and the actions table',
      alertDef.properties.severity.enum.join(', '), words(severity[1]));
    compare('automationsVocabulary', 'the severities of the actions table and platform_alerts', words(severity[1]), words(platform[1]));
  }
  if (alert && alertDef) {
    const run = lastDefinition(`CREATE OR REPLACE FUNCTION public.${alert.parse}(`, '$$;', `the alert action's parse function ${alert.parse}()`);
    const listed = run && need(run.body, /= ANY \(ARRAY\[([^\]]*)\]\)/, `the severities ${alert.parse}() admits (${run.file})`);
    if (listed) {
      compare('automationsVocabulary', `the severities ${alert.parse}() admits (${run.file}) and the schema`,
        words(listed[1]), alertDef.properties.severity.enum.join(', '));
    }
  }
  if (parse) {
    // The keys an automation itself takes; each item's are its type's, above. `use_blueprint` is
    // taken before the parse: expand_automation_blueprints() makes it the rows the parse reads (0376).
    const admitted = need(parse.body, /NOT v_key = ANY \(ARRAY\[([^\]]*)\]\)/, `the keys automations_parse() admits on an automation (${parse.file})`);
    const expand = lastDefinition('CREATE OR REPLACE FUNCTION public.expand_automation_blueprints(', '$$;', 'expand_automation_blueprints()');
    const expanded = expand && need(expand.body, /NOT v_auto \? '(use_blueprint)'/, `the key expand_automation_blueprints() takes (${expand.file})`);
    if (admitted && expanded) {
      compare('automationsVocabulary', `the keys automations_parse() admits on an automation (${parse.file}), with the one expand_automation_blueprints() takes (${expand.file}), and the schema's properties`,
        [...[...admitted[1].matchAll(/'([a-z]+)'/g)].map((k) => k[1]), expanded[1]].sort().join(', '),
        Object.keys(automation.properties).sort().join(', '));
    }
  }
}
