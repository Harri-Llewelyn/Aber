### From 1.11.0, a schema version a newer one replaced is listed as archived

Read this if a script of your own reads `/rest/v1/entity_directory` or calls `/rest/v1/rpc/find_entities`.
Nothing on the site has to be changed.

From 1.11.0, a schema version whose status is `archived` has the `state` `archived`. Publishing a newer
version gives an older one that status. In 1.10.0 its `state` was `active`. Its `variant` is still its
status.

- **A filter on `state=eq.active`** no longer lists such a version. **`state=eq.archived`** lists it, beside
  the archived areas, cells, gateways and devices.
- **Nothing restores, deletes or purges it.** Archive did not archive it, so it has no timer and no row in
  `retired_entities`.
- **The columns, the row type and who may read them** are as before.

On the Entities page the Archived tab lists these versions under **Schema Versions**. See
[An archived schema version is listed as archived (0356)](../migrations/0356.md).
