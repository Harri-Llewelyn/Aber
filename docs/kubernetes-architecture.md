# Kubernetes Hosting — Design and Rationale

**In short:** why Aber's Kubernetes deployment is built the way it is. Read this before changing the
Helm chart. To install or run Aber, use [`help/site/install.md`](../help/site/install.md) or the
[runbook](../deploy/k8s/README.md) instead.

This document is the **why** behind the Helm chart in `deploy/helm/aber`: the decisions that
are not obvious from reading the templates, and the failures each one exists to prevent. The
operational half — install, upgrade, teardown, hardening — is
[`deploy/k8s/README.md`](../deploy/k8s/README.md), with its steps in
[`help/site/running-the-server.md`](../help/site/running-the-server.md).

> **September 2026.** Docker Compose was the second deployment target when this was written and
> has since been removed. The comparisons below are the record of why the chart is shaped as it is,
> not a description of a live alternative.

Source files across the repository cite this document **by section number** (`§2.3`, `§5.1`, …), so
those numbers are a stable interface: add sections, never renumber them.

Nearly every heading below records a failure mode rather than a feature. That is deliberate — in
almost every case the symptom appears somewhere other than the cause, which is what makes these
worth writing down at all.

## Foundational decisions

Four decisions constrain everything that follows, so they are recorded first.

| # | Decision | Where it shows up |
|---|---|---|
| 1 | **Target: local on-prem k3s.** PVCs on the built-in `local-path` StorageClass; MQTT exposed via k3s's built-in ServiceLB (Klipper) or NodePort | §3.3, §5.1, §7.2, §9-M5 |
| 2 | **Mosquitto credentials: the Dynamic Security plugin**, its document on a PVC, reconciled by an initContainer on every start. Option B (`password_file` in a Secret, sidecar `SIGHUP` on change) is what shipped first and is retired; Option C (`mosquitto-go-auth` against Supabase Postgres) is no longer pursued, the plugin having given revocation and inventory without a broker-auth redesign | §5.1, §9-M1 |
| 3 | **Ingress: subdomain routing** under `global.publicBaseDomain` (`app.`, `api.`, `nodered.`, `grafana.`, `studio.`, `docs.`, `mqtt.`) | §7.1, §7.3, §9-M3 |
| 4 | **Secrets: plain Kubernetes Secrets** with `values-dev` defaults. External Secrets Operator / SOPS are supported through the `existingSecret` seam rather than templated | §3.2, §10 |

`local-path` is a **node-local hostPath provisioner**: a PVC is bound to the node that first
schedules its pod, `ReadWriteOnce` is the only access mode, and there is no replication. That suits
this stack — every stateful component here is already single-writer for its own reasons
(§3.3, §5.1, §6.1) — but it makes two things load-bearing rather than optional: the
`fsGroup` settings in §9-M5, because the provisioner creates directories `root:root` 0777 and
several of these images refuse to run as root; and backups (§10), because there is no storage layer
underneath to fall back on.

## Goal and posture

Kubernetes became the **primary** way the platform is built and served, with Docker Compose kept
for a time as the one-command path for local development and CI's e2e job; that second target has
since been removed (`npm run dev:up` on k3d is the one-command path now). It was an *addition of
a deployment target*, not a rewrite — the container images, the init scripts and the SQL migrations
were shared substrate, and only the **wiring** was expressed twice.

The wiring is the whole job. `docker-compose.yml` is 36 KB of which very little is service
definition; the rest is ordering (`depends_on` / `condition:`), secret fan-out (the
`x-nodered-auth-env` anchor), config rendering (`supabase-kong-init`'s `sed`, Grafana's entrypoint
`sed`), and the recurring host-facing-vs-internal URL split. Kubernetes has a native answer for
each, and in several cases a *better* one — three Compose services exist only to work around
Compose's lack of templating and disappear entirely under Helm.

### Guiding principle: keep the names

**Kubernetes Service names must be identical to the Compose service names** (`supabase-db`,
`supabase-envoy`, `supabase-rest`, `mosquitto`, `timescaledb`, …). In-cluster DNS then resolves
`http://supabase-envoy:8000` inside the namespace exactly as Docker's embedded DNS does, and every
compose-internal URL already in `grafana.ini`, the gateway config, `settings.js` and the edge-function
environment keeps working with **no change**. The diff between the two topologies collapses to the
host-facing URLs, which is where it genuinely belongs.

