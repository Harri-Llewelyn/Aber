import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 649. A table loaded a page at a time sorts on the server, as its help says. Backups and the Capture
// page's Captures and Playbacks tabs sort the whole list, not only the rows loaded: each help page
// names the columns that sort and the ones that do not, as the table's SortHeaders and
// ColumnHeaders draw them, and says the sort covers every row. frontend/README.md states the rule
// in place of the one it replaced, that such a table keeps its order.
// -------------------------------------------------------------------------------------------------
const flat = (text) => text.replace(/\s+/g, ' ');

/** The labels a table's headers draw, sortable or not, in the order the source writes them. */
const headers = (source) => ({
  sorted: [...source.matchAll(/<SortHeader\b[^>]*?column="\w+"[\s\S]*?>([^<>{}]+)<\/SortHeader>/g)].map((m) => m[1].trim()),
  fixed: [...source.matchAll(/>([^<>{}]+)<\/ColumnHeader>/g)].map((m) => m[1].trim()),
});

export default function check() {
  const wrong = [];
  const tables = [
    {
      file: 'frontend/src/components/tabs/BackupsTab.jsx',
      help: 'help/pages/backups.md',
      text: (help) => help.split('\n').find((line) => line.startsWith("- **A column's heading sorts the list**")) ?? '',
      covers: 'The sort covers every run, not only the runs loaded',
    },
    {
      file: 'frontend/src/components/tabs/CaptureHistory.jsx',
      help: 'help/pages/capture.md',
      text: (help) => help.match(/^## The Captures and Playbacks tabs\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? '',
      covers: 'sort the whole list, not only the jobs loaded',
    },
  ];
  for (const table of tables) {
    const { sorted, fixed } = headers(read(table.file));
    const said = flat(table.text(read(table.help)));
    if (!said) {
      wrong.push(`${table.help} has no paragraph saying how its paged table sorts`);
      continue;
    }
    if (sorted.length === 0) wrong.push(`${table.file} draws no SortHeader`);
    if (!said.includes(table.covers)) wrong.push(`${table.help} does not say "${table.covers}"`);
    for (const label of sorted) {
      if (!said.includes(`**${label}**`)) wrong.push(`${table.help} does not name **${label}** among the columns that sort`);
    }
    for (const label of fixed) {
      if (!said.includes(`**${label}**`)) wrong.push(`${table.help} does not name **${label}**, a column that does not sort`);
    }
    if (!/do not sort\./.test(said)) wrong.push(`${table.help} does not say which columns do not sort`);
  }

  const readme = flat(read('frontend/README.md'));
  if (!readme.includes('**A table loaded a page at a time sorts on the server**')) {
    wrong.push('frontend/README.md does not state that a table loaded a page at a time sorts on the server');
  }
  if (readme.includes('keeps its order** and has no sortable headers')) {
    wrong.push('frontend/README.md still says a table loaded a page at a time keeps its order');
  }

  if (wrong.length) {
    for (const w of wrong) fail(`a paged table's sort: ${w}`);
  } else {
    pass('Backups and the Captures and Playbacks tabs sort the whole list on the server, and their help names each column that sorts and each that does not');
  }
}
