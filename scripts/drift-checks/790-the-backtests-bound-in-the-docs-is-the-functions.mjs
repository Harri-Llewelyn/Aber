import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 790. What docs/automations.md and the Automations help page say a backtest's bound fits is what the
// latest backtest_automation() counts: c_most pair-minutes, each pair counted c_pair minutes longer
// than its window, a rate's or a time in state's input twice over the hour before it too, and a sum's
// two inputs twice. The devices and windows the docs name are worked out from the two constants, so a
// constant moved in a migration fails here until the sentences that quote it move too.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const DOC = 'docs/automations.md';
  const HELP = 'help/pages/automations.md';
  const FN = /CREATE OR REPLACE FUNCTION public\.backtest_automation\(/;

  const files = readdirSync(join(REPO, 'supabase/migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  const file = files.filter((f) => FN.test(read(`supabase/migrations/${f}`))).pop();
  const sql = file ? read(`supabase/migrations/${file}`) : '';
  const body = sql.slice(sql.search(FN));
  const most = Number(body.match(/c_most +CONSTANT bigint := (\d+);/)?.[1]);
  const pair = Number(body.match(/c_pair +CONSTANT integer := (\d+);/)?.[1] ?? 0);

  const wrong = [];
  if (!most) {
    wrong.push(`no migration declares backtest_automation() with its c_most`);
  } else {
    const n = (x) => Math.floor(x).toLocaleString('en-GB');
    const hours = (m) => {
      const h = Math.floor(m / 60);
      const r = m % 60;
      return [h ? `${h} hour${h === 1 ? '' : 's'}` : '', r ? `${r} minute${r === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ');
    };
    const week = 10080;
    const day = 1440;
    const doc = read(DOC).replace(/\s+/g, ' ');
    const said = [
      `each counted over the minutes of the window and ${pair} more, may be at most ${n(most)} pair-minutes`,
      `a week on ${n(most / (week + pair))} devices, a day on ${n(most / (day + pair))}, or ${hours(most / 1000 - pair)} on 1,000`,
      `So a rate fits a week on ${n(most / (2 * (week + 60 + pair)))} devices or an hour on ${n(most / (2 * (60 + 60 + pair)))}`,
      `and a sum of two inputs a week on ${n(most / (4 * (week + pair)))} or an hour on ${n(most / (4 * (60 + pair)))}`,
    ];
    if (2 * (1 + 60 + pair) * 1000 > most && 4 * (1 + pair) * 1000 > most) said.push('Neither fits 1,000 devices.');
    for (const s of said) {
      if (!doc.includes(s)) wrong.push(`${DOC} does not say "${s}", which ${file}'s backtest_automation() counts`);
    }
    const help = read(HELP).replace(/\s+/g, ' ');
    const words = pair % 60 === 0 ? `${pair / 60} hours` : `${pair} minutes`;
    if (pair && !help.includes(`Each device counts ${words} on top of the window.`)) {
      wrong.push(`${HELP} does not say "Each device counts ${words} on top of the window.", which ${file}'s backtest_automation() counts`);
    }
  }

  if (wrong.length) {
    fail(`the backtest's bound in the docs is not the function's:\n${wrong.map((w) => `        ${w}`).join('\n')}`);
  } else {
    pass(`docs/automations.md and the help page give the backtest's bound as ${file} counts it: ${most.toLocaleString('en-GB')} pair-minutes, each pair ${pair} minutes longer than its window`);
  }
}
