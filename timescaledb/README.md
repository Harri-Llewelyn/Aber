# The historian's maintenance

**In short:** how Aber looks after the historian, the database that keeps every reading: how long
readings are kept, the summaries built from them, the cold archive and backups, and who may read
them. All of it is applied on every install and upgrade. Read this to change how long data is kept,
or to find out where old readings went.

The SQL in this directory is applied to the historian on every `helm install` and `helm upgrade`
(each a *boot* below; a restart of the historian pod alone does not run it) by the chart's
maintenance hook Job (`deploy/helm/aber/templates/jobs/timescaledb-maintenance.yaml`), from a
mirror the sync script keeps byte-identical to these files. [`init/`](init/) holds the one script
the postgres entrypoint runs, on an empty data directory only. The tests beside the SQL
(`test_*.py`) assert the roles' reach and the extension version against a running stack.

Each file states what it does. This document holds the reasoning: why the files run in the order
they do, the conventions they share, and the argument and evidence behind each decision. A line in
one of them that looks wrong should be checked here before it is changed.

## Why on every boot, and in this order

**Every boot, because initdb never reaches an existing database.** The postgres entrypoint runs
`init/` on an empty volume only, so a policy defined there could never change on a running stack.
Reconciling on every boot means the value in `values.yaml` is the policy. TimescaleDB's own job
scheduler is used rather than pg_cron, which runs inside the platform database and reaches this
one only over the read-only FDW link.

**Values arrive as psql variables, not rendered into the SQL.** The Job passes `-v name=value`
so the chart's copies stay byte-identical to these files, with the sync check behind them. Inside
a file, `SELECT set_config('aber.<name>', :'name', false)` hands each variable to PL/pgSQL as a
GUC: psql interpolates `:'var'` while lexing and does not descend into dollar-quoted strings, so a
`DO` block cannot read the variable directly.

**Before any file, the Job waits for the historian to run the chart's image.** It asks the
historian for `default_version` in `pg_available_extensions` every 5 seconds. It goes on once that
is the chart's TimescaleDB or later. That version is `$timescaledbVersion` at the top of the hook's
template, and `check-docs-drift.mjs` (check 186) holds it equal to the `FROM` line of
[`Dockerfile`](Dockerfile). The wait lasts at most `initJobs.waitTimeout` (600 seconds by default).
That leaves room for the historian to stop and start inside the 15 minutes `deploy/install.sh` gives
Helm. On timeout the Job fails, naming the version the historian offers and the one the chart
expects.

Why it waits: `helm upgrade` runs without `--wait`, so the hook can start while the old historian
pod still answers. There, `ALTER EXTENSION timescaledb UPDATE` finds nothing newer than the
installed version, and `extension.sql`'s own check passes. The new pod then runs the new binaries
on the old definitions, until the next upgrade. Seen on the dev cluster when TimescaleDB moved from
2.29.2 to 2.31.0. The dev loop rebuilds images under one tag, so it sets the historian's
`checksum/image` pod annotation (`timescaledb.podAnnotations`) to the rebuilt image's id. The
historian then restarts during `helm upgrade`, as a new image tag makes it restart on a real
upgrade. The install and upgrade rehearsals (`scripts/site-rehearsal.mjs`) assert the installed
version equals the one the image ships.

**The order, and what each position protects:**

1. **`extension.sql`**, first and in its own psql session. `ALTER EXTENSION timescaledb UPDATE`
   is refused once a connection has loaded the old version's library, so it cannot be appended to
   another file, and everything after it uses the API surface it updates.
2. **`statistics.sql`**, only when `databaseMetrics.enabled` and `databaseMetrics.statementStats`
   are both on. Gated on the same flag as the preload argument because the two halves are one
   decision: with the flag off the StatefulSet drops the library, and creating the extension would
   leave a view that raises on every read.
3. **`retention.sql`**, with the chunk interval, compression and retention values.
4. **`aggregates.sql`**, when `timescaledb.rollups.enabled`, with the three rollup retentions and
   `rollups.compressAfter`.
5. **`storage.sql`**, between `aggregates.sql` and `roles.sql`, and both halves are load-bearing:
   it reports on the rollups, so they must exist, and `roles.sql` grants on the view it creates.
   Run out of order the failure is an empty data-lifecycle panel on a fresh volume only, which is
   why `roles.sql` asserts the view exists rather than leaving it to be noticed.
6. **`cold_archive.sql`**, between `storage.sql` and `roles.sql`, because `roles.sql` guards its
   manifest grants on the table existing, and running the archive file after it would push those
   grants to the second boot. It takes no variables: every threshold cold archival reads lives in
   `system_settings` in the platform database and is re-read on each pass, which is what makes
   `archive.enabled` a control rather than a deploy-time decision. It is not inside the rollups
   conditional, because it touches no rollup, and the platform's archive self-check treats a
   reachable historian with no manifest as a mismatch.
7. **`physical_backup.sql`**, before `roles.sql`, which grants the exporter SELECT on the table
   it creates. It takes no variables and runs whether or not `timescaledb.physicalBackup` is on,
   and with the rollups off as well, because the backup sidecar waits for its table before the
   first backup and would otherwise wait forever.
8. **`roles.sql`**, last, because it grants on what every file above creates. Run first it fails
   with "relation telemetry_1h does not exist", and only on a fresh volume, which is the worst kind
   of ordering bug because every stack that already has the rollups passes. An empty BI password
   makes it skip a role rather than create one with a blank secret, so it needs no `if`.

**First-boot guards.** Several grants in `roles.sql` are wrapped in `IF to_regclass(...) IS NOT
NULL`, because on a fresh volume the object is created by a file that runs later in the same pass
or was once ordered that way; the grant then lands on the second boot. The exceptions are the
things `roles.sql` asserts instead: `storage_footprint` must exist, and the message says which
file did not run or ran late.

## `extension.sql`

**Why it exists.** Bumping the image tag upgrades the binaries and leaves the SQL-level extension
where it was, because nothing runs `ALTER EXTENSION ... UPDATE`. Postgres then loads the versioned
library matching the installed version, so the database goes on running the older release's
definitions inside the newer image, indefinitely and with nothing anywhere saying so. Measured on
a healthy stack before this file existed:

```
     name      | default_version | installed_version
 --------------+-----------------+-------------------
  timescaledb  | 2.29.2          | 2.29.1
```

`default_version` is what the image ships; `installed_version` is what the database is running.
The gap was the defect, and it widened on every bump.

**Why first, and why its own session.** The extension's API surface changes across a version
boundary: compression became columnstore, the entry points became procedures requiring `CALL`, and
the options changed shape. Verifying an upgrade path over a
database carrying the legacy settings assumes the extension updates at all, and that is what this
file guarantees before any of the others run.

**Idempotent, and quiet when there is nothing to do.** An extension already at `default_version`
draws a NOTICE and no work. On a fresh volume `init/` creates the extension at the image's own
version, so this is a no-op there by construction.

