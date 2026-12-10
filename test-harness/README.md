# Test harness

**In short:** the tests that need a whole running Aber rather than one part of it, and the load
generator that measures how much it can take. Read this to run or add one of those tests.
[`docs/testing.md`](../docs/testing.md) lists every test.

Fixtures and suites that need the assembled stack rather than a module.

| File | Purpose |
| :--- | :--- |
| [`Dockerfile`](Dockerfile) | The `test-runner` image: the ingestion image plus `jsonschema`, the AAS suites and the load generator |
| [`requirements.txt`](requirements.txt) | The Python packages the unit lane's tests import and no image ships, pinned exactly |
| [`load_generator.py`](load_generator.py) | Synthetic Sparkplug load, and the report that says what gave way |
| [`test_load_generator.py`](test_load_generator.py) | The generator's arithmetic — the part that decides what a run reports — and its behaviour as a Sparkplug edge node: `seq`, rebirth, primary host, buffer and replay |
| [`test_load_generator_payloads.py`](test_load_generator_payloads.py) | Its Sparkplug payloads, read back with the real protobuf module: bdSeq, NDEATH without `seq`, a timestamp on every metric, `is_historical` |
| [`sparkplug_tck.py`](sparkplug_tck.py) | Eclipse's Sparkplug TCK against an ingestion instance: the Host Application profile's six tests, and what each reports that is not a pass ([*The Sparkplug TCK*](#the-sparkplug-tck)) |
| [`test_sparkplug_tck.py`](test_sparkplug_tck.py) | That driver with no broker: its verdict on a summary, the prompts answered from the stack's record, the release unpacked only when both sums match |
| [`test_sparkplug_tck_retry.py`](test_sparkplug_tck_retry.py) | That driver starting a test once more only when it asked nothing: a second stall fails the run, a test that answered a prompt is never started again, and none is once the run's budget is spent |
| [`test_sparkplug_tck_devices.py`](test_sparkplug_tck_devices.py) | That driver's answer after the edge node's death: every device of the gateway reads OFFLINE, its change recorded during the test |
| [`sparkplug_tck_broker.py`](sparkplug_tck_broker.py) | The same TCK against the broker Aber ships: the MQTT Broker profile's CompliantBrokerTest ([*The MQTT Broker profile*](#the-mqtt-broker-profile)) |
| [`test_sparkplug_tck_broker.py`](test_sparkplug_tck_broker.py) | That profile with no broker: the conf and document it judges, the listener check, its verdict on a summary |
| [`sparkplug_tck_edge.py`](sparkplug_tck_edge.py) | The same TCK against the gateway appliance's flows: the Edge Node profile's seven tests ([*The Edge Node profile*](#the-edge-node-profile)) |
| [`test_sparkplug_tck_edge.py`](test_sparkplug_tck_edge.py) | That profile with no broker: the user directory it renders, its calls to the editor, a test's start and births, its own client id, its verdict on a summary |
| [`test_log_pipeline.py`](test_log_pipeline.py) | A drop is countable in Prometheus *and* readable in Loki, for the same device |
| [`aas_fixture.py`](aas_fixture.py) | The device both AAS suites provision and assert against |
| [`test_aas_fixture.py`](test_aas_fixture.py) | That device against a PostgREST that answers from a list: one that cannot be finished is removed, and a teardown removes its own rows alone |
| [`aas_conformance.py`](aas_conformance.py) | IDTA's own test engine against aas-api: the AAS and Submodel Repositories' read profiles, what passes, and why the rest fails |
| [`test_aas_conformance.py`](test_aas_conformance.py) | That verdict with no engine, from the engine's result tree: a recorded pass that fails, or a server error, fails the run, and a new pass is named |
| [`stack_exec.py`](stack_exec.py) | Reaching into the stack's own processes — `kubectl exec`, a Service taken off the network |
| [`test_stack_exec.py`](test_stack_exec.py) | The broker's verdict on a publish: a timeout is retried, and is never read as a refusal |
| [`stack_sign_in.py`](stack_sign_in.py) | Every stack suite's password sign-in: a 429 is waited out, then fails naming the status |
| [`test_stack_sign_in.py`](test_stack_sign_in.py) | That sign-in, with no stack: one wait then success, a 429 that outlasts the waits, a 400 handed back |
| [`csp-walk.mjs`](csp-walk.mjs) | The dashboard in a headless Chrome under its Content-Security-Policy: every page, an area plan and two 3D models, and each refusal the browser reports |
| [`frontend-delivery.mjs`](frontend-delivery.mjs) | How the dashboard's server sends its files: gzipped and kept a year under `/assets/`, a missing chunk 404, the index page `no-cache` |
| [`restore-rehearsal/`](restore-rehearsal) | The SQL a restore rehearsal seeds, snapshots and asserts |
| [`fixtures/`](fixtures) | `modelled-metrics.json`, the one rule five implementations answer in four languages; `device-derived-metrics.json`, the derived metrics a device has and why a schema may not name one, as the database, the dashboard and the AAS exporter answer it; `sparkplug-json-values.json`, how a JSON-encoded Sparkplug metric reads in ingestion and i3X; `payload-conformance.json`, what ingestion finds wrong with one DDATA payload, which the dashboard's Validate Payload answers the same way; `schema-builder-output.json`, what the dashboard's schema builders write (`enum`, `minimum`, `maximum`) and what ingestion finds in readings against it; `audit-event-classes.json`, the class of each kind of Audit Trail event, as the database's `audit_event_class()` decides it |
| [`auth-bootstrap.sql`](auth-bootstrap.sql) | The GoTrue-shaped fixture a stackless Postgres needs before the migrations apply |
| [`schemas/`](schemas) | The vendored IDTA AAS metamodel schema |

---

## The scale envelope

### The question this answers

*How many machines can it handle?* Until this harness ran, everything the repository could say
about that was adjacent to it. The hardware minimum was measured (`deploy/k8s/README.md`,
*Prerequisites → Hardware*). The historian's single-writer cost was measured too — about 4.1 ms a
write, implying roughly 240 messages a second — but before the writer thread existed, at a fleet
rate of 0.95 msg/s, which is 0.4% of it, and an upper bound extrapolated from 0.4% utilisation is
an estimate wearing a number's clothes.

So this is a load generator, and the deliverable is a named bottleneck rather than a headline
figure. The [Results](#results) carry both, dated.

### What it is not

**Not the demonstration simulator that was removed.** That was removed because a default install
ran it. Nothing here is in the chart's default path: `loadTest.enabled` is false, no `helm upgrade`
turns it on, and `scripts/load-test.mjs run` renders the Job's template, with its NetworkPolicies
when the layer is on, and applies them by itself. It also cannot do anything without a fleet and a
broker account that a separate, deliberate command provisions.

**Not playback.** The playback worker replays a capture at the capture's own timestamps, as one
publisher, under the replay lane. It answers "what did this gateway send", which is a different
question, and stretching it into a load generator would break the property that makes it
trustworthy.

### Running one

```bash
# 1. Provision the fleet: rows in the directory, one broker account per gateway, one Secret.
node scripts/load-test.mjs up --gateways 8 --devices-per-gateway 50

# 2. Run. Each step is <messages per second>x<seconds>, held and reported on its own.
node scripts/load-test.mjs run --plan 100x90,250x90,500x90,1000x90,2000x90 --soak 1200 --compress

# 3. Take it away. The broker accounts are deleted; the historian keeps its rows.
node scripts/load-test.mjs down          # --purge-telemetry deletes those too, then VACUUM FULL
```

**The load test runs with the NetworkPolicy layer on**, as a site runs. To install so on the dev
cluster, run `npm run dev:up -- --network-policy`. Under the layer, `run` applies the Job's own
policies with it: one for what the Job reaches, and one for each pod it reaches (the broker,
ingestion, the historian and the API gateway). They are not part of the release. `run` deletes them
when the Job is done, and names them if the Job's wait for ingestion never ends.

If a run is interrupted, its policies stay until `node scripts/load-test.mjs down`, another `run`, or
an `npm run dev:up` without `--network-policy`, which deletes them first. A policy left behind shuts
its pod to everything but the load test. The edges are in
`deploy/helm/aber/templates/networkpolicy.yaml`, beside the e2e Jobs'.

Two options change what a run does, and both are off by default:

- **`--soak <seconds>`** holds the last step of the plan that held, for that long, after the plan
  and before the verdict. It starts once the writer's queue has drained (up to five minutes), so a
  backlog the ramp left is not counted against it. *How the verdict is decided* says what it
  changes in the table.
- **`--compress`** calls `compress_chunk()` on every chunk the run wrote into, re-reads
  `chunks_detailed_size`, and reports compressed bytes a row and the ratio beside the uncompressed
  figure. The chunks are those whose range ends after the run started. On a development stack
  that is usually the current chunk, with whatever else was written in its range, so the figures
  are the chunks', over all their rows. Later writes into a compressed chunk still land.

- **`--restart-ingestion-at <seconds>`** restarts the ingestion Deployment that long into the first
  step, as an upgrade does, and times it to the new daemon's `Subscribed` line. After the run it
  counts the rows the historian holds for the fleet between the first and the last reading taken,
  and prints readings taken, stored and lost, and how many the edge nodes buffered, replayed and
  dropped. Use one step below the knee (`--plan 500x300`). The step containing the restart is
  marked, because the daemon's counters start again from zero; the comparison is the measurement.
  `--restart-hold <seconds>` scales ingestion to zero for that long instead, so the edge nodes hold
  that many seconds of readings. [`ingestion/README.md`, "Loss
  model"](../ingestion/README.md#loss-model) is what it measures.

`--compress` is the generator's, not a `down --compress-before-purge` on the launcher: the figure
belongs in the run's report, beside the uncompressed one, and the generator already holds the
historian connection and the run's start time. Compressing just before a purge would also make the
purge delete from compressed batches.

`down --purge-telemetry` deletes the fixture's rows one asset at a time, which frees no disk on its
own. So it then runs `VACUUM FULL` on every chunk written since `up`, and on each one's compressed
relation, and prints each relation's size before and after. Each is locked while it is rewritten,
so ingestion into the current chunk waits for it. After the 2026-09-23 run, the chunk held 13 GB of
deleted rows until a `VACUUM FULL` by hand.

`up` writes the rows as the database owner over `kubectl exec`, not through PostgREST: one
statement provisions two thousand devices, and the generated `sparkplug_id` of each row is the
identity the daemon resolves. The fleet is marked **`is_simulated`**, which is exactly what that
column means — telemetry generated rather than observed — so the dashboard tells it apart from
real machines without a flag of its own.

Each gateway gets **its own broker account**, issued with the same commands
`scripts/mosquitto-provision-gateway.mjs` sends, because that is the unit the broker authorises:
the gateway role's `%u` rule confines an account to `spBv1.0/+/+/<its own id>/#`. One connection per
gateway is also what keeps the *generator* off the critical path — a single socket's writes would
become the thing being measured.

The whole fixture shares one password. These accounts are issued and deleted by the same script
against a stack being deliberately loaded; a password each would have to travel to the Job as a
manifest rather than as one Secret key, and would protect nothing that outlives the run.

### What it measures, and where each number comes from

Every figure is a **delta between two scrapes of `ingestion-metrics:9108`**, taken after the step
has been held for `--settle` seconds. The settle matters: the writer's queue carries work over
from the previous step, and counting that against this one reports the wrong step as the first to
give way.

| Reported | Derived from |
| :--- | :--- |
| published/s | the generator's own count of `publish()` calls that returned success |
| received/s | `aber_ingestion_messages_total{msg_type="ddata"}`, summed over its `edge_node` series — what reached the daemon |
| written/s | `aber_ingestion_messages_written_total` — what the historian committed |
| rows/s | `aber_ingestion_metrics_written_total`, which is `written/s × metrics per message` |
| queue end | `aber_ingestion_write_queue_depth`, the gauge that answers the whole exercise |
| msg/txn | written ÷ `aber_ingestion_write_seconds_count` — how much batching the load earned |
| write mean | `aber_ingestion_write_seconds_sum ÷ _count` over the step |
| p95 | the bucket the 95th write falls in, over the step's bucket **deltas** |
| seq gaps | `aber_ingestion_sequence_gaps_total` for the fleet's edge nodes, in the verdict column when not zero |
| rebirths | NCMD rebirth requests the generator answered, beside the gaps |

**published, received and written are three different numbers and the gaps between them are the
findings.** published > received means the messages did not survive the broker — Sparkplug is
published at QoS 0, so a broker that cannot hand them to a slow subscriber discards them rather
than queueing forever. received > written means the daemon took them and did not commit them,
which its `aber_ingestion_messages_dropped_total{reason=...}` series explains by name.

**Storage is measured, then sized by arithmetic.** `chunks_detailed_size('telemetry')` is read
before and after the run, giving heap bytes, index bytes and chunk count for what the run actually
wrote, and from that a bytes-per-row figure. The report then states what a thousand devices at one
message a second would write in a day at that cost, before compression and retention — the bytes
are measured, the fleet and rate are a stated basis a reader can redo for their own.

The p95 is taken over bucket deltas rather than the raw buckets, and this is not fussiness:
Prometheus histogram buckets are cumulative since process start, so a quantile over the raw
buckets after a long ramp is dominated by the early cheap steps and reports a healthy p95 for a
step that was not healthy. `test_load_generator.py` pins it.

### How the verdict is decided

A step is **saturated** when the queue ends above 500 messages *and* deeper than it started. Both
halves are load-bearing — a deep queue that is draining is the previous step being paid off, not
this step failing.

A step is **generator-limited** when it published less than 95% of its target while the queue
stayed flat. Saturation and a generator that cannot push hard enough look identical from the
published rate alone; the queue is the only thing that tells them apart, and getting it backwards
inverts the finding from *the stack broke here* to *we could not push it that hard*. The run says
which, in those words.

A step that kept up is **sustained** only when a soak at its rate or above held. Otherwise the
table says how long it held: `held 90 s, not soaked`, or `held 90 s; the soak did not` at the rate
whose soak failed. The soak's own row reads `1200 s soak: ...`. The verdict's headline names the
evidence too: *Highest sustained rate* through a soak, or *Highest rate held* for a step's own
duration only. A 90 s step is not a soak: on 2026-09-23, 1,250 msg/s held its 90 s and then failed
a 20-minute hold, and a ramp alone would have overstated the envelope by 25 %.

### Ceilings that are arithmetic rather than measurement

These are readable from the code and hold whatever a run reports. A run's job is to show what they
feel like, and which is reached first.

| Ceiling | Value | What happens at it |
| :--- | :--- | :--- |
| `MAX_ENTITIES_PER_CACHE` | 1000 per cache, beyond the directory | Headroom for ids the directory does not hold. The refresher sizes each cache to the directory plus this, so the fleet is not a ceiling (#395); ids the directory lacks are. `aber_ingestion_cache_evictions_total` counts what it evicts |
| `TELEMETRY_QUEUE_MAX_MESSAGES` | 10 000 | The callback thread blocks for 5 s, then drops the DDATA as `reason="write_queue_full"`. While the historian is down it drops at once, as `reason="db_unavailable"` |
| `TELEMETRY_BATCH_MAX_MESSAGES` | 500 | One transaction carries at most this many messages, so batching stops helping above it |
| `DIRECTORY_REFRESH_SECONDS` | 5 | The whole directory is read this often; its cost grows with the fleet, on a thread the hot path does not share |

There are **three** caches — device, gateway and schema — each sized on every refresher pass to
what the directory holds plus that headroom: a key per device identity (a device with a
reported identity takes two), a row per gateway, and a device per schema entry. Until #395 the
capacity was a fixed 1000, and *Device count* below is what that did to a fleet past it.

The schema cache is the one to watch on a synthetic fleet, because the fixture attaches no schema
to anything. `AUDIT_PAYLOAD_REJECTIONS` is on by default, so every device's constraints are looked
up once per `SCHEMA_CACHE_TTL_SECONDS` (300) whether or not it has a schema — a round trip per
device, on the callback thread, five minutes apart. A real fleet with schemas attached pays the
same lookup; a fleet larger than the cache pays it per message.

**Sweeping device count** is `up` at a larger shape and running the same plan again — the caches
and the birth path are the only things that change, so the two runs are comparable:

```bash
node scripts/load-test.mjs down
node scripts/load-test.mjs up --gateways 8 --devices-per-gateway 200   # 1600 devices, over the cache
node scripts/load-test.mjs run --plan 250x120,500x120
```

Read `aber_ingestion_cache_evictions_total` across the run (the generator reports its delta per
step) and the births line it prints before the first step: those two are where device count shows
up, not the sustained rate.

### Reading the run honestly

* **The generator shares the node with the stack it loads.** That is stated rather than corrected
  for: an in-cluster generator competing for CPU is still a far better instrument than one
  publishing through a port-forward, which would measure the port-forward.
* **A publisher that falls behind abandons the backlog, it does not repay it.** More than a second
  of debt is given up and counted, because a burst catching up measures neither the target rate nor
  the limit. The abandoned count appears beside `generator-limited` in the table, and it is the
  number that says the harness ran out before the stack did.
* **Metric names, not aliases.** A real gateway usually births aliases and then sends the integers.
  Names are the larger and slower wire form, so an envelope measured on them holds for an aliased
  fleet.
* **Each device's timestamps never repeat.** `telemetry` is keyed `(time, asset_id, metric_name)`
  `ON CONFLICT DO NOTHING`, so a repeated millisecond loses its rows silently while the write path
  still counts them — which would make the storage figures flatter than the truth.
* **Each publisher is an edge node to the daemon.** It numbers its NBIRTH, DBIRTH and DDATA with
  one Sparkplug `seq` (an NBIRTH restarts it at 0, and it wraps from 255 to 0). It answers an NCMD
  `Node Control/Rebirth` with an NBIRTH and a DBIRTH per device, as an appliance does. So where the
  broker sheds, the daemon sees the gaps, counts them and asks for rebirths, throttled per node by
  `REBIRTH_REQUEST_INTERVAL_SECONDS`. Until 2026-10-08 the generator sent no `seq`, so that path
  went untested through a run that shed 56,871 messages.
* **Each publisher waits for the primary host, as an appliance does.** The Job passes the chart's
  `ingestion.primaryHostId`. Every CONNECT carries an NDEATH will with the next bdSeq; the NBIRTH
  waits for `online: true` on `spBv1.0/STATE/<id>`; a valid offline STATE ends the session, and the
  readings taken meanwhile are buffered in memory (`LOADGEN_BUFFER_LIMIT_MESSAGES`, two million
  DDATA by default) and replayed with `is_historical` after the next birth, at up to a fifth of the
  step's rate. Before stopping, the run waits up to 15 minutes for the buffers to empty. So a
  restart run measures the conformant path: the edge nodes hold the gap, and the broker's queue
  holds only the rebirth after it ([Restarts under load](#restarts-under-load)).

### Results

Measured 2026-09-23 on the development cluster, from the commands above, by the generator at
this commit. Every figure below is specific to that stack; the mechanism it names is not.

**The stack, as measured.** One k3d node (k3s v1.35.5) on Docker Desktop under Windows 11:
16 vCPU, 15.2 GiB, a virtual disk. Chart `aber-0.1.0`, TLS on for the broker and both databases.
The historian is TimescaleDB 2.29.2 on PostgreSQL 17.11 with a **1 GiB memory limit and stock
tuning** (`shared_buffers` 128 MiB, `synchronous_commit on`, chunk interval 7 days, compression
after 7 days, retention 90 days). The ingestion daemon has a 512 MiB limit and no CPU limit.
Mosquitto 2.0.22 at its defaults. The generator ran on the same node, as the method requires.

**The fleet.** 8 synthetic gateways × 50 devices = 400 devices, one broker connection per gateway,
10 metrics per DDATA, names not aliases.

#### The ramp

| target | published/s | received/s | written/s | rows/s | undelivered | queue end | msg/txn | write mean | p95 | verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| 100 | 100 | 100 | 100 | 1,000 | 0 | 0 | 4 | 5.63 ms | 10 ms | sustained |
| 250 | 250 | 250 | 250 | 2,500 | 1 | 0 | 4 | 4.65 ms | 10 ms | sustained |
| 500 | 500 | 500 | 500 | 5,000 | 3 | 0 | 4 | 4.13 ms | 10 ms | sustained |
| 1000 | 1000 | 1000 | 1000 | 10,000 | 7 | 0 | 10 | 9.36 ms | 25 ms | sustained |
| 1250 | 1250 | 1250 | 1250 | 12,501 | 0 | 11 | 21 | 16.5 ms | 50 ms | sustained *(90 s only — see the soak)* |
| 1500 | 1500 | 1500 | 1462 | 14,622 | 0 | 3,005 | 131 | 89.0 ms | 500 ms | queue growing |
| 1750 | 1750 | 1530 | 1486 | 14,865 | 16,521 | 10,000 | 500 | 331.6 ms | 500 ms | queue growing; broker shed 8,764 |
| 2000 | 2000 | 1248 | 1246 | 12,465 | 56,372 | 10,000 | 500 | 396.5 ms | 1000 ms | queue growing; broker shed 56,871 |

Each step held 90 s with a 15 s settle. `undelivered` is published minus received; `broker shed`
is the broker's own `broker_publish_messages_dropped` over the same window. The *(90 s only)* label
was added by hand from the soaks below; the generator now writes it (`--soak`).

#### The soaks

A 90 s step says whether a rate is reached; only a hold says whether it is kept.

| rate | held | written/s | queue start → end | write mean | undelivered | verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| 1250 | 20 min | 1226 | 78 → 1,050 | 20.5 ms | 27,302 (broker shed 27,299) | **queue growing** — the ramp's "sustained" did not hold |
| **1000** | **20 min** | **1000** | **3 → 7** | **9.24 ms** | **5** | **sustained** — this is the envelope's figure |

#### Where it breaks first

**The historian writer's single thread.** `historian-writer` is one thread taking one transaction
per batch, and with `synchronous_commit on` every commit waits on a WAL fsync. Its duty cycle —
transactions per second × mean write, arithmetic over the columns above, not a separate
measurement — reads:

| target | 100 | 250 | 500 | 1000 | 1250 | 1500 | 1750 | 2000 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| writer duty | 0.14 | 0.29 | 0.52 | 0.94 | 0.98 | 0.99 | 0.99 | 0.99 |

The queue starts to grow exactly where that reaches 1.0. Batching absorbs the rising rate for a
while (4 → 10 → 21 → 131 messages a transaction) until it hits `TELEMETRY_BATCH_MAX_MESSAGES` at
500, and past that point throughput *falls* — 1,486/s at a 1,750 target, 1,246/s at 2,000 —
because a 500-message transaction takes 330–400 ms and the queue behind it is being shed.

**It is not the hardware.** During the 1250 soak the whole namespace drew **0.86 of the node's
16 vCPU** (TimescaleDB 0.30, the generator 0.18, the daemon 0.11). Fifteen cores idle while the
queue climbed. More CPU, more nodes and a bigger historian container will not move this knee; a
second writer, or a commit that does not wait, would. That is a design decision, recorded here and
not made here. A quarter of the CPU did not move it either: see *On the minimum profile*.

**Beyond it the stack loses data with no counter to show it.** Telemetry is QoS 0. When the
daemon's MQTT thread falls behind, Mosquitto sheds for that subscriber, and the message never
reaches the daemon to be counted: every `aber_ingestion_messages_dropped_total` reason read **zero**
through every run above, including the one that lost 56,871 messages in 75 s. The only record is
the broker exporter's `broker_publish_messages_dropped`, which the *Broker Shedding Messages* alert
reads (`grafana/provisioning/alerting/alert-rules.yaml`), warning on any discard in five minutes
while the broker exporter is on. A growing queue is visible and recoverable; this is neither. It began at 1250 — 1.8 % of the
soak's traffic — well before the daemon's queue was anywhere near its 10,000 cap.

#### On the minimum profile

Measured 2026-09-23 (#409) on a node capped to the documented minimum: a k3d node created with
`--servers-memory 8g`, then `docker update --cpus=4`. The same chart, historian tuning, fleet
and plan as above, with the daemon carrying #395's cache sizing. The generator still shares the
node, so it takes its CPU from the four.

**10 metrics a message**, the ramp:

| target | published/s | received/s | written/s | rows/s | undelivered | queue end | msg/txn | write mean | p95 | verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| 100 | 100 | 100 | 100 | 1,000 | 0 | 0 | 4 | 6.21 ms | 10 ms | sustained |
| 250 | 250 | 250 | 250 | 2,500 | 1 | 0 | 4 | 4.77 ms | 10 ms | sustained |
| 500 | 500 | 500 | 500 | 5,001 | 3 | 0 | 4 | 4.43 ms | 10 ms | sustained |
| 1000 | 1000 | 1000 | 1000 | 9,995 | 11 | 6 | 10 | 9.21 ms | 25 ms | sustained |
| 1250 | 1250 | 1250 | 1250 | 12,501 | 0 | 3 | 31 | 24.53 ms | 100 ms | sustained |
| 1500 | 1500 | 1500 | 1473 | 14,732 | 0 | 2,924 | 500 | 336.92 ms | 500 ms | queue growing |
| 1750 | 1750 | 1471 | 1440 | 14,398 | 20,953 | 10,000 | 500 | 343.03 ms | 500 ms | queue growing; broker shed 16,654 |
| 2000 | 2000 | 1438 | 1433 | 14,331 | 42,191 | 10,000 | 500 | 344.0 ms | 500 ms | queue growing; broker shed 43,016 |

and a 20-minute soak at 1250: **sustained**, 1,250 written a second, queue 21 at the end, write
mean 24.3 ms, 8 undelivered.

**The knee did not move.** Up to 1,000 every step's write mean is within 0.6 ms of the 16 vCPU
ramp, 1,250 holds its 90 s on both, the queue grows at 1,500, and the broker sheds from 1,750.
The 1250 soak held here where it failed there, and that is not the smaller node doing better:
the writer's duty cycle read 0.98–0.99 at 1,250 on both, so whether that rate lasts 20 minutes
turns on the virtual disk's fsync latency on the day. 1,000 msg/s is the figure for both
profiles. CPU was not what broke: the node averaged 2.5 of its 4 vCPU through the 1250 soak,
generator included, and peaked at 3.0.

**2 metrics a message**, standing in for report by exception (#400), where a DDATA carries only
what changed:

| target | published/s | received/s | written/s | rows/s | undelivered | queue end | msg/txn | write mean | p95 | verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| 100 | 100 | 100 | 100 | 200 | 0 | 0 | 4 | 3.12 ms | 5 ms | sustained |
| 250 | 250 | 250 | 250 | 500 | 0 | 0 | 4 | 2.79 ms | 5 ms | sustained |
| 500 | 500 | 500 | 500 | 1,000 | 0 | 0 | 4 | 2.78 ms | 5 ms | sustained |
| 1000 | 1000 | 1000 | 1000 | 2,000 | 0 | 7 | 4 | 3.29 ms | 5 ms | sustained |
| 1250 | 1250 | 1250 | 1250 | 2,500 | 0 | 7 | 6 | 4.26 ms | 10 ms | sustained |
| 1500 | 1500 | 1500 | 1500 | 3,000 | 0 | 1 | 7 | 4.55 ms | 10 ms | sustained |
| 1750 | 1750 | 1750 | 1750 | 3,500 | 1 | 7 | 9 | 4.92 ms | 10 ms | sustained |
| 2000 | 2000 | 2000 | 2000 | 4,000 | 3 | 16 | 11 | 5.35 ms | 10 ms | sustained |

and a 20-minute soak at 2000: **sustained**, queue 24 at the end, write mean 5.04 ms, 28
undelivered. The node peaked at 3.3 of its 4 vCPU.

Above 2,000, a second ramp on 2026-09-24, the same node with the fleet provisioned afresh:

| target | published/s | received/s | written/s | rows/s | undelivered | queue end | msg/txn | write mean | p95 | verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| 2000 | 2000 | 2000 | 2000 | 4,000 | 12 | 0 | 9 | 4.09 ms | 10 ms | sustained |
| 2500 | 2500 | 2500 | 2500 | 5,000 | 0 | 9 | 18 | 6.99 ms | 25 ms | sustained *(90 s only — see the soak)* |
| 3000 | 3000 | 2723 | 2588 | 5,176 | 20,802 | 9,690 | 45 | 16.86 ms | 50 ms | queue growing |

and a 20-minute soak at 2500: **queue growing**, 0 → 9,538, with 2,454 written a second at a
write mean of 7.77 ms and the broker shedding 39,184 messages (1.3 %). The ramp's steps above
3,000 started on the backlog the 3,000 step left and measure nothing, and a test run on the host
overlapped the 3,000 step, so that row says only that the queue grew.

**For this shape 2,000 msg/s is the sustained figure and 2,500 the knee**: twice the messages of
the 10-metric figure, but 4,000 rows/s against 10,000. A message costs the broker, the daemon's
decode and the generator the same whatever it carries. Through the failed soak the writer's duty
cycle read 0.95, and the node's CPU averaged 3.3 of its 4 vCPU, reaching the cap, against 2.5 at
the 10-metric knee. So at this shape the minimum profile runs short of CPU and of writer at once,
and which gives first was not separated. On disk a row took 331–339 bytes at 2 metrics and
361–366 at 10.

#### Device count

Measured 2026-09-23 (#395) at a fixed 100 msg/s for 300 s, so the rate knee stays out of the
way: 8 gateways, fleets of 800 to 1,600 devices, the caches at their old fixed capacity of 1000.
Idle, the stack makes 1.3 PostgREST requests a second.

| Devices | Births | PostgREST req/s | Cache entries, device / schema | Evicted in the run, device / schema |
| ---: | ---: | ---: | ---: | ---: |
| 800 | 67/s | 3.7 | 813 / 804 | 0 / 0 |
| 1,000 | 125/s | 12.1 | 1,000 / 1,000 | 0 / 4 |
| 1,200 | 120/s | **117** | 1,000 / 1,000 | 60,152 / 31,492 |
| 1,600 | 100/s | **147** | 1,000 / 1,000 | 103,845 / 30,819 |

**Past the wall every message paid a directory round trip, and the rate envelope went with
it.** 100 msg/s still held. At 1,600 devices the rate steps wrote 207, 227 and 256 msg/s of 250,
500 and 1,000 offered, the broker shedding the rest (2,134, 25,346 and 72,870 messages) while
the callback thread waited on PostgREST: a quarter of the 1,000 msg/s measured at 400 devices.
The births were never the problem: 100 to 132 a second at every size.

The refresher now sizes each cache to the directory before filling it. The same 1,600 devices
afterwards:

| Offered | Written | PostgREST req/s | Evicted | Write mean |
| ---: | ---: | ---: | ---: | ---: |
| 100 msg/s | 100 | 16.6 (the schema lookups and the births) | 0 | 5.0 ms |
| 250 msg/s | 250 | | 0 | 4.9 ms |
| 500 msg/s | 500 | 7.3 across the three steps | 0 | 4.6 ms |
| 1,000 msg/s | 1,000 | | 0 | 15.1 ms |

Device count now costs memory and the refresher's read, one request per 1,000 rows every 5 s,
and not throughput. A fleet whose devices report their own identity takes two device-cache
keys each, so under the old cap it would have met the wall at 500.

#### Storage

Measured across 14.7 M rows of the 1250 soak: **366.8 bytes per row on disk, and 74 % of that
is index** (3,798 MiB of 5,152 MiB); the 1000 soak's 12.0 M rows read 369.3, the same picture. Uncompressed — every row written today sits in this week's chunk, and
compression runs after 7 days, so these runs could not read a compressed figure. `--compress` now
compresses the run's own chunks and reports one; it has not yet been run at this scale.

On that basis, a thousand devices at one message a second with 10 metrics each write
864 M rows and **295 GiB a day** before compression; one 7-day chunk of that is about 2 TiB, and
the 90-day retention holds thirteen of them. The bytes are measured; the fleet and rate are a
stated basis a reader can redo for their own. That was the configuration of the run: the chunk
interval is now sized to the fleet (#394) and the raw window is 14 days (#401), and
[`deploy/k8s/README.md`](../deploy/k8s/README.md), *What grows*, carries the current arithmetic
with the rollups beside it.

#### What the databases spend their time on

Measured 2026-10-04 on the same cluster with a fresh install: `pg_stat_statements` on both
databases after the install's conformance run (validate.py and the AAS and i3X suites), and again
across a 250 and a 500 msg/s step of this fleet, both sustained (write mean 6.7 and 10.0 ms).

**Ingestion barely touches the Supabase database.** Its work per message lands in the historian.
On the Supabase side the daemon's device-status and identity calls averaged about 1 ms each.

**Monitoring cost more than the load did.** Three readers, each changed:

| What | Measured | Now |
| :--- | :--- | :--- |
| Every `platform_health` alert query computed every condition, including the archive backlog's read of the historian's `storage_footprint`, and then kept its own | About 400 ms a query: 1,255 s of database time in the 10.5 hours after the install, more than every other statement together | `cold_archive_backlog_state()` answers `enabled = false` without reading the historian when archiving is off. With it on, it reads the manifest's newest verified range (about 20 ms) and falls back to `storage_footprint` only before the first verified export |
| PostgREST's probes requested `/`, which builds the OpenAPI document as `anon` | Three catalog queries, about 12 ms, on every 10- and 15-second probe | The probes ask the admin listener's `/ready` and `/live` |
| The historian exporter read `storage_footprint` twice on every 15-second scrape | About 130 ms each | `cache_seconds: 300` on both queries |

**Indexes.** After the conformance run and the load, 14 non-unique indexes had never been scanned.
Each is on a table of 8-16 kB, which the planner scans whole whatever indexes exist, so on a
development stack "unused" measures the table's size rather than the index's worth, and none was
dropped. Of the 25 foreign keys with no covering index, one matters at fleet size:
`devices.shadow_of`, which every device delete, archive and restore searches twice (the foreign-key
check and `shadow_follows_its_original()`). It has a partial index now. The others reference small
tables or serve rare administrative deletes. The largest, `audit_trail.changed_by`, would put an
index on the most-written table to speed a user deletion that its foreign key refuses anyway once
the user has audit rows. `index_advisor` proposed nothing for the 15 busiest application
statements; most are RPCs, whose bodies it cannot see.

**Left as it is.** Realtime's change poll (`realtime.list_changes`, about 4 ms, several times a
second) is upstream's price for the dashboard's live updates, over a seven-table publication.

#### Restarts under load

Measured 2026-10-09 on the k3d development node, with the fleet above (8 gateways, 400 devices, 10
metrics a message) and `--restart-ingestion-at 60`. Every run below buffered and replayed every
reading taken while the host was offline, with none dropped from a full buffer.

| Run | Broker queue | Gap | Buffered and replayed | Broker shed | Lost |
| :--- | :--- | ---: | ---: | ---: | ---: |
| `50x240` | 1,000 (Mosquitto's default) | 5 s | 232 DDATA | 0 | 0 |
| `500x300` | 1,000 | 5 s | 2,371 DDATA | 1,672 | 16,720 readings (1.1 %) |
| `1000x300` | 1,000 | 8 s | 4,779 DDATA | 11,604 | 115,840 readings (3.9 %) |
| `500x500`, `--restart-hold 150` | 1,000 | 155 s | 76,562 DDATA | 1,362 | 13,620 readings (0.5 %) |
| `500x300` | 20,000 | 8 s | 2,416 DDATA | 0 | 0 |
| `1000x300` | 20,000 | 6 s | 4,643 DDATA | 0 | 0 |
| `500x500`, `--restart-hold 150` | 20,000 | 156 s | 76,601 DDATA | 0 | 0 |

**What the default queue lost was the rebirth.** Every node births at once when the new daemon says
it is online, and the daemon records births at about 70 a second on its receive thread. The broker
shed for it within a second or two of the births, DBIRTHs included. Each gap then made the daemon ask
for another rebirth, three rounds at 1,000 msg/s. What the broker shed equals what was lost, to
within a message. The broker now queues 20,000 messages
([`ingestion/README.md`, "Loss model"](../ingestion/README.md#loss-model)); its peak working set did
not move (24.8 MiB, against 25.2 at the default). Taking the births off the receive thread is
[#791](https://github.com/Harri-Llewelyn/Aber/issues/791).

**The first restart run, before the shutdown was fixed, lost 960 readings at 50 msg/s.** The daemon's
signal handler blocked the network loop in a 2 s wait for its death certificate's acknowledgement,
which that loop could not read. That run also held a persistent broker session, which Sparkplug
forbids for a host and which is gone.

#### Not measured

* **Metric counts other than 10 and 2**, and the 2-metric shape on anything but the minimum
  profile, where its knee meets the CPU cap and the writer together.
* **Compressed storage of a load run's own chunk.** It has been measured on synthetic telemetry
  shaped like this (8.4 bytes a row, an upper bound on smooth values), with the rollups' bytes a
  row beside it, in `deploy/k8s/README.md`, *What grows*. `--compress` measures a run's chunk;
  no run at this scale has used it yet.
* **The recommended profile.** 8 vCPU / 16 GiB sits between the two nodes measured, which agree.

#### What the run found in the harness

Three faults, all fixed at this commit and all invisible without a real run: the generator matched
`msg_type="DDATA"` where the daemon writes `"ddata"`, so it read zero received messages while the
write path ran flat out and the unit fixture agreed with it; the launcher's `kubectl wait` raced
the pod's creation; and the report showed the undelivered gap without saying who dropped it.

---

## The Sparkplug TCK

**In short:** Eclipse's own test kit for Sparkplug 3.0 judges ingestion as a host application. CI
runs it in the k8s-validation job. Read this to run it by hand, or to see what it found.

The TCK (Technology Compatibility Kit) is an extension that runs inside a HiveMQ CE broker. It
checks every message against the specification's `tck-id` statements. Some steps need an operator,
and the TCK asks on a console topic. [`sparkplug_tck.py`](sparkplug_tck.py) plays that operator:

- it starts an ingestion instance on the TCK's broker, and stops it, as each test needs;
- it starts each test on `SPARKPLUG_TCK/TEST_CONTROL` and answers its prompts;
- it reads each test's summary from `SPARKPLUG_TCK/RESULT`, and fails on anything not recorded.

The script pins the TCK release and the HiveMQ image, each by its SHA-256. The TCK is EPL-2.0 and
HiveMQ CE Apache-2.0. Both run in CI and on a developer's machine only, and no image ships them.

### Running it by hand

You need Docker, and Python with `ingestion/requirements.txt` and the Sparkplug binding
(`npm run proto`). The driver stops the instance with SIGTERM, which Windows cannot send: on
Windows, run the last step inside the ingestion image instead.

1. Download the TCK, unpack it, and start HiveMQ CE with it. `unpack` refuses a download whose
   SHA-256 is not the pinned one.

   ```bash
   pin() { python -c 'import sys; sys.path.insert(0, "test-harness"); import sparkplug_tck; print(getattr(sparkplug_tck, sys.argv[1]))' "$1"; }
   curl -fsSL -o /tmp/sparkplug-tck.zip "$(pin TCK_URL)"
   python test-harness/sparkplug_tck.py unpack /tmp/sparkplug-tck.zip /tmp/sparkplug-tck
   docker run -d --name sparkplug-tck -p 127.0.0.1:1884:1883 \
     -v /tmp/sparkplug-tck/sparkplug-tck:/opt/hivemq/extensions/sparkplug-tck:ro "$(pin HIVEMQ_IMAGE)"
   ```

   It is ready when `docker logs sparkplug-tck` says `Eclipse™ Sparkplug™ TCK" version 3.0.0
   started successfully`.

2. Run the four tests that need only the broker:

   ```bash
   DB_PASSWORD=not-a-real-password SUPABASE_URL=http://127.0.0.1:9 \
   SUPABASE_PUBLISHABLE_KEY=not-a-real-key SUPABASE_INGESTION_KEY=not-a-real-key INGESTION_METRICS_PORT=0 \
   python test-harness/sparkplug_tck.py run --broker 127.0.0.1:1884 --host-id AberTCK \
     --tests SessionEstablishmentTest,SessionTerminationTest,MultipleBrokerTest,MessageOrderingTest \
     -- python ingestion/ingestion.py
   ```

   The instance warns that it cannot reach its databases. These four judge only what it does on
   the broker. Inside the ingestion image, mount the checkout, use `host.docker.internal:1884` as
   the broker, and run the same command.

3. Remove the broker: `docker rm -f sparkplug-tck`.

**EdgeSessionTerminationTest and SendCommandTest need a stack.** The driver makes its own gateway
and device there, asks for a rebirth through the API, and reads their status back. Give it
`--api`, `--apikey` and an Administrator's `--token`, and give the instance the stack's
databases. CI's step, *Sparkplug Conformance — Eclipse TCK, Host Application Profile* in
[`ci.yml`](../.github/workflows/ci.yml), is the recipe. It scales the stack's own ingestion to zero
while it runs, so on the dev cluster nothing is ingested meanwhile.

**The driver picks its own MQTT client id.** HiveMQ runs each client's extension work on one of a
few executors, one for each CPU it sees, chosen by a hash of the client id. EdgeSessionTerminationTest
connects the TCK's simulated edge node from the work it does for the driver's `NEW_TEST`. If the
driver and that edge node share an executor, the broker deadlocks and answers nothing more. On CI's
four-CPU runner they did. So `driver_client_id()` takes an id on another executor than the edge
node's, for every count from 2 to 64.

**A run stops early rather than wait.** No test starts after `RUN_BUDGET_S` (five minutes), or once
the TCK has sent no result even after `END_TEST`. A run that passes takes about two minutes.

**A test that asks nothing is started once more.** If a test's first prompt has not come within
30 s, the driver ends it, says so, and starts it again from `NEW_TEST`. A second stall fails the
run. A test that answered a prompt is never started again, so a real fault in ingestion still fails
at once. EdgeSessionTerminationTest and SendCommandTest are the two that wait for a first prompt.
No test starts again once the run's budget is spent.

The stall is the TCK's, in EdgeSessionTerminationTest. Its constructor births the simulated edge
node and device, and the TCK registers the test only when the constructor returns. If HiveMQ hands
the extension that DBIRTH first, the test never sees it. Then it never kills the device, and asks
nothing. CI's failing run of 2026-12-01
([46680219758](https://github.com/Harri-Llewelyn/Aber/actions/runs/46680219758)) shows the timing.
Its summary holds the three monitor results set late in checking a DBIRTH, and none of those set
early. So the TCK reset its monitor, as it does on registering a test, midway through that DBIRTH.
The race is not reported to the Eclipse Sparkplug TCK. When the driver moves to a later TCK
release, check whether EdgeSessionTerminationTest still births its edge node in its constructor:
if it no longer does, the retry below has nothing left to catch.

**CI keeps the evidence.** When a test fails or is started once more, the step uploads the
`sparkplug-tck-evidence` artifact. It holds HiveMQ's whole log, the instance's output, and the
driver's `--transcript`: each test's messages to and from the TCK, with times. In HiveMQ's log, a
stall of this kind shows the monitor's `*** DBIRTH ***` and not the test's `DBIRTH received`.

### What it found

Measured on 2026-11-30 with TCK 3.0.0 on HiveMQ CE 2026.5, on a laptop. The two tests that need a
stack are measured by CI's run.

| Test | Result |
| :--- | :--- |
| SessionEstablishment | Passes, but for `tck-id-message-flow-phid-sparkplug-clean-session-311`: it is the MQTT 3.1.1 statement, and ingestion connects with MQTT 5, which `-clean-session-50` tests |
| SessionTermination | Passes, but for `tck-id-host-topic-phid-death-payload-timestamp-disconnect-clean`: it is for a host that sends a DISCONNECT, and ingestion sends none |
| MultipleBroker | Passes, but for `tck-id-operational-behavior-host-application-multi-server-timestamp`: ingestion connects to one broker |
| MessageOrdering | Passes |
| EdgeSessionTermination | Passes, each prompt answered from the stack's record (below) |
| SendCommand | Passes, but for the eleven DCMD assertions: ingestion sends no DCMD, and a write path to the edge is [#311](https://github.com/Harri-Llewelyn/Aber/issues/311) |

`EXPECTED` in the script records each, with its reason. A fix that makes one pass fails the run
until `EXPECTED` moves with it, so the record cannot go stale. A test that fails one of
ingestion's own statements is listed in `FINDINGS` too, and its row here says **Fails**.

**MessageOrdering passes on the rebirth throttle.** Ingestion has no Reorder Timeout
(`tck-id-operational-behavior-host-reordering-param`, a SHOULD): it asks for a rebirth on the first
gap. The test's second gap gets no request only because `REBIRTH_REQUEST_INTERVAL_SECONDS` (300 s)
holds it back.

### How the prompts are answered

EdgeSessionTerminationTest kills the simulated device, then its edge node, and asks six times
whether the host marked each offline and each one's metrics stale. The driver answers from the
stack's record:

- **A device offline:** it reads OFFLINE, and the audit trail holds its change to OFFLINE during
  the test.
- **The edge node offline:** its gateway reads OFFLINE, with its change recorded, and its
  `last_heartbeat`, the host's clock, at the time of the NDEATH.
- **Every device of the edge node offline:** each device of the gateway is held to the rule for one
  device. A device that was already OFFLINE before the test, with no change recorded, fails it.
- **Metrics stale:** Aber keeps no staleness for each metric. A metric's value is held, and
  Uncertain, while its device or gateway is OFFLINE (`value_quality()` in
  [`i3x/address_space.py`](../i3x/address_space.py)). So each is answered as its device or gateway
  is.

The DDEATH prompts also ask for the payload's timestamp to be used. The stack records no time from
a DDEATH, so the driver does not judge that part.

SendCommandTest asks for a rebirth, which the driver requests as **Request Rebirth** does
(`request_gateway_rebirth()`). It then asks for commands that change a metric's value, and for a
device rebirth. Ingestion sends neither, so the driver ends the test there.

### What it leaves behind

The driver's gateway and device are removed at the end, by their pinned ids (`5f000000-…` and
`6f000000-…`). The historian keeps the readings MessageOrdering's simulated device publishes, and
the audit trail keeps every status change.

### The MQTT Broker profile

**In short:** the same TCK judges Aber's Mosquitto as a Sparkplug compliant MQTT Server. CI runs it
in the step *Sparkplug Conformance — Eclipse TCK, MQTT Broker Profile*, after the host tests.

[`sparkplug_tck_broker.py`](sparkplug_tck_broker.py) runs the profile's CompliantBrokerTest. The
test connects its own MQTT clients to the broker it is given, and checks four statements:

- publish and subscribe at QoS 0 (`tck-id-conformance-mqtt-qos0`) and at QoS 1 (`-qos1`);
- a retained message reaches a later subscriber (`-retained`);
- a CONNECT with a retained QoS 1 will is accepted (`-will-messages`).

**Its clients carry no username or password**, and the test has no parameter for one. Aber's broker
refuses an anonymous client. So `prepare` writes a broker with one change:

- the repository's `mosquitto/mosquitto.conf`, unchanged, with one listener appended (1885). Its
  `listener_allow_anonymous true`, new in Mosquitto 2.1, admits anonymous clients on that listener
  alone;
- the repository's roles, with a group for anonymous clients. Its one role reaches single-level
  topics (`+`), which the test's topics are and no platform topic is;
- the image the chart pins, read from `deploy/helm/aber/values.yaml`.

**This still judges the broker Aber ships:**

- `allow_anonymous false` stays in the global section, and the Dynamic Security plugin still
  authorises every client on every listener. With no group for the test's clients, the plugin
  denies them, and three of the four fail. So the test's messages go through the shipped plugin.
- The plugin decides by topic, client id and username, never by QoS or the retain flag, and 2.1
  checks no ACL on a will at CONNECT. So who the client is cannot change how QoS, retain or a will
  behave.
- No line of the conf touches those four features.

It does not judge who may connect or what each role may reach. `scripts/check-broker-config.mjs`
asserts that by delivery.

Before the test, `run` checks that the shipped listener (1883) refuses an anonymous client and the
appended one admits it. A shipped listener that admits one fails the run. The verdict is the
driver's: every assertion must PASS and all four must be reported. AwareBrokerTest is recorded as
not applicable ([`mosquitto/README.md`, *Judged by Eclipse's Sparkplug TCK*](../mosquitto/README.md#judged-by-eclipses-sparkplug-tck)).

To run it by hand, start HiveMQ as in step 1 of [*Running it by hand*](#running-it-by-hand), then:

```bash
docker network create sparkplug-tck-broker-profile
docker network connect sparkplug-tck-broker-profile sparkplug-tck
MOSQUITTO=$(python test-harness/sparkplug_tck_broker.py prepare /tmp/sparkplug-tck-mosquitto)
docker run -d --name sparkplug-tck-mosquitto --network sparkplug-tck-broker-profile \
  -p 127.0.0.1:1886:1883 -p 127.0.0.1:1887:1885 -v /tmp/sparkplug-tck-mosquitto:/cfgsrc:ro "$MOSQUITTO" \
  sh -c 'cp /cfgsrc/mosquitto.conf /mosquitto/config/mosquitto.conf && mkdir -p /mosquitto/data &&
    cp /cfgsrc/dynamic-security.json /mosquitto/data/dynamic-security.json &&
    chown 1883:1883 /mosquitto/data /mosquitto/data/dynamic-security.json &&
    chmod 0600 /mosquitto/data/dynamic-security.json &&
    exec /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf'
python test-harness/sparkplug_tck_broker.py run --tck 127.0.0.1:1884 --target sparkplug-tck-mosquitto:1885 \
  --shipped 127.0.0.1:1886 --anonymous 127.0.0.1:1887
```

Remove them with `docker rm -f sparkplug-tck sparkplug-tck-mosquitto` and
`docker network rm sparkplug-tck-broker-profile`. Measured on 2026-12-02 with TCK 3.0.0 on
eclipse-mosquitto 2.1.2-alpine: all four pass, and a run takes about 10 seconds.

### The Edge Node profile

**In short:** the same TCK judges the gateway appliance's flows as a Sparkplug edge node. CI runs it
in the step *Sparkplug Conformance — Eclipse TCK, Edge Node Profile*, after the broker profile. It
runs it again with metric aliases and batching on, in the step
*Sparkplug Conformance — Eclipse TCK, Edge Node Profile With Aliases And Batching*.

[`sparkplug_tck_edge.py`](sparkplug_tck_edge.py) runs the profile's seven tests against the flows in
[`forge/gateway-platform/appliance/`](../forge/gateway-platform/appliance). Here the TCK plays the
primary host, and the driver plays its operator. It reuses `sparkplug_tck.py`'s broker session, its
verdict and its `EXPECTED` rule.

**It runs the flows as an appliance runs them.** `render` writes a Node-RED user directory from the
appliance's `flows.template.json`, with each placeholder filled as `bootstrap.mjs` fills it. It also
writes the `gateway.env` that `docker-compose.yml` sources, with the TCK's host id as the primary
host. CI builds the appliance's image from its Dockerfile and runs it with the compose file's
command. Two things differ from an enrolled appliance, and the TCK judges neither:

- the broker node connects without TLS, because the TCK's broker has none;
- the editor has no login, and may stop and start the flows (`runtimeState`), because the driver
  does both.

**Why the steps are in k8s-validation.** No other job runs these flows. The stack's Node-RED runs the
tutorial flow, which publishes JSON. The playbook job converges an appliance with
`--skip-tags docker`, so no container starts there. The steps need no stack: the first builds the
image, and each starts its own broker.

**How the driver plays the operator:**

- Where a test watches the edge node connect, the driver stops the flows and starts them again after
  `NEW_TEST`. That is what a deploy does on an appliance. Stopping them is also how a test sees the
  node leave: the broker node sends the NDEATH as it closes.
- Where a test waits for a device's birth or data, the driver presses the flow's own inject for the
  example machine's reading (**▶ SEND A DEVICE READING**). For an NDATA it presses the heartbeat's.
- PrimaryHostTest starts with the node connected and waiting for its host. The TCK then moves its
  STATE through a wrong id, offline and an old timestamp.
- MultipleBrokerTest starts the node only once the TCK has put its host online, a second after
  `NEW_TEST`. The test counts a subscription to the host's STATE only after that, so a node started
  at once has subscribed too early to count, and
  `tck-id-operational-behavior-primary-application-state-with-multiple-servers-state-subs` fails.
- SendComplexDataTest ends itself only once every assertion has a result, and these flows send no
  dataset or template. So the driver ends it once the data has been sent.

**No optional group runs by default.** **store and forward** sends each metric as a name, a
timestamp and one value, with its datatype in the births. It sends no properties, templates or
datasets, and no aliases unless `METRIC_ALIASES` is on. The TCK's user guide asks for an optional
group in full only when the node uses it. Two of the TCK's results read as passes on
a node that sends none of them: `tck-id-payloads-template-definition-nbirth-only` passes on any
NBIRTH, and the statements about property sets pass with no properties.

**MultipleBrokerTest runs last, and each run needs a broker started afresh.** The test schedules its
steps seconds apart, and they still run after it has ended. For about seven seconds the TCK's host
goes offline and online again, and it is left online. A test started then takes that host as its
own, and skips what it would have watched. So the driver runs the tests in one order, whatever
`--tests` names, with MultipleBrokerTest last. It refuses to start a test while the host's last STATE
says online.

**The driver picks its own MQTT client id**, for the reason [above](#running-it-by-hand). Here it is
the TCK's host application that connects from the work HiveMQ does for the driver's `NEW_TEST`: as
`Sparkplug_TCK_<host id>`, and in PrimaryHostTest as `Sparkplug_TCK_<host id>_WRONG`.
`driver_client_id()` keeps off both their executors.

#### Running the Edge Node profile by hand

You need Docker, and Python with `ingestion/requirements.txt`. Start HiveMQ as in step 1 of
[*Running it by hand*](#running-it-by-hand), then:

```bash
docker network create sparkplug-tck-edge-profile
docker network connect sparkplug-tck-edge-profile sparkplug-tck
docker build -t aber-appliance-tck forge/gateway-platform/appliance
python test-harness/sparkplug_tck_edge.py render /tmp/sparkplug-tck-edge --broker sparkplug-tck:1883 --host-id AberTCK
docker run -d --name sparkplug-tck-edge --network sparkplug-tck-edge-profile \
  -p 127.0.0.1:1889:1880 -v /tmp/sparkplug-tck-edge:/data --entrypoint /bin/sh aber-appliance-tck \
  -c '. /data/gateway.env && exec npm --no-update-notifier --no-fund start --cache /data/.npm -- --userDir /data'
python test-harness/sparkplug_tck_edge.py run --broker 127.0.0.1:1884 --host-id AberTCK \
  --editor http://127.0.0.1:1889
```

`render --aliases --batch-s 1` turns on store and forward's link settings, `METRIC_ALIASES` and
`BATCH_S`, which the template leaves off. `run` reads them back from the editor.

On Windows, give `render` and `-v` the same folder as a drive path, such as `C:/tmp/sparkplug-tck-edge`.
Remove them with `docker rm -f sparkplug-tck sparkplug-tck-edge` and
`docker network rm sparkplug-tck-edge-profile`. To run it again, start HiveMQ again first.

#### The flows' results

Measured on 2026-12-10 with TCK 3.0.0 on HiveMQ CE 2026.5, against the appliance's flows on
nodered/node-red:5.0.9. A run takes about 40 seconds.

| Test | Result |
| :--- | :--- |
| SessionEstablishment | Passes, but `tck-id-payloads-alias-uniqueness` does not run (aliases are off, as in the template), nor `tck-id-principles-persistence-clean-session-50` (the node connects with MQTT 3.1.1) |
| SessionTermination | Passes, but for the eight DDEATH statements, such as `tck-id-operational-behavior-device-ddeath`: the flows send no DDEATH, and the node's NDEATH ends each device's session with its own. `tck-id-payloads-ndeath-will-message-publisher-disconnect-mqtt50` does not run (MQTT 3.1.1) |
| SendData | Passes, but for the ten template statements, such as `tck-id-payloads-template-definition-members`: the flows send no templates |
| SendComplexData | Passes, but the 24 dataset and template statements do not run: the flows send neither |
| ReceiveCommand | Passes: the node answers `Node Control/Rebirth` with its NBIRTH and the device's DBIRTH |
| PrimaryHost | Passes |
| MultipleBroker | Passes, but `tck-id-operational-behavior-primary-application-state-with-multiple-servers-single-server` does not run: the node connects to one broker. `tck-id-operational-behavior-primary-application-state-with-multiple-servers-walk` does not run either, or fails on a race (below) |

`EXPECTED` in the script records each, with its reason. `FINDINGS` names any statement the flows
do not meet, and today it names none. A fix that makes one pass fails the run until `EXPECTED`
moves with it.
[`forge/gateway-platform/appliance/README.md`](../forge/gateway-platform/appliance/README.md#judged-by-eclipses-sparkplug-tck)
says the same for the appliance's owner.

**The node subscribes to its host's own STATE topic from code.** The flow learns its host's id from
`GATEWAY_PRIMARY_HOST_ID`. Node-RED puts an environment variable into a property only when the
property is that variable alone, so a topic cannot name the id. So **store and forward** hands
`spBv1.0/STATE/<host id>` to the MQTT in node, as a dynamic subscription, before its first CONNECT.
The broker node subscribes to it on every CONNACK.

**With aliases on and a 1 s batching window** (`render --aliases --batch-s 1`, CI's second step),
each test reports as the table says, except that `tck-id-payloads-alias-uniqueness` runs and
passes. This was measured the same day. The births carry each metric's name and alias, and the data messages the alias alone
(`tck-id-payloads-alias-birth-requirement`, `tck-id-payloads-alias-data-cmd-requirement`). `run`
expects that whenever the editor's flows have `METRIC_ALIASES` on.

**A data message gives no datatype.** NDATA and DDATA carry each metric's value field alone, as
`tck-id-payloads-metric-datatype-not-req` asks. Ingestion takes the type from the birth.

**`-walk` does not run, or fails, as a race decides.** The TCK ends MultipleBrokerTest when the
second broker refuses its host, and takes its host offline on the first broker as it ends it.
**store and forward** answers with its NDEATH, as the specification asks. If that NDEATH reaches the
TCK before the test has closed, the TCK counts it against
`tck-id-operational-behavior-primary-application-state-with-multiple-servers-walk`, and fails it.
If it arrives after, the statement is not executed. CI saw the first on 2026-12-09, and a laptop the
second. Nothing about walking between servers is exercised either way. So `EXPECTED` records both,
as a tuple, and any other result fails the run. `-single-server` cannot change the same way: it
fails only on a birth, which the node does not send while its host is offline.

---

## Restoring the historian

[`scripts/rehearse-historian-restore.mjs`](../scripts/rehearse-historian-restore.mjs) answers the
question a stakeholder asks of a backup: **how long does a restore take, and what does it bring
back?** It fills the historian with synthetic telemetry at a stated fleet and window, compresses it
and materialises the rollups as the policies would, takes a full backup through the sidecar,
writes one row before a target moment and one after it, empties the historian's data volume, and
restores to the target with [`scripts/restore-historian.mjs`](../scripts/restore-historian.mjs).
It passes only if every synthetic row and rollup bucket comes back (exact `numeric` sums, because a
`float8` sum depends on the order rows are read in), the first marker is back, the second is not,
and recovery promoted onto a new timeline. `--backup-first` takes the backup before the fill, so
recovery replays the whole fill from the archived WAL.

It is destructive: it wipes the historian. A development stack, never a site.

```bash
node scripts/rehearse-historian-restore.mjs --out rehearsal.json                 # 100 devices, 14 days
node scripts/rehearse-historian-restore.mjs --backup-first --out replay.json      # measure WAL replay
node scripts/rehearse-historian-restore.mjs --devices 1000 --days 2              # a larger fleet
```

### Results

Measured 2026-09-23 on the k3d development node (16 vCPU, one Docker Desktop virtual disk under
everything), 100 devices × 10 metrics every 30 s for 14 days: **40,320,000 raw rows**, compressed,
with 20,160,000 one-minute rollup buckets. The repository was MinIO in the same cluster, over TLS
with the internal CA, encrypted with aes-256-cbc; a second run used a posix repository on a
volume.

| | S3 repository | posix repository |
| :--- | ---: | ---: |
| Historian | 12.1 GiB (3.5 GiB of it the first run's deleted rows) | 8.4 GiB |
| Full backup | 31.4 s | 21.9 s |
| Written to the repository | 0.93 GiB (7.7 %) | 0.82 GiB (9.7 %) |
| Restore: pgBackRest writing the data directory | 20 s | 16 s |
| Recovery: start, replay to the target, promote | 16 s | 5 s, timed by hand |
| **End to end**, decision to a writable historian | **37 s** | — |
| Every row, bucket and marker as expected | yes | yes, by row count and markers; the float sum check was replaced after this run |

**With the rollups compressed** (#415), the same fill made a **2.0 GiB** historian: the full backup
took 6.2 s and wrote 0.16 GiB, the restore 7 s and recovery 16 s, **24 s end to end**, every row and
bucket identical. The 12 GiB runs above predate it.

**Replay**, measured with `--backup-first`: the backup came before the fill (0.46 GiB in the
repository, 17 s), so recovery replayed the whole fill from the archived WAL. It replayed
**28.6 GiB of WAL in 295 s, about 100 MiB/s**, on one redo process (135 s of CPU), and every row,
bucket and marker came back; 316 s end to end. The fill wrote about **760 bytes of WAL a raw row**,
counting the compression and rollup writes it caused, and the repository held about 140 of them
after zstd.

**What these numbers are.** A backup read the database at about 400 MB/s and a restore wrote it
at about 650 MB/s, because the repository and the historian shared a local disk. **At a site the
link to the repository sets the time**: a restore reads the backup's compressed bytes across it, so
a 1 Gbit/s path to the object store (about 110 MB/s) turns the 0.93 GiB above into 9 seconds and a
fleet-scale full (a quarter of a 560 GB historian, `deploy/k8s/README.md`, *What grows*) into about
20 minutes, before replay. Synthetic values compress better than real signals, so real fulls are
larger than 8–10 %.

### What building it on a live stack found

Four faults, all fixed before this was committed, and none visible to the chart's render checks.
The third was found by reading the rule against the first; the rest by running it:

* **An unreachable repository crash-restarted the historian every two minutes.** Asynchronous
  archive-push forks a process that outlives the command that started it, and an orphan is adopted
  by PID 1. The postmaster was PID 1, and it reads a child exiting with any code but 0 or 1 as a
  crashed backend: every failed push terminated every connection and ran crash recovery, which
  also reset the archiver statistics the WAL archiving alert reads, so the alert could never fire.
  Found by taking the repository away for fourteen minutes. The image now runs `tini` as PID 1.
* **The first backup after enabling went unrecorded.** The sidecar started before the maintenance
  Job had created `physical_backup_runs`, took its full backup, and could not write the row the
  Historian Backup Stale alert reads. It now waits for the table.
* **A restore after a failed restore never finished.** The script restored the StatefulSet to the
  replica count it found at start, which after a failed attempt is 0, and waited for a pod that
  would never come. It now starts the one replica the historian always has.
* **The stale alert would page the moment backup was switched on.** With no successful backup the
  last-success time is 0; the alert now counts from when backup was switched on until the first
  full completes, which at fleet scale takes hours.

## Restoring the platform database

[`scripts/rehearse-platform-restore.mjs`](../scripts/rehearse-platform-restore.mjs) is the same
rehearsal for `supabase-db` (`supabaseDb.physicalBackup`). It seeds a schema of its own
(`rehearsal`, with `--fill-mib` of padding rows to rehearse a larger database) and a Vault secret
whose plaintext only the run knows. It takes a full backup through the sidecar, writes one row
before a target moment and one after it, and empties the data volume, pgsodium's root key with it.
Then it restores to the target with
[`scripts/restore-platform-db.mjs`](../scripts/restore-platform-db.mjs). It passes only if the first
marker is back and the second is not, the secret decrypts to its plaintext under the root key the
backup carried, the full backup is in the restored run record, and recovery promoted onto a new
timeline. It removes the schema and the secret afterwards.

It is destructive: it wipes the platform database, sign-ins included. A development stack, never a
site.

```bash
node scripts/rehearse-platform-restore.mjs --out platform-rehearsal.json         # the database as it is
node scripts/rehearse-platform-restore.mjs --fill-mib 2048                       # 2 GiB larger
```

### Results

Measured 2026-10-08 against containers of the image itself, not a cluster: the server under `tini`
with the entrypoint's five start-up capabilities and the sidecar's own script, on a posix
repository in a local volume. On a 23 MB database the full backup took 5 s, the restore 6 s and
recovery 4 s. The marker before the target came back and the one after it did not, the Vault secret
decrypted under the restored key, and the server promoted onto timeline 2.

On the k3d development node on 2026-10-09: a 57 MB platform database, a full backup in 3.3 s
(5.4 MiB in the repository), the restore in 7 s and recovery in 16 s, replaying 31.8 MiB of WAL to
the target. That was 25 s from the decision to restore to a writable database. All five checks
passed, and the sidecar's archive check succeeded on the new timeline.
