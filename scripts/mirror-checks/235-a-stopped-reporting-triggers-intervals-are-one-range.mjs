import { compare, lastDefinition, need, problems, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 235. A stopped_reporting trigger's `intervals` is one range with one default (0372): the JSON
// Schema's minimum, maximum and default, which the editor offers and checks, and the constants of
// stopped_reporting_trigger_parse(), which refuses and stores it, and of its read, which judges a
// trigger that leaves it out. A default the two read differently judges a file that leaves the key
// out by another number than the editor says.
// -------------------------------------------------------------------------------------------------

export default function check() {
  const schema = JSON.parse(read('frontend/public/json-schema/automations.schema.json'));
  const def = Object.values(schema.$defs).find((d) => d.title === 'stopped_reporting');
  const intervals = def?.properties?.intervals;
  if (!intervals) {
    problems.push("could not find stopped_reporting's intervals in the JSON Schema — the file's shape changed, so this check is no longer checking anything");
  }
  const parse = lastDefinition('CREATE OR REPLACE FUNCTION public.stopped_reporting_trigger_parse(', '$$;',
    'stopped_reporting_trigger_parse()');
  const readFn = lastDefinition('CREATE OR REPLACE FUNCTION public.stopped_reporting_trigger_read(', '$$;',
    'stopped_reporting_trigger_read()');
  if (!intervals || !parse || !readFn) return;
  const LEAST = /\bc_least\s+CONSTANT integer := (\d+);/;
  const MOST = /\bc_most\s+CONSTANT integer := (\d+);/;
  const DEFAULT = /\bc_intervals\s+CONSTANT integer := (\d+);/;
  const least = need(parse.body, LEAST, `c_least in stopped_reporting_trigger_parse() (${parse.file})`)?.[1];
  const most = need(parse.body, MOST, `c_most in stopped_reporting_trigger_parse() (${parse.file})`)?.[1];
  const parsed = need(parse.body, DEFAULT, `c_intervals in stopped_reporting_trigger_parse() (${parse.file})`)?.[1];
  const judged = need(readFn.body, DEFAULT, `c_intervals in stopped_reporting_trigger_read() (${readFn.file})`)?.[1];
  if (!least || !most || !parsed || !judged) return;
  compare('stoppedReportingIntervals', `the fewest intervals, in the schema and in stopped_reporting_trigger_parse() (${parse.file})`,
    intervals.minimum, least);
  compare('stoppedReportingIntervals', `the most intervals, in the schema and in stopped_reporting_trigger_parse() (${parse.file})`,
    intervals.maximum, most);
  compare('stoppedReportingIntervals', `the default intervals, in the schema and in stopped_reporting_trigger_parse() (${parse.file})`,
    intervals.default, parsed);
  compare('stoppedReportingIntervals', `the default intervals, in the schema and in stopped_reporting_trigger_read() (${readFn.file})`,
    intervals.default, judged);
}
