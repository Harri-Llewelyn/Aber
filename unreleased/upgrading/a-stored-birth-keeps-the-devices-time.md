### From 1.12.0, a stored birth keeps the time the device stated it at

Read this if something reads `asset_config` through the API, or current values from Aber's i3X server.
Nothing on the site has to be changed.

From 1.12.0, ingestion stores each value a device's DBIRTH states with the time the device stated it
at, by the device's clock ([#1801](https://github.com/Harri-Llewelyn/Aber/issues/1801)). That is the
metric's own timestamp, else the payload's.

- **`asset_config` has a column `stated_at`.** `updated_at` is still when the platform stored the
  row. A row stored before 1.12.0 has no `stated_at` until its device births again.
- **After the i3X server restarts, a value a later birth restated is the birth's.** For a metric the
  historian holds and the device's last DBIRTH declared, the server now serves the newer of the two, by
  the device's clock. In 1.11.0 it served the historian's sample, even where a later birth had changed
  the value. A birth stored before 1.12.0 is never the newer, so until that device births again the
  server serves the sample, as before.

Ingestion and the database can be upgraded in either order: each works with the other's earlier
release.
