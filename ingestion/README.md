# Ingestion Engine

**In short:** the service that receives every message from the gateways, checks it and stores it:
changes to equipment in Supabase, and readings in TimescaleDB. Read this to find out what happens to
a reading, why one might be dropped or quarantined, or to change the service.

The Python daemon that consumes Sparkplug B traffic from Mosquitto and routes it to two different
stores: **asset metadata to Supabase**, **time-series telemetry to TimescaleDB**.

It is the only component that writes telemetry, and the only one that decides whether a device is
allowed to be heard at all.

| File | Purpose |
| :--- | :--- |
| [`ingestion.py`](ingestion.py) | The daemon. Identity resolution, quarantine gating, telemetry mapping, the historian writer |
| [`conformance.py`](conformance.py) | The constraint engine: what a device sent, judged against its bound schemas. Pure logic; the daemon decides the policy |
| [`registry.py`](registry.py) | The Prometheus metric objects, built from the declarations in `metrics.py` |
| [`validate.py`](validate.py) | End-to-end validator — publishes real Sparkplug payloads and asserts 81 outcomes |
| [`logging_config.py`](logging_config.py) | The logger used by both — human-readable lines, or one JSON object per line under `LOG_FORMAT=json` |
| [`test_gateway_binding.py`](test_gateway_binding.py) | Gateway↔device binding, telemetry sanity window, append-only historian |
| [`test_declared_metrics.py`](test_declared_metrics.py) | Birth-metric observation, change-only writes, alias resolution, rebirth rate limit, device watchdog, a device that publishes again |
| [`test_device_location.py`](test_device_location.py) | Invariant: the daemon never writes an asset's location |
| [`test_entity_cache.py`](test_entity_cache.py) | The bounded resolution caches: LRU eviction, and the in-place-mutation and negative-entry contracts |
| [`test_telemetry_writer.py`](test_telemetry_writer.py) | The historian writer: several messages become one transaction, and one bad message still loses one |
| [`test_directory_refresh.py`](test_directory_refresh.py) | The directory refresher: one request per table per pass, keyed as the per-entity path keys |
| [`test_stale_node_death.py`](test_stale_node_death.py) | An NDEATH whose bdSeq is an earlier session's changes nothing; the others are applied |

---

## Data Flow

```
Sparkplug B device
      │  DBIRTH / DDATA / DDEATH  on  spBv1.0/<group>/<type>/<edge_node>/<device>
      ▼
  Mosquitto ──── the gateway role confines it to spBv1.0/+/+/<own-id>/#
      │
      ▼  subscribe spBv1.0/#
  ingestion.py
      ├── resolve_wire_identity()     the TOPIC is authoritative
      ├── resolve_device()            sparkplug_id → reported_identity → Instance_UUID
      ├── verify_gateway_binding()    is this publisher allowed to speak for this device?
      │
      ├──► Supabase        devices, asset_config, gateways.last_heartbeat
      └──► TimescaleDB     telemetry hypertable, keyed by sparkplug_id
```

---

## Asset Identity on the Wire

Every gateway and device carries an immutable **`sparkplug_id`**: a 3-character type prefix
(`gwy` / `dev`) plus 21 lowercase hex characters, 24 in total. It is a `GENERATED ALWAYS … STORED`
column derived from the row's UUID primary key, so it cannot drift.

- **This is the identity on the wire** for every device that can be set to publish it, and it keys
  `telemetry.asset_id` whatever the device publishes under. A device that cannot keeps its own id,
  or its Instance_UUID, in the topic. Ingestion resolves it to this one (below), and the dashboard
  shows the id it publishes as its **Published ID**.
- **`name` is a display label.** Freely editable, not unique. Renaming never detaches telemetry.
- **The topic is authoritative**; the `Asset_ID` payload metric is a cross-check. A disagreement
  quarantines the device rather than letting one silently win.
- **Malformed identifiers quarantine with a diagnosis** (`quarantine_reason`), never dropped. The
  fixed width is what lets a truncated id be reported as truncated rather than as unknown.

### Resolution precedence

`resolve_device()` tries, in order:

1. **`sparkplug_id`** — the platform-issued id, the current scheme.
2. **`reported_identity`** — a third-party device's own factory-preset id, recorded when it was
   discovered. Such a device cannot be made to publish an issued id, so its own must keep resolving.
3. **`id`** — the Factory+ `Instance_UUID`, tried only for a UUID-shaped wire id.

A name in the topic's device position is a device's own id: it is quarantined on first sight with
`reported_identity` set to it, and resolves through that column once approved. `devices.name` is
never consulted.

Any failure resolves to `None`, which callers treat as quarantined — the fail-closed answer.

**An archived device resolves to `None` as well, and is counted apart.** Archiving a device
revokes nothing on the broker — the credential belongs to its gateway, which is still publishing
for the machines that are in service — so this refusal is the only thing that stops a
decommissioned machine's readings being written. The three message paths ask for the row with
`include_archived=True` and refuse it themselves, because `None` on the DBIRTH path means
*unregistered* and would quarantine a second row for a device this stack already holds archived.

**An edge node resolves by its group and `sparkplug_id`, and a group mismatch is tolerated.**
`resolve_gateway()` looks up the pair `(sparkplug_group, sparkplug_id)` first, as Factory+
addresses an edge node. When the pair misses, it looks the node up by `sparkplug_id` alone and
accepts the row whatever group the message named. `gateways.sparkplug_id` is unique site-wide, so
the group adds no identity. A mismatch can happen: each gateway's broker role grants
`spBv1.0/+/+/<sparkplug_id>/#`, so a hand-built flow or a host-run gateway configured by hand can
publish under another group. The daemon accepts that traffic and logs `SPARKPLUG GROUP MISMATCH` once
per node every five minutes, naming the group the message used and the group the gateway is
registered under. To clear it, set the edge node to publish under the registered group: a gateway
keeps the site's group (`0358`).
`test_archived_gateway.py` holds both arms and the wording.

**The group a gateway publishes under is recorded too, so the mismatch shows where an operator
looks.** A mismatch matters even though it is tolerated: the Factory+ Directory addresses the node
under its row's group, the Unified Namespace's `<enterprise>` segment is the message's group, and a
consumer subscribed to `spBv1.0/<site group>/#` misses the node entirely. After the heartbeat write,
`record_observed_group()` writes the topic's group to `gateways.observed_sparkplug_group` through
`ingest_record_gateway_group()` (`0174`), and `gateway_status` carries the column. The Gateways page
warns while it differs from `sparkplug_group` ("Publishes under group X; registered under Y"), and
a gateway that returns to its own group clears the warning with its next message.

- **Written only when the group changes.** The daemon remembers the group it last wrote per gateway,
  so a steady state costs no write. The memory is lost on a restart, so the first message per
  gateway after one writes once more; the gate's `IS DISTINCT FROM` filter leaves the row, and the
  audit trail, untouched then. A change of group is one `UPDATE` audit row, attributed to
  ingestion.
