import { compare, lastDefinition, need, problems, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 206. The kinds entity_directory archives are the kinds the Entities page's Archived tab lists (0356).
// The search reads the view, so a row the view calls archived is found on the Archived tab, and a whole
// id opens it there. That tab reads /api/v1/archives: the archive lifecycle's four tables, and the
// replaced schema versions from the view's own archived rows (isReplacedVersion() in utils/entities.js).
// A kind the view archives and the tab does not list is a search that finds a row it cannot open.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const view = lastDefinition('CREATE OR REPLACE VIEW public.entity_directory', ';', 'public.entity_directory');
  const api = need(read('frontend/src/api.js'), /if \(path\.startsWith\('\/api\/v1\/archives'\)\) \{([\s\S]*?)\n {4}\}\n/, "/api/v1/archives in api.js");
  const entities = read('frontend/src/utils/entities.js');
  const replaced = need(entities, /export const isReplacedVersion = \(row\) => row\?\.kind === '([a-z_]+)' && row\?\.state === 'archived'/, 'isReplacedVersion() in utils/entities.js');
  if (!view || !api || !replaced) return;

  // A literal kind's arm that can say archived: the lifecycle's tables, and a version's status.
  const archives = view.body.split('UNION ALL')
    .filter((arm) => /THEN 'archived'::text/.test(arm))
    .map((arm) => arm.match(/SELECT '([a-z_]+)'::text/)?.[1])
    .filter(Boolean);
  if (archives.length === 0) problems.push(`archivedKinds: no arm of entity_directory (${view.file}) says archived, so this check is checking nothing`);

  const tables = [...api[1].matchAll(/supabase\.from\('([a-z_]+)'\)\.select\('\*'\)\.eq\('is_archived', true\)/g)].map((m) => m[1]);
  const fromView = [...api[1].matchAll(/\.filter\(row => row\.kind === '([a-z_]+)'\)/g)].map((m) => m[1]);
  const sorted = (values) => [...new Set(values)].sort().join(', ');
  compare('archivedKinds', `the kinds entity_directory archives (${view.file}) and the kinds the Archived tab reads`, sorted([...tables, ...fromView]), sorted(archives));
  compare('archivedKinds', 'the kind the Archived tab takes from the view and the one its drawer knows as replaced', sorted(fromView), replaced[1]);
}
