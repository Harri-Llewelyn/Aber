import { compare, ok, problems, read, SCHEMA } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 239. A blueprint's input fits a field by the field's own definition (0376). The JSON Schema
// defines each key of each type; the database cannot read it, so each type's row says which of its
// keys an input may fill and with which selector (automation_types.selectors, written by
// describe_automation_type_selectors() in the migration that registers or describes the type). This
// holds the two to one rule, read from the schema: a key marked `"x-completes": "metric"`, or a string
// of the catalogue's metric-name pattern, takes a `metric` input; a number a `number`; the severities
// a `severity`; a string of `for`'s pattern a `duration`; anything else none. `device` and a trigger's
// `for` are the core's, and the type key is the blueprint's own. A type no migration describes takes
// no input at its own keys, and is named below so it is seen.
// -------------------------------------------------------------------------------------------------

export default function check() {
  const schema = JSON.parse(read('frontend/public/json-schema/automations.schema.json'));
  const { automation } = schema.$defs;
  const severities = Object.values(schema.$defs).find((d) => d.title === 'alert')?.properties?.severity?.enum;
  const forPattern = Object.values(schema.$defs).find((d) => d.title === 'threshold')?.properties?.for?.pattern;
  const metricPattern = Object.values(schema.$defs).find((d) => d.title === 'threshold')?.properties?.metric?.pattern;
  if (!severities || !forPattern || !metricPattern) {
    problems.push("could not find the severities, for's pattern or the metric-name pattern in the JSON Schema — the file's shape changed, so this check is no longer checking anything");
    return;
  }
  const selectorOf = (p) => {
    if (p['x-completes'] === 'metric' || (p.type === 'string' && p.pattern === metricPattern)) return 'metric';
    if (p.type === 'number' || p.type === 'integer') return 'number';
    if (Array.isArray(p.enum) && p.enum.join(',') === severities.join(',')) return 'severity';
    if (p.type === 'string' && p.pattern === forPattern) return 'duration';
    return null;
  };

  // What the schema says each type's own keys take.
  const fromSchema = new Map();
  for (const list of ['triggers', 'conditions', 'actions']) {
    for (const branch of automation.properties[list].items?.oneOf ?? []) {
      const def = schema.$defs[branch.$ref?.split('/').pop()];
      if (!def?.title) continue;
      const tell = Object.keys(def.properties).find((k) => 'const' in def.properties[k]);
      const own = {};
      for (const [key, p] of Object.entries(def.properties)) {
        if (key === tell || key === 'device' || (key === 'for' && list === 'triggers')) continue;
        const kind = selectorOf(p);
        if (kind) own[key] = kind;
      }
      fromSchema.set(def.title, own);
    }
  }
  if (fromSchema.size === 0) {
    problems.push("could not find a type in the JSON Schema's lists — the file's shape changed, so this check is no longer checking anything");
    return;
  }

  // What the migrations describe, the last description of a type winning as a replay leaves it.
  const described = new Map();
  for (const m of SCHEMA.matchAll(/describe_automation_type_selectors\('([a-z_]+)', '(\{[^']*\})'::jsonb\)/g)) {
    described.set(m[1], JSON.parse(m[2]));
  }
  if (described.size === 0) {
    problems.push("could not find a describe_automation_type_selectors() call in the migrations — the file's shape changed, so this check is no longer checking anything");
    return;
  }
  const sorted = (o) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}: ${v}`).join(', ');
  for (const [type, own] of described) {
    if (!fromSchema.has(type)) {
      problems.push(`blueprintSelectors: the migrations describe the selectors of ${type}, which no list of the JSON Schema defines`);
      continue;
    }
    compare('blueprintSelectors', `the keys of ${type} an input may fill, and the selector each takes, by the JSON Schema and by automation_types.selectors`,
      sorted(fromSchema.get(type)), sorted(own));
  }
  const undescribed = [...fromSchema.keys()].filter((t) => !described.has(t) && Object.keys(fromSchema.get(t)).length > 0);
  if (undescribed.length) {
    ok.push(`blueprintSelectors: ${undescribed.join(', ')} takes no input at its own keys until a migration describes its selectors (docs/automations.md, "Adding a trigger, condition or action type")`);
  }
}
