import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 671. The two exports of a derived metric ask its definition for its keys (0349). export_telemetry()
// takes a metric's inputs from derivation_input_names(), the one function that names a kind's inputs,
// and derived_metric_document_of() writes the definition whole. A body that reads a kind's key by name
// again (`input`, `states`, a sum's `inputs`) still works for the three kinds and says nothing of a
// fourth: the export finds no device with its inputs, and the file leaves its keys out. Each is read
// from the last migration to declare it, as the chain replays.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const migrations = allFiles.filter((f) => /^supabase\/migrations\/\d{4}_[^/]*\.sql$/.test(f)).sort();
  const lastBody = (fn) => {
    const head = `CREATE OR REPLACE FUNCTION public.${fn}(`;
    const file = migrations.filter((f) => read(f).includes(head)).pop();
    if (!file) return { file: undefined, body: undefined };
    // The declaration to the end of its body: the dollar quote after AS, and where it closes.
    const text = read(file);
    const from = text.lastIndexOf(head);
    const tag = text.slice(from).match(/\bAS (\$\w*\$)/)?.[1];
    const open = tag ? text.indexOf(tag, from) : -1;
    const stop = open < 0 ? -1 : text.indexOf(`${tag};`, open + tag.length);
    return { file, body: stop < 0 ? undefined : text.slice(from, stop) };
  };
  const NAMED_KEY = /\bderivation\s*->>?\s*'(input|inputs|states)'/;
  const problems671 = [];

  const exported = lastBody('export_telemetry');
  if (!exported.body) {
    problems671.push('no migration declares export_telemetry()');
  } else {
    if (!exported.body.includes('public.derivation_input_names(')) {
      problems671.push(`${exported.file}: export_telemetry() does not take a derived metric's inputs from derivation_input_names()`);
    }
    const named = exported.body.match(NAMED_KEY);
    if (named) problems671.push(`${exported.file}: export_telemetry() reads a definition's \`${named[1]}\` by name`);
  }

  const document = lastBody('derived_metric_document_of');
  if (!document.body) {
    problems671.push('no migration declares derived_metric_document_of()');
  } else {
    const named = document.body.match(NAMED_KEY) ?? document.body.match(/'(input|inputs|states)'/);
    if (named) problems671.push(`${document.file}: derived_metric_document_of() writes a definition's \`${named[1]}\` by name, not the definition whole`);
  }

  if (problems671.length) {
    fail(`an export of a derived metric names a kind's keys itself, so it says nothing of a kind it does not know:\n${problems671.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass(`export_telemetry() (${exported.file.replace(/^supabase\/migrations\/(\d{4})_.*$/, '$1')}) asks derivation_input_names() for a derived metric's inputs, and derived_metric_document_of() (${document.file.replace(/^supabase\/migrations\/(\d{4})_.*$/, '$1')}) writes the definition whole`);
  }
}
