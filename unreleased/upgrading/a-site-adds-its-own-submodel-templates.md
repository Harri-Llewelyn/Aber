### From 1.11.0, a site adds its own submodel templates

The Vocabulary page's Templates tab has **Add Template**. An Administrator adds a submodel template from an
`.aasx`, AAS JSON or AAS XML file, such as one IDTA published after this release. Nothing needs doing on the
upgrade: the site starts with none of its own.

- **A template the site added builds a schema as a seeded one does.** Build Schema from Template lists it,
  marked as the site's, and a file of device schemas may name it in `template`.
- **A draft built from a template can move to another template, or to none,** in the schema editor. The
  editor says what the move does to the element each metric fills and to the semantic id before it is saved.
- **A script that reads `/rest/v1/idta_template_elements`** still reads the seeded templates alone.
  `/rest/v1/template_elements` reads every template Aber holds, with `site_template_id` set on one the site
  added, and `/rest/v1/site_templates` the site's own.
- **A script that reads the Audit Trail** finds a new `entity_type`, `site_templates`, in the asset lane, with
  two new actions: `SITE_TEMPLATE_ADDED` and `SITE_TEMPLATE_REMOVED`.
- **Adding and removing ask for the second factor** while it is required, as importing a vocabulary does.
  The dashboard reads the file in the browser. The browser checks the file's SHA-256 only on a page served
  over HTTPS, so a dashboard on plain HTTP cannot add a template, and says so, as with Import Vocabulary.