There is one deliberate exception, covered in §3.4 (Realtime's tenant hostname).

---

## 1. Tooling decision

**Helm, one umbrella chart, in `deploy/helm/aber/`.**

Rationale, briefly, since the alternative is reasonable:

- The stack's dominant pattern is *one secret consumed by many services in slightly different
  forms* — `SUPABASE_JWT_JWKS` reaches PostgREST, Realtime, Storage, the gateway and Node-RED;
  `POSTGRES_PASSWORD` is composed into four different DSNs. Helm's `_helpers.tpl` is the
  direct equivalent of the `x-nodered-auth-env` YAML anchor and preserves the property that anchor
  exists to guarantee: **one definition, so the values cannot drift between the writer and the
  reader.** Kustomize expresses shared *patches*, not shared *values*, and would reintroduce the
  drift the anchor was written to prevent.
- Two config files need secrets substituted into them: the gateway template and Grafana's
  `datasources.template.yml`. Kubernetes gives both a real rendering step (an initContainer, §4.5
  and §7.4), which is what deletes Compose's gateway init container and Grafana's `sed` entrypoint.
- `helm upgrade` hooks give ordered, re-runnable migration Jobs, which is the direct replacement
  for `depends_on: condition: service_completed_successfully`.

Kustomize overlays are still available for per-site tweaks on top of `helm template` output if a
deployment wants them. Do **not** split into per-service subcharts initially — the coupling is too
tight and the indirection would cost more than it saves. Upstream community subcharts (Grafana,
Mosquitto) are explicitly *not* adopted: this stack configures both in ways their charts do not
anticipate, and a values-schema mismatch is a worse problem than 60 lines of Deployment.

---

## 2. Substrate refactors shared by both targets

These are code changes, not manifests. Each removes something that is merely awkward on Compose but
genuinely blocking on Kubernetes, and each benefits both targets — which is why they live in the
application code rather than in the chart.

### 2.1 Frontend: runtime configuration instead of build-time baking

`frontend/Dockerfile` bakes `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_ENABLE_REALTIME`,
`VITE_GITHUB_REPO_URL` and `VITE_GRAFANA_URL` into the bundle, because Vite inlines
`import.meta.env` at build. On
Compose that is fine — the image is built locally per stack. On Kubernetes it means **one image
cannot serve two environments**, which breaks the build-once-promote-the-artifact model that is the
main reason to move to Kubernetes in the first place.

`frontend/src/config.js` resolves each setting runtime-first,
build-time-second; `frontend/public/config.js` is a shipped no-op placeholder that a Kubernetes
ConfigMap is mounted over. Both paths run the same code, so Compose behaves exactly as before.

- **Keys are the `VITE_*` names, unchanged**, so a ConfigMap is generated from the same variable
  names `.env` and the Dockerfile already use and there is no second vocabulary to keep in step.
  `VITE_ALLOW_SIGNUP` was folded in here once and has since been removed entirely: it gated the
  sign-up *form* while `GOTRUE_DISABLE_SIGNUP` left the endpoint behind it open, so it never
  controlled anything. The server-side flag is now the only switch and the dashboard offers no
  sign-up path at all.
- **`BUILD_TIME_SETTINGS` uses static property accesses, and that spelling is load-bearing.** Vite
  substitutes `import.meta.env.VITE_FOO` *textually*; a dynamic `import.meta.env[name]` lookup is
  not a substitution site and would read `undefined` for everything in a production bundle. Every
  name in `RUNTIME_SETTING_NAMES` must appear literally in that object — a test asserts the key
  sets agree.
- **An unsubstituted template placeholder counts as absent.** A `config.js` rendered but never
  substituted leaves `${VITE_SUPABASE_URL}` behind, and that is *worse* than no value: the client
  constructs, every request fails against a nonsense origin, and nothing names the cause. Same
  guard as the gateway's leftover-marker scan (§2.3), for the same reason.
- **NGINX serves `/config.js` `no-store`.** The bundle around it is content-hashed and cached
  normally, but this file has a fixed name and exists to differ between deployments; a cached copy
  would point a redeployed dashboard at the previous environment's Supabase URL, which surfaces as
  an auth failure rather than as a stale asset.
- **`vite.config.js` fails fast unless `VITE_RUNTIME_CONFIG=true`.** That opt-out matters: without
  it the Kubernetes build would have to be fed dummy values purely to pass the check, and those
  dummies would sit in the bundle as a fallback that *masks* a missing ConfigMap instead of
  surfacing it.

**A subtlety in the built output:** `vite build` **injects the bundle's `<script
type="module">` into `<head>`**, which put it textually ahead of a `/config.js` tag left in
`<body>`. Execution order was still correct — a classic script is parser-blocking, a module script
is deferred — but the built `index.html` read in the opposite order to the one it ran in, which
invites a later "fix". The tag now sits in `<head>`, and the test asserts the property that
actually matters (no `type=`/`defer`/`async` on it) rather than mere document order.

**This changed a documented invariant.** `VITE_ENABLE_REALTIME` used to be inlined by Vite at build
time, so flipping it meant rebuilding the frontend image. That is now true of the **Compose path
only** — on Kubernetes the value comes from a ConfigMap and changes with a `helm upgrade`.
`frontend/src/config.js` resolves every `VITE_*` setting runtime-first, build-time-second, and its
header records why.

The anon key moving from bundle to ConfigMap is not a security change — it is `anon`, it is public
by design, and it is already readable in the shipped bundle.

### 2.2 Edge runtime: build an image instead of mounting the repo

`supabase-functions` used to bind-mount `./supabase/functions` and the appliance's template
directory, then use a shell entrypoint to read the template files into `GW_BUNDLE_*` variables
because an edge-runtime user worker has no filesystem access to the mount. There is no repository
on a cluster node to mount, and "which revision of `aas-export` is running" must be a property of
the deployed artefact if a rollback is to roll the functions back.

`supabase/functions/Dockerfile` bakes the functions in. The appliance's files no longer travel as
environment variables at all: they are part of the platform playbook under
`forge/gateway-platform/`, which `scripts/sync-gateway-platform.mjs` writes into a generated module
under `_shared/` that the functions import like any other code. The entrypoint's one remaining
export is the platform's root for the one-liner's pin.

- **The build context is the repository root** by convention, shared by the release workflow and
  the dev loop: `docker build -f supabase/functions/Dockerfile .`. Nothing outside
  `supabase/functions/` is copied any more.
- **`.dockerignore` added at the root and in `frontend/`.** The root context now includes the whole
  repository, so this is no longer optional; `frontend/.dockerignore` excludes `node_modules`,
  where the host's tree can carry platform-specific binaries the alpine builder cannot execute. It
  deliberately does **not** exclude `public/`, which now carries `config.js`.
- **Dependencies are resolved at build time.** The build caches every import against
  `deno.lock` and boots each function with no network, so the image runs where nothing is
  reachable (`supabase/README.md`, *Edge function dependencies*).
- **The Dockerfile removes itself and `offline-check.sh` from the functions directory after
  copying.** Inert today —
  `main/index.ts` is an allow-list, so nothing dispatches to it — but a stray non-TypeScript file
  in the functions root is what a future runtime's directory scan trips over.
- Compose keeps bind-mounting, for hot-reload. Both run identical code; only delivery differs.

`deno_cache` stays a Compose-only volume; on Kubernetes an `emptyDir` covers it.

### 2.3 Gateway config: template, don't `sed`

`supabase/envoy.yaml` is a **template**, not a config: eighteen `__UPPER_SNAKE__` placeholders,
mirrored into the chart (§3.5) and substituted at boot by the gateway's `render-config`
initContainer from environment variables, the keys among them sourced from the Secret. Helm has
templating and does not use it here, for the reason §4.5 gives: with `secrets.existingSecret` the
chart cannot see the keys.

One template is the point: the file a developer edits is the file the cluster runs, so a route
cannot exist in one and be missing from the other. `scripts/check-gateway-surface.mjs` asserts that
the substituter knows every placeholder and that each is still a placeholder, and it holds the route
inventory ([`docs/gateway.md`](gateway.md)).

The substituter carries three guards, each against a failure that otherwise looks healthy:

- **An empty key or JWT is refused.** An empty key substituted into the Lua filter is matched by any
  caller sending an empty `apikey`, and an empty JWT answers 401 to every request while every pod
  reports healthy.
- **The Realtime upstream host must begin with the label `realtime-dev`** (§3.4). Realtime reads
  its tenant from that label and answers every WebSocket handshake with a bare 403 otherwise.
- **The leftover scan matches any `__UPPER_SNAKE__` marker**, so a placeholder added to the
  template and forgotten in the substituter fails loudly. It **skips comment lines**: the template's
  own header documents the convention by name, and a whole-file scan flagged the documentation of
  the rule as a violation of it.

This section first described Kong and the Compose init container that rendered its config. What
those taught is in `docs/gateway.md`, *History*.

### 2.4 Grafana datasource: render, don't `sed`

Grafana's entrypoint is a `sed` that substitutes `DB_PASSWORD` into a datasource template, which is
why the `grafana_provisioning_datasources` volume exists. On Kubernetes, the `render-datasource`
initContainer renders the same template into an `emptyDir` mounted at
`/etc/grafana/provisioning/datasources` (§7.4 says why not Helm); the custom entrypoint and the
volume both go away and Grafana runs its stock `/run.sh`.

**The placeholder moved from `${DB_PASSWORD}` to `__DB_PASSWORD__`**, matching the gateway
template. The shell form had to survive Compose's variable substitution *and* sed's, which is what produced the
barely-readable `sed "s/\$${DB_PASSWORD}/$$DB_PASSWORD/g"`; the new form needs no escaping in either
substituter, and the renderer has the same empty-value check and leftover-marker scan as the
gateway's (§2.3).

Grafana provisioning files also support `$__env{VAR}` interpolation — the mechanism `grafana.ini`
already uses for `GRAFANA_OAUTH_CLIENT_SECRET` — which would remove the rendering step entirely on
both targets. Deliberately **not** taken: it is a behavioural bet that cannot be confirmed without
running the stack, and rendering is unambiguous. It remains an available simplification.

### 2.5 `validate.py` runs in-cluster

`ingestion/validate.py` defaults to `localhost:5433` / `localhost:1883` because it normally runs on
the host outside the Compose network. Under Kubernetes the natural place to run it is **as a Job
inside the namespace**, where the service names are the correct ones — and because Service names
are kept identical to the Compose service names, in-cluster is the *simpler* of the two
configurations: no port-forwarding and no host/port rewriting, which is the opposite of the Compose
case CI has to special-case today.

Everything in the script was already `os.getenv`, but one default was wrong for that path:

- **`SUPABASE_DB_PORT` used to default unconditionally to `54322`**, the *published* port. `DB_PORT`
  already carried a conditional — 5433 only when `DB_HOST` is unset — but its Supabase counterpart
  did not, so an in-cluster run setting `SUPABASE_DB_HOST=supabase-db` would inherit 54322 and fail
  to connect. That path is only used by the fixture cleanup, so it would surface **late and
  misleadingly**: as leftover rows in an append-only audit table, not as a configuration error.
  It now mirrors `DB_PORT`'s conditional.
- The resolved-target banner gained the Supabase database and Node-RED lines, and its comment now
  covers both misconfiguration directions (host defaults used in-cluster point the script at its
  own pod's localhost, where nothing listens).
- `NODERED_BASE_URL` deliberately gained **no** conditional default: there is no separate host
  variable to key off, and inferring from something like `KUBERNETES_SERVICE_HOST` would be magic
  that reads worse than the one environment variable the Job sets anyway.

---

## 3. Chart skeleton and the data tier

The foundation: the release Secret, the two databases as StatefulSets, and the Services whose names
are load-bearing.

| Object | Notes |
|---|---|
| `Secret` (release-prefixed) | Skipped entirely when `secrets.existingSecret` is set — the seam external secret managers plug into (§10.4) |
| `ConfigMap` timescaledb-init | Mirrored from `./timescaledb/init` by `scripts/sync-helm-chart-files.mjs` |
| `Service` timescaledb + headless | Name matches Compose; port 5432 |
| `Service` supabase-db + headless | Name matches Compose; port 5432 |
| `Service` realtime-dev | Named for the **tenant** (§3.4) |
| `StatefulSet` timescaledb | 3 probes, `fsGroup: 999`, `local-path` PVC |
| `StatefulSet` supabase-db | 3 probes, `fsGroup: 999`, `local-path` PVC |

Two constraints here are pure Helm mechanics and cost real time to rediscover: comment chomping
after a document separator (§3.1), and the fact that Helm cannot read the repository's own config
files (§3.5).

### 3.1 Layout

```
deploy/
  helm/aber/
    Chart.yaml
    values.yaml                          documented defaults; NO working credentials
    values-dev.yaml                      local k3s: local-path, demo secrets from .env.example
    values-prod.yaml.example             externalised secrets, real storage sizing
    files/**                             mirrored from the repository — see §3.5
    templates/
      _helpers.tpl                       labels, validation, DSNs, the nodered-auth env block
      NOTES.txt                          post-install output; also where validation is triggered
      secret.yaml                        skipped when secrets.existingSecret is set
      data/{timescaledb-configmap,timescaledb-statefulset,supabase-db-statefulset}.yaml
      supabase/realtime-service.yaml     the name is the decision — §3.4
      supabase/{auth,rest,envoy,functions,storage,meta,studio,realtime-deployment}.yaml
      jobs/{db-roles-init,db-init,storage-init}.yaml
      jobs/{backup-cronjob,timescaledb-maintenance}.yaml
      jobs/{e2e-validate-job,e2e-aas-export-job}.yaml
      messaging/mosquitto.yaml
      apps/{frontend,ingestion,node-red,i3x-service}.yaml
      obs/{grafana,swagger-ui,servicemonitors}.yaml
      tests/test-fdw.yaml                the helm-test gate — §9-M6
      tests/test-{api,broker,ingestion,dashboard}.yaml   what a site depends on
      ingress.yaml
      networkpolicy.yaml
      {pdbs,hpas}.yaml
  k8s/README.md                          runbook: prerequisites, dev loop, releases, hardening
```

**Validation is triggered from `NOTES.txt`.** It has to live somewhere that renders on every
install, upgrade and `helm template`; putting it in a resource template would skip the checks
whenever that resource was disabled, which is exactly when a values file is most likely to be
wrong.

**A `{{- /*` comment immediately after a `---` separator silently corrupts the document.** The
leading `{{-` chomps the newline that terminates the separator, yielding `---apiVersion: v1` on one
line. `helm template` emits it happily and even `grep '^---'` still matches, so it looks fine;
`helm lint` catches it as `invalid Yaml document separator`. Use the non-chomping `{{/* … */}}`
form after a separator.

### 3.2 Secrets — the coupling trap

`.env` becomes a Secret. One thing must be got right or the stack fails in a way that reads as an
auth bug:

**`SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are JWTs *signed by* the private key in
`SUPABASE_JWT_KEYS`**, whose public half every verifier takes as `SUPABASE_JWT_JWKS`
([supabase/README.md](../supabase/README.md#signing-with-es256)). A Helm template that generates a
random key pair on install (the obvious convenience) silently invalidates both pre-minted keys, and
every request through the gateway's key check then fails against a stack that otherwise looks
healthy. They are a **set**: either all are supplied by the operator, or all are generated together
by a pre-install Job that mints the JWTs from the generated pair. **Supplied** is the choice here: `values.yaml` refuses to install if
they are absent (`fail` in a helper), and `values-dev.yaml` carries the `.env.example` demo values
explicitly marked as such.

Same class of constraint, less severe: `REALTIME_DB_ENC_KEY` must be exactly 16 characters and
`REALTIME_SECRET_KEY_BASE` at least 64, or the container refuses to boot. Assert both in a helper
so the failure is a legible Helm error rather than a CrashLoopBackOff.

Secret *management* (SOPS / Sealed Secrets / External Secrets Operator) sits outside the chart — see
§10.4. The chart itself renders a plain Secret.

`aber.validateSecrets` fails the render listing every missing field by both
its values path and its environment-variable name; `aber.validateRealtime` asserts the two
Realtime lengths. All are skipped when `secrets.existingSecret` is set, because the values are then
not the chart's to see — that switch is the seam an external secret manager plugs into with no
template rewrite, and it is exercised in CI so it cannot rot. The Secret's **keys are the
environment-variable names**, not values-file names, so an externally-managed Secret has one obvious
contract to satisfy.

### 3.3 TimescaleDB and Supabase Postgres

Both become **StatefulSets** with `volumeClaimTemplates`, `replicas: 1`, and a headless Service
plus the normal ClusterIP Service under the compose-equivalent name. `storageClassName` defaults to
`local-path` (k3s's built-in), overridable in values; access mode `ReadWriteOnce`, which is all
`local-path` offers and all any of these need.

**`postgres_fdw` must reach TimescaleDB at `timescaledb:5432`, never the published 5433** — the
foreign server is what makes `public.telemetry` readable through PostgREST, and a wrong port there
fails as "relation cannot be queried" rather than as a connection error. Verified against
`0001_baseline_schema.sql`: it takes `ts_host`/`ts_port` as psql variables and already defaults them
to `timescaledb`/`5432` when unset, and Compose passes exactly those. **The chart must pass the
same values, and §9-M6 is the test that pins it.** This is a verification obligation, not a defect.

- TimescaleDB's `./timescaledb/init` mount → ConfigMap at `/docker-entrypoint-initdb.d`. Carry
  over the existing caveat verbatim: **these scripts run only on an empty data directory**, so
  changing them requires deleting the PVC, not just rolling the pod.
- `supabase-db` needs no init mount; the migrations arrive via the db-init Job.
- Probes from the Compose healthchecks: `pg_isready` as an `exec` readiness probe, plus a
  `startupProbe` with a generous `failureThreshold` (the Compose config already allows a 30s
  `start_period`).

**Do not reach for CloudNativePG or an HA Postgres operator here.** The `supabase/postgres`
image carries the extension set and the `supabase_admin` / `authenticator` / `supabase_auth_admin`
role scaffolding that GoTrue, PostgREST, Realtime and Storage all assume; running it under an
operator means a custom operator image and re-deriving that scaffolding. Single instance plus
backups (§10.3) is the deliberate position — see §11 for what taking it further would cost.

### 3.4 Realtime's tenant hostname — the one naming exception

Realtime resolves its tenant from the **leading hostname label** of the `Host` header, which is why
Compose gave it the network alias `realtime-dev.supabase-realtime` and the gateway addressed it as
such. Kubernetes has no per-Service aliases of that shape.

**Name the Service `realtime-dev`.** The gateway sends `Host: realtime-dev`, whose leading label is
the tenant `SEED_SELF_HOST` creates. Envoy preserves the downstream `Host` unless told otherwise, so
`supabase/envoy.yaml` carries an explicit `host_rewrite_literal` for that route; a gateway that
forwards the downstream `Host` unchanged would send `api.<domain>` and every handshake would get a
bare 403. The Service name is load-bearing too: `aber.validateRealtimeServiceName` refuses an
install that renames it, and it is the Kubernetes-native equivalent of the Compose alias.

The Service is a separate template file from its Deployment, because the *name* is the architectural
decision and the workload behind it is ordinary.
`aber.validateRealtimeServiceName` refuses any other name at render time, and the gateway's
initContainer refuses a `REALTIME_UPSTREAM_HOST` without the `realtime-dev` label at boot (§2.3):
one invariant, checked twice.

The chart therefore hands the gateway the Realtime upstream's host and address as two placeholders
(`__REALTIME_UPSTREAM_HOST__`, `__REALTIME_UPSTREAM_ADDRESS__`), and the host rewrite is the part
any future gateway has to reproduce.

`replicas: 1`, always: Realtime holds a logical replication slot and clustering multiple nodes
requires `DNS_NODES` configuration the stack does not have.

---

### 3.5 Helm cannot read the repository's own config files

This constraint shapes every mounted config file in the chart. `.Files.Glob` is scoped to the chart
directory and `..` is rejected outright — but the files the chart must mount are the *same files*
`docker-compose.yml` bind-mounts: the TimescaleDB bootstrap scripts, the gateway template, the Grafana
datasource template, the Mosquitto config and ACL, and the Node-RED flow. Two hand-maintained copies
of those is precisely the drift a shared substrate exists to avoid.

**`scripts/sync-helm-chart-files.mjs` mirrors them into the chart, and CI runs it with `--check`.**
Same guard-rail discipline as `check-mtconnect-seed-sync.mjs` and the isUuid/metric-group checks.

- **The copies are committed**, deliberately. A chart must install from a packaged `.tgz` with no
  build step; generating them at package time would make the repository and the artefact disagree
  about what is deployable.
- Line endings are normalised before comparison, or the check reports drift on every Windows
  machine and nothing useful in CI.
- The script owns its destination directories and **deletes orphans**, so a renamed source file
  cannot leave a stale copy the chart goes on mounting.
- The ConfigMap template **fails the render** when the glob matches nothing, rather than mounting
  empty. That is worth the strictness here specifically: the postgres entrypoint runs initdb
  scripts only on an *empty* data directory, so a historian that comes up without its hypertable
  cannot be repaired by re-running anything — the PVC has to be destroyed. An empty ConfigMap
  would mount cleanly, start cleanly, and fail at the first telemetry write.

### 3.6 The release Secret has a ceiling, and the chart had reached it

Helm stores every release as **one Secret**, holding the chart archive *and* the rendered manifest,
and a Secret may not exceed 1 MiB. That is not a soft limit: `helm upgrade` exits on
`Secret ... is invalid: data: Too long`, which reads as a broken chart rather than a full one.

**The ceiling on the measured number is 786,432, not 1,048,576.** The Secret holds
`base64(gzip(json))` and the limit applies to the base64 text, so the useful figure is the gzip
payload against three quarters of the cap. Measured on the dev cluster at revision 99: 1,034,052
bytes stored over 775,537 gzipped — exactly 4/3. The CI step *Verify The Release Fits Helm's Secret*
compresses the same payload at Helm's own level and compares it with that number.

**What is counted, and what is not.** `files/` is paid for twice, once in the archive and again in
the ConfigMap it renders into. A template's `{{/* */}}` comment blocks ship in the archive even
though they render to nothing, and a `#` line inside a block scalar renders, so it is paid for
twice as well. `Chart.yaml` and `values.yaml` are **not** archive files: Helm stores them parsed, as
`chart.metadata` and `chart.values`, so neither file's comments reach the release at all. The
estimator counted them as raw files until this was measured against a decoded Secret, which
over-stated the payload by about 27 KB and pointed the step's own advice at bytes that trimming
`values.yaml` cannot recover.

**The levers, and what was decided about each.**

| Lever | Decision | Reason |
| :--- | :--- | :--- |
| The two API specifications into the `swagger-ui` image | **Taken** | ~155 KB, the largest single object. `swagger-ui` is their only reader, and the precedent is the migrations in `db-init`. |
| `node-red-init.mjs` into the `node-red` image | **Taken** | The initContainer already runs on that image, and must, because it evaluates a `settings.js` that requires out of its `node_modules`. |
| The templates' comment blocks | **Taken, as three sweeps** | Applied `CONTRIBUTING.md`'s comment rule rather than deleting comments. Worth roughly a tenth of the source, not the whole of it. |
| The TimescaleDB maintenance SQL into an image | **Declined** | It would move to `db-init`, widening that image's build context to the repository root, and the historian's initdb bootstrap must stay a ConfigMap regardless. Revisit if headroom gets short. |
| The broker's reconcile, the credential service and the backup service into their images | **Taken** | ~72 KB. Declined at first, so that a script change needed no image rebuild; taken when 1.4 passed the failure line. The containers that run them were already on the `gateway-credential` and `backup-service` images, so nothing moved between images. |
| The Grafana dashboards and alert rules | **Kept** | There is no custom Grafana image, and this is the group that grows. It is what the headroom is for. Panel descriptions are held to about thirty words; the argument behind each lives in `ingestion/README.md` and `docs/remote-gateways.md`, not in the panel. |
| The argument inside the chart's `files/` and `_helpers.tpl`, moved to the README beside each | **Taken, as eight PRs (#450)** | Half the payload was comment text. Moving each file's reasoning into its README and keeping one or two lines per decision recovered 40-76% of the delete-every-comment bound per file, where the three template sweeps above, which kept every fact in place, recovered a tenth. The bytes leave the release only when the argument leaves the file. The rule that came out of it: a comment states what is true at the line, and why is in the README. |
| The same move again, for `_helpers.tpl`, the gateway's `envoy.yaml` and the broker's template | **Taken (#1909)** | 1.12 brought the chart back to the failure line. The argument went to the docs that already held each subject: §12 for the helpers, `docs/gateway.md` for the gateway, and §5.1 for the broker. About 28 KB, 8.7, 10.5 and 8.7 KB per file in that order. `templates/networkpolicy.yaml` is the next file by the size of its comments. |
| Helm's `sql` storage driver | **Declined** | It removes the ceiling, but it is a property of the operator's Helm client rather than of the chart, so every operator would have to set it. |

**Result: 775,537 gzip bytes to 557,372, or 98.6% of the ceiling to 70.9%.** A week of
additions then took it back to 628,884 (80.0%), past the warning; the comment sweep of 2026-09-27
took it to **540,748, or 68.8%**, measured on `main` with the CI step's own method. 1.4 took it to
669,089 (85.1%), past the failure line; moving the broker's and the backup service's scripts into
their images took it to **596,582, or 75.9%**. 1.12 took it to 668,162 (85.0%), 305 bytes under the
failure line; the second comment move took it to **COORDINATOR: CI figure** (639,176 by the same
method locally, which reads about 1,000 bytes lower than CI). The CI step's
thresholds are set against the measured figure — a warning at 75% and a failure at 85% — leaving
room for the roughly 1% it reads low, since the release also carries `info`, `config` and the hook
objects' own framing that the estimate does not reconstruct.

## 4. Supabase control plane and the ordering problem

Nine Deployments (`envoy`, `auth`, `rest`, `realtime`, `storage`, `functions`, `meta`, `studio`,
`swagger-ui`; `meta` and `studio` only where Studio is on), three hook Jobs, and the ConfigMaps carrying the migrations, the seed, the gateway
template and the storage-init script. The OpenAPI specifications are not among them: swagger-ui
is their only reader, so they are baked into its image (swagger-ui/Dockerfile) and the ConfigMap
that carried them is gone -- it was the largest object in the release Secret.

**Three things here cannot be derived from reading `docker-compose.yml`**, and each was established
by probing the images directly:

- **The edge runtime has no health endpoint** (§4.3).
- **Rendering the gateway's config in Helm silently disables its authentication** on the
  `existingSecret` path (§4.5).
- **The port-leak check must be scoped to wiring fields**, because the seed legitimately contains
  `postgres://localhost:5433` (§4.6).

### 4.1 `depends_on` has no equivalent — three mechanisms replace it

| Compose construct | Kubernetes replacement |
|---|---|
| `condition: service_healthy` | readiness probe on the dependency + `wait-for` initContainer on the dependent |
| `condition: service_completed_successfully` (shared state) | Helm hook **Job**, ordered by `hook-weight` |
| `condition: service_completed_successfully` (one pod's volume) | **initContainer** in that pod |

Classify each of the six init services deliberately — getting this wrong is the most likely source
of a boot that half-works:

| Compose service | Becomes | Why |
|---|---|---|
| `supabase-db-roles-init` | Hook Job, weight 0 | Mutates shared DB state. **Load-bearing:** without it `supabase_storage_admin` has no password and storage-api crash-loops on `28P01` with nothing else reporting a problem |
| `supabase-db-init` | Hook Job, weight 10 | Applies migrations + seed. Must wait for `supabase-db` **and** `supabase-auth` — GoTrue installs the `auth` schema the migrations build on |
| `supabase-storage-init` | Hook Job, weight 20 | Creates the buckets through the Storage REST API, and moves a renamed bucket's objects into its new name before deleting it. Must wait for storage-api to have finished its own `storage`-schema migrations |
| `supabase-kong-init` | initContainer | `render-config` in the gateway's own pod: the keys come from the Secret, which the chart cannot read under `existingSecret` (§4.5) |
| `mosquitto-init` | initContainer | Writes the Dynamic Security plugin's document onto the broker's PVC — see §5.1 |
| `node-red-init` | initContainer | Writes into `/data` on Node-RED's own PVC, and must run from the *same image* as the main container (§6.1) |

Hook phase: **`post-install,post-upgrade`**, not `pre-`. `pre-upgrade` would run the migrations
before the new GoTrue is deployed, inverting the dependency. Give each Job a `wait-for` initContainer
polling the dependency's readiness endpoint anyway, so ordering holds even if `--wait` is not used.

`helm.sh/hook-delete-policy: before-hook-creation` so a re-run replaces the previous Job rather than
colliding on the name.

**This is safe precisely because the migrations are idempotent.** The db-init Job (`aber-db-init`)
replays every `*.sql` on every boot with no applied-migrations ledger — a property the beta squash to
`0001_baseline_schema.sql` / `0002_seed_data.sql` was explicitly verified to preserve. A Helm
upgrade re-running the whole set is therefore normal operation, not a risk. Every subsequent
migration must keep that property; Kubernetes does not change the obligation, it just makes it
load-bearing in one more place.

### 4.2 Stateless services

`supabase-auth`, `supabase-rest`, `supabase-envoy`, `supabase-functions`, `supabase-meta`,
`supabase-studio`, `swagger-ui` → plain Deployments. `supabase-rest`, `supabase-envoy` and
`supabase-functions` are the horizontally scalable ones and are the HPA candidates
(§10.2); the rest stay at 1.

### 4.3 Probes — carry the hard-won details across

Three Compose healthchecks encode findings that must survive the translation, or the pods will
never report ready against perfectly healthy servers:

- **storage-api: `127.0.0.1`, never `localhost`.** The image's musl resolver answers `localhost`
  with `::1` first and storage-api binds IPv4 only. A `httpGet` probe uses the pod IP and is fine;
  an `exec` probe copied from Compose must keep `127.0.0.1`.
- **Realtime's tenant health endpoint is authenticated** and the tenant is `realtime-dev`, not
  `realtime` (`SEED_SELF_HOST` ignores `TENANT_NAME`). An unauthenticated probe gets a flat 403
  forever. Use an `exec` probe carrying `Authorization: Bearer $(SUPABASE_ANON_KEY)` from the
  container env — an `httpGet` probe cannot read a Secret into a header without templating the key
  into the pod spec.
- **Studio binds only its own interface without `HOSTNAME=0.0.0.0`**, so its probe fails with
  `ECONNREFUSED`. Keep the env var.

**A fourth, invisible in the compose file — the edge runtime has no health endpoint at all.**
Compose declares no healthcheck for `supabase-functions`, so nothing recorded this. Probed directly
against `supabase/edge-runtime:v1.77.0`:

| Path | Response |
|---|---|
| `/_internal/health` | `404` — `rejected request for unregistered function '_internal'` |
| `/health` | `404` — the allow-list treats it as a function name |
| `/` | `400` — the main service answering an empty service name |
| `/grafana-userinfo` | `401` — a worker spawned and refused an unauthenticated caller |

**Every one of those is a healthy response, and `httpGet` scores all of them as failures** (it
accepts only 200–399). A pod probed that way never becomes ready, and the event reads
`readiness probe failed: HTTP 404` — which looks like a missing function. The image also carries
no `curl` or `wget`, so there is nothing to `exec` with.

The probe is therefore **`tcpSocket`**, which for a request router holding no state and no upstream
pool is a fair readiness signal. Anything stronger means invoking a real function on every probe —
spawning a worker isolate and hitting the database, on a 10s period, forever.

**Assume nothing about a health path; probe the image.** Three of the five probes here would have
been wrong if copied from the pattern of the others.

### 4.4 Object storage

`STORAGE_BACKEND=file` on a PVC works at `replicas: 1` and is the default. For production,
`STORAGE_BACKEND=s3` against MinIO or cloud S3 removes the single-writer constraint — it is a
supported switch in `values.yaml`, and the remaining gap is recorded in §11.

The `asset-3d-models` bucket stays **public-read**: an AAS `File` URL must be dereferenceable by a
viewer holding no session. `AAS_MODEL_PUBLIC_BASE` must be the *ingress* hostname, not the
in-cluster gateway address — see §7.

### 4.5 The gateway's config is substituted in an initContainer, not by Helm

The obvious implementation renders `supabase/envoy.yaml` at template time and puts the result in a
Secret. It is simpler, it works, and **it breaks the `secrets.existingSecret` path in the worst way
available**: with the Secret managed outside the chart, `.Values.secrets.publishableKey` is empty,
and Helm substitutes an **empty string**. The gateway's Lua filter then compares each caller's
`apikey` with an empty key, which any caller sending an empty `apikey` header matches. The gateway
comes up healthy with its authentication silently disabled.

So the chart mounts the **template** as a ConfigMap (it holds no secrets) and the `render-config`
initContainer does the substitution from environment variables sourced from the Secret, into an
`emptyDir`. That:

- works whoever owns the Secret, which is the entire point of the `existingSecret` seam;
- keeps key material out of the rendered manifest, out of `helm get manifest`, and out of any CI
  log or GitOps repository the manifests reach — a CI check now asserts that JWTs appear only
  inside `Secret` objects;
- carries the guards §2.3 lists: the refusal of an empty key or JWT, the `realtime-dev`
  leading-label check, and the leftover-marker scan that skips comment lines.

The cost is that the pod's `checksum/envoy-template` annotation covers the routes but not the keys,
so **rotating an API key needs `kubectl rollout restart deployment/supabase-envoy`**, which the
runbook records.

### 4.6 The port-leak check had to be scoped to wiring fields

The CI guard against a published port leaking into cluster wiring cannot grep the whole rendered
document for `5433`/`54322`. The manifests embed ~400 KB of SQL, and a whole-document scan fires on
`directory_services` rows in the seed that legitimately carry `postgres://localhost:5433` as
*display* metadata for the dashboard's System page, not as a connection this stack makes.

The check is therefore scoped to `value:` / `port:` / `containerPort:` / `targetPort:` lines, and
was confirmed against a deliberate regression. **A check that reports a known-benign hit is worse
than no check**, because the next real hit is dismissed with it.

Those two rows read `localhost:5433` and `localhost:54322` until `0002` gave them their in-cluster
Service addresses, `postgres://timescaledb:5432` and `postgres://supabase-db:5432`. `0085` has
since parameterised the three rows it could — Grafana, Node-RED and Studio, from the
`*_public_url` values `db-init.yaml` already passes psql — so on a configured cluster those three now advertise the ingress hostnames rather than
`localhost`. The two database rows are not among them because no `-v` entry carries their address,
and adding one means editing both db-init call sites. They remain display-only metadata, and `0084`'s
`exposure` column now marks them `INTERNAL` so the page stops offering them as links.

---

## 5. Messaging

`mosquitto` (policy ConfigMap, data PVC, reconciling initContainer, credential-service sidecar,
certificate-reload sidecar under TLS, plus a `mosquitto-external` LoadBalancer) and `ingestion`.

### 5.1 Mosquitto — the item with real design work

The broker was the one component whose Compose design did not translate mechanically, because
the first design **mutated the running broker's config at runtime**: `docker exec …
mosquitto_passwd -b` into a shared volume, then `kill -HUP 1`. Imperative, container-runtime-specific,
and assuming exactly one broker.

Static pieces are easy: `mosquitto.conf` and `mosquitto/dynsec-roles.json` are repository-managed
policy → ConfigMap, mounted read-only. Exposure is covered in §7.

For the credentials, the options weighed, in the order they were tried:

| Option | Shape | Verdict |
|---|---|---|
| **A** | Keep the PVC; rewrite the script to `kubectl exec` | Still imperative, still single-replica-only, and puts cluster exec rights in an operator's hands for a routine task |
| **B** | `password_file` in a **Secret**; a provisioning script patches it; a sidecar watches the projected file and sends `SIGHUP` | **What shipped first.** Declarative and reviewable, but the kubelet's 60–90 s projection delay had to be forced around (§9-M1), the platform principals had to be re-upserted after every reload, and revocation could only rotate a password: a live session stayed connected |
| **C** | Replace file auth with `mosquitto-go-auth` against Supabase Postgres | The best conceptual fit, and a broker-auth redesign. No longer pursued: D gives what C was wanted for |
| **D** | **Mosquitto's own Dynamic Security plugin**, administered over `$CONTROL/dynamic-security/v1` | **What the chart implements.** The broker applies each change to itself at once and persists its own document; `disableClient` drops a live session; `listClients` gives the Access Control page a live inventory. The cost is one PVC, since the document is the broker's own mutable state and the only copy |

**Option D, concretely** (`mosquitto/README.md` is the policy; the measured facts behind it are
listed there):

- The document lives at `/mosquitto/data/dynamic-security.json` on the `mosquitto-data` PVC
  (`resource-policy: keep`). An `assemble-config` initContainer on the credential service's image
  runs `scripts/mosquitto-dynsec-init.mjs` on every start: the roles from the ConfigMap replace the
  stored ones, the platform principals and the plugin's admin are re-hashed from `secrets.mqtt*`
  with the broker's own `mosquitto_passwd`, every gateway client is kept as stored, and a document
  that would lose a client is refused.
- The credential service is a sidecar dialling loopback, sending one plugin command per
  `mosquitto_rr` request as an admin whose role reaches `$CONTROL/dynamic-security/#` only. Three
  verbs: issue, disable, list. Its Role on the API server is `get`/`patch` on one Secret, for the
  playback delivery file alone.
- Every gateway holds one shared `gateway` role, whose `spBv1.0/+/+/%u/#` rules confine it to the
  edge node its username names; the plugin substitutes `%u` from 2.1. 1.3 and earlier generated a
  `gateway-<id>` role per gateway, and the reconcile retires those from the document while the
  broker is down. Nothing sends `deleteRole` to a running broker: deleting a role a connected
  client holds still crashes 2.1.2 (measured).
- The broker's version is load-bearing. 2.1 rewrites every stored password in a form 2.0 cannot
  read, the first time anything changes. So the reconcile keeps the document 2.0 left, once, as
  `dynamic-security.json.pre-2.1` on the same volume, and a rollback to 1.3.x restores it
  (`mosquitto/README.md`, "The document, and who writes it").
- `shareProcessNamespace` is set only with `tls.enabled`, for the `certificate-reload` sidecar; no
  credential path signals anything.

**Decisions that survive from the first design:**

- **`/mosquitto/config` is one assembled `emptyDir`, not a ConfigMap mount.** The TLS stanza is
  appended to `mosquitto.conf` when certificates exist, and a ConfigMap mount is read-only.
- **There is no shared broker account.** One credential with `readwrite spBv1.0/#` would let
  anything holding it forge `DBIRTH`/`DDATA` for any machine on the site — a forgery
  `verify_gateway_binding()` cannot detect, since a message published under a correctly bound device
  satisfies it by construction. Each principal is confined instead; a gateway's username MUST be its
  `sparkplug_id` (the chart fails the render otherwise; a friendly name authenticates and is then
  silently dropped by the broker).
- **The readiness probe is a real authenticated `mosquitto_sub`, not `tcpSocket`.** The broker runs
  `allow_anonymous false`, so a TCP probe passes while every client is being refused with CONNACK 5
  — which is precisely the failure this stack has hit before (a stale or missing credential store).
  Subscribing to `$SYS/broker/version` proves the listener *and* the plugin's document together, and
  needs no application topic to exist.

The external Service is **separate from the in-cluster one**, not a change of type on it: the
in-cluster name must stay a plain ClusterIP so `mosquitto:1883` resolves identically on both targets,
and merging them would tie service discovery to an external IP allocation.

`replicas: 1`, `strategy: Recreate`. Clustering Mosquitto is not a thing; HA needs a different
broker (EMQX/HiveMQ) and is out of scope.

#### What the broker's template decides

`templates/messaging/mosquitto.yaml` says at each line what it does; the reasons are here, in the
file's order.

**The packet ceiling is the one line of `mosquitto.conf` a site sets** (`mosquitto.maxPacketSize`).
Mosquitto refuses a value under 20, and MQTT cannot encode a packet over 268,435,456 bytes, so the
render refuses both. The three listeners authenticate and authorise alike because `mosquitto.conf`
declares `allow_anonymous` and the plugin globally, not per listener.

**The broker's certificate is cert-manager's, for renewal.** One made by hand expires mid-shift 90
days later, and every gateway then refuses to connect at once, with an expiry the broker does not
log. cert-manager renews at `renewBefore`, and the reload sidecar below makes the broker read the
new one without dropping a connected gateway. It is a server certificate only: the listener runs
`require_certificate false`, and a client proves itself with the password it uses on 1883
(`mosquitto-tls.conf` says why). RSA 2048 matches the root (`deploy/k8s/internal-ca.yaml`).

**The SAN list hides its own mistake.** In-cluster clients dial `mosquitto`, which is in the list,
so they verify the moment TLS is on, and that is where it gets tested. Gateways dial an IP address,
because there is rarely plant DNS for the broker. Without that address in the certificate every
gateway fails verification while the stack reports healthy, which is why §12.2 refuses that render.
`external.loadBalancerIP` is added automatically, and anything else the fleet dials goes in
`tls.extraIpSans` or `tls.extraDnsSans`. `mqtt.<publicBaseDomain>` is in the list so that a
browser-side MQTT client verifies too.

**The credential Secret is created empty and never overwritten.** It holds the playback delivery
file, which the credential service patches and playback reads through its own projection. `helm
upgrade` re-renders it, so the template carries its current contents through `lookup`;
`resource-policy: keep` governs deletion, not update. Gateway accounts are not in it: they are in
the plugin's document.

**The plugin's document is the broker's one PVC.** It is the only copy of every issued gateway
account, and the plugin rewrites it on each change. `resource-policy: keep` stops an uninstall from
disconnecting the fleet; an operator deletes the claim by hand when that is what they mean.
ReadWriteOnce is enough under `Recreate`. Mosquitto's own `persistence` stays off, since retained
queues for offline subscribers are not part of this design: Sparkplug rebirths instead.

**What the Services publish is what is reachable.** 1883 leaves the in-cluster Service once no
client outside the broker's pod dials it (`tls.internalClients` on, and `external.plaintext`
withdrawn). The listener then binds to loopback, for the two sidecars that share the pod's network.
The initContainer refuses to start if `mosquitto.conf` has no `listener 1883 0.0.0.0` line to
rebind, because a listener left on every address is what the rebind exists to end. The metrics port
is on the in-cluster Service alone: the statistics describe the whole fleet, and
`mosquitto-external` is reachable from the plant network.

**The pod rolls when the policy or a listener changes.** `checksum/policy` covers the policy, the TLS
stanza and the loopback rebind. The roles are applied by the reconcile at start, and turning TLS on
adds a listener, which SIGHUP cannot do: without the checksum the ConfigMap would declare 8883 while
the running broker refused it. `checksum/principals` covers the platform accounts' usernames, since
the reconcile creates a renamed account only at start; it hashes names, never a password. The
scripts are in the `gateway-credential` image, whose tag rolls the pod.

**The assemble-config initContainer runs on the credential service's image, as 1883.** The
reconcile needs node beside the broker's own `mosquitto_passwd`, and that image is built from the
broker's for this. It runs as 1883, the document's owner (`mosquitto/README.md`, *The credential
service and the boot reconcile*, says why). It refuses to append the MQTTS listener before its certificate exists:
mosquitto would exit 1 on three lines of OpenSSL output naming neither the file nor the option, and
the pod would CrashLoopBackOff far from the pending Certificate. The image has no `openssl`, so
`kubectl describe certificate` is where the certificate's SANs and expiry are read. The validator
account is a fixture: a production install leaves its password empty and gets no account.

**Every container runs as 1883 (M5).** The broker starts as it, so the entrypoint skips its chown and
the broker its privilege drop. It writes only its document, which `fsGroup` makes group-writable.
The probes authenticate as the monitoring principal, which reads `$SYS` and publishes nothing. A
probe given the ingestion account would leave a credential that can write Sparkplug topics in the
broker's environment, for the sake of a health check.

**The certificate is read from the Secret's mount and reloaded by SIGHUP.** cert-manager rewrites the
Secret in place, and nothing restarts the broker, which read its certificate once at start. It would
serve the old one until it expired, and then every gateway would fail at once, weeks after the
renewal, with cert-manager reporting the certificate valid. So the broker reads the projected files
directly, never a copy, and the `certificate-reload` sidecar sends SIGHUP when their content changes.
That changes the certificate on an established listener with no restart and no disconnection
(verified on eclipse-mosquitto 2.1.2-alpine, with the symlinks a projected Secret uses). The sidecar
compares content, not mtime, because a projected volume's timestamps move on every kubelet sync. It
finds the broker by name, because the pause container is PID 1, and that signal is the only reason
the pod shares a PID namespace. The volume is not optional: a missing Secret holds the pod in
`ContainerCreating` with an event naming it, where an empty mount would trip the initContainer's
guard, one layer further from the cause. It is 0440, read by group 1883; a Secret's default 0644
would leave the private key readable by anything in the container.

**The credential service is a sidecar for its shape, not for a mechanism.** It sends the plugin's
commands to the broker over loopback as the plugin's admin, and the broker applies each change and
rewrites its own document, so nothing is signalled, shared or copied. In this pod it reads the CA
from the Secret the broker serves from (`mosquitto/README.md` says why that matters to an enrolling
appliance), and the NetworkPolicy's one edge into credential issuance stays a port on the broker's
pods. `/healthz`, its
one unauthenticated route, reports liveness and the target, never which accounts exist.

**Only the credential service holds a ServiceAccount token.** The pod sets
`automountServiceAccountToken: false`: the default would hand a token that can patch the playback
delivery Secret to the broker and the exporter, the two most exposed containers in the pod. The token
is projected into the credential service's container alone, and its Role permits `get` and `patch`
on that one Secret, by name. A projected token is short-lived and rotated in place by the kubelet, so
the service reads it from disk on every API call. A token cached at boot expires while the process
runs, and every write then fails 401 hours after a healthy start.

**The metrics exporter is an MQTT client.** Mosquitto publishes its statistics as `$SYS/broker/#`
topics and has no HTTP endpoint, so the exporter subscribes as the monitoring principal and
re-serves them. It dials plaintext 1883 on loopback even with MQTTS on: the traffic never leaves the
pod, 8883 would make it verify a certificate whose SANs name the Service and not `127.0.0.1`, and
1883 always listens on loopback. Its password variable is `MQTT_PASS`, not `MQTT_PASSWORD`; given the
shared block it would connect unauthenticated and report a connection failure rather than a
credential one. Its readiness probe is a real scrape, because it binds its port before it has
connected to the broker. Its series are prefixed `broker_`, not `mosquitto_`, and an alert on the
latter matches nothing.

### 5.2 Ingestion daemon

Deployment, **`replicas: 1`, `strategy: Recreate`, and a comment saying why.** The daemon does a
plain `paho` subscribe with no shared-subscription group, so a second replica double-consumes every
Sparkplug message — duplicate telemetry inserts and duplicate quarantine decisions. Kubernetes makes
scaling a one-word change, so the constraint needs to be written down where someone about to scale it
will read it.

**The liveness probe reads a heartbeat file, and `ingestion.py` already provides one** — Compose
declares no healthcheck, but the mechanism was there:
`start_health_heartbeat()` touches `INGESTION_HEALTH_FILE` every
`INGESTION_HEALTH_INTERVAL` seconds **only while `client.is_connected()`**, so a wedged *or*
disconnected loop lets the file go stale. It is env-gated and a no-op when the variable is unset,
which is the Compose default, and it is deliberately forgiving of write errors — a read-only
filesystem stops the heartbeat, which correctly reports unhealthy rather than crashing a daemon that
is otherwise ingesting fine.

The chart sets the variable and probes the file's age with `find -newermt`. **The threshold is
deliberately slack** — 3× the write interval, then 3 consecutive failures — because a broker restart
drops the connection briefly and the daemon reconnects on its own; killing the pod for that turns a
two-second blip into a full restart cycle.

**No readiness probe**, deliberately: readiness gates Service endpoints and this pod backs no
Service, so one would have no consumer and would only add a second way for the pod to look broken.

---

## 6. Edge and frontend

### 6.1 Node-RED

- `nodered_data` → PVC, `replicas: 1`, `strategy: Recreate`. Node-RED is a single-writer runtime
  whose flows and encrypted credentials live on the volume. One replica is also what the editor's
  role re-check needs: each sign-in's GoTrue tokens are held in that process's memory
  ([`node-red/README.md`](../node-red/README.md)), so a restart asks every editor to sign in again.
- `node-red-init` becomes an **initContainer built from the same image as the main container**. This
  is not tidiness: `settingsAreCorrect()` *evaluates* `settings.js`, which `require`s
  `passport-oauth2`. An init container without it throws, concludes the settings are wrong, and
  rewrites `settings.js` — clobbering `settings.js.bak` — on every boot. The chart must reference
  one image value for both.
- `chown -R 1000:1000 /data` in the init entrypoint → `podSecurityContext.fsGroup: 1000`. Kubernetes
  does this natively on volume mount; drop the chown from the Kubernetes path.
- `node-red-init.mjs` (`/seed`) → ConfigMap. It went alone once the demonstrator's
  `node_red_flow.json` was retired: the editor now comes up empty, and the init script seeds no
  flow.
- The `NODERED_*` env block is the `x-nodered-auth-env` anchor → a named template in `_helpers.tpl`,
  included by both containers. Preserve the anchor's guarantee explicitly: **a value present in one
  container and absent from the other makes `settings.js` look wrong on every boot and get rewritten
  forever.**

### 6.2 Frontend

Deployment + Service + the `/config.js` ConfigMap from §2.1. Horizontally scalable; NGINX serving
static files is the one thing here that can trivially run three replicas — default 2, and an HPA
candidate alongside the gateway and PostgREST (§10.2).

**Two things worth recording:**

- **`config.js` is mounted with `subPath`**, so it replaces one file rather than mounting over the
  web root and hiding `index.html` and every hashed asset. The cost is that **`subPath` mounts never
  receive ConfigMap updates**, so the Deployment carries a `checksum/config` annotation — without it,
  changing the Supabase URL would update the ConfigMap and leave every running pod serving the old
  one indefinitely. NGINX's `no-store` handles browser caching; it does nothing about this.
- **The anon key sits in a ConfigMap, not a Secret, and that is deliberate.** It is the `anon` role,
  public by construction, and already served to every browser inside the bundle — a Secret would
  imply a confidentiality it does not have. CI's credential check therefore asserts on the
  **`service_role`** key specifically, decided by decoding the JWT's role claim rather than by
  pattern-matching, so the legitimate case is not flagged. A check that reports a known-benign hit
  trains everyone to ignore the next real one.

**The checksum could not use the `include $.Template.BasePath` idiom** the rest of the chart uses to
hash a ConfigMap from the workload mounting it: that works only when the two live in different files.
Here they share one, and a template that includes itself recurses until Helm dies. The config content
is built into a variable and used twice instead.

---

## 7. Exposure and the URL split

Grafana plus one `Ingress` carrying seven subdomain routes, with optional cert-manager TLS. The URL
split is enforced by CI rather than only documented — see §7.4.

This is where the Compose stack's most repeated hazard gets a real fix. A dozen settings
encode "the browser follows this one, the container calls that one":

| Setting | Browser-facing | In-cluster |
|---|---|---|
| GoTrue | `API_EXTERNAL_URL`, `GOTRUE_SITE_URL` | — |
| Grafana | `auth_url`, `GF_SERVER_ROOT_URL` | `token_url`, `api_url` |
| Node-RED | `NODERED_OAUTH_AUTH_URL`, `NODERED_OAUTH_CALLBACK_URL`, `NODERED_PUBLIC_URL` | `NODERED_OAUTH_TOKEN_URL`, `NODERED_USERINFO_URL` |
| Studio | `SUPABASE_PUBLIC_URL` | `SUPABASE_URL` |
| AAS export | `AAS_BASE_IRI`, `AAS_HISTORIAN_ENDPOINT`, `AAS_MODEL_PUBLIC_BASE` | `SUPABASE_URL` |
| AAS API | the same three, and `SUPABASE_PUBLIC_URL` for the Registry's endpoints | `SUPABASE_URL` |
| Swagger | `URLS` (PostgREST entry) | — |

Under the "keep the names" principle the in-cluster column needs **no change at all**. The
browser-facing column collapses to `{{ .Values.global.publicBaseDomain }}` plus a per-service host,
templated once in `_helpers.tpl`. That is a genuine reduction in the number of places a
deployment's hostname is written.

### 7.1 Ingress topology

**Confirmed: distinct hostnames per service** under `global.publicBaseDomain`, mirroring the
Compose port layout 1:1:

| Host | Backend | Compose equivalent |
|---|---|---|
| `app.<domain>` | frontend | `:3000` |
| `api.<domain>` | supabase-envoy | `:54321` |
| `nodered.<domain>` | node-red | `:1880` |
| `grafana.<domain>` | grafana | `:3002` |
| `studio.<domain>` | supabase-envoy `:8001` — the gateway's studio listener, off by default | `:54323` |
| `docs.<domain>` | swagger-ui | `:8088` |

Path-based routing on a single host is possible but fragile here: Grafana needs
`serve_from_sub_path` plus a matching `root_url`, Node-RED needs `httpAdminRoot` *and*
`httpNodeRoot` moved (which changes the path of any webhook a site registers in
`webhook_endpoints` in the database), and Studio is a Next.js app with its own basePath assumptions.
Subdomains avoid all three. Document single-host as unsupported rather than half-supporting it.

Start with the **Ingress** API. On k3s that means **Traefik, which ships enabled by default** —
`values-dev.yaml` assumes it and sets `ingressClassName: traefik`; leave `ingressClassName`
templated so an ingress-nginx cluster needs only a values change. Structure the templates so the
gateway is one file, so a later move to **Gateway API** is a template swap, not a chart redesign.

The gateway is Envoy as a plain Deployment ([`docs/gateway.md`](gateway.md)). What remains open is
*which Gateway API implementation* would replace the Ingress (Envoy Gateway being the likely answer,
Istio overkill with no service-mesh requirement). It is **deliberately not answered by this
chart**; see §11.

### 7.2 MQTT cannot go through Ingress

Port 1883 is raw TCP. Shopfloor gateways connect to it directly.

- **1883/TCP** → `Service` type `LoadBalancer`. On k3s this needs **no MetalLB**: the built-in
  ServiceLB (Klipper) satisfies `LoadBalancer` by running a host-port DaemonSet on nodes with a
  free port, which on a single-node on-prem cluster is exactly the behaviour wanted. `NodePort` is
  the values-level fallback for a cluster with ServiceLB disabled (`--disable=servicelb`).
  Gateway API's `TCPRoute` is the forward-looking option once §7.1's swap happens.
- **Klipper binds the port on the node**, so 1883 must be free on the host — a Compose stack still
  running on the same machine will hold it, and the Service then sits `Pending` with no obvious
  cause. [Running the server, *MQTT needs a free host port*](../help/site/running-the-server.md#mqtt-needs-a-free-host-port)
  states it, because this is the most likely first-boot surprise on a developer machine running
  both targets.
- **9001** (MQTT over WebSockets) *can* ride the Ingress and should, on `mqtt.<domain>`.

1883 is plaintext with password auth. Reachable on a LoadBalancer IP, TLS on 8883 stops being
optional — the MQTTS listener in §10.5 is that answer. With it on, the in-cluster clients move to
8883 by default, and once `external.plaintext` is withdrawn the 1883 listener binds to loopback.

### 7.3 The callback URL is in the database

`NODERED_PUBLIC_URL` feeds both `settings.js`'s `callbackURL` and the `redirect_uris` that migration
`0003` registers in `auth.oauth_clients` — they must match exactly or `/oauth/authorize` answers
`invalid redirect_uri`. Changing the ingress hostname therefore requires **re-running the db-init
Job**, which a `helm upgrade` does anyway via the post-upgrade hook. This works, but only because the
hook is `post-upgrade`; it is another reason not to make it `pre-`.

### 7.4 One helper owns every URL, and CI enforces it

`_helpers.tpl` owns every browser-facing URL (`frontendUrl`, `supabaseUrl`, `grafanaUrl`,
`noderedUrl`, `studioUrl`, `docsUrl`, `mqttUrl`), plus `hostOf` — the host with the scheme stripped —
and `ingressRoutes`, which is the single list of subdomain → Service → port. **The Ingress rule, the
service's own advertised URL, and the `redirect_uris` db-init registers all come from the same
helper**, which is what makes them unable to disagree.

Verified in the rendered output, both clients matching exactly:

| | advertised by the service | registered by db-init |
|---|---|---|
| Grafana | `GF_SERVER_ROOT_URL` = `http://grafana.<domain>/` | `http://grafana.<domain>/login/generic_oauth` |
| Node-RED | `settings.js` callbackURL = `http://nodered.<domain>/auth/strategy/callback` | the identical string |

And the split holds: `auth_url`, `API_EXTERNAL_URL`, `GOTRUE_SITE_URL` and `SUPABASE_PUBLIC_URL` are
ingress hosts; `token_url`, `NODERED_USERINFO_URL` and Studio's `SUPABASE_URL` / `STUDIO_PG_META_URL`
are in-cluster Service names.

**A CI check now asserts all of it** — the two redirect-URI equalities, that each browser-facing URL
resolves to a real ingress host, and that no in-cluster URL contains a dot (i.e. is not a domain).
Documenting the split was not enough: it is a rule about the relationship between a dozen values in
eight manifests, and the failure surfaces as `invalid redirect_uri` from GoTrue, which reads as a
Grafana or Node-RED fault.

**`hostOf` exists because an Ingress `host` rejects a scheme.** Feeding it a URL yields a rule that
matches nothing, and the object is *accepted* — so it fails as a 404 from the controller's default
backend rather than as a validation error.

**Two new guards**, both for failures where nothing crashes and only sign-in breaks:

- **TLS enabled with `scheme: http`** is refused. Every browser-facing URL is composed from
  `global.scheme`, so the registered `redirect_uris` would be `http://` for a site the browser
  reaches over `https` — `invalid redirect_uri`, and Grafana's `root_url` would redirect users to
  http and lose the session cookie.
- **An ingress with no resolvable host** is refused. An `Ingress` with empty `host:` fields is
  accepted by the API server and then **matches every request** arriving at the controller, so
  unrelated traffic reaches the dashboard while none of the intended hostnames route.

**Grafana keeps ONE `grafana.ini`, shared with Compose.** Everything deployment-specific in it is a
browser-facing URL, and Grafana's env override (`GF_<SECTION>_<KEY>`) replaces those without editing
the file — so the long, load-bearing OAuth reasoning in its comments stays in one place. Only
`root_url` and `auth_url` are overridden; `token_url` and `api_url` are already in-cluster and are
left exactly as the file has them.

**Grafana's datasource is rendered by an initContainer, not by Helm** — the same arrangement as
the gateway's config (§4.5) and for the same reason: with `secrets.existingSecret` set the chart cannot see
`timescalePassword`, so Helm would substitute an empty string and provision the historian with no
password. That fails against a database that is perfectly healthy, which reads as a database fault.
This is what deletes the `sed` entrypoint override and the `grafana_provisioning_datasources` volume
the Compose service needs; Grafana here runs its stock `/run.sh`.

**`fsGroup: 472`, not 1000.** `grafana/grafana` runs as uid/gid 472, and the wrong value presents as
"GF_PATHS_DATA is not writable" on a volume that looks fine. The image is also **pinned** here
unlike Compose's `:latest`, because `grafana.ini` depends on behaviour that has moved between
releases — `use_pkce`, `auth_style`, and the env-override mapping the chart relies on.

**Dashboards need a second ConfigMap.** `dashboards.yml` points its provider at
`…/provisioning/dashboards/json`, a subdirectory of where the file itself lives, and one ConfigMap
cannot supply both a file and a directory beneath it.

**Routes are individually removable** (`ingress.routes.<name>: false`) without disabling the service
— Studio and the API docs are the usual candidates on a public deployment, since neither is meant for
anyone outside the operations team.

**The API alone can answer a second name.** Each `ingress.additionalDomains` entry adds a rule for
`api.<domain>`, for machines that reach the stack by another name than browsers do; the dev loop
uses it for `<LAN address>.nip.io`. No other route takes one, because their OAuth callbacks, Secure
cookies and CORS origins are registered for the primary hosts (`aber.additionalIngressRoutes`).
---

## 8. CI and drift control

The chart is tested against a real cluster rather than against a schema. `k8s-validation` runs
alongside `e2e-validation`, never instead of it.

**Two naming traps, both of which fail late and misleadingly:**

- **The `fullname` helper collapses its prefix** when the release name already contains the chart
  name — so with release `aber` the objects are `aber-db-init`, the chart name appearing
  once and not twice. Written against the doubled form, the install succeeds and the *first*
  `kubectl logs` says `NotFound`. The release and namespace are job-level variables, so the rule is
  recorded where the names are used and a rename is one line.
- **Image tags drift silently between the two targets.** The chart pinned
  `eclipse-mosquitto:2.0.20` and `grafana/grafana:11.6.1` while `docker-compose.yml` still said
  `:latest`; Compose is pinned to match, and §8.3 is the check that keeps it that way.

### 8.1 The `k8s-validation` CI job

In `.github/workflows/ci.yml`, alongside — **not replacing** — the `e2e-validation` Compose job.
Both targets must stay green.

1. `helm lint` and `helm template` against `values-dev.yaml` (fast, runs on every PR).
2. Spin up **k3d** — k3s in Docker, so CI matches the confirmed target (Traefik, ServiceLB and
   `local-path` all behave as they will on the real cluster). kind would test a different ingress
   controller and a different provisioner than production uses. Build the images locally and
   `k3d image import` them.
3. `helm install --timeout 10m`, then `kubectl rollout status` over every StatefulSet and
   Deployment. **Not `--wait`** — Helm blocks on workload readiness *before* running post-install
   hooks, and the hooks are this chart's bootstrap (`db-roles-init` issues the passwords that
   PostgREST, GoTrue, Realtime and storage-api wait for), so `--wait` deadlocks the first install
   and reports it as `context deadline exceeded` with no hook pod ever created.
4. **`helm test` first (§9-M6)** — the `postgres_fdw` cross-database check. It is seconds long and
   turns a whole class of deep, misattributed `validate.py` failures into one legible one. The same
   run checks the API through the gateway, the broker refusing a wrong password (over TLS under the
   chart CA when it is on), ingestion's two connection gauges and the frontend's `/config.js`.
5. Run `ingestion/validate.py` **as a Job in the namespace** (§2.5), then
   `supabase/functions/aas-export/test_aas_export.py` the same way — ordered after `validate.py` so
   that a failed conformance run stops the export suite rather than being reported twice. Its
   subject, `AAS_Conformance_Device`, is provisioned by the suite at pinned ids
   (`test-harness/aas_fixture.py`), so it carries no data dependency on the first Job.
6. Assert the Realtime WebSocket upgrade through the ingress — the same 101-status assertion the
   Compose job already makes, for the same reason (a healthy container behind a misconfigured
   gateway passes every other check). Make this one go through the **ingress**, not a
   port-forward: on Kubernetes the tenant hostname (§3.4) and the ingress both sit in that path,
   and a port-forward straight to the gateway would skip half of what is being tested.

Running the suites in-cluster is *simpler* than the Compose job, which has to override `DB_HOST`,
`MQTT_HOST` and `SUPABASE_URL` back to published ports. Keep that observation in the job's comments.

### 8.2 Keeping the two targets in step (retired)

While two targets existed there was no way to fully automate "these two topologies describe the
same system"; instead both ran the same e2e suite (`validate.py` is topology-agnostic), the
runbook carried a divergence table, and image tags were compared by a script (§8.3). With one
target the divergence table, the parity script and `check-compose-chart-parity.mjs` are gone; the
chart's `sync-helm-chart-files.mjs` mirror check is what remains of the arrangement.

### 8.3 Image tag parity — `scripts/check-image-tag-parity.mjs` (retired with the second target)

Every image is deliberately pinned, several with a paragraph explaining why, and every one of those
paragraphs is about a **coupling**: `supabase/realtime` and `supabase/storage-api` migrate shared
schemas on boot, `supabase/studio` is Zod-coupled to a `postgres-meta` version, `nodered/node-red`
is what `settings.js` depends on.

Two targets on different tags break exactly those couplings, and **asymmetrically** — a schema
migrated by a newer `storage-api` on one target is then read by an older one on the other, and the
failure appears on whichever target was bumped *second*, days later, looking like that target's fault.

The check parses both files with no YAML dependency — it must run before any `npm install`, and the
two shapes it reads are narrow and stable.

Three things it does that a plain `grep` would not:

- **It checks a coupling a repository-name comparison structurally cannot see.**
  `supabase/functions/Dockerfile` builds `FROM supabase/edge-runtime:<tag>`, and Compose runs that
  same base image *directly* — it bind-mounts the functions instead of baking them. The chart pins
  `aber/edge-runtime`, which is our own tag, so the shared tag appears in a Dockerfile and a
  compose file and nowhere else. Bump one and the targets run different runtimes against identical
  function code.
- **Locally-built images are excluded by name, not by heuristic.** They have no tag in Compose at all
  (it uses `build:`), so their absence is not drift.
- **Legitimate divergences need a recorded reason.** `TARGET_SPECIFIC` maps each to why — `alpine`
  and `node` for Compose's init containers, `busybox`/`curl`/`kubectl` for the chart's wait-for
  containers. The map exists so adding a name is a decision rather than a way to silence the check.

It also reports images the **chart** pins that Compose does not know about — drift in the other
direction, a service added to Kubernetes and never added to Compose.

---

## 9. Hardening register (M1–M7)

Six hazards from the architectural review, each threaded into a section above, and one from the
configuration scan (M7). They are collected
here because each is a **cross-cutting failure whose symptom appears somewhere other than its
cause** — the kind that is expensive to diagnose from the templates alone.

### M1 — Mosquitto credential sync latency (§5.1)

**Failure:** a kubelet refreshes a projected Secret volume on its sync period, not on write —
**60–90 seconds** in practice. A newly provisioned gateway credential therefore appears to not
work, for a minute or so, with nothing to distinguish "not synced yet" from "wrong password". An
engineer commissioning a gateway will retype the credential, re-run the script, and conclude the
tooling is broken well before the file lands.

**Mitigation, as first shipped:** `--target=k8s` did not wait. After patching the Secret it
`kubectl exec`ed into the broker pod, wrote the entry with `mosquitto_passwd -b` and sent `SIGHUP`,
falling back to a rollout restart; a watching sidecar converged any Secret changed by another route.

**Resolved, not mitigated, by the move to the Dynamic Security plugin (§5.1, option D).** There is
no projected Secret on the credential path any more: the credential service and the operator CLI
send the plugin's commands to the broker itself, which applies each at once and persists its own
document. The delay this item described no longer exists, and neither does the sidecar that
converged it. What survives is the certificate half: the `certificate-reload` sidecar still
compares the projected certificate by content (a projected volume's mtime moves on every kubelet
sync) and `SIGHUP`s the broker on a renewal.

### M2 — `postgres_fdw` connectivity (§3.3)

**Failure:** the foreign server pointed at the *published* port 5433 instead of 5432. Every
`public.telemetry` read then fails, and it fails as a relation-level error from PostgREST rather
than as a connection error, so it reads as a schema fault.

`0001_baseline_schema.sql` takes `ts_host`/`ts_port` as psql variables and defaults them to
`timescaledb`/`5432`; Compose passes exactly those. **The obligation is on the chart** — the db-init
Job must pass `TS_HOST=timescaledb`, `TS_PORT=5432` — and on M6, which is the test that catches it
if it does not.

### M3 — Dynamic OAuth redirect URIs (§7.3)

**Failure:** `NODERED_PUBLIC_URL` feeds both `settings.js`'s `callbackURL` *and* the `redirect_uris`
registered in `auth.oauth_clients`. They must match exactly or `/oauth/authorize` answers
`invalid redirect_uri` — which reads as a Node-RED fault while the stale value is in the database.
Changing the ingress hostname is precisely when this bites, and it is a plausible early operation.

**Mitigation:** the seed's write to `auth.oauth_clients` must be an `UPSERT` that **updates
`redirect_uris` from the current public URL on every run**. Because the db-init Job is a
`post-upgrade` hook, a `helm upgrade` that changes a hostname then re-registers it in the same
operation — another reason the hook cannot be `pre-upgrade`.

**The two OAuth clients reached this differently**, which is worth knowing before touching either:

- **Node-RED (`0006_nodered_oidc_auth.sql`) was always correct.** `redirect_uris` comes from
  `:nodered_redirect_uri`, derived from `NODERED_PUBLIC_URL` and passed in by db-init, and the
  `ON CONFLICT (id) DO UPDATE` re-applies it. Nothing to do — the chart only has to pass the value.
- **Grafana (`0002_seed_data.sql`) used to hardcode `http://localhost:3002/login/generic_oauth`** as
  `redirect_uris`, and `http://localhost:3002` as `client_uri`, with
  `ON CONFLICT (id) DO UPDATE SET redirect_uris = EXCLUDED.redirect_uris`. So the seed does not
  merely fail to track the hostname — **it actively rewrites the row back to `localhost` on every
  boot**, and db-init replays on every boot. A manual correction survived until the next restart
  and then silently reverted, which is the worst version of this failure: it looks fixed, then is
  not, with no event marking the change.

  **That was a defect on Compose too**, for any stack not reached at `localhost:3002` — not
  something Kubernetes introduced. Kubernetes only makes it certain, because subdomain ingress means
  no deployment is ever at `localhost:3002`.

`GRAFANA_PUBLIC_URL` is therefore plumbed through db-init as the psql variable
`:grafana_public_url`, exactly as `:nodered_redirect_uri` already was:

- `0002_seed_data.sql` stages it in a session GUC (psql does not substitute `:variables` inside
  dollar-quoted blocks) and derives both fields from it — `client_uri` is the origin,
  `redirect_uris` is the origin plus Grafana's fixed `/login/generic_oauth` route. **The origin is
  passed rather than the whole callback**, which is where it differs from 0003: Grafana needs both
  fields, Node-RED needs one.
- A trailing slash is trimmed. `GRAFANA_PUBLIC_URL` is documented without one, but a value copied
  from a browser address bar carries it, and `http://host//login/generic_oauth` is not the string
  GoTrue compares against — it fails as `invalid redirect_uri`, which reads as a Grafana fault.
- `GF_SERVER_ROOT_URL` is built from the same variable in `docker-compose.yml`, so the registered
  row and Grafana's own idea of where it lives cannot drift.
- Unset falls back to `http://localhost:3002`, so the Compose path is byte-for-byte unchanged.

The resulting behaviour, confirmed against a running `supabase-db`:

| Case | Result |
|---|---|
| db-init with `GRAFANA_PUBLIC_URL=https://grafana.factory.example.com` | registers that origin |
| **db-init replayed** — the case that used to break | **value holds; no revert to localhost** |
| Value with a trailing slash | normalised, no double slash |
| Variable unset | falls back to `http://localhost:3002` |

### M4 — `pg_net` egress NetworkPolicy (§10.1)

**Failure:** a default-deny egress policy is the right posture, and it silently drops whatever
Postgres sends **from inside the database** via `pg_net`, which is not a shape a service-tier
policy anticipates — databases are normally egress leaves. Two kinds of call leave `supabase-db`:
`revoke_gateway_credential()` and `sweep_forge()` call edge functions through the gateway, and
`dispatch_device_quarantine_webhook()` posts to each enabled `device.quarantined` row of
`webhook_endpoints`. pg_net has no retries, ordering or DLQ, so a blocked request is lost, and the
only record is a row in `net._http_response`.

**Mitigation:** the policy must explicitly allow egress from `supabase-db` to `supabase-envoy:8000`,
and to `node-red:1880`, where a site serves a webhook with a flow of its own. Write these allows
**in the same change** as the default-deny, never as a follow-up. No webhook row is seeded, so on a
fresh install nothing in the database calls Node-RED until a site adds one; a site that does should
check that its flow receives a quarantine event. A blocked revocation is retried rather than lost:
the revocation sweep judges each request by its own reply and asks again.

This is also why `webhook_endpoints` has no write RLS policy: a writable endpoint table plus
database egress is an SSRF primitive. The NetworkPolicy is the second half of that mitigation.

### M5 — Volume ownership and permissions (§3.3, §5.1, §6.1)

**Failure:** `local-path` provisions a host directory owned by `root`, and several of these images
run as a non-root user. The result is a crash loop on a permission error at a path the operator
did not choose and cannot easily inspect.

**Mitigation:** explicit `podSecurityContext.fsGroup` on every pod with a PVC. Kubernetes then
`chgrp`s the volume on mount, which also **removes `node-red-init`'s `chown -R 1000:1000 /data`**
(§6.1) — that step exists only because Compose has no equivalent.

| Workload | `fsGroup` | Note |
|---|---|---|
| Mosquitto | `1883` | The `mosquitto` user in `eclipse-mosquitto` |
| TimescaleDB | `70` | The `postgres` user in the Alpine-based image |
| Node-RED | `1000` | The `node-red` user; replaces the init chown |
| Supabase Postgres | `101` | The `postgres` group in `supabase/postgres` (Alpine at 17.x) |
| Storage / Grafana | `1000` / `472` | Grafana's uid is 472, not 1000 — a common mistake |
| Backup volume | `101` | `fsGroupChangePolicy: Always` on the backup service when it runs as 100 (deploy/k8s/README.md, *Users*) |

**Confirm each uid against the pinned image tag rather than trusting this table**; they are image
properties and the images here are pinned for unrelated reasons. `fsGroupChangePolicy: OnRootMismatch`
avoids a full recursive `chgrp` on every restart of a large volume.

### M6 — `postgres_fdw` cross-database check before e2e (§8.1)

**Failure:** if the foreign server is misconfigured (M2), `validate.py` fails deep in its telemetry
checks with errors that read as ingestion or schema problems. The cheap check is not run first.

**Mitigation:** a Helm **test hook** (`helm.sh/hook: test`) that runs before `validate.py` and
asserts the FDW link actually works end to end:

```sql
-- against supabase-db, as a role that can read the foreign table
SELECT count(*) FROM public.telemetry WHERE time > now() - interval '1 hour' LIMIT 1;
```

A `SELECT 1` proves nothing — it never crosses the wrapper. The query must **touch the foreign
table**, so it exercises the server definition, the user mapping and reachability in one statement.
Wire it as a gate: `helm test` first, `validate.py` only if it passes.

### M7 — Default security contexts (§9-M5)

**Failure:** a container with no `securityContext` runs with whatever the runtime grants: root in
most of these images, about fourteen capabilities, privilege escalation through setuid binaries,
and no seccomp filter unless the kubelet defaults one. `trivy config` reported it for 54 of 58
containers (`KSV-0118`, #419).

**Mitigation, in three phases (#419).** The first two are built. Every pod sets `seccompProfile:
RuntimeDefault`, and every container, init containers and hooks included, sets
`allowPrivilegeEscalation: false` and `capabilities.drop: ["ALL"]`. A container gets back only what
its image was shown to need. The runbook's *Security contexts* table lists each one with its
reason, and `check-docs-drift.mjs` (check 51) holds that table and the templates together. In the
second phase each image this repository builds but `supabase-db` ends with a non-root `USER`, and
the chart runs it as that uid with `runAsNonRoot: true`. The runbook's *Users* table gives each uid
and the pods that still start a container as root, with the reason; check 56 holds the Dockerfiles,
the templates and that table together. The third phase makes each root filesystem read-only, one
workload at a time.

**Each add-back was measured, not read off an entrypoint.** The pinned image ran in Docker with
`--cap-drop ALL --security-opt no-new-privileges` and the candidate set, through its own entrypoint,
twice on one volume where it keeps state, and was stopped with `docker stop`. Three results are not
obvious from the scripts:

- **`KILL`, wherever a root process signals one that has dropped to another uid.** tini in the
  historian, s6 in Gitea and the broker's certificate-reload sidecar all do. Without it the signal
  fails with EPERM, the stop takes the whole grace period, and the database or the SQLite file is
  killed rather than shut down. The historian's next start then reads "database system was not
  properly shut down; automatic recovery in progress".
- **`DAC_OVERRIDE`, wherever root reads a file another uid owns at 0600 or 0700.** The postgres
  entrypoint's `find "$PGDATA"` fails on the second boot without it, and so do the broker
  reconcile's reread of its document and the backup service's archive of the forge and broker
  volumes.
- **`NET_BIND_SERVICE` and `SYS_CHROOT` for Gitea's sshd.** Docker sets
  `net.ipv4.ip_unprivileged_port_start` to 0 in each container, so binding 22 needed nothing in the
  measurement; a runtime that leaves it at 1024 refuses the bind without the capability. Without
  `SYS_CHROOT` the privilege-separation chroot fails and every clone stops at key exchange.

Alloy keeps its read-only `hostPath` mounts (`KSV-0121`, allow-listed) and needs no capability: the
host files it reads belong to root, which it runs as. Its host metrics measured the same with every
capability dropped.

**Each non-root start was measured on a volume the previous release wrote.** In Docker, a volume
was prepared as the kubelet leaves a fresh fsGroup volume (root-owned, group-writable, setgid). The
1.2.0 arrangement populated it as root, and the new image then started on it as its own uid, with
every capability dropped. Three results decided the design:

- **The historian starts as 70 on a fresh volume and on one 1.2.0 wrote**, and after a simulated
  kubelet ownership walk. Its PGDATA is a subdirectory of the volume, which 70 can create, and the
  1.2.0 entrypoint had already given the existing one to 70. tini then forwards the stop signal to
  a process of its own uid, so `KILL` goes.
- **The platform database cannot.** It starts as 100 on a volume 1.2.0 wrote, but on a fresh one
  initdb stops with `could not change permissions of directory "/var/lib/postgresql/data": Operation
  not permitted`. The image's `postgresql.conf` puts the data directory at the volume's root, which
  root owns. So it still starts as root, and keeps its six capabilities.
- **The broker's pod runs as 1883 throughout.** The reconcile rewrites the document 1.2.0 left
  (1883, 0600), the broker reads it and issues new accounts into it, and the certificate-reload
  sidecar signals the broker with no capability, because they share a uid. On a fresh volume left
  root's by a storage class without fsGroup, the reconcile stops with `EACCES`.

## 10. Production hardening

None of this is required to *have* Kubernetes hosting, which is why **all four features are off by
default** — each needs a value the chart cannot infer, and each fails in a way that looks like
something else.

### 10.1 NetworkPolicies (M4)

**The flow graph is declared once as edges and both directions are generated from it.** That is the
whole design, and it is not stylistic: a hand-written pair of policies lets you allow egress from A
and forget ingress on B. The packet is then dropped at the destination, the source sees a timeout,
and *nothing logs a policy decision* — so it reads as the destination being slow or down. Deriving
both from one edge makes that class of mistake unrepresentable, and **CI asserts the symmetry holds**
in the rendered output, with every flow below present.

Three rules matter more than the rest:

- **DNS egress for every pod, on UDP *and* TCP 53.** The one most often forgotten, and without it
  nothing resolves — the symptom is "could not translate host name", which reads as a wrong hostname
  rather than a blocked packet. It would look exactly like the Service-naming mistakes this chart
  spends so much effort preventing. Both protocols because a response over 512 bytes falls back to
  TCP, so a UDP-only rule works until a query gets large enough and then fails *intermittently*.
- **`supabase-db → node-red:1880`.** The obvious `pg_net` allow-list is the gateway and the edge runtime,
  and **a webhook to Node-RED goes through neither**: pg_net posts a `webhook_endpoints` row's URL
  directly, and Node-RED is where a site serves one with a flow of its own. None is seeded since
  `0161` removed the quarantine hook nothing served. pg_net has no retries, no ordering and no DLQ, so
  blocking it drops every notification with no error, no queue and no log — the first sign is an
  operator noticing alerts stopped weeks earlier. CI asserts this flow specifically.
- **`supabase-db → prometheus:9090`.** `refresh_directory_liveness()` asks Prometheus which targets
  are up, `refresh_directory_figures()` asks for the System page's figures, and
  `refresh_gateway_arrivals()` for each gateway's messages, gaps and misses in its drawer, all through
  `pg_net` from the database. Blocked, the replies never arrive: each run sets every service row to
  `UNKNOWN` and every figure to not observed, which reads as nothing being scraped. CI asserts this
  flow too.

**Two knobs cannot be inferred and are the reason this is opt-in:** which namespace CoreDNS is in,
and which namespace the ingress controller is in. A wrong value on the second means every route 502s
while every pod reports healthy. The published-backend list comes from `aber.ingressRoutes`,
the same helper the Ingress uses, so the policy and the routing cannot disagree — including per-route
opt-outs.

**Some flows cannot be expressed from inside the chart** — an off-cluster SMTP relay, an ESO webhook,
an S3 endpoint, a corporate proxy — so `networkPolicy.extraEgress` takes a raw spec rather than the
default-deny being weakened to accommodate them. It is also where an ingress allow from the node CIDR
goes if your CNI does not exempt kubelet probes from policy.

### 10.2 Resources, PDBs and HPAs

Requests and limits are declared on every workload; these are the two things that act on them.

**PDBs only for workloads that actually run more than one replica**, and each entry is guarded on the
count. A PDB on a single-replica workload is *actively harmful*: `minAvailable: 1` against one pod can
never be satisfied by an eviction, so `kubectl drain` blocks forever and **node maintenance silently
stops working** — discovered while trying to patch a kernel, with a message that names the pod rather
than the mistake. `maxUnavailable` rather than `minAvailable`, so the budget stays correct as replicas
change. With everything at one replica it renders nothing, which is correct rather than an error.

**HPAs on four components, and the chart refuses the rest.** `aber.validateAutoscaling` fails
the render for any single-writer workload rather than warning, because the damage is silent — scaling
`ingestion` duplicates every telemetry row, every quarantine decision and every append-only audit
row, with no error and no crash, and an autoscaler does it under load. Eight workloads are refused;
four are allowed.

Two details that would otherwise waste an afternoon: **utilization is a percentage of the request**,
so a memory target only means anything because every one of these declares
`resources.requests.memory`; and the `scaleTargetRef` uses the **plain component name**, because
Deployments here are deliberately not release-prefixed — a prefixed name reports `FailedGetScale` and
scales nothing.

### 10.3 Backups

**The only recovery path this stack has.** `local-path` is node-local with no replication or
snapshots, and neither database is replicated. `pg_dump -Fc` nightly, to a PVC that survives
`helm uninstall` — deleting the release is precisely when the backups are most wanted. The dump
covers the platform database always, and the historian unless `timescaledb.physicalBackup` is on.
With it on, the historian has pgBackRest full and differential backups and continuous WAL
archiving instead, and the nightly dump skips it (`deploy/k8s/README.md`, *Backing up the
historian*). `supabaseDb.physicalBackup` gives the platform database the same, under a stanza of
its own in the same repository; there the dump carries on beside it, because a partial or
cross-version restore needs one (*Backing up the platform database*).

- **`--no-owner --no-privileges` are deliberately absent.** The role scaffolding is exactly what a
  restore needs: `supabase_auth_admin`, `authenticator` and `supabase_storage_admin` own objects, and
  RLS policies reference roles by name. A dump stripped of ownership restores into a database where
  every policy denies.
- **`audit_trail` is the reason this matters most.** Telemetry can be re-derived from a rebirth;
  an append-only audit trail cannot be reconstructed at all.
- **A zero-byte dump is asserted against**, not just a non-zero exit. A backup that looks like one is
  worse than none.
- **Off site is the backup service's job, not the CronJob's.** The CronJob writes the backup PVC
  only. The backup service copies every backup, age-encrypted, to an S3 destination set on the
  Backups page (`supabase/README.md`, "An encrypted copy off site").
- **The dump is logical, not PITR.** It recovers to the last nightly run and no finer; this is the
  floor, said plainly so nobody mistakes it for the ceiling. Each database's physical backup, when
  on, restores it to any moment inside the retained backups. **Test a restore** — an untested backup
  is a belief, not a capability; `scripts/rehearse-historian-restore.mjs` and
  `scripts/rehearse-platform-restore.mjs` rehearse each to a marked moment.
- **One repository, a stanza per database.** A site configures one destination
  (`timescaledb.physicalBackup.repo`). On S3 both stanzas share the bucket; a `posix` repository is a
  claim per database, because a ReadWriteOnce volume cannot be mounted by both pods. Both images
  install the same pgBackRest, and each stanza is written only by its own database's pod.
- **Both database images run `tini` as PID 1.** Asynchronous `archive-push` leaves an orphan that a
  postmaster as PID 1 would reap and read as a crashed backend, restarting the database on every
  failed push (`supabase/db/README.md` has the measurement).

### 10.4 Secret management

`secrets.existingSecret` (§3.2) is the whole mechanism, and it is exercised in CI, so this is a
documentation contract rather than a set of templates: `values-prod.yaml.example` carries the full
key contract, an ESO `ExternalSecret` example, and the SOPS alternative.

**Rotation is not automatic even with ESO**, and that is the part worth writing down. Most values are
read into a pod's environment at start, so a refreshed Secret reaches nothing until a restart. Two
groups need more: the gateway's API keys are substituted by an initContainer (needs a rollout
restart), and every key the db-init and timescaledb-maintenance hooks copy into a database needs a
`helm upgrade` to re-run them. Those are the four OAuth client secrets *hashed into
`auth.oauth_clients`* (both halves must move together or the handshake fails with
`invalid_credentials`), the four secrets stored in the vault, and the four passwords set on
database roles and on the platform database's link to the historian. `values-prod.yaml.example` and the runbook's *Secrets in production* name them, and
check 79 holds both lists to the hooks' psql variables.

### 10.5 TLS, MQTTS and self-monitoring

Four features that came after the first working chart, each with a design note worth keeping (see
`deploy/k8s/README.md` for the operational detail):

- **Internal CA** (`deploy/k8s/internal-ca.yaml`) — a self-signed root booting a `aber-ca`
  `ClusterIssuer`, deliberately outside Helm so `helm uninstall` cannot take the root private key.
  The chart names the issuer rather than creating it, so this needed no template change. It is the
  only supported issuer: Aber runs on the site's network, and a public one cannot validate a private
  domain or supply the root Remote enrolment hands each appliance.
- **MQTTS on 8883** — a conditionally-appended listener, cert-manager `Certificate` with IP SANs, the
  external Service port, `SIGHUP`-based certificate reload with no broker restart, and opt-in TLS for
  the two in-cluster clients with the CA projected `ca.crt`-only.
- **`networkPolicy.extraIngress`** — the missing half of `extraEgress`; without it, enabling
  NetworkPolicies silently dropped every Prometheus scrape.
- **A broker-config trap worth knowing about.** `mosquitto.conf` once declared `password_file`
  twice, which mosquitto 2.0.x rejects (`Duplicate password_file value`, exit 3) and 2.1.x accepts —
  so pinning the image from `latest` to 2.0.20 broke the broker on **both** targets at once.
  `scripts/check-broker-config.mjs` now runs the real config on the pinned tag in CI, asserting that
  it starts, that an unauthenticated client is refused, and, since the move to the plugin, the whole
  policy by delivery and the control API end to end.

- **Storage durability.** The 3D model objects were in no backup while `devices.model_3d_path` was,
  so a database-only restore produced a fleet of rows referencing objects that were gone — a break
  the AAS exporter cannot detect, because it composes the URL from the key without fetching it.
  Three routes now cover it (CSI snapshots, Velero pod annotations, or `backup.includeStorage`,
  which mounts the RWO PVC read-only under a podAffinity onto the storage pod's node), plus
  replicated-StorageClass guidance with the RWO-and-fsGroup constraint spelled out.
- **Self-monitoring**, and the useful part was establishing *what can actually be scraped*. Each
  target was verified against its pinned image before it was listed: `grafana` (native),
  `supabase-envoy` (its admin listener, `:9901/stats/prometheus`, whose
  `envoy_http_downstream_rq_xx` family covers every REST, Auth, Storage, Realtime and
  edge-function request), `supabase-rest` (PostgREST's admin server, `:3001/metrics`, since
  v14.12; 12.2.0 served none), `ingestion`, `mosquitto` (an exporter sidecar, since the broker
  has no HTTP surface at all), and the two databases' `postgres_exporter` sidecars. Alloy scrapes
  the annotated pods, and `telemetry.serviceMonitor.enabled` adds ServiceMonitors for a cluster
  that runs its own Prometheus Operator. The runbook's table is the contract.
- CI gained two guards: `check-gateway-surface.mjs` holds the gateway's route inventory and its
  placeholders (§2.3), and every ServiceMonitor port must resolve to a named port on the Service it
  selects.

---

## 11. Deliberate limits

Things this design does **not** do, recorded so they are recognisable as choices rather than
oversights.

- **Single node is assumed.** `local-path` binds a PVC to the node that first schedules its pod
  (§3.3) and Klipper binds MQTT's port on the node (§7.2). Growing beyond one node means revisiting
  both, and is the change most likely to invalidate assumptions elsewhere in this document.
- **Postgres is not highly available.** It needs an operator plus a custom image carrying the
  `supabase/postgres` extension set and role scaffolding, and it is two problems rather than one
  (TimescaleDB has its own). Three couplings would each need answering: single-writer `ingestion`,
  Realtime's replication slot, and `pg_cron` running on the primary only.
- **Object storage stays on the `file` backend by default.** `supabaseStorage.backend: s3` is a
  supported switch (§4.4). With the durability gap closed (§10.5), what remains is a *scaling*
  question — the `file` backend is what pins that Deployment to one replica — not a data-loss one.
- **Only sign-in is rate-limited.** The gateway limits password sign-ins and recovery requests per
  client address and in total (`supabaseEnvoy.signInRateLimit`; `docs/gateway.md`, *The sign-in
  limit*). Behind it GoTrue limits sign-in, token refresh, OTP, verify and MFA per client address
  (`supabaseAuth.rateLimitHeader`). Both key on the address the gateway resolves from
  `X-Forwarded-For`, which Traefik has to preserve (`deploy/k8s/traefik-config.yaml`;
  `docs/gateway.md`, *The client's address*). There is no overall request ceiling, and the gateway
  does not limit `/rest/v1/`, `/functions/v1/` or a token refresh. Each gateway replica counts on
  its own. §7.1 covers the longer-term Gateway API question.
- **Point-in-time recovery is opt-in, per database** (§10.3). Each database's physical backup is off
  by default, so a default install recovers to the last nightly dump and no finer. A site that turns
  them on needs an off-site repository for them to outlive the node.

## 12. What the shared helpers decide

`templates/_helpers.tpl` holds the values several services must be handed identically, in four
groups: names and labels, validation that fails the render, connection strings, and environment
blocks. Each helper carries what a reader needs at the line; this section holds the argument and
the measurements behind each decision, in the file's order, so a helper that looks wrong can be
checked here before it is changed.

### 12.1 Names and labels

**Service names are not prefixed.** Every in-cluster URL the stack carries (`grafana.ini`,
`settings.js`, the edge-function environment) resolves a component name: `supabase-envoy:8000`,
`timescaledb:5432`, `mosquitto:1883`. The release-qualified `aber.fullname` is for objects nothing
addresses by name from inside the stack (Secrets, ConfigMaps, Jobs). Two releases in one namespace
is therefore not a supported configuration; two namespaces is.

**A StatefulSet's claim templates carry the selector labels and nothing a release changes.**
Kubernetes refuses any change to a `volumeClaimTemplates` entry once the StatefulSet exists, so the
chart version, `appVersion` or `global.commonLabels` there would fail every `helm upgrade`.
`aber.claimTemplateLabels` is the selector labels alone, and the claim-templates pre-upgrade hook
compares the live templates with them.

**`aber.image` defaults an empty tag to `appVersion`, for the images this repository builds only.**
Chart and images then ship from one release tag, and an explicit tag still wins so one component
can be pulled at a different build without forking the chart. Third-party pins are never floated
onto `appVersion`, because they carry couplings: realtime and storage-api migrate shared schemas on
boot, Studio is Zod-coupled to a postgres-meta version, and Node-RED is what the generated
`settings.js` depends on. A chart bump must not silently change which Postgres the databases run.

**`aber.primaryHostId` and `aber.sparkplugGroup` are required, with no default.** Every gateway
on site is configured to watch `spBv1.0/STATE/<id>`, which makes the host id part of the contract
with equipment this chart has never seen, so it is named once by the deployment and the render
fails without it rather than the daemon refusing to start naming only an env var. The group id is
the second segment of every topic and the enterprise segment of the Unified Namespace; it is fixed
at install, seeded into the `sparkplug.group_id` setting on the first boot, and a later value that
differs is refused because changing it re-addresses every gateway rather than changing a
preference. Both are validated to one topic level, since a `/`, `+`, `#` or
whitespace in either addresses a subtree nothing grants, and the broker drops the publish silently
at QoS 0. The Directory prefix is derived from the group unless named, and the broker's ingestion
role is granted `<prefix>/#` at reconcile time from the same value; the two could disagree when
the prefix was a literal in `values.yaml` and another in the roles file. The daemon publishes its
STATE under the host id, and the reconcile grants write on `spBv1.0/STATE/<id>` from that value too;
the Unified Namespace's root (`uns` when empty) is granted `<root>/#` the same way.

### 12.2 Validation

Every check fails the render. Each of the misconfigurations below otherwise produces a stack that
reports healthy and then refuses every request, or a CrashLoopBackOff whose logs name something
other than the cause. `aber.validate` runs them in order from `NOTES.txt`, most fundamental first,
so a stack with no credentials is told that and not about the hostnames it also lacks.

**The Supabase credentials are a set.** `anonKey` and `serviceRoleKey` are JWTs signed by the key
pair in `jwtKeys` and `jwtJwks`, which `aber.validateSigningKeys` holds to each other, to EC keys
alone, and beside Realtime's and Storage's own secrets on every render (reading an existing Secret
with `lookup` where Helm can), and `publishableKey` and `secretKey` are what callers present for
the gateway to translate; generating one without the others invalidates the rest, and every request then fails at
the gateway against a stack that looks fine. The chart never generates them, and the check is
skipped under `existingSecret`, when the values are not the chart's to see (§3.2). `jwtSecret`
belongs to the set too: GoTrue requires it and signs nothing with it. Beyond the set,
each conditional requirement is stated with the failure it prevents: the BI reader password when
Grafana is enabled, its only consumer (the maintenance Job reads an empty one as "do not create the
role", and Grafana's datasource initContainer then refuses to start); the two
machine-principal keys unconditionally, the playback key even while playback is off, because
`helm install` reports success while the ingestion daemon halts itself rather than run fail-open
and the only symptom is `0 of 1 updated replicas are available`; the credential service's token at
32 characters, because the service exits 2 on less rather than running open and, as a sidecar in
the broker's pod, takes the pod's readiness with it while the rollout error names `i3x-service`;
the plugin's admin password, the account the credential service and nothing else signs in as,
without which the broker's initContainer exits 1 with the same rollout timeout; and the release
check's key when the release check is on, without which every run fails at the gate and the only
sign is a menu that never says anything. `mqttPlaybackCredentials` is not required: no broker
credential is correct for a stack that has issued no playback targets yet.

**The signing set is checked on every render**, `supabaseAuth.es256Signing: false` included.
Every token is signed ES256 by the private key in `jwtKeys` and verified against `jwtJwks`, which
hold EC keys alone, because an `oct` key there would verify a token signed with `jwtSecret`.
Realtime and Storage verify HS256 with secrets of their own, each different from `jwtSecret` and
from the other. Under `existingSecret` the Secret is read with `lookup`, which answers on install
and upgrade and is empty under `helm template` and GitOps renders; there the pods' required keys
and the gateway's initContainer refuse instead ([`docs/gateway.md`](gateway.md#the-signing-keys)).

**The first administrator is checked before db-init would fail on it.** A malformed address, or a
password the chart can see is missing or shorter than 12 characters, would otherwise fail the
db-init hook after the install had created everything else. Under `existingSecret` the password is
not the chart's to see, and migration 0163 refuses an empty one itself.

**The demo secret is refused on anything not plainly local.** `values-dev.yaml` legitimately
carries the published Supabase demo credentials and CI installs with it, so the value alone cannot
be banned. What is banned is its combination with a public hostname somebody chose, which has no
innocent reading: the published keys in this repository would authenticate at the edge, and
nothing about the stack would look wrong. A `publicBaseDomain` under `127.0.0.1.nip.io`,
`localhost`, `192.168.*`, `.local`, `.localhost` or `.internal` is accepted as is.

**Realtime's secrets have shapes the container enforces.** `dbEncKey` must be exactly 16
characters and `secretKeyBase` at least 64, or the container refuses to boot; asserting them here
makes the failure one Helm error instead of a restarting pod with an Elixir stack trace. A third,
`METRICS_JWT_SECRET`, is `System.fetch_env!` as of v2.102.3, so the container aborts during boot
with the only clue ten frames deep; it is deliberately not `jwtSecret`, because it signs the bearer
token the `/metrics` endpoint requires and sharing the API signing key would let anyone holding it
mint metrics tokens. The Service name must lead with `realtime-dev` (§3.4): Realtime resolves the
tenant from the leading label of the Host header, which the gateway rewrites to the Service name,
so any other name fails every WebSocket handshake with a bare 403 that names nothing.
`METRICS_JWT_SECRET` has no length rule; it only has to exist.

**Browser-facing URLs, scheme and hosts.** A URL that resolves to the empty string is worse than a
missing one: GoTrue builds every user-facing redirect from `GOTRUE_SITE_URL`, so `/oauth/authorize`
sends the browser to `/oauth/consent` with no origin and both SSO flows fail at the consent step
naming nothing, and the `redirect_uris` db-init registers would be empty too; gated on
`supabaseAuth`, because a data-tier-only install needs no domain. TLS on the ingress with
`scheme: http` fails as an OAuth error, since every redirect_uri is composed from `global.scheme`:
the browser presents https while GoTrue holds http and answers `invalid redirect_uri`, and
Grafana's `root_url` would lose the session cookie. An Ingress with empty `host:` fields is
accepted by the API server and then matches every request arriving at the controller; that check
lives here rather than in `ingress.yaml` because a `fail` inside a resource template pre-empts the
ordered chain, and an install with no credentials at all was being told about hostnames.

**Autoscaling reads two lists, and both are load-bearing** (issues #27 and #31). The single-writer
workloads are one list with a reason per name, parsed as YAML by both `aber.validateAutoscaling`
and CI's replica/strategy check, because a second copy is how the guard came to omit
`i3x-service`, whose in-memory subscription state makes a second replica client-visible as an
intermittent 404. The workloads that may scale are an allow-list written out rather than derived
as the complement, because "not single-writer" also admits every name that does not exist: a typo
such as `superbase-rest` used to install cleanly, render no HPA and no error, and simply never
scale, with nothing logged to search for months later. Forbidden is checked first so a
single-writer workload keeps its own explanation, and the explanation printed is the component's
own rather than a representative one, since the message used to explain `ingestion` whatever had
been asked for. Both parses are guarded against failing open: `fromYaml` answers a map carrying an
`Error` key rather than failing, so an unparseable block would silently empty the refusal set, and
the guard checks each list against a floor rather than an exact count so adding a workload does not
mean editing two places. An unparseable allow-list would fail the other way, refusing every
component, the correct four included, and is guarded the same way.

**Broker TLS refuses the two ways of asking for a broker nobody can reach.** `external.plaintext:
false` with TLS off leaves the external Service with no ports, which the API server rejects as
`spec.ports: Required value`, naming neither setting; wanting no external broker is
`external.enabled: false`. TLS on with an external LoadBalancer and a certificate carrying nothing
a gateway could match (no IP SAN, no operator-supplied DNS SAN) lets every in-cluster client verify
perfectly while every gateway fails on a hostname mismatch the broker never logs: the stack reports
healthy, the host-run gateways keep producing, and the fleet is off. Refused rather than warned about,
because Helm has no non-fatal warning `helm template` would surface. `publicBaseDomain` alone does
not satisfy it, since `mqtt.<domain>` is the WebSocket name and not the address a gateway dials;
an IP SAN or an explicit DNS SAN does, so a deployment behind plant DNS is not blocked.

**The gateway MQTT usernames must be real sparkplug ids.** A gateway account's role confines it to
`spBv1.0/+/+/<username>/#` and `verify_gateway_binding()` requires that same segment to be the
gateway row's generated id, so a friendly username authenticates perfectly and then has every
message it publishes silently dropped, with nothing logged at either end: an edge node that
connects and produces no telemetry, which reads as a broken simulator or a broken daemon. The
monitoring account's password is required because the broker's own probes authenticate as it, and
an empty one leaves the pod permanently NotReady, taking down every workload that waits on it with
events that mention neither MQTT nor the setting. An empty ingestion or i3X password stops the
broker's init container. None of these checks runs under `existingSecret`.

**Studio and postgres-meta are on or off together.** postgres-meta serves Studio's database pages
and nothing else: Studio without it opens to pages that fail, and postgres-meta without Studio runs
SQL as `supabase_admin`, with no login, for no one.

**Two doors need their credentials to be doors.** Publishing `ingress.routes.studio` names the
gateway's studio listener, which is the console behind an OAuth flow and an `Administrator` check,
but only if that flow has a client to run: with the secrets unset the gateway substitutes
credentials that cannot authenticate and no client is registered, so the route publishes a
hostname whose every request ends at a login nobody can complete. Fail-closed is the right runtime
behaviour and the wrong install behaviour for an operator who has just asked for the route by name,
because the redirect loop ending in `invalid client` reads as a broken proxy rather than as two
empty values. The two secrets are not checked under `existingSecret`, which holds them out of the
chart's sight. Both login listeners sign in through Envoy's `oauth2` filter, which sets every
cookie it uses with the Secure attribute, and a browser keeps those only on an https origin or on
`localhost` and `*.localhost`; on any other http host the round trip returns to a callback holding
no state and Envoy answers 401 `CSRF token validation failed`, with nothing crashing and no pod
unhealthy. The URL is judged rather than `global.scheme`, because a `publicUrls.*` override carries
its own scheme.

**The capacity guard refuses an install the cluster cannot schedule.** When the requests do not
fit, `helm install` reports success, every workload is created, and the pods sit Pending forever
with nothing in any container log, because no container ever starts. The floor is derived from
`.Values` rather than written down, for the same reason the autoscaling allow-list is: a floor
edited in a second place will be wrong, and wrong high here refuses an install that would have
worked. It counts every continuously running enabled component times its replicas, and
deliberately not the Jobs and CronJobs (transient, and counting them would refuse a node that can
run the stack) nor the init containers (a pod's effective request is `max(init, sum(containers))`,
and each asks for less than the containers it precedes). Four further omissions each err towards
allowing a tight install, because a false refusal cannot be told from a broken chart: it does not
run on upgrade, since a running stack has proved it fits and a drained node would otherwise cause a
self-inflicted outage; it does nothing when `lookup` returns nothing (`helm template`, `--dry-run`,
or a credential that may not list nodes), because `lookup` answers an empty map rather than
failing; it does not exclude tainted nodes, since the databases accept `tolerations` and a tainted
node may be exactly where they are meant to land; and it does not multiply the DaemonSet by the
node count, because on a multi-node cluster the allocatable being summed grows faster than the
floor does. `.Release.IsInstall` is tested first and `preflight` is read through `default dict`,
because `helm upgrade --reuse-values` replays the values stored with the previous revision, which
for every release installed before the guard existed has no `preflight` key at all; reading it
directly is a nil-pointer panic that fails the upgrade at `NOTES.txt` with a message about
`interface{}` and nothing about capacity. The quantity parsers behind the comparison exist because
Helm has none and the numbers arrive as strings from two unrelated places, `.Values` and the
kubelet's `status.allocatable`; they return millicores and bytes as integers so the comparison
never touches floating point.

### 12.3 Connection strings and TLS to the databases

**TimescaleDB is reached at `timescaledb:5432`, never the host-published 5433** (M2), which exists
only to keep the dev loop's forwarded port off a developer's local PostgreSQL. A wrong port in the
baseline schema's postgres_fdw foreign server fails as a relation-level error from PostgREST, so it
reads as a schema fault; `helm test` (M6) queries the foreign table to pin it.

**Clients project `ca.crt` alone.** The broker's `mosquitto-tls` and each database's Secret are
`kubernetes.io/tls`, so they hold the server's private key beside the CA; mounting the whole
Secret into every client pod would hand each of them the key that lets anything impersonate the
server, when verifying a certificate needs only the CA's certificate. `items` restricts the projection at
the kubelet, so the key is never written into a client's filesystem. Both databases are issued by
one issuer, so one CA verifies either, and the client-side helpers render nothing while TLS is off
so a caller adds them unconditionally. libpq's own variables (`PGSSLMODE`, `PGSSLROOTCERT`) cover
psql, `pg_dump`, psycopg2 and PostgREST without a flag of their own; GoTrue and PostgREST spell the
mode in their URL instead, and the DSN builder urlquery-escapes the password because one containing
`@` or `/` silently truncates the DSN at the wrong character and the failure reads as a bad
hostname. The certificate reload sidecar exists because cert-manager renews the leaf in place and
nothing restarts a StatefulSet for it: Postgres re-reads its certificate files on a reload, so the
sidecar watches the mounted certificate and asks for one over loopback, which `pg_hba` trusts.

**The exporter's DSN carries no password and no `sslmode`, and both halves are load-bearing.**
`metrics_reader` has no password and cannot be given one: the network is admitted by `hostssl ...
scram-sha-256`, so a role with no password cannot authenticate from anywhere but loopback, which is
the whole argument for granting it `pg_monitor`, and the sidecar shares the pod's network
namespace. With no `sslmode`, libpq defaults to `prefer`: measured on the dev stack, that
negotiates TLSv1.3 over loopback when `postgresTls` is on and falls back to plaintext when it is
off, with `trust` matching either way, since a `pg_hba` `host` line matches SSL and non-SSL alike.
One DSN, correct under both settings, and no `sslmode=disable` for the TLS render check to find.

**The exporter has no readiness probe, deliberately**, which is where it departs from the broker's
exporter. A readinessProbe on any container gates the whole pod's Service endpoints, so an
exporter that could not reach its database would take the database itself out of
`timescaledb:5432` and stop the stack. A metrics sidecar must never be able to do that; whether it
is working is a question for the scrape (`up` and `pg_scrape_collector_success`), not for
Kubernetes. Two collectors the exporter leaves off are turned on for specific readers:
`database_wraparound`, the only warning of transaction-ID exhaustion (4 series), and
`stat_checkpointer`, because PG17 moved the checkpoint counters out of `pg_stat_bgwriter` and
without it there are no checkpoint series at all on 17 (11 series); measured together on the
historian, 255 series became 272. `stat_statements` is off by default in the exporter because the
extension may not be there, and is on because it is on both databases, bounded at the exporter's
own top-100 and labelled by `queryid` rather than statement text. The custom-queries file is
deprecated upstream and functional; v0.20.1 reads it and says so at startup. And the wraparound
series named `..._seconds` is `age(datfrozenxid)`, a transaction count with an upstream misnomer
for a suffix: verified at 222470 against `age(datfrozenxid)` of 222470 on a server up 477 seconds,
so a threshold written as a duration is wrong by six orders of magnitude, and the alert rule states
this too.

### 12.4 Environment blocks

**Public URLs are never the in-cluster address**, the most repeated hazard in this stack: an
`auth_url` is followed by the browser, while `token_url` and `userinfo` are called by the
container, and using one for both fails in a way that names neither (§7.4). In-cluster URLs are
not configurable at all; the Service names they carry are constants. The i3X and forge URLs are
derived like the others rather than written as literals because each has a consumer the rest do
not: `I3X_BASE_URL` for the conformance suite and the MCP server, and Gitea's `ROOT_URL`, which is
what a repository page prints as the clone command, so a mismatch there is discovered on an
appliance as a name that will not resolve. `aber.hostOf` strips the scheme because an Ingress
`host` is a DNS name: fed a URL it produces a rule that matches nothing, the Ingress is accepted,
and it fails as a 404 from the controller's default backend rather than as a validation error.

**CORS origins are derived, not configured.** The list is the stack's only statement of origin
policy: the edge functions carry no `Access-Control-Allow-Origin` of their own on purpose, since the
gateway is the only layer that sees a request before deciding to route it, so an origin wrong here
has nothing behind it to compensate. Deriving it from the dashboard's and Swagger UI's own URL
helpers makes it impossible for the list to name a host the chart does not serve or miss one it
does; a four-origin localhost literal shipped here for as long as Kubernetes did, so on a real
cluster the dashboard authenticated and then could not read a single response, and nothing caught
it because `curl` sends no Origin and does not enforce the answer. The i3X server's route bypasses
the gateway, so the chart hands it the same list (`I3X_CORS_ORIGINS`). `corsExtraOrigins` is appended
rather than replacing, so adding a proxy or a tunnel cannot drop the dashboard's own origin. An
empty list is refused, since `origins: []` renders a gateway that starts and refuses every browser
request; but only when there is something to refuse for, because an install with no public
surface is already refused, more specifically, by the URL and hostname guards, and this helper is
reached first, so failing here as well masked them. CI's chart guard-rail suite asserts each
guard's own message.

**Grafana's datasources never point at nothing.** `aber.prometheusUrl` and `aber.lokiUrl` answer
`grafana.prometheusUrl` or `grafana.lokiUrl` when set, otherwise the chart's own Prometheus or Loki
when `observability.enabled`, and with neither they fail the render: a datasource pointed at
nothing gives every alert rule `DatasourceError` against a healthy stack. `aber.lokiUrlOrNone` is
the same Loki for the functions' `LOKI_URL` (System › Logs), and it never fails: the functions run
with Grafana off, and `service-logs` answers an unset address as observability off.

**Three routes are the whole control for what they publish.** Studio's route names the gateway's
studio listener on 8001, never `supabase-studio:3000`, which is a database console with no login,
no roles and no session, running as the database owner; it is gated on the gateway as well as on
Studio, so without the gateway the route is absent rather than pointed somewhere unauthenticated.
The forge's route names the gateway's forge listener on 8002 for the same reason: Gitea runs with
reverse-proxy authentication on, which signs in whoever the `X-WEBAUTH-USER` header names, from any
peer (measured), and a route naming `gitea:3000` would put that on a public hostname where a
request chooses its own identity. Git over SSH is TCP and cannot ride an HTTP Ingress, so naming
the route does not make an appliance able to clone; that is `gitea-external`'s job, as raw MQTT on
1883 is `mosquitto-external`'s and the MQTT route carries WebSockets on 9001 only. The i3X route
exists because the MCP server, the Explorer and any conformance run reach it over HTTP from
outside; `GET /info` is unauthenticated by specification and exposes a capabilities document,
which is intended (it is the health check) and is why nothing about the address space is in it.

**`aber.waitFor` requires `command` and `describe`, and the render fails without them.** Kubernetes
has no `depends_on`; a Deployment whose dependency is down starts, fails, and CrashLoopBackOffs
with an error about the dependency rather than the ordering, so the wait loops make the ordering
explicit and leave the pod in `Init:` with a legible reason, bounded because an unbounded wait is
`Init:` forever with no failure to alert on. A caller that omitted the two arguments produced
`until ; do`: valid YAML holding a shell syntax error, so `helm lint`, `helm template` and
kubeconform all passed and the only symptom was one Deployment in `Init:CrashLoopBackOff`. The
chart's rule, validate values and fail the render rather than the pod, applied to its own helpers.
An optional `env` is passed as rendered YAML so a probe that needs a credential composes it with
`aber.secretEnv` and no secret value reaches a command line where `kubectl describe` would show it.
`aber.waitForPostgres` waits for a query rather than a connection because `pg_isready` answers
during the supabase/postgres image's own bootstrap while the server still refuses queries, so a
migration Job gated on it starts too early and leaves a half-applied schema; its optional `query`
waits for a schema rather than a server, since `psql -c` exits non-zero on a missing relation
exactly as on a refused connection, and the answer to both is to keep waiting.

**Secrets fail closed by default.** `aber.optionalSecretEnv` is a second helper rather than a flag
on the first, so a required `secretKeyRef` stays the default: it stops the pod starting when the key
is absent, which is right for every credential the chart passes, because a container that boots
without its credential fails later, further away, and reads as a broken upstream. The MQTT
principals block is consumed only by the broker's assemble-config initContainer and must match
`PLATFORM_PRINCIPALS` in `scripts/lib/mosquitto-dynsec.mjs`; an empty password skips the account
rather than writing an empty one, which matters for the validator, a fixture a production install
leaves unset, and consumers take only their own pair, since the point of the split is that no
workload holds another's credential. Node-RED's authentication block is included in two places
and is load-bearing for that: `node-red-init.mjs` evaluates the `settings.js` it wrote, which
resolves every value from `process.env` at load time, so a value present when the file was
written and absent when it is read makes the settings look wrong on every boot and get rewritten
forever, silently, because an unloadable `settings.js` is already handled as "replace it".

**The signing set's checksum is a pod annotation**, so a pod that reads the set from the Secret
restarts when it changes: a Secret's change alone restarts nothing. `aber.signingChecksum` hashes the
values, or under `existingSecret` the Secret `lookup` reads (nothing under `helm template`). Its
leading marker rolled every reader once on the upgrade that ended HS256, where GoTrue's and
PostgREST's specs need not change at all.

**A Service carries its component's name, the gateway's included.** NetworkPolicy and the
ServiceMonitors select pod labels, not Service names, and the ingress-controller policy selects the
published backends by their Service names, so a Service named apart from its component leaves the
gateway denied every flow and unscraped while it reports healthy. The gateway's Service carried
Kong's name until 2026-09-28; `docs/gateway.md`, *History*, records why and why that ended.

**The SSH ingress rule emits no `from` at its default rather than `ipBlock: 0.0.0.0/0`.** A rule
with no peers matches every source by definition, in every CNI; an ipBlock is matched against an
address, which a CNI resolving node traffic by identity need not do, and covers no IPv6. Appliance
traffic arrives SNAT'd by ServiceLB, so it is node-sourced. A list carrying `0.0.0.0/0` alongside
other entries is open regardless and takes the same path. The rule is shared by the always-on forge
policy and the M4 layer so the two cannot disagree about who may clone.

**The historian's retention helpers tolerate values an older chart stored.** `retainFor` may hold
an empty string, which now means the 14-day default, and archiving is not consulted because
`retention.sql`'s job protects unverified chunks while it is on. The chunk interval is either set
or derived from `expectedRowsPerDay` as a quarter of the historian's memory limit at 367 bytes a
row, in whole hours clamped to one hour and seven days; values stored by an older chart have no
`expectedRowsPerDay` (`helm upgrade --reuse-values`) and keep the seven days they ran with.
`compressAfter` defaults to one chunk interval.
