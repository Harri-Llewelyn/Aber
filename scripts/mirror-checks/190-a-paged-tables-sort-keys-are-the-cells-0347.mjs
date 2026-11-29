import { SCHEMA, compare, lastDefinition, need, problems, read } from './lib.mjs';

// 190. A paged table's sort keys are its cells (0347). Backups and the Capture page's Captures and
// Playbacks tabs sort on the server, by a key each view works out, so the server and the page must
// mean the same thing by it:
//   - each view's sort_status ranks the finished statuses in the order severityRank() ranks the
//     badge the page draws for each (STATUS_BADGES in BackupsTab.jsx, OUTCOMES in CaptureHistory.jsx);
//   - every column api.js orders a list by is a column of the view it reads: a sort_* key the view
//     names, or a column of the table under it;
//   - backup_run_list reads the off-site destination from the settings backup_offsite_base() reads.
const FINISHED = ['COMPLETED', 'FAILED', 'CANCELLED'];

/** The statuses in rank order, lowest first, `=` between a tie: "FAILED < CANCELLED < COMPLETED". */
const orderOf = (rank) => {
  const sorted = [...FINISHED].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return sorted.map((s, i) => (i === 0 ? s : `${rank(sorted[i - 1]) === rank(s) ? '=' : '<'} ${s}`)).join(' ');
};

/** A view's sort_status CASE as a rank function; ELSE is every status it does not name. */
const sqlRank = (body, view) => {
  const arm = need(body, /CASE j\.status ((?:WHEN '\w+' THEN \d+ )+)ELSE (\d+) END\s+AS sort_status/,
    `${view}'s sort_status CASE`);
  if (!arm) return null;
  const named = Object.fromEntries([...arm[1].matchAll(/WHEN '(\w+)' THEN (\d+)/g)].map((m) => [m[1], Number(m[2])]));
  return (status) => (status in named ? named[status] : Number(arm[2]));
};

/** The text between `open` and the next `close`, for each place `open` is found. */
const statements = (open, close) => {
  const found = [];
  for (let at = SCHEMA.indexOf(open); at >= 0; at = SCHEMA.indexOf(open, at + 1)) {
    found.push(SCHEMA.slice(at + open.length, SCHEMA.indexOf(close, at)));
  }
  return found;
};

/** The columns a table has, from its CREATE TABLE and every ADD COLUMN after it. */
const tableColumns = (table) => {
  const [create] = statements(`CREATE TABLE IF NOT EXISTS public.${table} (\n`, '\n);');
  if (create === undefined) {
    problems.push(`could not find CREATE TABLE public.${table} — the file's shape changed, so this check is no longer checking anything`);
    return new Set();
  }
  const columns = [...create.matchAll(/^ {4}(\w+) /gm)].map((m) => m[1]).filter((c) => c !== 'CONSTRAINT');
  for (const open of [`ALTER TABLE public.${table}\n`, `ALTER TABLE public.${table} `, `ALTER TABLE ONLY public.${table} `]) {
    for (const altered of statements(open, ';')) {
      for (const c of altered.matchAll(/ADD COLUMN (?:IF NOT EXISTS )?(\w+)/g)) columns.push(c[1]);
    }
  }
  return new Set(columns);
};

