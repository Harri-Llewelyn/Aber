import { compare, lastDefinition, need, problems, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 192. The arguments api.js sends to the Audit Trail's two reads are arguments the functions take
// (0348). PostgREST calls a function by its argument names, so a name the function lacks is a 404 the
// unit tests, which mock the RPC, never see: newest first through audit_trail_page(), with its
// before_ cursor, and oldest first through audit_trail_page_ordered(), with its cursor and
// p_oldest_first.
// -------------------------------------------------------------------------------------------------
const argumentsOf = (body) => [...body.slice(0, body.indexOf(') RETURNS')).matchAll(/\b(p_[a-z_]+) [a-z]/g)].map((m) => m[1]);

export default function check() {
  const page = lastDefinition('CREATE OR REPLACE FUNCTION public.audit_trail_page(', '$_$;', 'audit_trail_page()');
  const ordered = lastDefinition('CREATE OR REPLACE FUNCTION public.audit_trail_page_ordered(', '$_$;', 'audit_trail_page_ordered()');
  const api = read('frontend/src/api.js');
  const branch = need(api, /if \(path\.includes\('\/audit-trail'\)\) \{([\s\S]*?)\n {4}\}\n/, "api.js's /audit-trail branch");
  if (!page || !ordered || !branch) return;

  const shared = need(branch[1], /\n {6}const args = \{([\s\S]*?)\n {6}\};/, "the arguments api.js's /audit-trail branch sends both reads");
  const oldest = need(branch[1], /supabase\.rpc\('audit_trail_page_ordered', \{([\s\S]*?)\n {8}\}\)/, 'its call of audit_trail_page_ordered()');
  const newest = need(branch[1], /supabase\.rpc\('audit_trail_page', \{([\s\S]*?)\n {8}\}\)/, 'its call of audit_trail_page()');
  if (!shared || !oldest || !newest) return;

  const keys = (text) => [...text.matchAll(/\b(p_[a-z_]+):/g)].map((m) => m[1]);
  const common = keys(shared[1]);
  if (common.length < 10) {
    problems.push(`auditTrailArguments: ${common.length} arguments read from api.js, so this check is no longer checking anything`);
    return;
  }
  for (const [name, def, call] of [['audit_trail_page', page, newest], ['audit_trail_page_ordered', ordered, oldest]]) {
    const taken = new Set(argumentsOf(def.body));
    const sent = [...new Set([...common, ...keys(call[1])])].sort();
    compare('auditTrailArguments', `the arguments api.js sends ${name}() that ${def.file} does not declare`,
      sent.filter((k) => !taken.has(k)).join(', ') || 'none', 'none');
  }
  compare('auditTrailArguments', 'whether api.js asks audit_trail_page_ordered() for the oldest first',
    /p_oldest_first: true/.test(oldest[1]), true);
}
