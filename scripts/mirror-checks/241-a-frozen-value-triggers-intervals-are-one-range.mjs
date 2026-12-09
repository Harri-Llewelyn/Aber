import { compare, lastDefinition, need, problems, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 241. A frozen_value trigger's `intervals` is one range with one default (0380): the JSON Schema's
// minimum, maximum and default, which the editor offers and checks, and the constants of
// frozen_value_trigger_parse(), which refuses and stores it, and of its read, which judges a trigger
// that leaves it out. A default the two read differently judges a file that leaves the key out by
// another number than the editor says.
// -------------------------------------------------------------------------------------------------

export default function check() {
  const schema = JSON.parse(read('frontend/public/json-schema/automations.schema.json'));
  const def = Object.values(schema.$defs).find((d) => d.title === 'frozen_value');
  const intervals = def?.properties?.intervals;
  if (!intervals) {
    problems.push("could not find frozen_value's intervals in the JSON Schema — the file's shape changed, so this check is no longer checking anything");
  }
  const parse = lastDefinition('CREATE OR REPLACE FUNCTION public.frozen_value_trigger_parse(', '$$;',
    'frozen_value_trigger_parse()');
  const readFn = lastDefinition('CREATE OR REPLACE FUNCTION public.frozen_value_trigger_read(', '$$;',
    'frozen_value_trigger_read()');
  if (!intervals || !parse || !readFn) return;
  const LEAST = /\bc_least\s+CONSTANT integer := (\d+);/;
  const MOST = /\bc_most\s+CONSTANT integer := (\d+);/;
  const DEFAULT = /\bc_intervals\s+CONSTANT integer := (\d+);/;
  const least = need(parse.body, LEAST, `c_least in frozen_value_trigger_parse() (${parse.file})`)?.[1];
  const most = need(parse.body, MOST, `c_most in frozen_value_trigger_parse() (${parse.file})`)?.[1];
  const parsed = need(parse.body, DEFAULT, `c_intervals in frozen_value_trigger_parse() (${parse.file})`)?.[1];
  const judged = need(readFn.body, DEFAULT, `c_intervals in frozen_value_trigger_read() (${readFn.file})`)?.[1];
  if (!least || !most || !parsed || !judged) return;
  compare('frozenValueIntervals', `the fewest intervals, in the schema and in frozen_value_trigger_parse() (${parse.file})`,
    intervals.minimum, least);
  compare('frozenValueIntervals', `the most intervals, in the schema and in frozen_value_trigger_parse() (${parse.file})`,
    intervals.maximum, most);
  compare('frozenValueIntervals', `the default intervals, in the schema and in frozen_value_trigger_parse() (${parse.file})`,
    intervals.default, parsed);
  compare('frozenValueIntervals', `the default intervals, in the schema and in frozen_value_trigger_read() (${readFn.file})`,
    intervals.default, judged);
}
