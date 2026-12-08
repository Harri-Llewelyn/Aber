import { compare, lastDefinition, need, problems, read, SCHEMA } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 240. A blueprint's id and its inputs' names are one set of patterns (0376): the JSON Schema's
// `use_blueprint`, which the editor checks an automation by, the table's CHECK and the constants of
// automation_blueprint_parse(), which refuses a blueprint file; and the severities a `severity` input
// takes, in automation_input_value() and in the schema. A pattern the two read differently is an
// automation the editor accepts naming a blueprint no file can be saved as.
// -------------------------------------------------------------------------------------------------

export default function check() {
  const schema = JSON.parse(read('frontend/public/json-schema/automations.schema.json'));
  const use = schema.$defs.useBlueprint;
  const severities = Object.values(schema.$defs).find((d) => d.title === 'alert')?.properties?.severity?.enum;
  const parse = lastDefinition('CREATE OR REPLACE FUNCTION public.automation_blueprint_parse(', '$$;', 'automation_blueprint_parse()');
  const value = lastDefinition('CREATE OR REPLACE FUNCTION public.automation_input_value(', '$$;', 'automation_input_value()');
  const table = need(SCHEMA, /CONSTRAINT automation_blueprints_key_format CHECK \(\(key ~ '([^']+)'::text\)\)/,
    'automation_blueprints_key_format in the migrations');
  if (!use?.properties?.blueprint?.pattern || !use?.properties?.input?.patternProperties || !severities) {
    problems.push("could not find the JSON Schema's useBlueprint, its input names or the alert's severities — the file's shape changed, so this check is no longer checking anything");
    return;
  }
  if (!parse || !value || !table) return;
  const id = need(parse.body, /\bc_id\s+CONSTANT text := '([^']+)';/, `c_id in automation_blueprint_parse() (${parse.file})`);
  const input = need(parse.body, /\bc_input\s+CONSTANT text := '([^']+)';/, `c_input in automation_blueprint_parse() (${parse.file})`);
  const severity = need(value.body, /NOT \(p_value #>> '\{\}'\) = ANY \(ARRAY\[([^\]]*)\]\)/,
    `the severities automation_input_value() takes (${value.file})`);
  if (id) {
    compare('blueprintPatterns', `a blueprint's id, in the schema's use_blueprint and in automation_blueprint_parse() (${parse.file})`,
      use.properties.blueprint.pattern, id[1]);
    compare('blueprintPatterns', "a blueprint's id, in the schema's use_blueprint and in the table CHECK",
      use.properties.blueprint.pattern, table[1]);
  }
  if (input) {
    compare('blueprintPatterns', `an input's name, in the schema's use_blueprint and in automation_blueprint_parse() (${parse.file})`,
      Object.keys(use.properties.input.patternProperties).join(' '), input[1]);
  }
  if (severity) {
    compare('blueprintPatterns', `the severities a severity input takes, in the schema and in automation_input_value() (${value.file})`,
      severities.join(', '), [...severity[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]).join(', '));
  }
}
