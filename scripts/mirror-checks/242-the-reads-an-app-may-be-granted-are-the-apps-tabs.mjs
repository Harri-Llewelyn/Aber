import { compare, lastDefinition, need, problems, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 242. The reads an outside app may be granted are the ones the Apps tab's Change Grant offers, in
// the same order (0381): app_grantable_reads(), which set_app_grant() refuses anything outside, and
// APP_READS in frontend/src/utils/apps.js, which the dialog lists and the drawer and the consent
// page name in words. A read the page offered and the database refused would fail at the click; one
// the database allowed and the page did not offer could be granted by hand alone.
// -------------------------------------------------------------------------------------------------

export default function check() {
  const fn = lastDefinition('CREATE OR REPLACE FUNCTION public.app_grantable_reads(', '$$;', 'app_grantable_reads()');
  const js = read('frontend/src/utils/apps.js');
  const menu = need(js, /export const APP_READS = \[([\s\S]*?)\n\]/, 'APP_READS in frontend/src/utils/apps.js');
  if (!fn || !menu) return;
  const list = need(fn.body, /SELECT ARRAY\[([^\]]*)\]/, `the ARRAY app_grantable_reads() returns (${fn.file})`);
  if (!list) return;
  const sql = [...list[1].matchAll(/'([a-z_]+:[a-z_]+)'/g)].map((m) => m[1]);
  const offered = [...menu[1].matchAll(/permission: '([a-z_]+:[a-z_]+)'/g)].map((m) => m[1]);
  if (!sql.length || !offered.length) {
    problems.push('appReads: found no read in app_grantable_reads() or APP_READS — the shape changed, so this check is no longer checking anything');
    return;
  }
  compare('appReads', `the reads an app may be granted, in order (${fn.file})`, offered.join(', '), sql.join(', '));
}
