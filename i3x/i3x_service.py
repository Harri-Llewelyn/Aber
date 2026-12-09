"""
i3X 1.0 server for Aber, the shopfloor data platform.

A read-side adapter owning no data: metadata comes from PostgREST, current values from the MQTT
broker. It is a long-lived service rather than an edge function because i3X requires the server to
accumulate value changes between client polls, and those values can only come from a held
subscription to `spBv1.0/#`.

THE SECURITY MODEL IS THE MOST IMPORTANT THING IN THIS FILE.

  NO SERVICE-ROLE KEY. `main()` refuses to start if one is in its environment, and `ingestion.py`
  is deliberately not imported because it constructs a service-role client at import time whenever
  the key is set. Every metadata read carries the CALLER's bearer token, so RLS decides what the
  address space contains.

  EVERY REQUEST BUT `GET /info` IS AUTHENTICATED BEFORE DISPATCH by one PostgREST call made as the
  caller (`_authenticate`), so revocation and expiry reach the subscription endpoints too, and each
  subscription belongs to the token's `sub`. A CORS preflight (`OPTIONS`) is answered without
  one, since a browser sends it with no credentials; it returns no data.

  THE MQTT VALUE CACHE HAS NO RLS, and that is the trap this file closes. It is a dict keyed by
  sparkplug_id, so serving from it directly would hand any authenticated caller live values for
  every device on the site. A value request therefore resolves its elementIds through PostgREST AS
  THE CALLER first and serves only the ids that came back; anything else reports as not found.

  `GET /info` is unauthenticated because the spec says it MUST be, and it doubles as the health
  check. It reports capabilities and nothing about the address space.

  CORS: an allow-listed Origin is echoed on every response, errors and the stream included, and
  never `*`, because requests carry a bearer token (README.md -> "Browser clients").

WRITES ARE NOT IMPLEMENTED. `PUT /objects/value` and `PUT /objects/history` answer 405 and `GET
/info` declares `update.current: false` / `update.history: false`. Update is a MAY, so this is
fully conformant, and a server that does not implement the verb cannot be talked into it by a
client-side flag.

Related: README.md -> "Why this is an adapter, not a feature", "Why it is a separate long-lived
         service" (including why Supabase Realtime cannot carry the values), "Security" and
         "Writes are refused".
"""
from __future__ import annotations

import base64
import gzip
import io
import json
import logging
import os
import queue
import re
import select
import hashlib
import socket
import sys
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, List, Optional

import requests

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import address_space as A  # noqa: E402
import assistant_tools as T  # noqa: E402
import mcp_endpoint as M  # noqa: E402
from subscriptions import MIB, SubscriptionError, SubscriptionRegistry  # noqa: E402

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] i3x: %(message)s",
)
logger = logging.getLogger("i3x")

SPEC_VERSION = "1.0"
SERVER_NAME = os.getenv("I3X_SERVER_NAME", "aber-i3x")
# The chart sets it from its appVersion. `dev` marks a process started without the chart.
SERVER_VERSION = os.getenv("I3X_SERVER_VERSION", "dev")

LISTEN_HOST = os.getenv("I3X_HOST", "0.0.0.0")
LISTEN_PORT = int(os.getenv("I3X_PORT", "8090"))

# Sent on every response; the chart sets it when global.scheme is https, and empty sends nothing.
STRICT_TRANSPORT_SECURITY = os.getenv("ABER_STRICT_TRANSPORT_SECURITY", "").strip()


def cors_origins(text: str) -> frozenset:
    """The browser origins named by a JSON array of strings; empty or blank names none."""
    if not text.strip():
        return frozenset()
    try:
        origins = json.loads(text)
    except ValueError:
        origins = None
    if not isinstance(origins, list) or not all(isinstance(o, str) for o in origins):
        raise ValueError(f"I3X_CORS_ORIGINS must be a JSON array of origins; got {text!r}")
    return frozenset(o.strip().rstrip("/") for o in origins if o.strip())


# The browser origins whose cross-origin requests are answered, matched exactly and never `*`: the
# chart passes the gateway's list (aber.corsOrigins). With none, no CORS header is sent.
CORS_ORIGINS = cors_origins(os.getenv("I3X_CORS_ORIGINS", ""))
# PUT is left out: writes are refused (405) whatever the origin.
CORS_ALLOW_METHODS = "GET, POST"
CORS_ALLOW_HEADERS = "Authorization, Content-Type, Accept, Accept-Encoding"
# How long a browser may reuse a preflight's answer, so a polling client skips most preflights.
CORS_MAX_AGE_SECONDS = 600

SUPABASE_URL = os.getenv("SUPABASE_URL", "http://supabase-envoy:8000").rstrip("/")
# The publishable key does no work here beyond getting past the gate: `_headers()` sends it as
# `apikey` and puts the CALLER'S OWN token in Authorization, so RLS decides what the address
# space contains.
SUPABASE_GATEWAY_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")

# The namespace of the site's AAS shells (supabaseFunctions.aas.baseIri), so a device names its shell
# in `metadata.system`. Unset, it is shell.ts's default.
AAS_BASE_IRI = os.getenv("AAS_BASE_IRI")