**And then it asserts the update took**, because the whole defect was that nobody was looking. A
successful `ALTER` that leaves the versions apart is not a state to carry on from, so the Job fails
and the upgrade with it. The message names the remedy for each way of arriving: if the image is
newer, the update did not take and the container needs a restart so no session holds the old
library; if the database is newer, the tag was rolled back below the installed extension, and an
extension cannot be downgraded, so the matching tag has to be restored. `docs/upgrades.md` says
what bumping the tag is expected to do.

## `statistics.sql`

**Why the historian needs it and the platform database does not.** `supabase/postgres` preloads
`pg_stat_statements`; the timescale image preloads `timescaledb` alone. So the historian was the
half with no server-side view of how long a write actually took.

**What it answers.** `aber_ingestion_write_seconds` measures a telemetry write from the client and
was the instrument that retired horizontal ingestion scaling as a roadmap item. It cannot
distinguish a slow disk from lock contention from a saturated pool, and the single-writer ceiling
is argued on exactly that distinction. These are the server-side series that can.

**Two halves.** `shared_preload_libraries` is a postmaster setting only the server's own command
line can set, so the chart appends `pg_stat_statements` beside `timescaledb` under
`databaseMetrics.statementStats`. This file creates the SQL-level extension, which the first half
does not imply. If the library is not loaded, an operator running this by hand against a server
started without it, creating the extension succeeds and every read of the view then raises; the
file checks first and says which half is missing rather than leaving that to a dashboard.

**No grant.** The view is world-readable, and whose statements a caller sees is decided by
`pg_monitor` rather than by a table privilege: without it a role sees only its own.
`metrics_reader` holds `pg_monitor` (`roles.sql`), which is what makes the exporter's view of it
complete.

## `retention.sql`

**The raw window is a table, not a setting.** `telemetry_raw_window` is one row: `raw_window`
(NULL keeps raw telemetry indefinitely), written from `timescaledb.retention.retainFor`, and
`archive_armed`, which the cold archiver reports on every run from the platform's
`archive.enabled`, a value this database cannot read. Until the archiver reports, it is false.
`cold_archive_report_armed()` is the archiver's only write here, `SECURITY DEFINER` so
`ingest_writer` can report without holding UPDATE on the window it must not change.

**Retention is a custom job, not `add_retention_policy()`.** TimescaleDB's policy drops on a timer
with no knowledge of the archive, and whether archiving is on is decided at runtime on the Cold
Storage page. `telemetry_raw_retention()` drops the oldest run of chunks that ended more than
`raw_window` ago and stops at the first one it may not drop: always, a chunk whose export is in
flight (a manifest row not yet verified); while archiving is armed, any chunk with no verified
manifest row. So an archive outage grows the volume, which the *Archive Backlog* alert reports,
instead of the window deleting what was never exported. Verified rows are stamped `dropped_at` in
the same transaction as the drop, as `cold_tier_drop_verified()` does. The manifest is read
dynamically because `cold_archive.sql` creates it after this file on a first boot. The old
TimescaleDB policy is removed on every boot so an upgraded stack converges.

**Parse first, act second.** A typo in either interval must stop the boot with a message naming
the setting, not leave the stack running with one policy applied and the other silently absent.
Several spellings of "no policy" are accepted (`never`, `off`, `disabled`, `none`, `false`, `0`)
because the value is typed into a values file by hand, and a rejected synonym would take the boot
down.

**Chunk interval.** Compression never touches the open chunk, so its span plus `compress_after`
is the raw data held uncompressed whatever the policy says. `set_chunk_time_interval()` applies to
chunks created afterwards; existing chunks keep the span they were made with.

**Columnstore, through the current API.** `segmentby = asset_id, metric_name` compresses one
series together, matching how the dashboard queries; `orderby = time DESC` matches the query order
and the supporting index. The columnstore API (TimescaleDB 2.18+) is used rather than the legacy
compression one: the entry points are procedures reached with `CALL` (`PERFORM` fails), and the
options are `enable_columnstore`, `segmentby`, `orderby`. The job still reports as
`policy_compression` and the hypertable state as `compression_enabled`, which the guard in the
file and the CI assertions read. The `SET` is issued only when compression is not yet enabled,
because re-issuing it with different `segmentby` columns raises once compressed chunks exist.

**Policies are removed and re-added, not `if_not_exists`.** With a policy already present at
different arguments, `add_*` emits a notice and does nothing, so a changed setting would appear to
apply and would not. The same reasoning is applied in `aggregates.sql`.

**Turning compression off leaves compressed chunks compressed.** Decompressing a history that may
be hundreds of gigabytes, unprompted, during a boot, is not something a configuration change
should do; off means "stop compressing new chunks".

**A retention shorter than compression is a warning, not an error.** Chunks would be dropped
before they were ever compressed, which is legal and almost certainly a mistake, but it is the
operator's data and the configuration does exactly what it says.

**`assets` is deliberately not covered.** It is small, holds one row per device, and
`telemetry.asset_id` references it; dropping an asset row would orphan history that has not aged
out.

## `aggregates.sql`

