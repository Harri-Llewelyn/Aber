import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compare, lastDefinition, need, problems, read, ROOT, SCHEMA } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 203. A template a site adds is held to the seeded ones' rules (0353). site_template_elements states again
// the CHECKs of idta_template_elements that say what an element is: its path under its parent, its idShort,
// its model type, its semantic id's type, its further ids and its cardinality. A rule one table keeps and the
// other drops is an element the dashboard's reader makes that one table takes and the other refuses. And the
// limits Add Template holds a template to are add_site_template()'s and the table's: the most elements, and the
// length of the name, the IDTA number and the version.
// -------------------------------------------------------------------------------------------------
const RULES = ['path_under_parent', 'id_short_shape', 'ordinal_positive', 'model_type_valid', 'semantic_id_type_valid',
  'supplemental_ids_shape', 'cardinality_valid'];

/** The text between a table's CREATE TABLE line and its closing line, or null with a problem said. */
const tableBody = (table) => {
  const head = `CREATE TABLE IF NOT EXISTS public.${table} (`;
  const at = SCHEMA.indexOf(head);
  const end = at < 0 ? -1 : SCHEMA.indexOf('\n);', at);
  if (end < 0) {
    problems.push(`siteTemplate: found no CREATE TABLE of ${table} in the migrations -- its shape changed, so this check is no longer checking it`);
    return null;
  }
  return SCHEMA.slice(at + head.length, end);
};

/** The whole number written right after `marker` in `text`, or undefined. */
const numberAfter = (text, marker) => {
  const at = text.indexOf(marker);
  return at < 0 ? undefined : /^\d+/.exec(text.slice(at + marker.length))?.[0];
};

/** A CHECK of a table, from its name to the next constraint, with the table's prefix taken out. */
const ruleOf = (body, table, rule) => {
  const at = body.indexOf(`CONSTRAINT ${table}_${rule}`);
  if (at < 0) return null;
  const next = body.indexOf('CONSTRAINT ', at + 1);
  return body.slice(at + `CONSTRAINT ${table}_`.length, next < 0 ? undefined : next).replace(/\s+/g, ' ').replace(/,\s*$/, '').trim();
};

export default async function check() {
  const seeded = tableBody('idta_template_elements');
  const site = tableBody('site_template_elements');
  const templates = tableBody('site_templates');
  const fn = lastDefinition('CREATE OR REPLACE FUNCTION public.add_site_template(', '$fn$;', 'add_site_template()');
  if (!seeded || !site || !templates || !fn) return;

  for (const rule of RULES) {
    const theirs = ruleOf(seeded, 'idta_template_elements', rule);
    const ours = ruleOf(site, 'site_template_elements', rule);
    if (!theirs || !ours) {
      problems.push(`siteTemplate: ${rule} is not a CHECK of ${theirs ? 'site_template_elements' : 'idta_template_elements'} -- the tables' shape changed, so this check is no longer checking it`);
      continue;
    }
    compare('siteTemplate', `the ${rule} CHECK of the seeded templates' elements and the site's`, ours, theirs);
  }

  const reader = await import(pathToFileURL(join(ROOT, 'frontend/src/utils/submodelTemplate.js')).href);
  const most = need(fn.body, /c_max_elements\s+CONSTANT integer := (\d+);/, `c_max_elements in add_site_template() (${fn.file})`);
  if (most) compare('siteTemplate', `the most elements a template the site adds has, in add_site_template() and the reader`, Number(most[1]), reader.MAX_SITE_TEMPLATE_ELEMENTS);

  const dialog = read('frontend/src/components/modals/AddTemplateModal.jsx');
  const limits = need(dialog, /const LIMITS = Object\.freeze\(\{([^}]*)\}\)/, 'LIMITS in AddTemplateModal.jsx');
  if (!limits) return;
  const held = new Map([...limits[1].matchAll(/([a-z]+): (\d+)/g)].map((m) => [m[1], Number(m[2])]));
  for (const column of ['name', 'number', 'version']) {
    const sqlLimit = numberAfter(templates, `char_length(${column}) <= `);
    // The function's check of the field: the key, its label in quotes, then the limit.
    const call = fn.body.indexOf(`site_vocabulary_text_problem(p_template, '${column}', '`);
    const argument = call < 0 ? undefined : /^'(?:[^']|'')*', (\d+),/.exec(fn.body.slice(fn.body.indexOf("', '", call) + 3))?.[1];
    if (!sqlLimit || !argument) {
      problems.push(`siteTemplate: site_templates.${column} or add_site_template()'s check of it has no length -- its shape changed, so this check is no longer checking it`);
      continue;
    }
    compare('siteTemplate', `the longest ${column} the table, add_site_template() and Add Template take`,
      `${sqlLimit} ${argument} ${held.get(column)}`, `${sqlLimit} ${sqlLimit} ${sqlLimit}`);
  }
}
