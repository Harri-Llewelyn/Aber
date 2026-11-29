### From 1.11.0, History's Overview no longer misses an hour of older readings

Read this if your site ran a release before 1.8.0 and then upgraded to 1.8.0, 1.9.x or 1.10.0. A site
installed at 1.8.0 or later needs nothing: it had no readings in the hour that was missed. Nor does a site
that upgrades from a release before 1.8.0 straight to 1.11.0.

When the historian first counted older readings for History's Overview, after the upgrade to 1.8.0, it
missed up to an hour: the hour 25 hours before the count began. Overview shows that hour as no readings,
though the readings are there and the Device tab's charts show them. From 1.11.0 the count starts an hour
later, so a new count misses nothing. A count that has already run does not run again, so it keeps the
gap.

**Count that hour once, after the upgrade.** The historian keeps when the count began, as the start of its
`backfill_device_rollups` job. This command finds the hour from it, and counts the hour in both of
Overview's rollups:

```bash
kubectl -n aber exec -i statefulset/timescaledb -- psql -U postgres -d postgres <<'SQL'
DO $$
DECLARE
  missed timestamptz;
BEGIN
  SELECT time_bucket('1 hour', initial_start - interval '25 hours') INTO missed
    FROM timescaledb_information.jobs WHERE proc_name = 'backfill_device_rollups';
  CALL refresh_continuous_aggregate('telemetry_device_5m', missed, missed + interval '1 hour');
  CALL refresh_continuous_aggregate('telemetry_device_1h', missed, missed + interval '1 hour');
  RAISE NOTICE 'counted the hour from %', missed;
END $$;
SQL
```

It prints the hour it counted, such as `counted the hour from 2026-10-14 09:00:00+00`, and takes a few
seconds. Running it again changes nothing. It does not start the count over, which would take up to a day
on a large site.
