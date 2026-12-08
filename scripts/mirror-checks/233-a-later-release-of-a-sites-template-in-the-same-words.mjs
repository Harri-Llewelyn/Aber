import { compare, lastDefinition, need, problems, read } from './lib.mjs';

// 233. A later release of a site's template (0371), said the same way twice: add_site_template() refuses a
// release the site holds and one whose numbers come before the release the template is at, and Add Template
// says both at the version before anything is sent (releaseProblem() in AddTemplateModal.jsx). The order of two
// releases is idta_template_release()'s (0354) in the database and compareReleases()'s in
// utils/idtaTemplates.js: the shape of a version that is put in order is compared here, and
// siteTemplateReleases.test.jsx holds what each answers.
export default function check() {
  const sqlAdd = lastDefinition('CREATE OR REPLACE FUNCTION public.add_site_template(', '$fn$;', 'add_site_template()');
  const sqlOrder = lastDefinition('CREATE OR REPLACE FUNCTION public.idta_template_release(', '$$;', 'idta_template_release()');
  const dialog = read('frontend/src/components/modals/AddTemplateModal.jsx');
  const templates = read('frontend/src/utils/idtaTemplates.js');
  const js = need(dialog, /\nexport function releaseProblem\(([\s\S]*?)\n}\n/, 'releaseProblem() in AddTemplateModal.jsx');
  const jsShape = need(templates, /export const RELEASE_SHAPE = \/(.*)\/\n/, 'RELEASE_SHAPE in idtaTemplates.js');
  if (!sqlAdd || !sqlOrder || !js || !jsShape) return;

  // The two refusals of a held template's release, in the order the function raises them.
  const fromSql = [...sqlAdd.body.matchAll(/RAISE EXCEPTION '((?:This site holds|Release %)[^']*(?:''[^']*)*)'/g)]
    .map((m) => m[1].replaceAll("''", "'").replaceAll('%', '{}'));
  const fromJs = [...js[1].matchAll(/`((?:This site holds|Release \$)[^`]*)`/g)]
    .map((m) => m[1].replace(/\$\{[^}]*\}/g, '{}'));
  if (fromSql.length !== 2) {
    problems.push(`laterRelease: ${fromSql.length} refusals of a release read from ${sqlAdd.file}, not 2, so this check is no longer checking them`);
    return;
  }
  compare('laterRelease', `the refusals of a release, in order, of Add Template and ${sqlAdd.file}`, JSON.stringify(fromJs), JSON.stringify(fromSql));

  const sqlShape = need(sqlOrder.body, /p_version ~ '([^']*)'/, `the shape of a release in ${sqlOrder.file}`);
  if (!sqlShape) return;
  compare('compareReleases', `the shape of a release put in order, and ${sqlOrder.file}'s`, jsShape[1], sqlShape[1]);
}
