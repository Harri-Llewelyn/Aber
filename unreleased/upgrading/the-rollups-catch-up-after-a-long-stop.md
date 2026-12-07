### From 1.12.0, the rollups catch up after a long stop

Read this if the historian, or the whole stack, was stopped for more than a day before you upgrade.
Nothing on the site has to be changed.

From 1.12.0, when the historian comes back after a stop longer than the rollups' own refresh reaches,
a job finds the hours that hold readings and refreshes them in every rollup within about five minutes
([#1878](https://github.com/Harri-Llewelyn/Aber/issues/1878)). Before, those hours stayed a gap in
History's hourly and 5-minute views, though the readings were in the raw table.

- **It counts from the upgrade.** The job learns when each rollup last refreshed at its first run
  after the upgrade, so a stop that ended before the upgrade is not caught. If History shows such a
  gap, refresh its window by hand, as
  [When the platform cannot be reached](../../help/site/remote-gateways.md#when-the-platform-cannot-be-reached)
  shows, while the raw readings are still kept (14 days by default).