export default function check() {
  const sorting = read('frontend/src/utils/tableSort.js');
  const rankList = need(sorting, /const CLASS_RANK = \[([\s\S]*?)\]/, 'CLASS_RANK in frontend/src/utils/tableSort.js');
  const toneList = need(read('frontend/src/components/common/Badge.jsx'), /export const TONE_CLASS = \{([\s\S]*?)\n\}/,
    'TONE_CLASS in frontend/src/components/common/Badge.jsx');
  if (!rankList || !toneList) return;
  const classRank = [...rankList[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
  const toneClass = Object.fromEntries([...toneList[1].matchAll(/(\w+): '([\w-]+)'/g)].map((m) => [m[1], m[2]]));
  // severityRank(tone), and the neutral tone the page falls back to for a status it has no badge for.
  const severity = (tone) => {
    const at = classRank.indexOf(toneClass[tone] || 'badge-neutral');
    return at < 0 ? classRank.indexOf('badge-neutral') : at;
  };
  const tones = (block, what) => {
    const found = need(block, /\{([\s\S]*?)\n {0,2}\}/, what);
    return found ? Object.fromEntries([...found[1].matchAll(/(\w+): \{[^}]*tone: '(\w+)'/g)].map((m) => [m[1], m[2]])) : {};
  };
  const backups = read('frontend/src/components/tabs/BackupsTab.jsx');
  const history = read('frontend/src/components/tabs/CaptureHistory.jsx');
  const badges = {
    backup_run_list: tones(backups.slice(backups.indexOf('const STATUS_BADGES = ')), 'STATUS_BADGES in BackupsTab.jsx'),
    capture_job_list: tones(history.slice(history.indexOf('  capture: {')), "OUTCOMES.capture in CaptureHistory.jsx"),
    playback_job_list: tones(history.slice(history.indexOf('  playback: {')), "OUTCOMES.playback in CaptureHistory.jsx"),
  };

  const bodies = {};
  for (const view of Object.keys(badges)) {
    const definition = lastDefinition(`CREATE OR REPLACE VIEW public.${view} `, ';\n', `the ${view} view`);
    if (!definition) continue;
    bodies[view] = definition.body;
    const rank = sqlRank(definition.body, view);
    if (!rank) continue;
    compare('pagedTableSort', `the order ${view}'s sort_status ranks the finished statuses in and severityRank() of the page's badges`,
      orderOf((s) => severity(badges[view][s])), orderOf(rank));
  }

  // Each column api.js orders by, in the view the list reads.
  const api = read('frontend/src/api.js');
  const lists = [
    ['BACKUP_RUN_SORT', ['backup_run_list'], 'backup_jobs'],
    ['JOB_HISTORY_SORT', ['capture_job_list', 'playback_job_list'], { capture_job_list: 'capture_jobs', playback_job_list: 'playback_jobs' }],
  ];
  for (const [name, views, tables] of lists) {
    const open = `export const ${name} = Object.freeze({`;
    const at = api.indexOf(open);
    if (at < 0) {
      problems.push(`could not find ${name} in frontend/src/api.js — the file's shape changed, so this check is no longer checking anything`);
      continue;
    }
    const map = api.slice(at + open.length, api.indexOf('})', at));
    const columns = [...map.matchAll(/(\w+): '(\w+)'/g)].map((m) => m[2]);
    for (const view of views) {
      if (!api.includes(`'${view}'`)) problems.push(`pagedTableSort: frontend/src/api.js does not read ${view}, which ${name} orders`);
      const body = bodies[view];
      if (!body) continue;
      const keys = new Set([...body.matchAll(/\bAS (sort_\w+)/g)].map((m) => m[1]));
      const own = tableColumns(typeof tables === 'string' ? tables : tables[view]);
      const missing = columns.filter((c) => (c.startsWith('sort_') ? !keys.has(c) : !own.has(c)));
      compare('pagedTableSort', `the columns ${name} orders by that ${view} lacks`, missing.join(', ') || 'none', 'none');
    }
  }

  // The destination the Off site key is judged against.
  const base = lastDefinition('CREATE OR REPLACE FUNCTION public.backup_offsite_base()', '$$;', 'backup_offsite_base()');
  if (base && bodies.backup_run_list) {
    const settings = (text) => [...new Set([...text.matchAll(/'backup_offsite\.(\w+)'/g)].map((m) => m[1]))].sort().join(', ');
    compare('pagedTableSort', "the off-site settings backup_run_list reads and backup_offsite_base()'s",
      settings(bodies.backup_run_list), settings(base.body));
  }
}
