### From 1.12.0, a site's own template takes a later release

Read this if your site added a submodel template on the Vocabulary page's Templates tab. Nothing needs doing on
the upgrade.

From 1.12.0, an Administrator adds a later release of a template the site added, under the same id, from its
file, with **Add Template** ([#1824](https://github.com/Harri-Llewelyn/Aber/issues/1824)). Before, the dialog
refused it and said to remove the template first, which is refused while a schema version is built from it.

- **A schema version built from the earlier release keeps it.** Its metrics, the checks the schema editor shows
  and its AAS export do not change, and nor does a version made from it with **Create Version**. A version built
  before the upgrade is built from the release the site held then.
- **A new schema is built from the later release,** and so is a draft moved to it: the draft editor offers
  **Build it from** under its **Template** field. A draft saved with other metrics or another template is built
  from the later release too.
- **A release the site holds, or one whose version comes before the release the template is at, is refused,**
  and the dialog says which.
- **A script that reads `/rest/v1/schemas`** finds a new column, `template_version`: the release of the site's
  template the version is built from. It is null for a version built before the upgrade, which is built from
  the first release the site holds, and for one built from a seeded template or from none.
  `/rest/v1/site_template_releases` reads the earlier releases, each with its elements.
- **A script that reads the Audit Trail** finds a later release filed as `SITE_TEMPLATE_ADDED`, with the release
  it follows in `revises`. `SITE_TEMPLATE_REMOVED` counts the earlier releases removed with a template, in
  `earlier_releases`.