**Why rollups.** `public.telemetry` in Supabase is a postgres_fdw projection. The wrapper sends this
database a read's `WHERE`, and its `ORDER BY` and `LIMIT` only when its row estimate says the `LIMIT`
cuts. The foreign tables have no statistics, so a read naming a device never gets them, and every row
inside its time bounds crosses. A page of rows is read through `telemetry_page()` or
`telemetry_rollup_page()` (0315), which send their own bound.
The rollups serve trend queries (Grafana reads this database
directly and never crosses the FDW); `telemetry_latest` serves latest-value lookups. The CSV export
reads raw by default, because it is an export of observations, but may be asked for a rollup
instead, which is the only way to export a period the raw retention window has already dropped
(#160); `telemetry_horizons` is how it knows which resolutions still cover a range.

**The platform reads each table in fetches of a measured size.** postgres_fdw brings a foreign
table's rows across `fetch_size` at a time, one round trip to this database each, and 100 unless the
table says otherwise. A fetch holds all its rows on the platform at once, so a larger one saves
round trips and costs memory, the more so where the rows carry text. An export of 50,000 raw numbers
took 1.15 s at 100, 0.57 s at 1,000 and 0.43 s at 10,000. Of 50,000 texts of about 1 KB, it took
3.4 s at 1,000 holding 10 MB, and 3.0 s at 10,000 holding 43 MB.

- **The raw readings and the latest values fetch 1,000.** Their rows carry a reading's text: the
  exports read raw by default, and History reads a text's changes from it. The evaluator's read of
  the latest values was as fast at 1,000 as at 10,000.
- **The rollups fetch 10,000.** History reads them as numbers, and the state rollups send only the
  buckets that held more than one value. Their large reads took 13 to 29% less time at 10,000 than
  at 1,000, for at most 3 MB more.

The figures are in the migrations' README, *Each historian table is read at a measured fetch size
(0368)*.

| Foreign table | Rows a round trip | Set by |
| :--- | ---: | :--- |
| `timescale.telemetry` | 1,000 | 0368 |
| `timescale.telemetry_1m` | 10,000 | 0364 |
| `timescale.telemetry_5m` | 10,000 | 0368 |
| `timescale.telemetry_1h` | 10,000 | 0368 |
| `timescale.telemetry_latest` | 1,000 | 0368 |
| `timescale.telemetry_device_5m` | 10,000 | 0001 |
| `timescale.telemetry_device_1h` | 10,000 | 0001 |
| `timescale.telemetry_state_1m` | 10,000 | 0368 |
| `timescale.telemetry_state_5m` | 10,000 | 0368 |
| `timescale.telemetry_state_1h` | 10,000 | 0368 |

**`telemetry_latest` is a plain view, evaluated here.** A view on this side is evaluated on this
server, so Supabase receives one row per metric instead of a day of rows to discard. `DISTINCT
ON` is served by `idx_telemetry_asset_metric_time`, so the fleet-wide case is bounded by series
count rather than time window. Not a continuous aggregate: "the newest row" is not an aggregate
over a bucket.

**The rollups store SUM and COUNT, not AVG.** The 5m view is built from the 1m view and the 1h from
the 5m, and avg(avg) is wrong when buckets hold different numbers of samples; presentation views
compute `sum_double / NULLIF(n_double, 0)`. MIN and MAX are kept because the excursion is the
signal. `val_string` and `val_bool` are carried as `last()`: they are state metrics the alert
rules read. The views are created `WITH NO DATA` so a boot does not backfill years synchronously;
the refresh policy backfills in bounded increments. Real-time aggregation is on
(`materialized_only = false`) so a query sees the current bucket by unioning the materialised part
with the raw tail; without it a live dashboard trails by up to one schedule interval.

**A read that names many devices names their metrics too.** A read of `telemetry_1m`, `telemetry_5m`
or `telemetry_1h` that names more than one device names the metrics it wants as well. If it cannot,
it reads below the 1-minute rollup's watermark only, from a rollup that is materialised only, as
History's Overview does. The reason is the raw tail
([#1412](https://github.com/Harri-Llewelyn/Aber/issues/1412)). Past that watermark the read unions
raw telemetry, whose indexes are the primary key `(time, asset_id, metric_name)`, `time` alone, and
`(asset_id, metric_name, time)`. A read that names devices and no metric can be planned on the last
one. That index cannot reach a device's tail without its metric, so the scan walks every entry the
named devices have in the chunk, whatever the tail holds.

- **What the walk costs: the whole chunk.** Measured on a private historian (TimescaleDB 2.31 in
  2 GiB, 1-day chunks) holding 1,000 devices of ten metrics. The read asked for the last hour of all
  1,000, with the watermark 5 minutes behind, forced onto that plan. At 4.55 million rows in the
  chunk the tail read 54,000 buffers, every page of that index, and the read took 588 ms. At 9.15 million the planner read the chunk's heap end to end instead:
  94,000 buffers, 759 ms in all. History's Overview met the walk unforced on 2026-11-05, while it
  still read the series rollups: 79,003 buffers and 1.2 to 2.5 s, with the watermark 15 minutes
  behind.
- **It grows with the open chunk.** `timescaledb.retention.chunkInterval` sizes a chunk to about a
  quarter of the historian's memory. At the storage basis (1,000 devices of ten metrics at 1 Hz) in
  the chart's 2 GiB, the chunk is the 1-hour clamp: 36 million rows by its end. The walk would then
  read about four times the larger chunk measured, some 3 GB, more than that historian holds in
  memory. That is extrapolated, not measured.
- **Naming the metrics bounds it.** Each probe is then one series from the watermark on. On the same
  forced plan the tail read about 40,000 buffers at both sizes, one probe for each of the 10,000
  series, whatever the chunk holds. The read took 163 and 337 ms; the larger chunk's hour held four
  times the rows.
- **One device, or none, is fine.** One device's entries are a thousandth of the chunk: 2 ms forced.
  A read that names no device has none to walk, and reads the tail by time.
- **What the planner picks today.** On TimescaleDB 2.31, with these indexes, every read measured
  went through the primary key, at the tail's cost: 83 and 282 ms as shipped. That held for each
  series rollup, with the watermark current and behind, vacuumed, through a cursor as `postgres_fdw`
  sends it, and for the read History's Overview once made. The walk is still a plan the planner can
  choose, as it did for History's Overview, so the rule does not rest on an estimate.
- **Rejected: an index on raw `(asset_id, time)`.** It turns the walk into a range for each device:
  135 and 186 ms forced. It took 57 and 115 MB on the chunk at the two sizes, about 13 bytes a row
  against the 367 a raw row takes, and was built in 15 and 17 s. A batch of 500,000 readings took
  29.6 to 31.7 s without it and 29.8 to 33.8 s with it, within this laptop's noise and far below the
  storage basis's rate. Nothing Aber reads needs it, since each of its reads names its metrics or one
  device. Naming the metrics costs ingestion nothing.

**Who reads the series rollups, and what each names:**

| Reader | Names | Read by |
| :--- | :--- | :--- |
| `telemetry_carried()` (platform `0233`), and through it `telemetry_hour_of_day()`, `telemetry_carried_by_group()`, `derived_series()` and `derived_current()` | A list of devices and a list of metrics, both required | History's Device, Cell, Area and Metric tabs, a device's derived values, and the evaluator's derived metrics |
| `telemetry_changes()` (`0313`) | A list of devices and a list of metrics | History's text and flag charts |
| `export_telemetry()` (`0296`) | A list of devices and a list of metrics, both required | The export dialog |
| `telemetry_page_start()` and `telemetry_rollup_page()` (`0315`) | One device or none, and one metric or none | i3X's history and the AAS bundle's hourly part (one device each), and `/api/v1/telemetry` with a resolution, which no page calls |
| `telemetry_horizons` | No device: each rollup's oldest bucket | The export dialog, the AAS bundle and i3X |
| Grafana's *Rollup Bucket Coverage* panel | No device | *Stack & Ingestion Health*, every 30 seconds |
| `telemetry_gapfill()`, below | What its caller passes | Grafana and BI readers; nothing in Aber calls it |
| `/rest/v1/telemetry_1m`, `_5m` and `_1h` | What a client filters on | No page; an API client |

So no read Aber makes pays the walk today. The last two take whatever a caller names.
`check-docs-drift.mjs` (check 680) lists the platform's functions that read a series rollup, each
with the shape that keeps it bounded, and fails on a new one until it is listed there.

**`telemetry_horizons` reports what is there, not what the policy promises.** `retention.sql`
and the rollup policies say what will eventually be dropped; they say nothing about a stack
installed three weeks ago, which holds three weeks of raw whatever `retain_after` is set to. A
reader deciding "will this range come back empty?" needs the first, and only the database can
answer it. It is created after the rollups because it reads them: on a fresh historian they do not
exist until that section has run, and a view over a missing relation fails the whole Job
(`docs/incidents.md`). It is evaluated here for the reason `telemetry_latest` is: four rows cross
the FDW in one read. Over the projection the same answer is four reads: postgres_fdw sends each
`min()` as a remote `ORDER BY time` with no `LIMIT`, and the platform stops reading after the first
rows come back. Each `min()` is an index scan
per chunk (MergeAppend over the per-chunk time indexes), so the cost is the chunk count, not the
row count.

**Refresh policies.** `start_offset` is 25 hours because the refresh window must exceed the window
ingestion accepts a live reading in, `TELEMETRY_MAX_AGE_SECONDS` (24h): a smaller offset would leave
a late live reading in raw and in no rollup. A reading flagged `is_historical`, an edge node's replay
after an outage, may be up to `ingestion.historicalMaxAgeSeconds` (7 days) old, which the policies
do not reach; `refresh_requested_rollups()` below brings it in. It is cheap despite the width,
because TimescaleDB refreshes only the buckets its invalidation log marks as changed.
`end_offset` is one full bucket, so the policy never materialises a bucket still being written to;
real-time aggregation serves that bucket meanwhile. The 1h view refreshes on a five-minute
schedule, not hourly: its `end_offset` still holds back the incomplete bucket, so this costs
little and means a dashboard on the hourly rollup is never an hour stale. Rollup retention outlives
raw: `retention.sql` drops raw chunks (after 14 days by default, `timescaledb.retention.retainFor`)
while these keep shape, excursions and
state transitions far longer at a fraction of the size. A stop longer than the policies reach leaves
the hours before it to `refresh_requested_rollups()` as well (*After a long stop*, below).

**The rollups are compressed, and their chunk span is set.** `rollup_compress_after`
(`timescaledb.rollups.compressAfter`, 2 days) must be longer than the 25-hour `start_offset`: a
compressed bucket can still be refreshed, but compressing inside the refresh window would rewrite a
chunk on every refresh, so the file refuses a shorter value. The columnstore is segmented by
`asset_id, metric_name` as the raw hypertable is, so a dashboard's one-series read decompresses one
segment; a continuous aggregate's default segmentby is empty. It is set once, because re-issuing it
raises once compressed chunks exist, and turning the policy off leaves chunks already compressed as
they are. Each rollup's chunk span is set rather than inherited: TimescaleDB gives a continuous
aggregate ten times the raw chunk interval at its creation, which was 70 days on a stack older than
the sized raw chunks, and a chunk is compressed only once all of it is older than `compressAfter`.
The spans (1 day, 7 days, 30 days) put about a day of rows in a one-minute chunk at any fleet size;
a wider chunk already open keeps its span until it closes. The variable is optional, so a caller
that predates it leaves the rollups uncompressed. What compression measured is in
`deploy/k8s/README.md`.

**A late replay is refreshed by a job, from windows ingestion records.** When ingestion writes a
reading older than `ROLLUP_POLICY_REACH_SECONDS` (23 hours), it records the UTC hour holding it in
`rollup_refresh_requests`, one row per waiting hour, in the same transaction as the readings. The
two hours below the policies' 25 cover the widest bucket's alignment and the policies' schedules.
`refresh_requested_rollups()`, a TimescaleDB job every five minutes, refreshes each recorded hour in
all eight rollups, then deletes the row: `telemetry_1m`, `telemetry_5m` and `telemetry_1h`, then the
device rollups and the state rollups, each after the one it is built from. The windows come from
the readings, not from the appliance's outage report, so a third-party edge node's replay is
covered too. `scripts/check-docs-drift.mjs` (check 53) holds the reach, the job's list of rollups
and the window width to this file.

Real-time aggregation hides the gap until a rollup's watermark passes the replayed hour, because
a bucket above the watermark is read from raw. On a fresh historian nothing is materialised yet and
the watermark is -infinity, so a replay shows at once; the gap opens once the policies have
materialised later readings. `test_rollup_refresh.py` materialises an anchor reading first for this
reason.

- **Rejected: widening `start_offset` to 7 days.** `compressAfter` must exceed it, so the shipped
  2 days would have to move past 7, and every rollup would keep a week uncompressed instead of two
  days.
- **Rejected: reading TimescaleDB's invalidation log.** It is an internal catalog whose shape
  changes between releases.
- **Rows are claimed and committed before any refresh.** A reading committed during a refresh then
  records its hour again for the next run, rather than having its row deleted unseen. A run that
  fails leaves its rows claimed, and the next run takes them.
- **The procedure has no `SET search_path` and cannot catch a failed refresh.** Measured on 2.29.2,
  `refresh_continuous_aggregate()` refuses a procedure with a `SET` clause ("cannot be executed
  from a function") and an exception block ("cannot run inside a transaction block"). So every
  name in the body is schema-qualified, and splinter's finding is allow-listed.
- **`ingest_writer` holds INSERT on the table and nothing else.** Its `ON CONFLICT` names no
  target: measured, one naming the waiting index is refused without SELECT, and one naming none is
  not. The insert runs under a savepoint, so a missing table (the maintenance Job not yet run after
  an upgrade) costs the rollups those hours, counted in
  `aber_ingestion_rollup_windows_failed_total`, and never costs the readings. With
  `timescaledb.rollups.enabled` off, this file does not run, and the chart tells ingestion
  (`TIMESCALEDB_ROLLUPS_ENABLED=false`) to record nothing, so the counter only ever means a real
  failure.
- **Nothing older than the raw window is refreshed.** A refresh rebuilds every series' buckets in
  the window from raw. Over a range retention has dropped, it would keep the replayed series and
  delete every other.

Measured on 2.29.2, with the shipped settings (raw chunks compressed after 12 hours, rollups after
2 days) and 20 series reporting each minute:

| Step | Result |
| :--- | :--- |
| A reading 3 days late | Inserted into the compressed raw chunk, which becomes partially compressed |
| The three policies run | The rollups still lack it |
| The window refreshed over compressed rollup chunks | Works without decompressing. The chunks are left partial, and the compression policy recompresses them on its next run |
| The job, nothing waiting | 0.3 ms per run; 12 ms through the scheduler, worker start included |
| The job, one window | About 0.1 s |
| The job, 72 windows (a three-day replay) | About 6 s |
| The job, one window of 1,000 series sampled every 30 s (120,000 rows) | About 1 s |
| The job while another session spends 6 to 9 s refreshing the same rollup | No error and no wait |

The refresh rebuilds every series in the window, so a window costs the same however little of it
the replay holds; the cost grows with the fleet.
If a window was not recorded, `help/site/remote-gateways.md` ("Late data after an outage") gives the
refresh to run by hand, and Grafana's *Late Replay Missing From the Rollups* fires. The restore
rehearsal asserts the job is registered and scheduled after a restore; a dump carries it.

**After a long stop, the same job rolls up the hours before it.** A policy materialises a bucket
only once it has closed, so the last hour or two before a stop wait for the policy's next run. If
the historian stops for more than about a day, that run reaches back 25 hours from the restart and
misses them, and no later run reaches them. Real-time aggregation does not serve them either: the
watermark has moved past. Seen on the dev stack after a weekend: `telemetry_1h` lacked two hours that
raw and `telemetry_1m` held
([#1878](https://github.com/Harri-Llewelyn/Aber/issues/1878)).

So each run of `refresh_requested_rollups()` first calls `record_missed_rollup_hours()`. It compares
each policy's last successful run (`timescaledb_information.job_stats`) with the last one it saw,
kept in `rollup_policy_runs`. Where they are further apart than the policy reaches, it records the
hours between them that hold a raw reading in `rollup_refresh_requests`. The job then refreshes them
in every rollup, as it refreshes a late replay.

- **From an hour before to an hour past.** The hours run from an hour before the last seen run's
  window ended to an hour past the next run's start. A policy refreshes only the whole buckets inside
  its window, so this covers their alignment and a run of up to an hour. An hour already rolled up
  costs a refresh that finds nothing to do.
- **Only hours that hold a reading.** Each probe finds the next reading's hour, so the empty hours of
  a stop cost one probe in all, however long it was.
- **Any cause looks the same:** the whole stack stopped, the historian alone, its job scheduler, or a
  policy that failed for a day.
- **Every rollup, parents first,** whichever policy missed. The 5-minute and hourly rollups are built
  from the 1-minute one, so an hour refreshed in one alone would leave the others behind it.
- **Kept by rollup, not by job.** Each boot removes and re-adds every policy under a new job id. A
  policy seen for the first time records nothing, so a stop before the upgrade that brought this is
  not caught: refresh its hours by hand, as `help/site/remote-gateways.md` shows.
- **A failure to record is a warning** in the historian's log, and the job still refreshes the hours
  ingestion recorded. The block that catches it holds no refresh, which would refuse to run there.
- **Nothing moves a policy, so the compression rule holds.** `compressAfter` must still exceed only
  the policies' 25 hours. After a stop longer than `compressAfter`, the rollup chunk holding the
  stop's hours may be compressed by then. The refresh writes into it without decompressing, and the
  compression policy recompresses it, as for a late replay.

**Chosen: recording the hours, over refreshing the missed window directly.** Both were measured on a
private historian (TimescaleDB 2.31, the chart's 12-hour raw chunks, raw compressed after 12 hours
and the rollups after 2 days), with each stop planted as the policies leave one. A device sent ten
metrics, one of them text, every 30 seconds: 100 devices is the chart's sizing default.

| Case | The window refreshed directly | The hours recorded, then refreshed |
| :--- | ---: | ---: |
| Nothing missed, every five minutes | | 3 to 4 ms |
| A stop of three days, 100 devices | 2.7 s: eight refreshes over 50 hours | 0.42 s: three hours found in 0.05 s |
| A stop of three days, 1,000 devices | 5.8 s | 4.0 s: three hours found in 0.36 s |
| The scheduler stopped for two days while readings went on arriving, 100 devices | 36 s, 25 of them one transaction in `telemetry_1m` | 26 s: 26 hours found in 0.37 s, each committed alone |

- **A stop costs the hours that hold readings**, whatever its length. The window refreshed directly
  covered every hour of the stop, though each held nothing.
- **A stall costs what the policies would have spent**, either way. The hours recorded commit one
  at a time, so a run that is stopped keeps what it did, and no transaction holds a rollup for long.
- **One path, already proven:** the claim and commit, the raw window's floor, and the list of
  rollups parents first that check 53 holds are the late replay's.

**History's Overview counts each device's readings, from two rollups of their own.**
`telemetry_device_5m` is `sum(n_rows)` by device and 5-minute bucket, from `telemetry_1m`, and
`telemetry_device_1h` is the same by the hour, from `telemetry_1h`. The Overview draws a lane per
device of where readings arrived, and reading the series rollups for that grouped ten rows a
device a bucket on every read: 5 to 16 s for 1,000 devices over a day. These hold one.

- **Each reaches as far back as its source.** The 5-minute one counts `telemetry_1m`, kept 180
  days by default; the hourly one counts `telemetry_1h`, kept 5 years. Built from the 5-minute one,
  the hourly one would have stopped at 180 days too. Nothing shipped built that way, so the
  definition changes in place and needs no upgrade migration. A stack that ran the unreleased build
  has its hourly rollup and backfill row rebuilt on the next boot.
- **Materialised only** (`timescaledb.materialized_only = true`). A real-time read unions the raw
  tail, and with no metric named it walks the `(asset_id, metric_name, time)` index for every device:
  1.2 to 2.5 s measured for a tail with no rows in it. So the newest few minutes are not counted
  until the policy runs. `telemetry_coverage()` (0245) fills the hourly one's lag from the
  5-minute one, and History's Overview hatches the rest as not counted yet.
- **Their policies follow the series rollups':** refreshed every 5 minutes over the last 25 hours,
  compressed after `rollup_compress_after` (segmented by `asset_id`), and kept as long as the series
  rollup of their width (`rollup_5m_retain`, `rollup_1h_retain`), never less than the rollup each
  counts. `refresh_requested_rollups()` refreshes them too, after the series rollups.
- **They are created `WITH NO DATA`, and no boot fills them.** The policies count the last 25 hours.
  `backfill_device_rollups()`, a job every 2 minutes, counts one chunk older in each rollup a run
  and commits after each, until each reaches its own source's oldest bucket: a refresh over a range
  its source has dropped would empty it. `device_backfill_window()` is that step, a function of its
  inputs, and `device_rollup_backfill` holds a row a rollup: its source, its chunk, how far it has
  reached, whether it is done, and its last chunk's time. Its first chunk ends an hour inside the
  policies' 25 hours, as the state rollups' does: a policy refreshes whole buckets only, so it skips
  the hour it starts inside. Until 1.11.0 the first chunk ended where the policies start, and left
  that hour uncounted in the hourly rollup and up to 55 minutes of it in the 5-minute one (measured
  on a private historian). At the storage basis (1,000 devices of 10 metrics), measured on a
  private historian:
  - **5 minutes:** six hours of `telemetry_1m` a chunk (3.6 million rows) in 9.4 s, so 180 days take
    about a day.
  - **1 hour:** a week of `telemetry_1h` a chunk (1.7 million rows) in 3.9 s, so 5 years take about
    9 hours.
  - Both run in the same job, so a run is busy about 13 s of its 2 minutes until the hourly one is
    done, then about 9 s.
- **The job is `add_job`, as `refresh_requested_rollups()` is**: a Timescale License feature, like
  the continuous aggregates and their policies. #1173 counts the two rollups and this job.
- **`telemetry_device_coverage` says what each holds**: its reach, the backfill's (the policies'
  25 hours before its first chunk, or where retention drops buckets if that is later), its
  watermark, and whether its backfill is done. A `SECURITY DEFINER` function reads the catalogue,
  so the view costs no scan over postgres_fdw. `fdw_reader` may read the rollups and the view, and
  execute the function behind it. `test_device_rollups.py` holds the definitions, the policies, the
  backfill's window and the view.

**History's text and flag charts mark a bucket that held more than one value from three state
rollups of their own.** Past raw retention, History charts a text or a flag from the series
rollups, which keep each bucket's last value only, so an hour that flipped between two states read
as if it held its last value throughout. `telemetry_state_1m` holds, for each text or flag series
and minute, four aggregates that compose up the hierarchy. `telemetry_state_5m` is built from it,
and `telemetry_state_1h` from that, with the same aggregates of the aggregates.
`telemetry_changes()` (platform migration `0313`) reads them for the buckets older than raw.

| Column | What it says of a bucket |
| :--- | :--- |
| `any_true` | `bool_or(val_bool)`: the flag was true at some reading |
| `all_true` | `bool_and(val_bool)`: the flag was true at every reading. `any_true AND NOT all_true` is a bucket that held both values |
| `min_string`, `max_string` | The least and greatest text. `min_string <> max_string` is a bucket that held two values or more |
| `n_rows` | How many readings, summed up the hierarchy |

- **Why a family of its own.** A continuous aggregate's query cannot be altered, only dropped and
  created again, and one created again fills only from raw. Adding these columns to the series
  rollups would have lost every bucket older than raw: 180 days of `telemetry_1m`, 5 years of
  `telemetry_1h`. So the series rollups are untouched.
- **That, never how many.** A count of distinct values (`count(DISTINCT val_string)`) is accepted
  in a continuous aggregate, but summing it up the hierarchy is silently wrong. A count of changes
  needs `lag()`, and a continuous aggregate refuses window functions. So a mark past raw says "more
  than one value", and its `marked_values` entry is NULL. Measured on TimescaleDB 2.31.0.
- **Text and flag readings only** (`WHERE val_string IS NOT NULL OR val_bool IS NOT NULL`), so a
  number's readings cost nothing here.
- **Materialised only**, as the device rollups are. `telemetry_changes()` reads them only for
  buckets older than raw, where real-time aggregation would add nothing but a scan of the raw tail.
- **Their policies follow the series rollups'**: refreshed at each width's schedule over the last
  25 hours, compressed after `rollup_compress_after` (segmented by `asset_id, metric_name`), and kept
  as long as the series rollup of their width (`rollup_1m_retain`, `rollup_5m_retain`,
  `rollup_1h_retain`), so one chart setting governs both families. `refresh_requested_rollups()`
  refreshes them too, after the device rollups.
- **They are created `WITH NO DATA`, and no boot fills them.** `backfill_state_rollups()`, a job
  every 2 minutes, refreshes six hours of raw a run in the 1-minute rollup and then the same hours
  in the 5-minute and hourly ones, until it reaches the hour holding raw's oldest reading.
  `state_rollup_backfill` holds its progress, one row shaped as `device_rollup_backfill`'s, and the
  step is `device_backfill_window()`. Its first chunk ends an hour inside the policies' 25 hours:
  a policy refreshes whole buckets only, so it skips the hour it starts inside, and a first chunk
  ending where the policies start left that hour in neither (measured on a private historian).
- **The limit, said plainly in the help.** The family fills from raw, so on the day it ships it
  reaches back as far as raw, 14 days by default, and grows from there. The years of `telemetry_1h`
  already held get no marks. A site that needs every change for longer raises
  `timescaledb.retention.retainFor`, at raw's storage cost.
- **Cost**, measured over 8 days of raw on a private historian with 4 of 5 series states
  (2026-11-06): the 1-minute state rollup held about 70% of `telemetry_1m`'s rows, so on a fleet of
  mostly numbers it is the state metrics' share. The 1-minute refresh's raw scan roughly doubles
  (5.2 s and 5.6 s from empty); the 5-minute and hourly ones are cheap.
- **`fdw_reader` may read all three**, as it reads the device rollups. `test_state_rollups.py`
  holds the definitions, each column, the composition up to 1 hour, the policies, the backfill, a
  late replay, the grants and a second load of the files.

**`telemetry_gapfill()` carries the last observation forward.** Under report-by-exception a metric
that has not changed publishes nothing, so the aggregates emit one bucket in sixty for a steady
machine, and a gap means "unchanged", not "unknown". LOCF cannot live in the continuous aggregate
(TimescaleDB rejects gapfill inside a continuous definition, and filling is relative to a query
window). Nor does the function use `time_bucket_gapfill()`: that expands groups a query already
produced and cannot invent a series that returned no rows, which is exactly the case of a silent
device. The grid is built from the series list first and observations are joined onto it: the
series come from `telemetry_latest` (the ones silent throughout the window, which is the whole
point) unioned with any series whose raw history has been aged out but which still has rollup
buckets in range. The LOCF is the standard gaps-and-islands form in plain SQL. Source resolution
follows the bucket: the widest rollup no coarser than the bucket asked for, and raw only below one
minute. Each series is seeded with one lookup strictly earlier than the window, so a long silence
still fills. Buckets are aligned to the epoch, the grid `time_bucket()` uses, so a window that
opens mid-bucket still lines up with the rollup it reads from. `is_carried` distinguishes a
carried value from an observed one, so an alert rule can refuse to fire on a reading nobody took.
A caller that names many devices names their metrics too, by the rule above: the function passes
on what it is given.

## `storage.sql`

**A view rather than a Grafana query.** `hypertable_detailed_size()` takes one hypertable and a
continuous aggregate must be resolved to its materialisation hypertable first;
`hypertable_compression_stats()` raises on a hypertable with no compression policy, which is a
supported configuration; and postgres_fdw maps relations, not function calls. The view reports
bytes and horizons, never readings, which is what makes it safe to expose to a dashboard role that
may not read the historian's contents.

**The collector is `SECURITY DEFINER` and returns byte counts only**, so neither reader role has
to be widened to the hypertables. It is `STABLE`: it reads catalogs and writes nothing. PostgreSQL
grants EXECUTE to PUBLIC on creation, which let every role that can connect call it,
`powerbi_reader` included; the file revokes that on every boot and `roles.sql` grants it to the
roles that read the footprint.

**Two tiers, two opposite philosophies.** Hypertables are resolved through
`timescaledb_information.continuous_aggregates` rather than by guessing names. Plain tables are
enumerated by catalog rather than named, so a table added later appears without anyone
remembering: a size report that misses a table is wrong, where `roles.sql`'s allow-list is the
opposite choice for the opposite reason. TOAST is split out of the plain tables' figure so the two
tiers add up the same way `hypertable_detailed_size()` does.

**Three details that were each found the hard way.** The compression columns stay NULL where
there is no policy, because "not compressed" and "compressed to zero bytes" must not render the
same. The size call is wrapped, because a hypertable dropped between the catalog read and the call
should cost one absent row rather than an erroring panel. And the compression figures are two
scalars rather than a second `record` variable, because a RECORD cannot be reset with `:= NULL`,
so an exception handler would leave the previous hypertable's figures in place.

**Horizons come from chunk boundaries.** `range_start` and `range_end` are catalog metadata, where
`min(time)` would scan the hypertable. The result is the span the chunks cover, a slight
overstatement of the span the data covers. `collected_at` is stamped on the view so a panel can
tell a stalled maintenance job from a cached foreign scan.

**The self-check selects from the view once.** It resolves lazily, so a broken column reference
is found now rather than in a panel, and the historian always has at least the telemetry
hypertable, so an empty result means the catalog queries match nothing, most likely a TimescaleDB
upgrade renaming an information view.

## `cold_archive.sql`

**The invariant, and what it can and cannot do.** Cold archival is the move: a chunk is written to
Parquet on object storage, read back and verified, recorded in the manifest, and only then dropped.
One CHECK constraint enforces the order, `dropped_at IS NULL OR verified_at IS NOT NULL`, and a
second says verification cannot precede the export it verifies, which is cheap to state and
catches an exporter that stamps its columns in the wrong order. The constraint cannot stop
`drop_chunks()` being called, only stop the lie being recorded, which is why
`cold_tier_droppable()` exists and the exporter is required to select through it. The manifest
lives here because chunks are here; the dashboard reads it over postgres_fdw.

**What each column is for.** The key is the chunk, not a surrogate id: a chunk is the unit that
is exported and dropped, TimescaleDB names them uniquely within a schema, and it makes "have we
already done this one" a primary-key lookup rather than a policy. The time range is copied at claim
time rather than joined, because once the chunk is dropped `timescaledb_information.chunks`
forgets it existed, and a manifest that could no longer say which month an object holds would be
a catalogue of opaque filenames. `row_count` is counted before the export and compared after; the
verification step re-reads the object and checks it, which is what makes `verified_at` mean
something. `object_etag` is whatever the backend returned, recorded rather than interpreted:
evidence for a human comparing two systems. `last_error` is set when an attempt fails and cleared
when one succeeds; a row that has been sitting with an error for a week is the thing an operator
needs to see, and deleting failed rows would hide exactly that. Until `dropped_at` is set the data
is in both places, which is the only safe intermediate state.

**Eligibility and safety are two functions.** `cold_tier_candidates()` returns only fully elapsed
chunks, bounded on `range_end` rather than `range_start`, because Sparkplug data arrives late
routinely; already-claimed chunks are excluded whole, failed ones included, since a retry is an
operator's decision made by clearing `last_error`. `cold_tier_droppable()` is the only supported
source for what `drop_chunks()` may be pointed at, so the rule lives beside the data it protects.

**The drop is `SECURITY DEFINER`, and drops a prefix.** `roles.sql` revokes DELETE and TRUNCATE on
`public.telemetry` from `ingest_writer`, and `cold_tier_drop_verified()` is the one narrow
exception, owned by the superuser, whose body is the rule. It drops a verified prefix, not a set:
`drop_chunks(older_than => X)` is a boundary and drops every chunk older than X, so calling it once
per verified chunk would delete never-exported chunks before it. TimescaleDB offers no "drop
exactly this chunk", so the boundary is computed by walking the chunks oldest-first and stopping at
the first that is not verified. The manifest rows are stamped first, inside the same transaction as
the drop: if the drop fails the stamp rolls back with it, and if the stamp fails nothing is
dropped. The one ordering that cannot happen is rows gone with no record of where they went.

**The self-check exercises the invariant rather than trusting it.** A constraint dropped by a
hand-edited database looks exactly like one never added. It probes that dropped-without-verified
and verified-without-exported are refused, and that the whole ordered sequence is accepted, because
a guard that admits nothing is as broken as one that admits anything and would stop archival dead
rather than loudly. The probe is rolled back, so no fictional chunk names land in the catalogue.

## `physical_backup.sql`

**The database's own copy of what pgBackRest did.** pgBackRest keeps the authoritative record in
the repository, where the exporter cannot reach it. The `pgbackrest` sidecar
(`pgbackrest/historian-backup.sh`) calls `physical_backup_record()` over the pod's socket after
every run, failed runs included, passing `pgbackrest info --output=json`. The function takes the
newest backup's label and sizes from that document, so a row records what pgBackRest actually took:
a differential asked for on an empty repository is recorded as the full it became. `check` rows
are the archive check the sidecar runs at start and are never counted as a backup.

**The exporter reads it, nothing writes to it but the sidecar.** EXECUTE is revoked from PUBLIC
because PostgreSQL grants it on creation; the sidecar connects as the superuser. Rows older than
90 days are deleted on each call, which bounds the table without a policy job. The alert's clock
falls back to the first recorded run, then to the server's start, so a stack that has just
switched backup on is not reported as a day late.

**The schedule is two questions the sidecar asks on each pass of its loop,** every `pollSeconds`
(60 by default). `physical_backup_missed_slot()` returns the latest daily slot at `hourUtc` when no
`full`, `diff` or `incr` run started at or after it, so a slot missed while the pod was down or the
host was suspended is taken late, once.
A failed run is that slot's attempt: retrying on every check would fill the table with failures,
and reporting a failing backup is Historian Backup Stale's job. `physical_backup_type()` names the
type: full on `fullOn`, or whenever the repository's newest full stopped more than seven days ago,
so a missed Sunday does not leave differentials building on a full that `retainFull` can never
expire. Both are SQL rather than shell so `test_physical_backup.py` can ask them about any moment
in a rolled-back transaction; both are revoked from PUBLIC. The Backups page repeats both rules to
say when the next backup is due (`frontend/src/utils/historianBackupSchedule.js`), and
`scripts/check-mirror-drift.mjs` runs that copy at each rule's boundary.

**What the Backups page reads.** `physical_backup_schedule` is one row, the `hourUtc` and `fullOn`
the sidecar started with (`physical_backup_record_schedule()`), so the page can say when the next
backup is due. `physical_backup_requests` holds the backups the page asked for: the backup service
inserts one through `physical_backup_request()` when it claims a requested platform backup, one
waits at a time (a partial unique index), and the sidecar's loop claims it on its next pass
(`physical_backup_claim_request()`) and takes a differential; the first run recorded after the claim
is its answer. `pollSeconds` is at most 60 because the page says a requested backup is taken within
a minute; values-dev.yaml sets 10, so the stack lane's wait for one more pass is short. All three
gates are superuser only. The platform maps the three tables as foreign
tables (archived migration 0157), and `fdw_reader` may read them, granted in `roles.sql` because this file
runs before `roles.sql` creates the role on a fresh volume.

**The platform database has a copy.** Migration `0173` declares the runs table, the schedule table
and the four functions the sidecar calls in the platform database, for its own pgBackRest stanza
(`supabaseDb.physicalBackup`), with these bodies. `scripts/check-mirror-drift.mjs` fails when the
two differ, so a change to a rule here is a new migration there too. The repository the two stanzas
share is `timescaledb.physicalBackup.repo`.

## `roles.sql`

**Each block is the authority on its role's reach.** Grants are re-issued and revokes re-issued
on every boot, so the file describes what the role can do now rather than how it was first set
up. Roles are CREATEd then ALTERed rather than dropped and recreated, because dropping fails while
any session is connected as the role, and ALTER also rotates the password on every boot. The
reader passwords default to empty so the file still runs against a caller that has not been taught
to pass them, and each such role then skips itself rather than being created with a blank
password; the writer and FDW passwords are required, because the only alternative credential for
those callers is the superuser.

### `powerbi_reader`

May read the three rollups and nothing else: not raw `telemetry`, not `telemetry_latest`, not
`assets`. A continuous aggregate is a view executed with its owner's privileges, so the reader
needs no privilege on `telemetry` even with real-time aggregation on. The allow-list names each
view rather than using `GRANT SELECT ON ALL TABLES IN SCHEMA public`, which would sweep in
`telemetry`, `assets` and every future table the moment it is created; the excluded objects are
revoked explicitly rather than merely left ungranted, and default privileges are revoked so future
tables do not become readable either. `test_bi_reader_grants.py` asserts both halves.

### `grafana_reader`

A second role rather than a wider `powerbi_reader`: Power BI is an external business tool that
should see aggregated buckets only, and Grafana is an internal console whose job is the raw
signal. Still read-only. It reads the rollups, raw telemetry, `telemetry_latest`, `assets`, the
archive manifest (for a panel on the historian datasource; no FDW session opens as this role, since
Supabase maps PUBLIC to `fdw_reader` and `postgres` to the historian's superuser, the mapping the
SECURITY DEFINER `cold_storage_rows()` reads through), `telemetry_gapfill()` (how a
report-by-exception series must be read), the storage footprint and its function, and `pg_monitor` for the I/O panels.
The footprint is not granted to `powerbi_reader`, because the size of the telemetry is an
operations question.

**`WITH INHERIT TRUE` is load-bearing, and it was missing.** PostgreSQL 16 moved inheritance onto
the grant, fixed from the member's `rolinherit` at grant time, and this role is NOINHERIT, so the
membership was recorded with `inherit_option = false` and did nothing. Measured: the role held the
membership, `pg_has_role(..., 'usage')` was still false, and none of the other backends' query
text was visible. The shipped `pg_stat_io` panel did not notice, because `pg_stat_io` is
world-readable; the next panel that genuinely needed `pg_monitor` would have returned empty.
`ALTER ROLE ... INHERIT` does not revise an existing grant, so the grant itself has to say so.

**EXECUTE on `storage_footprint_rows()` is a separate grant** because SELECT on a view does not
imply it: a function called in a view body is checked against the calling role.

### `metrics_reader`

The postgres_exporter sidecar, and the only role in the file with no password. That is its
security argument rather than an omission: `pg_hba` admits the network with `hostssl ...
scram-sha-256`, so a role with no password cannot authenticate from anywhere but loopback, where
`trust` matches. The exporter is a sidecar in this pod and reaches 127.0.0.1 through the shared
network namespace; nothing off the pod can present this role at all. That is what makes
`pg_monitor`, a role grant rather than the narrow views the Grafana reader gets, the proportionate
answer: broad over statistics and reachable from nowhere. The password is set to NULL on every
boot, not merely at creation, because a password set by hand would open the network path. The
role is INHERIT, unlike the others, and its `pg_monitor` grant carries `WITH INHERIT TRUE` for the
reason above; without it the exporter runs, reports `pg_exporter_last_scrape_error 0`, and
silently serves no WAL series at all, one of the figures the exporter was added to provide.

**The storage footprint is not covered by `pg_monitor`.** That grant reaches the server's own
statistics views and stops there; `public.storage_footprint` is a view in this database and needs
its own SELECT, plus EXECUTE on the function in its body. The exporter's custom queries read it,
and scraping it is what turns a point-in-time table into the growth rate an operator can alert on.
`public.physical_backup_runs` is granted the same way, guarded on the table existing, for the
backup clock the Historian Backup Stale alert measures from.

### `ingest_writer`

The ingestion daemon, the process most exposed to the plant network. The grant list is measured,
not reasoned: every line was determined by running the daemon's two statements as a probe role
and removing privileges until they broke. `assets` needs INSERT, UPDATE and SELECT; `telemetry`
needs INSERT and SELECT. SELECT is required because both statements carry `ON CONFLICT`, and
inferring the arbiter index needs SELECT on the target. So the role is append-only, not
write-only: it can add rows and cannot change or remove one, which the self-check asserts in both
directions. The hypertable grant reaches the chunks (verified by a probe insert failing a foreign
key named on a chunk). DELETE and TRUNCATE are the two revocations that make "append-only" true,
so they are named; the rollups are revoked by name as derived data this writer has no business
reading.

**Cold archival runs as this role.** The exporter writes the manifest, so it holds INSERT and
UPDATE there, and still no DELETE on the manifest and nothing on telemetry beyond INSERT. Dropping
an archived chunk goes through `cold_tier_drop_verified()`, which is `SECURITY DEFINER` so the
daemon can ask for a drop the manifest has verified without holding DELETE. It also reports
whether archiving is on, which decides what the retention job may drop.

**It records a late replay's windows, and cannot read them back.** It holds INSERT on
`rollup_refresh_requests` alone, which the self-check asserts both ways; why that is enough is under
`aggregates.sql`.

### `fdw_reader`

What Supabase's foreign tables connect as. Read-only, and only the projection: `telemetry`,
`telemetry_latest`, the three rollups, `telemetry_horizons`, `storage_footprint` and the three
physical backup tables the Backups page reads. Nothing on
the Supabase side writes through the FDW, so INSERT would be a grant with no caller. Without this
role the public user mapping runs as the historian superuser, so a widened local grant or a new
foreign table would inherit superuser reach.

**The horizons grant fails silently at the dashboard when absent.** The Supabase-side view is
`security_invoker`, so the remote query runs as this role; the export dialog swallows a failed
horizons lookup and labels every resolution "reach unknown", which is indistinguishable from a
stack that has not answered yet. Found in a browser, not by a test, which is why the self-check
now asserts it.

### The self-checks

Each one guards against a failure that nothing downstream would report. A grant that silently did
not apply is indistinguishable from one that did until a BI tool connects days later.
`grafana_reader` is checked in the other direction, that it can read every object the shipped
dashboard queries, because "Database Connection OK" is a CONNECT test and says nothing about
whether a panel can run, which is how four broken panels once went unnoticed. `ingest_writer` is
checked both ways, because "can insert" passes on a role that is secretly superuser and "cannot
delete" passes on a role that cannot do anything at all. `storage_footprint` must exist, in a
separate check so the message names the cause: `storage.sql` did not run, or ran after this file.
And every `pg_monitor` membership is asserted inherited, because one that is held but not
inherited passes `pg_has_role(..., 'member')`, lets the exporter start and the scrape succeed, and
leaves the series that needed the privilege simply absent. `metrics_reader` is also asserted to
have no password, since it holds `pg_monitor` precisely because it was reachable only from
loopback.