MQTT_HOST = os.getenv("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
# A READ-ONLY broker principal, matching what this service refuses to do in code: the i3x role
# grants `aber_i3x` reads of `spBv1.0/#` and nothing else. The Directory is read over
# PostgREST (`_headers()` below), not from the broker. Deliberately not the ingestion account,
# which can publish NCMD -- a server whose durable control is that it cannot be talked into
# writing should not hold a credential that could.
MQTT_USER = os.getenv("MQTT_USER", "aber_i3x")
MQTT_PASSWORD = os.getenv("MQTT_PASSWORD", "")
MQTT_TLS_ENABLED = os.getenv("MQTT_TLS_ENABLED", "").strip().lower() in ("1", "true", "yes", "on")
MQTT_TLS_CA_FILE = os.getenv("MQTT_TLS_CA_FILE", "").strip()

SUBSCRIPTION_TTL_SECONDS = int(os.getenv("I3X_SUBSCRIPTION_TTL_SECONDS", "300"))
SUBSCRIPTION_QUEUE_LIMIT = int(os.getenv("I3X_SUBSCRIPTION_QUEUE_LIMIT", "500"))
MAX_SUBSCRIPTIONS_PER_PRINCIPAL = int(os.getenv("I3X_MAX_SUBSCRIPTIONS_PER_PRINCIPAL", "20"))
MAX_SUBSCRIPTIONS = int(os.getenv("I3X_MAX_SUBSCRIPTIONS", "500"))
MAX_STREAMS = int(os.getenv("I3X_MAX_STREAMS", "50"))
# The most the subscription queues may hold, in MiB, for one principal and on the server: estimated
# bytes, inside the pod's memory limit (README.md -> "Memory"). Empty takes the default.
MAX_QUEUED_MIB_PER_PRINCIPAL = int(os.getenv("I3X_MAX_QUEUED_MIB_PER_PRINCIPAL") or "32")
MAX_QUEUED_MIB = int(os.getenv("I3X_MAX_QUEUED_MIB") or "128")
# The most stored rows one history series reads, and the most values it returns, a device's map of
# N metrics counting N. A request's `limit` may ask for fewer. A series cut short is answered 206,
# naming the instant it stops at. The historian sends a read's rows, and those sharing the last
# one's instant (README.md -> History).
HISTORY_MAX_ROWS = int(os.getenv("I3X_HISTORY_MAX_ROWS", "1000"))
# The most rows the read just before a device's window asks for, whatever HISTORY_MAX_ROWS is. It
# looks for each metric's last value, and has no lower time bound.
HISTORY_SEED_MAX_ROWS = 1000
# The most HasComponent descendants one value or history request returns under `components`,
# summed over its elementIds. Past it the rest are left out and the answer is a 206.
MAX_COMPONENTS = int(os.getenv("I3X_MAX_COMPONENTS", "10000"))
REAPER_INTERVAL_SECONDS = int(os.getenv("I3X_REAPER_INTERVAL_SECONDS", "30"))
# Comfortably inside the TTL, so an idle-but-connected client keeps its subscription alive.
SSE_KEEPALIVE_SECONDS = float(os.getenv("I3X_SSE_KEEPALIVE_SECONDS", "15"))
# A stream write that cannot finish in this long ends the stream: its client has stopped reading.
SSE_SEND_TIMEOUT_SECONDS = 10.0

# MIRRORED FROM ingestion.py. Keep in step -- `test_i3x_service.py` asserts both files agree, the
# same discipline `sparkplugToXsd.ts` has against `sparkplugDatatype.js`. ingestion.py is not
# imported here on purpose; see the security note in the module docstring.
MAX_ALIASES_PER_NODE = int(os.getenv("MAX_ALIASES_PER_NODE", "5000"))

# How many elementIds one bulk request may name.
#
# THE DEPTH WAS BOUNDED AND THE BREADTH WAS NOT. `maxDepth` has always been budgeted on the value
# path, but `elementIds` was read straight off the body -- so a single POST could name a hundred
# thousand ids and this server would resolve every one against the whole address space, on the
# request thread, for a caller holding nothing but a valid bearer token.
#
# A LIMIT, NOT A TRUNCATION. Silently answering the first N would return a bulk array shorter than
# the request, and i3X bulk results are paired POSITIONALLY -- a client would mis-attribute every
# value after the cut. 400 says what happened; a short array does not.
#
# 1000 is far above any real client: the conformance suite's largest batch is a few dozen, and a
# whole demonstrator address space is under a hundred elements.
MAX_BULK_ELEMENT_IDS = int(os.getenv("I3X_MAX_BULK_ELEMENT_IDS", "1000"))
IDENTITY_METRICS = ("Asset_ID", "Asset_Name", "Instance_UUID", "Schema_UUID")
CONTROL_METRIC_PREFIXES = ("Node Control/", "Device Control/")
# MIRRORED FROM ingestion.py: a topic's device id of this shape may be a Factory+ Instance_UUID.
UUID_PATTERN = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


def is_plumbing_metric(name: str) -> bool:
    """An identity metric, bdSeq or a Sparkplug control metric: never a component or a value."""
    return name in IDENTITY_METRICS or name == "bdSeq" or name.startswith(CONTROL_METRIC_PREFIXES)


_values: Dict[str, Dict[str, dict]] = {}
_values_lock = threading.RLock()
_alias_map: Dict[tuple, Dict[int, str]] = {}
_alias_lock = threading.RLock()
# The datatypes the same births declare, under the same lock: (group, node) -> {alias: datatype},
# and -> {device_id or "": {name: datatype}}. A signed integer cannot be read without one.
_alias_datatypes: Dict[tuple, Dict[int, int]] = {}
_name_datatypes: Dict[tuple, Dict[str, Dict[str, int]]] = {}

registry = SubscriptionRegistry(
    queue_limit=SUBSCRIPTION_QUEUE_LIMIT,
    ttl_seconds=SUBSCRIPTION_TTL_SECONDS,
    max_per_principal=MAX_SUBSCRIPTIONS_PER_PRINCIPAL,
    max_subscriptions=MAX_SUBSCRIPTIONS,
    max_streams=MAX_STREAMS,
    max_queued_bytes_per_principal=MAX_QUEUED_MIB_PER_PRINCIPAL * MIB,
    max_queued_bytes=MAX_QUEUED_MIB * MIB,
)


# =================================================================================================
# PostgREST, as the caller
# =================================================================================================
class PostgrestClient:
    """
    A PostgREST client bound to ONE caller's bearer token.

    Constructed per request. `apikey` is the publishable key -- the gateway needs a registered key
    and this is the public one -- while `Authorization` is the caller's own JWT, which is what
    PostgREST resolves the role and RLS context from. The two headers do different jobs and it is the
    second that carries identity.
    """

    def __init__(self, bearer: str, timeout: float = 10.0):
        self.bearer = bearer
        self.timeout = timeout
        self.base = f"{SUPABASE_URL}/rest/v1"

    def _headers(self) -> dict:
        headers = {"Accept": "application/json", "Authorization": self.bearer}
        if SUPABASE_GATEWAY_KEY:
            headers["apikey"] = SUPABASE_GATEWAY_KEY
        return headers

    def get(self, path: str, params: Optional[dict] = None) -> List[dict]:
        resp = requests.get(
            f"{self.base}/{path}", params=params or {}, headers=self._headers(), timeout=self.timeout
        )
        if resp.status_code == 401 or resp.status_code == 403:
            raise SubscriptionError(
                resp.status_code,
                "Unauthorized" if resp.status_code == 401 else "Forbidden",
                "The supplied credentials were rejected by the data layer.",
            )
        if not resp.ok:
            raise SubscriptionError(
                502, "Bad Gateway", f"Upstream read failed ({resp.status_code}): {resp.text[:200]}"
            )
        data = resp.json()
        return data if isinstance(data, list) else [data]


# =================================================================================================
# Address space assembly
# =================================================================================================
"""
Short-TTL address-space cache, KEYED BY THE CALLER'S TOKEN.

Assembling the space costs a PostgREST read per relation, and the type, object, value and history
endpoints, registration and every subscription check need it, so a client polling in a loop would
pay those reads on every call (README.md -> "The address-space cache").

THE KEY IS THE TOKEN AND THAT IS NOT NEGOTIABLE. The space is deliberately assembled from reads
made AS THE CALLER, so RLS decides what it contains -- a cache shared across identities would hand
one user another's view of the plant, which is exactly the hole the MQTT value cache is guarded
against. The key is a SHA-256 of the Authorization header rather than the header itself: this dict
outlives the request, and a process dump or a stray log of it should not be a wallet of live
bearer tokens.

BOUNDED, because it is keyed on something a client controls. An unbounded dict keyed by bearer is
a memory-exhaustion vector -- anyone who can reach the port can mint distinct keys by varying the
header -- so entries are capped and evicted least-recently-used. That bound is the reason this is
an OrderedDict rather than a plain one.

THE CACHED DICT IS SHARED, NOT COPIED, and that is safe for a specific reason worth stating.
`_build_objects()` decorates the space in place: `_gateways_by_sid` / `_devices_by_sid` on the
space, and `_gateway_sparkplug_id` / `_is_extended` on each device row. Every one of those is a
deterministic function of the space itself and is written with the same value each time, so two
threads racing on a hit recompute identical results and one harmlessly overwrites the other. They
are also all underscore-prefixed derived fields -- nothing here mutates source data, and nothing
mutating it would be correct. A deep copy per request would defeat most of the point; if a future
change writes REQUEST-SPECIFIC state into the space, this becomes cross-request corruption and the
copy becomes mandatory.

A HIT CAN OUTLIVE A REVOKED GRANT by up to the TTL, which is why the TTL is seconds rather than
minutes. Setting it to 0 disables the cache outright, which is the escape hatch if that window is
ever unacceptable.
"""
ADDRESS_SPACE_TTL_SECONDS = float(os.getenv("I3X_ADDRESS_SPACE_TTL_SECONDS", "2"))
ADDRESS_SPACE_CACHE_MAX = int(os.getenv("I3X_ADDRESS_SPACE_CACHE_MAX", "64"))

_space_cache: "OrderedDict[str, tuple]" = OrderedDict()
_space_lock = threading.RLock()


def _space_cache_key(bearer: str) -> str:
    return hashlib.sha256(bearer.encode("utf-8")).hexdigest()


def _space_cache_clear() -> None:
    """Drop every entry. For tests, and for anything that needs a cold read."""
    with _space_lock:
        _space_cache.clear()


def _load_address_space(pg: PostgrestClient) -> dict:
    """
    The caller-facing loader: a cached read of the address space for THIS bearer.

    `monotonic()` rather than `time()` so a clock adjustment cannot strand an entry as
    permanently-fresh or permanently-stale.
    """
    if ADDRESS_SPACE_TTL_SECONDS <= 0:
        return _read_address_space(pg)

    key = _space_cache_key(pg.bearer)
    now = time.monotonic()

    with _space_lock:
        entry = _space_cache.get(key)
        if entry is not None:
            expires_at, space = entry
            if expires_at > now:
                _space_cache.move_to_end(key)
                return space
            # Expired. Dropped here rather than left for the LRU bound, so a stale view cannot be
            # returned by a later branch that forgot to check the clock.
            del _space_cache[key]

    # DELIBERATELY OUTSIDE THE LOCK. The read is a round trip per relation; holding the lock across
    # it would serialise every caller in the process behind the slowest PostgREST response, which
    # is a worse property than the duplicate read that two simultaneous misses can now cause. A
    # duplicate read is wasteful; a global stall is an outage.
    space = _read_address_space(pg)

    with _space_lock:
        _space_cache[key] = (time.monotonic() + ADDRESS_SPACE_TTL_SECONDS, space)
        _space_cache.move_to_end(key)
        while len(_space_cache) > ADDRESS_SPACE_CACHE_MAX:
            _space_cache.popitem(last=False)

    return space


def _read_address_space(pg: PostgrestClient) -> dict:
    """
    Read the whole visible address space, one query per relation rather than one per object.

    The object graph needs cross-references (a cell's children, an area's cells, a gateway's
    devices, a device's schemas) that no single embed expresses, so everything is joined in memory
    here.

    UNCACHED. Every caller should go through `_load_address_space()`; this is the cold read behind
    it, separated so the cache has something to call and so a test can measure the difference.

    A failed read raises; it never becomes "no rows". Only a 401/403 on the location view reads as
    empty, because a caller denied that view is still shown every asset it may see, under
    Unassigned.
    """
    # ARCHIVED ROWS ARE EXCLUDED EVERYWHERE. A soft-deleted asset is not part of the live address
    # space -- it is restorable history, and the Archives tab is where it lives. Including it would
    # publish elementIds that resolve to nothing a client can subscribe to, and an archived device
    # publishes no values, so every one of them would read as GoodNoData forever.
    live = "eq.false"
    cells = _read_relation(
        pg, "cells", {"select": "id,name,description,area_id", "is_archived": live, "order": "name"}
    )
    areas = _read_relation(
        pg, "areas", {"select": "id,name,description", "is_archived": live, "order": "name"}
    )
    # The root's displayName. Not a sensitive setting, so every signed-in person may read it; a
    # token refused it (an outside app's) names the root by its fallback.
    settings = _read_relation(
        pg, "system_settings", {"select": "key,value", "key": "eq." + A.SITE_NAME_SETTING},
        denied_is_empty=True,
    )
    gateways = _read_relation(
        pg,
        "gateways",
        {
            "select": "id,sparkplug_id,name,description,cell_id,area_id,location_scope,"
            "is_simulated,is_shadow,sparkplug_group,status,last_heartbeat",
            "is_archived": live,
        },
    )
    devices = _read_relation(
        pg,
        "devices",
        {
            "select": "id,sparkplug_id,name,description,gateway_id,is_quarantined,"
            "last_birth_metrics,status,cell_id,location_scope,reported_identity",
            "is_archived": live,
        },
    )
    # The resolved lane, cell and area per device, keyed by `device_id`. A view because that
    # resolution must not be re-implemented per consumer.
    locations = _read_relation(
        pg,
        "device_locations",
        {"select": "device_id,location_source,effective_cell_id,effective_area_id"},
        denied_is_empty=True,
    )
    schemas = _read_relation(
        pg,
        "schemas",
        {"select": "id,schema_name,lineage_name,description,schema_definition,semantic_id,version,"
                   "status,change_description"},
    )
    # Every schema attached to a device, as the dashboard, the AAS exporter and ingestion read it:
    # one device_submodels row per schema.
    attached = _read_relation(pg, "device_schemas", {"select": "device_id,schema_id"})
    # The nameplate each device's AAS shell carries, as the dashboard records it. Every authenticated
    # caller reads it.
    nameplates = _read_relation(
        pg, "device_nameplate",
        {"select": "device_id,updated_at," + ",".join(A.NAMEPLATE_COLUMNS)},
    )
    # A metric's catalog row is its type on every device that carries it.
    catalog = _read_relation(
        pg,
        "metric_catalog",
        {"select": "name,datatype,description,units,standard,semantic_id,deprecated,"
                   "permitted_values,category,semantic_id_type,derivation",
         "order": "name"},
    )
    # The metrics carrying a nameplate field's Machinery id as a further id, which answer the field as
    # they do in the shell's nameplate. Each id is quoted: it holds `.` and `:`.
    further = _read_relation(
        pg,
        "metric_semantic_id_crosswalk",
        {"select": "metric_name,semantic_id", "held_as": "eq.supplemental",
         "semantic_id": "in.(" + ",".join(f'"{i}"' for i in A.NAMEPLATE_PUBLISHED_UNDER.values()) + ")"},
    )
    schemas_by_device: Dict[str, List[str]] = {}
    for row in attached:
        schemas_by_device.setdefault(row["device_id"], []).append(row["schema_id"])
    read_at = time.time()
    _record_directory(devices, gateways, read_at)
    return {
        # When these rows were read: an MQTT observation newer than this outranks them.
        "_read_at": read_at,
        "cells": cells,
        "areas": areas,
        # Matched on the key as well as filtered by it, so no other setting can name the root.
        "site_name": next(
            (row.get("value") for row in settings if row.get("key") == A.SITE_NAME_SETTING), None
        ),
        "gateways": gateways,
        "devices": devices,
        "locations": {row["device_id"]: row for row in locations},
        "schemas": schemas,
        "device_schemas": schemas_by_device,
        "metric_catalog": catalog,
        "nameplates": {row["device_id"]: row for row in nameplates},
        "nameplate_candidates": A.nameplate_candidates(catalog, further),
    }


def _read_relation(pg: PostgrestClient, relation: str, params: dict,
                   denied_is_empty: bool = False) -> List[dict]:
    """
    One address-space read. A 401/403 raises unless `denied_is_empty`; any other failure is a 502
    naming the relation and carrying PostgREST's message, so a bad column cannot pass as no rows.
    """
    try:
        return pg.get(relation, params)
    except SubscriptionError as exc:
        if exc.status in (401, 403):
            if denied_is_empty:
                return []
            raise
        raise SubscriptionError(502, "Bad Gateway", f"Reading {relation}: {exc.detail}") from exc


def _modelled_metrics(schema_definition) -> set:
    """
    Union of `properties` keys and `required`.

    `schema_definition` is free-form JSONB and hand-written schemas carry either, which is why
    `modelledMetrics()` in deviceTags.js reads both.

    ONE OF FIVE IMPLEMENTATIONS, all held to `test-harness/fixtures/modelled-metrics.json` -- with
    deviceTags.js, `modelled_metrics()` in ingestion/validate.py, `modelledMetrics()` in
    supabase/functions/_shared/aas/shell.ts, and the database's. This one is asserted by
    `ModelledMetricsContractTest` in test_i3x_service.py.

    `!isinstance(props, dict)` IS LOAD-BEARING: an array `properties` must contribute nothing, and
    `isinstance` closes that by construction rather than by remembering to check.
    (docs/incidents.md -- "Array `properties` read as metric names")

    RETURNS AN EMPTY SET, NOT None, where the mirrors distinguish "declares neither, cannot be
    evaluated" from "models nothing". i3X has no caller that asks -- `_build_objects` iterates the
    result to decide what to project -- so the NAMES agree exactly with the other four and only
    that distinction is dropped. The contract test asserts the collapse rather than leaving it
    implied.
    """
    if not isinstance(schema_definition, dict):
        return set()
    props = schema_definition.get("properties")
    names = set(props.keys()) if isinstance(props, dict) else set()
    required = schema_definition.get("required")
    if isinstance(required, list):
        names.update(r for r in required if isinstance(r, str))
    return names


def _measured_metrics(space: dict) -> List[dict]:
    """
    The catalog rows a device can publish: a derived metric (one with a definition) is left out,
    since Aber computes it and no device carries it, so it would be a type no object names.
    """
    return [row for row in space.get("metric_catalog") or [] if not row.get("derivation")]


def _attached_schemas(space: dict) -> Dict[str, tuple]:
    """Each live device's attached schema ids that this caller can read: sorted, no repeats."""
    readable = {s["id"] for s in space["schemas"]}
    attached = space.get("device_schemas") or {}
    out = {}
    for device in space.get("devices", []):
        ids = tuple(sorted({i for i in attached.get(device["id"], ()) if i in readable}))
        if ids:
            out[device["id"]] = ids
    return out


def _device_type(schemas: List[dict]) -> tuple:
    """(typeElementId, the one schema, the sourceTypeId of a type synthesized for several)."""
    if len(schemas) > 1:
        type_id = A.schema_set_type_id(s["id"] for s in schemas)
        return type_id, None, type_id
    if schemas:
        return schemas[0]["id"], schemas[0], None
    return None, None, None


def _birth_datatypes() -> Dict[str, Dict[str, int]]:
    """
    Each device's metric datatypes as its DBIRTH declared them since this process started, by
    issued id. Copied out under the alias lock, then mapped, which takes the liveness lock.
    """
    with _alias_lock:
        declared = [(key[1], device_id, dict(typed))
                    for key, names in _name_datatypes.items()
                    for device_id, typed in names.items() if device_id]
    by_device: Dict[str, Dict[str, int]] = {}
    for node, device_id, typed in declared:
        by_device.setdefault(issued_device_id(node, device_id), {}).update(typed)
    return by_device


def _component_names(names) -> list:
    """The metric names that are components, sorted: no plumbing metric, no unaddressable name."""
    return sorted(n for n in names if not is_plumbing_metric(n) and A.metric_name_is_addressable(n))


def _declared(device: dict) -> list:
    """The metrics a device's last DBIRTH declared, no plumbing metric among them."""
    return [n for n in device.get("last_birth_metrics") or () if not is_plumbing_metric(n)]


def _device_metrics(device: dict, declared: list, modelled: set, modelled_names: list,
                    catalog: dict, catalog_types: dict, births: dict) -> tuple:
    """
    A device's metric objects, and the inferred fragment of each metric it declares beyond its
    schemas. The components are every modelled metric, published or not, and every metric its last
    DBIRTH declared (`declared`, identity metrics already out); `modelled_names` is the first set,
    sorted. A metric the catalog lacks is typed by its DBIRTH datatype, known only for births seen
    here.
    """
    sid = device["sparkplug_id"]
    beyond = {n for n in declared if n not in modelled}
    names = _component_names(beyond.union(modelled_names)) if beyond else modelled_names
    datatypes = births.get(sid) or {}
    metrics = [
        A.metric_object(
            sid, name, catalog_types.get(name) or A.fallback_metric_type(datatypes.get(name))
        )
        for name in names
    ]
    extensions = {
        name: A.scalar_schema(datatypes.get(name) or (catalog.get(name) or {}).get("datatype"))
        for name in sorted(beyond)
    }
    return metrics, extensions


def _build_objects(space: dict) -> Dict[str, dict]:
    """Assemble every Object, keyed by elementId."""
    schemas_by_id = {s["id"]: s for s in space["schemas"]}
    gateways_by_id = {g["id"]: g for g in space["gateways"]}
    # The places this caller can see. `A.placement` files an asset only under one of these.
    areas = space.get("areas") or []
    area_ids = {a["id"] for a in areas}
    cell_ids = {c["id"] for c in space["cells"]}
    attached = _attached_schemas(space)
    catalog = {row["name"]: row for row in _measured_metrics(space)}
    catalog_types = {name: A.metric_type_from_catalog(row) for name, row in catalog.items()}
    births = _birth_datatypes()
    # Per distinct set of schemas: the metrics they model, and those that are components, sorted.
    modelled_by_set: Dict[tuple, tuple] = {}

    nameplates = space.get("nameplates") or {}
    candidates = space.get("nameplate_candidates") or {}
    # A Nameplate's elementId -> (its device's sparkplug_id, its device_nameplate row or None, the
    # metric that answers each field on that device).
    nameplates_by_eid: Dict[str, tuple] = {}

    devices_by_gateway: Dict[str, List[str]] = {}
    # Every level of the location tree: parent elementId -> the elementIds filed under it.
    children: Dict[str, List[str]] = {}
    objects: Dict[str, dict] = {}

    for device in space["devices"]:
        gateway = gateways_by_id.get(device.get("gateway_id"))
        device["_gateway_sparkplug_id"] = gateway["sparkplug_id"] if gateway else None
        schema_ids = attached.get(device["id"], ())
        if schema_ids not in modelled_by_set:
            modelled = set().union(
                *(_modelled_metrics(schemas_by_id[i].get("schema_definition")) for i in schema_ids)
            )
            modelled_by_set[schema_ids] = (modelled, _component_names(modelled))
        modelled, modelled_names = modelled_by_set[schema_ids]
        declared = _declared(device)
        device["_is_extended"] = A.is_extended(declared, modelled)
        metrics, extensions = _device_metrics(
            device, declared, modelled, modelled_names, catalog, catalog_types, births
        )
        type_id, schema, source_type_id = _device_type([schemas_by_id[i] for i in schema_ids])
        location = space["locations"].get(device["id"]) or {}
        parent = A.placement(
            location.get("location_source"), location.get("effective_cell_id"),
            location.get("effective_area_id"), cell_ids, area_ids,
        )
        nameplate = nameplates.get(device["id"])
        answering = A.nameplate_answering_metrics(candidates, declared)
        has_nameplate = A.has_nameplate(nameplate, declared, answering)
        obj = A.device_object(device, parent, type_id, schema, source_type_id=source_type_id,
                              metric_ids=[m["elementId"] for m in metrics], extensions=extensions,
                              nameplate=has_nameplate, aas_base_iri=AAS_BASE_IRI)
        objects[obj["elementId"]] = obj
        if has_nameplate:
            plate = A.nameplate_object(obj["elementId"])
            objects[plate["elementId"]] = plate
            nameplates_by_eid[plate["elementId"]] = (obj["elementId"], nameplate, answering)
        children.setdefault(parent, []).append(obj["elementId"])
        if gateway:
            devices_by_gateway.setdefault(gateway["sparkplug_id"], []).append(obj["elementId"])
        for metric in metrics:
            objects[metric["elementId"]] = metric

    for gateway in space["gateways"]:
        # Gateways inherit nothing, so each is placed by its own columns rather than by the view.
        parent = A.placement(
            A.gateway_location_source(gateway), gateway.get("cell_id"), gateway.get("area_id"),
            cell_ids, area_ids,
        )
        obj = A.gateway_object(gateway, devices_by_gateway.get(gateway["sparkplug_id"], []), parent)
        objects[obj["elementId"]] = obj
        children.setdefault(parent, []).append(obj["elementId"])

    # The containers, leaves first. A cell filed in no visible area sits directly under the site,
    # and a lane exists only while something is in it.
    for cell in space["cells"]:
        parent = cell["area_id"] if cell.get("area_id") in area_ids else A.SITE_ELEMENT_ID
        objects[cell["id"]] = A.cell_object(cell, children.get(cell["id"], []), parent)
        children.setdefault(parent, []).append(cell["id"])
    for area in areas:
        objects[area["id"]] = A.area_object(area, children.get(area["id"], []))
        children.setdefault(A.SITE_ELEMENT_ID, []).append(area["id"])
    for source, (lane_id, _name, _description) in A.LANES.items():
        if children.get(lane_id):
            objects[lane_id] = A.lane_object(source, children[lane_id])
            children.setdefault(A.SITE_ELEMENT_ID, []).append(lane_id)
    objects[A.UNASSIGNED_ELEMENT_ID] = A.unassigned_object(
        children.get(A.UNASSIGNED_ELEMENT_ID, [])
    )
    children.setdefault(A.SITE_ELEMENT_ID, []).append(A.UNASSIGNED_ELEMENT_ID)
    objects[A.SITE_ELEMENT_ID] = A.site_object(
        children[A.SITE_ELEMENT_ID], space.get("site_name")
    )

    # ---------------------------------------------------------------------------------------------
    # THE VALUE-PATH INDEXES, BUILT ONCE HERE RATHER THAN PER LOOKUP.
    #
    # `_current_value()` asks "is this elementId a gateway, a device, or a container?" once per
    # requested elementId and again per composition child, so deriving the answer from `space` on
    # each call is quadratic in the fleet on the one path a client is expected to poll.
    #
    # Cached on `space` rather than returned separately because the two must describe the SAME
    # read: an index built from a later fetch than the objects would resolve an elementId the
    # caller was never shown.
    # ---------------------------------------------------------------------------------------------
    space["_gateways_by_sid"] = {g["sparkplug_id"]: g for g in space["gateways"]}
    space["_devices_by_sid"] = {d["sparkplug_id"]: d for d in space["devices"]}
    space["_nameplates_by_eid"] = nameplates_by_eid
    return objects


def _build_types(space: dict) -> List[dict]:
    """
    Every type an object can name: the synthetic ones, one per schema and per catalog metric, the
    metric fallbacks, and one per distinct set of schemas some device carries. A schema's property
    that names a catalog metric refers to that metric's type.
    """
    types = list(A.SYNTHETIC_TYPES) + list(A.METRIC_FALLBACK_TYPES)
    # The Nameplate's type, while a device in the space has one, as a metric's type is served while
    # its catalog row is.
    nameplates, candidates = space.get("nameplates") or {}, space.get("nameplate_candidates") or {}
    if any(A.has_nameplate(nameplates.get(d["id"]), _declared(d),
                           A.nameplate_answering_metrics(candidates, _declared(d)))
           for d in space.get("devices") or ()):
        types.append(A.NAMEPLATE_TYPE)
    metric_types = {row["name"]: A.metric_type_from_catalog(row) for row in _measured_metrics(space)}
    schemas_by_id = {}
    for schema in space["schemas"]:
        types.append(A.object_type_from_schema(schema, metric_types))
        schemas_by_id[schema["id"]] = schema
    types.extend(metric_types.values())
    for ids in sorted({ids for ids in _attached_schemas(space).values() if len(ids) > 1}):
        types.append(A.schema_set_type([schemas_by_id[i] for i in ids], metric_types))
    return types


# =================================================================================================
# Values, from MQTT
# =================================================================================================
def record_value(sparkplug_id: str, metric_name: str, value, timestamp: Optional[str]) -> None:
    with _values_lock:
        _values.setdefault(sparkplug_id, {})[metric_name] = {
            "value": value,
            "timestamp": timestamp or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }


def metrics_for(sparkplug_id: str) -> Dict[str, dict]:
    with _values_lock:
        return dict(_values.get(sparkplug_id, {}))


# =================================================================================================
# Liveness: the Directory's rows, overlaid with what the broker has said since they were read
# =================================================================================================
# An MQTT observation outranks a device row read up to this long after it: how long ingestion may
# take to write the same message. A gateway needs none, since its row carries the heartbeat time.
LIVENESS_LAG_SECONDS = 5.0
# Each map below is keyed by topic segments or rows, so each is bounded and evicted LRU. An
# evicted entry costs only the overlay: the row is used alone.
MAX_LIVENESS_ENTRIES = 10000
# Mirrored from ingestion.py (`RESERVED_GATEWAY_STATUSES`, `MAX_GATEWAY_STATUS_LENGTH`): the self-
# reported gateway statuses ingestion refuses. `test_i3x_service.py` asserts they agree.
RESERVED_GATEWAY_STATUSES = frozenset({"PENDING_ENROLLMENT", "AWAITING_BIRTH", "STALE"})
MAX_GATEWAY_STATUS_LENGTH = 32

_liveness_lock = threading.Lock()
# Node id -> {"status", "at" (epoch seconds), "heard_at" (RFC 3339), "group"}: the last NBIRTH,
# NDATA or NDEATH, as ingestion writes it to `gateways.status` and `last_heartbeat`.
_gateways_heard: "OrderedDict[str, dict]" = OrderedDict()
# Device id -> {"status", "at", "node"}: the last DBIRTH (ONLINE) or DDEATH (OFFLINE), and the node
# its messages last came through. A DDATA moves only "node": whether it sets a timed-out device
# ONLINE again is ingestion's decision, which reaches here through the `devices` row.
_devices_heard: "OrderedDict[str, dict]" = OrderedDict()
# The rows the last address-space read returned, for the MQTT thread, which never reads PostgREST.
# Only what quality needs; `_read_at` is when they were read.
_directory_devices: "OrderedDict[str, dict]" = OrderedDict()
_directory_gateways: "OrderedDict[str, dict]" = OrderedDict()
# A device's own id, as it publishes it -> its issued `sparkplug_id`. Keyed (edge node, id), since
# an id a device chose is unique only behind its own node; an unbound device's node is "", which
# matches behind any node, as ingestion accepts it. From the same rows as `_directory_devices`.
_directory_reported: "OrderedDict[tuple, str]" = OrderedDict()
# Instance_UUID (`devices.id`, lower case) -> issued `sparkplug_id`. Unique site-wide, so no node.
_directory_uuids: "OrderedDict[str, str]" = OrderedDict()


def _remember(table: "OrderedDict[str, dict]", key: str, entry: dict) -> None:
    """Store under the liveness lock, evicting least-recently-used past MAX_LIVENESS_ENTRIES."""
    table[key] = entry
    table.move_to_end(key)
    while len(table) > MAX_LIVENESS_ENTRIES:
        table.popitem(last=False)


def _liveness_clear() -> None:
    """Forget every observation and row. For tests."""
    with _liveness_lock:
        for table in (_gateways_heard, _devices_heard, _directory_devices, _directory_gateways,
                      _directory_reported, _directory_uuids):
            table.clear()


def _record_directory(devices: List[dict], gateways: List[dict], read_at: float) -> None:
    gateway_sids = {g.get("id"): g.get("sparkplug_id") for g in gateways}
    with _liveness_lock:
        for g in gateways:
            _remember(_directory_gateways, g["sparkplug_id"], {
                "sparkplug_id": g["sparkplug_id"], "status": g.get("status"),
                "last_heartbeat": g.get("last_heartbeat"),
                "sparkplug_group": g.get("sparkplug_group"), "_read_at": read_at,
            })
        for d in devices:
            node = gateway_sids.get(d.get("gateway_id"))
            _remember(_directory_devices, d["sparkplug_id"], {
                "sparkplug_id": d["sparkplug_id"], "status": d.get("status"),
                "is_quarantined": d.get("is_quarantined"),
                "_gateway_sparkplug_id": node, "_read_at": read_at,
            })
            reported = d.get("reported_identity")
            # A device bound to a gateway this read cannot see has no node to scope its id to.
            if reported and reported != d["sparkplug_id"] and (node or not d.get("gateway_id")):
                _remember(_directory_reported, (node or "", reported), d["sparkplug_id"])
            if d.get("id") and UUID_PATTERN.match(d["id"]):
                _remember(_directory_uuids, d["id"].lower(), d["sparkplug_id"])


def issued_device_id(node: str, device_id: str) -> str:
    """
    The issued `sparkplug_id` of the device a topic names behind `node`, in ingestion's order
    (`_resolve_device_row()`): the issued id itself, the device's own id behind this node or behind
    none, then its Instance_UUID. An id the directory rows do not hold comes back unchanged.
    """
    with _liveness_lock:
        if device_id in _directory_devices:
            return device_id
        issued = (_directory_reported.get((node or "", device_id))
                  or _directory_reported.get(("", device_id)))
        if issued is None and UUID_PATTERN.match(device_id):
            issued = _directory_uuids.get(device_id.lower())
    return issued or device_id


def _hear_gateway(node: str, group: str, status: str, at: float) -> None:
    heard_at = datetime.fromtimestamp(at, tz=timezone.utc).isoformat().replace("+00:00", "Z")
    with _liveness_lock:
        _remember(_gateways_heard, node,
                  {"status": status, "at": at, "heard_at": heard_at, "group": group})


def _hear_device(device_id: str, node: str, status: Optional[str], at: float) -> None:
    """Note the node a device's message came through, and with a status, its birth or death."""
    with _liveness_lock:
        entry = dict(_devices_heard.get(device_id) or {"status": None, "at": None})
        entry["node"] = node
        if status is not None:
            entry["status"], entry["at"] = status, at
        _remember(_devices_heard, device_id, entry)


def _effective_gateway(row: Optional[dict]) -> Optional[dict]:
    """A gateway row with the broker's word on it when that is newer than its `last_heartbeat`."""
    if row is None:
        return None
    with _liveness_lock:
        heard = _gateways_heard.get(row["sparkplug_id"])
    if heard is None:
        return row
    stored = A.instant(row.get("last_heartbeat"))
    if stored is not None and stored.timestamp() >= heard["at"]:
        return row
    return dict(row, status=heard["status"], last_heartbeat=heard["heard_at"])


def _effective_device(row: dict, read_at: float) -> dict:
    """
    A device row with its last birth or death overlaid unless the row was read more than
    LIVENESS_LAG_SECONDS after it, and `_status_changed_at` set to that message's time. A copy:
    the row may belong to a cached address space.
    """
    with _liveness_lock:
        heard = _devices_heard.get(row["sparkplug_id"])
    if not heard or heard.get("status") is None:
        return row
    changed_at = datetime.fromtimestamp(heard["at"], tz=timezone.utc).isoformat()
    if heard["at"] + LIVENESS_LAG_SECONDS < read_at:
        return dict(row, _status_changed_at=changed_at) if row.get("status") == heard["status"] else row
    return dict(row, status=heard["status"], _status_changed_at=changed_at)


def _live_rows(space: dict, device_row: dict) -> tuple:
    """(device, gateway) for the quality of a device's values on the read path."""
    gateways = space.get("_gateways_by_sid") or {g["sparkplug_id"]: g for g in space["gateways"]}
    gateway = gateways.get(device_row.get("_gateway_sparkplug_id"))
    return (_effective_device(device_row, space.get("_read_at", 0.0)),
            _effective_gateway(gateway))


def _staging_gateway(node: Optional[str]) -> Optional[dict]:
    if not node:
        return None
    with _liveness_lock:
        row = _directory_gateways.get(node)
    return _effective_gateway(dict(row) if row else {"sparkplug_id": node})


def _staging_rows(device_id: str) -> tuple:
    """(device, gateway) for staging: the last rows read, overlaid as the read path overlays them."""
    with _liveness_lock:
        row = _directory_devices.get(device_id)
        heard = _devices_heard.get(device_id) or {}
    row = dict(row) if row else {"sparkplug_id": device_id}
    node = row.get("_gateway_sparkplug_id") or heard.get("node")
    return _effective_device(row, row.get("_read_at", 0.0)), _staging_gateway(node)


def reported_gateway_status(group_id, edge_node_id, metrics) -> Optional[str]:
    """
    The status a node-level message reports for its gateway, as ingestion accepts it: the first
    Gateway_Status or Node_Status string, trimmed, if it is not blank, over-long or reserved.
    """
    for metric in metrics:
        name = resolve_metric_name(group_id, edge_node_id, metric)
        if name in ("Gateway_Status", "Node_Status") and metric.get("field") == "string_value":
            candidate = metric["value"].strip() if isinstance(metric["value"], str) else ""
            if (not candidate or len(candidate) > MAX_GATEWAY_STATUS_LENGTH
                    or candidate.upper() in RESERVED_GATEWAY_STATUSES):
                return None
            return candidate
    return None


def alias_key(group_id, edge_node_id):
    """
    Aliases are scoped to the (group, edge node) the topic names; a missing group is "", never the
    site's, which would merge two nodes' tables. MIRRORED FROM ingestion.py -- keep in step.
    """
    return (group_id or "", edge_node_id or "")


def register_birth_aliases(group_id, edge_node_id, metrics, reset=False, device_id=None) -> None:
    """
    Record alias -> name from a BIRTH, and the datatypes it declares by alias and by name.

    NBIRTH resets the node's tables; DBIRTH merges aliases and replaces the datatypes it declares by
    name for `device_id`. A DDATA metric carries only its alias, so without this the value cannot be
    named at all -- and the failure is silent data loss, not an error. The cap exists because the
    table is keyed by data the broker accepts from anyone.
    """
    key = alias_key(group_id, edge_node_id)
    with _alias_lock:
        table = {} if reset else _alias_map.get(key, {})
        alias_types = {} if reset else _alias_datatypes.get(key, {})
        for metric in metrics:
            alias = metric.get("alias")
            name = metric.get("name")
            if alias is None or not name:
                continue
            if len(table) >= MAX_ALIASES_PER_NODE and alias not in table:
                logger.warning(
                    "alias table for %s is at its %d-entry cap; ignoring further aliases",
                    key,
                    MAX_ALIASES_PER_NODE,
                )
                break
            table[int(alias)] = name
            if metric.get("datatype"):
                alias_types[int(alias)] = metric["datatype"]
            else:
                alias_types.pop(int(alias), None)
        _alias_map[key] = table
        _alias_datatypes[key] = alias_types

        # Capped like the alias table, across the node's devices: the device segment of a topic is
        # publisher-chosen.
        names = {} if reset else _name_datatypes.get(key, {})
        device = device_id or ""
        typed = {m["name"]: m["datatype"] for m in metrics if m.get("name") and m.get("datatype")}
        room = MAX_ALIASES_PER_NODE - sum(len(t) for d, t in names.items() if d != device)
        if len(typed) > room:
            logger.warning("datatype table for %s is at its %d-entry cap", key, MAX_ALIASES_PER_NODE)
            typed = dict(list(typed.items())[: max(room, 0)])
        if typed:
            names[device] = typed
        else:
            names.pop(device, None)
        _name_datatypes[key] = names


def resolve_metric_name(group_id, edge_node_id, metric) -> Optional[str]:
    if metric.get("name"):
        return metric["name"]
    alias = metric.get("alias")
    if alias is None:
        return None
    with _alias_lock:
        return _alias_map.get(alias_key(group_id, edge_node_id), {}).get(int(alias))


def resolve_metric_datatype(group_id, edge_node_id, metric, device_id=None, name=None):
    """Its own datatype, else a birth's for its alias, else for `name` on the device, then the node."""
    if metric.get("datatype"):
        return metric["datatype"]
    key = alias_key(group_id, edge_node_id)
    with _alias_lock:
        alias = metric.get("alias")
        if alias is not None and _alias_datatypes.get(key, {}).get(int(alias)):
            return _alias_datatypes[key][int(alias)]
        if not name:
            return None
        names = _name_datatypes.get(key, {})
        return names.get(device_id or "", {}).get(name) or names.get("", {}).get(name)


# MIRRORED FROM ingestion.py -- `test_i3x_service.py` asserts both copies agree. The signed
# datatypes (Int8, Int16, Int32, Int64) and their width in bits.
SPARKPLUG_SIGNED_INT_BITS = {1: 8, 2: 16, 3: 32, 4: 64}


def sparkplug_integer_value(datatype, raw):
    """
    An `int_value` or `long_value` read as `datatype`: a signed type is sign-extended from its own
    width and anything else is returned unchanged. Masking to the width first accepts both
    encodings of a narrow type (0xFB and 0xFFFFFFFB are an Int8 of -5) and an already-signed value.
    """
    bits = SPARKPLUG_SIGNED_INT_BITS.get(datatype)
    if bits is None:
        return raw
    raw &= (1 << bits) - 1
    return raw - (1 << bits) if raw >> (bits - 1) else raw


# Value fields this server cannot serve as a JSON value; the historian drops them too.
UNSERVED_VALUE_FIELDS = ("bytes_value", "dataset_value", "template_value", "extension_value")
UNDECLARED_INTEGER_WARN_INTERVAL_SECONDS = 300
_undeclared_integer_warned_at = 0.0


def metric_value(group_id, edge_node_id, device_id, name, metric):
    """
    The value to serve: an integer read through its declared datatype. One whose datatype no birth
    since startup declared is served as it arrived, unsigned, as ingestion stores it.
    """
    global _undeclared_integer_warned_at
    value = metric["value"]
    if metric.get("field") not in ("int_value", "long_value"):
        return value
    if not isinstance(value, int) or isinstance(value, bool):
        return value
    datatype = resolve_metric_datatype(group_id, edge_node_id, metric, device_id, name)
    now = time.time()
    if datatype is None and now - _undeclared_integer_warned_at > UNDECLARED_INTEGER_WARN_INTERVAL_SECONDS:
        _undeclared_integer_warned_at = now
        logger.warning(
            "integer metric %r on %s/%s has no declared datatype; serving it unsigned until the "
            "node births again (further cases are not logged for %ds)",
            name, edge_node_id, device_id, UNDECLARED_INTEGER_WARN_INTERVAL_SECONDS,
        )
    return sparkplug_integer_value(datatype, value)


def _push(updates: Dict[str, dict]) -> None:
    """
    Queue these VQTs for every subscription the registry matches them to, then wake their streams.

    Runs on the MQTT network thread, so it never writes to a client socket: each stream's own
    handler thread drains its queue and writes (see `_serve_stream`).
    """
    if not updates:
        return
    for sub in registry.stage(updates):
        _wake_stream(sub)


def _watched_prefixes() -> set:
    """
    The device (or other) id before the first `/` of every monitored elementId. An element is worth
    staging when its own prefix is in it: it, its device, or a metric under it is monitored.
    """
    return {element_id.partition("/")[0] for element_id in registry.monitored_element_ids()}


def _device_updates(sparkplug_id: str, metrics: Dict[str, dict], names, now: float) -> dict:
    """The device's map VQT and each named metric's, with the quality staging derives."""
    device, gateway = _staging_rows(sparkplug_id)
    updates = {sparkplug_id: A.device_value(device, metrics, gateway, now=now)}
    for name in names:
        if name in metrics and not is_plumbing_metric(name) and A.metric_name_is_addressable(name):
            element_id = A.metric_element_id(sparkplug_id, name)
            updates[element_id] = A.device_metric_value(
                device, element_id, metrics[name], gateway, now=now
            )
    return updates


def _stage_and_push(sparkplug_id: str, metrics: Dict[str, dict], changed=()) -> None:
    """A device's DBIRTH or DDATA: its map, and each metric in `changed`, as VQTs."""
    _push(_device_updates(sparkplug_id, metrics, changed, time.time()))


def _on_device_death(device_id: str, node: str) -> None:
    """DDEATH: the device is OFFLINE, so its map and each metric it holds go Uncertain or Bad."""
    now = time.time()
    _hear_device(device_id, node, "OFFLINE", now)
    if device_id in _watched_prefixes():
        metrics = metrics_for(device_id)
        _push(_device_updates(device_id, metrics, metrics, now))


def _devices_behind(node: str, candidates) -> list:
    """Which of `candidates` connect through this node: by their row, else by their traffic."""
    with _liveness_lock:
        out = []
        for device_id in candidates:
            row = _directory_devices.get(device_id) or {}
            via = row.get("_gateway_sparkplug_id") or (_devices_heard.get(device_id) or {}).get("node")
            if via == node:
                out.append(device_id)
        return out


def _on_node_message(group_id: str, msg_type: str, node: str, metrics: List[dict]) -> None:
    """
    NBIRTH, NDATA or NDEATH: the gateway's status as ingestion writes it. NBIRTH and NDEATH, and an
    NDATA that changes the gateway's live status, stage the gateway's VQT and those of the watched
    devices behind it whose quality changed.
    """
    now = time.time()
    status = "OFFLINE" if msg_type == "NDEATH" else (
        reported_gateway_status(group_id, node, metrics) or "ONLINE"
    )
    before = _staging_gateway(node)
    _hear_gateway(node, group_id, status, now)
    watched = _watched_prefixes()
    if not watched:
        return
    after = _staging_gateway(node)
    if msg_type == "NDATA" and A.gateway_live_status(before, now) == A.gateway_live_status(after, now):
        return
    updates = {}
    if node in watched:
        group = after.get("sparkplug_group") or group_id
        updates[node] = A.gateway_value(dict(after, sparkplug_group=group), now)
    for device_id in _devices_behind(node, watched):
        device, _ = _staging_rows(device_id)
        metrics = metrics_for(device_id)
        was = A.device_value(device, metrics, before, now=now)["quality"]
        if A.device_value(device, metrics, after, now=now)["quality"] != was:
            updates.update(_device_updates(device_id, metrics, metrics, now))
    _push(updates)


# =================================================================================================
# SSE
# =================================================================================================
_streams: Dict[str, "SseChannel"] = {}
_streams_lock = threading.RLock()


class SseChannel:
    """
    One open SSE response, writing HTTP/1.1 chunked frames.

    The chunked framing is done here rather than by the handler because the body is unbounded and so
    has no Content-Length -- and under HTTP/1.1 a response with neither leaves the client waiting for
    a close that never comes.

    ONLY THE STREAM'S OWN HANDLER THREAD WRITES (`send`, `keepalive`, `finish`). Every other thread
    -- the MQTT thread, a displacing stream, a delete -- calls `wake()` or `close()`, which only
    signal. A client that stops reading then stalls its own thread until the send timeout, and
    nothing else.
    """

    def __init__(self, handler: BaseHTTPRequestHandler):
        self.handler = handler
        # Set once the response has ended, cleanly or not; nothing is written after it.
        self.closed = threading.Event()
        # True only when the terminating chunk went out, so the connection can serve a next request.
        self.ended_cleanly = False
        self.close_requested = threading.Event()
        # The wake signal is a socket pair so the handler's `select` can wait on the client and on
        # wakes at once. `_wake_lock` stops a late wake writing to a descriptor `release()` freed.
        self._wake_r, self._wake_w = socket.socketpair()
        self._wake_r.setblocking(False)
        self._wake_w.setblocking(False)
        self._wake_lock = threading.Lock()
        self._released = False

    # -- any thread ------------------------------------------------------------------------------
    def wake(self) -> None:
        """Ask the handler thread to drain the queue. Never blocks: a full pair means one is due."""
        with self._wake_lock:
            if self._released:
                return
            try:
                self._wake_w.send(b"\0")
            except OSError:
                pass

    def close(self) -> None:
        """Ask the handler thread to end the response cleanly."""
        self.close_requested.set()
        self.wake()

    # -- the stream's handler thread only --------------------------------------------------------
    @property
    def wake_socket(self) -> socket.socket:
        return self._wake_r

    def consume_wakes(self) -> None:
        try:
            while self._wake_r.recv(4096):
                pass
        except OSError:
            # BlockingIOError: every pending wake has been read.
            pass

    def _write(self, text: str) -> bool:
        if self.closed.is_set():
            return False
        data = text.encode("utf-8")
        try:
            self.handler.wfile.write(b"%X\r\n" % len(data) + data + b"\r\n")
            self.handler.wfile.flush()
            return True
        except (OSError, ValueError):
            # OSError includes a reset, a broken pipe and the send timeout (TimeoutError).
            self.closed.set()
            return False

    def send(self, payload) -> bool:
        return self._write(f"data: {json.dumps(payload, default=str)}\n\n")

    def keepalive(self) -> bool:
        # An SSE comment. Keeps intermediaries from timing the connection out without being
        # delivered to the client as an event.
        return self._write(": keep-alive\n\n")

    def finish(self) -> None:
        """
        End the chunked response cleanly, then mark it closed.

        THE TERMINATING ZERO-LENGTH CHUNK IS THE POINT. When a second stream displaces this one the
        spec says "the previously connected client will receive an SSE stream close with NO ERROR" --
        so simply dropping the socket is wrong: the client sees a truncated chunked body and reports
        a network fault for what was an orderly, expected handover.
        """
        if self.closed.is_set():
            return
        try:
            self.handler.wfile.write(b"0\r\n\r\n")
            self.handler.wfile.flush()
            self.ended_cleanly = True
        except (OSError, ValueError):
            pass
        self.closed.set()

    def release(self) -> None:
        with self._wake_lock:
            self._released = True
            self._wake_r.close()
            self._wake_w.close()


def _wake_stream(sub) -> None:
    """Tell this subscription's open stream, if any, that its queue has something to send."""
    with _streams_lock:
        channel = _streams.get(sub.subscription_id)
    if channel is not None:
        channel.wake()


def _detach_stream(sub, only_if=None) -> None:
    """
    Close this subscription's stream and mark it closed in the registry.

    `only_if` GUARDS AGAINST A DISPLACED STREAM CLOSING ITS OWN REPLACEMENT. When a second stream
    opens, the first is closed here and its handler thread is still parked in the wait loop; when
    that thread finally unwinds it runs this in a `finally`. Without the identity check it would pop
    whatever is registered under the subscription id -- by then the SECOND channel -- and close a
    perfectly healthy stream that had just displaced it. The client would see a stream that opened,
    worked, and died a keepalive interval later for no reason it could observe.
    """
    with _streams_lock:
        current = _streams.get(sub.subscription_id)
        if only_if is not None and current is not only_if:
            # Already displaced. The replacement owns the subscription now; leave it alone.
            return
        channel = _streams.pop(sub.subscription_id, None)
    if channel:
        channel.close()
    registry.close_stream(sub)


def _on_registry_stream_close(sub) -> None:
    _detach_stream(sub)


registry.on_stream_close = _on_registry_stream_close


def _serve_stream(req, sub, backlog: List[dict], bearer: str, caller: "Caller",
                  emptied: bool = False) -> None:
    """
    Answer `/subscriptions/stream` on this handler thread, which is the only one that writes to it.

    It ends when the client disconnects, when another stream or a delete displaces it, when a write
    cannot finish inside SSE_SEND_TIMEOUT_SECONDS, at the token's `exp`, when the token or the
    owner's view fails the re-check made on every keepalive tick, or once the last monitored
    element has left that view (`emptied`: already at open). All but the first and third end
    cleanly, with the terminating chunk, and only a clean end leaves the connection open for a
    next request.

    It sends the QUEUE, never the live value, because the queue is the one source of ordering.
    Delivered means discarded: SSE is at-most-once, so a later `/sync` must not re-deliver it.
    """
    conn = req.connection
    try:
        channel = SseChannel(req)
    except OSError:
        # No stream was opened, so `/sync` must work again rather than answer 409 forever.
        registry.close_stream(sub)
        raise
    with _streams_lock:
        existing = _streams.get(sub.subscription_id)
        if existing:
            existing.close()
        _streams[sub.subscription_id] = channel

    try:
        conn.settimeout(SSE_SEND_TIMEOUT_SECONDS)
        req.send_response(200)
        req.send_header("Content-Type", "text/event-stream")
        req.send_header("Cache-Control", "no-cache")
        req.send_header("Connection", "keep-alive")
        # Chunked rather than a Content-Length: the body is unbounded. HTTP/1.1 without either
        # would make the client wait for a close that never comes.
        req.send_header("Transfer-Encoding", "chunked")
        req.end_headers()

        # Plus anything staged before the channel was registered, whose wake found no channel.
        batches = backlog + registry.drain(sub)
        next_tick = time.monotonic() + SSE_KEEPALIVE_SECONDS
        expires = _monotonic_deadline(caller.expires_at)
        while True:
            for batch in batches:
                if not channel.send(batch["updates"]):
                    return
            if emptied:
                channel.finish()
                return
            # WAIT ON THE SOCKET, NOT ON THE CLOCK, so an abandoned stream frees this thread at
            # once rather than at the next keepalive (README.md -> "Subscriptions", rule 4). A
            # readable stream socket means EOF: the request body was consumed at dispatch.
            try:
                ready, _, _ = select.select(
                    [conn, channel.wake_socket], [], [],
                    max(0.0, min(next_tick, expires) - time.monotonic()),
                )
            except (OSError, ValueError):
                return
            if conn in ready:
                return
            if channel.close_requested.is_set() or time.monotonic() >= expires:
                channel.finish()
                return
            if time.monotonic() >= next_tick:
                # The token bypasses its cache, so a revoked one loses its stream within one tick.
                # The view is checked before this pass drains, so nothing it withdrew is sent.
                try:
                    expires = _monotonic_deadline(_authenticate(bearer, fresh=True).expires_at)
                    emptied = _withdraw_hidden(sub, bearer)
                except (Problem, SubscriptionError, requests.RequestException):
                    channel.finish()
                    return
                # The reaper treats an open stream as activity. The comment frame still goes out
                # when idle: intermediaries time out a silent connection.
                registry.touch(sub)
                if not emptied and not channel.keepalive():
                    return
                next_tick = time.monotonic() + SSE_KEEPALIVE_SECONDS
            batches = []
            if channel.wake_socket in ready:
                # Consumed before the drain, so a wake landing after the drain is not lost.
                channel.consume_wakes()
                batches = registry.drain(sub)
    except OSError:
        # The headers could not be written: the client left before the stream began.
        pass
    finally:
        _detach_stream(sub, channel)
        channel.release()
        if channel.ended_cleanly:
            conn.settimeout(req.timeout)
        else:
            # A partial chunk, or a client already gone: the connection cannot take another request.
            req.close_connection = True


# =================================================================================================
# Authentication (README.md -> "Security")
# =================================================================================================
# Every route but these is authenticated in `_dispatch` before its handler runs.
UNAUTHENTICATED_ROUTES = frozenset({"GET /info"})
# Granted to `authenticated` and `service_role`, not `anon`. Calling it as the caller costs no table
# read and succeeds only when PostgREST accepts the token's signature and `exp` and the pre-request
# hook `auth_pre_request()` finds neither its jti nor its sub revoked. It must stay plpgsql and not
# IMMUTABLE: a call the planner folds away skips its EXECUTE check in PostgREST's reused plans.
AUTH_PROBE_PATH = "rpc/i3x_auth_probe"
# A success is reused for at most this long, and never past the token's `exp`. A refusal is never
# stored, and a fresh refusal evicts the stored success.
AUTH_CACHE_SECONDS = 15.0
# Keyed on a client-controlled header, so bounded and evicted least-recently-used.
AUTH_CACHE_MAX = 1024


class Caller:
    """An accepted token: the principal its subscriptions belong to, its `exp` and its `jti`."""

    __slots__ = ("principal", "expires_at", "jti")

    def __init__(self, principal: str, expires_at: Optional[float], jti: Optional[str] = None):
        self.principal = principal
        self.expires_at = expires_at
        self.jti = jti


_auth_cache: "OrderedDict[str, tuple]" = OrderedDict()
_auth_lock = threading.Lock()


def _credential_key(bearer: str) -> str:
    # A digest, so the cache and the principal of a token with no `sub` never hold the token itself.
    return hashlib.sha256(bearer.encode("utf-8")).hexdigest()


def _unverified_claims(bearer: str) -> dict:
    """
    The JWT payload, decoded WITHOUT verifying the signature: `{}` for anything that is not a JWT.
    Trusted only once `_probe` has accepted the token, or to refuse one whose `exp` has passed.
    """
    scheme, _, rest = bearer.strip().partition(" ")
    token = rest.strip() if scheme.lower() == "bearer" else bearer.strip()
    parts = token.split(".")
    if len(parts) != 3:
        return {}
    try:
        claims = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
    except ValueError:
        return {}
    return claims if isinstance(claims, dict) else {}


def _principal(bearer: str, claims: dict) -> str:
    """The token's `sub`. A credential with none (an `sb_` key) is its own principal."""
    sub = claims.get("sub")
    if isinstance(sub, str) and sub:
        return sub
    return "credential:" + _credential_key(bearer)


def _expiry(claims: dict) -> Optional[float]:
    exp = claims.get("exp")
    if isinstance(exp, (int, float)) and not isinstance(exp, bool):
        return float(exp)
    return None


def _token_id(claims: dict) -> Optional[str]:
    """The token's `jti`: a service token carries one; a person's session and an `sb_` key do not."""
    jti = claims.get("jti")
    return jti if isinstance(jti, str) and jti else None


def _monotonic_deadline(expires_at: Optional[float]) -> float:
    if expires_at is None:
        return float("inf")
    return time.monotonic() + (expires_at - time.time())


def _unauthenticated() -> str:
    """The sentence a 401 ends with: what this server answers without a token."""
    if MCP.enabled:
        return (f"Only GET /info and the MCP endpoint's metadata (GET {M.METADATA_PATHS[0]}) "
                "are unauthenticated.")
    return "Only GET /info is unauthenticated."


def _probe(bearer: str) -> None:
    """One PostgREST call carrying the caller's token. Raises Problem 401 if it is refused."""
    pg = PostgrestClient(bearer)
    resp = requests.get(f"{pg.base}/{AUTH_PROBE_PATH}", headers=pg._headers(), timeout=pg.timeout)
    if resp.status_code in (401, 403):
        try:
            message = str(resp.json().get("message") or "")
        except (ValueError, AttributeError):
            message = ""
        if not message or message.startswith("permission denied"):
            # What PostgREST says to the anon role: no user or service token was presented.
            message = "a user or service access token is required"
        raise Problem(
            401,
            "Unauthorized",
            f"The data layer refused this token: {message[:200]}. {_unauthenticated()}",
        )
    if not resp.ok:
        raise Problem(
            502,
            "Bad Gateway",
            f"The token could not be checked ({resp.status_code} from the data layer).",
        )


def _forget(key: str) -> None:
    with _auth_lock:
        _auth_cache.pop(key, None)


def _authenticate(bearer: str, fresh: bool = False) -> Caller:
    """
    Accept the token or raise Problem. `fresh` skips the cache: an open stream's re-check. Every
    acceptance, cached or not, is a use of the token (`token_use`).
    """
    key = _credential_key(bearer)
    if not fresh:
        with _auth_lock:
            hit = _auth_cache.get(key)
            cached = hit[1] if hit is not None and hit[0] > time.monotonic() else None
            if cached is not None:
                _auth_cache.move_to_end(key)
        if cached is not None:
            token_use.note(bearer, cached.jti)
            return cached

    claims = _unverified_claims(bearer)
    expires_at = _expiry(claims)
    try:
        if expires_at is not None and expires_at <= time.time():
            # Refused on this server's clock too, so a stream and a request agree on the moment.
            raise Problem(
                401, "Unauthorized", f"This token has expired. {_unauthenticated()}"
            )
        _probe(bearer)
    except Problem:
        _forget(key)
        raise

    caller = Caller(_principal(bearer, claims), expires_at, _token_id(claims))
    keep = AUTH_CACHE_SECONDS
    if expires_at is not None:
        keep = min(keep, expires_at - time.time())
    if keep > 0:
        with _auth_lock:
            _auth_cache[key] = (time.monotonic() + keep, caller)
            _auth_cache.move_to_end(key)
            while len(_auth_cache) > AUTH_CACHE_MAX:
                _auth_cache.popitem(last=False)
    token_use.note(bearer, caller.jti)
    return caller


# =================================================================================================
# When a token was last used (README.md -> "Security")
# =================================================================================================
# Called as the caller once `_authenticate` has accepted the token, so the database reads the jti
# from the verified token and records only one it minted. A POST: PostgREST runs a GET read-only.
TOKEN_USE_PATH = "rpc/record_service_token_use"
# One call per jti per hour per process. The database keeps the hour too, so another replica's call
# in the same hour writes nothing.
TOKEN_USE_HOUR_SECONDS = 3600
# The (jti, hour) pairs already queued. Bounded and evicted least-recently-used, as the auth cache.
TOKEN_USE_SEEN_MAX = 4096
# Uses waiting for the recorder thread. When it is full a use is dropped and counted, so a slow
# database never holds a request, and a later request in the same hour queues it again.
TOKEN_USE_QUEUE_MAX = 256
TOKEN_USE_TIMEOUT_SECONDS = 5.0


def _post_token_use(bearer: str) -> None:
    """One call to TOKEN_USE_PATH carrying the caller's token. Raises on anything but a 2xx."""
    pg = PostgrestClient(bearer, timeout=TOKEN_USE_TIMEOUT_SECONDS)
    resp = requests.post(f"{pg.base}/{TOKEN_USE_PATH}", json={}, headers=pg._headers(),
                         timeout=pg.timeout)
    if not resp.ok:
        raise RuntimeError(f"{resp.status_code} from the data layer: {resp.text[:200]}")


class TokenUseRecorder:
    """
    Records that a token with a `jti` was used, off the request path.

    A request pays only for `note()`: a lookup under a lock and, once per jti per hour, a put on a
    bounded queue. One thread (`run`) makes the calls. A failure is counted and logged once, until
    a call succeeds again, and never reaches a request. The queue holds a bearer only until the
    thread sends it.
    """

    def __init__(self, post=_post_token_use, clock=time.time,
                 queue_max: int = TOKEN_USE_QUEUE_MAX, seen_max: int = TOKEN_USE_SEEN_MAX):
        self._post = post
        self._clock = clock
        self._queue: "queue.Queue[str]" = queue.Queue(maxsize=queue_max)
        self._seen: "OrderedDict[tuple, None]" = OrderedDict()
        self._seen_max = seen_max
        self._lock = threading.Lock()
        self._failing = False
        self.recorded = 0
        self.dropped = 0
        self.failed = 0

    def note(self, bearer: str, jti: Optional[str]) -> None:
        """Queue this token's use, unless this hour's is queued already."""
        if not jti:
            return
        key = (jti, int(self._clock() // TOKEN_USE_HOUR_SECONDS))
        with self._lock:
            if key in self._seen:
                self._seen.move_to_end(key)
                return
            self._seen[key] = None
            while len(self._seen) > self._seen_max:
                self._seen.popitem(last=False)
        try:
            self._queue.put_nowait(bearer)
        except queue.Full:
            with self._lock:
                self._seen.pop(key, None)
                self.dropped += 1

    def queued(self) -> int:
        return self._queue.qsize()

    def record_next(self, timeout: Optional[float] = None) -> bool:
        """Make the next queued call. False when none arrived within `timeout`."""
        try:
            bearer = self._queue.get(timeout=timeout)
        except queue.Empty:
            return False
        try:
            self._post(bearer)
        except Exception as exc:  # noqa: BLE001 -- whatever failed, the request is not told
            with self._lock:
                self.failed += 1
                first, self._failing = not self._failing, True
            if first:
                logger.warning("Last Used could not be recorded (%s); later failures are counted, "
                               "not logged, until one succeeds", exc)
        else:
            with self._lock:
                self.recorded += 1
                recovered, self._failing = self._failing, False
            if recovered:
                logger.info("Last Used is recorded again (%d failed in all)", self.failed)
        return True

    def run(self) -> None:
        while True:
            self.record_next()


token_use = TokenUseRecorder()


def start_token_use_recorder():
    threading.Thread(target=token_use.run, name="token-use", daemon=True).start()


# =================================================================================================
# HTTP
# =================================================================================================
class Problem(Exception):
    def __init__(self, status: int, title: str, detail: str):
        super().__init__(detail)
        self.status = status
        self.title = title
        self.detail = detail


def _require_element_ids(body: dict, required: bool = True) -> list:
    """
    The `elementIds` array from a bulk request body, validated and capped.

    ONE HELPER FOR EVERY BULK ENDPOINT, because the cap is only worth having if it is not possible
    to add a sixth handler that forgets it -- the same argument main/index.ts makes for its function
    allow-list.

    `required=False` for the two type endpoints, where an absent array means "all of them" and is a
    documented shorthand rather than a malformed request. An array that IS present is capped either
    way: "all types" is bounded by the schema count, a caller-supplied list is not.
    """
    wanted = body.get("elementIds")
    if wanted is None and not required:
        return []
    if not isinstance(wanted, list):
        raise Problem(400, "Bad Request", "elementIds array is required.")
    _cap_bulk(wanted, "elementIds")
    if not all(isinstance(eid, str) for eid in wanted):
        # An object or array here is unhashable, and would be a 500 at the first lookup.
        raise Problem(400, "Bad Request", "elementIds must be an array of strings.")
    return wanted


def _int_field(body: dict, name: str, default: int, minimum: int) -> int:
    """
    An integer body field of at least `minimum`, or `default` when absent or null. Anything else
    is a 400: JSON `true` is refused although Python counts it as 1, and `2.0` is taken as 2.
    """
    value = body.get(name)
    if value is None:
        return default
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise Problem(
            400,
            "Bad Request",
            f"{name} must be an integer of {minimum} or more; got {json.dumps(value)}.",
        )
    return value


def _max_depth(body: dict) -> int:
    """`maxDepth`: 1 (the default) is the object alone, 0 is unbounded, N descends N-1 levels."""
    return _int_field(body, "maxDepth", 1, 0)


def _cap_bulk(entries: list, field: str) -> list:
    """
    Refuse a caller-supplied batch larger than the cap.

    SEPARATE FROM THE SHAPE CHECK because two different shapes arrive: the bulk read endpoints take
    `elementIds`, and subscription registration takes either that or an `objects` array of
    dictionaries. Both are unbounded lists from an authenticated-but-otherwise-unprivileged caller,
    and the registration one is the more expensive -- it does not merely answer, it ADDS TO
    PER-CLIENT STATE that outlives the request and that every later poll is evaluated against.
    """
    if len(entries) > MAX_BULK_ELEMENT_IDS:
        raise Problem(
            400,
            "Bad Request",
            f"{field} names {len(entries)} elements; this server accepts at most "
            f"{MAX_BULK_ELEMENT_IDS} per request. Split the batch -- results are paired to "
            f"requests by position, so a truncated answer would be mis-read rather than short.",
        )
    return entries


def _require_client_id(body: dict) -> str:
    client_id = body.get("clientId")
    if not isinstance(client_id, str) or not client_id:
        # A spec MUST: "A request that omits clientId is malformed and the server MUST reject it
        # with 400 Bad Request." Defaulting it would silently merge every anonymous caller's
        # subscriptions into one namespace.
        raise Problem(400, "Bad Request", "clientId is required on every subscription request.")
    return client_id


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def version_string(self):
        """The Server header names the service and no versions; GET /info carries serverVersion."""
        return "aber-i3x"

    def end_headers(self):
        """
        Every response ends its headers here: the JSON answers, the stream, and send_error's. So an
        error reaches a browser client as its status, where one without CORS headers would be
        discarded and reported as a CORS failure.
        """
        if STRICT_TRANSPORT_SECURITY:
            self.send_header("Strict-Transport-Security", STRICT_TRANSPORT_SECURITY)
        if CORS_ORIGINS:
            self.send_header("Vary", "Origin")
            origin = self._allowed_origin()
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
        super().end_headers()

    def _allowed_origin(self) -> Optional[str]:
        """
        The allow-list's own entry for the request's Origin, or None: the header carries the
        configured string, never the request's. send_error may run before headers parse.
        """
        headers = getattr(self, "headers", None)
        origin = headers.get("Origin") if headers is not None else None
        return next((o for o in CORS_ORIGINS if o == origin), None)

    # -- plumbing ----------------------------------------------------------------------------
    def log_message(self, fmt, *args):
        logger.debug("%s - %s", self.address_string(), fmt % args)

    def _read_body(self) -> None:
        """
        Consume the request body BEFORE any handler runs, and before any early refusal.

        THE BODY MUST ALWAYS BE READ, even on a 400 or 401. `protocol_version = "HTTP/1.1"` means
        keep-alive, so an unread body stays in the socket and the next request on that connection
        starts parsing mid-JSON. The server then answers `501 Unsupported method '<garbage>'` with
        BaseHTTPRequestHandler's HTML error page -- and the failure lands on whichever request came
        NEXT, not on the one that skipped the read. That is how a missing `clientId` on one call
        turned into "POST /subscriptions: response is not valid JSON" on another.
        """
        self._raw_body = b""
        length = int(self.headers.get("Content-Length") or 0)
        if length > 0:
            self._raw_body = self.rfile.read(length)

    def _body(self) -> dict:
        if not getattr(self, "_raw_body", b""):
            return {}
        try:
            body = json.loads(self._raw_body.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError):
            raise Problem(400, "Bad Request", "Request body is not valid JSON.")
        if not isinstance(body, dict):
            raise Problem(400, "Bad Request", "Request body must be a JSON object.")
        return body

    def _query(self) -> dict:
        from urllib.parse import parse_qs, urlparse

        return {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}

    def _send(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, default=str).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        # "When i3X requests include Accept-Encoding: gzip, servers MUST respond with
        # Content-Encoding: gzip." A MUST, and the conformance suite has a dedicated check for it.
        if "gzip" in (self.headers.get("Accept-Encoding") or "").lower():
            buf = io.BytesIO()
            # zlib's default level. GzipFile's own, 9, takes about five times as long on a large
            # address space for a response only a fifth smaller.
            with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=6) as gz:
                gz.write(raw)
            raw = buf.getvalue()
            headers["Content-Encoding"] = "gzip"
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _ok(self, result, status: int = 200, detail: Optional[dict] = None) -> None:
        payload = {"success": True, "result": result}
        if detail:
            payload["responseDetail"] = detail
        self._send(status, payload)

    def _bulk(self, results: List[dict], detail: Optional[dict] = None) -> None:
        # A bulk response is 200 with per-item success, even when items failed: the request itself
        # succeeded. `success` at the top is the AND of the items, which is what the suite checks.
        # `detail` is a server limit's 206 (`_Partial`), and its status becomes the response's.
        payload = {"success": all(r.get("success") for r in results), "results": results}
        if detail:
            payload["responseDetail"] = detail
        self._send(detail["status"] if detail else 200, payload)

    def _fail(self, status: int, title: str, detail: str) -> None:
        self._send(
            status,
            {
                "success": False,
                "responseDetail": {"title": title, "status": status, "detail": detail},
            },
        )

    def _bearer(self) -> str:
        auth = self.headers.get("Authorization") or ""
        if not auth.strip():
            raise Problem(
                401,
                "Unauthorized",
                f"Authorization header is required. {_unauthenticated()}",
            )
        return auth

    def _pg(self) -> PostgrestClient:
        return PostgrestClient(self._bearer())

    # -- dispatch ----------------------------------------------------------------------------
    def do_GET(self):
        if not self._mcp("GET"):
            self._dispatch("GET")

    def do_POST(self):
        if not self._mcp("POST"):
            self._dispatch("POST")

    def do_PUT(self):
        if not self._mcp("PUT"):
            self._dispatch("PUT")

    def do_DELETE(self):
        # The MCP endpoint's 405; anywhere else, the 501 the server answered before it had a DELETE.
        if not self._mcp("DELETE"):
            self.send_error(501, "Unsupported method ('DELETE')")

    def _mcp(self, method: str) -> bool:
        """
        The MCP endpoint and its metadata, or False for any other path. Answered 404 unless the
        endpoint is switched on (`I3X_MCP_ENABLED`).
        """
        path = self.path.split("?", 1)[0]
        if path not in MCP_PATHS:
            return False
        self._read_body()
        host = self.headers.get("Host")
        if not MCP.enabled:
            reply = M.Reply(404, {"error": "This server's MCP endpoint is switched off."})
        elif method == "OPTIONS":
            self.send_response(204)
            if self._allowed_origin():
                self.send_header("Access-Control-Allow-Methods", "POST" if path == M.PATH else "GET")
                self.send_header("Access-Control-Allow-Headers", MCP_ALLOW_HEADERS)
                self.send_header("Access-Control-Max-Age", str(CORS_MAX_AGE_SECONDS))
            self.end_headers()
            return True
        elif path != M.PATH:
            reply = (M.Reply(200, M.protected_resource_metadata(MCP, host)) if method == "GET"
                     else M.Reply(405, {"error": "The metadata is read with GET."}, {"Allow": "GET"}))
        elif not M.allowed_origin(self.headers.get("Origin"), CORS_ORIGINS):
            reply = M.origin_refusal()
        elif method != "POST":
            reply = M.method_not_allowed()
        else:
            try:
                reply = M.handle_post(M.Exchange(
                    config=MCP, headers={k.lower(): v for k, v in self.headers.items()},
                    body=self._raw_body, authenticate=_mcp_authenticate, reader_for=ToolReader,
                    links=T.Links(DASHBOARD_URL), limits=MCP_LIMITS, host=host))
            except Problem as exc:
                reply = M.Reply(exc.status, {"error": exc.detail})
            except Exception:  # noqa: BLE001
                logger.exception("unhandled error on the MCP endpoint")
                reply = M.Reply(500, {"error": "The MCP endpoint failed on this request."})
        raw = b"" if reply.body is None else json.dumps(reply.body, default=str).encode("utf-8")
        self.send_response(reply.status)
        for key, value in reply.headers.items():
            self.send_header(key, value)
        if self._allowed_origin():
            self.send_header("Access-Control-Expose-Headers", "WWW-Authenticate")
        if raw:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if raw:
            self.wfile.write(raw)
        return True

    def do_OPTIONS(self):
        """
        A CORS preflight, answered 204 on every /v1 path without authentication: a browser sends
        it with no credentials. An unknown path is the real request's 404, which then reaches the
        client.
        """
        if self._mcp("OPTIONS"):
            return
        self._read_body()
        if self._v1_path() is None:
            return
        self.send_response(204)
        if self._allowed_origin():
            self.send_header("Access-Control-Allow-Methods", CORS_ALLOW_METHODS)
            self.send_header("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS)
            self.send_header("Access-Control-Max-Age", str(CORS_MAX_AGE_SECONDS))
        self.end_headers()

    def _v1_path(self) -> Optional[str]:
        """The path without query or trailing slash; None once one outside /v1 has its 404."""
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        if not path.startswith("/v1/") and path != "/v1":
            self._fail(
                404,
                "Not Found",
                f"Unknown path {path} -- i3X endpoints are prefixed with /v1 (spec: Versioning).",
            )
            return None
        return path

    def _dispatch(self, method: str) -> None:
        self._read_body()
        path = self._v1_path()
        if path is None:
            return
        route = f"{method} {path[3:] or '/'}"
        handler = ROUTES.get(route)
        if handler is None:
            self._fail(404, "Not Found", f"No such i3X endpoint: {route}")
            return
        # Reset per request: a keep-alive connection reuses this handler for the next one.
        self.caller = None
        try:
            if route not in UNAUTHENTICATED_ROUTES:
                self.caller = _authenticate(self._bearer())
            handler(self)
        except Problem as exc:
            self._fail(exc.status, exc.title, exc.detail)
        except SubscriptionError as exc:
            self._fail(exc.status, exc.title, exc.detail)
        except requests.RequestException as exc:
            logger.warning("upstream error: %s", exc)
            self._fail(502, "Bad Gateway", f"Upstream data layer unreachable: {exc}")
        except Exception as exc:  # noqa: BLE001
            logger.exception("unhandled error on %s", route)
            self._fail(500, "Internal Server Error", str(exc))


# =================================================================================================
# Handlers
# =================================================================================================
def h_info(req: Handler) -> None:
    """MUST NOT require authentication -- it is also the health check."""
    req._ok(
        {
            "specVersion": SPEC_VERSION,
            "serverVersion": SERVER_VERSION,
            "serverName": SERVER_NAME,
            "capabilities": {
                "query": {"history": True},
                # Declared false AND not implemented. See the module docstring: the capability flag
                # and the 405 are two statements of one decision, and a client that trusts the flag
                # and a client that probes the verb must reach the same conclusion.
                "update": {"current": False, "history": False},
                "subscribe": {"stream": True},
            },
        }
    )


def h_namespaces(req: Handler) -> None:
    req._ok(A.namespaces(_build_types(_load_address_space(req._pg()))))


def _in_namespace(req: Handler, types: List[dict]) -> List[dict]:
    """`?namespaceUri=` keeps the types in that namespace; one that serves nothing gives []."""
    uri = req._query().get("namespaceUri")
    return [t for t in types if t["namespaceUri"] == uri] if uri else types


def h_objecttypes(req: Handler) -> None:
    req._ok(_in_namespace(req, _build_types(_load_address_space(req._pg()))))


def h_objecttypes_query(req: Handler) -> None:
    body = req._body()
    wanted = _require_element_ids(body, required=False)
    types = {t["elementId"]: t for t in _build_types(_load_address_space(req._pg()))}
    if not wanted:
        req._ok(list(types.values()))
        return
    req._bulk(
        [
            {"success": True, "elementId": eid, "result": types[eid]}
            if eid in types
            else {
                "success": False,
                "elementId": eid,
                "responseDetail": {
                    "title": "Not Found",
                    "status": 404,
                    "detail": f"No object type {eid!r}.",
                },
            }
            for eid in wanted
        ]
    )


def h_relationshiptypes(req: Handler) -> None:
    req._bearer()
    req._ok(_in_namespace(req, A.relationship_types()))


def h_relationshiptypes_query(req: Handler) -> None:
    req._bearer()
    wanted = _require_element_ids(req._body(), required=False)
    types = {t["elementId"]: t for t in A.relationship_types()}
    if not wanted:
        req._ok(list(types.values()))
        return
    req._bulk(
        [
            {"success": True, "elementId": eid, "result": types[eid]}
            if eid in types
            else {
                "success": False,
                "elementId": eid,
                "responseDetail": {
                    "title": "Not Found",
                    "status": 404,
                    "detail": f"No relationship type {eid!r}.",
                },
            }
            for eid in wanted
        ]
    )


def _strip_metadata(obj: dict, include: bool) -> dict:
    """`metadata` is returned only when asked for -- it is the expensive half of an Object."""
    if include:
        return obj
    return {k: v for k, v in obj.items() if k != "metadata"}


def _not_found(element_id: str, kind: str) -> dict:
    return {
        "success": False,
        "elementId": element_id,
        "responseDetail": {
            "title": "Not Found",
            "status": 404,
            "detail": "No %s %r visible to this caller." % (kind, element_id),
        },
    }


def h_objects(req: "Handler") -> None:
    query = req._query()
    objects = _build_objects(_load_address_space(req._pg()))
    items = list(objects.values())
    type_filter = query.get("typeElementId")
    if type_filter:
        items = [o for o in items if o["typeElementId"] == type_filter]
    if query.get("root") == "true":
        # Exactly one object has `parentId: null` -- the synthetic site. Everything else hangs off
        # it, including Unassigned, which is what stops a device with no cell becoming a second root.
        items = [o for o in items if o["parentId"] is None]
    include_metadata = query.get("includeMetadata") == "true"
    req._ok([_strip_metadata(o, include_metadata) for o in items])


def h_objects_list(req: "Handler") -> None:
    body = req._body()
    wanted = _require_element_ids(body)
    include_metadata = body.get("includeMetadata") is True
    objects = _build_objects(_load_address_space(req._pg()))
    # Bulk results MUST come back in the order requested -- the suite has a dedicated check
    # (`badbulk`), because a client pairing responses to requests positionally would otherwise
    # mis-attribute every value in the batch.
    req._bulk(
        [
            {
                "success": True,
                "elementId": eid,
                "result": _strip_metadata(objects[eid], include_metadata),
            }
            if eid in objects
            else _not_found(eid, "object")
            for eid in wanted
        ]
    )


def h_objects_related(req: "Handler") -> None:
    """
    Edges out of each requested object, as `{sourceRelationship, object}` pairs.

    Bulk over `elementIds`, not a single `elementId`: relationship traversal is the expensive
    operation in a browse client, and answering one element per round trip is what makes an
    exploratory UI feel slow against a remote server.
    """
    body = req._body()
    wanted = _require_element_ids(body)
    wanted_type = body.get("relationshipType")
    include_metadata = body.get("includeMetadata") is True
    objects = _build_objects(_load_address_space(req._pg()))

    results = []
    for eid in wanted:
        obj = objects.get(eid)
        if obj is None:
            results.append(_not_found(eid, "object"))
            continue
        edges = []
        rels = (obj.get("metadata") or {}).get("relationships") or {}
        for rel_name, targets in rels.items():
            if wanted_type and rel_name != wanted_type:
                continue
            for target in targets:
                if target in objects:
                    edges.append(
                        {
                            "sourceRelationship": rel_name,
                            "object": _strip_metadata(objects[target], include_metadata),
                        }
                    )
        results.append({"success": True, "elementId": eid, "result": edges})
    req._bulk(results)


def _component_ids(objects, element_id: str, budget) -> list:
    """Flat list of HasComponent descendants within the depth budget. `budget < 0` is unbounded."""
    out, seen = [], set()

    def walk(eid: str, remaining) -> None:
        if remaining == 0:
            return
        obj = objects.get(eid) or {}
        rels = (obj.get("metadata") or {}).get("relationships") or {}
        for child in rels.get("HasComponent", []):
            if child in seen or child not in objects:
                continue
            seen.add(child)
            out.append(child)
            walk(child, remaining if remaining < 0 else remaining - 1)

    walk(element_id, budget)
    return out


# The most devices one `telemetry_latest` read names, and the most rows it takes. The view is one
# row per series, so a read is bounded by those devices' series; one that comes back full may have
# stopped short, and its devices are read again on their next request.
FILL_DEVICES_PER_READ = 50
FILL_MAX_ROWS = 5000
# The Sparkplug datatypes served as integers; the historian stores them in `val_double`.
INTEGER_DATATYPES = frozenset({1, 2, 3, 4, 5, 6, 7, 8, 13})

# Devices whose cache has been filled from `telemetry_latest` since this process started. Keyed by
# rows the caller could read, so bounded by the Directory.
_filled: set = set()
_filled_lock = threading.Lock()


def _stored_value(row: dict, datatype):
    """A `telemetry_latest` row's reading as the MQTT path would serve it: integers as integers."""
    value = _sample_value(row)
    if isinstance(value, float) and value.is_integer() and datatype in INTEGER_DATATYPES:
        return int(value)
    return value


def _fill_from_historian(pg: PostgrestClient, space: dict, objects, device_ids) -> set:
    """
    Seed the value cache with each device's components it lacks, from `telemetry_latest` read as
    the caller, once per device per process: Sparkplug reports by exception, so a restart would
    otherwise leave a slow metric empty until it next changes. A component the device's last DBIRTH
    declared is read from the stored birth too (`_stored_births()`), and the newer of the birth and
    the historian's newest sample, by the device's clock, is served; the sample alone where the birth
    cannot be read. A value already cached is never replaced. Returns the devices whose read failed,
    for which what the cache lacks is Bad.
    """
    missing: Dict[str, set] = {}
    with _filled_lock:
        filled = set(_filled)
    for sid in sorted(set(device_ids) - filled):
        rels = (objects.get(sid, {}).get("metadata") or {}).get("relationships") or {}
        names = {c.partition("/")[2] for c in rels.get("HasComponent", []) if c.startswith(sid + "/")}
        names -= set(metrics_for(sid))
        if names:
            missing[sid] = names
    if not missing:
        return set()
    catalog = {row["name"]: row.get("datatype") for row in _measured_metrics(space)}
    births = _birth_datatypes()
    devices = space.get("_devices_by_sid") or {d["sparkplug_id"]: d for d in space.get("devices") or ()}
    failed, pending = set(), sorted(missing)
    for start in range(0, len(pending), FILL_DEVICES_PER_READ):
        chunk = pending[start:start + FILL_DEVICES_PER_READ]
        try:
            rows = pg.get("telemetry_latest", {
                "select": "asset_id," + TELEMETRY_COLUMNS,
                "asset_id": "in.(" + ",".join(chunk) + ")",
                "limit": str(FILL_MAX_ROWS),
            })
        except (SubscriptionError, requests.RequestException) as exc:
            logger.warning("current values for %d device(s) could not be filled from "
                           "telemetry_latest: %s", len(chunk), getattr(exc, "detail", exc))
            failed.update(chunk)
            continue
        samples = {}
        for row in rows:
            sid, name = row.get("asset_id"), row.get("metric_name")
            if name not in missing.get(sid, ()):
                continue
            datatype = (births.get(sid) or {}).get(name) or catalog.get(name)
            samples[(sid, name)] = (_rfc3339(row.get("time")), {
                "value": _stored_value(row, datatype),
                "timestamp": A.to_rfc3339_utc(row.get("time")),
            })
        # A short read is every series the historian holds for these devices, so a birth can be
        # weighed against it. A full one may have stopped short: its samples are taken as they are,
        # and its devices are read again on their next request.
        complete = len(rows) < FILL_MAX_ROWS
        declared = {}
        for sid in chunk if complete else ():
            names = missing[sid] & set(_declared(devices.get(sid) or {}))
            if names:
                declared[sid] = names
        stated, unfinished, unread = (_stored_births(pg, declared, catalog, births) if declared
                                      else ({}, (), ()))
        failed.update(unread)
        with _values_lock:
            # Where the birth could not be read, `stated` holds nothing of it and the sample is served.
            for (sid, name), (at, entry) in samples.items():
                birth_at, birth = stated.get((sid, name), (None, None))
                if birth_at is not None and at is not None and birth_at > at:
                    entry = birth
                _values.setdefault(sid, {}).setdefault(name, entry)
            for (sid, name), (_, birth) in stated.items():
                if (sid, name) not in samples:
                    _values.setdefault(sid, {}).setdefault(name, birth)
        if complete:
            with _filled_lock:
                _filled.update(set(chunk) - set(unfinished))
    return failed


# The columns a device's birth values are read in, as ingestion writes them.
BIRTH_COLUMNS = "asset_id,metric_name,val_double,val_string,val_bool,datatype,updated_at,stated_at"


def _stored_births(pg: PostgrestClient, wanted: Dict[str, set], catalog: dict,
                   births: dict) -> tuple:
    """
    What each device's stored DBIRTH stated for the components in `wanted` (by device), from its
    `asset_config` rows read as the caller. Returns ({(device, name): (stated, entry)}, the devices
    not read whole, those of them whose read failed). `stated` is the time the device stated the
    value at, by its clock, and None for a row stored before ingestion kept that time: such a row
    is never the newer of it and a sample. An entry's time is `stated`, else when the row was stored.

    An entry is held `doubtful` unless the birth is shown current: the historian's raw samples
    begin before it, so a DDATA since would be there, and it is the device's newest stored birth, so
    no later birth left the metric without a value. A read that comes back full may have stopped
    short of a device's newest birth, so none of it is taken, and its devices are read again next
    request.
    """
    devices = sorted(wanted)
    try:
        rows = pg.get("asset_config", {
            "select": BIRTH_COLUMNS,
            "asset_id": "in.(" + ",".join(devices) + ")",
            "limit": str(FILL_MAX_ROWS),
        })
    except (SubscriptionError, requests.RequestException) as exc:
        # The historian's samples are served without it: usually the newer, and a transient failure
        # must not make a good value Bad. What only the birth holds is Bad until the next request.
        logger.warning("birth values for %d device(s) could not be read from asset_config, so the "
                       "historian's sample is served without choosing the newer of the two: %s",
                       len(devices), getattr(exc, "detail", exc))
        return {}, devices, devices
    if len(rows) >= FILL_MAX_ROWS:
        return {}, devices, ()
    try:
        horizons = pg.get("telemetry_horizons", {"select": "relation,oldest"})
    except (SubscriptionError, requests.RequestException):
        horizons = []
    raw_from = next((_rfc3339(r.get("oldest")) for r in horizons if r.get("relation") == "telemetry"),
                    None)
    # One birth's rows are written in one call, so they share updated_at, which says which birth is
    # the newest. stated_at may differ from metric to metric within it.
    stored = [(row, _rfc3339(row.get("updated_at")), _rfc3339(row.get("stated_at"))) for row in rows]
    newest: Dict[str, datetime] = {}
    for row, at, _ in stored:
        sid = row.get("asset_id")
        if at is not None and (sid not in newest or at > newest[sid]):
            newest[sid] = at
    found = {}
    for row, at, stated in stored:
        sid, name = row.get("asset_id"), row.get("metric_name")
        if name not in wanted.get(sid, ()):
            continue
        datatype = (births.get(sid) or {}).get(name) or row.get("datatype") or catalog.get(name)
        value = _stored_value(row, datatype)
        if value is None:
            continue
        when = stated or at
        entry = {"value": value,
                 "timestamp": A.to_rfc3339_utc(row.get("stated_at") if stated else row.get("updated_at"))}
        if when is None or raw_from is None or when < raw_from or at != newest.get(sid):
            entry["doubtful"] = True
        found[(sid, name)] = (stated, entry)
    return found, (), ()


def _current_value(objects, space: dict, element_id: str, unfilled=frozenset()):
    """
    The bare {value, quality, timestamp} for one object, or None if it is not in the space.
    `unfilled`: devices whose `telemetry_latest` or birth read failed, so what the cache lacks is Bad.
    """
    obj = objects.get(element_id)
    if obj is None:
        return None
    # Built once by _build_objects(); see the note there. Falling back to a fresh index keeps this
    # function correct if it is ever called with a `space` that did not come through that path.
    gateways_by_sid = space.get("_gateways_by_sid") or {g["sparkplug_id"]: g for g in space["gateways"]}
    if element_id in gateways_by_sid:
        return A.gateway_value(_effective_gateway(gateways_by_sid[element_id]))
    devices_by_sid = space.get("_devices_by_sid") or {d["sparkplug_id"]: d for d in space["devices"]}
    if element_id in devices_by_sid:
        device, gateway = _live_rows(space, devices_by_sid[element_id])
        return A.device_value(device, metrics_for(element_id), gateway,
                              unavailable=element_id in unfilled)
    # A device's Nameplate, resolved as the shell's is from the values its metric components serve.
    plate = (space.get("_nameplates_by_eid") or {}).get(element_id)
    if plate is not None:
        sid, row, answering = plate
        return A.nameplate_value(row, metrics_for(sid), answering,
                                 declared=set(_declared(devices_by_sid[sid])), unread=sid in unfilled)
    # A metric: `<sparkplug_id>/<metric name>`, split at the first `/`.
    sid, _, name = element_id.partition("/")
    if name and sid in devices_by_sid:
        device, gateway = _live_rows(space, devices_by_sid[sid])
        return A.device_metric_value(device, element_id, metrics_for(sid).get(name), gateway,
                                     unavailable=sid in unfilled)
    # A location's value is what its type declares. Counts are of devices (or cells), never of
    # children: a cell's children include its gateways, an area's its cells and area-wide assets.
    if element_id == A.SITE_ELEMENT_ID:
        return A.site_value(len(space["cells"]), len(devices_by_sid))
    devices = A.devices_below(objects, element_id, devices_by_sid)
    if obj["typeElementId"] == A.AREA_TYPE_ID:
        children = ((obj.get("metadata") or {}).get("relationships") or {}).get("HasChildren", [])
        cells = sum(1 for c in children if objects.get(c, {}).get("typeElementId") == A.CELL_TYPE_ID)
        return A.area_value(obj, cells, devices)
    if obj["typeElementId"] in (A.LANE_TYPE_ID, A.UNASSIGNED_TYPE_ID):
        return A.lane_value(obj, devices)
    return A.cell_value(obj, devices)


def h_objects_value(req: "Handler") -> None:
    """
    Current values.

    THE RLS GATE IS `_build_objects`, not the value cache. The address space is assembled from
    PostgREST reads made with the caller's own token, so an element the caller cannot see is simply
    absent from `objects` and reports as not found -- indistinguishable from one that does not
    exist. The MQTT cache is only ever consulted for an id that survived that step, which is what
    stops it becoming a way to read every device on the site. What the cache lacks for a device
    named here is read once from `telemetry_latest`, else its stored birth, as the caller
    (`_fill_from_historian`).
    """
    body = req._body()
    wanted = _require_element_ids(body)
    max_depth = _max_depth(body)
    pg = req._pg()
    space = _load_address_space(pg)
    objects = _build_objects(space)
    # A device's components are its own metrics and its Nameplate, which reads them, so the devices
    # named here are all a read reaches.
    devices = space.get("_devices_by_sid") or {d["sparkplug_id"]: d for d in space["devices"]}
    unfilled = _fill_from_historian(
        pg, space, objects,
        {A.nameplate_device(eid) or eid.partition("/")[0] for eid in wanted} & set(devices),
    )

    results, partial = [], _Partial()
    for eid in wanted:
        vqt = _current_value(objects, space, eid, unfilled)
        if vqt is None:
            results.append(_not_found(eid, "object"))
            continue
        obj = objects[eid]
        result = {
            "isComposition": obj["isComposition"],
            "value": vqt["value"],
            "quality": vqt["quality"],
            "timestamp": vqt["timestamp"],
        }
        if obj["isComposition"] and max_depth != 1:
            # maxDepth 0 means unbounded; anything above 1 descends that many levels.
            budget = -1 if max_depth == 0 else max_depth - 1
            components = {}
            for child in partial.components(result, _component_ids(objects, eid, budget)):
                child_vqt = _current_value(objects, space, child, unfilled)
                if child_vqt:
                    components[child] = {
                        "value": child_vqt["value"],
                        "quality": child_vqt["quality"],
                        "timestamp": child_vqt["timestamp"],
                    }
            result["components"] = components
        results.append({"success": True, "elementId": eid, "result": result})
    req._bulk(results, detail=partial.detail(results))


# RFC 3339 `date-time` in full: date, time, optional fraction and a REQUIRED offset, matched whole.
# PostgREST is only ever sent the parsed instant (`_pg_time`), never the caller's text. The clock's
# ranges are the pattern's, not `fromisoformat`'s: Python 3.14 reads hour 24 as the next midnight.
RFC3339 = re.compile(
    r"(\d{4}-\d{2}-\d{2})[Tt]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d+))?"
    r"([Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)",
    re.ASCII,
)


def _rfc3339(text) -> Optional[datetime]:
    """An RFC 3339 timestamp as an aware UTC datetime, or None when `text` is not one."""
    match = RFC3339.fullmatch(text) if isinstance(text, str) else None
    if match is None:
        return None
    date, clock, fraction, offset = match.groups()
    offset = "+00:00" if offset in ("Z", "z") else offset
    try:
        # Rewritten to the one form `fromisoformat` reads on every Python: six digits and +HH:MM.
        micros = (fraction or "")[:6].ljust(6, "0")
        return datetime.fromisoformat(f"{date}T{clock}.{micros}{offset}").astimezone(timezone.utc)
    except (ValueError, OverflowError):
        # Month 13, February 30, or an offset that moves year 1 or 9999 out of range.
        return None


def _history_window(body: dict) -> tuple:
    """`startTime` and `endTime` as UTC datetimes: both required, both RFC 3339, start <= end."""
    bounds = []
    for name in ("startTime", "endTime"):
        value = body.get(name)
        if value is None or value == "":
            raise Problem(400, "Bad Request", "startTime and endTime are required.")
        instant = _rfc3339(value)
        if instant is None:
            raise Problem(
                400,
                "Bad Request",
                f"{name} must be an RFC 3339 timestamp with an offset, such as "
                f"2026-01-01T00:00:00Z; got {json.dumps(value)}.",
            )
        bounds.append(instant)
    if bounds[0] > bounds[1]:
        raise Problem(
            400,
            "Bad Request",
            f"startTime {body['startTime']} is after endTime {body['endTime']}.",
        )
    return bounds[0], bounds[1]


def _pg_time(instant: datetime) -> str:
    """An instant as these PostgREST filters take it: UTC to the microsecond, with `Z`."""
    return instant.astimezone(timezone.utc).replace(tzinfo=None).isoformat("T", "microseconds") + "Z"


TELEMETRY_COLUMNS = "time,metric_name,val_double,val_string,val_bool"
# The rollups that continue a series older than the raw rows, finest first, as EXPORT_RESOLUTIONS
# in frontend/src/utils/telemetryExport.js lists them: (relation, bucket width, name). A bucket
# stands for its last value, read in columns of the same types as TELEMETRY_COLUMNS.
ROLLUPS = (
    ("telemetry_1m", timedelta(minutes=1), "1-minute"),
    ("telemetry_5m", timedelta(minutes=5), "5-minute"),
    ("telemetry_1h", timedelta(hours=1), "1-hour"),
)
ROLLUP_COLUMNS = "bucket,metric_name,last_double,last_string,last_bool"


def _read_rows(pg: PostgrestClient, relation: str, element_id: str, upper: str, limit: int, *,
               lower: Optional[str] = None, inclusive: bool = True,
               metric: Optional[str] = None) -> List[dict]:
    """
    A device's stored rows, or one metric's, newest first: `telemetry`'s by `time`, or a rollup's
    by `bucket`. At or after `lower` when given, and before `upper`, or at it when `inclusive`.
    The bounds are `_pg_time` strings. Read through telemetry_page() or telemetry_rollup_page(),
    so the historian sends the rows asked for and those sharing the last one's instant.
    """
    params = {"select": TELEMETRY_COLUMNS if relation == "telemetry" else ROLLUP_COLUMNS,
              "p_asset_id": element_id, "p_to": upper,
              "p_to_inclusive": "true" if inclusive else "false", "p_limit": str(limit)}
    if relation != "telemetry":
        params["p_resolution"] = relation.split("_", 1)[1]
    if lower is not None:
        params["p_from"] = lower
    if metric is not None:
        params["p_metric_name"] = metric
    return pg.get("rpc/telemetry_page" if relation == "telemetry" else "rpc/telemetry_rollup_page", params)


def _rollup_for(horizons: Dict[str, Optional[datetime]], start: datetime) -> Optional[tuple]:
    """
    The rollup that answers for what is older than the raw rows: the finest whose oldest bucket
    reaches `start`, as the export dialog's bestResolutionFor() chooses, else the one reaching
    furthest back. It must hold a whole bucket from before the raw rows begin. `horizons` is
    `telemetry_horizons`, relation to its oldest row or None. Returns (relation, width, name,
    oldest bucket), or None.
    """
    raw = horizons.get("telemetry")
    held = [
        (relation, width, name, horizons[relation])
        for relation, width, name in ROLLUPS
        if horizons.get(relation) is not None and (raw is None or horizons[relation] + width <= raw)
    ]
    covering = next((r for r in held if r[3] <= start), None)
    return covering or min(held, key=lambda r: r[3], default=None)


def _bucket_row(row: dict) -> dict:
    """A rollup row as a stored row: its bucket's start and last value, marked as a bucket."""
    return {
        "time": row.get("bucket"),
        "metric_name": row.get("metric_name"),
        "val_double": row.get("last_double"),
        "val_string": row.get("last_string"),
        "val_bool": row.get("last_bool"),
        "bucketed": True,
    }


def _sample_value(row: dict):
    """A stored row's reading: whichever of its three typed columns is set."""
    for column in ("val_double", "val_string", "val_bool"):
        if row.get(column) is not None:
            return row[column]
    return None


def _vqt(value, time) -> dict:
    """One history entry: a stored sample, so Good with a value and GoodNoData without."""
    return {
        "value": value,
        "quality": A.stored_sample_quality(value is not None),
        "timestamp": A.to_rfc3339_utc(time),
    }


def _cut(rows: List[dict], limit: int) -> tuple:
    """
    Rows read newest first, `limit` + 1 asked for. Past `limit`, the oldest instant is dropped
    whole, since only some of its rows may be here. Returns (rows kept, instant cut at or None).
    """
    if len(rows) <= limit:
        return rows, None
    cut = rows[limit].get("time")
    return [r for r in rows[:limit] if r.get("time") != cut], cut


def _snapshots(rows: List[dict], seeds: Dict[str, dict], budget: int) -> tuple:
    """
    One map per instant in `rows` (newest first) of every metric's newest value there, carried
    forward from `seeds` since Sparkplug reports by exception. Only the newest maps holding at most
    `budget` values in all are kept, a map of N metrics counting N. Returns (maps newest first, the
    newest instant left out or None).
    """
    instants, i = [], len(rows)
    while i:
        instant, group = rows[i - 1].get("time"), []
        while i and rows[i - 1].get("time") == instant:
            i -= 1
            group.append(rows[i])
        instants.append((instant, group))
    known, sizes = set(seeds), []
    for _, group in instants:
        known.update(r["metric_name"] for r in group)
        sizes.append(len(known))
    first, total = len(instants), 0
    while first and total + sizes[first - 1] <= budget:
        first -= 1
        total += sizes[first]
    state, out = {name: _sample_value(row) for name, row in seeds.items()}, []
    for position, (instant, group) in enumerate(instants):
        for row in group:
            state[row["metric_name"]] = _sample_value(row)
        if position >= first:
            out.append(_vqt(dict(sorted(state.items())), instant))
    out.reverse()
    return out, (instants[first - 1][0] if first else None)


class _History:
    """
    One history request's series, each read at most once. A metric's is its stored samples; a
    device's is a map snapshot per instant. Where a series reaches back before the raw rows, a
    rollup's buckets continue it. README.md -> "History" states what each costs.
    """

    def __init__(self, pg: PostgrestClient, space: dict, start: datetime, end: datetime,
                 rows: int, limit: str):
        self.pg, self.rows, self.limit = pg, rows, limit
        self.devices = space.get("_devices_by_sid") or {d["sparkplug_id"]: d for d in space["devices"]}
        self.start, self.end = start, end
        self._tiers: Optional[tuple] = None
        self._device_cache: Dict[str, tuple] = {}
        self._metric_cache: Dict[tuple, tuple] = {}

    def series(self, element_id: str, component: bool = False) -> tuple:
        """
        (values newest first, notes on what cut them short, whether any value is a bucket). A
        metric reached as a component of its device is sliced from the device's rows, so it
        matches the device's snapshots.
        """
        sid, slash, name = element_id.partition("/")
        if slash and sid in self.devices:
            if component and sid in self._device_cache:
                rows, _, _, row_notes, _ = self._device_cache[sid]
                mine = [r for r in rows if r["metric_name"] == name]
                return ([_vqt(_sample_value(r), r.get("time")) for r in mine], row_notes,
                        any(r.get("bucketed") for r in mine))
            return self._metric(sid, name)
        if element_id in self.devices:
            _, snapshots, notes, _, bucketed = self._device(element_id)
            return snapshots, notes, bucketed
        # Only devices and their metrics carry telemetry. Anything else has no series of its own,
        # and inventing an aggregate would assert a measurement nobody took.
        return [], [], False

    def tiers(self) -> tuple:
        """
        (where the raw rows begin, None when there are none; the rollup that answers before them,
        or None), from one read of `telemetry_horizons` per request, made when first needed.
        """
        if self._tiers is None:
            rows = self.pg.get("telemetry_horizons", {"select": "relation,oldest"})
            horizons = {row.get("relation"): _rfc3339(row.get("oldest")) for row in rows}
            self._tiers = (horizons.get("telemetry"), _rollup_for(horizons, self.start))
        return self._tiers

    def bucket_note(self) -> str:
        """Where a series turns from raw samples into the rollup's buckets, and what they are."""
        raw_from, (relation, _, name, oldest) = self.tiers()
        text = (
            f"Values before {_pg_time(raw_from)}, where the raw samples begin, are"
            if raw_from is not None else "No raw samples are held, so these values are"
        ) + (
            f" {name} buckets from {relation}, not samples: each is the last value in its bucket, "
            f"timestamped at the bucket's start."
        )
        if oldest > self.start:
            text += f" Nothing before {_pg_time(oldest)} is held at any resolution."
        return text

    def _raw(self, sid: str, upper: datetime, inclusive: bool, limit: int,
             lower: Optional[datetime] = None, metric: Optional[str] = None) -> List[dict]:
        """The raw rows in the range, newest first; no read when the range ends before them."""
        raw_from, _ = self.tiers()
        if raw_from is None or upper < raw_from or (upper == raw_from and not inclusive):
            return []
        return _read_rows(self.pg, "telemetry", sid, _pg_time(upper), limit,
                          lower=_pg_time(lower) if lower is not None else None, inclusive=inclusive,
                          metric=metric)

    def _buckets(self, sid: str, upper: datetime, inclusive: bool, limit: int,
                 lower: Optional[datetime] = None, metric: Optional[str] = None) -> List[dict]:
        """
        The rollup's buckets in the range that end by the time the raw rows begin, newest first,
        as stored rows.
        """
        raw_from, rollup = self.tiers()
        if rollup is None or limit <= 0:
            return []
        relation, width = rollup[0], rollup[1]
        if raw_from is not None and raw_from - width < upper:
            upper, inclusive = raw_from - width, True
        if lower is not None and (upper < lower or (upper == lower and not inclusive)):
            return []
        rows = _read_rows(self.pg, relation, sid, _pg_time(upper), limit,
                          lower=_pg_time(lower) if lower is not None else None, inclusive=inclusive,
                          metric=metric)
        return [_bucket_row(r) for r in rows]

    def _window(self, sid: str, limit: int, metric: Optional[str] = None) -> List[dict]:
        """The rows in the window, newest first: raw, then buckets for what the raw rows lack."""
        rows = self._raw(sid, self.end, True, limit, lower=self.start, metric=metric)
        if len(rows) < limit:
            rows += self._buckets(sid, self.end, True, limit - len(rows), lower=self.start,
                                  metric=metric)
        return rows

    def _cut_note(self, cut, unit: str = "rows") -> str:
        instant = _rfc3339(cut)
        return (
            f"This series stops at {self.limit} {unit}: nothing at or before "
            f"{_pg_time(instant) if instant else cut} was returned. Request it again with that "
            f"endTime for the rest."
        )

    def _metric(self, sid: str, name: str) -> tuple:
        """The metric's rows in the window: a read of each tier the window reaches."""
        if (sid, name) not in self._metric_cache:
            rows = self._window(sid, self.rows + 1, metric=name)
            kept, cut = _cut(rows, self.rows)
            self._metric_cache[(sid, name)] = (
                [_vqt(_sample_value(r), r.get("time")) for r in kept],
                [self._cut_note(cut)] if cut is not None else [],
                any(r.get("bucketed") for r in kept),
            )
        return self._metric_cache[(sid, name)]

    def _device(self, sid: str) -> tuple:
        """
        At most four reads: the window's rows, raw and bucketed, and for the values metrics held
        before it, `telemetry_latest` and the rows just before the window. Returns (rows kept,
        snapshots, notes on the snapshots, notes on the rows, whether a snapshot is of buckets),
        the rows and their notes for components sliced from them.
        """
        if sid not in self._device_cache:
            rows = self._window(sid, self.rows + 1)
            kept, cut = _cut(rows, self.rows)
            row_notes = [self._cut_note(cut)] if cut is not None else []
            snapshots, notes = [], list(row_notes)
            if kept:
                # The seeds are each metric's value where the rows start: before startTime, or at
                # the instant cut at, where the rows already read are that value.
                seeds = {r["metric_name"]: r for r in rows[len(kept):]}
                boundary = (_rfc3339(cut) or self.start) if cut is not None else self.start
                missing = self._seed(sid, kept, seeds, boundary, inclusive=cut is not None)
                snapshots, left_out = _snapshots(kept, seeds, self.rows)
                if left_out is not None:
                    notes = [self._cut_note(left_out, "values (a map of N metrics counts as N)")]
                if missing:
                    notes.append(
                        f"{len(missing)} metric(s) changed here with no value in the "
                        f"{self._seed_rows()} rows read before the window, and may have one "
                        f"further back, so the snapshots leave them out until they change: "
                        f"{', '.join(sorted(missing)[:5])}. Their own elementIds give their samples."
                    )
            # Buckets are older than every raw row, so the snapshots past the raw instants are theirs.
            raw_instants = len({r.get("time") for r in kept if not r.get("bucketed")})
            self._device_cache[sid] = (kept, snapshots, notes, row_notes, len(snapshots) > raw_instants)
        return self._device_cache[sid]

    def _seed(self, sid: str, kept: List[dict], seeds: Dict[str, dict], boundary: datetime,
              inclusive: bool) -> set:
        """
        Fill `seeds` with each metric's newest row before `boundary` (or at it, `inclusive`):
        `telemetry_latest` for a metric quiet since, else one read of the raw rows just before
        it, continued into the rollup's buckets when it runs out of raw rows first. A bucket's
        last value is the metric's value when the bucket ends. Returns the metrics those reads
        may have stopped short of.
        """
        raw_from, _ = self.tiers()
        latest = [] if raw_from is None else self.pg.get(
            "telemetry_latest", {"select": TELEMETRY_COLUMNS, "asset_id": "eq." + sid}
        )
        active = {r["metric_name"] for r in kept}
        for row in latest:
            if row["metric_name"] in seeds:
                continue
            instant = _rfc3339(row.get("time"))
            if instant is not None and (instant < boundary or (inclusive and instant == boundary)):
                seeds[row["metric_name"]] = row
            else:
                active.add(row["metric_name"])
        active -= set(seeds)
        if not active:
            return set()
        # No lower bound, so the row limit is what keeps each read small (README.md -> History).
        before = self._raw(sid, boundary, inclusive, self._seed_rows())
        if active - {r["metric_name"] for r in before} - set(seeds):
            before += self._buckets(sid, boundary, inclusive, self._seed_rows() - len(before))
        for row in before:
            seeds.setdefault(row["metric_name"], row)
        # A read that came back short reached the oldest row there is, so a metric it did not
        # meet had no earlier value. A full one may have stopped before reaching it.
        return (active - set(seeds)) if len(before) >= self._seed_rows() else set()

    def _seed_rows(self) -> int:
        return min(self.rows, HISTORY_SEED_MAX_ROWS)


class _Partial:
    """
    What one bulk read could not return as asked: components past MAX_COMPONENTS, history series
    stopped at their row limit, and history answered in part from a rollup's buckets. Each such
    item carries its own 206 `responseDetail` and the response carries one naming them all, since
    a partial answer must never pass as a complete one.
    """

    TITLE = "Partial results returned"

    def __init__(self):
        self.room = MAX_COMPONENTS
        # id(result) -> (result, notes, kinds). Holding the result keeps its id from being reused.
        self.notes: Dict[int, tuple] = {}

    def note(self, result: dict, text: str, bucketed: bool = False) -> None:
        """A note on `result`: a limit cut it (the default), or some of its values are buckets."""
        _, texts, kinds = self.notes.setdefault(id(result), (result, [], set()))
        texts.append(text)
        kinds.add("bucketed" if bucketed else "cut")

    def components(self, result: dict, children: list) -> list:
        """The `children` that fit in what is left of MAX_COMPONENTS; a cut is noted on `result`."""
        kept = children[: max(self.room, 0)]
        self.room -= len(kept)
        if len(kept) < len(children):
            self.note(
                result,
                f"{len(children) - len(kept)} of {len(children)} components were left out: this "
                f"server returns at most {MAX_COMPONENTS} per request (I3X_MAX_COMPONENTS). "
                f"Request them by elementId.",
            )
        return kept

    def detail(self, results: List[dict]) -> Optional[dict]:
        """Attach each noted item's 206 and return the response's, or None when nothing was noted."""
        named = {"cut": [], "bucketed": []}
        for item in results:
            _, texts, kinds = self.notes.get(id(item.get("result")), (None, None, ()))
            if texts:
                item["responseDetail"] = {
                    "title": self.TITLE, "status": 206, "detail": " ".join(texts)
                }
                for kind in kinds:
                    named[kind].append(item["elementId"])
        if not (named["cut"] or named["bucketed"]):
            return None

        def listed(ids: List[str]) -> str:
            return ", ".join(ids[:10]) + (f" and {len(ids) - 10} more" if len(ids) > 10 else "")

        sentences = []
        if named["cut"]:
            sentences.append(f"A server limit cut {len(named['cut'])} result(s) short: "
                             f"{listed(named['cut'])}.")
        if named["bucketed"]:
            sentences.append(f"{len(named['bucketed'])} result(s) answer part of the range from "
                             f"a rollup's buckets, not raw samples: {listed(named['bucketed'])}.")
        sentences.append("Each one's responseDetail says where.")
        return {"title": self.TITLE, "status": 206, "detail": " ".join(sentences)}


def h_objects_history(req: "Handler") -> None:
    """
    History comes from TimescaleDB through PostgREST, never from the value cache.

    `public.telemetry` and its rollups are `postgres_fdw` projections, so these reads cross the
    wrapper and carry the caller's token like every other read. startTime and endTime are
    REQUIRED: an unbounded history query over a hypertable is not a slow request, it is an
    availability incident, and the spec makes both mandatory for that reason. Every read is
    bounded in rows as well, and a series cut short, or continued from a rollup, is a 206, never a
    complete-looking 200.
    """
    body = req._body()
    wanted = _require_element_ids(body)
    start, end = _history_window(body)
    # Not an i3X parameter: honoured below the server limit, never above it.
    rows = min(_int_field(body, "limit", HISTORY_MAX_ROWS, 1), HISTORY_MAX_ROWS)
    limit = (
        f"this request's limit of {rows}" if rows < HISTORY_MAX_ROWS
        else f"the server limit (I3X_HISTORY_MAX_ROWS) of {rows}"
    )
    max_depth = _max_depth(body)

    pg = req._pg()
    space = _load_address_space(pg)
    objects = _build_objects(space)
    history = _History(pg, space, start, end, rows, limit)

    results, partial = [], _Partial()
    for eid in wanted:
        obj = objects.get(eid)
        if obj is None:
            results.append(_not_found(eid, "object"))
            continue
        result = {"isComposition": obj["isComposition"]}
        try:
            result["values"], notes, bucketed = history.series(eid)
            for text in notes:
                partial.note(result, text)
            if obj["isComposition"] and max_depth != 1:
                # maxDepth 0 means unbounded; anything above 1 descends that many levels.
                budget = -1 if max_depth == 0 else max_depth - 1
                components = {}
                for child in partial.components(result, _component_ids(objects, eid, budget)):
                    values, notes, child_bucketed = history.series(child, component=True)
                    bucketed = bucketed or child_bucketed
                    components[child] = {"values": values}
                    for text in notes:
                        partial.note(result, f"{child}: {text}")
                result["components"] = components
            if bucketed:
                partial.note(result, history.bucket_note(), bucketed=True)
        except SubscriptionError as exc:
            results.append(
                {
                    "success": False,
                    "elementId": eid,
                    "responseDetail": {
                        "title": exc.title,
                        "status": exc.status,
                        "detail": exc.detail,
                    },
                }
            )
            continue
        results.append({"success": True, "elementId": eid, "result": result})
    req._bulk(results, detail=partial.detail(results))


def h_update_refused(req: Handler) -> None:
    """
    `PUT /objects/value` and `/objects/history` -- 405, deliberately and permanently.

    Update is a MAY, `GET /info` declares it false, and this is the durable half of that statement:
    a capability flag is advice, an unimplemented verb is a fact. The `Allow` header names what the
    resource does support, which is what 405 is for.
    """
    req.send_response(405)
    req.send_header("Allow", "POST")
    body = json.dumps(
        {
            "success": False,
            "responseDetail": {
                "title": "Method Not Allowed",
                "status": 405,
                "detail": (
                    "This i3X server is read-only. Update is optional in i3X 1.0 and GET /info "
                    "declares update.current and update.history false. Writes belong on the "
                    "Sparkplug B command path, where they are audited."
                ),
            },
        }
    ).encode("utf-8")
    req.send_header("Content-Type", "application/json")
    req.send_header("Content-Length", str(len(body)))
    req.end_headers()
    req.wfile.write(body)


# -- subscriptions ----------------------------------------------------------------------------
def _owned_subscription(req: Handler, client_id: str, body: dict):
    """
    The subscription named in the body, if this clientId AND this principal own it; else 404, as
    for an absent or null id. Any other `subscriptionId` that is not a string is a 400.
    """
    subscription_id = body.get("subscriptionId")
    if subscription_id is not None and not isinstance(subscription_id, str):
        raise Problem(400, "Bad Request", "subscriptionId must be a string.")
    return registry.get_owned(client_id, subscription_id or "", principal=req.caller.principal)


def _visibility(space: dict) -> tuple:
    """
    (every elementId the space shows, its device ids). Memoised on the space like the value-path
    indexes: a function of the space alone, so the one read serves every check for the cache TTL.
    """
    memo = space.get("_visibility")
    if memo is None:
        memo = space["_visibility"] = (
            frozenset(_build_objects(space)),
            frozenset(d["sparkplug_id"] for d in space["devices"]),
        )
    return memo


def _visible_to(bearer: str):
    """
    Whether an elementId is in this caller's address space, read as the caller through the
    token-keyed cache. `<sparkplug_id>/<metric>` is visible exactly when its device is: a
    sparkplug_id never contains `/`, so the device is the text before the first one.
    """
    ids, devices = _visibility(_load_address_space(PostgrestClient(bearer)))

    def visible(element_id: str) -> bool:
        if element_id in ids:
            return True
        device, sep, _ = element_id.partition("/")
        return bool(sep) and device in devices

    return visible


def _withdraw_hidden(sub, bearer: str) -> bool:
    """
    Withdraw the subscription's elements its owner can no longer see, with their queued values.
    True when that removed its last monitored element. A failed read raises: nothing is withdrawn
    and nothing may be delivered on it. A subscription holding nothing costs no read.
    """
    if not registry.has_elements(sub):
        return False
    dropped, emptied = registry.withdraw(sub, _visible_to(bearer))
    if dropped:
        logger.info(
            "subscription %s: %d element(s) left its owner's view and were withdrawn",
            sub.subscription_id, len(dropped),
        )
    return emptied


def _sync_detail(overflowed: bool, withdrawn: List[str]) -> Optional[dict]:
    """The 206 `responseDetail`: queue overflow, elements that left the caller's view, or both."""
    overflow = (
        f"Updates were dropped from the subscription queue. The server limits are "
        f"{registry.queue_limit} batches per subscription, and "
        f"{registry.max_queued_bytes_per_principal // MIB} MiB queued per principal and "
        f"{registry.max_queued_bytes // MIB} MiB on the server, the oldest batches dropping first."
    )
    left = (
        "These elements are no longer visible to this caller, so they were removed from the "
        "subscription and their queued updates were not delivered: " + ", ".join(withdrawn) + "."
    )
    if overflowed and withdrawn:
        title = "Updates dropped due to queue overflow, and elements left this caller's view"
        return {"title": title, "status": 206, "detail": f"{overflow} {left}"}
    if overflowed:
        return {"title": "Updates dropped due to queue overflow", "status": 206, "detail": overflow}
    if withdrawn:
        return {"title": "Elements left this caller's view", "status": 206, "detail": left}
    return None


def h_sub_create(req: Handler) -> None:
    body = req._body()
    client_id = _require_client_id(body)
    sub = registry.create(
        client_id, body.get("displayName") or "", principal=req.caller.principal
    )
    req._ok(
        {
            "clientId": client_id,
            "subscriptionId": sub.subscription_id,
            "displayName": sub.display_name,
        }
    )


def _per_subscription(body: dict, apply) -> List[dict]:
    """
    One result per entry of a list or delete request's `subscriptionIds`, at its position: a 400
    for an entry that is not a string, else what `apply` returns for it. Absent or null is none; any
    other value but an array is a 400 for the request, never iterated character by character.
    """
    ids = body.get("subscriptionIds")
    if ids is None:
        return []
    if not isinstance(ids, list):
        raise Problem(400, "Bad Request", "subscriptionIds must be an array.")
    failures = [
        None if isinstance(sid, str) else _malformed_item("subscriptionId", sid, "a string")
        for sid in ids
    ]
    return _in_place(ids, failures, apply)


def h_sub_list(req: Handler) -> None:
    """Each named subscription, with every object it monitors at its first registration's depth."""
    body = req._body()
    client_id = _require_client_id(body)
    principal = req.caller.principal
    req._bulk(
        _per_subscription(body, lambda ids: registry.list_owned(client_id, ids, principal=principal))
    )


def h_sub_delete(req: Handler) -> None:
    body = req._body()
    client_id = _require_client_id(body)

    def delete(ids: list) -> List[dict]:
        results = []
        for sid in ids:
            try:
                registry.delete(client_id, sid, principal=req.caller.principal)
            except SubscriptionError as exc:
                results.append(
                    {
                        "success": False,
                        "subscriptionId": sid,
                        "responseDetail": {
                            "title": exc.title,
                            "status": exc.status,
                            "detail": exc.detail,
                        },
                    }
                )
            else:
                results.append({"success": True, "subscriptionId": sid, "result": None})
        return results

    req._bulk(_per_subscription(body, delete))


def _registration_entries(body: dict) -> list:
    """
    The elementId each entry of a register or unregister request names, in request order: a string
    entry itself, or a dictionary entry's `elementId`. Not validated here, since a malformed id
    fails only its own item (`_per_item`).

    TWO ACCEPTED SHAPES: `elementIds` (the guide's) or `objects`. Capped through the same helper the
    bulk READ endpoints use, and this is the path where the cap earns most: a registration does not
    merely produce a response, it adds to the client's monitored set, which outlives the request and
    is what every later poll is evaluated against.
    """
    raw = body.get("objects") or body.get("elementIds") or []
    if not isinstance(raw, list):
        raise Problem(400, "Bad Request", "objects (or elementIds) must be an array.")
    _cap_bulk(raw, "objects" if body.get("objects") else "elementIds")
    return [e.get("elementId") if isinstance(e, dict) else e for e in raw]


def _malformed_item(field: str, value, must_be: str) -> dict:
    """A bulk item's 400, echoing the value as sent."""
    return {
        "success": False,
        field: value,
        "responseDetail": {
            "title": "Bad Request",
            "status": 400,
            "detail": f"{field} must be {must_be}.",
        },
    }


def _in_place(items: list, failures: List[Optional[dict]], apply) -> List[dict]:
    """
    `failures` with each None replaced by what `apply` returns for the item at that index. `apply`
    takes the remaining items in order and returns one result each. Paired by index, never by value,
    so a repeated item keeps each of its places.
    """
    valid = [i for i, failure in enumerate(failures) if failure is None]
    results = list(failures)
    for i, result in zip(valid, apply([items[i] for i in valid])):
        results[i] = result
    return results


def _per_item(element_ids: list, known: dict, apply) -> List[dict]:
    """
    One result per requested elementId, at its position: a 400 for one that is not a non-empty
    string, a 404 for one not in the caller's space, else what `apply` returns for it.
    """
    failures = [
        _malformed_item("elementId", eid, "a non-empty string")
        if not isinstance(eid, str) or not eid
        else None if eid in known else _not_found(eid, "object")
        for eid in element_ids
    ]
    return _in_place(element_ids, failures, apply)


def h_sub_register(req: Handler) -> None:
    """
    Register objects at the body's top-level `maxDepth`, rejecting unknown ones PER ITEM.

    Registration is validated against the caller's own address space, not accepted blindly. Two
    reasons, and the second is the one that matters: an unknown elementId that registers
    "successfully" produces a subscription that will never emit anything, and the client has no way
    to tell that from a machine that is simply quiet -- it waits forever for a value that cannot
    arrive. Validating here, and again at each delivery (`_withdraw_hidden`), keeps the monitored
    set to ids this caller may see, so the subscription cannot become a way around RLS.
    """
    body = req._body()
    client_id = _require_client_id(body)
    element_ids = _registration_entries(body)
    max_depth = _max_depth(body)
    sub = _owned_subscription(req, client_id, body)
    pg = req._pg() if element_ids else None
    space = _load_address_space(pg) if pg else None
    known = _build_objects(space) if space else {}

    def register(ids: list) -> List[dict]:
        return registry.register(sub, [{"elementId": e, "maxDepth": max_depth} for e in ids])

    results = _per_item(element_ids, known, register)
    if space:
        _fill_registered(pg, space, known, [e for e, r in zip(element_ids, results) if r["success"]])
    req._bulk(results)


def _fill_registered(pg: PostgrestClient, space: dict, objects, element_ids: list) -> None:
    """
    Fill what the value cache lacks for each device these registered ids name, a metric naming its
    device, so the first map staged for a device no read has named since a restart is complete.
    Bounded as a value read is (`_fill_from_historian`). A failure is logged and the registration
    stands: those values stay missing until the device publishes them or a read fills them.
    """
    devices = space.get("_devices_by_sid") or {}
    wanted = {element_id.partition("/")[0] for element_id in element_ids} & set(devices)
    if not wanted:
        return
    try:
        _fill_from_historian(pg, space, objects, wanted)
    except Exception:  # noqa: BLE001
        logger.exception("filling %d registered device(s) from telemetry_latest failed", len(wanted))


def h_sub_unregister(req: Handler) -> None:
    """
    Unregister objects, reporting malformed and unknown ones per item.

    Removing something that was never registered is NOT an error -- the end state the client asked
    for is the end state it gets -- but an elementId that does not exist at all is, because it means
    the client is working from a stale or wrong view of the address space and silence would let it
    keep doing so.
    """
    body = req._body()
    client_id = _require_client_id(body)
    element_ids = _registration_entries(body)
    sub = _owned_subscription(req, client_id, body)
    known = _build_objects(_load_address_space(req._pg())) if element_ids else {}
    req._bulk(_per_item(element_ids, known, lambda ids: registry.unregister(sub, ids)))


def h_sub_sync(req: Handler) -> None:
    """
    Re-check the owner's view, acknowledge, and return the queue. 206 when updates overflowed or
    elements left the caller's view since the last report; the second is reported even with no
    batches to return, since the client measures no gap from it.
    """
    body = req._body()
    client_id = _require_client_id(body)
    sub = _owned_subscription(req, client_id, body)
    _withdraw_hidden(sub, req._bearer())
    batches, status = registry.sync(sub, body.get("lastSequenceNumber"))
    withdrawn = registry.take_withdrawn(sub)
    req._ok(
        batches,
        status=206 if withdrawn else status,
        detail=_sync_detail(status == 206, withdrawn),
    )


def h_sub_stream(req: Handler) -> None:
    body = req._body()
    client_id = _require_client_id(body)
    sub = _owned_subscription(req, client_id, body)
    bearer = req._bearer()
    # Before the backlog is drained, so a failed read leaves the queue where it was.
    emptied = _withdraw_hidden(sub, bearer)
    _serve_stream(req, sub, registry.open_stream(sub), bearer, req.caller, emptied)


ROUTES = {
    "GET /info": h_info,
    "GET /namespaces": h_namespaces,
    "GET /objecttypes": h_objecttypes,
    "POST /objecttypes/query": h_objecttypes_query,
    "GET /relationshiptypes": h_relationshiptypes,
    "POST /relationshiptypes/query": h_relationshiptypes_query,
    "GET /objects": h_objects,
    "POST /objects/list": h_objects_list,
    "POST /objects/related": h_objects_related,
    "POST /objects/value": h_objects_value,
    "POST /objects/history": h_objects_history,
    "PUT /objects/value": h_update_refused,
    "PUT /objects/history": h_update_refused,
    "POST /subscriptions": h_sub_create,
    "POST /subscriptions/list": h_sub_list,
    "POST /subscriptions/delete": h_sub_delete,
    "POST /subscriptions/register": h_sub_register,
    "POST /subscriptions/unregister": h_sub_unregister,
    "POST /subscriptions/sync": h_sub_sync,
    "POST /subscriptions/stream": h_sub_stream,
}


# =================================================================================================
# The assistant's tools and the MCP endpoint (README.md -> "MCP")
# =================================================================================================
# The dashboard's address, for the link each object in a tool's answer carries. Blank: no links.
DASHBOARD_URL = os.getenv("I3X_DASHBOARD_URL", "").strip()
MCP = M.config_from(os.environ)
MCP_LIMITS = M.RateLimit(MCP.calls_per_minute)
MCP_PATHS = frozenset((M.PATH,) + M.METADATA_PATHS)
MCP_ALLOW_HEADERS = "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name"


class ToolReader:
    """
    What `assistant_tools` reads, as ONE caller: the address space with its live values, a series'
    history, and any relation, each through PostgREST with the caller's own token. It is the tools'
    only way to the data, so the value cache is reached only for devices the caller's reads returned,
    as the i3X routes reach it. One per call: the space it reads is the caller's alone.
    """

    def __init__(self, bearer: str):
        self.pg = PostgrestClient(bearer)
        self._space: Optional[dict] = None
        self._objects: Optional[dict] = None

    def _guard(self, read, *args):
        try:
            return read(*args)
        except SubscriptionError as exc:
            raise T.ReadFailed(exc.detail) from exc
        except requests.RequestException as exc:
            raise T.ReadFailed("the data layer could not be reached") from exc

    def space(self) -> dict:
        if self._space is None:
            space = self._guard(_load_address_space, self.pg)
            self._objects = _build_objects(space)
            self._space = space
        return self._space

    def read(self, relation: str, params: dict) -> Optional[List[dict]]:
        """The rows, or None when the caller may not read the relation."""
        try:
            return self.pg.get(relation, params)
        except SubscriptionError as exc:
            if exc.status in (401, 403):
                return None
            raise T.ReadFailed(f"reading {relation}: {exc.detail}") from exc
        except requests.RequestException as exc:
            raise T.ReadFailed("the data layer could not be reached") from exc

    def gateway_status(self, row: dict) -> str:
        return A.gateway_live_status(_effective_gateway(row))

    def device_status(self, row: dict) -> Optional[str]:
        status = _effective_device(row, self.space().get("_read_at", 0.0)).get("status")
        return status.upper() if isinstance(status, str) else None

    def device_source_down(self, row: dict) -> bool:
        return A.source_is_down(*_live_rows(self.space(), row))

    def modelled(self, schema_definition) -> set:
        return _modelled_metrics(schema_definition)

    def current_values(self, row: dict) -> Dict[str, dict]:
        """Each metric a device states, by name: its value, quality, time and catalog unit."""
        space, sid = self.space(), row["sparkplug_id"]
        objects = self._objects
        unfilled = self._guard(_fill_from_historian, self.pg, space, objects, {sid})
        units = {r["name"]: r.get("units") for r in space.get("metric_catalog") or ()}
        relationships = ((objects.get(sid) or {}).get("metadata") or {}).get("relationships") or {}
        out = {}
        for child in relationships.get("HasComponent", []):
            if not child.startswith(sid + "/"):
                continue
            vqt = _current_value(objects, space, child, unfilled)
            if vqt is not None:
                name = child.partition("/")[2]
                out[name] = dict(vqt, units=units.get(name))
        return out

    def history(self, row: dict, metric: str, start: datetime, end: datetime, limit: int) -> tuple:
        """(values newest first, notes), as i3X's history reads one metric of one device."""
        rows = min(limit, HISTORY_MAX_ROWS)
        history = _History(self.pg, self.space(), start, end, rows, f"this call's limit of {rows}")
        values, notes, bucketed = self._guard(history.series, row["sparkplug_id"] + "/" + metric)
        return values, list(notes) + ([history.bucket_note()] if bucketed else [])

    def names(self, user_ids) -> Dict[str, str]:
        """Display names for the people the caller may already see; none when it may not ask."""
        ids = sorted(i for i in user_ids if isinstance(i, str) and UUID_PATTERN.fullmatch(i))
        if not ids:
            return {}
        try:
            rows = self.read("rpc/display_names_for",
                             {"select": "user_id,display_name", "p_ids": T.pg_array(ids)}) or []
        except T.ReadFailed:
            return {}
        return {r["user_id"]: r["display_name"] for r in rows if r.get("display_name")}


def _mcp_authenticate(bearer: str) -> Caller:
    """A token meant for the endpoint, accepted as the i3X routes accept one; else M.Refused."""
    why = M.token_refusal(_unverified_claims(bearer), MCP.client_ids)
    if why:
        raise M.Refused(why)
    try:
        return _authenticate(bearer)
    except Problem as exc:
        if exc.status == 401:
            raise M.Refused(exc.detail) from exc
        raise


# =================================================================================================
# MQTT
# =================================================================================================
def _ms_to_iso(ms) -> Optional[str]:
    if not ms:
        return None
    try:
        return (
            datetime.fromtimestamp(int(ms) / 1000.0, tz=timezone.utc)
            .isoformat()
            .replace("+00:00", "Z")
        )
    except (ValueError, OSError, OverflowError):
        return None


# MIRRORED FROM ingestion/capture.py -- `test_i3x_service.py` asserts both copies agree, and both
# suites read test-harness/fixtures/sparkplug-json-values.json.
def json_metric_value(metric):
    """
    The (field, value, datatype) one JSON-encoded metric carries, as the protobuf encoding would
    hold it: the first present of the six Sparkplug value keys, then a bare `value`, which is typed
    by what it holds. An integer is stored as its two's complement in `int_value`, or `long_value`
    when the key, a 64-bit datatype or its size needs 64 bits; a negative one with no datatype is
    marked Int32 or Int64 so it reads back signed. A `float_value` is rounded to 32 bits.

    (None, None, datatype) when no value key is present. ValueError when the value is not the JSON
    type its key names or does not fit its field; the caller drops that metric, not its payload.
    """
    import struct

    datatype = metric.get("datatype")
    if not isinstance(datatype, int) or isinstance(datatype, bool) or not 0 <= datatype < 2**32:
        datatype = None
    for key in ("int_value", "long_value", "float_value", "double_value", "boolean_value",
                "string_value", "value"):
        value = metric.get(key)
        if value is None:
            continue
        if key == "value" and (isinstance(value, bool) or not isinstance(value, int)):
            key = {bool: "boolean_value", float: "double_value", str: "string_value"}.get(type(value))
            if key is None:
                raise ValueError("value %r is not a number, a boolean or a string" % (value,))
        if key in ("int_value", "long_value", "value"):
            if isinstance(value, float) and value.is_integer():
                value = int(value)
            if not isinstance(value, int) or isinstance(value, bool):
                raise ValueError("%s %r is not an integer" % (key, value))
            wide = (key == "long_value" or datatype in (4, 8, 13)
                    or (key == "value" and not -(2**31) <= value < 2**32))
            bits = 64 if wide else 32
            if not -(2 ** (bits - 1)) <= value < 2**bits:
                raise ValueError("%s %d does not fit in %d bits" % (key, value, bits))
            if value < 0 and datatype is None:
                datatype = 4 if wide else 3
            return ("long_value" if wide else "int_value"), value & ((1 << bits) - 1), datatype
        if key in ("float_value", "double_value"):
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ValueError("%s %r is not a number" % (key, value))
            if key == "float_value":
                try:
                    value = struct.unpack("<f", struct.pack("<f", value))[0]
                except OverflowError:
                    raise ValueError("float_value %r does not fit in 32 bits" % (value,)) from None
            return key, float(value), datatype
        if not isinstance(value, bool if key == "boolean_value" else str):
            raise ValueError("%s %r is not a %s" % (key, value, key.split("_")[0]))
        return key, value, datatype
    return None, None, datatype


def decode_metrics(raw: bytes) -> Optional[List[dict]]:
    """
    Decode a Sparkplug B payload to plain metric dicts, protobuf first and JSON second.

    THE JSON ARM IS NOT OPTIONAL, and its absence is not a decode warning -- it is total silence on
    the value path. The gateway appliance's Node-RED flow
    (`forge/gateway-platform/appliance/flows.template.json`) publishes the JSON encoding;
    protobuf-only parsing raises `Wire format was corrupt` on every single DDATA and the i3X server
    serves `GoodNoData` for a fleet that is publishing perfectly. `ingestion.py`'s
    `parse_sparkplug_payload` carries the same two arms, and both read a JSON metric through
    `json_metric_value`.

    Returns None when neither arm decodes, which the caller treats as "not a Sparkplug payload" --
    `spBv1.0/STATE/...` birth certificates are plain text and legitimately land here.
    """
    try:
        import sparkplug_b_pb2

        payload = sparkplug_b_pb2.Payload()
        payload.ParseFromString(raw)
        out = []
        for metric in payload.metrics:
            which = metric.WhichOneof("value")
            out.append(
                {
                    "name": metric.name or None,
                    "alias": metric.alias if metric.HasField("alias") else None,
                    "datatype": metric.datatype or None,
                    "field": which,
                    "value": getattr(metric, which) if which and which not in UNSERVED_VALUE_FIELDS else None,
                    "timestamp": _ms_to_iso(metric.timestamp),
                }
            )
        return out
    except Exception:  # noqa: BLE001 -- fall through to the JSON encoding
        pass

    try:
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    payload_ts = data.get("timestamp")
    out = []
    for m in data.get("metrics") or []:
        # Ingestion drops the same metric and logs it; the rest of the payload is served.
        try:
            field, value, datatype = json_metric_value(m)
        except (AttributeError, TypeError, ValueError) as err:
            logger.debug("dropped a JSON metric: %s", err)
            continue
        out.append(
            {
                "name": m.get("name") or None,
                "alias": m.get("alias"),
                "datatype": datatype,
                "field": field,
                "value": value,
                "timestamp": _ms_to_iso(m.get("timestamp") or payload_ts),
            }
        )
    return out


def on_message(client, userdata, msg):  # noqa: ARG001
    try:
        parts = msg.topic.split("/")
        if len(parts) < 4:
            return
        group_id, msg_type, edge_node_id = parts[1], parts[2], parts[3]
        device_id = parts[4] if len(parts) > 4 else None

        metrics = decode_metrics(msg.payload)
        if metrics is None:
            logger.debug("undecodable payload on %s; ignoring", msg.topic)
            return

        if msg_type in ("NBIRTH", "NDATA", "NDEATH") and not device_id:
            if msg_type == "NBIRTH":
                register_birth_aliases(group_id, edge_node_id, metrics, reset=True)
            _on_node_message(group_id, msg_type, edge_node_id, metrics)
            return
        if not device_id:
            return
        # Values, liveness and pushes are kept under the issued id, the device's elementId. The
        # alias and datatype tables stay keyed on the topic's own id, as a birth declares them.
        sparkplug_id = issued_device_id(edge_node_id, device_id)
        if msg_type == "DDEATH":
            _on_device_death(sparkplug_id, edge_node_id)
            return
        if msg_type == "DBIRTH":
            register_birth_aliases(group_id, edge_node_id, metrics, device_id=device_id)
        if msg_type not in ("DBIRTH", "DDATA"):
            return
        # Before the values are staged, so a birth's VQTs carry the device's new status.
        _hear_device(sparkplug_id, edge_node_id, "ONLINE" if msg_type == "DBIRTH" else None,
                     time.time())

        named = {}
        for metric in metrics:
            name = resolve_metric_name(group_id, edge_node_id, metric)
            if not name or is_plumbing_metric(name):
                # Not observations, so not components: ingestion leaves them out of
                # `last_birth_metrics` for the same reason.
                continue
            if metric.get("field") in UNSERVED_VALUE_FIELDS:
                continue
            value = metric_value(group_id, edge_node_id, device_id, name, metric)
            record_value(sparkplug_id, name, value, metric["timestamp"])
            named[name] = {"value": value, "timestamp": metric["timestamp"]}
        # A birth is staged even with no values: the device's status changed.
        if (named or msg_type == "DBIRTH") and sparkplug_id in _watched_prefixes():
            _stage_and_push(sparkplug_id, metrics_for(sparkplug_id), named)
    except Exception:  # noqa: BLE001
        logger.exception("failed to handle %s", msg.topic)


def start_mqtt():
    import paho.mqtt.client as mqtt

    # MQTT 5 with paho 1.6.1's v1 callback API -- the protocol and the callback style are separate
    # choices, and only paho 2.x would force the latter to move. NOT for the DISCONNECT reason
    # code: mosquitto sends one and paho 1.6.1 discards it (measured; see ingestion.py's
    # on_disconnect). This is on v5 because the rest of the platform is.
    client = mqtt.Client(client_id=f"i3x-service-{os.getpid()}", protocol=mqtt.MQTTv5)
    if MQTT_USER and MQTT_PASSWORD:
        client.username_pw_set(MQTT_USER, MQTT_PASSWORD)
    if MQTT_TLS_ENABLED:
        if not MQTT_TLS_CA_FILE or not os.path.exists(MQTT_TLS_CA_FILE):
            # Fails closed. TLS that does not verify is indistinguishable from a successful
            # interception, so a missing CA stops startup rather than degrading to plaintext.
            raise SystemExit(
                f"MQTT_TLS_ENABLED is set but the CA file {MQTT_TLS_CA_FILE!r} is missing."
            )
        client.tls_set(ca_certs=MQTT_TLS_CA_FILE)

    # `properties` is the MQTT 5 signature and defaults so the function is callable under either
    # protocol. `rc` is a ReasonCodes under v5 and `== 0` still holds -- paho's ReasonCodes.__eq__
    # compares against int.
    def on_connect(c, u, f, rc, properties=None):  # noqa: ARG001
        if rc == 0:
            logger.info("MQTT connected; subscribing to spBv1.0/#")
            c.subscribe("spBv1.0/#", qos=0)
        else:
            logger.error("MQTT connection refused, rc=%s", rc)

    def on_disconnect(c, u, rc, properties=None):  # noqa: ARG001
        # BEFORE THIS THERE WAS NO on_disconnect, so a drop was silent. A ReasonCodes here would
        # mean the broker stated a reason; on paho 1.6.1 that does not happen even under v5, so in
        # practice this reports paho's own MQTT_ERR_CONN_LOST. The branch stays because a newer
        # paho would take it. A log line either way -- the loop below reconnects and should.
        if rc == 0:
            return
        if isinstance(rc, int):
            logger.warning("MQTT connection dropped (paho rc=%s); no reason from the broker. "
                           "Reconnecting.", rc)
        else:
            logger.warning("MQTT disconnected by the broker: %s (reason code %s). Reconnecting.",
                           rc, int(rc.value))

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message

    def run():
        while True:
            try:
                # v5's spelling of clean_session. NO SESSION EXPIRY INTERVAL: Sparkplug's
                # NDEATH is the Last Will, and a surviving session would delay it.
                client.connect(MQTT_HOST, MQTT_PORT, 60, clean_start=True)
                client.loop_forever()
            except Exception as exc:  # noqa: BLE001
                logger.warning("MQTT connection failed: %s; retrying in 5s", exc)
                time.sleep(5)

    threading.Thread(target=run, name="mqtt", daemon=True).start()
    return client


def start_reaper():
    def run():
        while True:
            time.sleep(REAPER_INTERVAL_SECONDS)
            try:
                for sid in registry.reap():
                    logger.info("reaped idle subscription %s", sid)
            except Exception:  # noqa: BLE001
                logger.exception("subscription reaper failed")

    threading.Thread(target=run, name="reaper", daemon=True).start()


# The service-role key under both names it has: the legacy JWT and the current sb_secret_ key.
SERVICE_KEY_VARIABLES = ("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY")


def service_keys_in_environment(environ=None):
    """The service-role key variables set (non-empty) in this environment."""
    environ = os.environ if environ is None else environ
    return [name for name in SERVICE_KEY_VARIABLES if environ.get(name)]


def main():
    # THE ONE STARTUP REFUSAL. This process must never hold a service-role key: it authenticates the
    # caller and queries as them, and a key in the environment would let a future code path bypass
    # RLS for the whole address space. Refusing to start is the only check that cannot be forgotten,
    # and it turns a silent privilege escalation into a container that will not boot.
    held = service_keys_in_environment()
    if held:
        raise SystemExit(
            "%s %s set in this process's environment. The i3X service queries PostgREST as the "
            "CALLER so that RLS applies to the address space; holding a service-role key would "
            "defeat that. Remove it from the i3x-service environment."
            % (" and ".join(held), "is" if len(held) == 1 else "are")
        )
    if not SUPABASE_GATEWAY_KEY:
        logger.warning(
            "SUPABASE_PUBLISHABLE_KEY is not set -- PostgREST reads will be refused by the "
            "gateway."
        )

    start_mqtt()
    start_reaper()
    start_token_use_recorder()
    server = ThreadingHTTPServer((LISTEN_HOST, LISTEN_PORT), Handler)
    server.daemon_threads = True
    logger.info(
        "i3X %s server listening on http://%s:%d/v1 (subscriptions: ttl=%ss, queues %d batches, "
        "%d MiB per principal, %d MiB in all)",
        SPEC_VERSION,
        LISTEN_HOST,
        LISTEN_PORT,
        SUBSCRIPTION_TTL_SECONDS,
        SUBSCRIPTION_QUEUE_LIMIT,
        MAX_QUEUED_MIB_PER_PRINCIPAL,
        MAX_QUEUED_MIB,
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
