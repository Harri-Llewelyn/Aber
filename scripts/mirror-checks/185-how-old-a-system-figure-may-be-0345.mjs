import { compare, lastDefinition, need, read } from './lib.mjs';

// 185. How old a System figure may be. 0345's view blanks a figure Prometheus did not evaluate within
// the last N minutes, so a stopped job reads Not observed and never as its last value; the tiles'
// tip says the same N (FIGURE_FRESH_MINUTES in frontend/src/utils/systemFigures.js), and so do the
// API reference and the help. Every `interval 'N minutes'` in the view must be the one N, and the
// page reads the view: the table under it keeps a stopped job's last answer.
export default function check() {
  const view = lastDefinition('CREATE OR REPLACE VIEW public.directory_figures_fresh', ';\n', 'the directory_figures_fresh view');
  const js = need(read('frontend/src/utils/systemFigures.js'), /export const FIGURE_FRESH_MINUTES = (\d+)\n/,
    'FIGURE_FRESH_MINUTES in frontend/src/utils/systemFigures.js');
  if (!view || !js) return;
  const ages = [...new Set([...view.body.matchAll(/interval '(\d+) minutes'/g)].map((m) => m[1]))];
  compare('systemFigureFreshness', "the one age the directory_figures_fresh view blanks a figure at and the tiles'", js[1], ages.join(', '));

  const spec = read('docs/openapi.yaml');
  const at = spec.indexOf('  /rest/v1/directory_figures_fresh:');
  const path = at < 0 ? '' : spec.slice(at, spec.indexOf('\n  /rest/v1/', at + 1));
  compare('systemFigureFreshness', 'the minutes the API reference says a figure stays observed and the view\'s',
    path.includes(`within the last ${js[1]} minutes`) ? js[1] : 'not said', js[1]);

  // The bullet that says what Not observed means, so a "5 minutes" elsewhere on the page is not read as it.
  const help = read('help/pages/system.md');
  const bullet = help.split('\n').find((line) => line.startsWith('- **Not observed** means')) ?? '';
  compare('systemFigureFreshness', 'the minutes the System help says an answer may be old and the view\'s',
    bullet.includes(`in the last ${js[1]} minutes`) ? js[1] : 'not said', js[1]);

  const reads = [...read('frontend/src/api.js').matchAll(/\.from\('(directory_figures\w*)'\)/g)].map((m) => m[1]);
  compare('systemFigureFreshness', 'the relation the System page reads its figures from and the view',
    [...new Set(reads)].sort().join(', ') || 'none', 'directory_figures_fresh');
}