- **Not read back on the hot path.** The column is not among the gateway columns the resolution
  cache selects. On an upgrade the new daemon runs before db-init has added the column, and a select
  naming it would fail every gateway lookup until then. A write that fails, there or anywhere, is
  logged at most once per node every five minutes and retried by the next message. It is read once
  per rebirth a person asks for, to address the request
  ([Rebirth Requests](#rebirth-requests-ncmd)); a failed read falls back to `sparkplug_group`.
- **Not recorded:** a message with an empty group, a group over 255 characters (the gate's cap,
  `MAX_OBSERVED_GROUP_LENGTH`), an archived or unregistered gateway's traffic, which is refused
  first, and an NDEATH from an earlier session ([below](#a-death-from-an-earlier-session)).
- **Not this release:** a count in `platform_health` and an alert rule. The page is where the
  warning shows.

`test_archived_gateway.py` (`ObservedGroupTests`) holds the writes, and `validate.py` check 19a
publishes under another group and back again and reads `gateway_status` after each.

### The directory refresher

Both resolution caches hold a row for `CACHE_TTL_SECONDS` (5 s), so a change made in the dashboard
reaches the hot path within five seconds. Before the refresher that meant one PostgREST round trip
per device per five seconds, on the callback thread every device shares: with hundreds of devices
the directory cost that thread more time than the historian did, and the write histogram never
saw it because it starts after resolution.

`start_directory_refresher()` reads the whole directory — one request per table per pass, paged
past PostgREST's `max-rows` — every `DIRECTORY_REFRESH_SECONDS` (5) and re-fills both caches under
the same keys and identity sources the per-entity path would have produced, so nothing downstream
can tell which path filled the cache. The hot path then misses only for an id the directory does
not hold, and that miss costs what it always did. A failed pass changes nothing: entries expire on
their TTL and the per-entity lookup takes over.

**Each pass sizes the caches to the directory before filling them**: a key per device identity
(`sparkplug_id`, and `reported_identity` where there is one), a row per gateway, a device per
schema entry, plus `MAX_ENTITIES_PER_CACHE` of headroom for ids the directory does not hold. A
fixed capacity of 1000 was measured failing at 1,200 devices (#395, `test-harness/README.md`,
*Device count*): the caches evicted every entry inside its TTL, every message paid a PostgREST
round trip, and the rate the stack could take fell to a quarter.

**One window is left open knowingly.** The DBIRTH path mutates a cached row in place after writing
the same change to Supabase, so the next birth inside the TTL does not re-detect it. A pass that
fetched just before that write and set just after it replaces the mutated row with a copy that
predates the write, and the next birth re-detects the change once: one duplicate no-op `UPDATE`
and one duplicate audit row. The window is one round trip in five seconds, on a rebirth.

---

## Gateway Binding

`verify_gateway_binding()` rejects a message whose publishing edge node is not the one the device
is bound to (`devices.gateway_id`).

**Why it exists.** A `sparkplug_id` is an identifier, not a secret — it is derived from the row's
UUID, shown in the dashboard, and present in every topic. Before this check, the topic's device
segment was the only thing consulted, so any edge node authenticated to the broker could publish
under any device's id. Three consequences, in ascending severity:

1. forge another machine's telemetry into the historian;
2. flip another machine `ONLINE` with a fabricated DBIRTH;
3. publish a contradictory `Asset_ID` for a device you do not own, forcing it into quarantine —
   which silently stops its real telemetry being stored. **A denial of service against a production
   asset, triggered by one message.**

The broker's roles ([`../mosquitto/README.md`](../mosquitto/README.md)) close the same hole at the broker tier. **Both are needed**:
the broker cannot know which device belongs to which gateway (that lives in Supabase), and the
daemon cannot stop a forged message being delivered to other subscribers.

### Two cases are deliberately not a mismatch

| Case | Why |
| :--- | :--- |
| Device with no `gateway_id` | Binding is established by an operator at approval, not by ingestion. An unbound device is unbound, not mis-bound |
| Node-level message (`NBIRTH`/`NDATA`/`NDEATH`) | Carries no device segment; handled by `process_node_message()` |

On **DBIRTH** a binding fault re-quarantines the device with a `GATEWAY_MISMATCH` reason.
On **DDATA** it is dropped, not quarantined — a DDATA stream carries no birth certificate, so there
is nothing for an operator to inspect, and letting an unbound publisher quarantine a healthy device
would hand it the very denial of service the check exists to prevent.

---

## Quarantine

Unregistered devices are **auto-inserted with `is_quarantined = true`** rather than dropped —
silently discarding a misconfigured gateway makes it invisible instead of diagnosable.

| `quarantine_reason` | Meaning |
| :--- | :--- |
| `UNKNOWN_DEVICE` | Not registered in Supabase |
| `MALFORMED_IDENTITY` | Wrong length or non-hex; the message names the likely cause |
| `IDENTITY_MISMATCH` | The topic and the `Asset_ID` metric disagree |
| `GATEWAY_MISMATCH` | Published by an edge node the device is not bound to |

Birth parameters and declared metrics are recorded **even for quarantined devices** — that is
exactly what an administrator needs to inspect before approving. Only DDATA telemetry is gated. The
one value left out is a derived metric's: [that name is Aber's](#a-reading-under-a-derived-metrics-name-is-dropped-under-either-policy).

The declared metrics (`devices.last_birth_metrics`) leave out the identity metrics and
Sparkplug's control metrics: `bdSeq`, `Node Control/*` and `Device Control/*`
(`is_control_metric()`). A DBIRTH may declare `Device Control/*` (Sparkplug 3.0, *Payload
(DBIRTH)*), and the gateway appliance declares `Device Control/Rebirth` for every device. It is a
command, not a reading, and no schema can model it, so recording it tagged every appliance device
Unmodelled. i3X applies the same rule (`is_plumbing_metric()`, held to this one by its mirrored
constants test), and the `uncatalogued_metrics` view (0189) states it again for rows written
before it.

Approval goes through the [`approve-quarantine`](../supabase/functions/approve-quarantine) edge
function, which calls the atomic `public.approve_quarantined_device()` RPC.

`devices.requarantined_at` says which kind of device is held. It is null on one that arrives held, and
the hold of a registered device writes it (`0328`). The dashboard offers no match for a device that
has it, and the RPC refuses to merge one, because a merge deletes the held row.

The approval dialog starts such a device from its own location and its own gateway. A `GATEWAY_MISMATCH`
names the edge node that published, and the dialog says which gateway that is, from the sentence
`verify_gateway_binding()` wrote (`frontend/src/utils/quarantineHold.js`). Mirror check 172 holds the
two to each other, so a change of the sentence is a change of both. The picker stays on the gateway the
device is bound to. A message for it through another gateway is also what a forged one looks like, so an
approval never moves the device unless a person chooses to.

---

## Schema Conformance

Every DDATA metric is evaluated against the schemas bound to its device, and what fails is recorded
in `audit_trail` through `record_ingestion_rejection()` (`0026`). Since `0050` a device can also
be set to **reject** what fails, rather than only report it.

### `audit` and `enforce`

`devices.conformance_policy` carries it, and the default is `audit`.

| | `audit` (default) | `enforce` |
| :--- | :--- | :--- |
| Violation recorded in `audit_trail` | yes | yes |
| Sample written to the historian | **yes** | **no**, for the offending metric |
| Rest of the message | written | written |

**Per device, not per daemon**, and that is the whole reason it is a column rather than an
environment variable. Enforcement is a judgement about one asset's schema being trustworthy enough
to reject against, and a fleet is not uniform: a submodel written carefully last week and a
twenty-year-old press whose schema is a first guess do not deserve the same treatment.
`AUDIT_PAYLOAD_REJECTIONS` remains per-daemon because it governs whether a row is written, which is
a cost shaped like the process.

Opting a device in is a deliberate act. **Devices → select a device → Edit Details → Schema
Conformance**, which warns before it takes effect and refuses to pretend: choosing `enforce` on a
device with no schema attached says so, because with nothing bound there is nothing to judge
against and the setting would do nothing at all.

Or directly:

```sql
UPDATE public.devices SET conformance_policy = 'enforce' WHERE sparkplug_id = 'dev…';
```

### What is judged, and against which schema

**DDATA values, and only those.** DBIRTH declares the metric *set* and carries no values, so a
`type` or `enum` constraint has nothing to bite on there — it is still recorded through
`record_declared_metrics()` and never gates.

**The BOUND schema, never the declared one.** `Schema_UUID` arrives in `IDENTITY_METRICS` and is
deliberately discarded: the topic identifies the asset, and a self-declared marker is not evidence.
Judging a payload against a schema the payload nominates reverses that rule, and would let a
misbehaving device opt itself out by declaring something permissive.

The reader understands `type`, `enum`, `minimum`, `maximum`, `pattern` and `additionalProperties`.
It did not until the schema-conformance work — it read `type` alone, so the rest sat in stored schemas doing
nothing. The dashboard's schema builders write `type`, `enum` (from the catalog's
`permitted_values`), `minimum` and `maximum`; `test_schema_builder_contract.py` holds their output,
`test-harness/fixtures/schema-builder-output.json`, to what this reader finds.
`exclusiveMinimum` / `exclusiveMaximum` are still **not** read: Draft 4 spells them as booleans
modifying `minimum`, Draft 6+ as numbers replacing it, and guessing the dialect would move a
boundary in whichever direction the guess was wrong. An unread facet reports nothing; a misread
one rejects good telemetry.

Where a device carries several submodels the constraints **union permissively** — the answer is
what the device is *permitted* to send, so a submodel that lists no `enum` widens it to
unconstrained, and bounds keep the widest. A per-schema check would flag a device for publishing
what another of its own submodels accounts for.

### What `enforce` deliberately will not drop

- **An unmodelled metric**, unless a schema closes the set with `additionalProperties: false`. JSON
  Schema permits unnamed properties by default, so silence is permission — and dropping on silence
  would delete every reading from a device that gained a sensor before anyone updated its schema,
  which is the ordinary way a fleet changes.
- **Anything at all, when the schema could not be read.** A directory blip and "no schema is bound"
  are the same answer, and neither is grounds for discarding a reading — the first especially,
  since it would make our own outage look like the device's fault.
- **A value failing a stored `pattern` that does not compile.** That fault belongs to whoever wrote
  the schema, and charging it to the device would silence a machine because somebody typed a bad
  regular expression. It is reported under its own code and never enforced.
- **The rest of the message.** Only the offending metric is dropped, mirroring how an unresolved
  alias and an out-of-window timestamp are already handled.

### A reading under a derived metric's name is dropped under either policy

A derived metric is a `metric_catalog` row whose `derivation` is set: Aber computes its value from
other metrics at read time, and nothing is stored for it
([*A derived metric is a catalogue row*](../supabase/README.md#a-derived-metric-is-a-catalogue-row-0267)).
A device that publishes the name would put a second source under the computed series. So ingestion
drops that reading under `audit` as well as `enforce`. This is not a judgement of the device's
schema, which is why `audit` does not keep it.

- **The metric only.** The rest of the message is handled as before, and a measured metric of the
  same group is untouched. A DDATA metric is judged by its name once its alias is resolved, before
  its value or its timestamp is read. A message of nothing else writes no telemetry and still counts
  as the device being heard.
- **A birth that declares the name.** The values a DBIRTH declares are kept as the device's
  parameters (`asset_config`, the Config view). A derived name's value is left out. The name stays in
  `devices.last_birth_metrics`, which records what the device declared.
- **The finding** has its own code, `derived_name`, and is recorded as a dropped metric
  (`dropped: true`) through `record_ingestion_rejection()`, once per change in the set of faults as
  for any other. Its words say the name belongs to a metric Aber computes and the device should
  publish under another name. A birth's finding is kept apart from the readings' so that a clean
  reading does not clear it.
- **The count** is `aber_ingestion_derived_name_dropped_total`, a series of its own rather than a
  label on `aber_ingestion_schema_rejected_total`. That one is non-zero only for a device set to
  `enforce`, and this drop holds under both policies, so one series would stop saying either. Sum
  them for every reading ingestion refused on a schema's or a catalogue's account. A log line names
  the device and the metrics, at most once every five minutes per device.
- **The names come from the catalogue**, not from a schema. They are read through the UNS bridge's
  TTL cache (`uns_publish.derived_names_of()`, beside `units_of()`), so a derived metric added on the
  Metrics page is dropped under **within `UNS_CONTEXT_TTL_SECONDS`**, 60 seconds by default, and a
  reading published in that minute is stored. If the read fails, the names last read are used and a
  warning says so; before any read has succeeded nothing is dropped, because the set is not known.
  The cache is kept whether or not the UNS bridge is on.

**No Sparkplug rule is involved.** A derived value never travels over MQTT, and Sparkplug 3.0.0 has
no statement requiring a host application to store every metric it receives. What it keeps is its
own decision, as the one above already is for a reading with no value. Sequence handling, rebirth
requests and a device's state are as they were. The assertions read before this change, from
chapter 5, *Operational Behavior*:

- the host's reordering (`tck-id-operational-behavior-host-reordering-param`, `-start`, `-rebirth`
  and `-success`): `seq` is judged before any metric is, so a message of dropped readings still
  advances it;
- the rebirth request (`tck-id-operational-behavior-data-commands-ncmd-rebirth-verb`, `-name` and
  `-value`) and what the edge node does on it (`-rebirth-action-1`, `-2` and `-3`): the daemon sends
  one only for an alias it cannot resolve, and a name that resolves to a derived metric is not that.

### The delay, and why the drop is loud instead

Schemas are cached for `SCHEMA_CACHE_TTL_SECONDS` (five minutes). Under `enforce` that means an
edit can start discarding telemetry up to five minutes after somebody made it — long enough that
the two are not obviously connected.

Shortening the TTL would put a PostgREST round trip on the hottest path in the process for every
device, so the loss is made **loud** instead:

- each drop logs the device, the metric, the constraint it failed and the fact that the reading
  cannot be recovered;
- a per-message summary follows, naming how to switch the device back to `audit`;
- `aber_ingestion_schema_rejected_total` counts it, beside `aber_ingestion_metrics_written_total`.

A metric dropped this way is still recorded in `audit_trail`, and that row is then the **only**
remaining evidence the device sent anything — which is why enforcement does not switch recording
off, and why `conformance_policy` has no third value that would.

---

## Broker Capture and Playback

`capture.py` records live Sparkplug B traffic to a file and publishes it back, rebased onto now.
It answers three things this stack could not otherwise do: verify a dashboard against a machine
that was on site for two hours, reproduce a fault by editing a value by hand, and load test at a
chosen multiple of real time against a fleet whose measured rate is 0.95 msg/s.

Run it from `ingestion/` after `npm run proto`, which generates the Sparkplug binding it imports
(`sparkplug_b_pb2`, not committed). On the dev cluster the broker is on `localhost:1883`.

- **`record`** authenticates as the ingestion principal, `MQTT_INGESTION_USER` /
  `MQTT_INGESTION_PASSWORD` from the `aber-secrets` Secret, unless `MQTT_CAPTURE_*` is set. It
  keeps what the daemon's `on_message()` ingests and leaves out the rest: the primary host's
  STATE (retained, so it arrives on every subscribe), NCMD, DCMD and empty payloads.
- **`record` asks for the birth certificate** when `--topic` names one edge node, for example
  `--topic spBv1.0/Aber/+/gwy…/#`. Once the broker confirms the subscription, it publishes the
  same `Node Control/Rebirth` NCMD the daemon sends, so the answer is recorded. Without an NBIRTH
  the file cannot be played back
  ([A replay is its own Sparkplug session](#a-replay-is-its-own-sparkplug-session)).
  - A filter that covers several edge nodes, such as the default `spBv1.0/#`, asks none, because
    each one would republish every birth it holds. The recorder says so when it starts.
  - `--no-rebirth` turns the request off.
  - If no NBIRTH arrives, the edge node may ignore rebirth requests, or the account may not be
    allowed to publish NCMD. The broker drops a refused QoS 0 publish without telling the
    publisher, so the recorder names both causes. The ingestion principal may publish NCMD; a
    `MQTT_CAPTURE_USER` without that grant may not.
- **`play`** publishes as the Playback gateway (`gwy160000000000400080000`), authenticating as it
  with `MQTT_PLAYBACK_USER` / `MQTT_PLAYBACK_PASSWORD`. Issue the password from the gateway's
  drawer on the Gateways page (**Filters** › **Show Playback gateway**, then **Generate Broker
  Credential**), which shows it once. On Kubernetes
  the same password is delivered into the `mosquitto-passwords` Secret under the key
  `playback_credentials.json`, as `{"<sparkplug_id>": "<password>"}`. Issuing a new password
  replaces the one the dashboard's playback worker holds, and is delivered to it within about a
  minute. Never provision this gateway with
  `scripts/mosquitto-provision-gateway.mjs`: that break-glass script writes no platform record,
  so `playback_stale_credentials()` cannot see the change and every dashboard playback is then
  refused (CONNACK rc=5).
- **`--map` targets are replay lanes**, which the Capture page's **Prepare Replay Lanes** makes
  (`ensure_shadow_devices()`). Any other id is refused or held: see
  [Playback meets quarantine first](#playback-meets-quarantine-first).

```bash
python capture.py record --out morning-shift.json --seconds 300 \
    --topic 'spBv1.0/Aber/+/gwy<recorded>/#'
python capture.py inspect morning-shift.json
python capture.py play morning-shift.json --as-gateway gwy160000000000400080000 \
    --map dev<recorded>=dev<replay lane> --speed 10

# The Playback gateway's delivered password, on Kubernetes:
kubectl -n <namespace> get secret mosquitto-passwords \
    -o jsonpath='{.data.playback_credentials\.json}' | base64 -d
```

### A capture cannot be played back as itself

This is the constraint the whole design turns on, and it is not a limitation to be worked around.

The broker confines every gateway to `spBv1.0/+/+/<its username>/#` through the one shared `gateway`
role, whose rules name the connecting username (`%u`) — the topic's edge-node segment must equal
it — and the policy's rule
behind that (`mosquitto/README.md`) is that **no principal holds wildcard write**. That replaced a
shared account which could forge DBIRTH and DDATA for
every machine on site, a forgery `verify_gateway_binding()` cannot detect *"since a forged message
under a CORRECTLY BOUND device passes that check by construction"*.

A playback tool that published captured topics verbatim would be that account, reintroduced, and
would need write access to every edge node appearing in any capture anyone ever recorded.

So `play` publishes as **one gateway**, the Playback gateway, under the credential the Gateways
page issues for it, and rewrites every captured identity onto assets that gateway owns:

| | recorded | played back |
| :--- | :--- | :--- |
| edge-node segment | the machine's real gateway | `--as-gateway` |
| device segment | the machine | its replay lane (`--map`) |
| `Asset_ID` metric | the machine | rewritten with the topic |

**The `Asset_ID` metric moves with the topic, and it has to.** A DBIRTH still claiming the captured
device's id under a rewritten topic is exactly the disagreement `resolve_wire_identity()` treats as
a faulty identity — so rewriting one and not the other would quarantine every device the playback
touched, and read as a fleet problem. It is rewritten only when already present: an aliased DDATA
deliberately carries no `Asset_ID`, and inventing one would make the playback less representative
than the traffic it came from.

**Getting the gateway wrong fails silently, so it is refused up front.** A publish outside the ACL
is dropped by the broker with no PUBACK at QoS 0 — under MQTT 3.1.1 and 5 alike — so, as
`mosquitto/README.md` puts it, *"the publisher learns nothing from the broker by construction"*.
`validate.py` has already had the run where every publish went nowhere. `play` therefore refuses to
start unless `MQTT_PLAYBACK_USER` is the gateway named by `--as-gateway`.

**There is no accidental playback into a real machine's history**, because every captured device
needs an explicit `--map` onto a 24-character `dev…` id. An unmapped device is refused rather than
passed through.

### A replay is its own Sparkplug session

Every replay publishes as the same edge node, the Playback gateway, and the daemon keeps one alias
table per edge node. So a replay has to be a proper Sparkplug session of its own, or it reads
through what the previous replay declared. Before 1.5 a capture whose data came before its NBIRTH,
or that had none, had its aliases resolved through the last replay's table: its readings were
filed under another capture's metric names, and the job reported success.

`plan_playback()` builds the plan as one session, as Sparkplug 3.0.0 defines one: *"A Sparkplug
session begins with an MQTT CONNECT and then the NBIRTH message. A Sparkplug session ends with an
NDEATH."*

- **A capture with no NBIRTH is refused**, with a message saying so and that recording it again
  fixes it. There is nothing to replay it as: the data after a birth is read through what the birth
  declares (`tck-id-payloads-alias-birth-requirement`), and synthesising one would declare metrics
  the edge node never declared. The Capture page's recorder asks the edge node to rebirth when it
  starts, so a capture from the page holds one unless the edge node ignored the request.
- **What a session cannot carry is left out**, and the CLI says how many messages that was:
  everything before the first NBIRTH (data already in flight when a recording armed, which a fast
  edge node delivers ahead of the birth the recorder asked for); a device's messages before its
  DBIRTH, and after its DDEATH until its next DBIRTH (`tck-id-payloads-dbirth-order`,
  `-ddata-order`); and everything after a recorded NDEATH until the next NBIRTH. An NBIRTH also
  needs the devices born again, because it resets every alias the node and its devices declared.
  Each message keeps its recorded delay, so a replay that left out its first seconds waits them.
- **A plan with no NDATA or DDATA left is refused** as holding only birth certificates: it would
  publish, report COMPLETED, and write nothing.
- **`seq` is numbered per session**: 0 on each NBIRTH (`tck-id-topics-nbirth-seq-num`), one more
  on every later message, 255 wrapping to 0 (`tck-id-payloads-sequence-num-incrementing`,
  `-ddata-seq-inc`, `-dbirth-seq-inc`), and none on an NDEATH (`tck-id-payloads-ndeath-seq`). A
  device capture keeps one device of a node's several, so the recorded numbers skip every
  sibling's message; replayed as recorded, the daemon counted a sequence gap and asked the
  Playback gateway to rebirth on almost every message, and *Sparkplug Message Loss* fired. A gap
  recorded live in a gateway capture is not replayed either: the replay is its own session.
- **bdSeq is the session's**, carried by every replayed NBIRTH and NDEATH, so births within one
  session repeat it (`tck-id-operational-behavior-data-commands-rebirth-action-3`) and a recorded
  NDEATH ends it: the worker and `play` publish that death, disconnect, and open the next session
  with the next bdSeq (`tck-id-topics-nbirth-bdseq-increment`).
- **The daemon clears an edge node's alias table when it applies an NDEATH** of the open session
  ([Metric Aliases](#metric-aliases)), for every edge node, so no session inherits another's
  aliases.

**`play` opens the same session the dashboard does.** It calls the playback worker's
`_open_session()` and `_end_session()`: the CONNECT carries the session's NDEATH as its Will at
QoS 1 (`tck-id-payloads-ndeath-will-message`,
`tck-id-message-flow-edge-node-birth-publish-will-message`), the NBIRTH repeats that bdSeq
(`tck-id-payloads-nbirth-bdseq-repeat`), and the run ends by publishing the NDEATH before DISCONNECT
(`tck-id-operational-behavior-edge-node-intentional-disconnect-ndeath`). Before 1.5 it connected
without a Will, kept the recording's bdSeq and disconnected without an NDEATH, so the Playback
gateway stayed ONLINE and then went stale. A publish the client could not send stops the run with
the number published, rather than reporting success.

### Rebasing, and why it is also the speed control

`timestamp_refusal()` rejects any metric more than 24 hours behind now (7 days when it is flagged
`is_historical`), because such a row *"lands outside the retention policy, or inside an
already-compressed chunk that rejects the write"*. A
capture published at its original timestamps is therefore worthless the day after it was recorded —
and could not be written even if it were fresh, since `telemetry`'s primary key is
`(time, asset_id, metric_name)` and a verbatim second run collides row for row.

Every timestamp moves by one offset, preserving the intervals between them. Dividing that offset by
a speed factor is the same operation, which is why there is one mechanism here and not two.

**Both clocks move.** `process_ddata()` judges `metric.timestamp` and falls back to the payload's
only when the metric has none, so rebasing the payload alone would leave every metric on the
capture's clock for the sanity window to drop — a playback that connects, publishes, reports
success and writes nothing.

**A slow `--speed` can push a reading outside that window.** Playing an hour of capture at 0.1x
takes ten hours, and the rebasing divides by the same speed, so a stamp at its own message's
receipt time stays level with it at any speed. Any other gap between a stamp and its message is
divided by the speed too. A metric stamped 20 minutes before its birth message is 20 minutes behind
at 1x, 200 minutes at 0.1x and 33 hours at 0.01x, which is past 24 hours. A device clock 4 seconds
fast is 400 seconds ahead at 0.01x, which is past 5 minutes. The scheduler and the rebasing share a
divisor, and the plan carries both, so `play` and the worker judge each reading at the chosen speed
and report the ones the daemon will discard — too old, or too far in the future — before
publishing. Their message says when a slow speed is part of the cause, and that retrying at 1x may
help.

**A reading flagged `is_historical` is judged by the historical bound**, as the daemon judges it.
`capture.py` restates the three bounds (`TELEMETRY_MAX_AGE_SECONDS`, `TELEMETRY_MAX_FUTURE_SECONDS`
and `TELEMETRY_MAX_HISTORICAL_AGE_SECONDS`, which it reads from the same environment variable, and
the chart passes the same value to the playback worker), and `test_capture_worker.py` holds them to
the daemon's. A capture of a gateway replaying its buffer after an outage therefore plays.

**Only DDATA is judged.** `process_ddata()` is the only place the daemon applies the window, and a
birth or a node message writes no reading. Every replay opens with an NBIRTH whose bdSeq metric is
stamped at playback, so counting birth metrics as kept would let a plan whose every reading falls
outside the window pass the worker's "would write nothing" refusal.

**The capture's epoch is the first message's own clock**, or the time that message was received
when its payload carries none. It is never the time the recording ended: the offsets count from the
first receipt, and a later fallback would file every stamped reading early by the length of the
recording. The offsets themselves are counted on the monotonic clock, in the order the messages are
written, so a file either recorder makes never runs backwards: the wall clock can step back, and the
check below refuses a file whose offsets do.

### The file is JSON; the wire is whatever was recorded

Editing a captured value by hand is half the point, so the file holds the readable form regardless
of what arrived — and the shape is the one `parse_sparkplug_payload()` already accepts as its
fallback, so a hand-edit valid in the file is valid to the daemon. Recording and playback read JSON
through the daemon's own reader, `json_payload()`, so a replayed message carries what the daemon
stored from the original, metric for metric.

**The file is a faithful record of the payload.** A replay is the message that was received, apart
from the identity rewrite, the timestamps and the session numbers (bdSeq and `seq`). Every field
the proto defines is recorded when it is set, and only then: a metric's name, alias, timestamp and
datatype; `is_historical`, `is_transient` and `is_null` (written only when true, as the daemon
reads them); `metadata` and `properties`; and its value — one of the six scalar fields, or
`bytes_value`, `dataset_value`, `template_value` or `extension_value`. The payload's
`timestamp`, `seq`, `uuid` and `body` are recorded too. The sub-messages (`metadata`,
`properties`, DataSets and Templates) are in protobuf's JSON mapping with the proto's field names,
so a 64-bit integer inside one is a string; bytes and the body are base64; an extension value is its
serialised bytes in base64, because its fields are ones the proto does not name. A file written
before 1.5 has none of these and still reads.

- **Why every field.** `is_null` is the one the daemon acts on: a recorded appliance NBIRTH
  declares the metrics it does not know yet, and its outage report, as null
  (`tck-id-topics-nbirth-metric-reqs`). Recorded without the flag, the replay logged "sent an
  unusable outage report" and "unusable health metric" for reports the gateway never sent. A
  Template definition kept neither `is_definition` nor its members, and an instance lost its
  `template_ref` (`tck-id-payloads-template-definition-is-definition`, `-members`,
  `-template-instance-ref`).
- **The daemon's JSON reader reads them too**, because it is the same `json_payload()`: a JSON
  publisher's `"is_null": true` is honoured. A field not in the file's form (a `properties`
  that is not a PropertySet, bytes that are not base64) is ignored and the metric kept, as the
  reader ignored every one of these keys before.
- **What it costs.** Measured on 2026-10-19 by `len(json.dumps(entry))`, the JSON the capture
  cap counts: the gateway appliance's NBIRTH (its metrics in
  `forge/gateway-platform/appliance/flows.template.json`, with the five outage metrics null) grows
  from 1,567 to 1,652 bytes, 1.054×; a freshly enrolled appliance's, with eleven nulls, from 1,342
  to 1,529, 1.139×. A DDATA of 50 aliased integers, and one of 10 named doubles, do not grow at all
  (1.000×): a data message rarely carries any of these fields. The file grows by the same
  ratios. Births are a few messages in a capture, so the caps are unaffected in practice.

**One message to a line.** The file opens with its own fields, one to a line, then holds each
message on a line of its own, in the order received. The recorder writes each message once, as it
arrives, and uploads those lines ([Recording from the dashboard](#recording-from-the-dashboard)).
Any layout of the same JSON reads the same: a file recorded before 1.5 is indented throughout, and
an upload may be on one line. The playback worker reads the messages one at a time
(`read_capture()`), whatever the layout.

**A file is checked before anything is planned**, by `check_capture()`, and a fault is refused
naming the message by its 0-based index (`message 17: …`) rather than escaping as a `KeyError` or
`TypeError`. The page's upload check (`frontend/src/api.js`) states the same rules, because a file
can reach the bucket by other routes:

1. The document is an object; `aber_capture_version` is the version this code reads;
   `capture_epoch_ms` is a number; `messages` is a non-empty array.
2. Each message is an object with a string `topic`, an object `payload` and an `offset_ms` that
   is a whole number (a JSON number with no fraction, so `1000.0` counts), at least 0, no earlier
   than the message before it, and at most 86,400,000 (a capture runs at most 24 hours from its
   first message, so an upload cannot plan a sleep of years). `payload.metrics`, when present, is
   an array of objects; `encoding`, when present, is `protobuf` or `json`.
3. The topic is `spBv1.0/<group>/<type>/<edge node>`, or `…/<device>` for the three device types,
   and the type is one an edge node publishes: NBIRTH, NDATA, NDEATH, DBIRTH, DDATA, DDEATH. The
   device segment is present on the D types and absent on the N types
   (`tck-id-topic-structure-namespace-device-id-associated-message-types`,
   `-non-associated-message-types`), so NCMD, DCMD and STATE are refused. Every segment is
   non-empty valid UTF-8 without `+`, `/` or `#` (`tck-id-topic-structure-namespace-valid-group-id`,
   `-valid-edge-node-id`, `-valid-device-id`) and without NUL, which MQTT forbids in a topic and
   a broker answers by closing the connection. A `--group` override is held to the same rule.

**Playback re-encodes into the encoding each message arrived in.** Both reach the daemon: a standard
Sparkplug B edge node, the gateway appliance included, publishes protobuf, and a Node-RED flow or
another publisher may send the JSON shape `parse_sparkplug_payload()` accepts. They enter the
daemon down different branches of `parse_sparkplug_payload()`. Replaying a JSON fleet as protobuf
would mean a fault reproduced through this tool could be one the playback introduced, or one it
silently repaired.

That both encodings are in use was found by recording, not by reading: the first version of the
recorder understood protobuf only, skipped every message the seeded fleet published, and reported
the fleet as idle.

### Playback meets quarantine first

A capture replayed onto devices this deployment has not registered publishes under ids nobody
enrolled — which is zero-touch onboarding working as designed. The telemetry is held and dropped
until an `Administrator` approves it, and that is correct and stays correct.

**Which path you take decides whether you meet it.** From the **Capture** page you do not:
`ensure_shadow_devices()` mints each replay lane as a registered device bound to the playback
gateway before the job is queued, so every id the replay publishes under is one this stack already
knows and nothing is held. From the CLI you can, because `--map` takes any `dev…` id and does not
check it against the directory. An id this deployment has never registered is held in quarantine,
and approving it cannot help: a device is never assigned to the Playback gateway by hand
(`refuse_hand_assigning_a_replay_lane()`, `0083`), only minted there as a lane. A real device's
id is worse: it is not bound to the Playback gateway, so the replayed DBIRTH fails
[the binding check](#gateway-binding) and **quarantines that real device**
(`GATEWAY_MISMATCH`), and its DDATA is dropped. Either way no reading reaches the historian.

So the only `--map` targets that work are replay lanes, which the Capture page's **Prepare Replay
Lanes** makes. Prepare them there, then map each captured device onto its lane.

### Marking what was replayed

Replayed telemetry is written to the historian exactly like observed telemetry, because that is the
point: synthetic devices roll up exactly like real ones, which is the behaviour under test when the
question is "do the rollups work".

**Only the Supabase database can tell a replayed reading apart.** A replay is written under a replay
lane: a device of the Playback gateway that carries `devices.shadow_of`. That gateway is `is_shadow`
and `is_simulated` (`0052`, `0059`), and devices inherit its flags through `gateway_id` rather
than carrying copies. The dashboard reads them: the Devices page badges a lane `REPLAY LANE`.

**The historian cannot.** Its `telemetry` table holds an asset id, a metric and a value, with no
gateway and no flag, and the rollups aggregate every asset alike. So a consumer that reads only the
historian has nothing to join on. The Power BI reader sees a lane as one more device with a bare
`dev…` id, and so does a Grafana panel a site writes. Nothing removes a lane's readings either: no
application role may delete from the historian, so they stay until retention drops them. Marking
them for every consumer, and a way to remove them, are
[#935](https://github.com/Harri-Llewelyn/Aber/issues/935).

**A separate flag from `deployment`**, which is about where the connector runs rather than whether
the readings are real, but not an independent one: the table holds a simulated gateway to
`deployment = 'host'` (`gateways_simulated_is_host`). The Playback gateway is one, so a capture is
never replayed onto a remote gateway.

### Where captures are kept

`capture.py` writes a file, and the file is enough — the three things above all work with one on
disk. To share a capture, or to keep the only copy of a fault off somebody's laptop, there is the
**`broker-captures`** bucket and the **Capture** page.

**Filed by the subject recorded, not by the gateway a capture plays back as.** The path is
`<sparkplug_id>/<job or upload id>.json` — one capture per subject, each written to a path of its
own — so a `gwy…` prefix and a `dev…` prefix are both legitimate folders and the storage RLS
admits each. A capture stored before 1.5 keeps `<sparkplug_id>/capture.json`. The
CLI files by target because that is the only fact available when a person uploads a file by hand; a
page that records from a subject knows the subject, which is what makes the **Gateways** and
**Devices** tabs coherent. Playback still names its own target, which is a separate question.

**There is no capture panel on the gateway detail drawer any more**, and its removal was required
rather than tidier. It listed the bucket directly — objects with a name, a size and a timestamp —
and against one capture per subject at a deterministic path it could only ever show a single row
called `capture.json`, with the note, the message count and the manifest all in a table it did not
read. It also only ever covered gateways, and a device is now a subject in its own right.

| | read | upload / delete |
| :--- | :--- | :--- |
| Administrator, Shopfloor_Manager | yes | yes |
| Auditor | yes | **no** — a read-only role that can remove evidence is not one |
| Operator | no | no |

**The upload checks that the file is a capture**, not merely that it is JSON, with the rules
`plan_playback()` applies again before a playback: `aber_capture_version` matching the version this
stack reads, a numeric `capture_epoch_ms` and a non-empty `messages` array; each message an object
with a string `topic`, an object `payload` and a whole `offset_ms` that never goes back and stays
within 24 hours; and a topic an edge node publishes, with the device segment its type needs. A
refusal names the message by its index. The bucket has to accept several JSON-ish MIME types because
browsers report a hand-picked `.json` inconsistently, so the type is close to no check at all, and a
wrong file is otherwise discovered when somebody tries to *play* it: the worst moment, and the
furthest from the mistake.

**An upload begins on the server, and the file goes up second.** The page calls
`begin_capture_upload()`, which refuses to replace a stored capture the page did not show, or any
capture of a subject being recorded, and issues the path; then it uploads to that path; then
`register_uploaded_capture()` repoints the row, taking the size from the object rather than the
browser. It refuses a manifest whose `device_ids` is missing or is not an array of strings. That list
holds the ids of the devices the file records, or is `[]` for none, and playback makes its replay
lanes from it. The replaced file is deleted only once the row is repointed. A refusal at any step
leaves the stored capture as it was, and the page deletes the file a refused register leaves.
"Play a file…" also refuses a file naming a device this site does not have, because a replay lane
stands in for a device that exists here.

**A capture is deleted with its subject.** Deleting or purging a gateway or device cascades its
`captures` row away, and nothing then claims the file. The ingestion daemon deletes, through the
Storage API, every file no row, recording, open upload or playback names, once it has been untouched
for an hour, and the file a finalise replaced at once. A SQL `DELETE` on `storage.objects` would
leave the bytes in the storage backend, so nothing does that.

**Area plans no area names go the same way, from a CronJob of their own** (`0199`).
[`area_plan_sweep.py`](area_plan_sweep.py) runs hourly from this image as the `area-plan-sweep`
CronJob, with the ingestion key, as `cold_archive.py` does. It asks
`ingest_unclaimed_area_plan_objects()` for the `area-plans` objects no area has named for an hour,
such as the plan of an area the nightly purge deleted, and deletes them through the Storage API with
`capture_worker.py`'s storage client. It is not part of the daemon's sweep: a plan has nothing to
do with the broker, and a CronJob can be turned off on its own (`areaPlanSweep.enabled`).

**3D models no device names go the same way** (`0329`). [`device_model_sweep.py`](device_model_sweep.py)
runs hourly as the `device-model-sweep` CronJob (`deviceModelSweep.enabled`), over the same loop and
clients. It asks `ingest_unclaimed_device_model_objects()` for the `asset-3d-models` objects that no
device, no retired device's tombstone and no open proposal has named for a day.

**100 MiB**, sized from the traffic rather than picked. At the fleet's measured 0.95 msg/s a full
working day fits, and it is twice the 50 MiB cap `capture_jobs` puts on a recording, which counts
the bytes the file holds. That is the constraint that matters, because a capture that terminated
successfully and then failed to upload would be a recording lost at the last step.

**A capture names devices that are not the gateway it is filed under**, because it records whatever
was on the wire. That is not a leak across the prefix rule — every role that can read the bucket can
already enumerate the fleet through the directory — but it is why nobody below them can read it.

### Recording from the dashboard

`capture.py record` opens an MQTT subscription. A browser could open one only through the broker's
WebSocket listener (9001, `mqtt.<domain>` on the Ingress), and only with the recording principal's
password, a server-side secret a bundle would publish. So the **Capture** page is a page in
front of new behaviour in the ingestion daemon,
and [`capture_worker.py`](capture_worker.py) is that behaviour:
[`0055`](../supabase/migrations/archive/0055_capture_orchestration.sql) holds the tables and every gate.

**The daemon is the host, and there is no second principal.** It already holds `spBv1.0/#` and the
credential, so a capture costs no new broker connection — `observe()` appends to a buffer when a job
is active and the topic matches. A separate capture service would need its own broker account *and*
would split the `seq` stream, since `_last_seq` is keyed `(group, edge_node)`, making the daemon's
own gap detection fire permanently. That is [the single-writer ceiling](#the-single-writer-ceiling)'s
`$share` finding arriving from the other direction.

**Two tables, because a job and an artefact are different things.** `capture_jobs` records an act
that happened once; `captures` holds the artefact — subject, storage path, size, note and manifest —
and `playback_jobs.capture_id` references it. A capture uploaded through the browser never had a
job, so pointing playback at `capture_jobs` would mean two ways to name a capture, handled in four
places and wrongly in one.

**Three caps, auto-terminating on the first met, and they agree with the bucket.**

| cap | value | why |
| :--- | :--- | :--- |
| duration | 2 hours | |
| messages | 100,000 | ≈29 h at the fleet's 0.95 msg/s; ≈100 s at the 1,000 msg/s the stack sustains |
| size | 50 MiB | the file's own size: half the bucket's 100 MiB, and about a ninth of the daemon's 512Mi |

**A recording is held as the bytes of its file, and uploaded from them.** Each message is encoded
once, as it arrives, into the line it takes in the file, and the size cap counts those bytes. So a
capture the cap stopped is a 50 MiB file. When the recording ends, the file is uploaded from those
lines as a stream, with no second copy. Measured on 2026-10-19 with `tracemalloc`, recording to the
caps through `_JobState.append()` and `_finish()`: the buffer holds 1.03 bytes per byte counted for
a DDATA of ten named doubles, 1.02 for fifty aliased integers, and 1.14 at the message cap with one
metric a message (28.8 MiB). The upload adds 0.6 MiB. So a recording at the cap costs the daemon
about 55 MiB above what it uses already, about a ninth of `ingestion.resources.limits.memory`.

Until 1.5 the buffer held each message as Python objects, 3.4 to 6.6 bytes per byte counted, and
the file was built whole at the end with `indent=2`, 1.6 to 2.2 times larger again. On the dev
stack the daemon peaked at 488 of its 512Mi recording to the cap. A recording of fifty aliased
integers OOM-killed it at the end, which stopped ingestion for every gateway while it restarted.

**A capture records its edge node under any Sparkplug group**, as ingestion accepts it
([Resolution precedence](#resolution-precedence)): `observe()` matches the node's `sparkplug_id`, and
a device capture also the ids its device publishes under (below), never the group. A gateway whose
node publishes under a group other than its row's ingests normally, so its captures must not come
back empty.

**A capture opens by asking its edge node to rebirth**, because birth certificates cannot be
queried: `asset_config` holds birth *parameters* and `devices.last_birth_metrics` holds metric
*names*, and neither reconstructs a Sparkplug payload. The birth then arrives on the wire and is
recorded as ordinary traffic. The request goes through `request_operator_rebirth()`, as the
dashboard's Request Rebirth does. It is addressed to the group the node publishes under
([Rebirth Requests](#rebirth-requests-ncmd)), and it passes `force` to `request_node_rebirth()` —
the throttle exists to stop a flood driven by traffic, and a capture is one person pressing one
button under a single-flight lock. The throttle is still stamped, so a forced request does not leave
the node open to being asked again by the next message that notices a gap.

**`birth_captured` says whether the edge node's birth certificate, an `NBIRTH`, was recorded, and a
capture without one cannot be played back.** A replay is its own Sparkplug session, so the plan opens
at the first NBIRTH and a device's data replays only after its DBIRTH
([A replay is its own Sparkplug session](#a-replay-is-its-own-sparkplug-session)). A `DBIRTH` alone does not set the flag. The recorder asks the edge node to
rebirth for exactly that reason. `uses_aliases`, true only when some metric arrived with an alias and
no name, no longer changes whether a capture plays. Captures stored before 1.5 keep the flag as it
was then, when a DBIRTH alone also set it.

**The manifest exists so the page can describe a file it has not downloaded**: the metric names seen
(capped at 50 with the true count beside them, the way `record_ingestion_rejection()` caps
violations), `birth_captured`, `uses_aliases`, the topic count, the observed rate, and the captured
`device_ids` and `edge_node_ids` — those last two so the playback dialog can offer one dropdown per
captured device without pulling up to 100 MiB into a browser to populate a select. The metric names
leave out Sparkplug plumbing (`bdSeq`, `Node Control/*`, `Device Control/*`) and the identity
metrics, which are not the machine's. `node_metric_names` repeats those an edge node published about
itself, in an `NBIRTH`, `NDATA` or `NDEATH`, capped the same way, so the page lists a gateway's own
metrics apart from its devices' whatever made the gateway. A capture stored before the list has none,
and the page falls back to the names Aber's appliance publishes. `stop_reason` (`duration`, `operator`, `message_cap`,
`size_cap`, `restart`), `duration_ms` and `requested_seconds` say whether the recording ran the
window it was asked for or a cap or a restart cut it short, which the panel shows. A capture
recorded before them falls back to reading the file, which is slower and correct. The browser fills
a manifest for uploads on the pass that already validates the file, so an uploaded capture does not
read as broken beside a recorded one.

**Single-flight, in the database**: a partial unique index on a status of `PENDING` or `RECORDING`
allows one capture at a time across the whole stack, queued or running, where two browser tabs
cannot race it. Widening the index
to the subject would permit one per subject and turn the page's running card into a list; that is a
deliberate change rather than a default.

**Progress rides Supabase Realtime, and stopping is a column.** The daemon serves exactly one HTTP
endpoint — Prometheus `/metrics` — and `/api/v1/…` is a client-side convention inside
`frontend/src/api.js` that maps onto PostgREST, so a `POST …/stop` would need a server invented to
host it. Instead the daemon `UPDATE`s `capture_jobs` with bytes, messages and elapsed, `capture_jobs`
is added to the `supabase_realtime` publication explicitly, and the page sets `stop_requested` for
the daemon to read on its next one-second progress tick. A flag also survives a page reload, which a
fired-off POST would not.

**`capture_jobs` deliberately has no audit-trail trigger.** That trigger is opt-in per table, and
adding it here would look like consistency while writing a row per progress tick into an append-only
table no application role can prune. The acts are in the Audit Trail all the same, one row each,
written by the functions that perform them (`0193`): starting and stopping a recording, storing a
recording or an upload, issuing a download link, deleting a capture, and starting and stopping a
playback. `CAPTURE_RECORDED` is the daemon's own row, naming the person who asked for the
recording. Deleting a gateway or device writes a `CAPTURE_DELETED` row for each capture it takes.

**A failed upload is tried again.** An upload that got no answer (refused, reset or timed out), or
an answer of 5xx or 429, is tried four times in all, 2, 4 and 8 seconds apart, and the job fails
with the last error. Any other refusal fails it at once, since it would be refused again. Every
attempt presents the same key: the daemon reads `SUPABASE_INGESTION_KEY` once, at start, and has no
way to mint a fresh one.

**A planned restart stores the recording.** On SIGTERM the recording stops as **Stop** stops it,
goes on taking what arrives while the daemon receives until quiet, and makes one upload attempt with
what the shutdown has left ([the shutdown's order](#the-primary-host-and-the-state-every-gateway-watches)).
Its `stop_reason` is `restart`, unless a cap had already ended it. An upload waiting to be retried
makes its last attempt then. A job the shutdown cannot store is `FAILED` with a message that says
the ingestion service restarted. A rollout stops the old pod before the new one starts (`Recreate`).
A pod deleted by hand, or evicted, is replaced at once, so the old daemon may still be storing the
recording when the new one starts. The new one's sweep (below) leaves that job alone.

**Anything left `RECORDING` when the daemon boots becomes `FAILED`.** Without that, a daemon killed
mid-capture leaves a row counting down forever and a card that never clears. A `PENDING` job swept
the same way says it never started. The sweep (`ingest_reconcile_capture_jobs()`) takes only what
has gone quiet: a recording that has not reported for 45 seconds, longer than the pod's 30 s grace
period, and a job queued before that. Another daemon may still be storing a younger one as it shuts
down. So the worker sweeps again a minute after it starts (`RESWEEP_AFTER_SECONDS`), and fails what
nothing stored.

**A job never drops out of the daemon's sight.** Finalise and the failure write are each retried with
backoff (1, 2, 4, 8 and 16 seconds). A failure that still cannot be written is kept, and the worker
retries it every 30 seconds before claiming anything else. Meanwhile the row reads `RECORDING` and
the single-flight index refuses every other capture, so **Stop** ends a recording the daemon has not
reported on for two minutes: `request_capture_stop()` records it `CANCELLED`, with nothing stored.
A job that ended elsewhere, or whose subject was deleted, is dropped without an upload when the
progress gate says so (`ingest_report_capture_progress()`).

**Every job the recorder ends is counted, and a failed or stuck one raises an alert.** The daemon's
metrics endpoint counts each job by outcome, `aber_ingestion_capture_jobs_total{outcome}`:
`completed`, `failed` or `discarded`. A failure is counted once it is written, so one kept for a
retry is counted when the retry lands, and the startup sweep counts the jobs it fails. The label
takes those three values and never a job's or a subject's id. Grafana's *Capture or Playback
Failed* rule fires for an hour after a job fails, and *Capture or Playback Stuck* for a job still
queued or recording five minutes past its own limits (`0226`,
[`supabase/README.md`](../supabase/README.md#a-failed-or-stuck-capture-or-playback-reaches-someone-0226)).
A failure writes no Audit Trail row: the job history on the Capture page is its record.

**A device capture must hold the device.** It records its edge node's `NBIRTH` too, and the rebirth
request it opens with always produces one. So a device that published nothing during the window
fails the job, as an empty capture does, and the stored capture of that device is kept.

**A device capture hears its device under every id it publishes.** Not every device publishes its
issued `sparkplug_id`. One admitted from Quarantine keeps its own id, and one addressed by its
Factory+ `Instance_UUID` publishes that ([Resolution precedence](#resolution-precedence)). When the
job starts, the worker reads the device's `reported_identity` through PostgREST, as the ingestion
principal. `observe()` then keeps a device-level message whose device segment is the issued id, that
own id, or the device's UUID in any letter case, behind the subject's own edge node only. A device id
is unique behind one edge node and may repeat behind another (Sparkplug 3.0.0
`tck-id-topic-structure-namespace-unique-device-id`,
`tck-id-topic-structure-namespace-duplicate-device-id-across-edge-node`).

- **A failed read** still listens for the issued id and the UUID, and says so in the log.
- **The file and the manifest keep the id on the wire**, so a replay's device map is keyed by it.
  `ensure_shadow_devices()` and `start_playback_job()` resolve it as ingestion does (`0201`).
- **A recording that heard nothing from the device names the ids it listened for**, so an operator
  can compare them with the traffic. It no longer says the device published nothing.

**The daemon's authority over the bucket is a policy arm, scoped rather than narrowed.** A capture's
bytes travel over the Storage REST API, so no `SECURITY DEFINER` function can carry them into a
bucket; and write-only is not achievable either, because the upload is an upsert, storage-api serves
that as `INSERT … ON CONFLICT DO UPDATE`, and Postgres checks the SELECT policy for the row being
conflicted with. The arm is `is_ingestion_caller() AND is_active_capture_object(name)` — the daemon
can read, insert and overwrite exactly the one path named by the job it is running, which is never a
stored capture's file. Its only other reach is a file nothing claims, which it may read and delete.
Nothing is destroyed until its replacement's row is in place.

**The note is a field because of where it is shown.** An optional label given when a capture starts
— *"pre-trip bearing vibration baseline"* — appears on the list and, critically, inside the replace
confirmation, which names what it destroys rather than asking "are you sure". One capture per
subject bounds storage and the cost is real: a capture of a rare fault can be destroyed by a routine
re-record, and that modal is the only thing standing there.

### Playback from the dashboard

[`playback_worker.py`](playback_worker.py) is a **separate process**, with
[`0056`](../supabase/migrations/archive/0056_playback_orchestration.sql) behind it. It runs from the
ingestion image under a different command: what playback needs that is new is a separate process
holding a separate Supabase principal and its own broker credentials, none of which an image
boundary provides, and it publishes through `capture.py`'s `plan_playback()`, which is already in
that image.

**Not the ingestion daemon, because that account is the one the ACL is built around.** It holds
`read spBv1.0/#` and `write spBv1.0/+/NCMD/+` — rebirth requests and nothing else — and teaching it
to publish asset data would widen it, while `verify_gateway_binding()` cannot tell a forged message
under a correctly bound device from a real one. The `seq` objection that kept *capture* inside the
daemon does not apply in reverse: the worker takes nothing away from the daemon's view of the
stream. Its only subscriptions are its own node's NCMD and the primary host's STATE (below), which
carry no telemetry.

**The worker is a full Sparkplug edge node** (decided 2026-10-14). Until 1.5 it held no
subscription, on the argument that a second subscriber would split the daemon's view of `seq`. That
argument never applied to a node's own NCMD topic, and the shared `gateway` role already let the
credential receive `spBv1.0/+/+/%u/#` and `spBv1.0/STATE/#`. Without the subscription a replay
could not answer a rebirth: a daemon restarted mid-replay lost its alias table, asked the Playback
node to rebirth every 300 seconds, and wrote nothing for the rest of the job, which still ended
`COMPLETED`. Without STATE a replay ran to `COMPLETED` while ingestion was down. Each session now:

- subscribes at QoS 1 to `spBv1.0/<group>/NCMD/<gateway>` before its NBIRTH
  (`tck-id-message-flow-edge-node-ncmd-subscribe`), and to `spBv1.0/STATE/<PRIMARY_HOST_ID>` in the
  same SUBSCRIBE, and waits for the SUBACK. A refused subscription fails the job before any birth.
- waits for that STATE to say `online: true` before the NBIRTH
  (`tck-id-message-flow-edge-node-birth-publish-phid-wait`, `-phid-wait-online`). Only the
  configured host's topic is subscribed (`-phid-wait-id`), and a STATE stamped earlier than the last
  one seen is ignored (`-phid-wait-timestamp`). That is how the old connection's Will, arriving after
  a restarted daemon's new STATE, is told apart. The wait is `PLAYBACK_PRIMARY_HOST_WAIT_SECONDS`
  (60). If the host does not come online in that time, the session ends with a plain DISCONNECT
  and no birth, and the job fails saying ingestion is not consuming. Progress is reported during
  the wait, so Stop works.
- answers `Node Control/Rebirth = true` on its NCMD topic. It stops sending data, re-publishes the
  session's NBIRTH and the DBIRTH of each device born in it and not since dead, then continues
  (`tck-id-operational-behavior-data-commands-rebirth-action-1`, `-2`). The NBIRTH keeps the
  session's bdSeq, because no new connection was made (`-rebirth-action-3`). The births restart
  `seq` at 0, so every later message of that session carries the worker's own count, re-stamped on
  the wire bytes in the encoding each was recorded in. A request is answered within a second, even
  in a long gap. One that arrives before the session's NBIRTH is answered by that NBIRTH.
- ends the job when a valid STATE says `online: false`: it publishes the NDEATH, disconnects, and
  fails the job with how many messages went out (`-phid-offline`).

**Failing, not pausing, when ingestion goes offline.** Pausing until it returns was the
alternative. A paused job would
hold the one-per-target index for as long as ingestion stayed down, which during a crash loop is
unbounded. The messages due during the outage would also go out late, in a burst. A failed job
says what happened and frees the gateway. The cost is that a replay started again begins from the
start: the readings already published are written again, under the new run's timestamps.

`PRIMARY_HOST_ID` is the daemon's own variable, set from `ingestion.primaryHostId` on both pods. A
worker started without it (outside the chart) does not wait, as a node with no primary host
configured does not.

**A capture is replayed a message at a time, so the worker's memory does not grow with it.** The
worker downloads the capture into a temporary file in its `/tmp`, which the chart sizes to the
bucket's file limit (`supabaseStorage.captureFileSizeLimit`) plus 16Mi. It reads that file three
times, a message at a time: to check its shape, to plan and judge every message, and to publish.
So every refusal `plan_playback()` makes still comes before the first publish (`capture.FilePlan`).
Measured on 2026-10-19 with `tracemalloc`: 4.3 MiB above the worker's baseline for a 50 MiB
capture, and the same for one of 100,000 messages. The temporary file's pages count in the
container's `memory.current` while it is read, but the kernel can reclaim them.

The cost is time. Planning a 50 MiB capture takes 3 to 10 seconds on one laptop core before the
first message. Each message is then encoded as it is sent, in 30 to 300 µs depending on its
metrics, so a fast replay of a large capture is paced by that rather than by its speed. Until 1.5
the worker parsed the file whole and kept every planned message twice, about 39 MiB plus 4.6 times
the file's size. On the dev stack an 85.5 MiB capture OOM-killed its 256Mi within five seconds,
before it published anything.

**Two identities, which is the arrangement to understand first.** `Service_Playback` is a Supabase
principal — it reads the queue, reads the capture, writes status. The MQTT identity is **the target
gateway's own**, its `sparkplug_id` as username, supplied as a secret the way `MQTT_VALIDATOR_USER`
is. One says what the worker may do in the database, the other what the broker will carry.

| tier | what it stops |
| :--- | :--- |
| the job gate | `playback_jobs` refuses a target that is not `is_shadow` (a Playback gateway), in the database rather than the UI |
| credential possession | the worker is delivered credentials only for Playback gateways, so it cannot authenticate as a real gateway or a simulator |
| the broker role | `spBv1.0/+/+/%u/#`, the username being the `sparkplug_id`, confines each credential to its own edge node, so even a compromised worker reaches one gateway |

**That third tier is one pattern for every gateway, and it holds because the username is the id.**
The shared `gateway` role grants `publishClientSend` and `publishClientReceive` on
`spBv1.0/+/+/%u/#`, and the Dynamic Security plugin reads `%u` as the connecting client's
username. Before 2.1 the plugin did not substitute `%u`, so every gateway held a generated role of
its own; `mosquitto/README.md` records both measurements. Confinement is now per account through one
rule, which is why issuing a credential creates a client and no role.

**A playback worker can therefore subscribe widely and receive narrowly, and that is deliberate.**
The shared role grants `subscribePattern spBv1.0/#` so that a client's wildcard subscription
succeeds rather than being refused outright; what is *delivered* is decided separately by
`publishClientReceive`, which the shared role grants only for `spBv1.0/STATE/#` and, through `%u`,
that gateway's own subtree. `defaultACLAccess` denies both. So a worker holding a
target's credential may issue `spBv1.0/#` and still be handed nothing outside that edge node — the
confinement claim above holds, and it holds at delivery rather than at subscription.

**The broker cannot say "the Playback gateway", and does not need to.** A role is a list of topic
patterns; `is_shadow` is a database predicate, and no role can consult Postgres. Per-gateway
confinement delivers the guarantee anyway — a worker connected as
`gwyAAA…` cannot publish under `gwyBBB…`, and the broker drops the attempt at the network protocol
layer before any subscriber sees it. A topic-shaped rule such as `spBv1.0/+/+/simulated_#` is not a
narrower version of that: `#` is a wildcard only as a whole filter or immediately after a `/`, so
mosquitto 2.0.22 refuses to start on it, and the namespace it names cannot exist — the edge-node
segment is a gateway's generated `sparkplug_id` and `verify_gateway_binding()` rejects anything else.

**The gate is only a gate because RLS forbids the direct write.** `playback_jobs` takes no direct
write from any application role; `start_playback_job()` is the only path and the checks live inside
it, which is what makes "cannot target a production gateway" a property of the schema rather than of
the client.

**The worker's read of Storage is an arm of that policy, scoped to one object.**
`broker_captures_read_privileged` admits `Administrator`, `Shopfloor_Manager` and `Auditor`, each to
a stored capture only in the minute after `issue_capture_download()` recorded the download for them
(`0195`) — and `Service_Playback` holds none of those, so without an arm of its own every job would
fail at its first read with `42501`, visible only as a failed job. The arm is
`is_playback_caller() AND is_active_playback_capture(name)`: the capture of a job that is `RUNNING`
right now, and nothing else. With no playback in flight the worker can reach nothing at all in the
bucket, and it appears on the `SELECT` policy alone — a process holding broker publish rights must
not be able to overwrite the recordings it replays.

**The credential predicate is `gateway_has_broker_credential()`, not
`gateway_holds_a_credential()`.** The latter is `g.deployment = 'remote' AND g.enrolled_at IS NOT NULL` —
"is this a Remote gateway that completed enrolment" — which for playback is inverted: it refuses
every host-run gateway, which is what a playback target normally is, and admits only real hardware,
which is exactly what a playback must never publish as. `0056`'s predicate asks the question of both
routes — Remote enrolment, and the `CREDENTIAL_ISSUED` audit row that is the only record a host-run
mint leaves — and subtracts revocation. Liveness is not the predicate either: a playback target is
legitimately `OFFLINE`, because nothing publishes as it until a playback runs.

**The worker reports what it holds, on a heartbeat**
([`0057`](../supabase/migrations/archive/0057_playback_worker_reports_its_reach.sql)), because the database
knows whether the *platform* issued a credential and cannot know whether the *worker* was given the
password — delivery reaches the worker through a projected Secret, on the kubelet's schedule. The
timestamp is the part that earns its place: an empty list with a recent report means the worker is
running and holds nothing, while no recent report means the worker is down. A stale report never
blocks a playback; the list is then unknown rather than empty, and the gate and the worker still
refuse whatever they always refused. Nothing secret is stored — a `sparkplug_id` is the MQTT
username and is on the Gateways page already.

### Issuing a playback credential delivers it (`0078`)

**Playback was broken on a stack that looked configured, and every surface agreed with itself.**
Measured before the fix:

| | |
| :--- | :--- |
| The Playback gateway | `gwy16…` |
| The broker's only gateway account | `gwy11…`, for a gateway deleted long ago |
| `gateway_has_broker_credential()` | **false** |
| What the worker held | a `gwy16…` password from `.env` that nothing had ever issued |
| Connecting with it | **`CONNACK rc = 5, not authorised`** |

Nothing reported this. `mosquitto.conf` runs `allow_anonymous false`, Sparkplug publishes at QoS 0 —
no PUBACK — so past the CONNECT there is nothing a publisher can observe, and a password sitting in
`.env` looks exactly like configuration whether or not it was ever real.

**Two things were wrong and only one was the credential.** `_credentials()` ran *once*, in `main()`,
so even a correctly issued password reached the worker only after
a restart of the playback worker — and an operator who had just clicked *Generate
broker credential* had no reason to think a container recreate was outstanding. It now re-resolves
every pass and logs the gateway ids it gains or loses.

**The worker does not mint, and that was the design decision.** Letting it issue its own credentials
would have needed no delivery mechanism at all. It was rejected on the credential service's own
stated ground — a holder of `MQTT_CREDENTIAL_SERVICE_TOKEN` can *"publish Sparkplug telemetry as any
gateway on the site"* — and because `_credentials()` calls itself **tier two of three** precisely
because the worker *cannot authenticate as a gateway whose password it was not given*. A minting
worker deletes that tier. So minting stays a human, Administrator-or-Shopfloor_Manager act with an
audit row; only delivery is automated.

**Which credentials may be delivered is decided by the database.**
`gateway_is_playback_delivery_target()` returns `is_shadow` on an unarchived gateway (`0183`) —
the flag `playback_target_must_be_shadow()` admits a playback target by — and the edge function
passes it to the credential service as `deliver_to_playback`. Not computed in the edge function,
and not in the service: the service holds a `sparkplug_id` and no database access by design, and
two definitions of *"is this a playback target"* would eventually disagree. The disagreement is a real machine's broker password in a file
the replay worker reads. It is a **separate function** rather than a column on the authorisation
gate for a migration-replay reason that cost this stack an outage — see
[`supabase/README.md`](../supabase/README.md) under `0078`.

**Each delivery prunes the file to the current targets.** The edge function also passes
`playback_delivery_targets()`, the gateways the predicate is true for, as `playback_targets`, and
the service drops every delivered password whose gateway is not on that list. Until `0183` the
predicate was `is_simulated`, so every Node-RED simulator's password reached the worker; the first
Playback gateway delivery after the upgrade removes them. `test_playback_credential_delivery.py`
holds the predicate and the list to `is_shadow`.

**The path is one string in four places** — the writer
([`mosquitto-credentials.mjs`](../scripts/lib/mosquitto-credentials.mjs)), the reader
([`playback_worker.py`](playback_worker.py)), and in the chart the mount and the Secret item
projected into it. Python and JavaScript cannot share a constant, and a mismatch is silent at
*both* ends: the write succeeds and the read finds nothing, so the worker correctly reports "no
credentials issued".
`scripts/check-docs-drift.mjs` asserts all four agree.

The delivery is a **second key in the broker's existing credential Secret**, not a
second Secret: `gateway-credential`'s Role grants `patch` on exactly one Secret by name, and a new
one would widen the authority of the component that mints broker credentials. The playback pod
mounts that one key via `items:`, so it never receives anything else the Secret holds.

**Delivery is not instant on Kubernetes, and the wait is the kubelet's.** The service patches the
Secret as it answers the request, but the worker reads a *projected Secret volume*, and those are
refreshed on the kubelet's sync period — a minute by default, plus its cache TTL. Measured on k3d:
the Secret held the new password while the pod's copy was still empty, and the worker logged the
gain about a minute after the mint. So a credential issued from the page reaches the worker within
roughly a minute rather than "within a few seconds", and a playback started inside that window is
refused by the dialog for a target the platform has already provisioned.

**A re-issue is reported, which it was not before `0129`** — and it is the ordinary case, because
the broker holds one password per gateway and every mint after the first *replaces* one.
`playback_report_credentials()` carried edge-node ids and nothing else, so the reported set was
identical before and after a rotation: the worker went on reporting the target while holding the
previous password, the dialog offered it, and the job failed at CONNACK with `rc=5` a second later.

The worker now also names the gateways it has picked up a **new** password for since it last
reported, and the database stamps those with `now()` in
`playback_worker_status.credential_observed_at`. `playback_stale_credentials()` compares that with
the gateway's last `CREDENTIAL_ISSUED` row — which already existed, because the playback delivery is
the same mint call with `deliver_to_playback` set — and both the dialog and `start_playback_job()`
refuse a target whose credential was issued after the worker last saw one.

Three properties of that worth keeping:

- **Ids from the worker, the timestamp from the database.** A timestamp taken on the worker would be
  compared against one taken by Postgres, so any offset between the two clocks could make a
  credential the worker had just picked up look older than the issue that delivered it — and refuse
  a target that works.
- **No fingerprint of the password.** `playback_worker_status` is readable by Administrator,
  Shopfloor_Manager and Auditor. A truncated hash is not the password but is derived from it, and a
  sparkplug_id and a timestamp are derived from nothing.
- **Absent is unknown, not stale.** A worker that has reported no observation — one from the release
  before `0129` — is not refused, or the release introducing this would break playback on the
  rollout that delivers it.

**What the stamp cannot tell.** It is taken when a report lands, and it says only that the worker
took *some* new password. So a report that lands after a re-issue, about a password read before it,
makes the previous password read as current. That happens to a report in flight as the re-issue
lands, to one retried after a failed report, and to a worker restarting before the kubelet copies
the re-issue. A playback started then fails at CONNACK until the kubelet copies the new password.
The stack suites that replay therefore also wait until the worker's file holds what the delivery
Secret holds (`await_playback_credential()` in [`test_playback_replay.py`](test_playback_replay.py)).

**The delivered password is tried first, and the Helm value when the broker refuses it** (`0191`).
The credential dialog's fallback, for a re-issue whose delivery failed, is to set
`secrets.mqttPlaybackCredentials` and upgrade. The delivered file still holds the password the
previous delivery wrote, which the re-issue has just replaced at the broker. When the file always
won, the worker went on using that old password after the upgrade, and every playback failed at
CONNACK. Neither fixed order is right: if the Helm value always won, a value set once during an
outage would override every later delivery. So the worker holds every source's password for a
gateway, in the order delivered, Helm value, `MQTT_PLAYBACK_USER`/`MQTT_PLAYBACK_PASSWORD`. When
the CONNACK refuses one as bad credentials (rc 4 or 5; the worker speaks MQTT 3.1.1), it tries the
next with a new CONNECT and the next bdSeq, and plans the replay again for that bdSeq. It logs which
source the broker accepted and tries that one first on the next job, until any of the gateway's
passwords changes. A refusal for any other reason is not retried. The worker reports the sources
it holds, in the order it tries them, in `playback_worker_status.credential_sources`, and the
Start Playback dialog says which password it uses.

**The empty file is the normal state and must not read as a fault.** The chart creates
`playback_credentials.json` on every install and the pod projects it whether or not anything has
been delivered, so a stack with no playback target presents a *blank* file rather than a missing
one. `_file_credentials()` treats both as "nothing delivered": read as malformed, the blank file
produced an `ERROR` every three-second poll, forever, on a stack whose only fault was having no
playback target yet.

### The Playback gateway, and its shadow devices

[`0060`](../supabase/migrations/archive/0060_playback_gateway_and_shadow_devices.sql) seeds a dedicated
`Playback` gateway (`gwy160000000000400080000`, `is_shadow`), and a BEFORE INSERT trigger on
`playback_jobs` refuses any other target.

**Two publishers on one edge node is not a race, it is a corrupted stream.** `seq` is scoped to the
edge node rather than the connection, so a simulated gateway that Node-RED is publishing as while a
playback runs increments two private counters into one shared sequence: the daemon sees 41, 12, 42,
13, concludes a message was dropped and asks for a rebirth. The live node then births mid-playback,
the alias table is rebuilt from *its* metrics while replayed frames still carry the old aliases, and
the next frame trips the detector again. Every part of that loop behaves as designed, and staggering
or throttling one side does not fix it.

**A stand-down NCMD was considered and rejected.** Sparkplug defines four node control metrics —
Rebirth, Reboot, Next Server, Scan Rate — so it would be a private name conformant nodes ignore
while the dashboard reports success; and "stop reporting" is not idempotent and on a real plant
blinds whoever is watching. Quieting a simulator is legitimate and belongs in the simulator, as a
per-gateway flag in Node-RED's own flow context with no MQTT command involved.

**Shadow devices are lanes, not copies.** `ensure_shadow_devices()` mints one device per captured
device, bound to the playback gateway, carrying `devices.shadow_of`, and returns the map
`start_playback_job()` wants. They are reused rather than minted per run, so a chart comparing a
machine with its replay holds still between runs. What is copied is the **metric contract** — the
device's `device_submodels` rows — because a replay judged against no schema is either unjudged or,
under `conformance_policy = enforce`, wholly rejected while the job reports success. What is
deliberately not copied is the **nameplate**, and `0060` carries a self-check that fails if a shadow
ever gains one: `device_nameplate` is IDTA Nameplate and holds a serial number, which identifies one
physical object, so a copy would make the AAS Part 5 export emit two Asset Administration Shells
asserting the same asset identity. A shadow is not a product and has no manufacturer; links are
resolved through `shadow_of` rather than duplicated, for the ordinary reason that a copy goes stale.

**The Playback gateway needs its own broker credential**, issued from the dashboard like any
host-run gateway's. It is `is_shadow`, so the issue also delivers the password to the worker
([above](#issuing-a-playback-credential-delivers-it-0078)); `MQTT_PLAYBACK_CREDENTIALS`
(`secrets.mqttPlaybackCredentials`) is a manual fallback, which the worker tries when the broker
refuses the delivered password.

**Every job ends with the session's NDEATH, so the gateway reads `OFFLINE` between replays.** The
worker registers that NDEATH as its Will at CONNECT and publishes it at QoS 1 before DISCONNECT,
whether the job finished, was stopped or failed; a worker that dies mid-replay is announced by the
Will. Its bdSeq is the worker's own, one more on every CONNECT, and every replayed NBIRTH and NDEATH
is rewritten to carry it, because a recorded bdSeq numbered the recorded node's connection and the
daemon ignores a death that does not match the open session
([*A death from an earlier session*](#a-death-from-an-earlier-session)). A recorded NDEATH ends the
session where it was recorded, and the next message opens the next one.

**A session the broker cut is ended by the job's finish.** When the Playback gateway's credential
is re-issued, Dynamic Security disconnects the worker as an administrative action and publishes no
Will. The worker cannot send the NDEATH either: its password no longer works. So
`playback_finish()`, which the worker calls once its session has ended, sets the gateway `OFFLINE`
if it still reads `ONLINE`, and its replay lanes `OFFLINE`, as an applied NDEATH does (`0193`; the
host's side of `tck-id-operational-behavior-edge-node-termination-host-action-ndeath-node-offline`
and `-devices-offline`). Nothing is published. This cannot overwrite a newer playback's `NBIRTH`:
no other job can be queued onto the gateway until the finish commits.

**A re-issue reaches the worker within about a minute**, and until then the worker holds the
previous password. That used to fail silently and is now caught: `connect()` returns after the
TCP handshake and the CONNACK arrives later on the network loop, so a *wrong* password connected at
the socket level, was refused with `rc=5`, and every QoS 0 publish after it was dropped locally with
no error anywhere — the job ran to completion, reported the full message count, and moved nothing.
The worker now waits for the CONNACK and fails the job naming the stale credential. The credential
check beside it cannot see this case: it refuses a *missing* password, and a stale one is not
missing.

**They are minted on demand, not up front**, which is worth stating because the opposite is the
natural assumption. `ensure_shadow_devices()` takes a **capture id**, so a stack that has never
replayed anything has none at all, and the ones it does have are exactly the devices some capture
recorded — never the whole fleet.

**On the Devices page they are hidden by default and carry a `REPLAY LANE` badge when shown.** The
first playback would otherwise double the list: six machines becoming twelve rows, the new ones
holding the same schema and similar readings as the machines they sit beside. The toggle appears
only once a lane exists, and the badge is on the row rather than implied by the filter, because the
question a reader has about a number here is whether it **happened** — and for a replay lane the
answer is yes, on the real device, on the day the capture was taken.

**The gateway offers no Archive, no Rebirth and no Edit.** Archiving the last one is refused by
[`0067`](../supabase/migrations/archive/0067_the_playback_gateway_cannot_be_archived_away.sql) in the
database, because `ensure_shadow_devices()` finds the gateway *by flag* and the failure would
otherwise surface weeks later at job time. A rebirth from the page would reach the worker only
while a replay runs, and the daemon already asks for one whenever it needs it. And **editing is withdrawn because the
form offers writes the database refuses**: `gateways_shadow_is_simulated` is `NOT is_shadow OR
is_simulated`, so choosing Remote, Third-party or Host in the Type control sets `is_simulated = false`
and the save comes back a CHECK violation. Three of that control's four options are dead ends on
this one row. **Deleting it is refused too** (`0193`), and so is deleting any gateway a playback was
published as. The seed would bring the row back at the next boot, but not the record of who
replayed what, because the `playback_jobs` rows would go with the gateway.

### What a failed playback looks like, and the one thing it cannot show

Every refusal the worker can make is written to `playback_jobs.error` and shown verbatim on the
Capture page, because the sentence the gate or the broker produced is the one an operator can act
on. The job is `FAILED` and the banner carries the reason: no credential held for the target, the
capture unreadable or not JSON, a device in the file with no mapping, a rebasing the daemon would
reject, a broker that refused the socket — and, the one that used to be silent, a CONNACK that
never came or came back non-zero. `rc=4` and `rc=5` are named apart from the rest, because they are
the two an operator fixes by re-issuing the credential rather than by looking at the broker.

**A connection lost mid-replay fails the job.** A message counts as published only once paho has
accepted it on a connection that has not dropped. A refused publish (`MQTT_ERR_NO_CONN`) or a
disconnect paho reports ends the job `FAILED`: *publishing stopped after N message(s): the broker
connection was lost*. Re-issuing the Playback gateway's credential is the common cause, because the
Dynamic Security plugin drops a client whose password changes. Before this, a replay re-issued at
message 8 of 41 ended `COMPLETED` with all 41 counted, and the historian held 7 readings.

**A playback the operator stops is `CANCELLED`, not `COMPLETED`** (`0107`). `request_playback_stop()`
can only set the flag while a job is running, and the worker reports the count it reached with no
error, so the end state used to be indistinguishable from a capture published in full. The status
now reads the flag, and an error still outranks it: a job that was asked to stop *and* failed is a
failure.

**A stopped playback is an outcome, not a failure.** The Capture page shows a `CANCELLED` job as a
neutral notice saying how many messages were published before it was stopped, and the worker logs
it as stopped by the operator, not as complete. Only `FAILED` is red.

**The startup sweep says what happened to each job it fails** (`0191`). A job still `PENDING`
never started, so nothing was published. A `RUNNING` job whose last report was 0 published nothing.
Any other gives the count from its last report. All three used to say *publishing stopped partway*,
including a job killed for memory before its first message. The wording names no cause: the
worker cannot tell a restart from a kill. The worker reports progress straight after its first
publish, and while it waits for the primary host, so `messages_total` is on the row even for a
playback that finishes within a second.

**Stop takes effect within a second, even in a long gap** (`0191`). The worker waits for each
message's due time in slices of at most a second, and reports progress after each slice, which is
when it reads the stop flag. It used to sleep until the next message in one call. A capture with a
ten-minute silence kept a stopped job `RUNNING` for the whole silence, with its heartbeat frozen.
Each report stamps `playback_jobs.progress_reported_at`. A Stop on a `RUNNING` job whose last
report is more than a minute old ends the job in the database as `CANCELLED`, with the count it had
reported. So a worker that has hung no longer holds the Playback gateway until it restarts. A
worker that comes back is told to stop by its next report, and its finish leaves the row alone.

**The end of a job, and the startup sweep, are retried.** `playback_finish()` is retried with
backoff (1, 2, 4 … 30 seconds) for five minutes (`PLAYBACK_FINISH_RETRY_SECONDS`). A finish that
never gets through leaves the row `RUNNING`, which Stop then ends as above. The startup sweep
(`playback_reconcile_jobs()`) is retried every poll until it runs, and nothing is claimed before
it has: a sweep that ran after a claim would fail the job just claimed. The pod's initContainer
waits for PostgREST itself, not only for the API gateway. Before this, one `PGRST002` at either
point left the job `RUNNING` until a restart.

**The worker's heartbeat runs on a timer.** `playback_report_credentials()` is called from its own
thread every 30 seconds, while a job runs as well as between jobs. It used to run only between
jobs, so any playback longer than two minutes made the dialog say the worker was not running.

**Past the CONNACK there is nothing to observe, and that is a property of Sparkplug rather than of
this worker.** A publish the broker refuses is dropped with no PUBACK at QoS 0, so a job whose
topics were wrong would count every message as sent and report success having moved nothing. The
answer is not an instrument — there is none to build at QoS 0 — it is that the topics cannot be
wrong: `plan_playback()` rewrites every one onto the edge node the worker authenticated as. Three
stack suites replay on a live stack and assert the rows arrived under the replay lane and under no
other asset: `test_playback_replay.py` replays an uploaded file, `test_recorded_capture_replay.py`
one the daemon recorded, and `test_capture_lifecycle_stack.py` a gateway's capture of two devices.
That check is the observation the protocol will not give.

**The sanity window is reported, and a total loss is refused** (`0109`). A capture carrying
timestamps the daemon will drop — a stale reading, a device clock skewed against the recorder's, a
hand edit — used to be published anyway with a warning in the worker's log, which an operator on
the Capture page has no reason to read. The daemon's answer to an out-of-window metric is a counter
and not an error, so nothing travelled back, and the job was recorded `COMPLETED` with its full
`messages_sent` having written nothing (#216). The worker now splits the case:

| the plan | | |
| :--- | :--- | :--- |
| every reading out of window | refused, `FAILED` | a total no-op is never what anyone wanted, and the reason names the first offending timestamp |
| some of them | published, `COMPLETED` | with the count on `playback_jobs.messages_out_of_window`, and a notice on the page saying what was lost |
| none | published, `COMPLETED` | the overwhelmingly common case, and it says nothing |

**The refusal is decided per metric, and the count is per message**, because that is
`process_ddata()`'s rule: a metric is judged on its own timestamp and falls back to the payload's
only when it has none — where none means absent *or* zero, which is the `HasField` plus `> 0` test
the daemon applies. So an edge node with a skewed clock stamping payloads whose metrics each carry
the device's own time loses nothing, and a capture whose every message loses one reading and keeps
another is a capture that writes. Reading the payload clock as a verdict of its own would refuse
both, from a page that has no `--allow-unsane`.

`capture.py play` still refuses **both** cases unless `--allow-unsane` is passed, and that
difference from the worker is deliberate: the CLI has an escape hatch to pass and a person at a
terminal to read the message, and the page has neither — while a capture with one stale device clock
would become unplayable from the page if it refused as bluntly.

The count is what the worker **computed** would be dropped, from the same plan it published. It is
not what the daemon actually dropped; nothing reports that back, which is the whole problem. It is
zero on every job written before `0109`, where it means "nobody counted".

**What this still does not do** is say so *before* the click. The estimate needs the plan, and the
plan is built by the worker after it claims the job — the page would have to download and parse the
capture itself to show it in the dialog.

### The worker's metrics endpoint, and the alerts on a playback

**The worker serves one HTTP endpoint**, `GET :9109/metrics` (`PLAYBACK_METRICS_PORT`, 0 disables
it), and one series on it: `aber_playback_jobs_total{outcome}`, the jobs it ended. The outcome is
`failed`, `cancelled` or `completed`, as `playback_finish()` ranks them: an error first, then a
stop. A job is counted once its end is recorded, so one whose finish never got through is not
counted, and the startup sweep counts the jobs it fails. Each outcome is present at zero from
startup. It has no credential, so it carries a count and nothing else: no job, capture or gateway
id. It is the daemon's handler (`metrics.start_metrics_server()`), so it answers only `/metrics` and
`/`, and a port it cannot bind is logged and survived.

On Kubernetes, `playback.metrics` sets the port, the pod carries the scrape annotations Alloy
reads, and the network policy admits `alloy` to it. There is no Service and no probe. A probe
reading the endpoint would learn only that the process is alive, because the endpoint answers from
its own thread whatever the worker's loop is doing, and the kubelet knows that already.

**A failed playback, a stuck one and a silent worker raise alerts** (`0226`). *Capture or Playback
Failed* fires for an hour after a job fails. *Capture or Playback Stuck* fires for a job still
queued or running five minutes past its own limits: queued with the worker free, or a minute without
a progress report. *Playback Worker Not Reporting* fires while a playback is queued or running and
the heartbeat is more than two minutes old, the age at which the playback dialog calls the worker
not running. It never fires on the heartbeat's age alone, so a site with `playback.enabled: false`
is quiet until someone queues a playback that nothing will run. The reasons are in
[`grafana/README.md`](../grafana/README.md).

### What the page adds that the CLI cannot, and two things neither does

- **The device map from dropdowns**, built from the replay lanes of the Playback gateway,
  instead of typing 24-character ids.
- **A refusal for any target but the Playback gateway**, in the database: `start_playback_job()`
  refuses a gateway that is not simulated, and the `playback_jobs` trigger one that is not
  `is_shadow`. The CLI has no view of the directory, so it checks only that `--as-gateway` is the
  account it connects as.
- **The credential state shown before the click**, using the gate's own predicate as a computed
  field, so a job is not accepted and then failed a second later.

**No burst mode, and `--speed 0` stays refused.** Speed divides both the send schedule and the
timestamp rebasing, so as it rises every message converges on one millisecond — and the historian
inserts `ON CONFLICT (time, asset_id, metric_name) DO NOTHING`. A burst replay of 100,000 messages
would write one row per metric and silently discard the rest: a successful-looking run against an
almost-empty table. Publishing flat out while still advancing timestamps by the recorded intervals
is a different feature with a different argument, and is not this one.

**No in-browser payload editor.** The capture file is JSON *specifically* so it can be hand-edited,
and playback re-encodes to whatever encoding each message arrived in. A text editor already does
everything a hex or protobuf UI would, and a metric-override flag on `play` would be the same
operation with more surface.

### Configuration

| Variable | Used by | Default |
| :--- | :--- | :--- |
| `MQTT_CAPTURE_USER` / `MQTT_CAPTURE_PASSWORD` | `record` | falls back to `MQTT_INGESTION_*` |
| `MQTT_PLAYBACK_USER` / `MQTT_PLAYBACK_PASSWORD` | `play`, and the worker's single-target fallback | none |
| `MQTT_PLAYBACK_CREDENTIALS` | `playback_worker.py` | empty — a JSON object keyed by `sparkplug_id` |
| `SUPABASE_PLAYBACK_KEY` | `playback_worker.py` | none — it authenticates as `Service_Playback` |
| `PRIMARY_HOST_ID` | `playback_worker.py`'s sessions, which `play` opens too | none — no wait for STATE; the chart passes `ingestion.primaryHostId` |
| `PLAYBACK_PRIMARY_HOST_WAIT_SECONDS` | `playback_worker.py` | `60` — how long a session waits for the primary host to be online |
| `PLAYBACK_FINISH_RETRY_SECONDS` | `playback_worker.py` | `300` — how long recording a job's end is retried |
| `PLAYBACK_METRICS_PORT` | `playback_worker.py` | `9109` — the metrics endpoint's port; `0` disables it. The chart sets it from `playback.metrics` |
| `CAPTURE_BUCKET` | `storage-init`, the dashboard, both workers | `broker-captures` |
| `CAPTURE_FILE_SIZE_LIMIT` | `storage-init` | `104857600` (100 MiB) |

The chart's setting is `supabaseStorage.captureBucket`, which reaches `storage-init`, the dashboard,
the capture worker in the ingestion Deployment and the playback worker. Renaming the bucket also
means changing `supabase/storage-policies.sql`. A bucket with no policies is invisible to every
browser-facing role and a policy naming a bucket that does not exist is dead text — neither errors.

`record` defaults to the ingestion principal because recording is a read: its role grants it read
of `spBv1.0/#` and no asset write at all, so a mistyped subcommand cannot publish. `play` has no
default and no fallback, because there is no gateway this tool should pick on an operator's behalf.

**`MQTT_PLAYBACK_CREDENTIALS` is empty by default and the worker starts anyway.** A stack that has
issued no playback targets is correctly configured for having none; the worker says so once at boot
and refuses each job with a message naming the gateway it lacks a credential for, rather than
failing to start and taking the diagnosis with it.

---

## TimescaleDB Telemetry Mapping

| Sparkplug value | Column |
| :--- | :--- |
| `int_value`, `long_value`, `float_value`, `double_value` | `val_double` |
| `boolean_value` | `val_bool` |
| `string_value` | `val_string` |
| no value set | skipped |

`Asset_ID` and `Asset_Name` are excluded — they carry identity, not telemetry.

**Signed integers are read through the metric's datatype.** Sparkplug carries Int8, Int16 and
Int32 in the `uint32` `int_value` and Int64 in the `uint64` `long_value` as two's complement, so
without the datatype an Int32 of −5 reads as 4294967291. Only a birth must carry `datatype`, so the
daemon keeps the datatypes each NBIRTH and DBIRTH declares, by alias per edge node and by name per
device, beside the alias table, and reads a DDATA that omits it through them. A signed value is
masked to its width and sign-extended, which accepts both encodings in use (an Int8 of −5 as
`0xFFFFFFFB` from Tahu's Java encoder, `0xFB` from its Python one); unsigned types and DateTime
(epoch milliseconds) are stored as they arrive. With no declared datatype the value is stored
unsigned, as before, and counted in `aber_ingestion_integer_datatype_unknown_total`: guessing a
width would corrupt an unsigned counter to repair a signed one. `i3x/i3x_service.py` mirrors all
of this.

**The JSON encoding reads into the same protobuf metric.** `json_metric_value()` takes the first of
`int_value`, `long_value`, `float_value`, `double_value`, `boolean_value`, `string_value` and a bare
`value`, which is typed by what it holds. An integer goes into `int_value` as its two's complement,
or into `long_value` when the key, a 64-bit datatype (Int64, UInt64, DateTime) or its size needs 64
bits; a negative one with no datatype is marked Int32 or Int64 so it reads back signed. A
`float_value` is rounded to 32 bits, as the protobuf field would round it. A value that is not the
JSON type its key names, or does not fit its field, drops that metric with a warning and the rest
of the payload lands. The reader is `json_payload()` in `capture.py`, which the playback recorder
decodes with too. i3X reads JSON through a mirrored copy of `json_metric_value()`, and both suites
assert `test-harness/fixtures/sparkplug-json-values.json`.

Rows are keyed by **`sparkplug_id`**, never by name, so a rename never breaks a series. The
`assets` dimension row is upserted on every write with the current display label.

**A DBIRTH's values go to `asset_config`, not the historian, each with the device's time.**
`store_birth_parameters()` sends each value's `stated_at`: the metric's own timestamp, else the
payload's, else the time it arrived, as for a DDATA sample (`birth_stated_at()`). So a stored birth
and a sample can be ordered by one clock, as i3X's fill does after a restart. No sanity window
applies, since a birth's values are kept whatever its time says. `updated_at` stays the database's
time ([*A stored birth keeps the time the device stated it at*](../unreleased/migrations/0359.md)).

### Two integrity rules

- **`ON CONFLICT … DO NOTHING`**, not `DO UPDATE`. The historian records what was observed; it is
  not a mutable store. An upsert let any publisher rewrite history at a timestamp of its choosing.
  A genuine duplicate is a redelivered MQTT message, and the first write already recorded it.
- **A sanity window on device-supplied timestamps** — `TELEMETRY_MAX_AGE_SECONDS` (24 h) and
  `TELEMETRY_MAX_FUTURE_SECONDS` (5 min). Deliberately asymmetric: late data is normal (a gateway
  buffers through an outage and flushes on reconnect), whereas data from the future is always a
  clock fault. A metric flagged `is_historical`, a replay, may be as old as
  `TELEMETRY_MAX_HISTORICAL_AGE_SECONDS` (7 days) instead; see [Loss model](#loss-model).
  Out-of-window metrics are **rejected, not clamped** — clamping would relabel a reading as having
  happened at a time it did not, and would pile every sample from a broken clock onto one timestamp
  where the primary key collapses them anyway. Each refusal is counted by edge node and reason.

### The historian writer

`process_ddata()` decides — resolution, binding, aliases, the sanity window, conformance — and hands
the rows to the historian writer, one thread that owns the TimescaleDB connection. The writer takes
whatever has accumulated in its queue, up to `TELEMETRY_BATCH_MAX_MESSAGES` (500), and writes it as
**one transaction**: one upsert carrying each asset once, one `execute_values` carrying every row in
arrival order (`TELEMETRY_INSERT_PAGE_SIZE` tuples per statement), one commit.

**Under light traffic nothing changes.** A message arriving at an empty queue is written on its own,
so the latency is one commit, as it was when the callback thread wrote it. Under load the queue
fills while a commit is in flight and the next transaction carries everything that arrived meanwhile.
That is what moves the ceiling: the cost of a transaction is almost all fixed — about 2.4 ms of
round trip and commit against about 0.04 ms per row — and it is now paid once per batch.

Measured against the shipped TimescaleDB, 200 messages per size, same host, mean per message, when
each message was still its own transaction:

| metrics per message | before | after | metrics/s before → after |
| ---: | ---: | ---: | :--- |
| 1 | 2.45 ms | 2.46 ms | 409 → 407 |
| 10 | 7.59 ms | 2.92 ms | 1,317 → 3,429 |
| 40 | 24.48 ms | 4.07 ms | 1,634 → 9,835 |

"Before" and "after" there are one statement per metric against one per message. Read the marginal
row cost off the table: 0.04 ms. Under report-by-exception a DDATA usually carries *one* metric,
which is why per-message batching was worth nothing there and cross-message batching is worth
everything.

**Failure granularity is still one message.** A transaction carrying more than one message that
fails is retried one message at a time, so the message at fault is the only one lost — counted by
`aber_ingestion_write_failures_total` as before — and `aber_ingestion_write_batch_failures_total`
records that a batch had to be split. A message whose every metric was filtered still upserts its
asset row and still counts as written; the empty telemetry statement is guarded, since
`execute_values` on an empty list is a syntax error.

**A row older than the rollups reach records its hour.** The rollups' refresh policies reach back
25 hours. A row older than `ROLLUP_POLICY_REACH_SECONDS` (23 hours) has its UTC hour inserted into
the historian's `rollup_refresh_requests`, one row per hour per transaction, after the telemetry and
in the same transaction. A job on the historian refreshes those hours in every rollup
([`timescaledb/README.md`](../timescaledb/README.md#aggregatessql)). Few rows are that old besides
a replay: a live reading is refused past 24 hours. So a live batch normally issues nothing extra.
The insert runs under a savepoint: if it fails, the batch's rows are still committed, and
`aber_ingestion_rollup_windows_failed_total` counts the hours the rollups will lack. Where the chart
turns the rollups off (`timescaledb.rollups.enabled`), it sets `TIMESCALEDB_ROLLUPS_ENABLED=false`.
The daemon then records nothing, takes no savepoint and moves neither counter, and says so once at
start.

**What runs after the commit runs on the writer thread**: the UNS republish and the conformance
record, per message, in arrival order. Both were on the callback thread before and neither raises
into the writer.

**The queue is bounded** (`TELEMETRY_QUEUE_MAX_MESSAGES`, 10,000). A full queue holds the callback
thread for `TELEMETRY_QUEUE_PUT_TIMEOUT_SECONDS` (5) first — the broker sees a slow consumer, which
is backpressure — and only then drops, with `reason="write_queue_full"`, so a writer that is merely
slow costs latency and a writer that is stuck costs a counted drop rather than a hung daemon. While
the historian is down the drop is at once, as `db_unavailable`, and the queue is what holds the
readings ([*Connection handling*](#connection-handling)).
`aber_ingestion_write_queue_depth` is the saturation signal: it grows while the writer is behind,
and while the historian is down.

**The table above is a bench measurement of the write path alone**, taken against the database with
nothing else in the way. What the assembled stack sustains — broker, directory, caches and disk all
in the path, and the queue depth above as the signal — is measured by the load harness:
[`../test-harness/README.md`](../test-harness/README.md), *The scale envelope*.

**A SIGTERM drains the queue before the process exits**, bounded by
`TELEMETRY_SHUTDOWN_DRAIN_SECONDS` (8, inside the pod's termination grace period). A restart under load
loses nothing the daemon had accepted while the historian answers; the log says how many were queued
and, if the bound was hit, how many were lost. With the historian down, it drops what is held and
queued instead of waiting for it.

### Connection handling

One connection, not a pool, and one thread — the writer — uses it. That is what makes the
module-level global safe: psycopg2 connections are not safe for concurrent use, and the callback
thread never touches this one.

`get_timescaledb_connection()` makes one **pass**. It tries to connect `DB_CONNECT_MAX_ATTEMPTS` (3)
times with exponential backoff, capped at `DB_CONNECT_BACKOFF_MAX_SECONDS`, and returns `None` if
none opens. **A pass is short on purpose:** the writer waits between passes itself, and a shutdown
has to be able to cut that wait short.

`conn.closed` is checked but is **not sufficient**: psycopg2 sets it only for a close on this side.
A connection dropped by the server still reports `closed == 0` and fails on first use, which is what
the writer's exception handler and the next call through here cover.

**A historian that is down is waited for.** When a pass opens no connection, the writer keeps the
message in hand and passes again. The wait between passes starts at `DB_OUTAGE_RETRY_START_SECONDS`
(0.5 s) and doubles each time to `DB_OUTAGE_RETRY_MAX_SECONDS` (5 s): 0.5, 1, 2, 4, then 5 s for as
long as it takes. A batch is held whole and written as one transaction. When a connection opens, the
writer writes what it holds and then the queue, in order, each message once. The log says so twice
per outage: when the first pass fails, and when the first connection opens.

**The queue holds what arrives meanwhile.** It takes `TELEMETRY_QUEUE_MAX_MESSAGES` (10,000)
messages, besides the batch in hand. How long that lasts is 10,000 divided by the messages arriving
each second:

| Messages arriving | The queue holds |
| :--- | :--- |
| 0.95 msg/s, the measured fleet | 10,500 s (2.9 hours) |
| 40 msg/s, 200 devices publishing every 5 s | 250 s |
| 100 msg/s, the load generator's first step | 100 s |
| 1,000 msg/s | 10 s |

A historian restart takes about 15 s. The queue holds one at any rate up to 660 msg/s.
[#1494](https://github.com/Harri-Llewelyn/Aber/issues/1494) ends the daemon's Sparkplug session so
that the gateways buffer through an outage longer than this, and its first threshold has to be
shorter than the figure for the site's rate.

**A full queue drops at once while the historian is down.** `submit()` does not hold the callback
thread for the put timeout, because that would stall every device behind one unreachable database.
It drops the message and counts it as `messages_dropped_total{reason="db_unavailable"}`. The log
carries one line for the outage, not one per message. While the historian is up, a full queue
behaves as [above](#the-historian-writer): it holds the callback thread, then drops as
`write_queue_full`.

**A shutdown does not wait for the historian.** A SIGTERM drains the queue as it always does. A
writer that finds the historian down then drops what it holds and what is queued, counts it as
`db_unavailable` and exits. The log says how many in each batch.

**The message in hand is written again on a fresh connection.** A write failed for the
connection's sake when it raised `psycopg2.InterfaceError`, or an `OperationalError` after which the
connection reports itself closed. The writer then closes a connection that still reads open and
calls `get_timescaledb_connection()` once per pass, waiting as above if no pass opens one. Then it
writes the message once more. That saves the first message written after the connection went,
however long the historian took to come back.

If the second write fails, the message is dropped. It is counted by `write_failures_total`. A
message the retry saved is counted by `write_retries_saved_total`. A transaction of several messages
that fails is split and each message is written alone, so each takes that retry too. Any other error
is the message's own fault: it is counted and dropped without a retry. A message dropped because the
historian was down, with the queue full or the writer stopping, is counted by
`messages_dropped_total{reason="db_unavailable"}`.

Nothing is written twice. The telemetry insert is `ON CONFLICT DO NOTHING`, so a commit whose
acknowledgement was lost leaves the retry nothing to add. The UNS republish and the conformance
record run only after the write that succeeded. They wait behind the writer through an outage and
then catch up in order. Device state and gateway heartbeats never touch the writer, so they carry
on through it.

A separate healer thread retries, off the message path and every `DB_HEAL_INTERVAL_SECONDS`, the two startup
steps a dependency that was not up yet can prevent: the historian connection and `capture_worker.reconcile()`.
It opens a connection with the lock released and only takes `_ts_conn_lock` to publish the result, so a
batch arriving mid-heal never waits on a network round trip. It stays resident so
`aber_ingestion_db_connected` answers "can this daemon reach the historian" at all times.

---

## Metric Aliases

Sparkplug binds each metric name to an **integer alias** in a birth certificate, and thereafter
publishes DATA carrying the alias alone with no name. That is the normal production configuration
for a real gateway — including ACS's `acs-edge`.

Until this was implemented the daemon read only `metric.name`, so an alias-optimised gateway
**ingested zero metrics and logged nothing**. It was a total, silent data-loss path for any
standards-compliant device.

- **The table is keyed by `(group_id, edge_node_id)`, not by device.** Sparkplug scopes alias
  uniqueness to the whole edge node *including its devices*, so a device's DDATA may legitimately
  carry an alias that only the gateway's NBIRTH declared. A per-device table resolves the common
  case perfectly and fails only on gateways that declare shared metrics once — silently, and on
  the more sophisticated half of a fleet.
- **The Sparkplug Group ID scopes this table.** It also addresses a rebirth back at the right
  node. Device resolution ignores it; gateway resolution compares it with `gateways.sparkplug_group`
  and tolerates a mismatch (*Resolution precedence* above).
- **NBIRTH resets the node's whole table; DBIRTH merges.** An NBIRTH invalidates every prior
  binding for the node and its devices, so a gateway that renumbers its aliases must not leave the
  old ones behind to be matched — that would write real samples under the *wrong* metric name,
  which is worse than dropping them. A DBIRTH re-declares one device and must not discard its
  siblings'.
- **An applied NDEATH clears the node's table**, with the datatypes beside it
  (`forget_birth_aliases()`). Aliases are declared per session
  (`tck-id-payloads-alias-birth-requirement`), and a death ends the session whose births declared
  them
  (`tck-id-operational-behavior-edge-node-termination-host-action-ndeath-node-tags-stale`,
  `-devices-tags-stale`). Left in place, they resolved whatever the next session sent before its
  own NBIRTH. That mattered most on the Playback gateway, which every replay publishes as: a
  replay's aliased readings were filed under the metric names of the capture replayed before it.
  A stale NDEATH, from an earlier session than the open one, clears nothing
  ([A death from an earlier session](#a-death-from-an-earlier-session)). Until the next NBIRTH, an
  aliased metric is unresolvable and asks for a rebirth, as after a restart.
- **Aliases are registered before the registration check**, in both handlers. The table is
  in-memory and costs nothing, and a quarantined device's later DDATA still has to be *decodable*
  for an operator to be told what it is publishing.
- **Resolution happens before the identity-metric filter.** An empty name never matches
  `Asset_ID`, so an aliased identity metric would otherwise be written to the historian as
  telemetry.
- **An unresolvable metric is skipped, never written under an empty name.** A nameless row is a
  corruption no query could find again. The rest of the message still ingests — in the cold-start
  case that matters, every metric is alias-only anyway, so the two behaviours coincide.
- The table is capped (`MAX_ALIASES_PER_NODE`) because it is fed by whatever the broker delivers.
  The cap counts *additions*, so a full table can still be re-pointed by a rebirth.

## Rebirth Requests (NCMD)

The alias table is in memory, so **it is empty after every restart** — and a stable device may not
birth again for weeks. Without a way to ask, an ingestion restart would silently stop recording
every alias-optimised device on the plant until someone power-cycled its gateway.

On an unresolvable alias the daemon publishes `Node Control/Rebirth` to
`spBv1.0/<group>/NCMD/<edge_node>`. It asks the same way on a sequence gap, and on DDATA from a
device held OFFLINE that has not been born since (see
[A device that publishes again](#a-device-that-publishes-again)). An operator's request from the
dashboard and a broker capture ask too, past the rate limit below, through
`request_operator_rebirth()`.

- **The group is the one the node publishes under.** An edge node subscribes to NCMD under its own
  group only (Sparkplug 3.0.0 `tck-id-message-flow-edge-node-ncmd-subscribe`,
  `tck-id-topics-ncmd-topic`), and ingestion accepts a node under any group. The three requests
  above take the group from the message's topic. A person's request starts from a row that carries
  the gateway's configured group, so `publishing_group()` reads `gateways.observed_sparkplug_group`
  first and uses the configured group only when that is NULL or cannot be read.
- **Rate limited per edge node** (`REBIRTH_REQUEST_INTERVAL_SECONDS`, default 300s). This is the
  load-bearing half: a gateway that answers a rebirth by restarting, or one that never answers at
  all, would otherwise be asked once per message and held in a reboot loop by the mechanism meant
  to recover it.
- **A failed publish still consumes the budget.** A broker refusing this publish will refuse the
  next one too, and retrying per message is exactly the flood the limit exists to prevent.
- The daemon ignores `NCMD`/`DCMD` on its own wildcard subscription, so its own request coming
  straight back is not read as edge-node traffic.
- The ingestion role permits **exactly this and nothing more** in the Sparkplug namespace: it holds
  read of `spBv1.0/#`, and publish of `spBv1.0/+/NCMD/+` and of its own primary-host STATE. So the
  daemon can ask for a rebirth and cannot publish DBIRTH or DDATA at all. The shared `gateway` role (`spBv1.0/+/+/%u/#`, the username being the gateway's
  `sparkplug_id`) covers each gateway receiving it.
  That split is the point: this credential cannot forge telemetry for a device that is correctly
  bound to its gateway — the one forgery `verify_gateway_binding()` cannot detect, because such a
  message satisfies it by construction.
- **`validate.py` check 9 fails on any run started within the window of a previous one.** The
  suppressed request and an absent one are the same empty capture from the checker's side, so a
  healthy daemon reports a failure whose text describes a serious fault. Check 9b exists to assert
  the very throttle that causes it. Space runs by more than `REBIRTH_REQUEST_INTERVAL_SECONDS`, and
  when in doubt grep the daemon's log for `REBIRTH REQUESTED`: the line states the deadline.
- **The gateway appliance answers it** (`forge/gateway-platform/appliance/`, #414): an `NBIRTH`,
  then a `DBIRTH` for every device at its last values, all on the node's one `seq`. A
  `Device Control/Rebirth` on `DCMD` re-births one device. A gateway of your own has to answer it
  too, or a lost change waits for its next report.

## The Directory on MQTT

The Factory+ Directory's REST half is
[`fplus-directory`](../supabase/README.md#the-factory-directory-adapter). This is its MQTT half:
`directory_publish.py`, a thread in the ingestion daemon that publishes four **retained** documents
and reads nothing back.

| Topic | Document |
| :--- | :--- |
| `<prefix>/ping` | Service identity and version |
| `<prefix>/device` | Every enrolled device — address, status, schemas, quarantine flag |
| `<prefix>/schema` | Locally minted schema identifiers |
| `<prefix>/service` | Stack service endpoints |

**It is off by default.** The chart passes `DIRECTORY_MQTT_ENABLED` from
`ingestion.directoryMqttEnabled`, `false`, and the daemon logs which state it is in at startup
rather than staying silent — an unconfigured deployment should be able to tell that the tree is
empty on purpose.

**The reason it is off is the one property the REST half has that a topic cannot keep.**
`fplus-directory` queries **as the caller**, so RLS decides what each caller sees, and that is what
makes exposing the whole address space safe there. A retained topic has one copy for every
subscriber. Publishing the Directory therefore moves the access decision out of the database and
into the broker, and turning it on is an exposure decision that belongs to a deployment, not a
default.

**The broker's roles are the whole of that access control**, and they are deliberately narrow:

```
ingestion   publish   <DIRECTORY_MQTT_TOPIC_PREFIX>/#
```

**That grant is not in `dynsec-roles.json`.** The subtree is named after the site's Sparkplug
group, which this repository does not choose, so it is injected at reconcile time from the same
rendered prefix the daemon publishes to — the arrangement the primary-host STATE grant already
used. A broker granted one subtree while the daemon writes another would drop every Directory
publish silently, because refusal is silent at QoS 0.

**Nothing else holds a Directory grant**, including the i3X server: it reads the Directory from
the database over PostgREST, where the rows are authoritative, so a broker grant would be one it
never exercises (issue #297). Nor does the `subscriber` role a consumer outside the platform holds:
it reads Sparkplug and the Unified Namespace, and a deployment that wants a consumer to read the
Directory adds that grant itself.

**No gateway may read it.** A gateway is otherwise confined to `spBv1.0/+/+/<its id>/#` — its own
edge node and nothing else — so it cannot enumerate the site today, and a read is silent. Granting
it here would undo that confinement through the back door.
`scripts/check-broker-config.mjs` asserts all three by delivery: that ingestion may publish
`Check-Site/Directory/v1/device` (a non-default group), and that neither a gateway nor the i3X
principal may read it.

**The source is the enrolment record, never a birth.** This is the point on which
[issue #64](https://github.com/Harri-Llewelyn/Aber/issues/64)'s design was refused. A registry
built by writing a topic binding on each NBIRTH/DBIRTH would make the Directory a record of what
devices *claim*, and a self-declared marker is not evidence: an address that answers is not an
address that is authorised, and nothing would ever remove a device that stopped birthing. The
publisher reads `devices`, `gateways` and the `device_schemas` view — the same projection
`fplus-directory` serves — so an unenrolled node publishing a well-formed birth appears in neither
half. `test_directory_publish.py` asserts this against the module's own **source**, not its
behaviour, because the failure it guards against is somebody adding a birth handler later.

**Whole documents per collection, not a topic per entity.** A retained message outlives the thing it
describes; a per-device topic tree would leave a retained document behind for every device ever
deleted, with nothing sweeping them. Republishing the whole collection on an interval means a
removal is visible in the next document.

**The qualification travels.** `/v1/schema` and `/v1/service` return locally minted identifiers, not
registered Factory+ `Schema_UUID`s, and the REST responses say so. The MQTT documents carry the same
note verbatim — `scripts/check-mirror-drift.mjs` compares the two languages' copies — because the
interoperability claim would become false the moment the payload left HTTP.

**A device's address is the one it publishes on.** Its `device_id` is the id in its topic: its own
id or its `Instance_UUID` where `identity_source` says ingestion last resolved it by one, else its
issued `sparkplug_id`. Both halves read the same columns and apply the same rule, and
`scripts/check-mirror-drift.mjs` (10) compares them.

### Configuration

| Variable | Default | |
| :--- | :--- | :--- |
| `DIRECTORY_MQTT_ENABLED` | unset (off) | `1`/`true`/`yes`/`on` turns it on |
| `DIRECTORY_MQTT_TOPIC_PREFIX` | `<SPARKPLUG_GROUP>/Directory/v1` | Deliberately **not** under `spBv1.0/`: these are not Sparkplug payloads and must not be parsed as any. The broker's grant is derived from this same value |
| `SPARKPLUG_GROUP` | **required** (the chart sets it) | The site's group, from `ingestion.sparkplugGroup`. Names the Directory subtree above and the group a log line reports when a gateway's row carries none; resolution always uses the row |
| `DIRECTORY_MQTT_INTERVAL_SECONDS` | `60` | Republish interval |

## The Unified Namespace

`uns_publish.py` republishes every metric a DDATA wrote to the historian on a plain, retained topic,
as JSON, for the consumer that has a broker connection and no Sparkplug decoder: a BI tool, a SCADA
client, a dashboard. It runs on the historian writer thread, after the commit, so what it
publishes is exactly what was recorded ([issue #66](https://github.com/Harri-Llewelyn/Aber/issues/66)).

**The topic is ISA-95's hierarchy, and the path is fixed at the level the asset honestly occupies.**

```
uns/<enterprise>/<site>/<area>/<cell>/<device>/<metric>     a device in a cell
uns/<enterprise>/<site>/<area>/<device>/<metric>            area-wide -- a building's BMS
uns/<enterprise>/<site>/<device>/<metric>                   site-wide -- serves the whole campus
```

**The path comes from the database.** The view `device_uns_paths` answers each device's path below
the root, or the reason it has none, and the Devices, Areas and Cells pages read the same rows
([`supabase/README.md`, 0214](../supabase/README.md#each-device-shows-its-place-in-the-unified-namespace-0214)).
The bridge reads one row per device, puts the root before it and the metric name after it, and
checks only the metric name and the message's group itself.

| Segment | ISA-95 | Where it comes from |
| :--- | :--- | :--- |
| `<enterprise>` | Enterprise | The message's Sparkplug group, already on the wire. The view's path starts with the group last recorded for the gateway, and the bridge swaps in the message's |
| `<site>` | Site | The `site.name` setting. One campus, so one value; a second campus is the migration that makes it a table |
| `<area>` | Area | `areas.name` (`0097`) — one part of the site. A cell files into one; an area-wide asset names one |
| `<cell>` | Work center | `cells.name`, through `device_locations.effective_cell_id` |
| `<device>` | Work unit | `devices.name` |
| `<metric>` | | The metric name as the leaf. A catalog name with a `/` group prefix becomes a subtree |

A floor is **not** a segment, and is not modelled at all: ISA-95 has no rung for it, so a building
with two floors is two areas. A cell's place on its area's plan is for the Site Map alone and is not
a segment either; a consumer subscribes per area or per cell. The words in the data model stay the
stack's (`gateways`, `devices`, `cells`; `areas` is already the standard's) and the ISA-95 words
appear where the hierarchy is being named: here, and in the Summary of each page's help.

**Renaming `cells` to work centers was considered and declined.** "Cell" is not a plant word the
standard lacks: a process cell is one of ISA-95's work center types, so the rename would have traded
a concrete word operators recognise for the category it belongs to, and left the standard's own
ambiguity (a work cell is a work unit type) where it was. It would also have been a table, its API
routes, the `cell:manage` permission name, the proposal lane, the `CELL` kind on the Audit Trail
and every page, across two releases and directly ahead of the migration squash. `devices` stays
for the same reason it always did: it is Sparkplug's word and the row is a Sparkplug device. The
topics were never at stake: a cell is not addressed on the wire, and `<cell>` is the cell's name,
not the table's.

**An incomplete path is skipped, never filled with a placeholder.** A device that is unassigned, a
cell filed in no area, a site whose name is unset: none is published, each is counted under
`aber_ingestion_uns_skipped_total{reason=...}`, the device's drawer on the Devices page says which
reason in words, and the Areas page's unfiled queue and the Site Map's Unassigned lane are where an
operator completes the path. An invented segment would put a word nobody chose in every topic,
which is the trap the derived lanes exist to avoid. Names are checked
for `/`, `+` and `#` on the way in (`areas_name_topic_safe`, `cells_name_topic_safe`; the cell
rule is `NOT VALID`, so a cell named before `0097` keeps its row and is skipped with
`reason="unsafe_name"` until renamed).

**The payload** is one reading:

```json
{"name": "Spindle/Speed", "value": 1200.0, "timestamp": "2026-09-11T12:00:00.250Z", "units": "rpm", "asset_id": "dev…"}
```

`timestamp` is ISO 8601 UTC at the millisecond precision Sparkplug carries; it is not padded to
nanoseconds the wire never had. `units` is the metric catalog's, when the catalog names the metric.
Retained, QoS 0: a subscriber sees the last value on connect, and the next reading is the retry.

**It is off by default**, for the Directory publisher's reason. A topic has no caller, so the broker
ACL is the whole of the access control, and the tree (`uns/#` by default) is every machine's
readings in the clear. The ingestion role grants the daemon publish on `<root>/#`, derived
at reconcile time from the same `ingestion.unsMqttTopicRoot` this daemon reads, and **no gateway a
read of it**:
one gateway credential reading the tree would read the whole plant, which the per-node confinement
exists to prevent. A BI or SCADA consumer gets an account of its own holding the `subscriber` role,
which reads `<root>/#`, derived from the same value, and `spBv1.0/#`, and publishes nothing
([`mosquitto/README.md`, *Giving a consumer a read-only account*](../mosquitto/README.md#giving-a-consumer-a-read-only-account)).
`scripts/check-broker-config.mjs` asserts each of these by delivery.

**The cost is on the single-writer path**, one publish per metric per message on the same thread
as the historian write, and it is measured the same way: `aber_ingestion_uns_publish_seconds` sits
beside `aber_ingestion_write_seconds`, and the two together are the per-message cost. A device's
row in `device_uns_paths`, and the catalog's units, are cached for `UNS_CONTEXT_TTL_SECONDS`, so a
message costs no directory read and a relocation or a rename on the dashboard moves a device's
topic within that window. The names of the derived metrics, which conformance drops readings under,
are cached in the same place for the same time, with the bridge on or off.

### Configuration

| Variable | Default | |
| :--- | :--- | :--- |
| `UNS_MQTT_ENABLED` | unset (off) | `1`/`true`/`yes`/`on` turns it on |
| `UNS_MQTT_TOPIC_ROOT` | `uns` | Set by the chart from `ingestion.unsMqttTopicRoot`, which also gives the broker's `ingestion` role its `<root>/#` grant |
| `UNS_CONTEXT_TTL_SECONDS` | `60` | How long a device's path, the catalog's units and the derived metrics' names are believed |

## Device Liveness Watchdog

A device that stops publishing writes nothing and emits no DDEATH, so before this it stayed
**ONLINE forever**. A background thread flips devices OFFLINE after
`DEVICE_OFFLINE_TIMEOUT_SECONDS` of silence.

**Why this is a writer when gateway staleness deliberately is not.** `gateways.last_heartbeat` is
stamped on every heartbeat, so staleness is derivable at read time and `public.gateway_status` is
strictly better than a cron writer — archived migration 0024's header sets out why. A device has **no
last-seen column** to derive from, and adding one would mean an UPDATE per DDATA message, which is
an audit row per message. So the transition itself is what gets written, and only the transition.

Three properties keep it from becoming an audit-row generator or a false-alarm generator:

- **Only devices seen in *this process* are candidates.** An empty map after a restart is an
  absence of evidence, not evidence of absence. Seeding it from the database would mark a whole
  fleet OFFLINE on every restart — one `audit_trail` row each, in an append-only table — which
  is a far worse failure than the stale ONLINE this fixes.
- **The write goes through `ingest_mark_device_offline()`, whose UPDATE carries
  `status IS DISTINCT FROM 'OFFLINE'` as a filter**, so an already-OFFLINE row matches nothing, no
  UPDATE runs, and `log_audit_trail_event()` never fires. That is a database-side guarantee,
  not a client-side intention. The function answers whether it moved the row.
- **A swept device is dropped from tracking**, so it is written once per quiet period rather than
  once per 30s tick. A failed write keeps it tracked, so the next sweep retries rather than
  silently concluding it was handled.

DDEATH removes the device from tracking outright — an explicit death certificate is the
authoritative answer and needs no second opinion.

**A node's NDEATH is the death of every device behind it**, as Sparkplug B says, so it does not wait
for the watchdog. `ingest_mark_gateway_devices_offline()` (`0160`) sets every non-archived device of
the node's gateway OFFLINE in one UPDATE, behind the same `IS DISTINCT FROM 'OFFLINE'` filter, so
each device it moves gets one `audit_trail` row and an already-OFFLINE one gets none. Those devices,
and any this process heard through the node, leave tracking as after a DDEATH; the DBIRTHs that
follow the node's next NBIRTH set them ONLINE. If the write fails they stay tracked, and the
watchdog marks them OFFLINE once they are quiet.

> **Tuning.** Too *low* a value reports a healthy machine offline, which is the more misleading of
> the two failures. Raise the window for event-driven devices that legitimately stay quiet, or set
> `0` to disable.

### A device that publishes again

What DDATA from a device the Directory holds OFFLINE does depends on why it is OFFLINE. The data is
stored either way.

- **The watchdog timed it out, and its node has sent no NBIRTH or NDEATH since.** Silence was the
  only evidence, and the DDATA refutes it: the daemon sets the device ONLINE through
  `ingest_set_device_state()`, the gate a DBIRTH uses, leaving `identity_source` and
  `first_dbirth_at` to the next birth. It logs `WATCHDOG: device ... is publishing again` and
  requests no rebirth. The node's aliases and birth metrics still stand, and a lost message would
  already show as a sequence gap, which requests one anyway. Asking here would spend the node's
  rate limit on a device that is fine.
- **Anything else**: a DDEATH, the node's NBIRTH or NDEATH since the device was last heard, a
  sweep that found the row already OFFLINE, or an OFFLINE row this process has not seen born (after
  a restart, or a device registered and never born). DDATA without a DBIRTH is out of protocol
  there, so the device stays OFFLINE and the daemon requests a rebirth of its node, rate limited
  as above. The DBIRTH that answers sets it ONLINE.

Which case applies is held in memory, beside the watchdog's own map, and nothing in the database
records it. The sweep takes `ingest_mark_device_offline()`'s answer, so only a sweep that moved the
row counts as a timeout. After a restart every OFFLINE row is the second case, which costs one
rebirth request per node.

`test_declared_metrics.py` (`TestADeviceThatPublishesAgain`) covers both cases. `validate.py`
check 10b publishes DDATA from the device check 10 timed out and expects it ONLINE; like check 10,
it runs only when `DEVICE_OFFLINE_TIMEOUT_SECONDS` is 90 or less. Check 18 publishes the seeded
gateway's NDEATH, expects its registered device OFFLINE with one audit row, and expects it ONLINE
after an NBIRTH and its DBIRTH.

### A death from an earlier session

Sparkplug numbers each MQTT session of an edge node with **bdSeq**. The NDEATH an edge node
registers as its CONNECT's Last Will carries it, and the NBIRTH that follows repeats it, so a host
can tell which session a death ends. A Last Will can arrive after the node has connected again and
been born: an edge node that reconnects under a new client id while the broker still holds the old
connection has its old Will published at the keepalive timeout, up to 1.5 × keepalive after the new
NBIRTH. Applied, that death would read a live gateway OFFLINE until its next NDATA, and its devices
until their next DDATA, which under report by exception can be minutes.

**The daemon holds the bdSeq each NBIRTH carries**, per (group, edge node), keyed as the alias table
is. An NDEATH whose bdSeq is present and differs from it changes nothing: no status write, no device
marked OFFLINE, and none of the open session's state reset (its aliases, its device births, its seq
run). It is counted in `aber_ingestion_stale_deaths_total{edge_node}` and logged at INFO as
`STALE NDEATH`, naming both numbers. Every other NDEATH is applied as before: one whose bdSeq
matches, one without a bdSeq, and one for a node with no NBIRTH seen since the daemon started or
whose NBIRTH carried none. An applied NDEATH closes the session and clears its alias table
([Metric Aliases](#metric-aliases)), so a later death is applied too until the next NBIRTH opens
one.

- **Any difference counts, not only an older number.** bdSeq advances by one on every CONNECT and
  wraps at 255, so a later session could be told by its number. But an edge node that starts again
  at 0 after a reboot makes the old session's Will the larger number, and only equality is safe.
- **A missed NBIRTH is the one case this gets wrong.** An NBIRTH is published at QoS 0. If one is
  lost, the daemon still holds the previous session's bdSeq and would ignore this session's real
  death. The gateway still reads STALE 90 s after its last heartbeat, and the watchdog takes its
  devices OFFLINE. The window is short: the node's next NDATA carries a seq out of the run the
  daemon holds, which requests a rebirth, and the NBIRTH that answers opens the session again. After
  an applied death no session is held, so a birth missed then cannot cause it.
- **A duplicate is applied twice, harmlessly.** An edge node that publishes its NDEATH before
  disconnecting without a DISCONNECT packet leaves the broker to deliver the same death as its Will.
  The first closes the session and the second is applied again. The gateway and its devices are
  already OFFLINE, so the second changes no status and records no audit row.
- **Aber's own appliance.** Its broker node uses a fixed client id (its `sparkplug_id`), and
  Mosquitto publishes the old connection's Will at takeover, before the new CONNACK, so the old
  death arrives before the new NBIRTH. Its NBIRTH and NDEATH carry the same bdSeq: store and forward
  builds the Will, and the NDEATH it publishes before a deliberate disconnect, when it connects, from
  a bdSeq it advances only there, and every NBIRTH of that connection, a rebirth's included, repeats
  it.

**What Sparkplug 3.0.0 says.** The edge node's half is normative and tested: the NBIRTH carries
bdSeq and it matches the Will's (`tck-id-topics-nbirth-bdseq-included`,
`tck-id-topics-nbirth-bdseq-matching`, `tck-id-message-flow-edge-node-birth-publish-nbirth-payload-bdSeq`,
`tck-id-payloads-nbirth-bdseq`, `tck-id-payloads-nbirth-bdseq-repeat`), the Will carries the bdSeq
of its CONNECT and it advances on every CONNECT (`tck-id-topics-nbirth-bdseq-increment`,
`tck-id-message-flow-edge-node-birth-publish-will-message-payload-bdSeq`,
`tck-id-payloads-ndeath-bdseq`), an NDEATH carries bdSeq as its only metric
(`tck-id-topics-ndeath-payload`), and a rebirth keeps it
(`tck-id-operational-behavior-data-commands-rebirth-action-3`). The host's half,
`tck-id-operational-behavior-edge-node-termination-host-action-ndeath-node-offline` and
`-ndeath-devices-offline`, marks the node and its devices offline "immediately after receiving an
NDEATH", at the host's own time, and names no bdSeq. The passages that say which NDEATH ends the
session carry no tck-id: chapter 4, *Death Message (NDEATH)*, acts on an NDEATH "with a bdSeq number
that matches the preceding bdSeq number in the NBIRTH"; chapter 5, *Edge Node Session
Establishment*, gives the reason ("timing with Will Messages may result in NDEATH messages arriving
after a new/next NBIRTH message"); chapter 5, *Edge Node Session Termination*, says a Will with a
duplicate bdSeq "MUST be ignored"; and chapter 6, *NDEATH*, says the bdSeq "MUST be used to
determine that an NDEATH matches a prior NBIRTH". The daemon reads the host's normative statements
as applying to the open session's NDEATH.

`test_stale_node_death.py` covers each case. `validate.py` check 19 publishes an NBIRTH and an older
session's NDEATH as the seeded gateway and expects it still ONLINE.

---

## The Primary Host, and the STATE Every Gateway Watches

Sparkplug gives an edge node one standard way to learn whether anything is still consuming what it
publishes: a retained message on `spBv1.0/STATE/<host_id>`. The daemon is this site's **primary
host application**. It publishes `online: true` retained once its subscription is in place, and
registers `online: false` as the connection's Last Will, so the broker announces its death even
when it is killed outright.

**The site already had machinery for a consumer that goes away** — the rebirth poller, the
[device watchdog](#device-liveness-watchdog) and the stale sweep. Those work. They work only for
devices that behave the way *this stack* expects. A compliant third-party gateway watches STATE
instead and decides for itself whether to keep publishing, buffer, or re-birth on the host's
return; before this it watched a permanently empty topic and fell back to whatever its vendor
chose. The broker's roles had granted every gateway read of that subtree from the beginning
(`mosquitto/dynsec-roles.json`), so the promise was already made — nothing kept it (issue #149).

**The birth carries the will's timestamp.** Sparkplug 3.0.0 pairs the birth with the will registered
in the CONNECT before it (`tck-id-operational-behavior-host-application-connect-birth-payload`),
which is why `register_will()` returns the timestamp rather than each half reading its own clock.

**QoS 1 and retained**, as Sparkplug 3.0.0 requires of both certificates. A gateway connecting later
must learn the current state immediately rather than waiting for a transition it has already
missed.

**A shutdown publishes the death certificate first, then keeps receiving.** On SIGTERM the signal
handler only sets a flag; `_drain_and_exit()` runs on the main thread while paho's network thread
goes on reading. In order:

1. **`online: false`, stamped with the time of the shutdown**, at QoS 1, confirmed within 2 s.
   Sparkplug 3.0.0 requires a host that disconnects intentionally to publish its death first
   (`tck-id-operational-behavior-host-application-termination`) with the current time
   (`tck-id-host-topic-phid-death-payload-timestamp-disconnect-with-no-disconnect-packet`). The
   stamp is never earlier than the birth's, so a clock stepped back cannot make an edge node
   discard it as a previous session's.
2. **Receive until quiet.** An edge node that buffers on STATE stops publishing when it hears the
   death, and what it sent before then is still in flight. The daemon keeps taking messages until
   none has arrived for `TELEMETRY_SHUTDOWN_QUIET_SECONDS` (0.5 s), at most
   `TELEMETRY_SHUTDOWN_RECEIVE_SECONDS` (5 s), and logs a warning if the stream never went quiet.
3. **Stop the network loop**, then drain the historian writer for up to
   `TELEMETRY_SHUTDOWN_DRAIN_SECONDS`.
4. **Store a capture in flight**, last, in what is left of `TERMINATION_GRACE_SECONDS` (30), the
   pod's termination grace period ([Recording from the dashboard](#recording-from-the-dashboard)).
   Then exit. At every bound above the capture has at least 14 s: the 30 s less 1 s kept for the
   exit, the 2 s acknowledgement, 5 s of receiving and 8 s of draining. Its one upload attempt has
   12 s of it, and the job's two writes 1 s each. Usually the stream goes quiet and the queue
   drains well inside their bounds, and the upload has the time they leave. The chart sets no
   `terminationGracePeriodSeconds`, so the pod has Kubernetes' 30 s: change the two together.

No `DISCONNECT` is sent. Sparkplug makes it optional after the death message
(`tck-id-operational-behavior-host-application-disconnect-intentional`), and without one the broker
also publishes the will when the process exits: a rollout yields **two** `online: false` messages.
The will carries the CONNECT's timestamp, older than the first, so an edge node that judges STATE by
timestamp ignores it; either way the host is offline. A `DISCONNECT` would make the broker discard
the will, which is tidier only while the explicit publish succeeds. If it did not, the topic would
be left saying `online: true` for as long as the daemon stayed down.

**One session, no queue.** The daemon connects as Sparkplug requires of a host application: Clean
Start true and no Session Expiry Interval (`tck-id-message-flow-phid-sparkplug-clean-session-50`),
an empty client id, and no Will Delay Interval, so the broker publishes the will the moment the
connection closes. Nothing is queued for it while it is away; edge nodes hold what it would have
missed ([Loss model](#loss-model)).

**It subscribes to its own STATE topic by name.** One SUBSCRIBE names `spBv1.0/#` and
`spBv1.0/STATE/<PRIMARY_HOST_ID>`, before the birth is published. The wildcard already matches the
STATE topic, and Sparkplug 3.0.0 asks for it by name as well
(`tck-id-host-topic-phid-birth-sub-required`, `tck-id-payloads-state-subscribe`,
`tck-id-message-flow-phid-sparkplug-subscription`).

**A death on that topic is answered with the birth.** When a message there says `online: false`,
the daemon publishes its birth again, retained, with the will's timestamp
(`tck-id-message-flow-hid-sparkplug-state-message-delivered`). This matters after a reconnect. The
broker gives each connection a new client id, so it cannot take the old session over. It publishes
the old connection's will when it notices that connection is gone, which can be after the new one is
born. The answer puts `online: true` back. Four messages on the topic change nothing, so no answer
loops:

- its own birth, which comes back to it;
- the retained death the broker delivers on subscribing, which is from before this session and which
  the birth on connect replaces;
- its own death certificate, and anything else that arrives while it shuts down;
- a payload that is not a STATE object, which is logged.

CI runs Eclipse's Sparkplug TCK against all of this ([*Eclipse's Sparkplug
TCK*](#eclipses-sparkplug-tck-ci)).

### This daemon is the single primary host

**i3X is not a second one.** It is a read-side adapter over what the historian already holds; its
broker role publishes nothing, and a gateway that kept publishing while i3X was down would lose
nothing by doing so.

**The playback worker cannot announce itself either**, and not by convention — it authenticates *as
the gateway it replays*, so it holds the shared `gateway` role, which grants read of this subtree
and no write anywhere in it.

**Nothing else on the broker may write it.** The `ingestion` role is granted `publishClientSend` on
one literal topic — `spBv1.0/STATE/<the configured id>` — injected at reconcile time rather than
written into `dynsec-roles.json`, because the id belongs to the deployment. So this principal
cannot announce the death of a host application that is not it, and no gateway can forge a birth
certificate saying the historian is alive when it is not. `scripts/check-broker-config.mjs` asserts
all four of those by delivery.

### Configuration

`PRIMARY_HOST_ID` is **required and has no default**, and the daemon refuses to start without it.
The id becomes part of the contract with every gateway on the site, including equipment this stack
has never seen, so a default would put a word nobody chose into each of those vendors'
configuration screens. The chart fails the render first, so an operator normally meets this at
`helm upgrade` rather than in a crash loop.

There is **no on/off switch**, unlike [the Directory](#the-directory-on-mqtt) and
[the Unified Namespace](#the-unified-namespace). Those are off by default because they publish the
address space and every reading, so enabling them is an exposure decision. This publishes two
booleans on a topic the broker already grants every gateway read of.

| Variable | Default | Notes |
| :--- | :--- | :--- |
| `PRIMARY_HOST_ID` | **required** | One topic level: no `/`, `+`, `#` or whitespace. `ingestion.primaryHostId` in the chart |

---

## Loss model

Where a reading can be lost between a machine and the historian, what holds it now, and what is
still open. This is the one place it is written down; other pages link here.

| | Where | What holds it | What is still lost |
| :--- | :--- | :--- | :--- |
| **1** | Gateway to broker: the link drops, or the broker restarts | The edge node. The [appliance](#store-and-forward-on-the-appliance-loss-1) keeps its readings on disk and replays them as historical. Any other edge node: what its vendor does; a sequence gap makes the daemon ask for a rebirth, which restates current values | What the appliance's buffer cannot hold, which is reported. A link that dies without closing is noticed only at the keepalive, so the appliance sends again what it published in that window. A third-party edge node that does not buffer loses the gap |
| **2** | Across a daemon restart or upgrade | The edge node again, [the Sparkplug way](#a-daemon-restart-loss-2): the death certificate says the host is offline, a conformant edge node configured with this primary host buffers until the next birth, then replays with `is_historical`. The daemon receives until the stream is quiet before it stops | A third-party edge node that ignores STATE and does not buffer loses the gap, by design |
| **3** | A connected daemon that falls behind | The broker queues up to 20,000 messages for it (`max_queued_messages`), which holds the rebirth after a restart ([below](#a-daemon-restart-loss-2)). Past that it sheds, and *Broker Shedding Messages* says so | A daemon that stays behind. Design work with [#397](https://github.com/Harri-Llewelyn/Aber/issues/397), [#398](https://github.com/Harri-Llewelyn/Aber/issues/398) and [#791](https://github.com/Harri-Llewelyn/Aber/issues/791) |
| **4** | A historian outage while the daemon stays connected: a restart, an upgrade, a node reboot | The daemon. The writer keeps the message in hand, the queue holds what arrives behind it (10,000 messages), and all of it is written once, in order, when the historian answers ([*Connection handling*](#connection-handling)) | What arrives after the queue is full: dropped at once and counted as `messages_dropped_total{reason="db_unavailable"}`, 100 s into an outage at 100 msg/s. What the writer holds and the queue holds when the daemon itself stops during the outage. A longer outage is [#1494](https://github.com/Harri-Llewelyn/Aber/issues/1494) |

**Sparkplug puts the buffer at the edge, and Aber stays conformant.** Sparkplug 3.0.0 requires
NBIRTH, DBIRTH, NDATA, DDATA, DDEATH, NCMD and DCMD at QoS 0 (`tck-id-topics-ddata-mqtt` and its
neighbours), and a host application to connect with Clean Start true and a Session Expiry Interval
of 0 (`tck-id-message-flow-phid-sparkplug-clean-session-50`). So neither a QoS 1 data path nor a
broker session that queues for the daemon is available. What the specification provides instead
is STATE: an edge node configured with a primary host births only once that host says it is online
(`tck-id-message-flow-edge-node-birth-publish-phid-wait`), ends its session when it goes offline
(`tck-id-operational-behavior-edge-node-termination-host-offline`), and may replay what it held
with `is_historical` set. The daemon subscribes at QoS 1, which no rule constrains for a host
application and which changes nothing for data: delivery is capped at the publisher's QoS.

### A daemon restart (loss 2)

The gap is the time from SIGTERM to the new daemon's birth certificate. `Recreate` stops the old
pod before the new one starts, so it is the shutdown, scheduling and start, and on an upgrade the
image pull.

- **The edge node buffers through it.** The death certificate goes first, before anything else in
  the shutdown. An appliance hears it, publishes its NDEATH, disconnects and connects again with
  the next bdSeq, and keeps its readings on disk until the new daemon's `online: true`; then it
  births and replays ([Store and forward](#store-and-forward-on-the-appliance-loss-1)). The load
  generator does the same, which is what a restart run measures.
- **What was already sent is still received.** Between the death certificate and the edge node
  hearing it, readings are in flight. The daemon keeps receiving until none has arrived for 0.5 s
  ([The Primary Host](#the-primary-host-and-the-state-every-gateway-watches)), and the historian
  writer drains what it accepted.
- **A third-party edge node that does not buffer loses the gap, by design.** Sparkplug leaves the
  choice to the edge node; the daemon cannot hold its readings for it without leaving the
  specification. Configure such a node with this site's primary host id
  (`ingestion.primaryHostId`) and enable its store and forward if it has one
  ([Bringing your own edge node](../help/site/bring-your-own-edge-node.md) lists what such a node must do). The sequence
  counters do not see this loss ([below](#the-sequence-counters-are-a-lower-bound-and-that-is-inherent)).
- **Upgrade below the knee.** After the birth the edge nodes replay alongside live traffic; the
  appliance paces its replay to 50 readings a second after a random delay of up to 30 s, so a fleet
  does not arrive at once.
- **The broker holds the rebirth.** When the new daemon says it is online, every edge node births
  at once, an NBIRTH and a DBIRTH per device, and resumes live data. The daemon records each birth
  with two PostgREST calls on its receive thread, about 70 a second, so for a few seconds it falls
  behind. The broker queues up to 20,000 messages for it (`max_queued_messages`,
  [`mosquitto/mosquitto.conf`](../mosquitto/mosquitto.conf)). With Mosquitto's default of 1,000 it
  shed what followed, DBIRTHs included, and each gap made the daemon ask for another rebirth: a
  restart lost 1.1 % of readings at 500 msg/s and 3.9 % at 1,000. With 20,000 the same restarts,
  and one held down for 156 s, lost nothing
  ([`test-harness/README.md`](../test-harness/README.md#restarts-under-load)). Taking the births off
  the receive thread, so the queue is a margin rather than the mechanism, is
  [#791](https://github.com/Harri-Llewelyn/Aber/issues/791).

### Store and forward on the appliance (loss 1)

The appliance is a Sparkplug 3.0.0 edge node configured with this site's primary host, which it is
given at enrolment. Its flow buffers device readings to `/data/buffer` while it cannot deliver: the
broker is unreachable, or `spBv1.0/STATE/<host_id>` says the primary host is offline, in which case
it publishes its NDEATH, disconnects and connects again with the next bdSeq. When it finds the link
dead, it also buffers what it published in the last 1.5 keepalives and 15 s, which QoS 0 may have
delivered into nothing; a copy that did arrive meets the historian's `ON CONFLICT DO NOTHING`. After
its next birth it replays them with `is_historical` set on every metric, paced to 50 readings a
second after a random delay of up to 30 s, and reports the outage. It publishes Sparkplug B
protobuf. The flow, its limits
and how it writes the files are in
[`help/site/remote-gateways.md`](../help/site/remote-gateways.md#when-the-platform-cannot-be-reached). What the
daemon does with it:

- **`is_historical` is read on both encodings**: the protobuf field, and `"is_historical": true` on a
  JSON metric (`capture.json_metric()`).
- **A historical reading has its own age bound**, `TELEMETRY_MAX_HISTORICAL_AGE_SECONDS` (7 days,
  `ingestion.historicalMaxAgeSeconds`), matching the appliance buffer's maximum age. A live reading is
  still held to 24 hours. A refusal is counted in `aber_ingestion_timestamps_rejected_total` with
  `reason` `too_old`, `historical_too_old` or `too_new`, and the *Readings Refused for Their
  Timestamp* alert fires on any.
- **Every other check is the same.** A replayed DDATA meets the quarantine, archive and binding
  checks in `process_ddata()` before its metrics are looked at, and schema enforcement after, as a
  live one does: a replay for a quarantined device, or through a gateway the device is not bound to,
  is dropped and counted under the same reasons.
- **A replay says nothing about now.** A message whose every metric is historical does not set its
  device ONLINE, its rows are not republished on the UNS (whose retained topics are current
  values), and a historical node message sets no gateway status, health or clock offset.
  A node message from a shadow gateway, the Playback gateway, records no health, outage report or
  clock offset whether or not its metrics are historical, and its `Gateway_Status` is ignored: a
  replay republishes a recorded appliance's, so they are not the Playback gateway's. Its heartbeat
  is written as for any gateway, with the status the message type implies (ONLINE, or OFFLINE for an
  NDEATH).
- **A replay out of order is not a gap.** The appliance stamps its seq as it publishes, so its
  replay is in sequence and checked like any message. A historical message from another edge node
  whose seq is not the next one, a replay under the seq it was first given, is counted in
  `aber_ingestion_sequence_replayed_total` and leaves the live run's expectation where it was: no
  gap, no rebirth.
- **The outage report.** After an outage, the appliance's next three node messages carry
  `Outage/Started_At` and `Outage/Ended_At` (epoch ms), `Outage/Readings_Buffered`,
  `Outage/Readings_Dropped` and `Outage/Buffering` (false for an appliance set not to buffer). Every
  NBIRTH declares them, null when there is no report (`tck-id-topics-nbirth-metric-reqs`); a null is
  neither counted nor refused. The `Outage/` prefix is reserved on node-level messages. The daemon counts each report once per (edge
  node, start), from a registered gateway only, into the `aber_ingestion_gateway_outage_*` series,
  and logs it. Node metrics are never stored as telemetry. The *Gateway Outage Lost Readings* alert
  fires for an hour after a report with any reading dropped. Any edge node may send the same report;
  a shadow gateway's is not counted, because it is a recording's.
- **A replay reaches the rollups however late it is.** The continuous aggregates' own refresh
  reaches back 25 hours (`timescaledb/aggregates.sql`). For an older reading the writer records its
  hour, and a historian job refreshes it in `telemetry_1m`, `_5m` and `_1h` within five minutes
  ([The historian writer](#the-historian-writer)). An hour that could not be recorded is counted in
  `aber_ingestion_rollup_windows_failed_total` and is refreshed by hand
  ([`help/site/remote-gateways.md`](../help/site/remote-gateways.md#late-data-after-an-outage)).

### What paho 1.6.1 cannot promise

paho 1.6.1 acknowledges a QoS 1 message when `on_message` returns, not when its row is written: the
acknowledgement follows the hand-off to the writer's in-memory queue, or the `write_queue_full` drop
after the put timeout. `manual_ack` arrived in paho 2.0. Data arrives at QoS 0 and is never
acknowledged; for the QoS 1 messages (deaths and STATE) it means *reached the daemon*, never
*written*. An acknowledgement after the commit, an explicit inflight window as backpressure, and
the gateway's overflow policy are the measurement campaign with #397 and #398.

### Measuring it

```bash
node scripts/load-test.mjs up --gateways 8 --devices-per-gateway 50
node scripts/load-test.mjs run --plan 500x300 --restart-ingestion-at 60
```

The generator's edge nodes are configured with the site's primary host, as an appliance is: they
birth once STATE says it is online, buffer while it is not, and replay with `is_historical` after
the next birth. The second command restarts the ingestion Deployment 60 s into the step, as an
upgrade does, and times it to the new daemon's `Subscribed` line. After the run it counts the rows
the historian holds for the fleet between the first and the last reading the generator took, and
compares the two; it also prints how many readings were buffered, replayed, dropped from a full
buffer and still buffered at the end. `VERDICT: the restart of ingestion under load lost nothing`
is the pass. The step that contains the restart is marked in the generator's table, because the
daemon's counters start again from zero. `--restart-hold 150` scales ingestion to zero for 150 s
instead, a gap like a slow image pull: the edge nodes hold 150 s of readings and replay them.

---

## Configuration

Read from the environment. **There are no default credentials**: the daemon refuses to start
without `MQTT_PASSWORD`, and without `DB_PASSWORD` unless `TIMESCALEDB_URL` supplies its own. A
published default is a silent security downgrade, and the failure mode is silence.

| Variable | Default | Notes |
| :--- | :--- | :--- |
| `MQTT_HOST` / `MQTT_PORT` | `mosquitto` / `1883` | The in-cluster Service name |
| `MQTT_USER` / `MQTT_PASSWORD` | `aber_ingestion` / **required** | Its own principal. There is no shared broker account any more — see `mosquitto/README.md` |
| `DB_HOST` / `DB_PORT` | `timescaledb` / `5433` when `DB_HOST` is unset, else `5432` | The chart sets `timescaledb` / `5432`. From the host set both: `localhost` / `5433`, the dev loop's forward |
| `DB_USER` | `postgres` | The chart sets `ingest_writer` (`ingestion.dbUser`). The daemon refuses a superuser unless `ALLOW_HISTORIAN_SUPERUSER=true`, which the chart sets from `ingestion.allowHistorianSuperuser` |
| `DB_PASSWORD` | **required** | Unless `TIMESCALEDB_URL` is set |
| `SUPABASE_URL` | `http://127.0.0.1:54321` | |
| `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_INGESTION_KEY` | **required** | The gateway's `apikey` and the `Service_Ingestor` bearer (`secrets.ingestionKey`). Without either the daemon exits rather than running fail-open; it never holds the service-role key |
| `TELEMETRY_MAX_HISTORICAL_AGE_SECONDS` | `604800` (7 days) | How old an `is_historical` reading may be. `ingestion.historicalMaxAgeSeconds` — see [Loss model](#loss-model). The playback worker reads it too, to judge a replay as the daemon will |
| `TIMESCALEDB_ROLLUPS_ENABLED` | `true` | Whether a late replay's hours are recorded for the rollups. The chart sets it from `timescaledb.rollups.enabled`; `false` records nothing — see [The historian writer](#the-historian-writer) |
| `DEVICE_OFFLINE_TIMEOUT_SECONDS` | `300` | Silence after which a device is marked OFFLINE. `0` disables the watchdog |
| `DEVICE_WATCHDOG_INTERVAL_SECONDS` | `30` | Sweep interval |
| `REBIRTH_REQUEST_INTERVAL_SECONDS` | `300` | Minimum gap between rebirth requests to one edge node |
| `PRIMARY_HOST_ID` | **required** | The Sparkplug primary host id — see [The Primary Host](#the-primary-host-and-the-state-every-gateway-watches). The daemon refuses to start without it |
| `MAX_ALIASES_PER_NODE` | `5000` | Cap on the per-node alias table |
| `MAX_ENTITIES_PER_CACHE` | `1000` | Headroom on each entity resolution cache beyond what the directory holds, for ids seen on the wire that it does not; the whole capacity when the refresher is off |
| `DIRECTORY_REFRESH_SECONDS` | `5` | Seconds between directory refresh passes — see [The directory refresher](#the-directory-refresher). `0` disables the thread |
| `TELEMETRY_BATCH_MAX_MESSAGES` | `500` | Messages per historian transaction, at most — see [The historian writer](#the-historian-writer) |
| `TELEMETRY_QUEUE_MAX_MESSAGES` | `10000` | Messages the writer may hold. Full means backpressure for the put timeout, then a counted drop, and at once while the historian is down — see [Connection handling](#connection-handling) |
| `TELEMETRY_QUEUE_PUT_TIMEOUT_SECONDS` | `5` | How long a full queue holds the callback thread before dropping, while the historian is up |
| `DB_OUTAGE_RETRY_START_SECONDS` | `0.5` | The writer's first wait when no connection to the historian opens. It doubles each time |
| `DB_OUTAGE_RETRY_MAX_SECONDS` | `5` | The longest the writer waits between passes at a historian that is down |
| `TELEMETRY_SHUTDOWN_RECEIVE_SECONDS` | `5` | After the death certificate on a SIGTERM, how long the daemon may go on receiving what edge nodes sent before they heard it — see [The Primary Host](#the-primary-host-and-the-state-every-gateway-watches) |
| `TELEMETRY_SHUTDOWN_QUIET_SECONDS` | `0.5` | It stops receiving sooner once no message has arrived for this long |
| `TELEMETRY_SHUTDOWN_DRAIN_SECONDS` | `8` | How long a SIGTERM then waits for the writer's queue to drain. The three, with the 2 s death certificate, stay inside the pod's 30 s termination grace period |
| `TERMINATION_GRACE_SECONDS` | `30` | The pod's termination grace period, which a shutdown's steps share; a capture in flight is stored in what they leave. It must match the pod's `terminationGracePeriodSeconds`, which the chart leaves at Kubernetes' 30 |
| `INGESTION_STATS_INTERVAL` | `60` | Seconds between `STATS` log lines. `0` disables the reporter |
| `INGESTION_METRICS_PORT` | `9108` | Prometheus endpoint. `0` disables it — see [Metrics](#metrics) |
| `LOG_LEVEL` | `INFO` | Any level name; an unrecognised one falls back to `INFO` |
| `LOG_FORMAT` | `text` in code, **`json` in the chart** | `json` emits one object per line with the drop fields promoted to top level — see [Log fields](#log-fields). An unrecognised value is `text` |

`DEVICE_OFFLINE_TIMEOUT_SECONDS`, `DEVICE_WATCHDOG_INTERVAL_SECONDS` and
`REBIRTH_REQUEST_INTERVAL_SECONDS` are the chart's `ingestion.deviceOfflineTimeoutSeconds`,
`ingestion.deviceWatchdogIntervalSeconds` and `ingestion.rebirthRequestIntervalSeconds`.
`validate.py`'s watchdog check reads the same names from its own environment to decide whether the
window is short enough to wait for. Both paths that run it pass the daemon's values:
`npm run dev:test` reads them off the running Deployment, and the chart gives the e2e Job the block
it gives the daemon.

### Log fields

Every drop is a **counter and a log line**, written at the same site by one `drop()` call. The
counter says a drop happened and how many; the line says **which device, under which edge node,
and why**. `drop("gateway_binding")` produces both `dropped_gateway_binding` — exported as
`aber_ingestion_messages_dropped_total{reason="gateway_binding"}` — and a warning carrying
`reason=gateway_binding`, from that one string, so the two cannot drift apart.

That matters because it is what makes a dashboard panel a **drill-down**: a spike on the drop
metric and a log search for the same `reason` are the same query on two stores, rather than two
guesses at how the reason was spelled. `test_structured_logging.py` asserts the label and the
field are the same string for every reason a site can emit.

| Field | On | Meaning |
| :--- | :--- | :--- |
| `reason` | every drop | The Prometheus `reason` label value, identically spelled |
| `device` | device-scoped drops | The `sparkplug_id` seen on the wire |
| `edge_node` | node-scoped drops | The publishing edge node's Sparkplug id |
| `msg_type` | node message drops | `NDATA`, `NBIRTH`, … |
| `ts`, `level`, `logger`, `msg` | every line | The envelope. A caller cannot overwrite these |

**The fields are on the log and deliberately not on the counter.** The metrics endpoint is served
without a credential and bounds its label cardinality on purpose — it carries no device data of
any kind, and `edge_node` only because it is already public on the broker. A log store is the
other side of that line: reached over the container network, behind the Grafana login, never
published. `device` belongs on the authenticated half and must not migrate onto the other one.

**Both formats carry the same fields.** `text` appends them as `[reason=… device=…]` before any
traceback; `json` promotes them to top level. If the two disagreed, a developer reading
`kubectl logs` would be looking at a different record from the one a store kept.

**The code default is `text`; the chart sets `json`** on `ingestion`, `playback` and the cold
archiver. The code default serves the case neither covers: running
the daemon by hand, where you are reading with your eyes rather than with a query.

That is what makes the drill-down work. A Loki query filtering on `reason` needs the field to be a
JSON key, not text inside a sentence — `{service="ingestion"} | json | reason = "gateway_binding"`
parses nothing against a text line. The **Messages Dropped by Reason** panel on *Stack & Ingestion
Health* links straight to that query, filtered to whichever reason you clicked.

### MQTTS (opt-in)

| Variable | Default | Notes |
| :--- | :--- | :--- |
| `MQTT_TLS_ENABLED` | `false` | Does **not** change how the daemon authenticates — the username and password still identify it |
| `MQTT_TLS_CA_FILE` | empty | Required with an internal CA. Empty means verification fails outright |

**Off in code; on with the broker's TLS in the chart.** With `mosquitto.tls.enabled` and
`mosquitto.tls.internalClients` (the default), the chart gives the daemon `MQTT_PORT=8883`,
`MQTT_TLS_ENABLED=true` and `MQTT_TLS_CA_FILE=/etc/aber/broker-ca/ca.crt`, as it does every
in-cluster client (`aber.brokerClientEnv`). `internalClients: false` keeps the daemon on 1883 over
the pod network, which leaves neither the cluster nor the host.

**There is deliberately no "skip verification" setting.** Encryption without verification is
indistinguishable on the wire from a successful interception, and a daemon that accepted any
certificate would report a healthy TLS connection while talking to anything at all.

---

## Metrics

`GET :9108/metrics`, Prometheus text format, **no credential**. `INGESTION_METRICS_PORT=0` disables
it. Issues #22 and #24.

**The endpoint is cluster-internal.** `ingestion-metrics` is a headless Service with no Ingress
route; the endpoint carries no credential, so who can reach the port is the whole of the control.
Prometheus scrapes it in-cluster. From a laptop, `npm run dev:forward` puts it on `localhost:9108`.

**It is not a second instrumentation.** Every `count()` sits at the site that already made the
decision, one-to-one with an existing `logger.warning` — `count("dropped_gateway_binding")`, not a
metric object reached for at the same place. [`metrics.py`](metrics.py) declares what each flat name
is published as (`COUNTER_MAP`), what it means (`HELP`) and which are gauges (`TYPES`);
[`registry.py`](registry.py) builds the `prometheus_client` objects from those declarations. That is
why the counters and the log cannot disagree about what happened, and why adding a metric is a line
in a table rather than a change on the hot path.

`prometheus_client` owns the registry, the exposition format and the histogram arithmetic —
cumulative `le` buckets, `+Inf` equal to `_count`, escaping, one `HELP`/`TYPE` pair per family. The
HTTP handler stays ours: it answers **only** `/metrics` and `/`, so a typo in a scrape config looks
like a 404 rather than a working target, and a port it cannot bind is logged and survived rather
than raised.

**Every series `COUNTER_MAP` declares is present at zero from startup**, not from its first event —
labelled ones included. A counter whose series springs into existence at 1 has no previous sample
for `rate()` to compare against, so the step from no drops to some would be invisible for one scrape
interval. `aber_ingestion_messages_total{msg_type=…,edge_node=…}` is the exception: its label values
are whatever the fleet publishes, so they cannot be declared in advance. An edge node's two loss
series (`aber_ingestion_sequence_gaps_total` and `…_messages_missed_total`) are made at zero when its
first message is counted, for the same reason: a counter that first appears at its first loss
shows Prometheus no increase.

The `STATS` log line remains, and still reports by the **flat** names the call sites use
(`dropped_gateway_binding=+3(12)`). The two answer different questions: this endpoint is for a
Prometheus, the log line is for whoever is reading `kubectl logs` at 3am with no Prometheus to hand.
`registry.counter_snapshot()` reverses the declaration to produce it, rather than keeping a second
tally — so there is still exactly one place a counter lives. Counters reading zero are omitted from
the line, so a drop counter appearing there at all is still the signal.

### What each metric means, and what a non-zero value tells you

| Metric | Labels | A non-zero value means |
| :--- | :--- | :--- |
| `aber_ingestion_messages_total` | `msg_type`, `edge_node` | Messages acted on, after parsing and the command-topic filter, one series for each edge node and type. **Flat is the signal**: a running daemon consuming nothing. **Sum it**: `sum(rate(…[5m]))` is the stack, and `sum by (edge_node)(…)` is each gateway, which the gateway drawer reads. A topic with no edge node level counts under `edge_node=""`; a host's `STATE` message has none and is not counted. |
| `aber_ingestion_metrics_written_total` | — | Metric samples written to the historian. |
| `aber_ingestion_messages_written_total` | — | DDATA messages whose telemetry the historian committed. Divided by `aber_ingestion_write_seconds_count` it is messages per transaction: 1 while the writer keeps up, rising as it batches. |
| `aber_ingestion_messages_dropped_total` | `reason` | **Telemetry that was NOT recorded.** Under report-by-exception nothing restates it. See the reasons below. |
| `aber_ingestion_timestamps_rejected_total` | `edge_node`, `reason` | A metric's timestamp fell outside the sanity window. The message was still processed; that metric was **refused rather than clamped** and cannot be recovered. `too_new` and `too_old` are live readings, almost always a clock rather than a device — read them beside the gauge below. `historical_too_old` is a replay older than `TELEMETRY_MAX_HISTORICAL_AGE_SECONDS`. |
| `aber_ingestion_timestamps_rejected_at_seconds` | `edge_node`, `reason` | Gauge: when the last refusal happened. What the alert reads, since a counter born at its first value shows Prometheus no increase. |
| `aber_ingestion_historical_readings_total` | `edge_node` | Replayed (`is_historical`) readings accepted. Set it against the buffered count the same gateway reported. |
| `aber_ingestion_sequence_replayed_total` | `edge_node` | Historical messages out of the live seq run, left out of gap detection. |
| `aber_ingestion_stale_deaths_total` | `edge_node` | NDEATHs ignored because their bdSeq is not the open session's: an earlier connection's Last Will, delivered after the node was born again ([*A death from an earlier session*](#a-death-from-an-earlier-session)). Nothing was lost. |
| `aber_ingestion_gateway_outages_total` | `edge_node`, `buffering` | Outages the gateway reported after reconnecting. |
| `aber_ingestion_gateway_outage_seconds_total` | `edge_node` | Their total length. |
| `aber_ingestion_gateway_outage_readings_buffered_total` / `_dropped_total` | `edge_node` | Readings buffered to replay (an appliance's include those it sent again after finding its link dead), and readings **dropped and never recorded**. Nothing else counts the second. |
| `aber_ingestion_gateway_outage_last_seconds`, `_last_readings_buffered`, `_last_readings_dropped`, `_last_buffering`, `_reported_timestamp_seconds` | `edge_node` | Gauges: the last report, and when it arrived. What the alert and the dashboard table read. |
| `aber_ingestion_gateway_outage_reports_rejected_total` | — | Outage reports refused as unusable. |
| `aber_ingestion_alias_unresolved_total` | — | An alias arrived with no known name. Normal briefly after a restart, pending a rebirth; sustained means a node is not re-birthing. |
| `aber_ingestion_integer_datatype_unknown_total` | — | An integer arrived whose datatype neither the message nor a birth since startup declared, and was stored unsigned. A negative signed reading among them is recorded as a large positive number. Sustained means a publisher that never declares datatypes. |
| `aber_ingestion_sequence_gaps_total` | `edge_node` | **A message was lost between the edge node and the historian.** The only loss signal RBE offers. |
| `aber_ingestion_sequence_messages_missed_total` | `edge_node` | How many, as a **lower bound** — see the caveat below. |
| `aber_ingestion_write_failures_total` | — | A historian write raised. That telemetry is gone. |
| `aber_ingestion_write_batch_failures_total` | — | A transaction carrying several messages failed and was split. The message at fault is in `write_failures_total`; the rest were written on the retry. |
| `aber_ingestion_rollup_windows_recorded_total` | — | Hours of telemetry written later than the rollups' refresh reaches back (a replay), recorded for the historian job that refreshes them. |
| `aber_ingestion_rollup_windows_failed_total` | — | Such hours that could not be recorded. **The readings are stored but missing from the rollups** until the hour is refreshed by hand ([Loss model](#loss-model)). |
| `aber_ingestion_write_queue_depth` | — | Gauge. Messages decided and not yet written. **The saturation signal**: it grows while the writer is behind the fleet, and while the historian is down, when it is the readings the queue holds ([*Connection handling*](#connection-handling)). |
| `aber_ingestion_db_reconnects_total` / `_db_connect_failures_total` | — | Historian connection churn. Failures rising while `db_connected` reads 1 is the shape of a server-side drop. Through an outage they rise by one for each attempt, 3 for each pass the writer makes at the historian. |
| `aber_ingestion_write_retries_saved_total` | — | A message held alone whose write failed on a lost connection and was written on a fresh one ([*Connection handling*](#connection-handling)). Each would otherwise be in `write_failures_total`. |
| `aber_ingestion_payload_violations_recorded_total` | — | A DDATA payload failed schema validation and was recorded in `audit_trail` (archived migration 0026). The telemetry was still written. |
| `aber_ingestion_capture_jobs_total` | `outcome` | Capture jobs the recorder ended: `completed` (stored), `failed` (including the jobs the startup sweep failed) or `discarded` (ended on the page, or deleted, while it recorded). A failure is counted once it is written. The *Capture or Playback Failed* alert reads the database rather than this ([Recording from the dashboard](#recording-from-the-dashboard)). |
| `aber_ingestion_db_connected` | — | Gauge. 0 means the historian is unreachable: telemetry is queued now, and dropped once the queue is full. |
| `aber_ingestion_up` | — | Gauge, always 1. Distinguishes a running daemon from a dead scrape target. |
| `aber_ingestion_cache_entries` | `cache` | Gauge. Entries held in each resolution cache (`device`, `gateway`, `schema`), bounded by the directory plus `MAX_ENTITIES_PER_CACHE`. |
| `aber_ingestion_cache_evictions_total` | `cache` | **Non-zero is the interesting case.** The cap was reached, so either the fleet exceeds it or something is publishing ids that churn. |
| `aber_ingestion_gateway_clock_offset_seconds` | `edge_node` | Gauge. How far that appliance's clock is from this server's, **positive meaning it is ahead**. Derived from the timestamp on its own heartbeat against the time that heartbeat arrived — no appliance change, nothing added to the wire. See below. |
| `aber_ingestion_gateway_clock_measured_timestamp_seconds` | `edge_node` | Gauge. When that offset was last measured. **Read the offset only beside this**: a gauge holds its last value indefinitely, so an appliance powered down mid-fault reports it forever. |
| `aber_ingestion_unmapped_counter_total` | `counter` | A counter exists in `ingestion.py` with no mapping in `metrics.py`. Not a data fault — a monitoring one. |

`reason` on the drop counter: `gateway_binding` (a device published under a gateway that does not
own it), `gateway_archived`, `device_archived`, `quarantined_or_unregistered`, `db_unavailable`
(the historian was down and the queue full, or the writer was stopping),
`write_queue_full` (the writer's queue stayed full for the put timeout), and the four
directory-unavailable reasons below.

**Loss this counter cannot see.** Telemetry is QoS 0, so when the daemon falls behind, Mosquitto
discards messages for it before they are delivered, and no `reason` ever counts them. The broker's
own record is `broker_publish_messages_dropped` on the Mosquitto exporter (port 9234): broker-wide,
not per subscriber, and zero in steady state. The daemon infers the same loss from Sparkplug `seq`
(`aber_ingestion_sequence_gaps_total`, below). The *Messages Lost: Refused, Shed, Missed* panel on
*Stack & Ingestion Health* shows all three; the `Broker Shedding Messages` alert fires on any
increase. Measured in
[`test-harness/README.md`](../test-harness/README.md) *Results*: a 20-minute soak at 1,250 msg/s
lost 27,299 messages this way while every drop reason read zero.

**`device_archived` is one reason for all three message kinds**, unlike the directory-unavailable
family: a birth, a death and a reading are refused for the same cause and at the same cost, and
the log line beside each says which kind it was. It is the only refusal standing between a
decommissioned machine and the historian — archiving a device revokes nothing, because the
credential belongs to its gateway and that gateway is still in service for the devices that are
not archived.

**The directory being unreachable costs a different amount depending on what was lost**, which is
why it is four reasons and not one. A brief PostgREST restart, gateway reload or failover produces
all of them; only the first two are recoverable on their own.

| `reason` | What was dropped | What it costs |
| :--- | :--- | :--- |
| `directory_unavailable` | A DDATA message | One sample. The stream resumes by itself. |
| `ddeath_directory_unavailable` | A death certificate | A delayed status. The watchdog marks the device OFFLINE after `DEVICE_OFFLINE_TIMEOUT_SECONDS`. |
| `dbirth_directory_unavailable` | **A birth certificate** | **The alias table for that device.** Every later alias-only DDATA from its edge node is undecodable until the next rebirth. |
| `node_message_directory_unavailable` | An NBIRTH or NDEATH | The edge node's heartbeat. An NBIRTH also resets the whole node's alias table, so losing one has the reach of a DBIRTH drop across every device behind it. A lost NDEATH leaves the node's devices ONLINE until the watchdog times them out. |

The last two are worth waking someone for and the first two are not, which is the whole reason
they are separable — see the `Ingestion Dropping Birth Certificates` alert. Note that the node
counter is **not** throttled while its log warning is: on that path the counter is the accurate
number and the log undercounts deliberately.

### The sequence counters are a lower bound, and that is inherent

`seq` is 8-bit and the gap size is computed modulo 256, so **a single gap larger than 255 is
undercounted**. `aber_ingestion_sequence_messages_missed_total` is therefore a floor, not a
measurement. Read it beside `aber_ingestion_sequence_gaps_total`: the gap count is exact, the missed
count is "at least this many".

Two things that are *not* gaps and never increment either counter — the 255 → 0 wrap, which is the
specification, and the first message seen after a restart, which has no baseline. Counting the
second would fire at every node on every deploy, which is how an alert becomes ignored.

**A restart is not a gap, whatever it lost.** An edge node that buffers on STATE births again after
the restart and replays in sequence; one that does not loses what it published meanwhile, and these
counters cannot see it, because the first message after the restart has no baseline. The
[Loss model](#loss-model) says which edge nodes lose what.

### First three things to check on a non-zero gap counter

1. **Is it one edge node or all of them?** The `edge_node` label is there to answer this. One is a
   flapping gateway or its network; all of them is the broker, or this daemon.
2. **Did the daemon or the broker restart?** Cross-check `aber_ingestion_up` and the container's
   start time. A gap concentrated at one instant is a restart; a steady rate is live loss.
3. **Is a rebirth being answered?** A gap triggers an NCMD rebirth request, which repairs the
   divergence by re-declaring every metric. If `aber_ingestion_alias_unresolved_total` is also
   climbing, the node is not answering.

### Alert rules — shipped

**Every rule in the table is provisioned**, in the `Ingestion Pipeline` group of
[`grafana/provisioning/alerting/alert-rules.yaml`](../grafana/provisioning/alerting/alert-rules.yaml),
reading the chart's own Prometheus.
The reasoning behind each rule's shape, `for` and `noDataState` is in
[`grafana/README.md`](../grafana/README.md).

**The table stays even though the rules shipped**, because a provisioned rule states its threshold
and not its reasoning — and the reasoning is the part that has to survive someone deciding a number
looks wrong.

| Alert | Expression | For | Why this threshold |
| :--- | :--- | :--- | :--- |
| Ingestion consuming nothing | `sum(rate(aber_ingestion_messages_total[5m])) == 0` | 10m | A running daemon with no traffic. On a plant that is always publishing this is the highest-value rule here, and it is the one the heartbeat file cannot express. |
| Telemetry being dropped | `sum(rate(aber_ingestion_messages_dropped_total[5m])) > 0` | 5m | Any sustained drop rate. Not "above a threshold" — the correct number is zero. A historian restart drops nothing while the queue holds it ([*Connection handling*](#connection-handling)), so what fires this is an outage longer than the queue holds, or any other reason. |
| Binding rejections rising | `rate(aber_ingestion_messages_dropped_total{reason="gateway_binding"}[15m]) > 0` | 15m | **Not a health metric.** It is the signal that something published telemetry for a device it does not own. Worth its own rule at its own severity. |
| Historian unreachable | `aber_ingestion_db_connected == 0` | 2m | Telemetry is queued now, and dropped once the queue is full ([how long it holds](#connection-handling)). The `for` is 2m because a restart is over within it. |
| Broker shedding messages | `sum(increase(broker_publish_messages_dropped[5m])) > 0` | 1m | **Zero is the steady state.** A shed message never reached the daemon, so the drop rule cannot see it. Broker-wide: Message loss rising beside it places the loss on the historian path. |
| Message loss | `rate(aber_ingestion_sequence_gaps_total[15m]) > 0` | 15m | Any increase is worth a warning: it is evidence a change was never recorded. A *sustained* rate — say `> 0.1/s` for 15m — is a page. |
| Readings refused for their timestamp | `time() - aber_ingestion_timestamps_rejected_at_seconds < 900` | 1m | Any refusal is a reading lost. Per edge node and reason, so a clock fault (`too_new`, `too_old`) reads apart from an outage longer than the platform keeps (`historical_too_old`). A gauge, not a counter, so the first refusal fires it. |
| Gateway outage lost readings | `aber_ingestion_gateway_outage_last_readings_dropped > 0`, gated on the report being under an hour old | 1m | **Above zero, because the appliance counts exactly**: there is no noise floor to filter, and a dropped reading is lost with nothing else reporting it. An outage that buffered everything does not fire. An hour keeps it in view without alerting on a report for ever. |
| Historian writer saturating | `sum(rate(aber_ingestion_write_seconds_sum[5m])) > 0.5` | 10m | The writer thread's occupancy, read straight off the histogram. Half is the warning: the daemon keeps up, and a burst or a slower historian takes it the rest of the way. Queue depth is deliberately not the trigger — it moves only once the writer is already behind, and a full queue's drops reach the drop rule anyway. |
| Gateway clock skew | `abs(aber_ingestion_gateway_clock_offset_seconds) > 60`, gated on the measurement being under 300s old | 15m | **Well inside the sanity window on purpose.** Past +5m the telemetry is discarded; this fires while it is still being accepted and silently misfiled, which is the failure worth catching. The staleness gate is what stops a powered-down appliance alerting forever on the clock it had when it left. |

**Binding rejections rising is the one to read first.** It was the last outstanding rule of the
platform alerting work: the other three platform rules — Gateway Stale, Enrolment Stuck, Quarantine
Queue Depth — read *state* out of Supabase through `public.platform_health`, and this one reads a
**counter**, which is why it could not exist until this endpoint did.

**On Kubernetes they evaluate out of the box.** The ingestion pod carries the `prometheus.io`
scrape annotations, the chart’s Alloy DaemonSet scrapes this endpoint and remote-writes to the
chart’s Prometheus, and the datasource points there. A cluster that runs its own Prometheus
(`observability.enabled=false`) sets `telemetry.serviceMonitor.enabled=true` instead, with
`telemetry.serviceMonitor.labels` matching the `serviceMonitorSelector` of that Prometheus (the
Prometheus Operator CRDs are required), and must set `grafana.prometheusUrl` — the render refuses an
empty one. The chart writes that URL into the placeholder in
`grafana/provisioning/datasources/datasources.template.yml`.

### `aber_ingestion_write_seconds` — the one distribution

Every other series here answers *how many*; this one answers *how long*, and it is the measurement
of the ceiling. One observation per historian transaction, which carries every message queued while
the previous one ran.

**`rate(aber_ingestion_write_seconds_sum[5m])` is the writer's occupancy** — the fraction of the
writer thread's time spent inside transactions — and that is the capacity gauge the `Historian
Writer Saturating` rule reads. At 1 the writer is saturated and `aber_ingestion_write_queue_depth`
grows. Messages per transaction is `aber_ingestion_messages_written_total /
aber_ingestion_write_seconds_count`: 1 while the writer keeps up, rising as it batches.

**What it times, and why it starts where it does.** The clock starts before the connection is
acquired, not at the `INSERT`, and stops after `with db_conn` commits. A reconnect occupies the
writer for up to `DB_CONNECT_MAX_ATTEMPTS × DB_CONNECT_BACKOFF_SECONDS` while every queued message
waits, and timing only the `INSERT` would hide it. The bucket boundaries are chosen so it cannot
hide inside a bucket that also holds healthy writes: **anything at or above `le="0.25"` is the
reconnect path, not the database.** The writer's waits between passes at a historian that is down
are taken off again. An outage is not occupancy, and counting it would make the saturation rule
read a restart as load.

**Committed writes only.** A transaction that raised is counted by
`aber_ingestion_write_failures_total` and excluded here, so a p99 spike means a slow database and
never an absent one. Letting the two share a distribution would make the quantile ambiguous between
conditions that call for opposite responses.

**It measures the writer thread, not the callback thread.** Device resolution and protobuf decode
happen on the callback thread before a message reaches the queue; [the directory
refresher](#the-directory-refresher) is what keeps that thread's cost flat with fleet size.

### The single-writer ceiling

**Measured 2026-08-21, when the callback thread wrote each message in its own transaction:**

| | |
|---|---|
| mean write | **~4.1 ms** (0.0744 s over 18 writes) |
| p90 | **12.6 ms**, via `histogram_quantile` |
| implied single-thread ceiling | **~240 msg/s**, an *upper* bound |
| fleet rate when measured | **~0.95 msg/s** |

That number retired *horizontal ingestion scaling* from the roadmap on 2026-09-02: at 0.4% of the
ceiling there was nothing to action. What has changed since is not the number but its owner. The
callback thread no longer writes; [the historian writer](#the-historian-writer) does, one
transaction per batch, and the fixed cost that set the 240 is paid once per batch. Under
report-by-exception a message is one row at about 0.04 ms, so the writer's ceiling is set by how
many messages a transaction carries — and it carries whatever arrived during the previous commit.
The measurement that matters now is `rate(aber_ingestion_write_seconds_sum)`, the occupancy, and the
`Historian Writer Saturating` rule reads it.

**The directory was the nearer ceiling, and it was never measured.** Every device cost a PostgREST
round trip per `CACHE_TTL_SECONDS` on the callback thread — with 300 devices, sixty a second — which
the write histogram never saw because it starts after resolution. [The directory
refresher](#the-directory-refresher) makes that two requests per pass regardless of fleet size.

**`$share` is not the way out, and this is the part worth keeping.** The roadmap entry called an
MQTT 5 shared subscription "the honest path" and said the daemon was already shaped for it. Tested
against the live broker — two subscribers in one share group, 20 seconds of fleet traffic — that is
wrong:

```
worker A: 11 msgs    worker B: 11 msgs
seen by BOTH: DDATA/gwy12.../dev22...  DDATA/gwy12.../dev23...
              DDATA/gwy12.../dev27...  DDATA/gwy13.../dev24...
only A: NDATA/gwy13..., NDATA/gwy15...
only B: NDATA/gwy12..., NDATA/gwy14..., DDATA/gwy15.../dev26...
```

Round-robin **per message, with no edge-node affinity** — and Sparkplug state is per edge node. Two
in-memory tables are keyed `(group_id, edge_node_id)` and both break:

- **`_alias_map`.** A birth certificate is *one message*, so it reaches *one worker*. Above,
  `gwy12...`'s NDATA went only to B while its devices' DDATA went to both, so worker A would resolve
  alias-only metrics against an empty table — the failure already documented at the declaration:
  *"ingests nothing at all from an alias-optimised gateway, and reports no error while doing it."*
- **`_last_seq`.** Each worker sees a fraction of the sequence numbers, so gap detection fires
  permanently. `request_node_rebirth()` does not rescue it: the rebirth is also one message and
  lands on one worker.

So the blocker is **the data path, not the rebirth path**. What it would actually take is either
shared state for those two tables — a round trip on the hottest path, which is the thing the work
existed to make faster — or partitioning the topic space by edge node, which is not what `$share`
does and fights dynamic enrolment, since gateways arrive with single-use tokens and a static
partition cannot know them.

**One prerequisite that turned out not to exist**, recorded because it is the part everyone expects
to be hard: `$share` is an MQTT 5 feature, and the daemon already connects as MQTT 5
(`mqtt.Client(protocol=mqtt.MQTTv5)` with paho 1.6.1's v1 callbacks). Mosquitto 2.0.22 honours
shared subscriptions for 3.1.1 clients as well, verified above. **No protocol upgrade and no
callback migration would be needed.**

## Testing

### Unit tests (no stack required)

```bash
python ingestion/test_gateway_binding.py
python ingestion/test_declared_metrics.py
python ingestion/test_device_location.py
python ingestion/test_health_heartbeat.py
```

Each stubs `psycopg2`, `paho.mqtt` and the protobuf module before importing `ingestion.py`, so they
are pure-logic tests that need neither Docker nor `protoc`.

### End-to-end validation (stack required)

Two ways to run it, and **in-cluster is the simpler of the two** — which is the opposite of what one
would expect.

**From the host, through the dev loop's port-forwards:**

```bash
npm run dev:test          # validate.py, then the stack lane
```

`validate.py` imports the generated Sparkplug binding, `ingestion/sparkplug_b_pb2.py`, which is not
committed. `dev:test` generates it when a clone has none; a run outside `dev:test` needs
`npm run proto` once per clone.

> **`validate.py` needs `SUPABASE_SECRET_KEY`**, which `dev:test` reads out of the release
> Secret. Without it the script seeds nothing and fails most of its checks in a way that reads like a
> schema fault, with the real cause in its banner: `Secret key   : MISSING`. `dev:test` also sets
> the forwarded hosts and ports, the validator's broker account, and `PRIMARY_HOST_ID`,
> `SPARKPLUG_GROUP` and the three watchdog and rebirth windows as the running daemon has them; a
> run by hand needs the same.

**In-cluster, as a Job in the namespace.** On the dev loop:

```bash
npm run dev:up -- --e2e   # installs with the e2e Jobs on, waits for them and prints their logs
```

Elsewhere, the runbook's
[conformance suites](../deploy/k8s/README.md#the-conformance-suites--these-write-to-the-stack)
section gives the generic form.

**Nothing to port-forward.** The Job sets `DB_HOST=timescaledb`, `SUPABASE_DB_HOST=supabase-db`,
`MQTT_HOST=mosquitto` and `SUPABASE_URL=http://supabase-envoy:8000`, the in-cluster Service
names, because `validate.py`'s own defaults are the dev loop's `localhost` forwards.

Two port defaults are conditional on their host being set, and that is what makes both paths work
from one file: `DB_PORT` defaults to `5433` only when `DB_HOST` is unset (the dev loop's forwarded port),
and `SUPABASE_DB_PORT` to `54322` likewise. Naming a host selects the standard `5432`. The banner
printed at startup lists every resolved endpoint, because **both ways of misconfiguring this script
fail somewhere other than at the cause** — from the host, in-cluster names give "Temporary
failure in name resolution"; in-cluster, a default host sends the script to its own pod's localhost.

`validate.py` seeds a cell, gateway, devices and schemas, publishes real Sparkplug payloads, and
asserts the outcomes counted in the file table at the top: quarantine, identity diagnostics, birth
observation, multi-submodel conformance, audit-trail triggers, telemetry mapping, rename safety,
quarantine gating, and what the i3X server answers (checks 12 and 17).

**Every assertion is scoped to the run's own entities.** A stack in use holds audit rows, telemetry
and devices of its own, so a check that queried a whole table and asserted "not empty" would pass
regardless of whether anything was exercised.

Its cleanup uses a **direct owner connection** to Supabase Postgres for audit rows, because
`public.audit_trail` is genuinely append-only — the trigger added in
[`0003`](../supabase/migrations/archive/0003_audit_immutability_and_quarantine_rpc.sql) refuses `DELETE`
for `service_role` too. Clearing audit rows is meant to require owner authority.

**That connection is proved at startup, not discovered at cleanup.** It is a second connection with
its own credentials (`SUPABASE_DB_*`), and it was previously exercised only by the final cleanup —
whose failures were swallowed into a generic warning. A wrong host, port or user therefore produced
a fully green run that quietly left fixture audit rows behind for the next one to inherit.

The preflight **tests authority, not reachability**: it performs the real `DELETE` inside a
transaction and rolls it back. Connecting proves nothing, because `service_role` connects perfectly
and is then refused by the trigger — which is the exact situation this connection exists to escape.
A failed preflight is reported at the top of the log and carried into the exit status; the suite
still runs, because its assertions are worth reporting either way.

### Eclipse's Sparkplug TCK (CI)

CI's k8s-validation job runs the Sparkplug TCK's Host Application profile against an instance of
this daemon. Its six tests are SessionEstablishment, SessionTermination, EdgeSessionTermination,
MessageOrdering, SendCommand and MultipleBroker. The TCK checks each message against the
specification's `tck-id`s itself, so a misreading this README shares with the unit suites cannot
pass it. [`test-harness/README.md`, *The Sparkplug TCK*](../test-harness/README.md#the-sparkplug-tck)
says what each test found, how the driver answers the TCK's prompts, and how to run it by hand.

Two groups are not executed, by decision. SendCommand's DCMD assertions (`tck-id-topics-dcmd-*`,
`tck-id-payloads-dcmd-*` and `tck-id-operational-behavior-data-commands-dcmd-*`) need a DCMD, and the
daemon's one command is the rebirth NCMD. MultipleBroker's
`tck-id-operational-behavior-host-application-multi-server-timestamp` needs a second broker, and the
daemon connects to one.

One test is started once more when it asks nothing. EdgeSessionTerminationTest sometimes misses
its own simulated edge node's birth, and then asks none of its questions: the fault is the TCK's.
The driver ends a test whose first prompt does not come, and starts it again. A second stall fails
the step. A test that answered a prompt is never started again, so a fault in this daemon still
fails at once. The harness README's section says why, and what CI keeps when it happens.

### Liveness heartbeat

`INGESTION_HEALTH_FILE` (unset by default, which is a no-op) makes the daemon touch that file every
`INGESTION_HEALTH_INTERVAL` seconds **while its MQTT connection is up**. The Kubernetes liveness probe
reads nothing but the file's age.

This exists for the one failure a restart policy cannot detect: paho's network loop dies, the process
stays alive, and the daemon silently stops ingesting — nothing crashes, nothing logs, telemetry just
stops arriving. Gating the write on `client.is_connected()` is what makes the signal mean "my broker
connection is alive" rather than "my process exists"; a message counter would instead report the
daemon dead every time the shopfloor was quiet.

The write is deliberately forgiving of IO errors: a read-only or full filesystem should stop the
heartbeat — which correctly reports unhealthy — rather than crash a daemon that is otherwise fine.
`test_health_heartbeat.py` pins all of that, including the disconnected case.

---

## Related

- [`../supabase/README.md`](../supabase/README.md) — schema, RLS, triggers, edge functions
- [`../help/guides/tutorial.md`](../help/guides/tutorial.md) — building a gateway, a device and the flow that publishes as it
- [`../mosquitto/README.md`](../mosquitto/README.md) — the broker's roles and per-gateway topic confinement
