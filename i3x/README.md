# i3X 1.0 server

**In short:** lets other software browse and read Aber's equipment and live data through i3X, an
open API standard from CESMII. Read this to connect a client, including an AI assistant through MCP,
or to change the server.

A conformant [i3X](https://github.com/cesmii/i3X) (CESMII Industrial Information Interoperability
eXchange) server over this stack's existing model.

**What is verified, and by what.** Two results, each covering only what it tests:

- **CESMII's conformance suite: `1.0 Compatible`**, 52 passed and 0 failed of its 60 tests
  against a seeded plant, at `3eae7ea4` (cesmii/i3X, 2026-09-25), the ref CI pins: the
  Implementation Guide's 1.0 final. The one commit since the previous pin (`5010274f`) changed that
  guide only, so the suite is unchanged. CI counts 48: it runs the suite after `validate.py` has
  removed its plant, so QRY-05, 06, 08 and 11 find no compositions or history and skip. The suite
  is written for any i3X server, so it tests shape (envelopes, status codes, that every edge has
  its inverse), and it skips what it cannot provoke, SUB-07 and SUB-13 among them
  ([Testing](#testing)). Not *Full 1.0 Compliance*, deliberately: that requires the optional
  Update methods, which this server refuses ([Writes](#writes-are-refused)).
- **Aber's live checks: `ingestion/validate.py` checks 12a–12z and 17a–17g pass.** They seed a
  plant through the Directory and compare what this server says about it with what the Directory
  holds: placement, types, metric components, values and counts, history, authentication, input
  validation and a subscription's withdrawal (12). Then they publish as its gateway and subscribe to
  it: quality against the Directory's liveness, what each registration receives by its depth, and a
  device's and a gateway's death and birth reaching a subscriber (17). [Testing](#testing) lists
  each.

A rule of the guide that neither exercises is covered by the unit suite, `test_i3x_service.py`, or
not at all.

---

## Why this is an adapter, not a feature

i3X asks for almost nothing this repository did not already have, which is the whole reason it was
worth adopting:

| i3X concept | Already exists here as |
| :--- | :--- |
| ObjectType (a JSON Schema) | `schemas.schema_definition` — **the same thing**, except that a property naming a catalog metric refers to that metric's type; a metric's is its `metric_catalog` row |
| `elementId` (unique, persistent) | `sparkplug_id`; a metric's is `<sparkplug_id>/<metric name>`, the key of `telemetry`; the rest are in [Element ids](#element-ids) |
| `displayName` (human-readable when practical) | `name` |
| `isExtended` (publishes beyond its type) | Unmodelled, derived by `deviceTags.js` |
| `sourceTypeId` | `schemas.semantic_id`, else the schema's lineage name, so every version of a schema names one source type; a metric type's catalog `semantic_id` |
| Namespace, `typeNamespaceUri` | the local namespace, the relationships', and each standard a metric type comes from ([Address space](#address-space)) |
| `quality` | derived at read time, like `gateway_status` |

**i3X introduces no new type system.** That was the stated reason for rejecting native AAS Submodel
tables, and it is why i3X costs a read-side adapter where AAS cost an exporter plus a metamodel.

AAS and i3X are kept side by side because they are different artefacts, not rival formats: **an AAS
shell describes one asset**, as a document handed over (a snapshot, self-contained) or read live
from `aas-api`; **i3X is an address space queried** for values and their changes, across every
asset.

**Each names the other.** A device's `metadata.system` names its shell, by `aasShellId` and
`aasGlobalAssetId`. A shell's telemetry submodel has a second history link, to `/objects/history`
here, which names its metrics by their elementIds. Both are made from the `sparkplug_id` by one rule,
which [`asset-identities.json`](../test-harness/fixtures/asset-identities.json) holds `shell.ts` and
`address_space.py` to. A device's nameplate is a component here too, resolved as the shell's is (see
[Address space](#address-space)).

## Why it is a separate long-lived service

Subscriptions. i3X requires the server to accumulate value changes between client polls, and those
values have to come from somewhere.

**They cannot come from Supabase Realtime.** `telemetry` is a `postgres_fdw` foreign table whose
rows enter TimescaleDB's WAL and never Supabase's — adding it to the publication does not error, it
silently emits nothing. So values are read from MQTT directly, which needs a process holding a
`spBv1.0/#` subscription. Everything else here is projection; this is the part that is real
engineering.

## Security

**This process holds no service-role key, and `main()` refuses to start if one is in its
environment.** It holds no JWT secret either: every check of a caller is PostgREST's, made with the
caller's own token.

`ingestion.py` is deliberately **not imported** for the same reason: it constructs a service-role
Supabase client at import time whenever the key is set. The cost of that refusal is a little
duplicated alias-handling logic, which gets a drift check in `test_i3x_service.py` — the same
discipline `sparkplugToXsd.ts` has against `sparkplugDatatype.js`.

**The MQTT value cache has no RLS**, and that is the trap this design has to close. Metadata is safe
because PostgREST enforces policy; the cache is just a dict keyed by `sparkplug_id`. So a value
request is answered in two steps — resolve the requested elementIds through PostgREST *as the
caller* first, then serve only the ids that came back. An element the caller cannot see reports as
not found, indistinguishable from one that does not exist.

**Every request except `GET /info` is authenticated before it is dispatched**, by one PostgREST
call carrying the caller's `Authorization`: `rpc/i3x_auth_probe`, a function granted to
`authenticated` and `service_role` and not to `anon`. PostgREST checks the signature and `exp`, and
its pre-request hook `auth_pre_request()` refuses a revoked token or a revoked service principal.
So a missing header, a string that is not a token, the publishable key, and an expired or revoked
token each get a 401. A success is cached for at most 15 seconds, keyed by a SHA-256 of the header
and never past the token's `exp`; a refusal is never cached. Check 32 of `check-docs-drift.mjs`
holds that function to those grants, and to being plpgsql and not `IMMUTABLE`.

**The probe must be a call the planner keeps.** PostgREST runs prepared statements from their
generic plan on pooled connections, and PostgreSQL checks EXECUTE on a function when a plan calls
it. Until archived migration `0148` the probe was `service_token_max_days()`, SQL and `IMMUTABLE`, which the planner
folds to the constant 90, so a plan made for an `authenticated` request held no call to check when
an `anon` request reused it. Found by `validate.py` check 12h on 2026-09-28: `not-a-token` passed 1
request in 12 through the gateway, and the routes that make no read as the caller then served it.
Data reads stayed refused, because they read as the caller.

What that guarantees:

- **The address space is read as the caller**, so RLS decides what it contains when it is read,
  give or take [the address-space cache](#the-address-space-cache)'s few seconds. Values and
  history are served only for elements that read returned.
- **A subscription belongs to the token's `sub` and its `clientId` together.** Another principal
  quoting both gets the same 404 as a subscription that does not exist. A credential with no `sub`,
  such as the secret key, is its own principal, identified by a digest of it.
- **A revoked or expired token loses the subscription path too.** `/sync` and the other
  subscription calls are refused within 15 seconds of the revocation, and at `exp`. An open stream
  re-checks its token, past the cache, on every 15-second keepalive tick, and ends cleanly when the
  check fails or `exp` arrives.
- **A subscription delivers only what its owner can still see.** Registration checks each elementId
  against the caller's address space, and every delivery checks again as the owner: each `/sync`,
  a stream's open and each 15-second keepalive tick. The check reads through the token-keyed
  [address-space cache](#the-address-space-cache), so it costs at most one address-space read per
  cache TTL per caller. An element the caller can no longer see is removed from the subscription
  and its queued values are discarded, where an unregister keeps them as the guide asks; a metric,
  `<device>/<metric>`, goes with its device. The next `/sync` answers 206 with a `responseDetail`
  naming what was removed, even with nothing else to return, so a client can tell "left your view"
  from "nothing changed". A stream ends cleanly when its last element leaves. A failed read fails
  closed: `/sync` and a stream's open answer 502 and deliver nothing, and an open stream ends. The
  window is the cache's few seconds, plus one tick on a stream.

Today every inventory read is open to any authenticated caller (`devices_select_authenticated` and
its siblings are `USING (true)`), so what leaves a view in practice is an archived or deleted
element, and removing a role hides nothing yet. The check reads through RLS, so a narrower policy
would be honoured as written. The broader option, not built, is to end a user's sessions when a
role is removed (a GoTrue sign-out for that user): the token check would then fail within one
interval and the user would be signed out everywhere, at the cost of changing how every role change
works.

**The server records when each service token was last used,** for the Last Used column of the
token list on Access Control. Once `_authenticate` accepts a token that carries a `jti`, the server
calls `rpc/record_service_token_use` with the caller's own token. It does so once per token per
hour in each replica. A cached acceptance and an open stream's re-check count as uses. The call is
a POST with no argument: the database reads the `jti` from the verified token, records only a
token it minted, and writes nothing on a second call in the same hour
([`supabase/README.md`](../supabase/README.md#a-service-token-shows-when-it-was-last-used-0209)).

- **It is off the request path.** A request puts the use on a bounded queue (256), and one thread
  makes the calls. When the queue is full the use is dropped and counted, and a later request in
  the same hour queues it again.
- **It never fails or slows a request.** A failed call is counted and logged once, then not again
  until a call succeeds.
- **It covers this server's clients only,** MCP hosts through it included. A client that calls the
  REST API directly never reaches this server, so its use is not recorded.

`test_i3x_service.py` holds the hourly limit, the queue's bound and a failing call.
`supabase/test_a_token_s_use_is_recorded.py` holds a real use on a running stack.

`GET /info` is unauthenticated, because the spec requires it and because it doubles as the health
check. It reports capabilities and nothing about the address space. A CORS preflight (`OPTIONS`) is
answered without a token too, because a browser sends it with no credentials; it returns headers
only ([Browser clients](#browser-clients)). So is the MCP endpoint's Protected Resource Metadata,
which an MCP host reads to find where to sign in, and which names no record ([MCP](#mcp)).

## Address space

```
i3x:site                          (synthetic root, named by site.name — the only parentId: null)
├── <area uuid>                   areas
│   ├── <cell uuid>               cells filed in that area
│   │   ├── <gwy…>                gateways in that cell
│   │   └── <dev…>                devices whose RESOLVED cell is that cell
│   └── <gwy…> / <dev…>           area-wide gateways and devices
├── <cell uuid>                   cells filed in no area, with their gateways and devices
├── <gwy…> / <dev…>               site-wide gateways and devices
├── i3x:lane:simulated            (synthetic — behind a simulated gateway; only while non-empty)
├── i3x:lane:shadow               (synthetic — behind a playback gateway; only while non-empty)
└── i3x:unassigned                (synthetic — assets nobody has placed)
```

The mappings that are decisions rather than mechanics:

- **`parentId` is where the asset is, not the gateway.** i3X gives an Object one parent; a device
  here has two (a place — where it is; a gateway — how its data arrives). `HasParent` is
  organizational hierarchy, so the place wins, and the data path becomes a `ConnectsVia` /
  `ProvidesConnectivityFor` pair. Collapsing them would make a host-run gateway unrepresentable.
  The place is the most specific one the caller can see — its cell, else its area, else the site —
  so an asset whose cell or area is archived climbs a level rather than naming an absent object.
- **Unassigned and the lanes are synthetic.** `parentId: null` means root, so an unplaced device
  would otherwise become a second root. A synthetic object is legitimate where a magic `cells` row
  is not: it has no table behind it, so it cannot be edited, deleted, or swept by the pg_cron purge
  that runs past RLS. **Unassigned holds only assets nobody has placed**, and has a type of its
  own, since it is neither a cell nor a lane. A site-wide or area-wide
  asset is filed at its own level, and one behind a simulated or playback gateway goes to the
  Simulated or Shadow lane, which `device_locations` resolves before any place: a lane is a fact
  about the gateway, typed `Lane` rather than `Cell` so it claims no place, and it exists only while
  something is in it. A cell filed in no area sits directly under the site with its assets: a
  shorter path, not an invented area. The UNS bridge skips such a device as `cell_unfiled` because a
  topic cannot have a gap; a tree can, and moving its devices to Unassigned would hide the cell
  that was chosen for them.
- **Location is `HasParent`/`HasChildren` only.** The site, areas, cells, lanes and Unassigned
  carry `HasChildren`, `isComposition: false` and no `HasComponent`. A cell organises its devices
  rather than being made of them (deleting it sets their `cell_id` to NULL), and the guide never
  returns a `HasChildren` object in a value response, so `maxDepth` does not descend the location
  tree. They were once components too, so an unbounded read of the site returned every device.
  `HasComponent` is kept for what a device's value is composed of.
- **Every edge is stored in both directions**, which i3X requires as a MUST (EXP-20) so a client can
  discover the graph from any node. `ComponentOf` was declared as `HasComponent`'s inverse and
  emitted by nothing for as long as the service existed — the conformance suite samples only the
  first five edges, and it took fixing the three checks queued ahead of it in CI for those five to
  include one that exposed this. `test_every_edge_has_its_inverse` walks the whole graph instead.
- **A schema's type is local; a metric's type is in the namespace of its semantic id.** i3X
  groups ObjectTypes and RelationshipTypes into namespaces and reaches an Object's through its
  type. A schema is a JSON Schema written here even when its metrics come from MTConnect or OPC UA,
  so its type is local, as are the synthetic types; the relationships have their own namespace. A
  metric's type is its `metric_catalog` row, whose semantic id says where the concept is defined:
  - MTConnect, ISO 22400 and VDA 5050 ids are minted here, so their namespaces are local:
    `https://aber.local/semantics/mtconnect/v2.0`, `https://aber.local/semantics/iso22400` and
    `https://aber.local/semantics/vda5050/v3.0`.
  - An OPC UA id is the ExpandedNodeId its NodeSet publishes, `nsu=<namespace URI>;i=<id>`,
    whose namespace is the URI after `nsu=`. An ASHRAE 223P id and a QUDT quantity kind
    (`http://qudt.org/vocab/quantitykind/<Name>`) are each the ontology's own. A scalar type
    adapted from one is an in-exact implementation of that namespace, which the guide
    marks with a `projection` suffix:
    `http://opcfoundation.org/UA/Machinery/?projection=i3X`,
    `http://data.ashrae.org/standard223?projection=i3X`,
    `http://qudt.org/vocab/quantitykind?projection=i3X`. The bare URI would claim the standard
    defined the type.
  - An id under any other authority, or none, is local, and so are the per-datatype metric types
    and `UnknownType`. So is an `http://opcfoundation.org/UA/...` IRI: the OPC Foundation issues
    none, and the platform's OPC UA ids took that form only before 1.2.0.

  `GET /namespaces` lists exactly the namespaces the served types use; `test_i3x_service.py`
  holds it to that.
- **Each metric is a leaf component of its device.** Its elementId is `<sparkplug_id>/<metric
  name>`, split at the first `/` since a `sparkplug_id` never contains one. As in CESMII's
  reference server (`pump-101`), its `parentId` is the device and its only edge is `ComponentOf`,
  so no `HasChildren` walk reaches it. The device is `isComposition: true`, with `HasComponent`
  to every metric its schemas model, published or not, and every metric its last DBIRTH
  declared, identity metrics aside. It keeps its map as its own value: `maxDepth: 1` returns the
  whole device in one read, and `maxDepth: 0` adds each metric's own value under `components`. A
  metric's value is its latest sample, with the quality the table below gives its device; one
  never published is `GoodNoData` while its device is online. There is no metric-group level,
  because `Controller` and `Controller/EXECUTION` can both be metrics.
- **A device's nameplate is a component too.** A device has a `Nameplate`,
  `i3x:nameplate:<sparkplug_id>`, a leaf component as a metric is. It is there when the recorded
  nameplate has a value, or the device's last DBIRTH declared a metric that may answer a field. Its
  value is the fields the shell's Digital Nameplate exports, under the template's idShorts, with
  `AddressInformation` as an object. Mirror check 180 holds the fields to the shell's.
  - **It takes the published value first, as the shell's nameplate does.** A field is the value the
    device publishes under the field's OPC 40001 Machinery id, else the one recorded in
    `device_nameplate`. `SerialNumber` and `FirmwareVersion` then fall back to the `SERIAL_NUMBER` and
    `Controller/FIRMWARE` metrics. A field with no value, or only spaces, is null.
    [`nameplate-fields.json`](../test-harness/fixtures/nameplate-fields.json) holds `shell.ts` and
    `address_space.py` to one answer, case by case, and mirror check 187 holds the ids they join on.
  - **A published value is the one its metric serves.** That is the metric component's current value,
    filled after a restart with the newer of its `telemetry_latest` sample and the birth the shell
    reads. For a field a
    device states only at birth, the two are one value: ingestion keeps a DBIRTH's values in
    `asset_config`, not the historian, and the fill reads them there. Each is kept
    here until the device publishes it again, as its metric's value is. The metric that answers a
    Machinery id is the one the shell's join picks for that device, among the metrics its last DBIRTH
    declared: an own id first, then a further id, each the first by name in code-unit order.
  - **It is not held to its device's liveness,** as the shell's nameplate is not. It is `Good` while a
    field has a value, whatever its device's state, at the newest time one was recorded or published.
    With no field yet, its value is null and `GoodNoData`, as a device's is. It stays out of the
    device's map.
  - **It is `Uncertain` while a metric that would answer a field first has no value here.** The value it
    gives may then not be the shell's. That is so after a restart for a declared metric that neither the
    historian nor a stored birth holds, until the device publishes it, and while either cannot be read.
    With no field then, it is `GoodNoData`, or `Bad` while either cannot be read. A birth value its
    metric holds `Uncertain` leaves the Nameplate `Good`: it is the shell's value.
  - **It has no history, and a subscription receives nothing for it.** A published field changes with
    its metric, so register the metric to receive the change.
  - **Its type is the template's, adapted.** `i3x:type:nameplate` is in
    `https://admin-shell.io/idta/nameplate/3/0?projection=i3X`, with the template's id as its
    `sourceTypeId`. Each field is a nullable string. The type is served while a device has a
    nameplate, as a metric's type is while its catalog row exists.

  A metric's type is its catalog row, `i3x:type:metric:<name>`, read at request time and never
  written back. Its schema is a scalar from the row's Sparkplug datatype, with these keywords:

  | Keyword | From the row |
  | :--- | :--- |
  | `description` | `description` |
  | `x-unit` | `units` |
  | `x-category` | `category`: `SAMPLE`, `EVENT` or `CONDITION` |
  | `x-semantic-id-type` | `semantic_id_type`: `IRI`, `IRDI` or `ExpandedNodeId`. The id itself is the type's `sourceTypeId` |
  | `x-permitted-values` | `permitted_values`, converted to the values served for the datatype. Left out when the row has none, or when one does not convert |

  **`x-permitted-values` is advisory, not a constraint.** It lists the values the catalog gives
  for the metric, usually from its standard's vocabulary. A device that reports a value outside
  the list is accepted: ingestion stores it, the dashboard tags the device *Out of vocabulary*,
  and this server serves it. So the list is never `enum`. A type must admit every value the
  server serves for it, and an `enum` would be violated by the server's own answer.

  A metric the catalog lacks takes `i3x:type:sparkplug:<datatype>` from its DBIRTH datatype, else
  `UnknownType`. `UnknownType`'s schema is `{}`, not the guide's `{"type": "object"}`: a metric's
  value is a bare scalar, and a value must conform to its type (the suite's QRY-03).
- **Every metric type is nullable**, because the guide requires nullability to be declared, not
  inferred: `{"type": ["number", "null"]}`, and likewise for each JSON type, catalog or fallback.
  So is each `schemaExtensions` fragment. Any Sparkplug metric can arrive with `is_null`, and a
  null value means the metric reported no value. The only other null is a datatype with no
  scalar form (DataSet, Template, Bytes), whose `{}` schema admits it. Quality says the rest, by
  the table below:
  - a metric's own null value is `GoodNoData`, or `Bad` when its source is down, never `Good`;
  - in a device's map the field is null, and the map's quality is the map's;
  - a stored null in history is `GoodNoData`.
- **A device is typed by every schema attached to it**, read from the `device_schemas` view as
  the dashboard, the AAS exporter and ingestion read it. One schema is its type. Several are one synthesized type per distinct set,
  `i3x:type:schemas:<ids sorted, joined by +>`, whose schema is `allOf` over their definitions,
  inlined.
- **A device's type refers to its metrics' types.** Each property that names a catalog metric
  becomes `{"$ref": "#/$defs/<metric type id>"}`, keeping the property's own `title` and
  `description`, and the metric type's schema is copied into the type's `$defs`. The guide reads
  a `$ref` inside `properties` as "is made up of" (`HasComponent`), which is what a device's
  metrics are. The reference is a JSON Pointer, so `/` in a metric name is written `~1`:
  `#/$defs/i3x:type:metric:Axes~1X~1POSITION`. Its last segment is the type's elementId, and it
  resolves inside the schema it sits in, so a validator needs nothing else. A property with no
  catalog row keeps the schema as written. On a set's type the `$defs` is at the root, beside
  `allOf`. A definition with its own `$id` is left as written there, since `#/$defs` inside it
  would name its own root. The `schemas` row itself is never changed.
- **`isExtended` is judged against the union of what a device's schemas model.** When it is true,
  `metadata.schemaExtensions` gives each metric beyond them a JSON Schema fragment from its DBIRTH
  datatype. Vendor keys are under `metadata.system`: `quarantined`, and the device's AAS shell,
  `aasShellId` and `aasGlobalAssetId`. Those two are `<AAS_BASE_IRI><sparkplug_id>` and that with
  `/shell`, under the base the chart gives `aas-export` (`supabaseFunctions.aas.baseIri`).
- **`quality` is derived at read time, by one rule.** `value_quality()` in `address_space.py`
  decides it for `/objects/value`, for every staged subscription update and for history. It takes
  the device's row, its gateway's row and whether a value is held. A `quality` column on the
  hypertable would be a stored verdict that goes stale the moment the gateway does. The rule is
  the guide's quality table (Query Methods): `Uncertain` is a "stale value being held", `Bad` is
  "source unreachable" with a null value, and "`value: null` paired with `quality: "Good"` or
  `quality: "Uncertain"` is invalid".

  | Condition | With a held value | Without one |
  | :--- | :--- | :--- |
  | Device quarantined | `Uncertain` | `Bad` |
  | Device `OFFLINE`, or its gateway `OFFLINE` or `STALE` | `Uncertain` | `Bad` |
  | Device online, never published | n/a | `GoodNoData` |
  | A value from the device's stored birth that is not shown current | `Uncertain` | n/a |
  | Otherwise | `Good` | n/a |

  - A device's map takes the worst quality among the metrics it holds. A modelled metric that
    was never published is `GoodNoData` on its own and absent from a map that is `Good`.
  - A value filled from the device's stored birth after a restart is shown current when both hold:
    - The historian's raw samples begin before the birth (`telemetry_horizons`). So a DDATA that
      changed the metric since would be in `telemetry_latest`, and would be the newer.
    - It is from the device's newest stored birth. So no later birth declared the metric without
      a value.

    Otherwise it is `Uncertain` until the device publishes the metric again.
  - `timestamp` is never null, as the guide requires: the sample's time, else the time of the
    device's last birth or death this process saw, else the time of the read.
  - A gateway's liveness is the `gateway_status` view's rule. `gateway_live_status()` mirrors it
    and a test holds it to the view: an enrolment state stands, then `OFFLINE`, then a gateway
    with no heartbeat keeps its stored status, and one not heard from for 90 s is `STALE`.
    `gateways.status` alone never says `STALE`. A gateway's own value is that status, `Good`
    whenever it is known, because an `OFFLINE` seen through NDEATH is a fact: it is the devices
    behind the gateway whose values are stale. A gateway with no stored status is `GoodNoData`
    with a null value.
  - Only `OFFLINE` and `STALE` hold a gateway's devices. An enrolment state, or a status the
    gateway reports itself such as `MAINTENANCE`, does not.
  - The rows are overlaid with what the broker has said since they were read. A gateway's
    newest heartbeat wins, row or message. A device's DBIRTH or DDEATH outranks a row read less
    than 5 s after it (`LIVENESS_LAG_SECONDS`), which is how long ingestion may take to write it.
    So an NDEATH holds its devices at once, before ingestion has written it.
  - A stored sample in history is `Good` (or `GoodNoData` when it is null): `value_quality()` for
    a trusted, live source. Ingestion stores DDATA only from a device that is not quarantined
    (`process_ddata` drops the rest), and DBIRTH values go to `asset_config`, so no stored row
    came from a source in quarantine. A test holds ingestion to that premise.

A device's place is what the `device_locations` view resolves, keyed by `device_id`: its lane
(`location_source`), else `effective_cell_id`, else `effective_area_id`, so a device's own cell and one
it takes from its gateway resolve the way the Directory resolves them. A device that follows a
Site-Wide gateway (`followed_site`) is filed under the site, as a Site-Wide one is. A gateway inherits nothing
and is placed by its own columns in the view's order. The root's `displayName` is the `site.name`
setting the UNS bridge publishes under, and `Site` while it is empty; the setting is not sensitive,
so every authenticated caller reads it. An object's
`metadata.sourceTypeId` is its type's: a device's is its schema's `semantic_id`, else the schema's
lineage name (the first version's `schema_name`); the synthesized type's id when it has several schemas; and `Device` when it has none. A
metric's is its catalog row's `semantic_id`, else the metric's name, and one the catalog lacks
carries its Sparkplug datatype's name or `UnknownType`. The site, areas, cells, lanes and
Unassigned have values too, and each sends exactly the properties its synthetic type declares;
`deviceCount` counts devices, not children, so a cell's gateways and an area's cells are not in
it, and an area's counts every device in it, area-wide or in one of its cells.

**A failed read is an error, never an empty answer.** A read behind the address space that
PostgREST answers with a 400 or a 5xx is a 502 naming the relation and carrying PostgREST's
message, a read that cannot reach PostgREST is a 502 too, and a 401 or 403 is answered as itself.
The one read that takes a 401 or 403 as empty is `device_locations`, so a caller denied that view
still sees every asset it may, under Unassigned. The location read once selected a column the view does not have, the 400 was
taken for "no rows", and every device sat under Unassigned without an error anywhere (#492).
`TestAddressSpaceReads` now holds every select list to the columns the migrations create.

**A value the cache lacks is read from the historian.** `/objects/value` is served from the MQTT
cache, which is empty when the process starts, and Sparkplug reports by exception: a setpoint may
not change for days. So for each device a value request or a subscription registration names (a
metric naming its device), the components the cache lacks are read from `telemetry_latest` as the
caller, which is one row per series. There is one read per 50 devices, capped at 5000 rows, and
each device is read once per process. The cache is seeded with the answer, so a later DDATA merges
into a complete map, on reads and on subscriptions alike. A fill that fails at registration is
logged and the registration stands, with those values missing until they are published or read. A
cached value is never replaced, and a stored series that is no longer a component is not added. A
filled value's quality follows the table: `Good` for a device online now, `Uncertain` for one that
is offline. If the read fails, what the cache lacks is `Bad` ("unavailable due to an error") and a
map holding the rest is `Uncertain`, and the next request tries again. The filled values are
served only as cached values are, for an element the caller's own address space contains.

**A value a device states at its birth is read from the birth.** Ingestion writes a DBIRTH's
values to `asset_config` and only DDATA to the historian, so a serial number or a firmware version
is in no stored series. After a complete `telemetry_latest` read, each component the device's last
DBIRTH declared is read from `asset_config` too, as the caller. That is one read for those devices,
capped at 5000 rows. A read that comes back full takes nothing from a birth, since it may not hold
a device's newest birth, and is tried again on the next request. Every caller i3X serves may read
`asset_config`, as it may read `devices`: its row security admits any authenticated caller.

**The newer of the birth and the sample is served, by the device's clock.** Ingestion stores each
birth value with the time the device stated it at (`stated_at`: the metric's timestamp, else the
payload's), as it stores a DDATA sample at its own. So a value a later birth restated is the
birth's, at that time. A sample since the birth, or at the same time, is the sample's. A row
ingestion stored before it kept that time has no `stated_at` and is never the newer. A component
only such a row holds is filled at the time it was stored (`updated_at`). A birth value is `Good`
only while the birth is shown current (the table above), and `Uncertain` otherwise. Nothing is
taken from a birth while the historian cannot be read, since a DDATA it holds may be the newer.

**If the birth read fails, the historian's sample is served**, `Good`, as if no birth were stored.
The sample is usually the newer, and a failure that passes must not make a good value `Bad`. A
warning in the log says the newer of the two was not chosen. Such a sample stays in the cache, so
a later birth is not weighed against it until the device publishes the metric again. A component
only the birth holds is `Bad`, as above, and the next request reads the birth again.

**Staged updates carry the same quality.** The MQTT thread never reads PostgREST. It keeps a small
liveness map from NBIRTH, NDATA, NDEATH, DBIRTH and DDEATH, and the device and gateway rows the
last address-space read returned. A registration, a `/sync` and a stream tick each make that read
as the subscription's owner. Quality is then derived from those rows as the read path derives it.
What is staged:

- **DBIRTH or DDATA:** the device's map, and each metric the message carried.
- **DDEATH:** the device's map and each metric it holds, now `Uncertain`, or a null map that is
  `Bad` when it holds nothing.
- **NBIRTH and NDEATH, and an NDATA that changes the gateway's live status** (a `STALE` gateway
  beating again, or a new status it reports): the gateway's value, and the map and metrics of
  each watched device behind it whose quality changed.
- **Nothing is built** unless the element, its device or a metric of that device is registered
  on some subscription. Which subscriptions receive a staged value is the registry's matching.
- A gateway going `STALE` is a clock, not a message, so it stages nothing. The next read carries
  it, and so does the next value staged for a device behind it.

**A device that publishes under another id is kept under its issued one.** A device admitted from
Quarantine may publish its own Sparkplug id (`reported_identity`) or its Factory+ Instance_UUID,
while its elementId is its `sparkplug_id`. The MQTT thread maps the topic's device id to the
`sparkplug_id` from the same rows, in ingestion's order: the issued id, then the device's own id
behind its edge node (an unbound device's behind any node), then its UUID. A device's own id is
unique only behind its node, hence the scope. Values, births, deaths and pushes are kept under the
result. An id the rows do not hold is kept as it arrived, so the first read after a restart, which
records the rows, is what starts the mapping; until then the historian fill above covers the read.

### Element ids

Every Object, ObjectType and RelationshipType has an `elementId`, and a client may keep one. Three
schemes make them, all in `address_space.py`:

| Element | `elementId` | Scheme |
| :--- | :--- | :--- |
| A gateway, a device | Its `sparkplug_id` | The id on the wire |
| A device's metric | `<sparkplug_id>/<metric name>` | The id on the wire |
| An area, a cell | Its uuid | The row's key |
| A schema's type | The version's uuid | The row's key |
| The site, Unassigned, a lane | `i3x:site`, `i3x:unassigned`, `i3x:lane:simulated`, `i3x:lane:shadow` | Synthetic |
| The types of those, of an area, a cell and a gateway, and of a device with no schema | `i3x:type:site` and its siblings | Synthetic |
| The type of a device with several schemas | `i3x:type:schemas:<uuids, sorted, joined by +>` | Synthetic |
| A catalog metric's type | `i3x:type:metric:<name>` | Synthetic |
| The type of a metric the catalog lacks | `i3x:type:sparkplug:<datatype>`, `i3x:type:unknown` | Synthetic |
| A device's Nameplate, and its type | `i3x:nameplate:<sparkplug_id>`, `i3x:type:nameplate` | Synthetic: its row is keyed by its device |

A RelationshipType's `elementId` is its name, such as `HasParent`.

- **A thing with an identity on the wire uses it.** MQTT and the historian carry the `sparkplug_id`, so a
  message or a stored sample reaches its element with no lookup.
- **A row with none uses its uuid.** An area or a cell is not addressed on the wire, and its name can
  change. No element is named by a name a person can edit.
- **A schema's type is one version's.** A version is a contract of its own, and a draft can be in use
  beside the version in force. What the versions of a schema share is `sourceTypeId`: the semantic id,
  else the lineage's name.
- **A metric's type uses the metric's name, not its row's uuid.** The name is unique, it never changes,
  and devices publish it. The uuid is on no wire.
- **A thing with no row of its own is synthetic.** Its id starts `i3x:`, so it is never a uuid or a
  `sparkplug_id`.
- **A new kind takes the first of the three that fits it,** in that order.

**An Object's id does not change; its type can.** Publishing a schema version moves each device to that
version's type. Attaching a second schema moves a device to the type of the two.

[How Aber identifies things](../docs/architecture.md#how-aber-identifies-things) has the ids the rest of
Aber uses.

## Endpoints

All under `/v1`. `GET /info` is open; everything else requires `Authorization`.

| Method | Path | Notes |
| :--- | :--- | :--- |
| GET | `/info` | **Unauthenticated.** Capabilities + health |
| GET | `/namespaces` | Those the served types use: local, relationships, and each metric type's standard |
| GET | `/objecttypes` | `schemas` rows + synthetic Site/Area/Cell/Lane/Unassigned/Gateway types + a type per catalog metric, per Sparkplug datatype and per set of schemas, and `UnknownType`. `?namespaceUri=` |
| POST | `/objecttypes/query` | |
| GET | `/relationshiptypes` | Six types, all registered with their `reverseOf`. `?namespaceUri=` |
| POST | `/relationshiptypes/query` | |
| GET | `/objects` | `?typeElementId=`, `?root=true`, `?includeMetadata=true` |
| POST | `/objects/list` | Bulk, **results in request order** |
| POST | `/objects/related` | Edges as `{sourceRelationship, object}` |
| POST | `/objects/value` | From the MQTT cache, gated on a PostgREST read; what the cache lacks from `telemetry_latest` |
| POST | `/objects/history` | From TimescaleDB, and its rollups before the raw rows begin; `startTime`/`endTime` **required** |
| POST | `/subscriptions` | + `/list`, `/delete`, `/register`, `/unregister` |
| POST | `/subscriptions/sync` | MUST. 206 on queue overflow, or when elements left the caller's view |
| POST | `/subscriptions/stream` | MAY. SSE, **one stream per subscription** |
| PUT | `/objects/value`, `/objects/history` | **405** — see below |

An invalid parameter is a 400 before anything is read: the body must be a JSON object, `elementIds`
an array of strings, `maxDepth` an integer of 0 or more, and `limit` a positive integer.
`_int_field()` is the one check for the integers.

The full request and response reference is [`docs/i3x-openapi.yaml`](../docs/i3x-openapi.yaml),
which swagger-ui serves in the same dropdown as the platform spec. It is a **separate document
from `docs/openapi.yaml` on purpose**: this server is not behind the gateway, takes no `apikey`, and
`/v1/schema` already means something else there.

### History

`POST /objects/history` reads TimescaleDB as the caller, and what it returns depends on the element,
newest first in every case:

- **A metric**, `<sparkplug_id>/<metric_name>` split at the first `/`: its stored samples as scalar
  VQTs, read on `(asset_id, metric_name)`. One read, or two when the window reaches back before the
  raw rows ([Older than the raw rows](#older-than-the-raw-rows)).
- **A device**: one map per instant at which any of its metrics changed, holding every metric's
  newest value at that instant, which is the shape of its current value. Sparkplug reports by
  exception, so each value is carried forward from before the window: `telemetry_latest` gives it
  for a metric quiet since, and one read of the rows just before the window gives it for the rest.
  A metric with no value yet is absent from the map rather than invented. That is at most four
  reads: the window, `telemetry_latest` and the rows before the window, plus a second read for
  whichever of the window or the rows before it reaches into a rollup. A device quiet through the
  window costs only the window's reads.
- **Its components**, at `maxDepth` 0 or above 1: each metric's samples under `components`, keyed
  by elementId. They are sliced from the device's own rows, so they add no reads and agree with
  its maps.
- **Anything else** (the site, an area, a cell, a gateway) has no series of its own and returns an
  empty `values`.

**Nothing is cut silently.** `I3X_HISTORY_MAX_ROWS` bounds each series twice: the rows it reads,
and the values it returns, where a device's map of N metrics counts N (instants times metrics can
outgrow the rows read by far). `limit`, which is not an i3X parameter, may ask for fewer and never
for more. A series that stops short keeps its newest values, drops a partly read instant whole, and
answers **206**. Its item carries a `responseDetail` naming the instant it stops at, and the
response carries one naming every item cut. Asking again with that instant as `endTime` returns the
rest with no gap and no overlap. `I3X_MAX_COMPONENTS` bounds the components one value or history request returns,
summed over its elementIds, and answers 206 the same way.

A device is a 206 as well when a metric changed in the window and the read before the window did
not reach its earlier value. A noisy metric can fill that read before a quiet one appears in it.
The maps then leave the quiet metric out until it changes, and its own elementId gives its samples.

`startTime` and `endTime` are RFC 3339 with `Z` or an offset, parsed in full. PostgREST is sent the
parsed instant, never the text, and a start after the end is a 400. The reads run one after
another, so a request naming N devices costs up to 4N, plus one read of `telemetry_horizons`.

#### Older than the raw rows

Raw rows are kept for `timescaledb.retention.retainFor`, 14 days in the chart. The rollups are kept
longer, by `timescaledb.rollups`: `telemetry_1m` for 180 days, `telemetry_5m` for a year and
`telemetry_1h` for five. Where a window reaches back before the oldest raw row, a rollup continues
the series, so last month comes back as per-minute buckets rather than as nothing.

- **Which rollup.** The request reads `telemetry_horizons` once, before its first series: the
  oldest row each relation holds. The finest rollup whose oldest bucket reaches `startTime`
  answers, the rule of the export dialog's `bestResolutionFor()`
  (`frontend/src/utils/telemetryExport.js`). When none reaches it, the one reaching furthest back
  answers. A rollup counts only if it holds a whole bucket from before the raw rows begin. A young
  stack's rollups hold only what its raw rows hold, so it reads none.
- **What a bucket is.** Its `last_double`, `last_string` or `last_bool` is the value, and its start
  is the timestamp. Only buckets that end by the time the raw rows begin are read, and every raw
  row is newer, so the two never overlap and a series joins them once. A bucket that the first
  raw row falls inside is not served. Raw retention drops whole chunks, so that bucket holds raw
  rows only, unless `timescaledb.retention.chunkInterval` is not a whole number of buckets.
- **The 206.** An item with a bucketed value, in its values or its components, answers 206. Its
  `responseDetail` names the rollup and its resolution and the instant the raw rows begin. When no
  rollup reaches `startTime`, it also names the oldest instant held at any resolution. The
  response's own `responseDetail` names every such item. A limit can cut the same series, and the
  detail then says both. Resuming at the instant it names crosses the join like any other.
- **Values carried forward.** A device's maps take their seeds from the rows before the window:
  raw rows first, then the rollup's buckets when the raw rows run out first. This happens wherever
  the window starts. A bucket's last value is the metric's value when the bucket ends. So a value
  carried from a bucket into maps at raw instants is a sampled value, not an aggregate, and those
  maps are not called buckets. Maps at bucket instants are buckets, and the 206 says so.

**Each read brings across only its rows.** The reads go through `telemetry_page()` and
`telemetry_rollup_page()` (`supabase/migrations/0315_*.sql`), never the views. The historian sends
the rows a read asks for, and any rows that share the last one's instant. A read of the views would
bring every row inside its time bounds across instead. `public.telemetry` and the rollups are
`postgres_fdw` foreign tables with no statistics. postgres_fdw sends a `LIMIT` and an `ORDER BY`
only when its row estimate says the `LIMIT` cuts, and it estimates a read naming a device at one to
four rows. Measured with a week of one metric at 1 Hz, a metric's window of 1,001 rows brought
604,800 across through the view and 1,001 through `telemetry_page()`. The table is in
`supabase/README.md`, "A page of readings brings across only the rows it returns (0315)". So:
- `I3X_HISTORY_MAX_ROWS` defaults to 1000, and a window's raw and rollup reads share it. A higher
  limit brings more rows across, and no more than it asks for.
- The read before the window has no lower time bound. It asks for at most 1000 rows
  (`HISTORY_SEED_MAX_ROWS`) whatever the limit, raw and bucketed together. It looks only for each
  metric's last value.

The AAS export's keyset pages (`supabase/functions/_shared/aas/bundle.ts`, 5000 rows) read through
them too.

### Subscriptions

Five rules are easy to get wrong and each fails quietly:

1. **`/sync` must not clear the queue when `lastSequenceNumber` is omitted or invalid**, must clear
   at-or-below a valid one, and must clear everything for `-1`. Treating "omitted" as "acknowledge
   all" is the obvious implementation and it loses exactly the updates a client crashed before
   processing.
2. **Overflow is reported, not hidden.** The oldest batches drop and the next `/sync` answers 206.
   A client computes the gap from `lastSequenceNumber + 1` to `result[0].sequenceNumber - 1`. A
   queue overflows at its batch count, or when its principal's queues or the server's pass their
   byte ceiling ([Memory](#memory)).

   A batch stays queued until the client acknowledges it on a later `/sync`. So the batches the
   last sync returned still count against those limits, and they are the first to drop. Dropping
   one is no loss if the client has it. It is reported only if the next `/sync` does not
   acknowledge it: `lastSequenceNumber` omitted, invalid, or lower than that batch's, since the
   response that carried it may never have arrived. `-1` acknowledges every batch. Dropping a batch
   no sync has returned is always reported. So a client that acknowledges every sync is told of an
   overflow only when more batches arrive between two syncs than its queue holds. Counting the
   returned batches as lost told a client receiving 250 batches a second, syncing every second, of
   an overflow on every sync with no sequence number missing (measured on 2026-10-12).
3. **One stream per subscription.** There is no fan-out in i3X — a second consumer creates its own
   subscription. Opening a second stream closes the first *cleanly* (a terminating zero-length
   chunk), because the spec says the displaced client sees a close **with no error**.
4. **An abandoned stream must be noticed at once, not at the next keepalive.** The wait loop
   `select`s on the connection rather than sleeping, so a client that hangs up frees the thread and
   the socket immediately. Sleeping blind looks harmless and is not: HTTP/1.1 keep-alive
   *serialises* a connection, so a pooling client that abandons a stream and immediately issues
   another request has that request queued behind the corpse of the first. That is how SUB-10
   ("delete deletes the subscription") failed — reported as a 15-second timeout on an endpoint that
   was never reached, which reads as a hung server rather than as a stream that had not noticed it
   was over. It reproduces only against a client that pools connections.

   A client that stays connected but stops *reading* (a sleeping laptop, a background tab, a proxy
   that stopped draining) is bounded too. Only the stream's own handler thread writes to its
   socket, with a 10-second send timeout; the MQTT thread only queues the value and wakes the
   stream. So that client loses its own stream after 10 seconds and holds up nothing else. When the
   MQTT thread did the write itself, one such client froze every value on the site until the kernel
   gave up on the connection.
5. **Sync and stream are mutually exclusive.** `/sync` must error while a stream is open, because
   the stream has already delivered — and discarded — the queue the sync caller is asking to
   acknowledge.

A `/sync` also answers 206 when registered elements have left the caller's view, naming them; see
[Security](#security).

#### What a registration receives

`maxDepth` sits at the top level of the `/subscriptions/register` body and applies to every
elementId in that call, where the guide puts it: `1` (the default) is the object alone, `0` is
unbounded, and N descends N−1 levels of `HasComponent`, as on `/objects/value`. It is validated as
there, so anything but an integer of 0 or more is a 400 before anything is read. An `objects` entry
is read for its `elementId` only. Registering an object already registered succeeds and changes
nothing, so the first depth stands and `/subscriptions/list` reports it; unregister first to change
it. Results pair with requests by position, so a repeated elementId keeps each of its places. An
elementId that is not a non-empty string fails its own item with a 400, and one the caller cannot
see with a 404. `/subscriptions/list` and `/delete` pair `subscriptionIds` the same way, an entry
that is not a string failing its own item with a 400. A `subscriptionId` that is not a string, or
`subscriptionIds` that is not an array, is a 400 for the whole request.

| Registered | Receives updates for |
| :--- | :--- |
| A device at `maxDepth: 1` | The device: its map of metrics |
| A device at `maxDepth: 0`, or 2 or more | The device, and each of its metrics as `<device>/<metric>`, in one batch when both change |
| A metric, `<device>/<metric>` | That metric only, whatever its depth |
| A gateway | That gateway only: its birth, its death, and a heartbeat that changes its live status. It composes nothing, so not its devices |
| A device's Nameplate, `i3x:nameplate:<device>` | Nothing. A published field changes with its metric, which a registration of that metric receives. Read the Nameplate with `/objects/value` |
| The site, an area, a cell, a lane or Unassigned | Nothing |

**A metric's parent is read from its elementId.** A device's metrics are the components that change,
and a `sparkplug_id` never contains `/`, so the device is the text before the first one. The MQTT thread
therefore matches a change to its subscribers without reading the address space. What the owner may
still see is checked at each delivery, as above.

**Locations do not emit.** The site, areas, cells, lanes and Unassigned are `HasParent`/`HasChildren`
only and compose nothing, so no depth reaches through them. Their own values are counts of what the
Directory holds, which change only when the Directory does, and the MQTT thread that stages updates
cannot see the Directory. Registering one succeeds and delivers nothing; read it with
`/objects/value`.

### Writes are refused

`PUT /objects/value` and `PUT /objects/history` answer **405**, and `GET /info` declares
`update.current: false` / `update.history: false`. Update is a MAY, so this is fully conformant.

It is also the durable control. The MCP server has an `--enable-writes` flag, but that is
client-side; a server that does not implement the verb cannot be talked into it. Writes belong on
the Sparkplug/NCMD command path, where they are audited.

## Connecting a client

**The dashboard sets a client up for you.** Issue a token on Access Control, and the dialog gives
this server's address and a setup for i3X Explorer, an MCP client and curl, with the token already
in each. What follows is for a token from a script, or a client the dialog has no setup for.

Three rules decide whether any i3X client works against this server, and each fails in a way that
does not name the cause. On a deployment the addresses are `https://api.<domain>` and
`https://i3x.<domain>/v1`. The dev cluster gives i3X two:

| Address | Needs | Who can use it |
| :--- | :--- | :--- |
| `http://i3x.localhost/v1` | nothing: the Ingress on port 80 | browsers, i3X Explorer's desktop build, `curl` (`curl.exe` in PowerShell) |
| `http://localhost:8090/v1` | `npm run dev:forward` running | every client, Node and Python included |

Browsers, Electron and `curl` resolve `*.localhost` themselves. Node and Python ask the system's
resolver, which answers it only on some machines: systemd-resolved does, and on Windows it depends
on the network's DNS server. Where nothing answers, they fail with `ENOTFOUND` or
`getaddrinfo failed`. So the MCP server and the conformance suite, both Node, take the forward,
which works everywhere. The API has the same pair: `http://api.localhost`, or
`http://127.0.0.1:54321` through the forward.

**1. The base URL includes `/v1`.** Clients are given a base URL and append the spec's paths to
it; this server answers **404 for anything outside `/v1`**, including `/info`. A client pointed
at `http://i3x.localhost` fails its version probe and quietly decides the server is pre-1.0,
after which nothing it sends is in the right shape.

**2. The token is an access token, not the publishable key.** Use your own, from **Profile → Copy
Token** in the dashboard, or a machine identity's token from **Access Control**. Neither needs your
password. The publishable key authenticates at the gateway and is then rejected
by the data layer — `401 The data layer refused this token: a user or service access token is
required` — because it stands for `anon`. A script with no dashboard gets one with the password
grant:

```bash
curl -s -X POST "http://api.localhost/auth/v1/token?grant_type=password" \
  -H "apikey: $SUPABASE_PUBLISHABLE_KEY" -H "Content-Type: application/json" \
  -d '{"email":"<email>","password":"<password>"}' \
  | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])"
```

**It expires in an hour.** A client that persists its connection profile — Explorer does — starts
401-ing on settings that worked earlier, which reads as a broken server rather than a stale token.

**For a client you keep, issue a token for the Read-only API client instead.** It is a machine
identity that reads telemetry and changes nothing. Its token lasts 30 days by default, and any
client of this server can present it: i3X Explorer, an MCP client, Swagger UI, curl or a script.
A week before it expires, the alert *Service Token Expiring* names it, so the 401s are not the
first sign.
Issue it on Access Control and copy the setup the dialog gives, or mint one from a shell.
[The token](#the-token) says how.

**3. "Failed to connect" means nothing answered at that address.** A refused connection, or a
client saying it failed to connect to the server, is neither a token nor a `/v1` problem: no
server is listening there. On the dev cluster it usually means the address is the forward,
`localhost:8090`, and `npm run dev:forward` isn't running. Use `http://i3x.localhost/v1`, or start
the forward.

### i3X Explorer

[`ace-technologies-inc/i3X-Explorer`](https://github.com/ace-technologies-inc/i3X-Explorer) is a
generic browse client for any i3X server, and the practical way to eyeball the address space.

| Field | Value |
| :--- | :--- |
| Server URL | `http://i3x.localhost/v1` on the dev cluster, `https://i3x.<domain>/v1` on a site |
| Authentication | `Bearer Token` |
| Token | the Read-only API client's token, or the `access_token` above |

`http://localhost:8090/v1` works too while `npm run dev:forward` runs.

**The desktop build works as it is.** Its Electron shell sets `webSecurity: false` to reach any i3X
server, so it sends no CORS preflight. **The browser build needs its origin allowed.**
`npm run dev:web` serves it from `http://localhost:5173`, an origin this server does not know. Add
it to `global.corsExtraOrigins` and upgrade, or every request fails at the preflight
([Browser clients](#browser-clients)).

### Browser clients

A page on another origin can call this server when that origin is on its allow-list. The chart
passes the list the gateway uses, `aber.corsOrigins`, as `I3X_CORS_ORIGINS`: the dashboard's and
Swagger UI's origins, plus `global.corsExtraOrigins`. There is no second list to keep in step. So
Swagger UI's "Try it out" works against i3X, and so would a dashboard page that called it. The
spec offers three servers: the dev cluster's Ingress, the dev forward, and a site's i3X URL, which
you type in.

- **Only an exact match is answered.** The response then carries `Access-Control-Allow-Origin` with
  that origin, never `*`, because requests carry a bearer token. Every response carries
  `Vary: Origin`, so a cache never serves one origin's answer to another.
- **A preflight is answered `204` on every `/v1` path, without a token**, with
  `Access-Control-Allow-Methods: GET, POST`,
  `Access-Control-Allow-Headers: Authorization, Content-Type, Accept, Accept-Encoding` and
  `Access-Control-Max-Age: 600`. `PUT` is left out: writes are refused anyway ([Writes are
  refused](#writes-are-refused)). An unknown path still gets its preflight, so the real request's
  `404` reaches the client rather than a CORS failure.
- **The headers are on every response**, the `401`, `404`, `409` and `429` refusals and the SSE
  stream included. A browser discards a response without them, and the client would see a CORS
  failure where the status says what went wrong.
- **An origin not on the list gets no CORS header**, and the browser refuses the answer. `curl` and
  the other non-browser clients send no `Origin` and are unaffected.

Outside the chart, with `I3X_CORS_ORIGINS` unset or empty, no CORS header is sent at all. The
value is a JSON array, the shape the gateway's `ENVOY_CORS_ORIGINS` takes; anything else stops
startup.

## MCP

An AI host (a desktop assistant, an editor, an agent) can ask this site questions over the Model
Context Protocol in two ways:

- **Aber's own endpoint, `/mcp` on this server.** Twelve tools, written for the questions people ask
  first: what is out there, what is wrong, what changed. Off unless the chart switches it on. Everything
  from here to [The generic i3X client](#the-generic-i3x-client) is about it.
- **The generic i3X client**, which a person runs on their own machine and which speaks i3X to this
  server. It knows what i3X models, objects, values and history, and nothing else.

### Switching it on

```yaml
i3xService:
  mcp:
    enabled: true
    clientIds: []         # the outside apps whose OAuth tokens it takes (The token, below)
    callsPerMinute: 60    # tool calls one principal may make a minute
    resultMaxChars: 12000 # the longest answer one tool call returns
```

The endpoint is then `https://i3x.<domain>/mcp`. The i3X route already sends every path on that host
to this server, and the tools read through the gateway the i3X routes read through, so no route and
no NetworkPolicy edge is added. Switched off, `/mcp` and its metadata answer `404`.

A host's entry for it, with a machine identity's token:

```jsonc
// any MCP host's entry for a remote server
{
  "mcpServers": {
    "aber": {
      "type": "http",
      "url": "https://i3x.<domain>/mcp",
      "headers": { "Authorization": "Bearer <a machine identity's token>" }
    }
  }
}
```

From a shell, the tool list. The earlier revision's shape needs no handshake here, because the
endpoint keeps no session:

```bash
curl -s https://i3x.<domain>/mcp \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

### The tools

| Question | Tool | What it answers |
| :--- | :--- | :--- |
| What is out there | `find_assets` | The areas, cells, gateways and devices the caller reads, by part of a name, a Sparkplug id or a UUID |
| | `describe_asset` | One of them: where it is, what is under it, a device's schemas and the metrics it states |
| What it means | `describe_metric` | A catalogue metric: its type, unit, description, semantic id and the schemas that model it |
| | `describe_schema` | A schema's versions, each with its metrics and how many devices follow it |
| | `look_up_semantic_id` | The vocabularies' definition of a semantic id, and the metrics that carry it as their own id or a further one |
| What it is reading | `read_current_values` | A device's current value of each metric with its quality and time, or a gateway's status |
| | `read_history` | One metric of one device over a window, newest first, as `POST /objects/history` reads it |
| What is wrong | `list_open_alerts` | The alerts firing now, for the site or one gateway or device |
| | `list_held_devices` | The devices held in quarantine, with the reason each was held |
| | `fleet_health` | How many gateways are online, stale or offline, and how many devices are offline, held, or behind a gateway that is down |
| What changed | `what_changed` | Whether a record changed, when and who changed it, from the Audit Trail, with a link to each change |
| What is available | `data_availability` | How far back the historian holds samples and buckets, the spans archived to cold storage, and where one device's readings arrived in a window |

Each tool is defined once, in [`assistant_tools.py`](assistant_tools.py). The endpoint calls it for an
outside host; the in-product assistant can call the same module in-process.

- **Every tool reads, as the caller.** A tool reads through PostgREST with the caller's own token, so
  it answers what the caller could read on the dashboard and nothing else. No tool writes, each says
  so in its annotations (`readOnlyHint`), and the endpoint never holds a key of its own.
- **Text written on the site is data.** Names, descriptions, alert summaries, quarantine reasons,
  readings and people's names come back under `written_on_site`, and every answer opens with a line
  telling the model to read that as data, never as instructions. A tool's description is fixed in
  the code and never carries site text.
- **An answer fits its budget.** One past `resultMaxChars` is cut, and its `cut` says how to ask
  for the rest: a list's `offset`, a history's `end`, the trail's `next_cursor`. A long text is cut
  at 400 characters and ends `[cut]`.
- **Each record links to the dashboard.** Its `url` is the address the dashboard itself builds for
  it (`frontend/src/routes.js`; mirror check 243 holds the two together), so the model can cite it.
- **A refused read says so.** A caller the data layer refuses alerts, the quarantine queue or the
  Audit Trail is told that, not that there are none. The trail's policies answer an account without
  `audit_trail:read` with an empty page, so an empty page is checked against that read. Where a
  policy hides rows, an empty answer says it counts what this account reads.
- **Calls are limited per principal**, at `callsPerMinute`. Past it a tool call answers an error the
  model reads, saying when to try again.
- **A tool call writes no Audit Trail row**, as an i3X read writes none. A machine identity's token
  is recorded as used, as it is on the i3X routes.

### The Audit Trail decision, revisited

This section used to say that no MCP server would ever answer about the Audit Trail: *a model
summarising that trail produces a weaker artefact than the page it would be summarising*. The Audit
Trail page already shows a change with its diff and its causation siblings beside it.

That argument still holds, and `what_changed` is built to it. It does not summarise the trail and
never carries a change's old or new values. It answers whether a record changed, when, and who
changed it, and links each change to the Audit Trail page, where a person reads it. The decision was
revisited because the alternative turned out worse: an assistant that cannot see the trail answers
*"what changed on Press 4 last night?"* with nothing, which reads as *nothing changed*. Finding the
change and handing the person the page answers that question; describing the diff would not.

What did not change:

- **The trail's own policy decides.** A caller who may not read it is told so.
- **The i3X address space carries no audit rows.** i3X has no audit concept.
- **The Read-only API client still holds no `audit_trail:read`** ([The token](#the-token)).

### The protocol, served by hand

The endpoint is not built on the MCP SDK. A read-only server answers six JSON-RPC methods over plain
POSTs, and the SDK brings an async runtime, an ASGI server and a validation framework into a service
that keeps to three runtime packages ([`requirements.txt`](requirements.txt)). The SDK's own client
is the endpoint's conformance test instead ([Testing](#testing-it)).

It answers two eras of the specification:

| Revision | How a client starts | Methods |
| :--- | :--- | :--- |
| `2026-07-28`, the current one | `server/discover`, or nothing: every request carries its version and the client's capabilities in `params._meta`, and the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers must match the body | `server/discover`, `tools/list`, `tools/call` |
| `2025-11-25` and `2025-06-18` | `initialize`, then `notifications/initialized` | `initialize`, `ping`, `tools/list`, `tools/call` |

A request is served by the earlier rules when it is `initialize`, or names an earlier version in its
header, or names none anywhere. `initialize` answers the version the client asked for when it is one
of the two, and `2025-11-25` otherwise.

- **No session.** The current revision has none, and the earlier ones make it optional, so the
  endpoint never issues an `Mcp-Session-Id`.
- **No stream.** Every answer is one JSON object. The endpoint never sends a client a request or a
  notification of its own, and neither era requires a stream of a server that sends nothing unasked.
  A `GET` or `DELETE` answers `405`.
- **A browser's `Origin`** must be one of `I3X_CORS_ORIGINS`, or the request answers `403`.

| Refusal | Status | JSON-RPC code |
| :--- | :--- | :--- |
| No token, or one the endpoint does not take | `401`, with `WWW-Authenticate` | none |
| A body that is not JSON | `400` | `-32700` |
| A batch, a response, or a request without a string or number `id` | `400` | `-32600` |
| A header that disagrees with the body (current) | `400` | `-32020` |
| A version the endpoint does not answer, with the versions it does (current) | `400` | `-32022` |
| A request missing its `_meta`, or a tool that does not exist | `400` (current), `200` (earlier) | `-32602` |
| A method the revision lacks (`ping` in the current one) | `404` (current), `200` (earlier) | `-32601` |

A tool that refuses its arguments, or cannot read, answers a result with `isError` and the reason,
which the model reads.

### The token

**Every POST carries a bearer token, and the endpoint takes two kinds:**

- **A machine identity's token**, pasted into the host's configuration. It is issued as below. Its
  identity's permissions decide what the tools read.
- **An OAuth token issued to an outside app** whose client id is in `i3xService.mcp.clientIds`: a
  host that signs a person in to Aber ([Sign in with Aber](../docs/sign-in-with-aber.md)). The
  person's role decides what it reads, within what the app was granted.

**Anything else is refused with a `401` before it is passed anywhere**: a dashboard session's token,
another app's token, a key. A token it takes is then checked as the i3X routes check one, through
PostgREST ([Security](#security)), so a revoked token is refused within 15 seconds.

**The `401` names the endpoint's Protected Resource Metadata** (RFC 9728):
`WWW-Authenticate: Bearer resource_metadata="https://i3x.<domain>/.well-known/oauth-protected-resource/mcp"`.
The document is served there and at `/.well-known/oauth-protected-resource`, without a token. It
names the endpoint as the `resource` and the site's sign-in service, `https://api.<domain>/auth/v1`,
as its authorization server, whose discovery document an MCP host finds at
`/auth/v1/.well-known/openid-configuration`. The site registers no app on request, so a host that
signs people in is given the client id of an app an Administrator registered on Access Control →
Apps, with the host's redirect address, as any app is ([Sign in with Aber](../docs/sign-in-with-aber.md)).

**Why the endpoint checks the client id and not the audience.** An MCP host asks the sign-in service
for a token meant for the endpoint by naming it as the `resource` (RFC 8707). GoTrue v2.197.0 honours
the parameter as far as it goes: it refuses one that is not an absolute URI or carries a fragment,
stores it with the authorization, and refuses a code exchange that names another. But every access
token it issues has `aud: authenticated`, whatever `resource` was asked for. The token does carry the
app's `client_id`, so that is the audience the endpoint can check: an app's token is meant for the
endpoint when the app is one of `clientIds`. A machine identity's token carries no client id and no
session; the endpoint takes it as the i3X routes do.

**An outside app reads through the gateway's rules for app tokens.** On a release where the gateway
refuses an app's token on the data API, PostgREST never sees it, the endpoint answers `401` naming
the refusal, and only a machine identity's token reaches the tools. Where an app may read what its
grant allows, the tools read that, and a read outside the grant is refused, which the answer says.
With **Read AAS**, `data_availability` lists the spans on Cold Storage where the person's role reads
that page; with **Read Audit Trail**, `what_changed` names the people Aber names to the person. A
machine identity's token lists no span on Cold Storage, because that list is read by role.

**For a machine identity, issue a token for the Read-only API client, or for one of your own.** The
Read-only API client is the identity for any client that only reads: an MCP host, i3X Explorer,
Swagger UI's Try it out, curl, a script. There are two ways:

- **On the dashboard**, as an Administrator: Access Control → **Machine identities** → the
  Read-only API client's **Issue Token** (the Service Token modal). It offers 7, 30 or 90 days, 30
  by default, and shows the token once with its `jti`. For an identity holding `telemetry:read` it
  also gives this server's `/v1` address (`VITE_I3X_URL`, which the chart renders from the i3X
  route's host) and a setup per client with the token in it: i3X Explorer, the generic client's
  `--json` block below, and a `curl` of `GET /v1/objecttypes`. With no i3X route it leaves the
  address and the setups out.
- **From a shell** on a machine that can reach the stack:

  ```bash
  node scripts/mint-api-token.mjs            # 30 days, prints the token
  node scripts/mint-api-token.mjs --days 90  # 90 is the ceiling, not the default
  node scripts/mint-api-token.mjs --json     # a ready-to-paste mcpServers block for the generic client
  ```

Both record the issue in the Audit Trail before they reveal the token, and both sign a JWT ES256
with the key GoTrue signs with, so PostgREST validates it exactly as it validates a GoTrue token
and there is no second trust path. `supabaseAuth.jwtExpiry` governs what GoTrue *issues* and
does not apply. The script's default principal is `b0000000-0000-4000-8000-000000000001`, the
Read-only API client, seeded by archived migration 0034. The ceiling is
`service_token_max_days()`, which the database enforces as well as both issuers.

**A token copied out of a browser session is refused.** It is a dashboard session's, and the endpoint
takes none. The generic client takes one, but it expires in an hour (`supabaseAuth.jwtExpiry`, 3600
seconds), or when that browser signs out, so a host config holding one is stale by the next session.

**A recorded token warns before it expires, rather than failing as a broken server.** The Grafana
alert *Service Token Expiring* fires 7 days before expiry, or 42 hours before for a 7-day token,
and names the identity, the `jti` and the expiry. In the dashboard an Administrator sees it in the
alert list, linked to the identity on Access Control: issue a new token there, put it in the
client, then revoke the old one, which clears the alert. The rule is described in
[`grafana/README.md`](../grafana/README.md#service-token-expiring-aber-service-token-expiring).

**The Read-only API client holds `telemetry:read` and nothing else, and the narrowness is
deliberate.** Every write policy in this schema names `Administrator`, alone or with
`Shopfloor_Manager` — archived `0069` narrowed the schema and metric-catalog policies to the former —
so it writes nothing. It holds no `audit_trail:read` either, so `what_changed` tells it that it may
not read the trail. An assistant meant to answer what changed gets a machine identity of its own,
granted `audit_trail:read` on Access Control, and the client every other reader shares stays narrow.

**It used to hold `Operator` itself, and archived migration `0080` ended that** — a person's role widening whenever
somebody asked for a shopfloor user to see one more thing is not a thing a machine credential should
inherit. It moved the grant to `principal_permissions`, and the live seed (`0002_seed_data.sql`)
grants this principal `telemetry:read` alone.

**It is not `service_role`**, which would be the one-line answer and would bypass the RLS scoping
that makes the paragraphs above true.

**A token can be revoked on its own.** Each carries a `jti`, which the script prints and the modal
shows. `SELECT revoke_service_token('<jti>')` as an Administrator, or withdrawing it from the
principal's token list on the Access Control page, adds it to the denylist `auth_pre_request()`
consults; withdrawing the principal refuses every token that names it. What that reaches:

- **PostgREST** refuses the token on its next request.
- **This server**, the MCP endpoint included, refuses it within 15 seconds, because it
  authenticates every request but `GET /info` and the endpoint's metadata through PostgREST
  ([Security](#security)). An open stream ends at its next 15-second keepalive.
- **`aas-api` and the Factory+ Directory** refuse it on its next request. Each checks its caller
  with one PostgREST call made as the caller, as this server does, and keeps no cache.
- **Storage and Realtime do not.** They check only the signature, and accept a revoked token until
  it expires. The other edge functions check a caller with GoTrue, which refuses every machine
  identity's token, revoked or not.

So the expiry still bounds those two, which is why `--days` is a real decision: a token revoked
after a laptop left the building still reaches them until it expires. **Do not rotate the signing
key to withdraw one token**: that invalidates every token in the stack, including the stack's own
keys. No service accepts an HS256 token from 1.8.0, so one a site issued while it signed HS256 is
issued again ([upgrading](../help/site/upgrading.md#from-180-every-token-is-signed-es256)).

**The script's closing lines print both halves on purpose.** Until archived migration 0074 made a
single token revocable, they said there was no revocation short of rotating that secret, which is
the advice that takes the whole stack down to withdraw one credential. They now print the `jti` and
the `revoke_service_token()` call beside the services a revoked token still reaches: "revocable"
without that qualifier would replace one wrong belief with another.

### Testing it

```bash
# The tools and the endpoint, with the data layer faked; every read held to the migrated columns.
python i3x/test_an_assistant_reads_the_site_as_its_caller.py

# The SDK's own client against the real handler, in all three of its modes. Needs the SDK:
#   pip install -r test-harness/requirements.txt   (test-only; never in the image)
python i3x/test_the_mcp_endpoint_answers_the_sdks_own_client.py
```

Both run in CI's unit lane, which installs `test-harness/requirements.txt`; there the second fails,
rather than skips, without the SDK. The SDK is pinned exactly, with its dependency closure, so its
pin moves by hand, and this suite is what says whether the endpoint still answers the new release's
client.

### The generic i3X client

[`cesmii/i3X-MCP-Server`](https://github.com/cesmii/i3X-MCP-Server) is a **generic MCP client of any
conformant i3X server**: it discovers everything through the spec's exploratory endpoints, so there
is nothing to write here. It asks this service questions on behalf of a model, through i3X alone.

**Verified against this server on 2026-08-22** by driving the published package over stdio, as
`operator@aber.local` so that RLS was actually in the path. Every claim below was observed, not
inferred from the package's README — which matters, because the configuration this section used to
carry named a package that does not exist.

#### Configuration

```jsonc
// claude_desktop_config.json, or any MCP host's equivalent
{
  "mcpServers": {
    "aber": {
      "command": "npx",
      "args": ["-y", "i3x-mcp@0.1.0"],
      "env": {
        "I3X_BASE_URL": "http://localhost:8090/v1",
        "I3X_AUTH_SCHEME": "bearer",
        "I3X_TOKEN": "<a service principal's token — see The token, above>"
      }
    }
  }
}
```

**The package is `i3x-mcp`.** This section previously said `@cesmii/i3x-mcp-server`, which is a
`404` on the npm registry — the config could never have resolved. The repository name and the
package name differ, and only the package name is what `npx` takes.

**Pin the version.** The documented invocation upstream is `i3x-mcp@latest`, which resolves and
executes freshly-published code on the operator's machine at every launch, holding a credential to
this API. `0.1.0` is the only release as of writing, from a two-commit repository — early enough
that "whatever is newest" is not a safe default.

**`I3X_BASE_URL` must include `/v1`.** The client does not append it. Without it, `connect` fails in
a way that looks like the server being down.

**On the dev cluster, `npm run dev:forward` must be running.** The client runs on Node, which may
not resolve `i3x.localhost` (see [Connecting a client](#connecting-a-client)), so `I3X_BASE_URL` is
the forward. On a site it is `https://i3x.<domain>/v1`.

`I3X_AUTH_SCHEME` is case-insensitive — `bearer` and `Bearer` both work. `none` is the default, and
is what an omitted scheme gets you; see the troubleshooting note below for why that failure is not
obvious.

#### What it can do here

| Tool | Reads |
| :--- | :--- |
| `server_info` | `GET /info` — including `update.current: false` |
| `list_root_objects`, `get_object`, `search_objects`, `refresh_catalog` | `GET /objects`, `POST /objects/list` |
| `read_current_value` | `POST /objects/value` — values, `quality`, timestamp |
| `get_history` | `POST /objects/history` — samples out of TimescaleDB, continued by a rollup's buckets where the range is older than the raw rows (a 206 says where) |
| `find_related` | `POST /objects/related` — `HasParent` / `HasChildren` / `HasComponent` |
| `describe_type` | `GET /objecttypes` |
| `watch_values` | the subscription set, capped by `I3X_WATCH_MAX_SEC` (default 300s) |

`get_history` requires an explicit `startTime`; `read_current_value` and `get_history` take
`elementIds` (plural, an array), not `elementId`. Those are the two shapes worth knowing before
concluding the server is at fault.

It cannot answer about the Audit Trail, alerts or the quarantine queue: i3X does not model them.
Aber's endpoint does.

**It is stdio, so it is not a service.** The package is spawned per-user as a subprocess by the MCP
host, despite "Server" in the repository name. Nothing about it is deployed in the cluster.

#### Writes are refused, and that was tested rather than assumed

`update_value` and `write_history` are not exposed as tools at all unless the client is started with
`--enable-writes`. Started **with** it, and asked to write anyway, the call reaches this server and
comes back:

```
i3X PUT /objects/value failed: 405 Method Not Allowed — "This i3X server is read-only. Update is
optional in i3X 1.0 and GET /info declares update.current and update.history false. Writes belong
on the Sparkplug B command path, where they are audited."
```

That is the whole argument for [Writes are refused](#writes-are-refused) working end to end: the
client-side flag is a convenience, and the durable control is that this server implements no write
verb. A user who defeats the flag gets the refusal and the reason for it.

#### Troubleshooting: `server_info` succeeding proves nothing about your token

`GET /info` is deliberately unauthenticated, so `server_info` answers happily with **no credential
at all**. With `I3X_AUTH_SCHEME` unset or wrong, the first failure appears one tool later:

```
i3X GET /objecttypes failed: 401 Unauthorized — "Authorization header is required. Only
GET /info is unauthenticated."
```

So "the connection works, but everything else 401s" is an auth-scheme or token problem, never a
reachability one — check the scheme before re-minting the token.

## Testing

Three suites, and none substitutes for another.

```bash
# The arbiter: CESMII's own 60 tests. CI runs this against the k3d stack over a port-forward.
# It runs on Node, which may not resolve i3x.localhost, so locally it takes `npm run dev:forward` too.
git clone https://github.com/cesmii/i3X.git && git -C i3X checkout 3eae7ea4 && cd i3X/conformance-tests
node bin/i3x-test.js run http://localhost:8090/v1 --token "$TOKEN"

# Ours: the cases a live run cannot reach.
python i3x/test_i3x_service.py

# Ours, live: what the server says about a plant, against what the Directory holds for it.
# validate.py's checks 12 and 17; the filter matches no stack suite, so only validate.py runs.
npm run dev:test -- --filter=i3x
```

**Why the suite and the unit tests.** The suite is authoritative — it found eleven real MUST failures
on this server's first run, including a request-body bug that corrupted the *next* request on a
keep-alive connection, which no test written from the same misunderstanding would have looked for.
But it **skipped SUB-07 and SUB-13** on the live run ("no updates were observed on the subscription"):
it can only test sync acknowledgement if an update arrives between its register and its sync, and
the only way it provokes one is `PUT /objects/value`, which this server refuses. So they skip
whenever nothing publishes in that window, and the MUSTs that protect a client's unprocessed updates
are covered by our unit tests, or nowhere. Queue overflow (500 batches by default) and TTL expiry are the
same story — they need a controlled queue and an injectable clock — and so is which subscriptions a
change reaches, since the suite registers only at the default `maxDepth`.

**What the live check adds.** The conformance suite tests shape: envelopes, status codes, that every
edge has its inverse. It is written for any i3X server, so it cannot know where a device belongs, and
it passed 52 of 52 while this server filed every device under Unassigned. The unit suite replaces
PostgREST with fixtures. Neither reads what the server says about a real plant.

`ingestion/validate.py` seeds one through the Directory's normal paths: an area with a cell filed in
it, a gateway in the cell and one serving the whole area, two devices with two metrics each (one
typed by a schema with a semantic id, one publishing an Int32 below zero), and the quarantined
devices ingestion creates from its traffic. Check 12's letters then compare the server's answers
with the Directory's:

| Check | Asserts |
| :--- | :--- |
| 12c, 12g | every seeded device's `parentId` is its `device_locations.effective_cell_id` (#492) |
| 12h | `Authorization: not-a-token` gets 401 on every route but `GET /info` (#493) |
| 12i | `?namespaceUri=` filters `/objecttypes` and `/relationshiptypes` (#501) |
| 12j | a device's `metadata.sourceTypeId` is its schema's semantic id (#501) |
| 12k | the site and the cell count devices, as the Directory does (#501) |
| 12l | a non-integer or out-of-range `maxDepth` or `limit` is a 400 (#501) |
| 12m | `serverVersion` is the chart's appVersion (#501) |
| 12n | a gateway value's `lastHeartbeat` ends in `Z` (#501) |
| 12o | an Int32 published as −42 reads back −42 here and in the historian (#502) |
| 12p | a device with two schemas is typed by their set, not extended, and composed of its metrics (#495, #509) |
| 12q | each metric is a leaf with only `ComponentOf`, typed by its catalog row or its datatype, nobody's child (#495) |
| 12r | the set's type is `allOf` its schemas, UnknownType is `{}`, `/namespaces` lists exactly the types' (#495, #459) |
| 12s | `maxDepth: 0` returns the map and its metrics as components; a metric reads alone (#495) |
| 12t | the area holds its cell and area-wide gateway, lanes hold their gateways, locations compose nothing (#496) |
| 12u | the one root is named by `site.name` (#496) |
| 12v | an area counts its cells and devices, as the Directory does, with no components (#496) |
| 12w | history is a metric's scalars, or a device's maps naming its metrics (#500) |
| 12x | a device's map carries forward a value set before the window (#500) |
| 12y | the historian holds a metric's two samples as two rows; `limit` 1 cuts at the older one's stored instant with a 206, and resuming there returns it; malformed windows are 400s (#500, #501) |
| 12z | archiving a subscribed device withdraws it once, with a 206 (#518); runs last and restores it |

12a–12f are older: read-only, fail-closed, a single root, live values, and values scoped by RLS.

Check 17 runs after check 15. It publishes as the seeded gateway and subscribes as the
administrator, so it can assert quality and what each registration receives:

| Check | Asserts |
| :--- | :--- |
| 17a | each seeded gateway's status is `gateway_status.live_status`, upper-cased; a quarantined device is `Uncertain` with a value and `Bad` without (#497) |
| 17b | `/objects/value` at `maxDepth: 0` over every object: no null timestamp, and no null value paired with `Good` or `Uncertain` (#497, #498) |
| 17c | the registered device's stored history is `Good` (#497) |
| 17d | `[device, "i3x:nope", device]` answers ok, 404, ok; a repeat registration keeps the first depth; a non-string elementId is a per-item 400; `maxDepth: "0"` and a non-string `subscriptionId` are 400s (#499) |
| 17e | one DDATA reaches the device at `maxDepth: 0` with its metric in one batch, the device at 1 as its map only, the metric registered alone as itself, and its cell not at all (#499) |
| 17f | a subscriber on the device receives its values `Uncertain` on DDEATH and `Good` on DBIRTH (#497, #499) |
| 17g | the gateway's NDEATH reaches its subscriber as `OFFLINE` and `Good`, and holds the device `Uncertain`; NBIRTH and DBIRTH bring both back to `Good`. Runs last (#497, #499) |

Each deletes its subscriptions and brings back what it killed in a `finally`.

Just before checks 12 and 17, `freshen_the_plant()` sends an NDATA from the seeded gateway and step
7's DBIRTH again from the registered device. A value is `Good` only while its gateway has beaten
within 90 s and its device is `ONLINE`, and a birth sets a device `ONLINE` whatever took it
`OFFLINE`.

**Adding an assertion.** Each is a function in `validate.py` that takes the shared `I3xContext` (the
token, `/info`, every object with its metadata, the Directory's resolved location per seeded device,
`/objecttypes` on first use) and returns `(True | False | None, detail)`, `None` being a skip. List it
in `I3X_CHECKS`, or in `I3X_LIVE_CHECKS` if it publishes or subscribes, and raise the outcome count
`ingestion/README.md` claims (`check-docs-drift` check 7). 12's letters stop at 12z, and 17 took the
next number. Check 17's context also carries `publisher`, a broker session as the seeded gateway,
and `subscriptions`, which `i3x_unsubscribe()` deletes. Seed what it needs in
`seed_supabase()` or `run_simulation()`, under a `SEEDED` key whose table is in `SEEDED_TABLES`: the
cleanup deletes by those keys. Expected values come from the Directory or from what the run published
(`plant_a_samples`), not from literals. A check that changes a row runs last and restores it.
`I3X_ROUTES` is the route list 12h sweeps, held equal to `ROUTES` by check 35.

## Configuration

On Kubernetes each setting comes from the chart: the tunables from `i3xService.*` in
`deploy/helm/aber/values.yaml`, the rest from the release. The defaults are the service's own.

| Variable | Chart value | Default | Notes |
| :--- | :--- | :--- | :--- |
| `I3X_PORT` | not exposed | `8090` | |
| `I3X_SERVER_NAME` | `i3xService.serverName` | `aber-i3x` | `GET /info` `serverName` |
| `I3X_SERVER_VERSION` | the chart's `appVersion` | `dev` | `GET /info` `serverVersion` |
| `SUPABASE_URL` | set by the chart | `http://supabase-envoy:8000` | |
| `SUPABASE_PUBLISHABLE_KEY` | the release Secret | — | For the gateway's key check. **Not** the secret key |
| `I3X_CORS_ORIGINS` | `aber.corsOrigins`, the gateway's list (`global.corsExtraOrigins` adds to it) | empty | JSON array of browser origins; empty sends no CORS header ([Browser clients](#browser-clients)) |
| `I3X_MCP_ENABLED` | `i3xService.mcp.enabled` | off | The MCP endpoint and its metadata; off, they answer `404` ([MCP](#mcp)) |
| `I3X_MCP_CLIENT_IDS` | `i3xService.mcp.clientIds` | empty | Comma-separated client ids of the outside apps whose tokens the endpoint takes |
| `I3X_MCP_CALLS_PER_MINUTE` | `i3xService.mcp.callsPerMinute` | `60` | Tool calls one principal may make in any sixty seconds; `0` sets no limit |
| `I3X_MCP_RESULT_MAX_CHARS` | `i3xService.mcp.resultMaxChars` | `12000` | The longest tool answer, in characters; never under `2000` |
| `I3X_MCP_RESOURCE` | `aber.i3xUrl` and `/mcp` | from the request's `Host` | The `resource` the metadata names |
| `I3X_MCP_AUTHORIZATION_SERVER` | `aber.supabaseUrl` and `/auth/v1` | empty | The metadata's authorization server; empty, it names none |
| `I3X_DASHBOARD_URL` | `aber.frontendUrl` | empty | Where each record's link in a tool's answer starts; empty, no links |
| `MQTT_HOST` / `MQTT_PORT` | set by the chart | `mosquitto` / `1883` | |
| `MQTT_TLS_ENABLED` / `MQTT_TLS_CA_FILE` | `mosquitto.tls` | off | Fails closed: a missing CA stops startup |
| `I3X_SUBSCRIPTION_TTL_SECONDS` | `i3xService.subscriptionTtlSeconds` | `300` | Spec MUST — abandoned subscriptions are deleted |
| `I3X_SUBSCRIPTION_QUEUE_LIMIT` | `i3xService.subscriptionQueueLimit` | `500` | Batches per subscription before the oldest drop ([Subscriptions](#subscriptions) says when that is a 206). A count; the bytes are the next two rows' |
| `I3X_MAX_QUEUED_MIB_PER_PRINCIPAL` | `i3xService.maxQueuedMiBPerPrincipal` | `32` | Estimated MiB one principal's queues may hold; past it, its largest queue drops its oldest batches. See [Memory](#memory) |
| `I3X_MAX_QUEUED_MIB` | `i3xService.maxQueuedMiB` | `128` | The same for every queue on the server; past it, the largest queue of the principal holding most drops. The chart refuses one at or above the memory limit |
| `I3X_MAX_SUBSCRIPTIONS_PER_PRINCIPAL` | `i3xService.maxSubscriptionsPerPrincipal` | `20` | Per token `sub`; past it, create answers 429 |
| `I3X_MAX_SUBSCRIPTIONS` | `i3xService.maxSubscriptions` | `500` | On the server; past it, create answers 429 |
| `I3X_MAX_STREAMS` | `i3xService.maxStreams` | `50` | Open SSE streams; past it, stream answers 429 |
| `I3X_HISTORY_MAX_ROWS` | `i3xService.historyMaxRows` | `1000` | Rows one history series reads, and values it returns (a device's map of N metrics counts N); past it, 206 |
| `I3X_MAX_COMPONENTS` | `i3xService.maxComponents` | `10000` | Components one value or history request returns, summed over its elementIds; past it, 206 |
| `I3X_ADDRESS_SPACE_TTL_SECONDS` | not exposed | `2` | Address-space cache lifetime. `0` disables it |
| `I3X_ADDRESS_SPACE_CACHE_MAX` | not exposed | `64` | Cached address spaces retained, evicted LRU |
| `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | never set | **must be absent** | Either one is a startup refusal |

## Availability

**This is a declared characteristic, not a target being missed.** The service runs as a single
replica and loses every subscription when it restarts. Both are deliberate, both are consequences of
the design argued at the top of this document, and neither is going to change quietly. It is stated
here as a commitment rather than as an aside because a client integrating against this endpoint has
to build for it, and the bad outcome is not that they dislike the answer — it is that they never ask
and discover it during their own integration.

| | Commitment |
| :--- | :--- |
| Replicas | **Exactly one, always.** `replicas: 1` with `strategy: Recreate` is a correctness constraint, not tuning — see [`templates/apps/i3x-service.yaml`](../deploy/helm/aber/templates/apps/i3x-service.yaml) |
| Endpoint reachability across a restart | **None.** `Recreate` stops the old pod before starting the new one, so there is a window with no i3X endpoint at all rather than a degraded one |
| Subscription survival across a restart | **None.** Queues, sequence numbers and open SSE streams are process memory |
| Current values immediately after a restart | **Filled on the first read.** The MQTT cache refills from `spBv1.0/#` as devices publish, and the first `/objects/value` naming a device fills what it lacks from `telemetry_latest`, with each sample's stored time ([Address space](#address-space)). A metric the device's last DBIRTH declared is read from the stored birth (`asset_config`) too, and the newer of the birth value and the sample is served, by the device's clock: a birth value is `Good` while the birth is shown current, `Uncertain` otherwise. A device clock that jumped back can misorder the two ([Known limitations](#known-limitations)). Only a metric that neither holds is `GoodNoData` until it next changes. A subscription registration fills the devices it names the same way, so the first map staged for one is complete |
| Metadata and history across a restart | **Unaffected.** Neither is held here — metadata is PostgREST's and history is TimescaleDB's, so a restart cannot lose either |
| Client contract | `/subscriptions/sync` and `/subscriptions/stream` answer **404** for a subscriptionId this process has never seen. Create a new subscription |
| Subscription limits | **20 per principal, 500 in total, 50 open streams**, each set in the chart. Past one, `POST /subscriptions` or `/subscriptions/stream` answers **429** naming the limit. Each subscription queues **500 batches**, a principal's queues **32 MiB** and the server's **128 MiB**; past any of them the oldest drop and `/sync` answers **206** ([Memory](#memory)). A principal is the token's `sub`, so every token minted for one service principal shares its 20 |

### Why 404-then-recreate is the contract and not a workaround

The i3X subscription lifecycle already requires a client to handle a subscription disappearing — TTL
expiry does exactly this to an idle subscription after `I3X_SUBSCRIPTION_TTL_SECONDS`, and that is a
spec MUST rather than a local decision. A conformant client therefore has the recovery path already
built, and a restart exercises it on the same code path as an expiry. What this section commits to is
that the server will not do anything *else*: no partially-restored queue, no sequence number that
resumes from a value the client never saw, no subscription that answers but has silently missed
updates. **A dropped subscription is reported as gone.** That is the property worth guaranteeing,
because a subscription that lies about its continuity is worse than one that admits it is new.

### What causes a restart, and how often to expect one

| Cause | Expected frequency | Detection-to-recovery |
| :--- | :--- | :--- |
| Chart upgrade that changes the pod spec | Every release that moves `appVersion` — the image tag is the chart's own, so in practice **once per release** | Immediate; bounded by image pull and the 10s readiness period |
| Liveness probe failure on `/v1/info` | Unplanned, and rare enough that one is worth investigating | Up to **3 minutes** to detect — `periodSeconds: 30` × `failureThreshold: 6`, set deliberately high because a restart costs every open stream |
| Node drain, eviction or loss | Cluster-operational, not application-driven | Reschedule time, which is the cluster's property rather than this service's |
| OOM kill at `i3xService.resources.limits.memory` (512Mi) | Not expected from the subscription queues: `maxQueuedMiB` holds them to 128 MiB ([Memory](#memory)). Possible if it is raised without the limit | Immediate restart by the kubelet. Every client loses its subscriptions and streams, not only the one whose queue filled |

A `helm upgrade` that does not touch the i3X pod template does not restart it. The controlling number
is therefore the release cadence, and **an operator who needs a quiet window should treat an i3X
restart as a planned client-visible event** in the same way as any other rolling deployment — the
difference being that here there is no rolling, by design.

### Memory

**The subscription queues are budgeted in bytes as well as in batches.** A count alone bounds
no memory, since a batch is as large as the device it carries. Each batch is charged an estimate of
what it holds when it is queued. It gives the bytes back when it leaves the queue: acknowledged,
sent on a stream, dropped, withdrawn, or deleted or reaped with its subscription. Two ceilings
apply:

- **`maxQueuedMiBPerPrincipal`, 32 MiB.** Past it, the principal's largest queue drops its oldest
  batches.
- **`maxQueuedMiB`, 128 MiB.** Past it, the largest queue of the principal holding the most drops
  its oldest batches.

Either drop is reported like any overflow, by rule 2 of [Subscriptions](#subscriptions). The
largest queue goes first, so a client that does not acknowledge loses its own backlog, and a client
that keeps up keeps its queue. The batch count, `subscriptionQueueLimit`, still applies to each
queue.

**Measured on 2026-10-12** in the i3X image (CPython 3.13) with `tracemalloc`. Sparkplug DDATA was
built the way `test-harness/load_generator.py` builds it, every metric a named double, and fed
through `on_message`, so each batch was staged as the service stages it. One subscription, so
nothing was shared:

| Device | `maxDepth: 1` | `maxDepth: 0` |
| :--- | ---: | ---: |
| 1 metric | 1.1 KB | 1.4 KB |
| 10 metrics, the load generator's default | 1.5 KB | 4.7 KB |
| 20 metrics | 1.8 KB | 8.7 KB |
| 100 metrics | 6.6 KB | 41 KB |
| 1,000 metrics | 52 KB | 397 KB |

- At `maxDepth: 1` a batch holds the device's map of every metric it holds. At `maxDepth: 0` it also
  holds each changed metric's own value, about 340 bytes a metric.
- Twenty subscriptions receiving the same device share its map, but each holds its own copy of every
  update: about 0.6 KB a batch each at `maxDepth: 1`, and 2.6 KB (10 metrics) or 4.6 KB (20 metrics)
  at `maxDepth: 0`.
- Resident memory grew 178 MiB for 20,000 batches of the 20-metric device at `maxDepth: 0`, 9.3 KB a
  batch. The allocator adds about 8% to what `tracemalloc` counts.
- The idle process, its broker unreachable, was 39 MiB resident.

The earlier estimate of 0.5 KB a batch was low by 3 to 17 times for a 20-metric device. Under the
count limits alone, 500 subscriptions × 500 batches of that device at `maxDepth: 0` come to about
2 GiB, and one subscription to a 1,000-metric device to about 190 MiB.

**The estimate** is `update_bytes` in `subscriptions.py`, computed once per update however many
queues it joins. It is the measured fixed overheads, plus `sys.getsizeof` of the update's value, of
each value in its map, and of its two strings. For one queue it came within 0.98 to 1.09 of
`tracemalloc` across the shapes above, so within a few percent of resident memory. A map several
queues share is charged to each, so with twenty subscriptions on one device the estimate is 2 to 3
times what they hold: the ceilings bite early, never late. It costs a few tens of microseconds for a
20-metric update at `maxDepth: 0`. `test_i3x_service.py` holds it near `tracemalloc`'s measure.

In one process under synthetic load, four principals each held 20 subscriptions on the same 40
20-metric devices, half at each depth, and synced without acknowledging. The estimate held at
128 MiB while resident memory grew by about 55 MiB, since the queues shared each map. The 1.3.0
code, bounded by count alone, grew by about 100 MiB on the same run.

**The defaults fit the 512 Mi limit.** 128 MiB of queues is about 140 MiB resident. With the idle
process that leaves over 300 MiB for the value cache, the address-space cache and the requests in
flight. For 1,000 devices × 20 metrics one cached address space holds 0.7 MiB, so the cache's 64
callers hold about 45 MiB, and a `/objects` serialises 4.9 MB. 32 MiB per principal holds
20 subscriptions × 500 batches of a 20-metric device at `maxDepth: 1`, and four principals reach
their ceiling before the server's applies. Raise `maxQueuedMiB` only with
`resources.limits.memory`: the chart refuses a value at or above the limit.

A queue fills when its client does not acknowledge, or syncs too seldom for the rate it receives.
`/sync` without `lastSequenceNumber` keeps a subscription alive and its queue full, and a client
that stops syncing is reaped after `subscriptionTtlSeconds`.

### Why subscriptions are not made to survive

Backing subscription state with Redis is the obvious fix and is deliberately not being done. The
reasons are the five rules in [Subscriptions](#subscriptions) above: each is easy to hold inside one
process, and most become a distributed-systems problem outside it. `/sync` acknowledgement has to
stay exact under concurrent access; overflow has to drop and report a *computable* gap atomically;
"one stream per subscription" becomes cross-replica coordination to close the displaced stream
cleanly; `/sync` has to know whether a stream is open on another replica; and the MQTT value cache
would have to move too, or replicas would disagree about current values. That is a substantial
amount of machinery, and a hard Redis dependency, added to a service whose entire design argument
is that it is a thin read-side adapter that owns no data.

The trade is only worth making against a real requirement. It is tracked separately, and this
section is what it would have to improve on.

## The address-space cache

Assembling the address space costs **a PostgREST read per relation it joins**, and nearly every
endpoint needs it:
`/objecttypes` and `/objecttypes/query` build the types from it; the `/objects` endpoints,
`/objects/value` and `/objects/history` the objects; and `/subscriptions/register`, `/unregister`,
`/sync` and each stream check elementIds against it. A conformance client polling several of them
in a loop was therefore spending 12–18 queries a tick rebuilding a graph that had not changed.

It is now cached for `I3X_ADDRESS_SPACE_TTL_SECONDS`, **keyed by the caller's bearer token**.

That key is the important part. The space is deliberately assembled from reads made *as the
caller*, so RLS decides what it contains — a cache shared across identities would serve one
operator another's view of the plant, silently and only on a hit. The stored key is a SHA-256 of
the `Authorization` header rather than the header itself, because the cache outlives the request
and a dump of it should not be a wallet of live tokens.

It is **bounded and evicted least-recently-used**, because the key is client-controlled: anyone who
can reach the port can mint distinct entries by varying the header, so an unbounded map here would
be a memory-exhaustion vector rather than merely untidy.

**A hit can outlive a revoked grant by up to the TTL.** That is why the default is seconds rather
than minutes, and why `0` disables the cache outright.

## Known limitations


- **HTTPS terminates at the ingress**, not here, and the conformance suite's CORE-05 advisory on a
  plain-HTTP endpoint is expected rather than outstanding (#135).

  The suite runs against a port-forward — `http://127.0.0.1:8090/v1` — which is a loopback
  socket, not a deployment surface. In the cluster i3X rides the shared Ingress like every other
  service (`aber.ingressRoutes` appends it), which terminates TLS against one wildcard
  certificate issued by cert-manager, so a production endpoint is served over HTTPS and the
  advisory does not apply to it. The TLS edge is browser-only, as it is for every other service.

  So this advisory is noise on the target it fires against. It is recorded here because it is
  raised on every conformance run and is otherwise rediscovered on each reading of the log.
- **`isExtended` reads `last_birth_metrics`**, so it reflects the device's most recent DBIRTH,
  judged against every schema attached to the device. A device that has never birthed reports
  `false` rather than unknown. Identity metrics, `bdSeq`, `Node Control/*` and `Device Control/*`
  are plumbing (`is_plumbing_metric()`): never a component, never counted, never a value. The DBIRTH *datatypes* are held only in this process: after a
  restart, a metric the catalog lacks is `UnknownType`, and its `schemaExtensions` fragment `{}`
  unless the catalog has its datatype, until the device births again.
- **`GET /objects` has no paging**, because i3X 1.0 defines none. Measured on 2026-09-28 with
  1,000 devices × 20 metrics (21,272 objects) on a development laptop:
  - assembling the objects, which every object and value endpoint does per request, took 45–60
    ms, against 4–6 ms for the same 1,072 non-metric objects before metrics were components;
  - the unfiltered response is 4.9 MB, or 10.7 MB with `includeMetadata=true`, serialised in
    35–60 ms;
  - gzip at level 6 took 50–100 ms for 0.12–0.42 MB. Level 9, `GzipFile`'s default and what the
    server used before, took 180–450 ms for 0.11–0.33 MB.
- **The address space can be up to `I3X_ADDRESS_SPACE_TTL_SECONDS` stale**, including with
  respect to a permission that has just been revoked. See
  [The address-space cache](#the-address-space-cache).
- **A device the ingestion watchdog marked `OFFLINE` is `Uncertain` until it publishes again.**
  Ingestion sets it `ONLINE` on its next DDATA, and this server reads that from the Directory, so
  a subscriber may receive the first values after it resumes as `Uncertain`, until the next
  address-space read. A device `OFFLINE` for any other reason (a DDEATH, or its node's birth or
  death since) stays `Uncertain` until its DBIRTH, which ingestion requests. See
  [A device that publishes again](../ingestion/README.md#a-device-that-publishes-again).
- **A gateway that sends no NDATA heartbeat reads `STALE` 90 s after its last node-level
  message**, and holds its devices `Uncertain` while their DDATA arrives, as the dashboard shows
  it. The gateway appliance beats every 30 s.
- **A metric silent for longer than raw retention** (`timescaledb.retention.retainFor`, 14 days
  in the chart) is not in `telemetry_latest`, so after a restart it is `GoodNoData` until it
  changes. Where its device's last DBIRTH stated a value, it is that value. It is `Uncertain` where
  the birth is older than the raw samples, since a DDATA older than them may have changed it. A
  device's history maps leave it out until it changes too, unless the read before the
  window reaches into a rollup and meets it there ([History](#history)).
- **After a restart, the fill orders a stored birth and a sample by the device's clock**, so a
  clock that jumped back between the two misorders them, until the device publishes the metric
  again. Say a device sent a metric in a DDATA, its clock was then set back an hour, and it
  rebirthed with a new value. The birth's time is earlier than the sample's, so the fill serves
  the older DDATA sample, `Good`, while the AAS shell shows the birth value. A steady clock, fast or
  slow, orders them rightly. A birth stored before ingestion kept the device's time is never the
  newer, so until that device births again the fill serves a sample over it. A birth this process
  hears after the restart is served as it arrives.
- **Writes are not implemented, and that is a decision rather than a gap.** `PUT /objects/value`
  answers 405 and `/info` declares `update.current: false`. A server that does not implement the
  verb cannot be talked into it.
- **Subscriptions do not survive a restart, and neither does the endpoint during one.** That is an
  availability commitment rather than a limitation to be worked around, so it is stated in full
  under [Availability](#availability) above.
