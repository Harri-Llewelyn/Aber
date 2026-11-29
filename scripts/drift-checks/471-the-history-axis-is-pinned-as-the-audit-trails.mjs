import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 471. The time axis stays in view while a page's rows scroll under it, on History's Device tab and on
// the Audit Trail alike: both rules pin it (`position: sticky; top: 0`) on the base surface, in App.css,
// and the help and the README say so. The two pages decide together: an axis that scrolls away on one
// page and stays on the other is a page that looks broken.
//
// The three axes also read alike: the Device tab's (ChartAxis), the Audit Trail's and Overview's take
// their ticks from timelineTicks() at the width of their track, and none from fixed fractions or
// calendarTicks(); each draws Now with AxisNowRow, a row of its own under the labels, and no Now badge
// of its own; and the axis is 44px tall while that row is there, so the headings pin under it. An
// axis whose labels crowd, or whose badge sits on them, on one page and not the next is the same
// broken page.
// -------------------------------------------------------------------------------------------------

/** A source without its comments, so a comment that names a function or a class is not read as a use of it. */
const code = (src) => src.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');

export default function check() {
  const css = read('frontend/src/App.css');
  const rule = (selector) => {
    const at = css.indexOf(`\n${selector} {`);
    return at < 0 ? null : css.slice(at, css.indexOf('}', at));
  };
  const problems471 = [];
  for (const [page, selector] of [['History\'s Device tab', '.chart-axis'], ['the Audit Trail', '.trail-lane.trail-axis']]) {
    const body = rule(selector);
    if (body === null) problems471.push(`App.css has no rule for ${selector}, ${page}'s axis`);
    else {
      if (!/position: sticky;/.test(body)) problems471.push(`App.css's ${selector} is not position: sticky, so ${page}'s axis scrolls away`);
      if (!/top: 0;/.test(body)) problems471.push(`App.css's ${selector} does not pin at top: 0, so ${page}'s axis does not sit under the toolbar`);
      if (!/background: var\(--bg-base\);/.test(body)) problems471.push(`App.css's ${selector} is not opaque on the base surface, so rows show through ${page}'s axis`);
    }
  }
  if (!read('help/pages/history.md').includes('It stays in view while the charts scroll under it')) {
    problems471.push('help/pages/history.md does not say the time axis stays in view while the charts scroll under it');
  }
  if (!read('frontend/README.md').includes('`position: sticky; top: 0` on the base surface, as the Audit Trail\'s `.trail-axis` is')) {
    problems471.push('frontend/README.md does not say the Device tab\'s axis is pinned as the Audit Trail\'s `.trail-axis` is');
  }

  // The ticks: timelineTicks() on each, Overview's through utils/history.js's axisTicks().
  const axes = [
    ['History\'s Device tab', 'frontend/src/components/common/ChartTimeline.jsx', 'timelineTicks('],
    ['the Audit Trail', 'frontend/src/components/tabs/AuditTrailTab.jsx', 'timelineTicks('],
    ['History\'s Overview', 'frontend/src/components/tabs/HistoryOverview.jsx', 'axisTicks('],
  ];
  const history = code(read('frontend/src/utils/history.js'));
  const axisTicks = history.slice(history.indexOf('export function axisTicks('));
  if (!history.includes('export function axisTicks(') || !axisTicks.slice(0, axisTicks.indexOf('\n}')).includes('timelineTicks(')) {
    problems471.push('utils/history.js\'s axisTicks(), Overview\'s ticks, does not take them from timelineTicks()');
  }
  for (const [page, file, call] of axes) {
    const src = code(read(file));
    if (!src.includes(call)) problems471.push(`${file} does not call ${call}...), so ${page}'s ticks are not timelineTicks()'s`);
    if (src.includes('calendarTicks(')) problems471.push(`${file} calls calendarTicks(), whose fixed ticks crowd a narrow track on ${page}`);
    if (/\[0, 0\.25, 0\.5, 0\.75, 1\]/.test(src)) problems471.push(`${file} puts ${page}'s ticks at fixed fractions of the window, at any width`);
    if (!src.includes('<AxisNowRow')) problems471.push(`${file} does not draw Now with AxisNowRow, so ${page}'s badge has no row of its own`);
    if (/['"`]trail-now\b/.test(src)) problems471.push(`${file} draws a .trail-now badge of its own, which can sit on ${page}'s labels`);
  }
  const row = code(read('frontend/src/components/common/AxisNowRow.jsx'));
  if (!row.includes('className="axis-now-row"') || !/['"`]trail-now\b/.test(row)) {
    problems471.push('common/AxisNowRow.jsx does not draw the Now badge (.trail-now) inside .axis-now-row');
  }
  const tall = [
    ['.chart-timeline-future', '--chart-axis-height', 'History\'s Device tab'],
    ['.trail-swimlanes.trail-swimlanes-future', '--trail-axis-height', 'the Audit Trail and Overview'],
  ];
  for (const [selector, height, page] of tall) {
    if (!(rule(selector) ?? '').includes(`${height}: 44px;`)) {
      problems471.push(`App.css's ${selector} does not set ${height} to 44px, so the headings on ${page} pin into the Now row`);
    }
  }
  for (const file of ['frontend/src/components/tabs/AuditTrailTab.jsx', 'frontend/src/components/tabs/HistoryOverview.jsx']) {
    if (!code(read(file)).includes('trail-swimlanes-future')) problems471.push(`${file} never sets .trail-swimlanes-future, so its axis is not taller by the Now row`);
  }

  if (problems471.length) {
    fail('the time axes of History and the Audit Trail are not pinned alike, do not read alike, or the docs do not say so:\n' +
      problems471.map((p) => `        ${p}`).join('\n'));
  } else {
    pass('History\'s time axis and the Audit Trail\'s are both position: sticky at top: 0 on the base surface, and the help and the README say the axis stays in view; the Device tab\'s, the Audit Trail\'s and Overview\'s take their ticks from timelineTicks() and draw Now in its own row (AxisNowRow), 44px tall with it');
  }
}
