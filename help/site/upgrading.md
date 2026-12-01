# Upgrading Aber

**Upgrading Aber is one command, and nothing on the plant needs reconfiguring.** Gateways keep
publishing, devices keep their identity and their approval, and every reading and Audit Trail entry
is kept. This page gives the command, explains why nothing needs redoing, and lists the few changes
that do need your attention.

It applies from 1.0.0 onwards. An install older than that is reinstalled rather than upgraded (see
[*The floor*](#the-floor-100)).

---

## The upgrade

### Before you start

- **Take a backup.** The database cannot be rolled back (see [*Migrations are forward-only*](#migrations-are-forward-only)).
  With the backup service on, use the dashboard's **Backups** page: it needs no shell, and a backup
  taken there is kept until you release it. [*Backups*](#backups) has the other ways.
- **Read the release notes**, especially *Action required before upgrading*.
- **Upgrading from 1.0.0?** Set up the site's first administrator first: see
  [*From 1.0.0, the demo accounts stay*](#from-100-the-demo-accounts-stay-until-you-remove-them).
- **Values from `npm run setup` in 1.0.0 or 1.0.1?** Add the i3X broker password first: see
  [*Values from `npm run setup` before 1.0.2*](#values-from-npm-run-setup-before-102-lack-the-i3x-broker-password).
- **NetworkPolicies on, and a cold archive in object storage?** Add its endpoint first: see
  [*From 1.1.0, the cold archive's endpoint is listed*](#from-110-the-cold-archives-endpoint-is-listed-under-networkpolicies).
- **A proxy of your own in front of Traefik, or a Traefik that loses each client's address?** Set
  the sign-in limit first: see [*a proxy in front of Traefik*](#from-120-a-proxy-in-front-of-traefik-is-counted-in-trustedproxyhops)
  and [*a site where Traefik loses the client's address*](#from-120-a-site-where-traefik-loses-the-clients-address-raises-perclientperminute).
- **On `https`?** Make sure people's devices trust the site's root certificate first: see
  [*an `https` site tells browsers to use only HTTPS*](#from-120-an-https-site-tells-browsers-to-use-only-https),
  and [*Node-RED, i3X and the API documentation send it too*](#from-130-node-red-i3x-and-the-api-documentation-send-hsts-too).
- **An API client that writes or reads `devices.schema_id`?** Move it first: see
  [*`devices.schema_id` is removed*](#from-130-devicesschema_id-is-removed).
- **An image tag pinned to an earlier release, a storage class that does not apply `fsGroup`, or a
  policy that pins uids?** Check them first: see
  [*the images run as non-root users*](#from-130-the-images-run-as-non-root-users).
- **Upgrading with `helm upgrade` rather than the installer?** Raise the node's inotify limits: see
  [*the node needs room for every container's log*](#from-130-the-node-needs-room-for-every-containers-log).
- **Upgrading from 1.3.x or earlier?** Plan to rotate the historian's three role passwords after the
  upgrade: see [*no Job prints a secret*](#from-140-no-job-prints-a-secret-rotate-the-historians-passwords).
- **A pinned `gatewayCredential` or `backupService` image tag, a hand edit to their scripts'
  ConfigMaps, or Aber's images built on site?** Check them first: see
  [*three scripts ship in their images*](#from-140-three-scripts-ship-in-their-images-not-in-the-chart).
- **The forge integration kept off by an empty `giteaMachinePassword`, `aber_platform` made a forge
  administrator, or the chart applied by a GitOps tool?** Check them first: see
  [*the forge's machine account is a bot*](#from-140-the-forges-machine-account-is-a-bot-with-a-scoped-token).
- **NetworkPolicies of your own beyond the chart's?** Admit the edge functions' new path to the forge:
  see [*the edge functions reach the forge only through the gateway*](#from-140-the-edge-functions-reach-the-forge-only-through-the-gateway).
- **Browsers that reach the API at an address of your own, such as a reverse proxy's?** Set
  `publicUrls.supabase` to it first: see
  [*the dashboard enforces a Content-Security-Policy*](#from-140-the-dashboard-enforces-a-content-security-policy).
- **An image of your own in place of one the chart names, or Storage on NFS?** Check them first: see
  [*every container but the forge's has a read-only root filesystem*](#from-140-every-container-but-the-forges-has-a-read-only-root-filesystem)
  and [*the gateway, Storage, postgres-meta and Studio run as non-root users*](#from-140-the-gateway-storage-postgres-meta-and-studio-run-as-non-root-users).
- **Might you roll back to 1.3.x?** Read the rollback steps for
  [*the broker*](#from-140-the-broker-runs-mosquitto-21-and-refuses-a-message-over-16-mib) and
  [*the forge's account*](#from-140-the-forges-machine-account-is-a-bot-with-a-scoped-token) first.
- **A Grafana datasource of your own, beyond the four Aber provisions?** Keep its plugin first: see
  [*Grafana runs only the datasource plugins Aber provisions*](#from-150-grafana-runs-only-the-datasource-plugins-aber-provisions).
- **A script that uploads captures, or marks a playback target or replay lane, through the API?**
  Change it first: see [*a script that uploads captures must change*](#from-150-a-script-that-uploads-captures-or-marks-a-playback-target-must-change).
- **No use for the playback worker?** Set `playback.enabled: false` first: see
  [*every site runs the playback worker*](#from-150-every-site-runs-the-playback-worker).
- **A recording of a deleted gateway or device you want to keep, or Grafana pointed at a Loki of
  your own?** Check them first: see
  [*The upgrade to 1.5.0*](#the-upgrade-to-150-deletes-orphaned-capture-files-and-moves-grafanas-alert-history-to-loki).
- **A tool that signs people in through an OAuth client it registered itself, or a file in the
  `area-plans` bucket that no area shows?** Check them first: see
  [*The upgrade to 1.6.0*](#the-upgrade-to-160-deletes-self-registered-oauth-clients-and-the-plans-no-area-names).
- **A script that archives cells or areas, or moves equipment, through the API?** Check it first:
  see [*a cell or area holding equipment cannot be archived*](#from-160-a-cell-or-area-holding-equipment-cannot-be-archived).
- **A script that reads capture files through the Storage API?** Change it first: see
  [*a capture file is read only through the audited download*](#from-160-a-capture-file-is-read-only-through-the-audited-download).
- **A Factory+ client that keeps device addresses from the Directory?** See
  [*the Directory gives the id a device publishes under*](#from-160-the-directory-gives-the-id-a-device-publishes-under).
- **Aber's images built on site?** Change the dashboard's build command first: see
  [*the dashboard's image is built with the help pages*](#from-160-the-dashboards-image-is-built-with-the-help-pages).
- **The Unified Namespace bridge on, under a root of several levels such as `plant/uns`?** It
  starts publishing: see [*a root of several levels publishes*](#from-170-a-unified-namespace-root-of-several-levels-publishes).
- **A tool of your own that reads the Unified Namespace or the Directory as the ingestion
  account?** Plan its own access first: see
  [*the ingestion account cannot read them*](#from-170-the-ingestion-account-cannot-read-the-unified-namespace-or-the-directory).
- **Sessions that should last until someone signs out?** Set the timeout first: see
  [*a session nobody uses for 7 days ends*](#from-170-a-session-nobody-uses-for-7-days-ends).
- **A storage policy of your own, another database server image, or a broker account named `sub`
  and 21 hex characters?** Check them first: see
  [*The upgrade to 1.7.0*](#the-upgrade-to-170-checks-storage-policies-and-the-databases-grants).
- **Upgrading to 1.8.0?** Add the signing values it needs, and list the tokens to mint again,
  first: see [*every token is signed ES256*](#from-180-every-token-is-signed-es256).
- **Use Supabase Studio?** Turn it and postgres-meta on in your values first: see
  [*Studio and postgres-meta are off by default*](#from-180-studio-and-postgres-meta-are-off-by-default).
- **A script or runbook that calls `scripts/mint-mcp-token.mjs`, which is removed?** Change it first: see
  [*`scripts/mint-mcp-token.mjs` is removed*](#from-180-scriptsmint-mcp-tokenmjs-is-removed).
- **A script that reads or writes a cell's `grafana_url`?** Change it first: see
  [*`cells.grafana_url` is removed*](#from-180-cellsgrafana_url-is-removed).
- **An Operator, or a script run as one, that exports readings?** Choose who will export instead: see
  [*Operators no longer export readings*](#from-180-operators-no-longer-export-readings-and-an-export-covers-14-days-at-most).
- **An app of your own that signs people in with Aber, and calls the API with the token it gets?**
  Change it first: see
  [*an app that signs people in reaches the sign-in endpoints only*](#from-180-an-app-that-signs-people-in-reaches-the-sign-in-endpoints-only).
- **A role row that names no account?** The upgrade deletes it: see
  [*The upgrade to 1.8.0*](#the-upgrade-to-180-deletes-the-role-rows-that-name-no-account).
- **Pinned `supabaseDb.image.tag` to run another server build?** Set `supabaseDb.serverImage`
  first: see [*the platform database runs Aber's own image*](#from-120-the-platform-database-runs-abers-own-image).
- **An admission webhook that injects sidecars?** Check each tolerates the runtime's default seccomp
  profile: see [*every container drops the capabilities it does not need*](#from-120-every-container-drops-the-capabilities-it-does-not-need).
- **A device, gateway, area or cell with a blank name?** Rename it first, or the upgrade stops: see
  [*a device or a gateway cannot have a blank name*](#from-190-a-device-or-a-gateway-cannot-have-a-blank-name)
  and [*an area or a cell cannot have a blank name*](#from-190-an-area-or-a-cell-cannot-have-a-blank-name).
- **A script or API client that writes a device's location?** Check it first: see
  [*a device can follow its gateway's location*](#from-190-a-device-can-follow-its-gateways-location).
- **Upgrading the historian apart from the rest?** Upgrade it with the release: see
  [*History marks a text or flag bucket older than the raw readings*](#from-190-history-marks-a-text-or-flag-bucket-older-than-the-raw-readings).
- **Gateways archived, deleted or changed to or from Remote before the upgrade?** Plan to check their
  broker accounts 15 minutes after it: see
  [*a revocation is asked until the broker confirms it*](#from-190-a-revocation-is-asked-until-the-broker-confirms-it).
- **A Remote gateway set up with the install command before 1.9.0?** Plan two steps for it after the
  upgrade: see [*flow sync starts on an appliance the install command set up*](#from-190-flow-sync-starts-on-an-appliance-the-install-command-set-up).
- **Aber's images built on site?** Add the `licenses` build context first: see
  [*the dashboard's and Node-RED's images are built with `licenses/`*](#from-190-the-dashboards-and-node-reds-images-are-built-with-licenses).
- **A Grafana panel or alert rule of your own that reads `aber_ingestion_messages_total`?** Check it
  first: see [*`aber_ingestion_messages_total` is labelled by gateway*](#from-190-aber_ingestion_messages_total-is-labelled-by-gateway).
- **A Remote gateway?** Plan one pull request for each after the upgrade, and read what the forge's sweep puts
  right by itself: see [*a tag cannot stand in for a gateway's branch*](#from-191-a-tag-cannot-stand-in-for-a-gateways-branch)
  and [*nobody holds a gateway's repository by name*](#from-191-nobody-holds-a-gateways-repository-by-name).
- **A mirror or a migration in the forge?** It stops: the forge no longer fetches from another host or pushes to
  one. See [*nobody holds a gateway's repository by name*](#from-191-nobody-holds-a-gateways-repository-by-name).
- **Derived metrics, or a file of schemas you keep to upload again?** Plan to read db-init's log after the
  upgrade, and export the schemas again: see
  [*a schema names the derived metrics its devices get*](#from-1100-a-schema-names-the-derived-metrics-its-devices-get).
- **A file in the `asset-3d-models` bucket that no device names, or NetworkPolicies of your own?** Keep it,
  or admit the sweep, first: see [*a replaced 3D model's file is deleted*](#from-1100-a-replaced-3d-models-file-is-deleted).
- **A value in a device's `connection_method` you want, or a script that reads or writes it?** Save it, or
  change the script, first: see [*`devices.connection_method` is removed*](#from-1100-devicesconnection_method-is-removed).
- **An ERP, PLM or MES that stored a Submodel's id?** Move it to the current id first: see
  [*aas-api no longer answers a Submodel's old id*](#from-1100-aas-api-no-longer-answers-a-submodels-old-id).
- **Something that reads a device's Digital Nameplate from Aber?** Change it: see
  [*a complete Digital Nameplate names its template*](#from-1100-a-complete-digital-nameplate-names-its-template).
- **A Remote gateway?** Plan to approve the pull request Aber opens for each after the upgrade: see
  [*Aber opens the pull request that moves a gateway to the new platform*](#from-1100-aber-opens-the-pull-request-that-moves-a-gateway-to-the-new-platform).
- **A client that reads Aber's AAS shells or its i3X server?** Check it meets the new parts: see
  [*aas-api says where a device's live readings are read*](#from-1100-aas-api-says-where-a-devices-live-readings-are-read)
  and [*a shell and its i3X device name each other*](#from-1100-a-shell-and-its-i3x-device-name-each-other).
- **A client that reads `aas-api`'s lists, or reads it with `/$value`?** Change it first: a list comes a
  page at a time, and a value comes in another form. See
  [*aas-api pages every list by `limit`*](#from-1110-aas-api-pages-every-list-by-limit-filters-shells-and-writes-one-elements-value-as-an-object),
  [*`$value` writes a Property by its type*](#from-1110-aas-apis-value-writes-a-property-by-its-type-and-a-path-can-name-a-lists-item)
  and [*`$value` writes a list as an array*](#from-1110-aas-apis-value-writes-a-list-as-the-array-of-its-items-values).
- **A script that uploads captures through the API?** Make it send each capture's `device_ids` first: see
  [*a capture uploaded through the API must list its devices*](#from-1110-a-capture-uploaded-through-the-api-must-list-its-devices).
- **Something that reads a device's Nameplate from i3X, or a shell's Digital Nameplate?** Check it takes
  what the device publishes: see
  [*i3X's Nameplate takes what the device publishes first*](#from-1110-i3xs-nameplate-takes-what-the-device-publishes-first).
- **A client that reads a shell's Asset Interfaces Description by position?** Make it pick an interface by
  its `idShort` first: see
  [*the Asset Interfaces Description names the device's Sparkplug B topic*](#from-1110-a-shells-asset-interfaces-description-names-the-devices-sparkplug-b-topic).
- **A script that reads `entity_directory` or calls `find_entities`?** Check what it does with `state`: see
  [*a schema version a newer one replaced is listed as archived*](#from-1110-a-schema-version-a-newer-one-replaced-is-listed-as-archived).
- **A site that ran a release before 1.8.0, then upgraded to 1.8.0, 1.9.x or 1.10.0?** Plan to count
  History's missed hour once after the upgrade: see
  [*History's Overview no longer misses an hour of older readings*](#from-1110-historys-overview-no-longer-misses-an-hour-of-older-readings).

### The command

```bash
V=<the version you are upgrading to>

# Does it exist? This reads GHCR anonymously and needs no credentials. A version that is not
# published reports `not found`; `403 denied` means the package itself is missing or still private.
helm show chart oci://ghcr.io/harri-llewelyn/aber/aber --version "$V"

helm upgrade aber oci://ghcr.io/harri-llewelyn/aber/aber \
  --version "$V" \
  --namespace aber \
  --values my-values.yaml \
  --wait --timeout 15m
```

Three things about it:

- **Always give `--version`.** Without it Helm picks the newest release, so the same command would
  mean something different next month.
- **Pass the same `--values` you installed with**, for example `values-local.yaml` and `site.yaml`.
  `helm upgrade` does not keep the previous release's values: leaving them out returns every setting
  to its default, which turns off the hardening in [`deploy/k8s/README.md`](../../deploy/k8s/README.md) in one
  step. `--reuse-values` avoids that
  but has its own problem: it carries the old values forward, so a setting new in this version does
  not get its default.
- **`--wait` is safe on an upgrade**, though it is not on the first install. On the first install it
  deadlocks, because the workloads wait for database roles that are only set after `--wait` finishes
  (`deploy/k8s/README.md` has the details). On an upgrade the roles already exist.

### The floor: 1.0.0

**Upgrades are supported from 1.0.0, the first release published as `aber`, to any later release.**
[`releases.md`](../../docs/releases.md#upgrading-between-releases) promises the same in version terms.

**Anything older than 1.0 is reinstalled, and no data is carried across.** That covers 0.1.0 and any
checkout from before 1.0. Each has a different chart name, which is part of every workload's
immutable `spec.selector.matchLabels`, and 0.1.0 also has a different PostgreSQL major version.
1.0's migration chain is two files, `0001` and `0002`, which build a fresh database.

**A release that moves the floor says so** under *Action required before upgrading*, and this
section moves with it. [`releases.md`](../../docs/releases.md#major--1x--200) lists what moves it.

---

## What carries on untouched

### Every gateway and device keeps its address

A gateway's or device's Sparkplug ID is made from its database id when it is created, and nothing can
change it afterwards. `gateways.sparkplug_id` and `devices.sparkplug_id` are **generated columns**:

```sql
sparkplug_id text GENERATED ALWAYS AS
  (('gwy'::text || substr(encode(uuid_send(id), 'hex'::text), 1, 21))) STORED
```

`GENERATED ALWAYS` means Postgres refuses any insert or update that tries to set it. No API, screen
or migration can rewrite it, and the id it is made from never changes either.

**That is why an upgrade needs no reconfiguring.** In many platforms an upgrade changes how
equipment is addressed, so every gateway's topics and every connection to them must be redone. Here a
topic is `spBv1.0/<group>/<TYPE>/<sparkplug_id>[/<device>]`, and an upgrade has nothing to change
the id with. So **a gateway that was publishing before an upgrade is publishing after it, having done
nothing.** It does not re-enrol, re-register or re-announce itself.

**The group in the topic is fixed too.** It comes from `ingestion.sparkplugGroup`, which migration `0131`
stores as a read-only setting on the first boot. If a later install's value differs, `db-init` stops rather
than quietly moving every gateway to new topics. Changing the group on purpose is a written procedure,
in [`supabase/README.md`](../../supabase/README.md#changing-it-deliberately), not a setting.

### The database upgrades itself

The db-init Job (`aber-db-init`) applies **every** file in `supabase/migrations/*.sql`, in
filename order, every time it runs. There is no record of which migrations have run, and no
separate upgrade step:

```sh
for f in /migrations/*.sql; do psql -v ON_ERROR_STOP=1 ... -f "$f"; done
```

So:

- **Upgrading is `helm upgrade`.** There is no schema step to forget, and no moment when the code is
  new and the schema old.
- **Every migration can run again safely** (`ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE`,
  `INSERT ... ON CONFLICT DO NOTHING`), and each says so in its header. A migration that only works the
  first time would break the second boot, not a future upgrade.
- **Filename order is guaranteed on every run**, so a later migration always runs after an earlier
  one. `check-docs-drift.mjs` checks the rules that depend on that.

`supabase/migrations/archive/` is **not** applied. It keeps superseded migrations for reference.

### The historian upgrades itself too

The historian is a separate database with no migration chain. A newer TimescaleDB image brings new
binaries but leaves the database's extension at its old version until someone updates it. So
`timescaledb-maintenance` applies [`timescaledb/extension.sql`](../../timescaledb/extension.sql) first,
on every upgrade, in its own session. It does nothing when there is nothing to update, and **it fails
the step if the two versions still disagree afterwards**, rather than letting the historian run old
definitions on new binaries. You do nothing: it is part of `helm upgrade`.

Before that, the step waits for the historian to restart on the new image, for up to 10 minutes by
default (`initJobs.waitTimeout`). Its log says `Waiting for the historian to offer TimescaleDB`
while it waits. If the time runs out, the step fails and names the version the historian has and
the one the new release needs.

The same step sets the raw readings' chunk interval, worked out from
`timescaledb.retention.expectedRowsPerDay` and the historian's memory limit unless `chunkInterval` is
set. A change applies to chunks created afterwards: the chunk open at the time keeps its interval.

### Gateways are never reached into

**Aber never pushes anything to a Remote gateway.** A gateway's Node-RED accepts no incoming
connections: it connects out to the broker on 8883 and to the forge's SSH, and nothing assumes traffic
the other way. An upgrade never moves the forge's SSH port (`gitea.ssh.external.port`), so each
gateway keeps the clone URL and host key it enrolled with. So an upgrade is something that happens to the server, not to the fleet.

- **A gateway's flow changes only through a pull request** in its own repository in the forge.
  Nothing is deployed until someone approves and merges it. The gateway's `flow-sync` then fetches it,
  within five minutes by default ([`remote-gateways.md`](remote-gateways.md#proposing-a-flow)).
- **A gateway's operating system follows the platform playbook at the tag its `platform.yml` names.**
  An upgrade publishes the new version's playbook, but each gateway stays on its own tag until a pull
  request in its repository moves it. Aber opens that pull request after the upgrade, and an
  Administrator approves it
  ([how](remote-gateways.md#who-may-approve-and-the-change-aber-proposes)). Move one gateway first.

### New capabilities degrade instead of breaking

A gateway on an older bundle keeps working when the server gains a feature it does not know. Gateway
health reporting (archived migration `0035`) is the example:

- A gateway on an **older bundle** sends the heartbeat it always did. Ingestion reads the metrics it
  recognises and ignores the rest, so nothing fails.
- Its `gateways.health_reported_at` stays `NULL`, which means *this bundle does not report health*.
  That is different from *it stopped reporting*, which is an old timestamp, and the two need different
  responses.
- The dashboard shows the health rows only when `health_reported_at` is set, so an older gateway
  shows a shorter panel rather than rows of `--` that would look like faults.

**The pattern for new features:** a new metric is added on the wire without changing the old ones,
its absence has a stated meaning, and the dashboard treats "not reported" as a state, not a zero.

---

## What needs your attention

### Migrations are forward-only

There are no down-migrations. **The images can be rolled back; the database cannot.** Installing
`v1.1.0` after `v1.2.0` runs old code against a newer database. That usually works, because every
migration so far has only added things, but it is not guaranteed. If you might need to roll back,
**take a backup before upgrading**.

### Re-provisioning a gateway needs a new bundle

Setting a Remote gateway up again (on new hardware, or after it was wiped) means issuing a new
install command or bundle from the dashboard and running it on the gateway. That **uses a fresh
setup token**, and it is a manual step for each gateway. What it does **not** cost:

- **The gateway's record survives.** Enrolment updates the existing gateway (`status`,
  `enrolled_at` and `agent_version`) and never creates a new one.
- **Its Sparkplug ID is unchanged**, for the reason above.
- **Its devices are untouched.** Enrolment does not touch devices at all: approved devices stay
  approved and stay tied to the gateway, and nothing goes back into quarantine.
- **Its history survives.** `telemetry`, `audit_trail` and `platform_alerts` all key on identity that
  did not change.

So re-provisioning sets up the gateway's computer again. It does not re-register anything.

### A gateway's bundle version is shown, not acted on

Every Remote gateway reports its bundle version on its heartbeat (archived migration `0035`), so the
**Bundle** row on the Gateways page shows how old each one is. **Nothing acts on it yet.** Aber cannot
say "this gateway's bundle is too old for that feature", so if one gateway shows health and another
does not, compare their bundle versions yourself.

### Turning statement statistics on or off restarts the historian

`databaseMetrics.statementStats` adds `pg_stat_statements` to the historian's
`shared_preload_libraries`. PostgreSQL reads that setting only at start, and `-c` on the command line
is the only way to set it, so switching the flag either way restarts `timescaledb-0`, once, on the
upgrade that changes it.

It is separate from `databaseMetrics.enabled` for that reason: the exporter needs no restart, so you
can have the metrics without restarting the database you are watching. `supabase-db` is not affected
either way, because its image already loads the library.

The historian's image loads `timescaledb` on its own, and `-c` **replaces** that list rather than
adding to it, so the chart names both libraries, `timescaledb` first. Without it, the server
would not know what a hypertable is.

### Turning the historian's physical backup on or off restarts it

`timescaledb.physicalBackup.enabled` sets `archive_mode`, which PostgreSQL also reads only at start,
so switching it either way restarts `timescaledb-0` once. Turning it on also takes the historian out
of the nightly logical dump; turning it off puts it back and leaves the backup repository where it is.
See `deploy/k8s/README.md`, *Backing up the historian*.

### A renamed metric leaves its history under the old name

`metric_catalog` registers every metric name with its standard and identifier. If a future version
**renamed** a metric, its history would stay under the old name: the historian stores what was
observed, and nothing rewrites past rows. Sending a name that is not registered creates a separate,
orphaned series rather than an error.

This has not happened, and the vocabularies are generated from published standards to make it
unlikely. It is listed because it is the one change that would need a data migration, not just a
schema one.

### From 1.0.0, the demo accounts stay until you remove them

1.0.0 created the four demo accounts (`admin@aber.local` and three others, password `aber123`) on
every install and upgrade. From 1.0.1 they are created only where `supabaseAuth.demoAccounts` is on,
which only `values-dev.yaml` sets, and a site names its own first administrator instead
(`supabaseAuth.firstAdministrator`, migration `0163`). The upgrade deletes nothing, so the demo
accounts still work afterwards.

1. **Before upgrading**, set the first administrator. `npm run setup -- --admin-email=` writes both
   values into a fresh file; copy the two into your own values.
2. **After upgrading**, sign in as that account and remove the four demo accounts' access: on
   **Access Control**, **People**, select **Remove Access** on each. Their sign-in is blocked and
   the accounts stay, so the Audit Trail still names them.

### Values from `npm run setup` before 1.0.2 lack the i3X broker password

`npm run setup` in 1.0.0 and 1.0.1 left `secrets.mqttI3xPassword` empty. The broker's init
container refuses to start without it, so on a site installed from such a file `mosquitto` stays in
`Init:Error`, and every workload that waits on the broker never starts. From 1.0.2 the chart
refuses to render without it: `helm upgrade` stops before changing anything, and names the key.

**Before upgrading**, add it to the values file, as a new random value (`openssl rand -hex 24` makes
one):

```yaml
secrets:
  mqttI3xPassword: "<new random value>"
```

The upgrade then starts the broker, and the workloads waiting on it follow. A site using
`secrets.existingSecret` keeps `MQTT_I3X_PASSWORD` in that Secret, as before.

### From 1.0.2 or earlier, the two databases' StatefulSets are replaced once

1.0.0 to 1.0.2 labelled the volume claim templates of `supabase-db` and `timescaledb` with the
chart's version. Kubernetes never lets a StatefulSet's claim templates change, so Helm alone cannot
upgrade from those releases. Later releases label them with values that never change, and carry an
older site across by themselves:

- **A pre-upgrade hook runs first.** The Job `aber-claim-templates` checks each of the two
  StatefulSets. Where the claim-template labels differ from the new release's, it deletes the
  StatefulSet with `propagationPolicy: Orphan` and waits until it is gone.
- **The pods and the data stay.** An orphaning delete removes only the StatefulSet object. The
  database pod keeps running and its volume claim (`data-supabase-db-0`, `data-timescaledb-0`) is
  untouched.
- **Helm then creates the StatefulSet again.** It adopts the running pod and its claim, and restarts
  the pod on the new image, as any upgrade does.
- **After this upgrade the hook does nothing.** The labels match, so it leaves both StatefulSets alone.
- **Its permissions are narrow:** `get` and `delete` on those two StatefulSets, by name. Its
  ServiceAccount, Role and Job are deleted once it succeeds. A failure stops the upgrade before Helm
  changes anything, and leaves the Job for `kubectl -n aber logs job/aber-claim-templates`.

**If you upgrade with `--no-hooks`,** or an upgrade from 1.0.2 or earlier has already failed with
`StatefulSet.apps "supabase-db" is invalid: spec: Forbidden: updates to statefulset spec for fields
other than ...`, do by hand what the hook does, then run the same `helm upgrade` again:

```bash
kubectl -n aber delete statefulset supabase-db timescaledb --cascade=orphan
```

A failed upgrade has already moved the other workloads to the new images, without running the
migrations. The second `helm upgrade` runs them. **Rolling back to 1.0.2 or earlier** meets the same
refusal in the other direction, and the same command clears it.

### Installs from 1.0.1 or earlier keep their 47 metrics

Up to 1.0.1, every install started with 47 metrics in the Metric catalog. Later versions start a new
install with an empty catalog, and load example metrics only where `dbInit.exampleMetrics` is on,
which only `values-dev.yaml` sets.

The upgrade deletes nothing, because devices may already publish under those names. To retire one
you do not use, open it on the **Metrics** page and choose **Deprecate**.

### From 1.1.0, the cold archive's endpoint is listed under NetworkPolicies

Up to 1.0.2, `networkPolicy.enabled` gave the `cold-archive` CronJob no route at all, so every export
failed at connect time (#755). From 1.1.0 the chart routes it to the historian and to PostgREST. Its
S3 endpoint is outside the cluster and is a Cold Storage page setting, so the chart cannot derive
it. **Before upgrading**, list it in `coldArchive.offsiteEgress`, which applies to the archive pod
alone:

```yaml
coldArchive:
  offsiteEgress:
    - to: [{ ipBlock: { cidr: 203.0.113.10/32 } }]
      ports: [{ protocol: TCP, port: 443 }]
```

A site without NetworkPolicies, or without `coldArchive.enabled`, has nothing to do.

### From 1.1.0, writing `devices.schema_id` is deprecated

From 1.1.0 the Devices page attaches a device's schemas as `device_submodels` rows, through
`rpc/set_device_schemas`, which makes them exactly the list it is given and clears
`devices.schema_id`. Every reader, from ingestion's conformance check to the AAS export, sees the
union of the rows and the column.

The upgrade changes no device: a schema set in the column stays attached. An API client that writes
the column keeps working, and should move to `rpc/set_device_schemas`. The column is removed in
1.3.0: see [*`devices.schema_id` is removed*](#from-130-devicesschema_id-is-removed).

### From 1.2.0, a proxy in front of Traefik is counted in `trustedProxyHops`

From 1.2.0, the gateway limits password sign-ins per client address, and works out the address
itself. It reads `X-Forwarded-For` from the right, past `supabaseEnvoy.trustedProxyHops` proxies:
1 by default, for Traefik.

**Before upgrading**, a site with a proxy of its own in front of Traefik sets `trustedProxyHops: 2`.
That is a proxy named in Traefik's `forwardedHeaders.trustedIPs`
([`help/site/running-the-server.md`](running-the-server.md#first-traefik-keeps-each-clients-address)).
Without it, every client is the proxy's address, and the whole site shares ten sign-ins a minute.
A site with no such proxy has nothing to do.

### From 1.2.0, a site where Traefik loses the client's address raises `perClientPerMinute`

The same limit, ten password sign-ins a minute from each client address, also binds GoTrue's own
limits to that address. Where Traefik cannot keep each client's address, every client arrives as
one, and the whole site shares those ten. That is a k3s cluster whose Traefik Service is not on
`externalTrafficPolicy: Local`
([`help/site/running-the-server.md`](running-the-server.md#first-traefik-keeps-each-clients-address)), and a
site that set `supabaseAuth.rateLimitHeader: ""` because the address cannot be kept.

**Before upgrading**, apply that step. Where the address still cannot be kept, set
`supabaseEnvoy.signInRateLimit.perClientPerMinute` to the same value as `totalPerMinute` (120 by
default). On k3s this prints `Local` where there is nothing to do:

```bash
kubectl -n kube-system get svc traefik -o jsonpath='{.spec.externalTrafficPolicy}'
```

### From 1.2.0, an `https` site tells browsers to use only HTTPS

With `global.scheme: https`, the dashboard, the API, Grafana, Studio and the forge send
`Strict-Transport-Security: max-age=31536000`. A browser that has seen it refuses plain HTTP to that
host for a year, and turns a certificate warning there into an error nobody can click past.

**Before upgrading**, make sure the devices people use trust the site's root certificate
([`help/site/running-the-server.md`](running-the-server.md#3-distribute-the-root-certificate)). From then on,
install a new root on them before you replace the CA, and do not move the site back to `http`. The
header follows `global.scheme` and has no key of its own. A site on `http` has nothing to do.

### From 1.2.0, an OPC UA semantic id is the ExpandedNodeId OPC UA publishes

Up to 1.1.x, an OPC UA vocabulary id was the companion specification's namespace URI followed by the
data point's name, for example `http://opcfoundation.org/UA/Machinery/Manufacturer`. The OPC
Foundation never issued those. From 1.2.0 each is the ExpandedNodeId the specification's NodeSet
publishes, for example `nsu=http://opcfoundation.org/UA/Machinery/;i=6002`, with the Reference Type
`ExpandedNodeId` (#458).

The upgrade moves every catalog metric and schema whose semantic id is **exactly** a former id, so
nothing on the platform needs an edit. What it cannot reach:

- **An AAS shell exported to another system** keeps the old ids until you export it again. A
  consumer matching concepts by semantic id treats the two as different concepts until then.
- **An id copied by hand** into a flow, a query or a document. The Vocabulary page shows each data
  point's new id, and the 1.2.0 release notes list every former id beside it.
- **An id typed in another form** (a trailing `/`, other case) is not moved. Open the metric on the
  Metrics page, choose **Edit**, and pick the concept again with **Search vocabularies**.

Machinery `OperationalTime` is gone from the vocabulary, because no Machinery NodeSet declares it.
A metric carrying its former id keeps it. Two suggested units change for new metrics only: Machinery
`PowerOnDuration` is counted in milliseconds, and Robotics `TotalPowerOnTime` is a `String`.

### From 1.2.0, the five example BMS metrics carry QUDT quantity kinds

`BMS/ZONE_TEMPERATURE`, `BMS/ZONE_HUMIDITY`, `BMS/CO2_CONCENTRATION`, `BMS/STATIC_PRESSURE` and
`BMS/SUPPLY_AIR_FLOW` carried ASHRAE 223P sensor classes as semantic ids, which tell an AAS consumer
that a reading is a sensor. From 1.2.0 they carry the QUDT quantity kind of what they report, such as
`http://qudt.org/vocab/quantitykind/Temperature` (#461).

Every install first made with 1.0.0 or 1.0.1 has these rows, and a later one has them only where
`dbInit.exampleMetrics` was on. The upgrade moves each row whose id is still the one the seed gave
it, and keeps an id you changed. A system that matched the old ids in an exported shell should
match the new ones. In i3X these five types move from the 223P namespace to the local one. The
dashboard no longer offers a 223P class as a semantic id.

### From 1.2.0, the platform database runs Aber's own image

The `supabase-db` server now runs `supabaseDb.serverImage`, `ghcr.io/harri-llewelyn/aber/supabase-db`
at the chart's version. It is the pinned `supabase/postgres` with pgBackRest and `tini` added, as the
historian runs `aber/timescaledb` (#443). `supabaseDb.image` stays the client image the chart's Jobs
use.

- **A site that moved `supabaseDb.image.tag`** to run another server build must now build that image
  itself and set `supabaseDb.serverImage`.
- **A cluster that cannot reach GHCR, or an arm64 one,** builds and imports one more image
  ([`deploy/k8s/README.md`](../../deploy/k8s/README.md), *Images you must build*).
- **The upgrade restarts `supabase-db`**, and `timescaledb` too where `databaseMetrics` is on.
  `wal_compression` becomes `lz4` on every install (`supabaseDb.walCompression`).

Point-in-time recovery for the platform database (`supabaseDb.physicalBackup`) is off by default.
Turning it on restarts `supabase-db`. It writes to the historian's repository under a stanza of its
own. Under `networkPolicy.enabled`, an S3 endpoint needs a `networkPolicy.extraEgress` rule for the
`supabase-db` pod.

### From 1.2.0, every container drops the capabilities it does not need

Every pod runs under `seccompProfile: RuntimeDefault`. Every container refuses privilege escalation,
drops every Linux capability, and gets back only what its process needs (#419, phase one of three;
[`deploy/k8s/README.md`](../../deploy/k8s/README.md), *Security contexts*). The upgrade rolls every
workload once.

- **A sidecar injected by an admission webhook** (a service mesh, a secrets agent) now runs under the
  pod's seccomp profile. One that needs a syscall the runtime's default profile blocks fails after the
  upgrade. Give it its own `seccompProfile` in the injector's template.
- **`kubectl exec` has the container's capabilities only.** `ping`, a `chown` of another user's file
  or a `kill` of another user's process now fail with `Operation not permitted`. Use `kubectl debug`.
- **A namespace enforcing Pod Security *baseline*** now admits every Aber pod except Alloy, whose
  read-only `hostPath` mounts of the node's `/`, `/proc` and `/sys` baseline refuses.

### From 1.2.0, an appliance buffers through outages once it runs the new flow

An appliance now keeps its readings on disk while it cannot deliver them, and replays them afterwards,
as a Sparkplug edge node configured with the primary host (#308,
[`remote-gateways.md`](remote-gateways.md#when-the-platform-cannot-be-reached)). An appliance
already enrolled runs the flow in its own forge repository, so nothing changes on it until:

- **its flow is updated**, through an approved pull request that takes the new sample flow
  (`forge/gateway-platform/appliance/flows.template.json`), merged with any site changes; or it is
  re-enrolled from a new bundle; **and**
- **it knows the primary host id.** A new bundle writes `GATEWAY_PRIMARY_HOST_ID` into
  `/data/gateway.env`. An older appliance has none and buffers only while the broker is unreachable,
  so a restart of ingestion still loses its readings
  ([`remote-gateways.md`](remote-gateways.md#the-third-value-the-primary-host-id) says how to add it).

**An appliance's messages are now Sparkplug B protobuf, not JSON.** Ingestion reads both. A site tool
that subscribes to an appliance's topics and parses JSON must decode protobuf instead.

A third-party gateway keeps its readings through an ingestion restart only if it buffers on STATE.
Configure it with the site's primary host id (`ingestion.primaryHostId`) and turn on its store and
forward if it has one ([`ingestion/README.md`](../../ingestion/README.md#loss-model)).

### The upgrade to 1.2.0 restarts the broker once

The broker now queues up to 20,000 messages for a connected client that falls behind
(`max_queued_messages`; Mosquitto's default is 1,000). After a restart of ingestion, every edge node
births at once, and the default queue shed that rebirth: a restart lost 1.1 % of readings at
500 msg/s and 3.9 % at 1,000 (#399, #791). The new line restarts the broker on this upgrade. An
appliance running the new flow buffers through that restart; other clients reconnect.

### From 1.3.0, `devices.schema_id` is removed

1.1.0 deprecated writing the column (above). From 1.3.0 a device's schemas are its
`device_submodels` rows and nothing else (#767).

- **What the upgrade does.** Migration `0175` gives every device whose `devices.schema_id` names a
  schema a `device_submodels` row for it, unless the device already has one, then drops the column.
  No device loses a schema, an archived one included. Each moved row is in the Audit Trail as a
  `device_submodels` INSERT under its device. There is nothing to run.
- **An API client that still writes or reads the column gets HTTP 400.** Move it before upgrading:
  - to set a device's schemas, `POST /rest/v1/rpc/set_device_schemas` with
    `{"p_device_id": "<device uuid>", "p_schema_ids": ["<schema uuid>", ...]}`, which makes them
    exactly that list, as the Devices page does;
  - or write `device_submodels` rows (`POST /rest/v1/device_submodels` with `device_id` and
    `schema_id`; `DELETE` one to detach);
  - to read them, select `schema_id` from `/rest/v1/device_schemas?device_id=eq.<uuid>`.
- **What stays the same.** `device_schemas` keeps its four columns; `source` is now always
  `device_submodels`. `publish_schema_version()` still answers `schema_ids_rebound`, now always 0.
  The dashboard, ingestion, i3X, the AAS export and the Directory already read `device_schemas`.

### From 1.3.0, Node-RED, i3X and the API documentation send HSTS too

On a site with `global.scheme: https`, `nodered.<domain>`, `i3x.<domain>` and `docs.<domain>` now
send `Strict-Transport-Security: max-age=31536000`, as the dashboard, the API, Studio, the forge and
Grafana have since 1.2.0 (#778). A browser that has seen it refuses plain HTTP to that host, and
turns a certificate warning there into an error nobody can click past.

Check that the devices people open Node-RED, i3X or the API documentation from trust the site's root
certificate ([`help/site/running-the-server.md`](running-the-server.md), *TLS → 3. Distribute the root
certificate*). A site that did this for 1.2.0 has nothing more to do, and a site on `http` has
nothing to do. Node-RED's generated `settings.js` is rewritten once on the new image's first boot;
the previous file is kept as `settings.js.bak`.

### From 1.3.0, the images run as non-root users

Every image this repository builds but `supabase-db` now ends with a non-root `USER`, and the chart
runs it as that uid with `runAsNonRoot: true` (#419, phase two of three;
[`deploy/k8s/README.md`](../../deploy/k8s/README.md), *Users*). Volumes 1.2.0 wrote as root stay
usable. Check three things first:

- **No image of this repository pinned to an earlier tag.** A 1.2.0 frontend or swagger-ui image
  started as uid 101 exits at once with `open() "/run/nginx.pid" failed (13: Permission denied)`.
  Leave each `image.tag` empty (the chart's version), or move every one to 1.3.0.
- **A storage class that neither applies `fsGroup` nor creates a new volume world-writable** (some
  NFS and CSI drivers; k3s's `local-path` is not one). A NEW volume on it is writable by root alone,
  so on a fresh install the broker's `assemble-config` stops with `EACCES` and the historian's initdb
  with `Permission denied`. Use a class that applies `fsGroup`, or give the volume's root to the uid
  in the runbook's *Users* table first. The backup service also needs `fsGroup` applied to prune
  backups an earlier root run wrote.
- **A security policy that pins uids** (OpenShift's `restricted-v2`, a Kyverno or Gatekeeper rule).
  The chart states 10001, 101, 1883, 1000, 70, 100, 472 and 65534. Allow them for the namespace, or
  override the chart's `podSecurityContext` values.

`supabase-db` still starts as root, on purpose: its data directory is the volume's own root. The
backup service runs as root only when it archives the forge or the broker. `kubectl exec` now lands
as each container's uid; debug as root with `kubectl debug -it <pod> --profile=sysadmin`.

### From 1.3.0, the node needs room for every container's log

The kubelet uses one inotify instance for every container log it follows, and the log collector
follows them all: about 140 on one node, past the kernel's default of 128 per user, which stock
Ubuntu keeps. Out of instances, the kubelet answers with `failed to create fsnotify watcher: too many
open files` inside the log stream, and log lines are lost (#831).

The installer now raises the limits before k3s, so **upgrading by running the installer again does
this for you**. Upgrading with `helm upgrade` by hand, run step 2's two commands on the node once:

```bash
printf 'fs.inotify.max_user_instances = 1280\nfs.inotify.max_user_watches = 655360\n' \
  | sudo tee /etc/sysctl.d/60-aber-inotify.conf
sudo sysctl --system
```

A node that already allows more (`cat /proc/sys/fs/inotify/max_user_instances`) needs nothing.

### From 1.3.0, each gateway writes one Audit Trail row for the group it publishes under

`gateways.observed_sparkplug_group` (migration `0174`) is the group a gateway last published under,
and the Gateways page warns when it differs from the gateway's own (#780). It is NULL after the
upgrade until each gateway's next node-level message. Ingestion writes it only when it changes, and
each change is one `UPDATE` row attributed to ingestion. Expect one per gateway shortly after the
upgrade. The Edit Gateway dialog can now change a gateway's Sparkplug group (#810).

### The upgrade to 1.3.0 rolls every workload and restarts Grafana once

Every workload rolls once, for the new security contexts. Grafana restarts once more, because its
datasource file changed. The historian's maintenance Job creates the job that brings a late replay
into the rollups (#788). A replay more than a day late that arrives in the minutes before that Job
runs is stored, but missing from the rollups until refreshed by hand
([`remote-gateways.md`](remote-gateways.md#late-data-after-an-outage)).

### From 1.4.0, no Job prints a secret: rotate the historian's passwords

Up to 1.3.x, two Jobs printed secrets into their logs on every install and upgrade (#887). The
historian's maintenance Job printed `secrets.biReaderPassword`, `secrets.ingestWriterPassword` and
`secrets.fdwReaderPassword`. db-init printed the first again, and seven more secrets. The log
collector ships every pod's log to Loki, which keeps it for 30 days. So anyone with Grafana's Explore
on Loki, or `kubectl logs` on those pods, could read them. 1.4.0 prints none of them. The values
already in Loki stay there until they age out.

**After the upgrade, rotate the three historian passwords.** Do it on 1.4.0, not before: a 1.3.x
hook would print the new values too.

1. Make three new values, as `npm run setup` does (`openssl rand -hex 24` each).
2. Put them where the site keeps its secrets: `secrets.biReaderPassword`,
   `secrets.ingestWriterPassword` and `secrets.fdwReaderPassword` in the values file, or
   `BI_READER_PASSWORD`, `INGEST_WRITER_PASSWORD` and `FDW_READER_PASSWORD` in the external Secret
   (`secrets.existingSecret`).
3. Run `helm upgrade` as usual, at a quiet moment. Its hooks give the roles the new passwords. Until
   db-init has run, a dashboard query that reads telemetry through the link between the databases
   fails to sign in.
4. Restart the two workloads that read a password only when they start:

   ```bash
   kubectl -n aber rollout restart deployment/ingestion   # ingest_writer
   kubectl -n aber rollout restart deployment/grafana     # both datasources' reader password
   ```

   Until ingestion restarts, any reconnect uses the old password and is refused, and telemetry stops
   reaching the historian.
5. Give every BI tool that signs in as `powerbi_reader`, such as Power BI, the new `biReaderPassword`.

**Rotating the other seven is recommended**, the same way: a new value, `helm upgrade`, then a
restart of what reads it.

| Value | Restart after `helm upgrade` |
| :--- | :--- |
| `secrets.grafanaOAuthClientSecret` | `deployment/grafana` |
| `secrets.studioOAuthClientSecret`, `secrets.giteaOAuthClientSecret` | `deployment/supabase-envoy` |
| `secrets.noderedOAuthClientSecret`, `secrets.noderedWebhookJwtSecret` | `deployment/node-red` |
| `secrets.gatewayRevokeSecret`, `secrets.forgeSweepSecret` | `deployment/supabase-functions` |

### From 1.4.0, the broker runs Mosquitto 2.1 and refuses a message over 16 MiB

The broker moves from Mosquitto 2.0.22 to 2.1.2 (#830). Every gateway account now holds one role,
`gateway`, whose rules confine each gateway to the edge node its username names. The broker restarts
once on the upgrade, and its boot removes the per-gateway roles 1.3.x generated. Gateways reconnect
with the same username and password.

- **A message over 16 MiB is refused.** The broker disconnects the client that sent it, and logs
  `disconnected: oversize packet`. A gateway that resends the message on every connect, as it
  resends a birth, never births. Up to 1.3.x the broker accepted 256 MiB, more than its own 256 Mi
  memory limit. If a gateway sends larger messages, such as the birth of a very large device, set
  `mosquitto.maxPacketSize` to the size it needs. Raise `mosquitto.resources.limits.memory` to
  several times that too, because the broker holds each message whole. To find such a gateway after
  upgrading:

  ```bash
  kubectl -n aber logs deploy/mosquitto -c mosquitto | grep 'oversize packet'
  ```

- **A rollback to 1.3.x needs the copy of the broker's document that 1.4.0 keeps.** The first time an
  account changes after the upgrade (issued, re-issued, revoked or re-enabled), 2.1 rewrites every
  stored password in a form 2.0.22 cannot read. Rolled back without the copy, the broker refuses
  every gateway. The first 1.4.0 boot keeps the document as
  `/mosquitto/data/dynamic-security.json.pre-2.1`, before anything rewrites it. To roll back, run
  `helm rollback`, then put the copy back before anyone issues or revokes an account:

  ```bash
  kubectl -n aber exec deploy/mosquitto -c mosquitto -- \
    cp /mosquitto/data/dynamic-security.json.pre-2.1 /mosquitto/data/dynamic-security.json
  kubectl -n aber rollout restart deploy/mosquitto
  ```

  Then issue again every gateway issued or re-issued after the upgrade: the copy predates it. A
  rollback with no account changed on 1.4.0 needs none of this.

### From 1.4.0, the forge's machine account is a bot with a scoped token

The platform's forge account, `aber_platform`, becomes a Gitea bot (#669). The upgrade converts it
in place, and its stored password stops working at once. Its repositories, teams and history are
unchanged. The forge then mints a token with four scopes into the `aber-forge-token` Secret, which
the edge functions read ([`forge/README.md`](../../forge/README.md#the-machine-accounts-token)).

Most sites have nothing to do. Check three things first:

- **The forge integration kept off by leaving `secrets.giteaMachinePassword` empty.** 1.4.0 creates
  the account and its token anyway, so enrolment starts creating a repository for each gateway. Set
  `gitea.machineUser: ""` before upgrading: that is now the switch.
- **`aber_platform` made a Gitea site administrator by hand.** A bot cannot be one, so the forge's
  init container stops and the forge does not start. Take the administrator flag away first, in the
  forge's *Site Administration*.
- **The chart applied with `helm template` or a GitOps tool.** Every apply writes the token Secret
  empty, because the render cannot see the cluster, and the edge functions then skip the forge.
  Leave `aber-forge-token` out of what the tool manages, or restart the forge after each apply
  (`kubectl -n aber rollout restart deploy/gitea`).

For a minute or two after the upgrade, the edge functions can start before the forge has minted the
token. An appliance that enrols then gets no repository: enrol it again. The forge sweep answers 503
and runs again within fifteen minutes. This ends without a restart. If it does not,
`kubectl -n aber logs deploy/gitea -c gitea-token` says why.

`secrets.giteaMachinePassword` is deprecated, and nothing reads it. Remove it from the values file,
and `GITEA_MACHINE_PASSWORD` from an external Secret. 2.0 removes the key (#848).

**Rolling back to 1.3.x is not supported:** 1.3.x signs in with the password, which a bot refuses.
If you roll back anyway, make the account a person again and give it back its password:

```bash
kubectl -n aber exec deploy/gitea -c gitea -- su-exec git gitea admin user change-type \
  --username aber_platform --user-type User
kubectl -n aber exec deploy/gitea -c gitea -- su-exec git gitea admin user change-password \
  --username aber_platform --password '<secrets.giteaMachinePassword>' --must-change-password=false
```

### From 1.4.0, the edge functions reach the forge only through the gateway

The edge functions now call the forge's API on a fourth gateway listener, `supabase-envoy` port
8003, instead of `gitea` port 3000 (#844). That listener serves the API alone, and removes the header
Gitea signs people in by. Port 3000 admits the gateway and nothing else. The chart's own
NetworkPolicies already allow the new path.

A site with NetworkPolicies of its own beyond the chart's (`networkPolicy.extraEgress`, or policies
managed outside the chart) must admit `supabase-functions` to `supabase-envoy` on 8003. Otherwise
enrolment creates no repositories, and the forge sweep fails.

### From 1.4.0, three scripts ship in their images, not in the chart

The broker's boot reconcile, the credential service and the backup service now run from scripts in
the `gateway-credential` and `backup-service` images, under `/opt/aber/` (#882). The chart no longer
renders the `aber-mosquitto-scripts` and `aber-backup-service-scripts` ConfigMaps, so the release
stays within the size Helm can store. Most sites have nothing to do. Check three things first:

- **A pinned `gatewayCredential.image.tag` or `backupService.image.tag`.** An image from before 1.4.0
  has no scripts. With an older credential image, the broker's `assemble-config` fails with
  `Cannot find module '/opt/aber/mosquitto-dynsec-init.mjs'`, and no gateway can connect. With an
  older backup image, the backup service crash-loops and no backup runs. Remove the pin, or set it to
  1.4.0 or later.
- **A hand edit to either ConfigMap.** The upgrade deletes both, and the edit goes with them. To keep
  a local change, build your own image from `gateway-credential/Dockerfile` or
  `backup-service/Dockerfile`, and set that image's `repository` and `tag`.
- **Aber's images built on site** (an arm64 or air-gapped site, following
  [*Images you must build*](../../deploy/k8s/README.md#images-you-must-build)). Build these two from the
  repository root, as that section now does:

  ```bash
  docker build -f gateway-credential/Dockerfile -t $NS/gateway-credential:$V .
  docker build -f backup-service/Dockerfile     -t $NS/backup-service:$V .
  ```

  The old commands fail with `"/scripts/...": not found`.

A `helm rollback` to 1.3.x brings back the two ConfigMaps and the 1.3.x images together.

### From 1.4.0, the dashboard enforces a Content-Security-Policy

Browsers now refuse anything a dashboard page loads or connects to that the dashboard's policy does
not name (#679). The chart builds the policy from the addresses it already gives the dashboard: the
API (`publicUrls.supabase`), and the Studio and forge doors (`publicUrls.studio`,
`publicUrls.gitea`). A standard install has nothing to set
([`help/site/running-the-server.md`](running-the-server.md#what-a-browser-may-load-the-content-security-policy)).

**If part of a page stays empty after the upgrade**, such as a table, live updates, an area plan or a
3D model, open the browser's console (F12). A refusal there names the Content Security Policy.
Signing out that leaves Studio signed in is the same fault. Switch the policy to report-only. The
dashboard then loads everything again, and the console lists each refusal:

```bash
helm upgrade ... --set frontend.contentSecurityPolicy.mode=report-only
```

The usual cause is a browser reaching the API at an address the chart does not know, such as a
reverse proxy with its own hostname. Set `publicUrls.supabase` to that address, then set the mode
back to `enforce`.

A pinned `frontend.image.tag` may show the 3D viewer unstyled: the policy admits the viewer's
stylesheet by a hash, which belongs to this release's image. Use the release's image, or report-only
while you move to it. Grafana and the Node-RED editor now send report-only policies, which refuse
nothing.

### From 1.4.0, the gateway, Storage, postgres-meta and Studio run as non-root users

Their images name no user, so 1.3.x started these four pods as root. 1.4.0 runs each as the user its
image carries, with `runAsNonRoot: true` (#812; [`deploy/k8s/README.md`](../../deploy/k8s/README.md#users)):
`supabase-envoy` as 101, and `supabase-storage`, `supabase-meta` and `supabase-studio` as 1000. A
security policy that pins uids must now allow 101 for Envoy too.

**With `backup.includeStorage` on (and `backup.enabled`), Storage is unchanged.** The backup service
mounts the storage volume, and while it does the kubelet cannot make the volume writable for another
user. So Storage keeps 1.3.x's pod context and runs as root. There is nothing to do.

**Without it, Storage runs as 1000, and keeps using the objects 1.3.x stored as root.** At each start
the kubelet makes them writable by group 1000 (`fsGroupChangePolicy: Always`), at about a second per
20,000 objects. Check two things:

- **A volume type that ignores `fsGroup`:** NFS, or a `hostPath` volume that k3s's `local-path` made
  before April 2024 (k3s 1.29.4). Uploads and deletes beside the old objects then fail with
  `EACCES`. Before the upgrade, give the volume's files to uid 1000 once, as root
  (`chown -R 1000:1000` on the volume's directory on the node). After it, this should print nothing:

  ```bash
  kubectl -n aber exec deploy/supabase-storage -- \
    find /var/lib/storage -type d ! -user 1000 ! -perm -g+w | head
  ```

- **Turning `backup.includeStorage` off, now or later.** The old backup-service pod can still hold the
  volume when the new storage pod starts, and the kubelet then skips its walk. Storage logs `EACCES`,
  and the `find` above prints directories. Once the backup service has rolled, restart Storage:

  ```bash
  kubectl -n aber rollout status deploy/backup-service
  kubectl -n aber rollout restart deploy/supabase-storage
  ```

`helm upgrade --reuse-values` keeps 1.3.x's `supabaseStorage.podSecurityContext`, so Storage stays
root under it. Pass your values files instead, as [*The command*](#the-command) says.

### From 1.4.0, every container but the forge's has a read-only root filesystem

Every container the chart runs, except the forge's `gitea` and `gitea-init`, now sets
`readOnlyRootFilesystem: true` (#419, phase three of three). Each writes only its volumes and the
`emptyDir` volumes [`deploy/k8s/README.md`](../../deploy/k8s/README.md#security-contexts) lists. No
values key changes, and no data moves. A process that writes anywhere else fails with `Read-only file
system`, often at its first request. Check four things:

- **An image of your own in place of one the chart names.** It must write only where the stock
  image does, and so must a different tag of GoTrue, PostgREST, postgres-meta, storage-api,
  Realtime, Envoy or Studio. A replaced edge runtime (`supabaseFunctions.image`) must ship its module
  cache at `/home/deno/deno-dir`, with `/bin/sh` and `cp`. A replaced dashboard keeps nginx's pid in
  `/tmp`, its temporary files in `/var/cache/nginx` and its rendered config in `/etc/nginx/conf.d`.
  A replaced database server may write `/var/run/postgresql` and nothing outside its volume.
- **A Node-RED flow that writes files.** A file or exec node that writes outside `/data` and `/tmp`
  now fails with `EROFS: read-only file system`. A relative path writes under `/usr/src/node-red`,
  which is read-only. Give such a node an absolute path under `/data` (kept) or `/tmp` (lost at a
  restart).
- **`ingestion.healthFile` outside `/tmp`.** Keep it under `/tmp`. Anywhere else the heartbeat write
  fails, and the pod restarts every few minutes.
- **A file written through `kubectl exec`.** A command that streams, such as `pg_dump` or `psql -c`,
  works as before. One that writes a file outside a volume fails: use `/tmp` where the container has
  one. A cold archive query's `--csv` goes to `/tmp` in the ingestion pod, and `kubectl cp` copies it
  out ([`supabase/README.md`](../../supabase/README.md#cold-telemetry-archival-archived-migration-0068)).

The new `emptyDir` volumes use the node's disk, and count towards each pod's ephemeral storage. Each
one for a small, known writer has a size limit, and crossing it evicts the pod. The edge runtime and
Swagger UI start with a new init container, which copies files their image ships into a writable
volume.

### From 1.4.0, the cold archive's secret key comes only from the Cold Storage page

`secrets.archiveS3SecretAccessKey` is deprecated, and nothing reads it (#862). Setting it has not
configured the cold archive since 1.0.0: an archive that exports today already has its key from the
page. The upgrade changes nothing that runs.

If you set the value and archiving is on:

1. Open **Cold Storage** as an Administrator.
2. If the destination button reads **Complete the destination** and names the secret access key,
   choose it and enter the key there.

Then delete `archiveS3SecretAccessKey` from the values file, and `ARCHIVE_S3_SECRET_ACCESS_KEY` from
an external Secret. The release's own Secret may keep its old copy of the key; nothing reads it. 2.0
removes the key from the chart (#902).

A stored key now reads *Stored in the vault* on the Cold Storage page, and in the Backups page's
off-site destination. **Replace Key** asks before it overwrites one (#353).

### From 1.4.0, a site can turn on a check for a newer release

`releaseCheck.enabled: true` adds a daily CronJob that asks `api.github.com` for the latest release
(#434). The account menu then says when a newer Aber exists. It is off by default, and nothing leaves
the site until a site turns it on.

The CronJob calls with a key of its own, `secrets.releaseCheckKey`, for the machine identity
`Service_ReleaseCheck`. The chart refuses to render the check without it. `npm run setup` makes one
for a new site. A site set up before 1.4.0 makes it from its own signing secret, on a machine whose
kube context reaches the release:

```bash
npm run keys:rotate -- --apply
```

That re-signs the ingestion and playback keys as any rotation does, and signs the new key. It stores
the three in the release Secret and in `deploy/helm/aber/values-local.yaml` (or the file
`--values=<file>` names), then restarts ingestion and playback. The old keys keep working until they
expire. Then set `releaseCheck.enabled: true` and run `helm upgrade` with the same values file. With
`secrets.existingSecret`, run `npm run keys:rotate` without `--apply`, and add the
`SUPABASE_RELEASE_CHECK_KEY` it prints to your secret store.

Under `networkPolicy.enabled`, list GitHub's addresses (the "api" ranges at
`https://api.github.com/meta`) in `releaseCheck.githubEgress`, or a proxy in `releaseCheck.proxy`.
Without them every check fails, and the menu shows nothing.

### From 1.4.0, the CronJobs wait for the services they connect to

Each run of the cold archive, the release check and the nightly backup CronJob now starts with
`wait-for-*` init containers, as the hook Jobs already did (#896). Under NetworkPolicies a new pod's
first connections are refused for about a second, so the cold archive could fail a night's run with
`Connection refused`. There is nothing to set.

- The pods show `Init:0/2` (or `Init:0/1`) for a second or two before they run.
  `kubectl -n aber logs job/<name> -c wait-for-gateway` (or `-c wait-for-timescaledb`,
  `-c wait-for-supabase-db`) shows what each waited for.
- A run whose service is down now waits up to `initJobs.waitTimeout` (600 s), then fails, naming
  the service. Before, the cold archive read an unreachable gateway as archiving turned off, and
  exited successfully having exported nothing.

### The upgrade to 1.4.0 rolls every workload once

Every workload rolls once, for the read-only root filesystems. Beyond that:

- **The broker** restarts on Mosquitto 2.1.2, and gateways reconnect.
- **The forge** converts its account and starts its audit log, kept for 365 days
  (`gitea.audit.retentionDays`). Nothing before the upgrade is in it. A forge restored from a backup
  before the upgrade is mended by this restart:
  `kubectl -n aber logs deploy/gitea -c gitea-init | grep 'belonged to another user'` shows it.
- **i3X** restarts, so its open subscriptions are lost, and clients create new ones. The chart refuses
  an `i3xService.maxQueuedMiB` at or above `i3xService.resources.limits.memory`. A site that set that
  limit to 128Mi or less lowers `maxQueuedMiB` below it first.
- **Alloy's memory limit** rises from 768Mi to 1Gi on every site; its request is unchanged, so the
  node's minimum size is too. `helm upgrade --reuse-values` keeps 768Mi.
- **Node-RED** rewrites its generated `settings.js` once, keeping the previous file as
  `settings.js.bak`.

### From 1.5.0, Grafana runs only the datasource plugins Aber provisions

Up to 1.4.x, Grafana started a process for each of the thirteen datasource plugins in its image,
though Aber provisions three types (#907). 1.5.0 turns the other ten off in `grafana.ini`, which
frees about 300 MiB of Grafana's 1 GiB memory limit.

**A datasource of your own of one of these types stops working.** It stays listed, with a generic
icon, but its health check and every panel and alert rule that queries it answer 404 `Plugin not
registered`. Nothing is logged when Grafana starts. The ten are Elasticsearch (`elasticsearch`),
Google Cloud Monitoring (`stackdriver`), InfluxDB (`influxdb`), Jaeger (`jaeger`), Microsoft SQL
Server (`mssql`), MySQL (`mysql`), OpenTSDB (`opentsdb`), Pyroscope (`grafana-pyroscope-datasource`),
Tempo (`tempo`) and Zipkin (`zipkin`).

1. Sign in to Grafana as an admin and open *Connections → Data sources*. Aber provisions four:
   TimescaleDB, Supabase, Prometheus and Loki. Any other is yours.
2. For each of yours of a type above, list its id in `grafana.enablePlugins` before upgrading:

   ```yaml
   grafana:
     enablePlugins: [mysql]
   ```

Nothing is deleted. Setting the value after the upgrade brings the datasource back unchanged. An id
that `grafana.ini` does not turn off fails the render ([`grafana/README.md`](../../grafana/README.md#bundled-plugins)).

### From 1.5.0, a script that uploads captures or marks a playback target must change

The API now refuses some acts the dashboard never makes (#911, #918, #926, #933). The dashboard
needs nothing. A script of your own that makes one gets an error:

- **Uploading a capture.** Call `begin_capture_upload()` first. Upload the file to the path it
  returns, then call `register_uploaded_capture()` with that path. An upload straight to
  `<subject>/capture.json` is refused. `docs/openapi.yaml` has the steps, under `/rest/v1/captures`.
- **Deleting a stored capture's file.** Storage refuses it while the capture's row exists. Delete
  the row first, as the Capture page does. The ingestion daemon deletes a file left behind within
  two hours: once it is an hour old, at its next hourly sweep.
- **Marking a playback target or a replay lane.** Setting `gateways.is_shadow`, creating a device
  with `devices.shadow_of`, or changing or clearing it, is refused for every API role. So is moving
  a replay lane to another gateway. The seeded Playback gateway is the only target, and **Prepare
  replay lanes** in the playback dialog makes the lanes.
- **Deleting a gateway a playback was published as.** Refused, so the record of who replayed what
  stays. Archive it instead.
- **Asking what is being recorded or replayed as an Operator.** `is_active_capture_object()`,
  `is_active_playback_capture()` and `playback_stale_credentials()` now answer `false` or nothing
  to a role that cannot read capture and playback jobs.

A gateway someone marked as a playback target on 1.4.x keeps its mark, and keeps working as one.
To find one, run this on the platform database. No rows means the site has only the Playback
gateway Aber seeds:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT id, name, is_archived FROM gateways WHERE is_shadow AND id <> '16000000-0000-4000-8000-000000000001';"
```

To take a row out of playback, look at its devices first: its replay lanes stay on it. Then clear
the mark in the same way, with `UPDATE gateways SET is_shadow = false WHERE id = '<id>';`.

### From 1.5.0, every site runs the playback worker

`playback.enabled` now defaults to `true` (#929). Up to 1.4.x the chart deployed the worker only
when a site set it, and the installer never did, so **Play back** on the Capture page queued a job
that nothing ran. The upgrade starts the `playback` Deployment on a site that never set the key. A
site that set `playback.enabled: false` keeps it off.

- **It costs one pod**, from the ingestion image, requesting 25m CPU and 96Mi of memory, with a
  256Mi limit (`playback.resources`). Between playbacks it checks the job queue every 3 seconds.
  Its `/tmp` holds the capture it replays: `supabaseStorage.captureFileSizeLimit` plus 16Mi, so
  116 MiB by default, on the node's disk.
- **It can publish nothing** until someone issues the Playback gateway's broker credential, which
  delivers the password to it. Under NetworkPolicies it reaches the broker and the API gateway, and
  accepts no connections.
- **A playback now needs ingestion running** (#930). One started while ingestion is down waits a
  minute, then fails. One running when ingestion restarts fails too, saying how far it got. Start it
  again: it replays from the start.

To keep the worker off, set `playback.enabled: false` before upgrading. The Capture page then says
the worker is not deployed, and names the setting.

### From 1.5.0, a capture with no NBIRTH cannot be played back

A replay is now a Sparkplug session of its own, which opens with the edge node's birth certificate,
its NBIRTH (#910). Playback refuses a stored capture with none, and says why. Before, such a capture
played, and its readings could be filed under the metric names of the capture replayed before it.

Record such a capture again on the Capture page, which asks the edge node for its NBIRTH. Two kinds
are refused:

- A capture marked **NO BIRTH** on the Capture page.
- A capture stored before 1.5.0 with a device's DBIRTH but no NBIRTH. It still reads *Birth
  certificate: Captured*, and only its playback says otherwise.

### The upgrade to 1.5.0 deletes orphaned capture files and moves Grafana's alert history to Loki

Every workload rolls once, as at every release. Beyond that:

- **Capture files nothing refers to are deleted, minutes after the upgrade** (#932). The ingestion
  daemon now deletes each file in the `broker-captures` bucket that no stored capture, recording,
  open upload or playback names, once it is an hour old. Its first pass runs as it starts. On an
  existing site, that removes the recordings of gateways and devices deleted before 1.5.0, and files
  left by failed uploads. To keep one, copy it out before upgrading: a backup with
  `backup.includeStorage` on holds it. This lists them:

  ```bash
  kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
    "SELECT o.name, o.updated_at FROM storage.objects o WHERE o.bucket_id = 'broker-captures'
       AND NOT EXISTS (SELECT 1 FROM public.captures c WHERE c.storage_path = o.name) ORDER BY 1;"
  ```

- **Grafana keeps its alert history in Loki from now on** (#992), so Alerting > History, which the
  dashboard's alert counter links to, can list every rule. The history Grafana kept before stays in
  its database, but that page and each rule's History tab no longer show it. Loki keeps the new
  history for 30 days.
  - **With `grafana.lokiUrl` set**, Grafana writes the history to that Loki, with no credentials and
    no tenant header. If that Loki refuses, rules still evaluate and notify, but History stays empty.
    Make sure it accepts pushes from Grafana. To check after the upgrade, this should print nothing:

    ```bash
    kubectl -n aber logs deploy/grafana -c grafana | grep -E 'alert state history|remote Loki backend'
    ```

- **The playback worker starts** on a site that never set `playback.enabled` (see
  [*every site runs the playback worker*](#from-150-every-site-runs-the-playback-worker)). A
  playback running during the upgrade fails when ingestion restarts. Start it again afterwards.
- **What replays left on the Playback gateway is cleared** (#945). Migration `0186` empties the
  health a replayed appliance reported as Playback's: uptime, load, memory, disk, CA expiry, agent
  version and flow hash. A *Gateway CA Expiring* alert firing for Playback clears at its next
  evaluation, and so does *Ingestion Consuming Nothing* on a stack whose only devices are replay
  lanes (#916). The Audit Trail gains one row for the Playback gateway if it held a replayed CA date
  or agent version. False `FLOW_DEPLOYED` rows earlier replays wrote for it stay.
- **Passwords of Simulated gateways may still be in the playback worker's file** (#919). Up to
  1.4.x, issuing any Simulated gateway's broker credential delivered it there too. They go at the
  next delivery. To clear them now, issue the Playback gateway's broker credential again when no
  playback is running: **Generate Broker Credential** in its drawer on the Gateways page.

### From 1.6.0, a cell or area holding equipment cannot be archived

A cell is now archived only when nothing is in it. An area is archived only when nothing is
Area-Wide in it (#1087, #1088). Nothing moves into an archived place either. The dashboard needs
nothing: **Archive Cell** and **Archive Area** are disabled while something is in the way, and
their tooltips count it.

A script of your own that makes one of these writes gets HTTP 400:

- **Archiving a cell that holds a device or a gateway.** Every device in the cell counts, archived
  and quarantined ones included, and so does a device that is in it through its gateway. An archived
  gateway filed in the cell counts too. The error is `restrict_violation` (SQLSTATE `23001`).
- **Archiving an area that a device or gateway is Area-Wide in.** Archived and quarantined ones
  count. Cells filed in the area do not. The error is `restrict_violation` too.
- **Filing a device or gateway in an archived cell, or making one Area-Wide in an archived area.**
  The error is `check_violation` (SQLSTATE `23514`).
- **Assigning a device to an archived gateway.** The error is `check_violation` too.

The error's message counts what is in the way, names the gateways, and says what to do. Move each
one to another cell, make it Site-Wide, or delete it. Then archive. An archived device or gateway is
restored, moved and archived again. A quarantined device is approved into another place, or
rejected. Restoring or editing an archived cell or area still works, and so does moving something
out of one.

The upgrade moves nothing. A device or gateway already in an archived cell, or Area-Wide in an
archived area, stays there and can still be edited or moved. The Devices page no longer flags such a
device. This lists them:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT 'device' AS kind, d.name, c.name AS archived_place FROM public.device_locations l
     JOIN public.devices d ON d.id = l.device_id JOIN public.cells c ON c.id = l.effective_cell_id WHERE c.is_archived
   UNION ALL SELECT 'gateway', g.name, c.name FROM public.gateways g JOIN public.cells c ON c.id = g.cell_id WHERE c.is_archived
   UNION ALL SELECT 'device', d.name, a.name FROM public.devices d JOIN public.areas a ON a.id = d.area_id WHERE a.is_archived
   UNION ALL SELECT 'gateway', g.name, a.name FROM public.gateways g JOIN public.areas a ON a.id = g.area_id WHERE a.is_archived
   ORDER BY 3, 1, 2;"
```

### From 1.6.0, a capture file is read only through the audited download

Up to 1.5.x, an Administrator, a Shopfloor Manager or an Auditor could read any stored capture
through the Storage API with their own token. The Audit Trail recorded nothing (#994). Now a person
reads a capture's file only in the 60 seconds after `issue_capture_download()`, which writes a
`CAPTURE_DOWNLOAD_ISSUED` row naming them. The Capture page's **Download** already does this, so
the dashboard needs nothing. The ingestion daemon and the playback worker read as before.

A script of your own that reads a capture file does this:

1. Call `POST /rest/v1/rpc/issue_capture_download` with `{"p_storage_path": "<the capture's storage_path>"}`.
   It answers the path.
2. Within 60 seconds, sign a link for it (`POST /storage/v1/object/sign/broker-captures/<path>`), or
   read the file with the same token.

A read or a link signed without that call, or later than that, is refused. `docs/openapi.yaml` has
the call, under `/rest/v1/rpc/issue_capture_download`.

### From 1.6.0, the Directory gives the id a device publishes under

Some devices never publish under the Sparkplug id Aber issues. A device admitted from Quarantine may
keep the id it published, and a Factory+ device may publish its Instance_UUID. Up to 1.5.x, the
Factory+ Directory gave such a device's `address.device_id` as the issued id (#1083). It now gives
the id in the device's topic, over HTTP and on the Directory's MQTT topic alike. A device that
publishes the issued id is unchanged.

A lookup at `/v1/address/<group>/<node>/<device>` still finds the device by the issued id, as well as
by its own id or its Instance_UUID. A Factory+ client that kept such a device's address should read
it again.

### From 1.6.0, the dashboard's image is built with the help pages

The dashboard's help panel now carries every page in `help/`, so the dashboard's image is built with
that folder (#770, #771). The release's images need nothing. A site that builds Aber's images
itself adds one flag to the dashboard's build. That is an arm64 or air-gapped site following
[*Images you must build*](../../deploy/k8s/README.md#images-you-must-build). Run the build from the
repository root, with `NS` and `V` set as that section sets them. From 1.9.0 the build takes
`licenses/` as well, so the command below passes both:

```bash
docker build -f frontend/Dockerfile --build-arg VITE_RUNTIME_CONFIG=true \
                                    --build-arg VITE_APP_VERSION=$V \
                                    --build-context help=./help \
                                    --build-context licenses=./licenses \
                                                -t $NS/frontend:$V frontend
```

Without `--build-context help=./help`, the build stops with `pull access denied` for `help`.

### From 1.6.0, two values kept for old API clients are deprecated

Both still work in 1.6.x, and each is removed no sooner than 1.7.0 (#1078):

- **`source` on `/rest/v1/device_schemas`** is always `device_submodels`, since a schema is attached
  in one place. Stop selecting it. `device_id`, `schema_id` and `submodel_key` carry the attachment.
- **`schema_ids_rebound` in the result of `/rest/v1/rpc/publish_schema_version`** has been 0 since
  1.3.0. Read `devices_rebound`.

### The upgrade to 1.6.0 deletes self-registered OAuth clients and the plans no area names

Every workload rolls once, as at every release. Beyond that:

- **OAuth clients that registered themselves are deleted** (advisory GHSA-8gq4-28gm-5xmw). Up to
  1.5.x, anyone holding the publishable key, which every browser is given, could register an OAuth
  client with the sign-in service. A person who then approved that client on Aber's consent page
  gave it a token with their whole role. Registration is now off, and no setting turns it on. Migration `0197` deletes every client
  registered this way, with its consents, authorizations and sessions.
  - Grafana, Node-RED, Studio and the forge keep signing in: Aber seeds their clients.
  - A tool of your own that signs people in through a client it registered stops working, and
    cannot register again. A token it already holds works until it expires, an hour by default
    (`supabaseAuth.jwtExpiry`), and cannot be refreshed.
  - db-init's log names each client it deletes. To see before upgrading whether there are any, run
    this. No rows means there are none:

    ```bash
    kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
      "SELECT id, client_name, redirect_uris FROM auth.oauth_clients WHERE registration_type = 'dynamic';"
    ```

- **Area plans that no area names are deleted, within the hour** (#1088). A new CronJob,
  `area-plan-sweep`, runs every hour at 45 minutes past. It deletes each file in the `area-plans`
  bucket that no area names, once the file is an hour old. Its first run removes the plans of areas
  the nightly purge deleted before 1.6.0. It also removes plans that a failed **Replace plan**,
  **Remove plan** or **Permanent Delete** left behind, and any other file put in the bucket.
  - To keep one, copy it out before upgrading: a backup with `backup.includeStorage` on holds it. Or
    set `areaPlanSweep.enabled: false` first. This lists them:

    ```bash
    kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
      "SELECT o.name, o.updated_at FROM storage.objects o WHERE o.bucket_id = 'area-plans'
         AND NOT EXISTS (SELECT 1 FROM public.areas a WHERE a.plan_path = o.name) ORDER BY 1;"
    ```

  - Under NetworkPolicies of your own beyond the chart's, admit `area-plan-sweep` to
    `supabase-envoy` on port 8000. The chart's own policies already do. Without it, each run fails
    and deletes nothing.

### From 1.7.0, Sign Out ends this browser's session only

**Sign Out** in the dashboard used to end every session the person held, in every browser and
service. It now ends the dashboard's session in that browser only.

It also signs the person out of Studio and the forge, in every browser. In another browser where the
dashboard is still signed in, Studio and the forge sign in again by themselves at their next page.
Elsewhere they ask the person to sign in. To end their other sessions, a person selects **Sign Out
of All Other Sessions** on the Profile page's **Security** tab, which lists every session they hold.

The forge's own **Sign Out** changes the same way. It used to end every session the person held.
Now it signs that browser out of the forge and the dashboard, then shows the dashboard's sign-in
page. A link to it from another site can no longer sign the person out everywhere.

The API now refuses a token whose session has ended. It answers 401 with the code
`session_not_found`. Before, it accepted the token until it expired, up to an hour later. A session
ends at a Sign Out, a new password, or the timeout below.

This matters for a script that uses a token copied with **Copy Token** on the Profile page. Signing
out in that browser now ends the token at once. Give a script a machine identity's token instead,
from **Access Control** → **Machine identities**.

### From 1.7.0, a session nobody uses for 7 days ends

Before 1.7.0, a session lasted until someone signed out. Now GoTrue ends a session that nothing has
refreshed for `supabaseAuth.sessionInactivityTimeout`. The default is `168h`, which is 7 days.

- An open dashboard refreshes about once an hour, so a wall display stays signed in.
- A browser left closed for a week asks for a sign-in.
- The time counts from each session's last refresh. So a browser not opened in the week before the
  upgrade asks for a sign-in straight away.

To keep sessions open until someone signs out, set the value empty:

```yaml
supabaseAuth:
  sessionInactivityTimeout: ""
```

The chart refuses `0` and a number with no unit, because GoTrue does not start with either.

### From 1.7.0, `scripts/mint-mcp-token.mjs` is deprecated (removed in 1.8.0)

The script that issues a token from a shell is now `scripts/mint-api-token.mjs`. It takes the same
arguments and prints the same output.

The old name still works in 1.7.x. It prints one line on stderr naming the new script, then runs
it, so `--json` output still parses. It is removed in 1.8.0. Change any script or runbook that
calls it before then.

The identity it issues tokens for by default was called **MCP read-only client** on the Access
Control page. It is now **Read-only API client**. Its id has not changed, so a token already issued
keeps working.

### From 1.7.0, a cell's dashboard address is one of its Attached Links

The cell form no longer has a **Dashboard / UI URL** field. The cell's panel, on the Cells page and
the Site Map, no longer has **Open Dashboard**.

The upgrade moves each cell's address to the cell's **Attached Links**. It becomes a link named
**Dashboard**, tagged **Other**. Archived cells are included. A cell that already links to the same
address gets no second link. To open it, open the cell and choose **Attached Links**.

Only an address that starts `http://` or `https://` moves. Any other value stays on the cell, and
db-init's log names it at every start. To see before upgrading whether any cell has one, run this.
No rows means none:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT id, name, grafana_url FROM public.cells
     WHERE btrim(grafana_url) <> '' AND NOT btrim(grafana_url) ~ '^https?://' ORDER BY name;"
```

For an API client, `grafana_url` on `/rest/v1/cells` is deprecated (#1090):

- **It reads NULL from 1.7.0.** The upgrade clears each address it moves, so a restart never moves it
  twice and a deleted **Dashboard** link stays deleted. Read the cell's links from `/rest/v1/links`
  instead (`entity_type` `cell`, `entity_id` the cell's id).
- **A web address written to it still reaches Attached Links**, at the next restart.
- **A change proposal can no longer name it.**
- **It is removed no sooner than 1.8.0.** Change any script that reads or writes it before then.

### From 1.7.0, the forge does not find a person by email address

Before 1.7.0, the forge could sign a person in as another forge account. It happened on their first
visit, when their forge account could not be made because another account held their address. From
1.7.0, an Administrator can change a person's address on the **People** tab, which frees the old
address for someone else. So the chart now sets `GITEA__service__ENABLE_REVERSE_PROXY_EMAIL` to
`false`, and the forge finds people by their account alone.

- A forge account made before the upgrade keeps its address.
- A forge account made from 1.7.0 on has a placeholder address, `<random id>@localhost`. Its full
  name is still the person's address, so the forge still shows who they are.
- A commit authored with a person's own address links to their forge profile once they add that
  address in the forge's settings.

There is nothing to set. It is not a chart value.

### From 1.7.0, a Unified Namespace root of several levels publishes

The Unified Namespace bridge republishes each reading on a plain topic,
`<root>/<enterprise>/<site>/<area>/<cell>/<device>/<metric>`, for consumers without a Sparkplug
decoder. It is off by default (`ingestion.unsMqttEnabled`).

Up to 1.6.x, a root of several levels published nothing. With `ingestion.unsMqttTopicRoot` set to
`plant/uns`, for example, the bridge checked the root as one level and skipped every device (#885).
The metric `aber_ingestion_uns_skipped_total{reason="unsafe_name"}` counted each one.

From 1.7.0, such a root publishes. With the bridge on, each device that has a place in the
Unified Namespace is published under the root, retained, from its first reading after the upgrade.
A consumer subscribed to `plant/uns/#` starts receiving it. A root of one level, the default `uns`
among them, publishes the same topics as before.

To keep the bridge quiet, set `ingestion.unsMqttEnabled: false` before upgrading. Each device's
details panel now shows its topic, or says why it is left out.

### From 1.7.0, the ingestion account cannot read the Unified Namespace or the Directory

The ingestion daemon writes the Unified Namespace and the Directory's broker topics, and never
reads them. Up to 1.6.x, its broker account, `aber_ingestion`, could read both as well (#845). Each
holds the whole plant: every reading, or every device.

From 1.7.0, the account can only write them. The broker drops the two reads when it first starts on
1.7.0. Both trees are empty unless their switches are on: `ingestion.unsMqttEnabled` and
`ingestion.directoryMqttEnabled`, both off by default.

A tool of your own that reads either tree with the `aber_ingestion` credential receives nothing
after the upgrade. Plan its own access before upgrading:

- **For the Unified Namespace**, give the tool a read-only broker account. An Administrator makes
  one after the upgrade, on **Access Control** → **Broker accounts** → **New Read-Only Account**. It
  reads Sparkplug and the Unified Namespace, and publishes nothing.
- **For the Directory**, read it over HTTP from the
  [Factory+ Directory](../../supabase/README.md#the-factory-directory-adapter), which shows each
  caller what their own access allows. No broker account Aber makes reads the Directory's topics.
  [*The Directory on MQTT*](../../ingestion/README.md#the-directory-on-mqtt) says why, and how a site
  grants that read itself.

### From 1.7.0, a person can add a second factor

A person can now add a second factor on their Profile page's **Security** tab. It is a code from an
authenticator app on their phone. Signing in then asks for the code after the password. Nothing on
the site requires one yet, so where nobody adds one, nothing changes.

Three things to know:

- **Entering a code ends the person's other sessions that never gave one.** Their Grafana,
  Node-RED, Studio and forge sign-ins are among them, in every browser. Each asks the person to sign
  in again. The sign-in service does this every time a code is entered.
- **A person who loses their phone needs an Administrator.** **Reset MFA**, in the person's drawer
  on **Access Control** → **People**, removes their second factors. It does not sign them out:
  **End Sessions** does that.
- **Nobody on People can reset the only Administrator's.** Keep two Administrators. Otherwise
  whoever runs the server deletes the factor with the secret key:
  [*Resetting the only Administrator's second factor*](../../docs/security-model.md#resetting-the-only-administrators-second-factor).

There is nothing to set. The chart turns on codes from an authenticator app (TOTP), and leaves text
messages, security keys and recovery codes off. It is not a chart value.

### From 1.7.0, sign tokens with ES256

Aber 1.7.0 can sign every token with an ES256 key pair instead of the shared HS256 secret. With
HS256, every service that checks a token holds the one secret, and could sign a token too. With
ES256, only the sign-in service and the token mint hold the private key that signs. The others
check tokens with the public key, which signs nothing.

A site set up with `npm run setup` from 1.7.0 already uses ES256. A site set up before keeps HS256
until it turns ES256 on, and `helm upgrade` prints a warning saying so.

**HS256 signing is deprecated.** Aber 1.8.0 needs the key pair and refuses HS256 tokens. Turn ES256
on before you upgrade to 1.8.0.

Run these three steps on a machine whose kube context reaches the release:

1. Add the key pair. It is made around the site's own signing secret.

   ```bash
   npm run keys:rotate -- --signing-keys
   ```

   It writes `secrets.jwtKeys` and `secrets.jwtJwks` into `deploy/helm/aber/values-local.yaml`, or
   into the file `--values=<file>` names. With `secrets.existingSecret`, add `--apply` to write
   `SUPABASE_JWT_KEYS` and `SUPABASE_JWT_JWKS` into the release Secret. Or copy the two values it
   prints into your secret store. Nothing reads them yet.

2. Turn ES256 on in `site.yaml`, then run `helm upgrade` with the same values:

   ```yaml
   supabaseAuth:
     es256Signing: true
   ```

   Each service that signs or checks a token restarts once, the platform database too. Ingestion,
   i3X and playback keep running. People stay signed in.

3. Re-sign the keys the gateway and the workers hold:

   ```bash
   npm run keys:rotate -- --apply --anon-and-service-role
   ```

   It re-signs the anon and service-role keys and the three service keys, and restarts the gateway,
   Storage, ingestion and playback. With `secrets.existingSecret`, run it without `--apply`. Put the
   five values it prints in your secret store, then restart those four.

Tokens signed with HS256 before the switch still work through 1.7. Before you upgrade to 1.8.0,
issue new ones:

- each machine identity's token, from **Access Control** → **Issue Token**;
- the Read-only API client's token, from `scripts/mint-api-token.mjs`.

Each lasts up to 90 days. `npm run keys:check` lists the keys that are still HS256.

What else changes when ES256 is on:

- **Grafana and the Node-RED editor sign in with OpenID Connect.** They ask for one more scope,
  `openid`, so each person may see the consent page once more.
- **Studio no longer shows the signing secret** in its settings. It never needed it.
- **Node-RED's webhook secret does not change.** `secrets.noderedWebhookJwtSecret` signs only the
  database's messages to Node-RED, and stays HS256
  ([node-red/README.md](../../node-red/README.md)).

The reasons, and how to rotate the key pair later, are in
[supabase/README.md](../../supabase/README.md#signing-with-es256).

### The upgrade to 1.7.0 checks storage policies and the database's grants

Every workload rolls once, as at every release. Beyond that:

- **Storage gets a private bucket for pictures, `avatars`, and every storage policy is checked.**
  Each permissive policy on `storage.objects` must test its own bucket first, as
  `bucket_id = '<its bucket>'`, ANDed with the rest. Permissive policies are combined with OR, so
  one that is not confined this way could let somebody read another person's picture. Aber's own
  policies pass.
  - A policy of your own that fails makes the storage-policies Job fail, and the error names it.
    `helm upgrade` then fails too. Rewrite the policy, then upgrade again.
  - To see before upgrading whether any would fail, run this. No rows means none:

    ```bash
    kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
      "SELECT policyname, cmd FROM pg_policies
         WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'PERMISSIVE'
           AND ((cmd <> 'INSERT' AND NOT coalesce(qual ~ '^(\(bucket_id = ''[^'']+''::text\)|\(\(bucket_id = ''[^'']+''::text\) AND .*\))$', false))
             OR (with_check IS NOT NULL AND NOT with_check ~ '^(\(bucket_id = ''[^'']+''::text\)|\(\(bucket_id = ''[^'']+''::text\) AND .*\))$')
             OR (cmd = 'INSERT' AND with_check IS NULL))
         ORDER BY 1;"
    ```

- **The sign-in service's app tables get audit triggers** (migration `0217`), so the Audit Trail
  records each app registered or removed, and each approval given or revoked. The database role
  `postgres` needs the TRIGGER privilege on `auth.oauth_clients` and `auth.oauth_consents`. Aber's
  `supabase-db` image grants it. Without it, db-init stops with
  `0217: postgres may not create a trigger on auth.oauth_clients and auth.oauth_consents`.
  - Check it only if you run another database server image (`supabaseDb.serverImage`), or changed
    the grants on those tables. This should answer `t`:

    ```bash
    kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -tc \
      "SELECT has_table_privilege('postgres', 'auth.oauth_clients', 'TRIGGER')
          AND has_table_privilege('postgres', 'auth.oauth_consents', 'TRIGGER');"
    ```

- **The broker holds every account named `sub` and 21 lowercase hex characters to one role.** That
  is the name a read-only account gets on **Access Control** → **Broker accounts**. At each start,
  the broker gives such an account the `subscriber` role alone, and takes it out of any group. An
  account of your own with such a name loses its other roles. **Broker accounts** lists every
  account the broker holds, so check the names there first.
- **The ingestion account loses its reads** of the Unified Namespace and the Directory: see
  [*the ingestion account cannot read them*](#from-170-the-ingestion-account-cannot-read-the-unified-namespace-or-the-directory).
- **The sign-in service restarts** with the 7-day session timeout and its second-factor settings.
  **The forge restarts** with its email fallback off. **Grafana** gains one alert rule, **Service
  Token Expiring**, which warns a week before a machine identity's token expires.

### From 1.8.0, every token is signed ES256

From 1.8.0, Aber signs every token with its ES256 key pair. No service accepts a token signed with
the shared secret, `secrets.jwtSecret`. Realtime and Storage each get a secret of their own. This
changes every site, including one that turned ES256 on in 1.7.

**`helm upgrade` stops before it changes anything** until the site's values have what 1.8.0
needs. Its error lists what is missing and names this section. Add the values with the steps for
your site below, then upgrade.

**First, list the tokens to mint again.** A machine identity's token from Access Control, or the
Read-only API client's token, stops working if it was signed HS256. From a checkout of 1.8.0, on a
machine whose kube context reaches the release, run:

```bash
npm run keys:check
```

The last part of its output lists those tokens. After the upgrade, mint each one again: on
**Access Control** → **Issue Token**, or with `scripts/mint-api-token.mjs` for the Read-only API
client. On a site that signed HS256 until now, that is every token minted before the upgrade.

**Installed with the server installer:** run the installer again, from its 1.8.0 address
(`.../v1.8.0/deploy/install.sh`, as [the install guide](install.md) gives it). It adds what the
values file in `/etc/aber` lacks, and keeps a copy of the file as it was, as
`/etc/aber/values-local.before-1.8.0.yaml`. Then it upgrades. There is no other step.

**Installed with `npm run setup`:**

1. In a checkout of 1.8.0, run setup again. It completes your values file. It keeps every value
   already in it but the deprecated `supabaseAuth.es256Signing`:

   ```bash
   npm run setup
   ```

   It completes `deploy/helm/aber/values-local.yaml`. For another file, run
   `npm run setup -- --out=<file>`. It prints what it added; a second run adds nothing.

2. If `site.yaml` sets `supabaseAuth.es256Signing: false`, delete that line.
3. Upgrade with the same values, as in [*The command*](#the-command).

**A site still signing HS256** follows the same steps. You do not need to turn ES256 on in 1.7
first. The steps also add the key pair, and sign the site's own tokens again with it: the anon and
service-role keys and the three service keys. After the upgrade, mint every machine identity's
token again, and people may need to sign in again.

**Credentials kept outside the chart** (`secrets.existingSecret`, or a GitOps tool): the Secret
needs these keys.

- `SUPABASE_JWT_KEYS` and `SUPABASE_JWT_JWKS`: the key pair, with no `oct` key in either.
- `REALTIME_JWT_SECRET` and `STORAGE_JWT_SECRET`: two new secrets. Each must differ from
  `SUPABASE_JWT_SECRET` and from the other.
- `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_INGESTION_KEY`,
  `SUPABASE_PLAYBACK_KEY` and `SUPABASE_RELEASE_CHECK_KEY`, signed ES256 by that key pair.

To make them:

1. On a machine whose kube context reaches the release, in a checkout of 1.8.0, run this with the
   name of your Secret:

   ```bash
   ABER_SECRET=<the Secret's name> npm run keys:rotate -- --signing-keys
   ```

   It reads that Secret and prints each key to set. It keeps every value that already fits.

2. Put those keys in your secret store just before the upgrade. Where the Secret lives in the
   cluster itself, add `--apply` to write them into it. Nothing restarts until the upgrade.
3. Upgrade.

`helm upgrade` reads the Secret and stops if it falls short. A tool that renders the chart with
`helm template` cannot read it. There, the gateway does not start while `SUPABASE_JWT_JWKS` holds
an `oct` key. A pod whose Secret lacks a key it reads does not start either, and
`kubectl -n aber describe pod` names the key.

What else changes:

- **Storage's signed URLs issued before the upgrade stop working.** They are short-lived: make
  them again.
- **Grafana and the Node-RED editor sign in with OpenID Connect**, if the site signed HS256 until
  now. They ask for one more scope, `openid`, so each person may see the consent page once more.
- **Node-RED's webhook secret does not change.** `secrets.noderedWebhookJwtSecret` signs only the
  database's messages to Node-RED, and stays HS256.
- **`secrets.jwtSecret` stays, and is deprecated.** The sign-in service requires a value, but no
  service accepts a token signed with it.
- **`supabaseAuth.es256Signing` is deprecated.** Remove it from your values. `true` is accepted and
  ignored, with a warning after each upgrade. `false` stops the upgrade.

The reasons, and how to rotate the key pair later, are in
[supabase/README.md](../../supabase/README.md#signing-with-es256).

### From 1.8.0, Studio and postgres-meta are off by default

`supabaseStudio.enabled` and `supabaseMeta.enabled` now default to `false` (#1354). Up to 1.7.x
the chart ran both on every site, though Studio's route was off by default. Aber's dashboard does the
site's own work, and Studio carried most of the image scan's findings.

The upgrade removes the `supabase-studio` and `supabase-meta` Deployments on a site that never set
the keys. It also removes the gateway's studio listener, its port and its Secret keys. Studio keeps
nothing on a volume, so nothing is lost: its saved SQL snippets went with each replaced pod.

To keep Studio, set both keys before upgrading. Keep `ingress.routes.studio` and its two secrets as
they were:

```yaml
supabaseStudio:
  enabled: true
supabaseMeta:
  enabled: true
```

The two are on or off together, and the render fails if only one is on. So does
`ingress.routes.studio: true` with Studio off.

- **Studio's sign-in is removed.** On a site that ran Studio, the first boot with Studio off removes
  its OAuth client. Each person's approval of it is revoked and its sessions end. The Audit Trail
  records each, and db-init's log says so in a NOTICE. Turn Studio on again and Aber registers
  it again, and each person approves it once more.
- **Where Studio stays on,** the chart renders two NetworkPolicies, whatever `networkPolicy.enabled`
  says. Only the gateway reaches Studio, and only Studio reaches postgres-meta. A pod of your own that
  reached either one no longer does.
- **The System page** shows Studio's row with no image recorded, as for any service the chart does
  not deploy.

### From 1.8.0, `scripts/mint-mcp-token.mjs` is removed

Before you upgrade, change any script or runbook that calls the removed `scripts/mint-mcp-token.mjs`.
Call `scripts/mint-api-token.mjs` instead. It takes the same arguments and prints the same output:

```bash
node scripts/mint-api-token.mjs            # 30 days, prints the token
node scripts/mint-api-token.mjs --json     # a ready-to-paste mcpServers block
```

From 1.8.0, the old name stops with `Cannot find module`. A site upgrading straight from 1.6.x
never saw the warning it printed in 1.7.x. Removing the old name changes no token already issued
with it.

### From 1.8.0, `cells.grafana_url` is removed

1.7.0 deprecated a cell's `grafana_url` (see
[*a cell's dashboard address is one of its Attached Links*](#from-170-a-cells-dashboard-address-is-one-of-its-attached-links)).
From 1.8.0 the column is gone (#1090).

- **Stop any API client that writes or reads it before upgrading.** After the upgrade, a request
  that names it gets HTTP 400. Read a cell's links from `/rest/v1/links` instead (`entity_type`
  `cell`, `entity_id` the cell's id). The cell's dashboard is the link named **Dashboard**.
- **What the upgrade does.** Migration `0219` moves any web address written since 1.7.0 to the
  cell's **Attached Links**, as 1.7.0 did. Then it drops the column. There is nothing to run.
- **A value that is not a web address is not lost.** 1.7.0 left such a value on the cell. The
  upgrade names each one in db-init's log, with its cell. Then it clears it, so the cell's
  **View Audit Trail** shows the old value. To see before upgrading whether any cell has one, run
  this. No rows means none:

  ```bash
  kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
    "SELECT id, name, grafana_url FROM public.cells
       WHERE btrim(grafana_url) <> '' AND NOT btrim(grafana_url) ~ '^https?://' ORDER BY name;"
  ```

### From 1.8.0, Operators no longer export readings, and an export covers 14 days at most

From 1.8.0, only an **Administrator** or a **Shopfloor Manager** can export readings, and one export
covers at most 14 days. The upgrade adds a setting and changes nothing else a site must act on.

- **The export moved to the History page.** Up to 1.7.x, a device's **View Telemetry** on the Devices
  page held **Export CSV**, and every role that could read telemetry could use it. **View Telemetry**
  is gone. Its place is **View History**, which opens History on that device. **Export CSV** is on
  History's Device, Overview, Cell, Area and Metric views.
- **Every other role can still read the charts.** **Export CSV** is greyed for an Operator or an
  Auditor, and says who can use it. If one of them needs a file, ask a Shopfloor Manager or an
  Administrator to export it. A script that reads the history through the API is not affected: only
  the dashboard's export is limited.
- **The longest window is a setting.** On **Settings**, on the new **History** tab,
  **Longest export (days)** is 14 unless you change it, from 1 to 366. A longer window is refused,
  with the limit named. Cold Storage's files hold older and longer ranges.
- **Every export is in the Audit Trail**, in the **Readings** lane. The entry names who exported.
  It lists the devices and metrics, the window and the resolution, and how many rows left.
- **An export holds at most 50,000 rows, as before.** The database now holds that limit, and a file
  that reaches it stops at a whole minute and says where.

### From 1.8.0, an app that signs people in reaches the sign-in endpoints only

An Administrator can now register an app that signs people in, on **Access Control**, **Apps**, with
**Register App**. The app learns who the person is, and nothing more. The upgrade changes nothing
for Aber's own apps. It changes what an app you added by hand can do with its token.

- **An app you added by hand with the secret key keeps signing people in.** Its token now reaches the
  sign-in endpoints only: the two token endpoints, user-info, `GET /auth/v1/user`, a local logout,
  discovery and the key set. It no longer reaches the rest of `/auth/v1/`, such as a person's
  password, email or second factors.
- **A token that names an app no longer carries the person's role.** Up to 1.7.x, the API, file
  storage, Realtime and the functions served an app's token as the person who signed in. From 1.8.0
  the gateway answers 403, and the database refuses the token too, so a request that reaches it
  another way fails the same. A token with no `client_id`, such as the dashboard's, a script's or a
  machine identity's, is served as before.
- **Change an app that calls Aber's data with its token before you upgrade.** Sign people in with
  it, and give it a read-only API client's token for the data (**Access Control** → **Issue Token**,
  or `scripts/mint-api-token.mjs`).
- **Aber's own four apps,** Grafana, Node-RED and the Studio and forge doors, keep all of the sign-in
  service and call their own functions, as before.
- **The sign-in service now names its issuer.** Discovery holds an absolute `issuer`, which is
  `https://api.<your domain>/auth/v1`, and every token carries it as `iss`. Nothing in Aber checks
  it. A token signed before the upgrade has none, and goes on working.
- **A browser app on another origin** needs its origin in `global.corsExtraOrigins` before the page can
  call the token endpoint. An app that runs on a server does not.

The [app author's guide](../../docs/sign-in-with-aber.md) says how an app signs people in.

### The upgrade to 1.8.0 deletes the role rows that name no account

A role row ties a person to a role. Up to 1.7.x its `user_id` was text with no key, so a row could
outlive its person's account. From 1.8.0 `user_roles.user_id` is a `uuid` that references
`auth.users`, as every other person column does, and a role goes when its account goes.

The first start of 1.8.0 converts the column. It deletes two kinds of row first, because each grants
nothing:

- **A row that names no account.** The Audit Trail records each as a `ROLE_REVOKED` row, and
  db-init's log says how many went: `user_roles: deleted N row(s) naming no account`.
- **A row whose `user_id` is not a lower-case uuid.** It never matched anyone, because every check
  compares the signed-in person's id in lower case. It goes with no Audit Trail row, which cannot
  name it, and db-init's log names the value.

A site whose people were added on Access Control and People has neither. To see before upgrading
whether yours has, run this. No rows means none:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT ur.user_id, r.name AS role
     FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE NOT (ur.user_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = ur.user_id)
    ORDER BY ur.user_id;"
```

An API client sees no change: `user_id` on `/rest/v1/user_roles` is still a uuid in a response, and a
filter on it still matches.

### From 1.8.0, alert history is kept for 90 days

From 1.8.0, Aber keeps a resolved alert for 90 days, not 7. The History page's new **Alerts** tab
lists them, with who acknowledged each and why. The alert counter's **Alert history** link opens
that tab, in place of Grafana's alert history.

- **A site at 7 days moves to 90 at the upgrade.** The upgrade cannot tell 7 chosen on purpose from
  7 never changed, so both move. It happens once, on the first start of 1.8.0, and the Audit Trail
  records it as a change to the setting, with no person named.
- **Any other value is kept.** A site that chose 30 days keeps 30.
- **To keep 7 days**, set **Alert history kept for (days)** back to 7 after the upgrade. It is on
  the **Settings** page, on the **Retention** tab. Later restarts and upgrades leave it at 7.

The table grows with the alerts that fire, not with the readings, so 90 days takes little space. An
alert that is still firing is never removed, however old it is.

### From 1.8.0, alerts can be sent to a webhook

Aber can now post each alert to a webhook: when it starts firing, as a reminder while it fires
unacknowledged, and when it resolves. An Administrator sets it up on Settings › Notifications. Until
then nothing is sent, and the upgrade changes nothing a site must act on.

**The functions pod opens the connection to the webhook.** A site with `networkPolicy.enabled`
must let it reach each webhook host. Without a rule every message fails, and the delivery log says
the receiver could not be reached. Add the rule to `networkPolicy.extraEgress`, which the chart
applies as one NetworkPolicy:

```yaml
networkPolicy:
  extraEgress:
    podSelector:
      matchLabels:
        app.kubernetes.io/component: supabase-functions
    policyTypes: [Egress]
    egress:
      - to: [{ ipBlock: { cidr: 203.0.113.20/32 } }]
        ports: [{ protocol: TCP, port: 443 }]
```

- **Already using `extraEgress` for the auth pod's mail relay?** Its `podSelector` picks the auth
  pod alone. Widen it to the functions pod too, with
  `matchExpressions: [{ key: app.kubernetes.io/component, operator: In, values: [supabase-auth, supabase-functions] }]`,
  and add the webhook's rule beside the relay's.
- **A receiver inside the cluster** needs the same rule, with a `namespaceSelector` and a
  `podSelector` in place of the `ipBlock`.

A site without NetworkPolicies has nothing to do.

### From 1.8.0, alerts can be emailed

Aber can now email an alert to the people in the roles you choose. It sends when the alert starts
firing, as a reminder while it fires unacknowledged, and when it resolves. Acknowledging the alert
stops the reminders.

Email starts off. Nothing is sent until an Administrator opens Settings › Notifications, chooses
**Set up email**, and ticks the roles to tell. The upgrade changes nothing a site must act on.

**Email uses the mail relay you already set for password resets.** It reads `supabaseAuth.smtp`
(`host`, `port`, `user`, `from`, `senderName`) and `secrets.smtpPassword`. There is nothing to
configure twice. With no `host`, the Notifications tab says that email cannot be sent yet.

- **Port 465** is encrypted from the first byte. **Any other port** upgrades to TLS if the relay
  offers it. Aber never sends a password without TLS.
- **A relay whose certificate a private authority signed** needs that authority's certificate in
  `supabaseFunctions.smtpCaCert`, as a PEM. The password-reset mail does not read it.
- **A self-signed certificate** works only if it is not marked as a certificate authority.
  `openssl req -x509` marks it as one by default. Issue the relay's certificate from an authority
  and give Aber the authority's certificate instead.

**The functions pod opens the connection to the relay.** A site with `networkPolicy.enabled` must
let it reach the relay, or every email fails and the delivery log says the relay could not be
reached. If your `networkPolicy.extraEgress` already has a rule for the auth pod's relay, its
`podSelector` picks the auth pod alone. Widen it to the functions pod too:

```yaml
networkPolicy:
  extraEgress:
    podSelector:
      matchExpressions:
        - { key: app.kubernetes.io/component, operator: In, values: [supabase-auth, supabase-functions] }
    policyTypes: [Egress]
    egress:
      - to: [{ ipBlock: { cidr: 203.0.113.25/32 } }]
        ports: [{ protocol: TCP, port: 587 }]
```

The same widening lets the functions pod reach a webhook's host, as the section above says. The
chart writes no egress rule for the relay itself.

Use **Email a test** on the same tab to check the whole path. It sends one message to your own
address and shows how it went. A site without NetworkPolicies has nothing else to do.

### From 1.8.0, System's Logs tab reads Loki through the functions pod

An Administrator can now read a service's recent log lines on **System**, on the **Logs** tab, and
each new read is recorded in the Audit Trail. The upgrade changes nothing a site must act on.

**The functions pod reads the Loki that Grafana reads.** With the chart's own Loki
(`observability.enabled`, on by default) the chart opens that path. Where `grafana.lokiUrl` names a
Loki of your own, and `networkPolicy.enabled` is on, the functions pod needs a rule to reach it.
Without one the tab cannot read. Add the rule to `networkPolicy.extraEgress`:

```yaml
networkPolicy:
  extraEgress:
    podSelector:
      matchLabels:
        app.kubernetes.io/component: supabase-functions
    policyTypes: [Egress]
    egress:
      - to: [{ ipBlock: { cidr: 203.0.113.30/32 } }]
        ports: [{ protocol: TCP, port: 3100 }]
```

If `extraEgress` already holds a rule, widen its `podSelector` as
[*alerts can be emailed*](#from-180-alerts-can-be-emailed) shows, and add this rule beside it. With no
Loki at all, the tab says observability is off. A site without NetworkPolicies has nothing to do.

### From 1.8.0, the Directory page is called System

The dashboard page that lists Aber's services is now called **System**. Its address is `/system`,
and each tab's address is under it, such as `/system/ingestion`.

Old links and bookmarks still work. `/directory` and each of its tab addresses open the same view
of System, with its sort order and other settings.

Nothing else is renamed. The database and the API keep their names, such as `directory_services`.
So does the Factory+ Directory, at `/ping` and `/v1/`.

### From 1.8.0, the metric catalog can hold derived metrics

The **Metrics** page has a new **Derived** tab. A derived metric is one Aber computes from others,
such as parts per hour from a part counter. It is a row of `metric_catalog` with a new `derivation`
column, which is `null` for every metric you have. The upgrade adds the column and changes no row.

Check any client that reads the catalog from `/rest/v1/metric_catalog`:

- **A response has a new `derivation` key.** It is `null` for a measured metric.
- **Skip a row whose `derivation` is not null** when you build a schema or a device's list of
  metrics. No device publishes a derived metric, and it has no semantic id. The dashboard's schema
  builder already leaves them out.
- **Ingestion drops a reading a device publishes under a derived metric's name.** It drops it
  whatever the device's conformance policy, writes no telemetry for it, and records a `derived_name`
  finding in the Audit Trail. `aber_ingestion_derived_name_dropped_total` counts them. A new derived
  metric takes effect within a minute. The catalog refuses a derived metric named like one a device
  has declared, so no reading a device sends today is dropped by the upgrade.

### From 1.8.0, the database keeps automations

From 1.8.0, the platform database keeps automations: rules that raise an alert when a device's
reading goes above or below a number. The upgrade adds three empty tables and changes nothing a
site must act on. A Shopfloor Manager or an Administrator writes them on the Automations page.

- **A device's automations follow it.** Archiving a device archives the triggers that name it, and
  an automation left with no trigger is turned off. Restoring the device brings its triggers back
  and leaves the automation off, for a person to turn on. Deleting a device removes them.
- **An alert ends with its automation.** Turning one off, or deleting it, resolves the alerts it
  raised. So does archiving or deleting the device they were about.
- **A metric an automation watches cannot be deleted** from the metric catalogue. Delete the
  automation first, or deprecate the metric.
- **The file's format** is described by a JSON Schema the dashboard serves at
  `/json-schema/automations.schema.json`. VS Code's YAML extension can read it.

Grafana's own alert rules are untouched.

### From 1.8.0, automations are written on the Automations page

From 1.8.0 the dashboard has an **Automations** page. It has a group of its own in the sidebar,
after the group that ends with **Vocabulary**. Everyone who signs in can read it. An Administrator
or a Shopfloor Manager writes. There is nothing to run when you upgrade.

- **An automation is written as YAML**, in the page's editor or in a file you upload. The page shows
  what a file would change before it changes anything. An upload never deletes.
- **Export** downloads one automation, some or all as `automations.yaml`. A file moved to another
  site needs its device ids changed first, because each site's devices have ids of their own.
- **The editor loads only when the page opens.** No other page gets heavier.
- **A proxy with its own Content-Security-Policy needs no new `style-src`.** The editor draws its
  styles in a shadow root, which the dashboard's policy already allows. Allowing `'unsafe-inline'`
  styles is not needed.

### From 1.8.0, the database evaluates automations

From 1.8.0, the platform database evaluates the automations on the Automations page. The upgrade
adds one table and a job, `evaluate_automations`, that runs every minute. With no automation, the
job reads nothing and changes nothing.

- **An automation's alert is a platform alert.** It appears in the alert counter and in History's
  **Alerts** tab, and it can be acknowledged, suppressed and sent to a webhook, as Grafana's alerts
  can. It has no rule in Grafana, so the counter and the device's drawer do not link there.
- **A breach fires after its `for`, judged once a minute.** A `for` of 30 seconds fires at the next
  minute that finds it held. An alert resolves at the first minute the value is back inside.
- **If the historian cannot be read, nothing is fired or resolved.** The database raises one alert,
  **Automations Not Evaluated**, and the first minute that reads again resolves it. Alerts already
  firing stay as they were, and get no reminder meanwhile.
- **While an automation's alert fires,** an open dashboard reads the alert counter again each minute.

There is nothing to run. Grafana's own alert rules are untouched.

### From 1.8.0, History draws a derived metric, and an automation can read one

From 1.8.0, Aber computes a derived metric when it is read. The upgrade adds three functions and changes
no row.

- **History** offers each derived metric on a device that reports all its inputs, and draws it with a
  *derived* tag. The Devices drawer lists its current value.
- **Export leaves it out.** A derived metric is not a reading. Export its inputs.
- **An automation on a derived metric now fires,** as it does on any metric (see
  [*the database evaluates automations*](#from-180-the-database-evaluates-automations)). A rate or a
  share is read over the last hour, and a sum at the last whole minute. Automations are new in 1.8.0,
  so no site has one before the upgrade.
- **A client that reads the AAS export** now finds a `DerivedMetrics` submodel on each device that
  reports every input of a derived metric. Its properties have no `semanticId`, and the export counts
  them as unmapped.
- **New API calls** are `/rest/v1/rpc/derived_series` and `/rest/v1/rpc/derived_current`, for every
  signed-in role. Grafana cannot call them.

The i3X service serves no derived metric.

### From 1.8.0, the historian counts its older readings for History's Overview

History's Overview, new in 1.8.0, shows where readings arrived. It reads two new rollups on the
historian, which count each device's readings every 5 minutes and every hour. The upgrade creates
them empty, and the historian fills them in the background. Nothing waits for it.

- **The last 25 hours** are counted within a few minutes of the upgrade.
- **Older history is counted in the background, every 2 minutes.** Each run counts six more hours
  of the 5-minute rollup and a week more of the hourly one.
  - **The hourly one reaches back as far as your hourly rollup** (5 years by default). At the storage
    basis, 1,000 devices of 10 metrics, it fills in about 9 hours.
  - **The 5-minute one reaches back as far as your 1-minute rollup** (180 days by default). At the
    storage basis it fills in about a day.
  - A smaller site takes less. A window older than the 5-minute one reaches is shown in hours.
- **Until then, Overview hatches the older part of a window** and says so, for example
  "Coverage before 3 Oct is still being computed". The Device tab's charts read the existing rollups
  and are complete at once.

The rollups use about a tenth of the space of `telemetry_5m`. Nothing needs setting.

### From 1.8.0, a backup can include Grafana's saved dashboards

A dashboard saved in Grafana is kept in Grafana's own database and nowhere else. That covers a copy
of a platform dashboard, and any dashboard made there. Alert rules, silences and contact points made
in Grafana are kept there too. From 1.8.0 a backup can include that database. It is off by default,
so the upgrade changes nothing until you turn it on.

To turn it on, set it in `site.yaml`, then run `helm upgrade` with the same values:

```yaml
backup:
  includeGrafana: true
```

It needs the backup service (`backupService.enabled`) and Grafana's volume
(`grafana.persistence.enabled`, on by default). Then take a backup on the **Backups** page. Its
**Holds** column names **Grafana**.

**On a cluster of more than one node, the backup service must then run on Grafana's node.** Grafana's
volume can be attached to one node at a time, so the backup service is placed beside it. If it
cannot be, it stays Pending and takes no backups. That is why the setting is off by default. Check
that it started:

```bash
kubectl -n aber rollout status deploy/backup-service
```

If it stays Pending, turn the setting off again. Grafana's volume is then on another node than a
volume the backup already includes. Restoring Grafana's volume is one step of the runbook in
[`supabase/README.md`](../../supabase/README.md), *Backup and Recovery*.

### From 1.9.0, a device or a gateway cannot have a blank name

Before you upgrade, check that no device or gateway has an empty name or a name of spaces. The
database now refuses one (migration `0284`).

Most sites have none. A script, an import or an API client that wrote an empty name may have left one.
Run this. No rows means you can upgrade:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT 'device' AS kind, id, sparkplug_id, name FROM public.devices WHERE btrim(name) = ''
   UNION ALL
   SELECT 'gateway', id, sparkplug_id, name FROM public.gateways WHERE btrim(name) = ''
   ORDER BY 1, 2;"
```

Give each row a name, or delete it if it was a mistake. Open it on the **Devices** or **Gateways**
page and choose **Edit Details**. Then upgrade.

If you upgrade first, db-init stops at `0284` and does not apply the migrations after it. Its log
names each row, with its table, id and Sparkplug id. Name them, then run `helm upgrade` again with the
same values. Nothing is renamed for you, because only you know what each one is.

An API client that writes a blank name now gets HTTP 400, naming `devices_name_not_blank` or
`gateways_name_not_blank`. The dashboard says "Give the device a name" or "Give the gateway a name".

### From 1.9.0, a setting that counts days, hours or seconds takes whole numbers

Nine number settings now take whole numbers only: a part number such as 1.5 is refused. Settings are
on the **Settings** page. They are:

- **Retention:** **Alert history kept for (days)** and **Longest suppression window (days)**.
- **Approvals:** **Open proposals allowed per person**, **Open proposal expires after (days)** and
  **Closed proposals kept for (days)**.
- **Cold Storage:** **Archive chunks older than (days)**.
- **History:** **Longest export (days)**.
- **Notifications:** **Remind every (hours)**.
- **Audit Trail:** **Refresh interval (seconds)**.

**Minimum spacing between cells on an area plan** is a fraction of the plan, and still takes one.

A part value you saved before is rounded down when you upgrade, never below the setting's minimum.
Nothing needs doing. To see before upgrading whether any setting holds one, run this. No rows means
nothing changes:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT key, value FROM public.system_settings
     WHERE key IN ('alerts.retention_days', 'alerts.suppression_max_days', 'archive.tier_after_days',
                   'history.export_max_days', 'notifications.reminder_hours', 'proposals.max_open_per_person',
                   'proposals.open_expiry_days', 'proposals.retention_days', 'ui.audit_trail_poll_seconds')
       AND (value #>> '{}')::numeric <> trunc((value #>> '{}')::numeric) ORDER BY key;"
```

db-init's log names each value it rounds, as `0285: <key> held 1.5 and now holds 1`. Each is also a
change in the Audit Trail, from the migration. A saved 10.5 in **Open proposals allowed per person**
stopped every proposal in 1.8.x. It becomes 10.

An API client that writes a part value to one of them now gets HTTP 400, with `<key> must be a whole
number`, followed by `of days`, `of hours` or `of seconds` where the key ends in one.

### From 1.9.0, a credential revoked by a change of a gateway's type is asked for again

Changing a gateway's type to or from Remote disables the broker credential the old type held. On
1.8.x, if the credential service could not be reached at that moment, nothing asked again. The
broker account stayed enabled, and the dashboard still said **Revoked**. Anything that held the old
password could still connect as that gateway.

From 1.9.0, Aber asks again every 15 minutes until the broker confirms. It stops if the gateway has
been issued a new credential, or has enrolled, since the change, so the new credential is never
disabled. Nothing needs setting.

Aber does not go back to a change made on 1.8.x, because nothing recorded whether its call landed.
To check a gateway whose type you changed:

1. Open **Access Control** and its **Broker credentials** tab.
2. Find the gateway. If **Credential** says **Revoked** and **Broker** says **Active**, the old
   account still works.
3. Issue the gateway a new credential. Use **Generate Broker Credential** on Gateways for a Host,
   Simulated or Third-party gateway. The new password replaces the old.
4. For a Remote gateway, use **Set Up Gateway**, and enrol the appliance again with the install
   command or bundle it gives. The new password replaces the old once the appliance enrols. Until
   then, **Broker** stays **Active**.

### From 1.9.0, an area or a cell cannot have a blank name

Before you upgrade, check that no area or cell has an empty name or a name of spaces. The database
now refuses one (migration `0291`).

Most sites have none. The dashboard refuses a blank name, but its New Cell dialog accepted a name of
spaces until 1.8.0. A cell made then, a script, an import or an API client can have left one. Run
this. No rows means you can upgrade:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT 'area' AS kind, id, created_at, name FROM public.areas WHERE btrim(name) = ''
   UNION ALL
   SELECT 'cell', id, created_at, name FROM public.cells WHERE btrim(name) = ''
   ORDER BY 1, 2;"
```

Give each row a name, or delete it if it was a mistake. Open it on the **Areas** or **Cells** page and
choose **Edit Details**. Then upgrade.

If you upgrade first, db-init stops at `0291` and does not apply the migrations after it. Its log
names each row, with its table, id and the date it was made. Name them, then run `helm upgrade`
again with the same values. Nothing is renamed for you, because only you know what each one is.

An API client that writes a blank name now gets HTTP 400, naming `areas_name_not_blank` or
`cells_name_not_blank`. The dashboard already says "Give the area a name" or "Give the cell a name".

### From 1.9.0, a device can follow its gateway's location

A device now has four locations: **Follow Gateway**, a cell, Area-Wide and Site-Wide. Follow Gateway
takes whatever place the device's gateway has, and moves when the gateway does. There is nothing to
run. The upgrade moves the devices that need it (migration `0293`).

**What moves.** Until now, **In a cell** with no cell chosen meant "inherit from the gateway", and it
reached only the gateway's cell. A device behind an Area-Wide or Site-Wide gateway showed as
Unassigned. The upgrade turns every device that was In a cell with no cell into **Follow Gateway**:

- Where its gateway is in a cell, the device stays in that cell. Nothing you can see changes.
- Where its gateway is Area-Wide or Site-Wide, the device leaves **Unassigned** for that place.
- Where its gateway has no location, or it has no gateway, the device stays Unassigned.

A device with a cell of its own, or marked Area-Wide or Site-Wide, is not touched. It keeps its place
whatever its gateway does. Each move is a row in the Audit Trail, made by `migration`.

**To see how many devices move, run this before you upgrade.** Your site's number is yours, and these
notes cannot know it. The upgrade also prints it in db-init's log, as a line that starts `0293:`.

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT count(*) AS devices_to_move,
          count(*) FILTER (WHERE g.cell_id IS NOT NULL) AS in_its_gateways_cell,
          count(*) FILTER (WHERE g.location_scope = 'area_wide') AS area_wide_with_its_gateway,
          count(*) FILTER (WHERE g.location_scope = 'site_wide') AS site_wide_with_its_gateway
     FROM public.devices d LEFT JOIN public.gateways g ON g.id = d.gateway_id
    WHERE d.location_scope = 'cell' AND d.cell_id IS NULL;"
```

**If an API client or a script writes a device's location,** change it before you upgrade. Each of
these is now refused with HTTP 400:

- A request that writes `cell_id` alone, for a new device or one that follows its gateway, fails
  `devices_follow_gateway_has_no_place`. A device that follows its gateway has no cell. Send
  `location_scope` as `cell` with the `cell_id`.
- `location_scope` of `cell` with no `cell_id` fails `devices_cell_scope_names_a_cell`. To follow the
  gateway, send `gateway`, with no cell and no area.
- `/rest/v1/rpc/relocate_devices` and the `approve-quarantine` function refuse a move or an approval
  with `location_scope` of `cell` and no `cell_id`. On 1.8.x it meant no cell of the device's own.
  Send `gateway` instead.

The dashboard already sends all three. A device you create without a location follows its gateway.

**Where the answer shows.** `device_locations` has three new values of `location_source`:
`followed_cell`, `followed_area` and `followed_site`. A program that reads the view and switches on
the value must treat them as the place they follow. `inherited` is no longer given: a device that
took its gateway's cell now reads `followed_cell`. The Unified Namespace topic of a device that
follows its gateway is made from the gateway's place, so it changes when the gateway moves. A device
that leaves Unassigned starts to publish under a topic, if the bridge is on.

### From 1.9.0, History marks a text or flag bucket older than the raw readings

From 1.9.0, a History chart of a text or a flag older than the raw readings marks each bucket that
held more than one value. Before, such a chart showed only each bucket's last value. Pointing at a
marked text says **more than one value in this bucket**, without a count, and a marked flag says
**both values in this bucket**.

The marks come from three new summaries on the historian: `telemetry_state_1m`, `_5m` and `_1h`.
`helm upgrade` creates them in its `timescaledb-maintenance` step, before db-init, as it creates the
other summaries. So upgrade the whole release, historian included. If only the platform database
is upgraded, History's Device, Cell and Metric tabs fail to load a window older than the raw
readings that holds a text or a flag.

**The marks start from the upgrade.** The summaries are built from the raw readings, so on the day
of the upgrade they reach back as far as the raw readings do, 14 days by default
(`timescaledb.retention.retainFor`). An older bucket gets no mark, even if it held more than one
value. Nothing goes back to fill them from the hourly summaries you already hold.

They fill in the background:

- **The last 25 hours** fill within minutes, as the other summaries' refresh does.
- **Older raw readings** fill six hours at a time, every 2 minutes, until they reach the oldest raw
  reading. That is about two hours for 14 days. The historian's log says
  `backfill_state_rollups: the state rollups reach raw telemetry's oldest hour` when it is done.

To see how far it has got, run this. `done` is true once it has reached the oldest raw reading:

```bash
kubectl -n aber exec -i statefulset/timescaledb -- psql -U postgres -d postgres -c \
  "SELECT reached, done, chunk_ms FROM public.state_rollup_backfill;"
```

**They take disk space.** On a site where most metrics are texts or flags, the 1-minute summary
holds about 70% as many rows as `telemetry_1m`. On a site of mostly numbers, it holds the share
that the texts and flags make up. They follow the retention and compression settings the other
summaries have (`timescaledb.rollups.*`), so there is no new setting. The 1-minute summary's
refresh reads the raw readings a second time, which roughly doubles that read.

### From 1.9.0, a revocation is asked until the broker confirms it

Archiving a gateway, deleting it, changing its type to or from Remote, and setting a Remote gateway up
again each end its broker credential. Aber now asks the broker to disable the account until the broker
confirms it, every 15 minutes, whatever the gateway's type. It keeps asking after the gateway is
archived or deleted, and when the credential service is not configured yet (migrations `0311` and
`0312`).

#### What to check after you upgrade

1. Wait 15 minutes after the upgrade. In that time Aber asks the broker again for every revocation it
   has a record of, and for every archived gateway that ever held a credential.
2. Sign in as an Administrator and open **Access Control › Broker credentials**.
3. Look for a **Broker** column that reads **Active** for a gateway that is archived, or whose
   **Credential** reads **Revoked**. If one stays Active, the credential service cannot be reached:
   check that it is running.
4. Look for a gateway that is not archived and whose type changed to or from Remote before the
   upgrade. If its account is Active and the gateway should not be connecting, give it a new
   credential. Use **Generate Broker Credential**, or **Re-issue Setup** for a Remote gateway. Either
   replaces the old password.
5. Look for accounts marked **No gateway**. They belong to gateways deleted before the upgrade, which
   Aber has no record of. List them with `node scripts/revoke-orphaned-broker-accounts.mjs`, and
   disable them with `--yes`. The script never deletes an account.

#### What changes

- **Re-issue Setup** for an enrolled gateway disables the old appliance's broker account at once. The
  new appliance is given a new password when it enrols. The drawer now offers Re-issue Setup for an
  enrolled gateway that is offline or stale, after you type its name. It is never offered while the
  gateway is online.
- **Changing a gateway's type away from Remote** removes its appliance's deploy key from the forge, as
  archiving does. The repository is kept. Set the gateway up again to give a new appliance a key.
- **An archived gateway's Credential reads Revoked** while Aber is still asking the broker. It used to
  flip back to Issued while a failed request waited to be asked again.

A script of your own that reads `gateway_revocation_requests` should expect `request_id` to be empty
for a revocation that could not be asked yet. A deleted gateway's revocation is kept in
`deleted_gateway_revocations` until the broker confirms it. Nothing needs doing before you upgrade.

### From 1.9.0, flow sync starts on an appliance the install command set up

On a Remote gateway set up with the install command, the appliance's `flow-sync` service never
started. It restarted in a loop, logging *Cannot find module '/bundle/flow-sync.mjs'*. So a flow
approved in the forge never reached that appliance, its `appliance` branch got no reports, and the
drawer's convergence rows stayed empty. Telemetry was not affected.

The cause was the folder's permissions. `flow-sync` runs as user 1000, and it mounted the whole
`/opt/aber-gateway` folder, which the platform playbook makes root's with mode `0750`. It now mounts
only its own script. A bundle you copied by hand was usually not affected, because you own the
folder you copied. A gateway first set up on 1.9.0 is not affected.

Nothing needs doing before you upgrade. The fix reaches an appliance when it converges to the
platform at `v1.9.0`. An appliance converges to the tag in its gateway's `platform.yml`, and only a
pull request moves that tag. An affected appliance cannot fetch the pull request, because `flow-sync`
is what fetches it, so it stays on the tag it enrolled with. After the upgrade, do this once for each
such gateway:

1. In the forge, change `tag` in the gateway's `platform.yml` to `v1.9.0` by pull request, and merge
   it. Do this first: without it, the appliance goes back to its old tag at the next converge, and
   `flow-sync` stops again. Another Administrator approves that pull request: a gateway's `main` needs
   one Administrator's approval, and the forge never lets an author approve their own. On a site with
   one Administrator, add a second on **Access Control** (**Add Person**), approve as them in a private
   window, merge, then **Remove Access**.
2. On the appliance, set the tag it converges to until `flow-sync` has fetched, and converge:

   ```bash
   R=/var/lib/aber-gateway/data/gitops/repository.json
   sudo jq '.platform_tag = "v1.9.0"' "$R" > /tmp/repository.json
   sudo cp /tmp/repository.json "$R"
   rm /tmp/repository.json
   sudo systemctl start aber-gateway-converge
   ```

The converge installs the new compose file and starts `flow-sync`. Within five minutes, `flow-sync`
fetches the gateway's repository, deploys any flow approved while it was down, and the gateway's
`appliance` branch gets its first report. From then on the appliance takes its tag from
`platform.yml`, as every other does. To check it is running:

```bash
sudo docker logs --tail 20 aber-gateway-flow-sync
```

### From 1.9.0, the dashboard's and Node-RED's images are built with `licenses/`

The release's images need nothing. A site that builds Aber's images itself adds one flag to two
builds, the dashboard's and Node-RED's. That is an arm64 or air-gapped site following
[*Images you must build*](../../deploy/k8s/README.md#images-you-must-build). Run both builds from the
repository root, with `NS` and `V` set as that section sets them:

```bash
docker build -f node-red/Dockerfile --build-context licenses=./licenses \
                                                -t $NS/node-red:$V node-red
docker build -f frontend/Dockerfile --build-arg VITE_RUNTIME_CONFIG=true \
                                    --build-arg VITE_APP_VERSION=$V \
                                    --build-context help=./help \
                                    --build-context licenses=./licenses \
                                                -t $NS/frontend:$V frontend
```

Without `--build-context licenses=./licenses`, the build stops with `pull access denied` for
`licenses`. Both images now list the licences of their operating system's packages under
`/usr/share/licenses/`, as every Alpine-based image Aber publishes does
([`NOTICE.md`](../../NOTICE.md)). The script that writes the list is in `licenses/`.

### From 1.9.0, `aber_ingestion_messages_total` is labelled by gateway

From 1.9.0, `aber_ingestion_messages_total` carries an `edge_node` label beside `msg_type`. It is one series
for each gateway and message type, where it was one for each message type. Aber's own alert rules and its
System page add the series up, so they read as before. No Grafana dashboard the chart ships reads it.
There is nothing to run.

Check any panel, alert rule or recording rule of your own that reads the counter. One that does not add
the series up now answers once for each gateway, where it answered once for each message type:

```promql
# Before: one line for each message type. Now: one for each gateway and type.
rate(aber_ingestion_messages_total{msg_type="ddata"}[5m])

# The stack's rate, as before:
sum(rate(aber_ingestion_messages_total{msg_type="ddata"}[5m]))
```

- **An alert that reads the series one by one changes meaning.** A rule such as
  `rate(aber_ingestion_messages_total[5m]) == 0` now fires for each gateway that goes quiet, and no
  longer for the daemon as a whole. Wrap it in `sum(...)` for the stack, or keep it for each gateway on
  purpose with `sum by (edge_node) (...)`.
- **A query that names the type is unchanged.** `{msg_type="ddata"}` still selects. Add `sum` or
  `sum by (msg_type)` around it.
- **A script that reads the exposition line by line** sees a label it did not before. A line is
  `aber_ingestion_messages_total{edge_node="gwy…",msg_type="ddata"} 12.0`, the labels in name order, so
  match the `msg_type` by name and add up every edge node.
- **Storage grows by one series for each gateway and message type**, which is a few hundred on a site of
  a hundred gateways.

The first gap in a gateway's sequence numbers is also counted now. The daemon makes
`aber_ingestion_sequence_gaps_total` and `aber_ingestion_sequence_messages_missed_total` for a gateway at
zero when it counts its first message, where they were made at its first gap and showed no increase for it.
The **Sparkplug Message Loss** rule can fire on a gateway's first gap after the daemon starts.

### From 1.9.0, a device's nameplate no longer carries ConnectionMethod or Status

From 1.9.0, the Digital Nameplate of a device's AAS export has no `ConnectionMethod` and no `Status`.
There is nothing to run, and no row changes. The shell that the `aas-api` function serves is built the
same way, so it loses both too.

- **`ConnectionMethod` said nothing true about the asset.** Every device reaches Aber over Sparkplug B,
  so the value was always that, or empty. A device admitted from Quarantine had none, and its nameplate
  still carried the empty element.
- **`Status` was a live state frozen into a file.** It copied the device's `status`, ONLINE or OFFLINE,
  as it was when the file was saved. It was also not the state the Devices page shows. A device that had
  never connected read OFFLINE, and a quarantined device read ONLINE.

Neither moves into another submodel. The nameplate keeps its IDTA elements, `AssetSparkplugId`,
`EdgeGatewayName` and `EdgeGatewaySparkplugId`.

**If a program reads either element,** stop reading it. A request to `aas-api` for either one by its path
gets HTTP 404, as for any element the shell does not have. Nothing replaces `ConnectionMethod`. To read
a device's state live, ask i3X, which gives each value a quality as it is read, or read `status` on
`/rest/v1/devices`.

A file exported before the upgrade keeps the two elements it was saved with.

### From 1.9.0, a schema's Submodel ids follow its lineage and carry its version

A device's AAS Submodels for a schema no longer change id when you publish a new version of the
schema. Each also says which version made it. There is nothing to run. The upgrade fills in what it
needs (migration `0298`). Read this if an ERP, PLM or MES, or an AAS server you load shells into,
holds a Submodel id.

**Which ids move.** Until 1.9.0 a Submodel's id was made from the name of the schema version.
Publishing `Robot_Arm_Schema_v2` moved the Submodel of every device on it from
`<globalAssetId>/submodel/Robot_Arm_Schema/OperationalTelemetry` to
`<globalAssetId>/submodel/Robot_Arm_Schema_v2/OperationalTelemetry`. From 1.9.0 the id is made from
the name the schema's first version was built with, so:

- **A schema that was never versioned keeps the id it has.** Nothing moves, unless it shares its key
  with another schema (see below).
- **A schema that has been versioned goes back to its first id**, the one its first export carried.
  `.../submodel/Robot_Arm_Schema/OperationalTelemetry`, whichever version is in force.
- **A publish leaves the id where it was from now on.** Each Submodel's `administration.version` is
  the schema's version, as a string: `"2"`. A consumer that cached a Submodel sees the version move.
  This applies to OperationalTelemetry and KeyPerformanceIndicators. Other Submodels carry none.
- **On a device with more than one schema, the `idShort` moves with the id.** It carries the same
  key: `Robot_Arm_Schema_v2_OperationalTelemetry` becomes `Robot_Arm_Schema_OperationalTelemetry`.
  A consumer that finds a Submodel by its `idShort` must change too.
- **i3X names a schema's type by its first version.** A schema with no semantic id had its
  version's name as its `sourceTypeId`, which its devices carry too. It now has the first version's
  name: `Robot_Arm_Schema_v2` becomes `Robot_Arm_Schema`. An i3X client that stored it must change.

To see which schemas have more than one version, and so which devices' ids move:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT lineage_name, count(*) AS versions, max(version) AS latest
     FROM public.schemas GROUP BY lineage_root_id, lineage_name HAVING count(*) > 1
    ORDER BY lineage_name;"
```

**The AAS API answers the old ids until 1.10.0.** Both Submodel routes, `/submodels/{id}` and
`/shells/{id}/submodels/{id}`, also accept an id made from any version's name, for a schema the device
carries. They return the current Submodel, and its `id` is the new one. A client that stored an old id
keeps working. Change what you stored to the new id before 1.10.0, which removes the old ones. Only the
AAS API does this.

**A file holds only the new id.** A JSON export and an `.aasx` carry no old id, because an AAS has no
way to give one Submodel two ids. What you imported before the upgrade holds the old ids. Import the
shell again, and delete the Submodels under the old ids on the other server. `npm run
aas:push-basyx -- --replace` replaces a Submodel by its id, so from here a new publish no longer adds a
second Submodel beside the first. Without `--replace`, the script skips a Submodel whose id the server
already holds, so a new version's content reaches the server only with it.

**Two things can still change an id.**

- **A draft attached beside the version in force** has the key `<name>_v<n>` until you publish it,
  so the two Submodels differ. A draft attached alone keeps the plain key, so publishing it moves
  nothing.
- **Two schemas that map to one key** stay apart. `Robot-Arm` and `Robot_Arm` are two schemas, and
  both make the key `Robot_Arm`. The later one, in the order of its first version's id, gets the first
  eight hex digits of that id added: `Robot_Arm_1f3a9c2e`. The export counts these in
  `stats.submodel_key_clashes`. To choose a key yourself, set `device_submodels.submodel_key` on the
  attachment.

**`device_submodels.submodel_key` is an override.** It is the key in the Submodel's id, as typed, and it
survives a publish. Nothing in the dashboard sets it, so it is empty unless a script wrote it. It must
now start with a letter. A key that began with an underscore is rewritten without it by the upgrade,
and one of underscores alone is cleared. The Audit Trail records each rewrite. db-init's log gives the
number on a line with `0298:`.

**The schema list gains two columns.** `/rest/v1/schemas` returns `lineage_name` and `lineage_root_id`
on every version. They are the first version's name and id. A script that finds a schema's versions can
filter on `lineage_root_id` instead of working them out from the names. The dashboard names a schema in
Approvals, in the publish message and in the Validate Payload hint by its lineage and version once:
`Robot_Arm_Schema v2`.

### From 1.9.0, an automation's alert says the unit of its reading

An alert raised by an automation now says the unit of a measured reading, as History does. For a
temperature in `CELSIUS` it said "Lathe 3: Spindle/BEARING_TEMPERATURE is 82.5, above 80 for 5m". It now
says "Lathe 3: Spindle/BEARING_TEMPERATURE is 82.5 °C, above 80 °C for 5m". A percentage stands against
the number ("42%"), and a unit with no symbol is printed as its code.

This is the alert's `summary`: the alert counter, **History**'s Alerts tab, an alert's tooltip on
Devices and the Site Map, the **What** line of an email and the `summary` of a webhook's message. Its `labels` and `values` are unchanged. The
metric is still its name, and `values.value` and `values.threshold` are still numbers.

If a script reads the number out of an automation alert's `summary`, read `values.value` instead. A
pattern such as `is ([0-9.]+),` no longer matches a reading that has a unit.

An alert that is firing when you upgrade keeps the text it started with. The next one says the unit.

### From 1.9.0, a schema is exported as YAML and Download JSON is gone

On the Schemas page, a schema's one export is now **Export YAML** in its drawer. **Export** in the
toolbar saves the schemas ticked, or every schema in force, as `device-schemas.yaml`. **Upload** reads
the file back, here or on another site. The detail dialog no longer has a **Download JSON** button.

#### What to do

If you open a schema's definition in a JSON Schema tool, note that the YAML file is not that definition.
It names each metric by its catalogue name and holds its range. Aber builds the definition from the
catalogue when the file is uploaded.

The stored definition is still in the API. To read one version's, as JSON:

```text
GET /rest/v1/schemas?schema_name=eq.<the version's name>&select=schema_definition
```

A version's name carries its number after the first, for example `Robot_Arm_Schema_v2`.
[`docs/openapi.yaml`](../../docs/openapi.yaml) has the call, under `/rest/v1/schemas`.

### From 1.9.0, an archived gateway is refused a setup token

Asking for a setup token, an install command or a bundle for an archived gateway is now refused. Restore
the gateway first (migration `0309`).

It used to succeed. The token could not be used while the gateway was archived, but the gateway then
read **Awaiting setup**, and a restore brought it back holding a token that stayed live for up to a day.

The dashboard never offers **Set Up Gateway** for an archived gateway, so you only meet this if a script
of your own calls `issue_gateway_enrollment_token()`, or posts to the `gateway-bundle` function, for a
gateway you have archived. The function answers **400**, *That gateway is archived*. The database call
raises `invalid_parameter_value`, with *gateway X is archived; restore it before issuing a setup token*.

To set an archived gateway up again, restore it on the **Archived Entities** page or from its drawer.
Then set it up. Nothing needs doing before you upgrade.

### From 1.9.0, a restored gateway keeps its revocation stamp

Restoring an archived gateway used to clear `credential_revoked_at`, the time its broker account was
disabled. The account stayed disabled, so the record said Issued where the broker said Disabled. A restore
now leaves the stamp (migration `0308`).

What you see after you restore a gateway:

- The **Credential** column on Access Control reads **Revoked**, beside a **Broker** column that reads
  **Disabled**. The two now agree.
- A **Remote** gateway is offered **Set Up Gateway** in its drawer, as the Restore dialog says. Run it to
  give the appliance a new setup command. The appliance enrols again and is given a new credential.
- A **Host**, **Simulated** or **Third-party** gateway is offered **Generate Broker Credential**, as before.

A gateway you restored before the upgrade keeps the record it has. It reads **Issued** beside a disabled
account until you issue it a credential or set it up again.

A script of your own that reads `credential_revoked_at` and takes an empty value to mean the gateway is
active should now read an enrolment or a `CREDENTIAL_ISSUED` row after the stamp as well. The dashboard
does the same: the stamp outranks an enrolment or an issue only while it is the later one.

Nothing needs doing before you upgrade.

### From 1.9.0, a replay lane shows its machine's 3D model

A replay lane no longer holds a 3D model of its own. It shows the model of the device it was recorded
from. You do not need to do anything. The upgrade moves the models that lanes already hold (migration
`0294`).

For each replay lane that holds a model:

- **If its device has no model,** the device takes the lane's model and the lane is cleared. The model
  now shows on the device, and the lane shows it from there.
- **If its device has a model,** the lane's is cleared and the device keeps its own.
- **If a device has two lanes that both hold one,** the device takes the older lane's and the other is
  cleared.

No file is moved, copied or deleted. The file stays in the `asset-3d-models` bucket, where the lane's
upload put it, and the device's model opens and downloads from there as before. A link to it that
someone copied still works. **Remove** on the device deletes the file.

To see which lanes hold a model before you upgrade, run this. No rows means nothing moves:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT l.name AS lane, l.model_3d_path AS lane_model, m.name AS device, m.model_3d_path AS device_model
     FROM public.devices l JOIN public.devices m ON m.id = l.shadow_of
    WHERE l.model_3d_path IS NOT NULL ORDER BY 1;"
```

db-init names each lane it moves or clears in its log, and each change is a row in the Audit Trail,
written by the migration.

After the upgrade, a lane's drawer offers **View 3D Model** when its device has one, and nothing about a
model when it has none. The view is read-only, and says whose model it is. To change a model, open the
device it was recorded from.

Two things refuse a model on a lane from now on. An API client that sets `model_3d_path` on a lane gets
HTTP 400, naming `devices_a_replay_lane_has_no_model`. A client that uploads a file to
`asset-3d-models/<lane id>/...` is refused by the storage policy. Upload to the device instead.

A lane's AAS export carries no 3D model, because the lane has none. Export the device.

### From 1.9.0, `devices.connection_method` is deprecated

From 1.9.0, the dashboard no longer sends a device's connection method, and nothing in Aber uses the
column. It still works in 1.9.x, and it is removed no sooner than 1.10.0. There is nothing to run.

- **The dashboard stops writing it.** The Devices form, the dialog that approves a device from
  Quarantine and a change proposal for a device no longer carry it. Saving a device leaves the stored
  value as it is.
- **The REST API still accepts it.** `/rest/v1/devices` reads and writes `connection_method`, and
  `docs/openapi.yaml` marks it deprecated. A change proposal that names it is still applied when it is
  approved. The Audit Trail still files a change to it as Configuration.
- **It is removed no sooner than 1.10.0.** Change any script that reads or writes it before then.
  Nothing replaces it: the value was always Sparkplug B, or empty, so a script that reads it learns
  nothing.
- **Its value no longer reaches the AAS export.** See [*a device's nameplate no longer carries
  ConnectionMethod or Status*](upgrading.md#from-190-a-devices-nameplate-no-longer-carries-connectionmethod-or-status).

### From 1.9.0, four ISO 22400 KPIs are deprecated

From 1.9.0, `UTILIZATION`, `SCRAP_RATIO`, `MTBF` and `MTTR` are deprecated in the ISO 22400 vocabulary. They
still work, and they are removed no sooner than 1.10.0. There is nothing to run.

- **The Vocabulary page marks them.** The ISO 22400 tab says **deprecated** on each, and the line under its
  tooltip says why. `UTILIZATION` is not an ISO 22400 KPI, and its description now says so. No free
  source publishes the formulas of the other three.
- **They stay until a later release removes them.** The four rows, their groups (`Quality`, `Utilization`
  and `Maintenance`) and the example metrics that use them are all still there. Add Metric still offers them.
- **Your metrics are not changed.** An id is only a value, so a metric that carries one of these ids keeps
  it after they are removed too. Its ConceptDescription in an AAS export then takes the catalog's
  description, as it does for any id no vocabulary defines.
- **What replaces them is an import.** A site that owns ISO 22400-2 can import it on the Vocabulary page,
  with its licence recorded. Its concepts carry the ids your file gives them, not these, so the import
  does not define a metric that keeps one of these ids. To have it defined by the import, give the metric
  the imported concept's id in **Edit** on the Metrics page, and add the old id as a further id if a
  consumer matches on it. Do that before they are removed if you want its definition to stay a
  vocabulary's own.
- **A script that reads `/rest/v1/iso22400_vocabulary`** gets a `deprecated_reason` on each row: the reason
  for these four, and null for the other four. `docs/openapi.yaml` marks the four deprecated. They are not
  the OEE KPIs: `AVAILABILITY`, `EFFECTIVENESS`, `QUALITY` and `OEE` stay, cited to OPC 40501-1.

### From 1.9.0, a device's metric groups go by one name

The Devices page called a device's metric groups **Type**, **Classification** and **Device Type**.
They are now **Metric groups** everywhere: the roster's column, the filter, the details panel's row
and the line in **Edit Details**. You do not need to do anything.

Two findings were listed among the groups: **Unmodelled** and **Out of vocabulary**. They are not
groups, so they have moved:

- **In the roster,** they are warning badges in the **Status** column. In the details panel, they are
  warning badges beside the state.
- **In the filters,** **Out of vocabulary** joins **Publishing unmodelled metrics** in **Status**, and
  **Needs attention** now counts it.

A link or a bookmark that used the old filter still works. Opening it rewrites the address once:

| Old link | Opens |
| :--- | :--- |
| `/devices?type=Axes` | **Metric groups** on **Axes**, as `/devices?group=Axes` |
| `/devices?type=Unmodelled` | **Status** on **Publishing unmodelled metrics** |
| `/devices?type=Out of vocabulary` | **Status** on **Out of vocabulary** |

A bookmark that sorted by the old column (`?sort=type`) opens in the usual order. Sort by **Metric
groups** again to save a new one.

### From 1.9.0, an export saves a derived metric's values

From 1.9.0, **Export CSV** on History saves a derived metric's values. 1.8.0 left it out and said to export
its inputs. The upgrade declares one function again, adds one it calls, and changes no row. There is
nothing to run.

- **Every tab that exports offers it:** Device, Overview, Cell, Area and Metric. A derived metric has no
  readings, so its rows are its values for each bucket of the resolution you choose. With **Raw samples**
  they come at 1 minute, in the same file as the raw readings.
- **The file keeps its five columns.** Each derived metric has a comment row that starts with `# DERIVED:` and
  gives its definition. A time in state is a fraction from 0 to 1, with the unit `% of the time`.
- **A script that calls `/rest/v1/rpc/export_telemetry`** finds a new `derived` list in the document. It is
  empty when no derived metric was asked for, and nothing else in the document changes.
- **The Audit Trail** names each derived metric exported, with its definition.
- **The limits are the same:** at most 14 days (or what **Settings** says) and 50,000 rows, derived rows
  included.

### From 1.9.0, a metric can carry more than one semantic id

From 1.9.0, a metric can carry further semantic ids beside its own. The upgrade adds a table and a view and
changes no row. There is nothing to run, and nothing changes in an export until an Administrator adds one.

- **In the dashboard,** **Edit** on the Metrics page lists a metric's **Further Semantic IDs**. Add one when a
  submodel template names a quantity by an id other than the one the metric was named from. The metric keeps its
  own id.
- **In an AAS export,** a metric with further ids has them as `supplementalSemanticIds` on its Property, beside
  its `semanticId`, and a ConceptDescription for each. A metric with none exports as before. A consumer that
  matches on `semanticId` alone sees what it saw.
- **The Digital Nameplate** is also filled from a metric that carries one of its six OPC 40001 Machinery ids as
  a further id. A metric that carries the id as its own still answers first.
- **`metric_catalog.semantic_id` keeps its meaning.** The REST API, i3X and the device-schema documents read the
  metric's own id, as before.
- **A script that edits the catalogue** finds new routes: `/rest/v1/metric_semantic_ids` to read and write the
  further ids, and `/rest/v1/metric_semantic_id_crosswalk` to ask which metric carries an id, own or further. A
  metric carries at most 10, none equal to its own id. Clearing the own id of a metric that carries further ids is
  now refused, and says to remove them first. So is changing its own id to one of its further ids.
- **A script that reads the Audit Trail** finds a new `entity_type`, `metric_semantic_ids`, in the asset lane.
  Its rows are filed under the metric's id, so they appear with the metric's own history.
- **An edge function deployed before the database** still builds a shell, without the further ids.

### From 1.9.0, a site can import a vocabulary from AAS ConceptDescriptions

From 1.9.0, the Vocabulary page has an **Imported** tab. An Administrator can bring a vocabulary of the site's
own into it from an AAS file: an `.aasx` package, or an AAS JSON or XML environment. The upgrade adds two tables,
one column on the metric catalog, and the functions that import a vocabulary, remove one, set whether its
definitions are shared, and say which vocabulary holds an id. It imports nothing and changes no metric. There is
nothing to run.

- **Nothing changes in an export until a vocabulary is imported.** An imported concept's ConceptDescription takes
  the file's preferred name. Its definition stays out of the export, and says the file defines it, until an
  Administrator confirms on the Imported tab that the licence allows sharing it. Until then, a metric that
  carries one of the file's ids also leaves its own description out of the export, because it may copy the
  licensed text.
- **The Imported tab is for every role to read, and for an Administrator to change.** Importing, removing and
  sharing each ask for the second factor while it is required, and each change writes a row to the Audit Trail.
  Removing a vocabulary also records the change to each metric that was linked to it.
- **A metric started from an imported concept** is a local extension linked to its file. The Metrics page labels
  it by the file, such as *ISO 22400-2:2014 (site licence)*, and the Standard filter lists each published standard
  that was imported. Removing the file keeps the metric and its id and clears the link.
- **A script that reads `/rest/v1/concept_definitions`** can now find a row whose `standard` is null. It is the
  concept of an imported vocabulary whose definitions are shared. The columns are the same.
- **A script that reads the Audit Trail** finds a new `entity_type`, `site_vocabularies`, in the asset lane, with
  three new actions: `SITE_VOCABULARY_IMPORTED`, `SITE_VOCABULARY_REMOVED` and `SITE_VOCABULARY_SHARING_CHANGED`.
- **A script that reads `/rest/v1/metric_catalog`** finds a new column, `site_vocabulary_id`, null for every metric
  that was not started from an imported concept.
- **The dashboard reads the file in the browser.** It opens an `.aasx` with the `fflate` library, which the edge
  functions already use. It refuses a file over 25 MB, and a package that is larger than its limits once it is
  unpacked, and says why. The browser checks the file's SHA-256 only on a page served over HTTPS, so a dashboard
  on plain HTTP cannot import, and says so.
- **An edge function deployed before the database** still builds a shell, without the imported names.

### From 1.9.0, a quantity kind has a vocabulary

From 1.9.0, the Vocabulary page has a **QUDT** tab. It lists 1126 quantity kinds, such as `Temperature` and
`VolumeFlowRate`, from QUDT 3.5.2. An AAS export now says which QUDT unit a metric's unit is. The upgrade
adds two tables and changes no metric. There is nothing to run.

- **The kinds are offered where no other standard names the reading.** Add Metric's semantic id search
  lists them for a Custom metric and an ASHRAE 223P metric. **Edit** lists them as a further id of any
  metric that has a semantic id of its own. A metric keeps the id its standard gives it: an MTConnect `TEMPERATURE` stays MTConnect's.
- **Your metrics are not changed.** A metric that already carries a QUDT id, such as the BMS example
  readings, keeps it.
- **An export defines a kind by QUDT's own text.** It said "Temperature, as QUDT defines it." Now the
  ConceptDescription carries QUDT's description. A kind QUDT describes in no English text keeps the old
  sentence.
- **An export carries `unitId` for most units.** The free-text `unit` is unchanged, `CELSIUS`. Beside it,
  `unitId` is a reference to QUDT's unit, `http://qudt.org/vocab/unit/DEG_C`. 83 of MTConnect's 100 unit
  names have one. A script that reads a ConceptDescription's `unit` keeps working. One that rejects a
  field it does not know must accept `unitId`.
- **i3X lists a new namespace,** `http://qudt.org/vocab/quantitykind?projection=i3X`, once a metric
  carries a kind as its own id. The types of such a metric moved from the local namespace.
- **A script that reads `/rest/v1/qudt_quantity_kinds` or `/rest/v1/qudt_units`** gets QUDT's ids and labels,
  each kind's description and each unit's symbol. QUDT is under CC BY 4.0. Credit QUDT.org where you republish
  them.

### From 1.9.0, an OEE KPI cites the source it was read from

From 1.9.0, the Vocabulary page's ISO 22400 tab says where four KPIs were read from: availability,
effectiveness, quality and OEE. The source is OPC 40501-1 v1.02.0, Annex C.2.4, which is free to read. The
upgrade adds a column, `source`, and one view. There is nothing to run.

- **The four descriptions changed.** They used ISO 22400-2 names that the annex does not use, "Quality
  ratio" and "OEE index". They now say "Quality rate" and "Overall equipment effectiveness", and what the
  annex's abbreviations stand for. The formulas, the units and the semantic ids are the same. A metric that
  carries one of these ids keeps its own name and description.
- **An AAS export carries `sourceOfDefinition`** in the IEC 61360 content of a concept whose definition
  comes from a vocabulary that names a source. These are the four OEE KPIs and every QUDT quantity kind.
  A consumer that rejects a field it does not know must accept it.
- **A script that reads `/rest/v1/iso22400_vocabulary`** gets a `source` on each row: the citation for the
  four, and null for the others. `/rest/v1/concept_sources` lists every id that has one.
- **A tool that compares exports** sees the four concepts' new definitions and their `sourceOfDefinition` as a
  change. Re-baseline it.

### From 1.9.0, an AGV reading has a vocabulary

From 1.9.0, the Vocabulary page has a **VDA 5050** tab, and Add Metric has a **VDA 5050** standard. They
list the 24 readings an automated guided vehicle reports in the `state` message. One is the battery's
charge. Another says whether the vehicle is driving. The upgrade adds one table and one metric group, and
changes no metric. There is nothing to run.

- **The group `AGV` is registered.** A site that already made a group called `agv`, `Agv` or `AGV` keeps
  its own spelling. The upgrade registers nothing for it. A metric named `AGV/...` is accepted as before.
- **Your AGV metrics are not changed.** A Custom metric a site named by hand keeps its name and its
  readings. To name one after the vocabulary, add the new metric from the Vocabulary page and deprecate
  the old one. A metric's name cannot change.
- **A metric made from a field is named by its path.** `velocity.vx` becomes `AGV/velocity/vx`. The
  datatype, the semantic id and any fixed set of values are filled in. The unit is not: the VDA writes
  `m/s`, and a unit here is an MTConnect name.
- **A script that reads `/rest/v1/vda5050_vocabulary`** gets the 24 fields. Each has its path as `name`,
  its datatype and its semantic id. It has its unit and description where the schema gives them.
- **An AAS export** defines a concept carrying one of these ids by the schema's description of the field,
  where the schema gives one.
  i3X lists a new namespace, `https://aber.local/semantics/vda5050/v3.0`, once a metric carries one of the ids.

### From 1.9.0, an exported MTConnect concept is defined by MTConnect's text

From 1.9.0, an AAS export defines each MTConnect data item type by the text MTConnect publishes for it.
Before, it used the one description every live metric carrying the type agreed on. Failing that, it used
a sentence naming the type, such as "POSITION, as MTConnect defines it." The upgrade adds one column and
changes no metric. There is nothing to run.

- **What changes in a file you already export:** the `definition` of each MTConnect ConceptDescription.
  `POSITION` is now "point along an axis in a cartesian coordinate system." The ConceptDescription's id,
  name, unit and data type are the same.
- **A metric's own description is not touched.** It still shows on the Metrics page and in the shell's
  property. It no longer defines the shared concept.
- **A script that reads `/rest/v1/mtconnect_vocabulary`** finds a new `description` field. It is null
  for subtypes, units and components, and for `ELEVATION`, which MTConnect 2.7 does not describe.
- **A tool that compares exports** sees the new text as a change. Re-baseline it.

### From 1.9.1, a tag cannot stand in for a gateway's branch

An appliance deploys what its repository's `main` holds. It fetched `main` by its short name, and Git
takes a short name for a tag before a branch. So a tag named `main` decided what the appliance
deployed: its flow, and the repository's own `custom.yml`, which runs as root. No approval stood in the
way. The gateway's own key could make such a tag, and so could anybody who can write the repository,
which a Shopfloor Manager can on every gateway. The advisory is
[GHSA-84xw-m29x-9r4r](https://github.com/Harri-Llewelyn/Aber/security/advisories/GHSA-84xw-m29x-9r4r),
which also covers [who holds a gateway's repository](upgrading.md#from-191-nobody-holds-a-gateways-repository-by-name).

It is closed at both ends. The forge's end needs nothing from you. The appliance's needs one pull
request for each Remote gateway.

#### What changes by itself

Within fifteen minutes of the upgrade, the forge's sweep does this in each gateway's repository:

- **It adds two rules for tags.** Nobody can make a tag named `main` or `appliance`, in any case. A
  gateway's key can make no tag at all. Administrators and Shopfloor Managers make every other tag, and
  releases, as before.
- **It removes a tag rule of your own**, if you added one in the forge's settings. The forge admits
  whoever any rule admits, so a second rule could only let more people in.
- **It deletes a tag named `main` or `appliance`** that is already there, and the release made from it.

A new gateway gets the rules when it enrols, before its key is registered.

#### What you do for each Remote gateway

Move the gateway to this release's platform. Until you do, the forge's rules protect it, and the
appliance still reads a short name.

1. In the forge, change `tag` in the gateway's `platform.yml` to `v1.9.1` by pull request.
2. Another Administrator approves it, because the forge does not let an author approve their own. On a
   site with one Administrator, add a second on **Access Control** with **Add Person**. Approve as
   them in a private window, merge, then choose **Remove Access**.
3. The appliance converges within the hour. The drawer's **Platform** row then shows `v1.9.1`.

#### What to look at

See whether the sweep deleted a tag. The log names the repository and the commit:

```bash
kubectl -n aber logs deploy/supabase-functions --since=24h | grep 'carries a tag named'
```

No line means that no repository had one. Aber makes no such tag, so for each line:

1. Open the commit in the forge, at `<the forge>/gateways/<the repository>/commit/<the commit>`. It
   opens there although the tag is gone.
2. Compare what the appliance runs with `main`. In the gateway's drawer, use **Running vs approved**,
   and read the **Flow** row.
3. If the appliance followed the tag, its log says that the branch *no longer contains* the commit. It
   then fetches nothing more, `v1.9.1` included, and still runs the commit's own `custom.yml` every
   hour. [Remote gateways, *Troubleshooting*](remote-gateways.md#troubleshooting) says
   how to decide, and how to start it again from `main`. If you do not know the commit and it changed
   `custom.yml` or `platform.yml`, rebuild the machine: the appliance ran that as root.

If the log says a tag *could not be removed*, the sweep tries again every fifteen minutes. A tag on a
file or a folder is the one the forge's API cannot delete. Delete it on the forge's volume, with the
repository's name in place of `<repository>` and the tag's name at the end:

```bash
kubectl -n aber exec deploy/gitea -c gitea -- su-exec git \
  git -C /data/git/repositories/gateways/<repository>.git tag -d main
```

#### The forge's and Studio's doors resolve `..` in an address

Their admission step was asked about the address as it was sent, so `/../<function>` asked another
edge function whether the request was admitted. A person whose role had been removed, with a session
still open, was let through to a page that is not there. Nothing was found that it exposes. Both doors
now resolve the address first, and no page's address changes.

### From 1.9.1, nobody holds a gateway's repository by name

Enrolment makes a gateway's repository. A person can also make it in the forge first, for example with
**Use this template** for a custom gateway. The forge made that person its administrator, and nothing
took that away. So a Shopfloor Manager who had made one could merge past the Administrator's approval on
`main`, or change the rule that asks for it. A person whose role had been removed still could, with a
token of their own. They could also move the repository's default branch, which enrolment told the
appliance to follow. The advisory is
[GHSA-84xw-m29x-9r4r](https://github.com/Harri-Llewelyn/Aber/security/advisories/GHSA-84xw-m29x-9r4r),
as for [the tags](upgrading.md#from-191-a-tag-cannot-stand-in-for-a-gateways-branch).

A gateway whose repository enrolment made was not affected, unless an operator gave somebody the
repository by name.

#### What changes by itself

Within fifteen minutes of the upgrade, the forge's sweep does this in the repository of each gateway in
service, and the first of it in an archived gateway's. Enrolment does the same, before the gateway's key
is registered.

- **It removes everybody who holds the repository by name**, a person you added yourself included. What
  a person may do comes from their role.
- **It puts back what makes the approval real**, where the rule on `main` is looser:
  - no push, and no bypass list;
  - no file left unprotected;
  - at least one approval, from the `administrators` team and from nobody else;
  - an approval dismissed when the proposal changes.

  A looser setting of your own is put back too. A tighter one stays: more approvals, other required
  checks, protected files, a list of who may merge.
- **It dismisses the approvals on open proposals** where the rule asked for less than that. Approve them
  again.
- **It removes any other branch rule.** One on a single other branch, which asks what `main`'s asks,
  stays.
- **It makes `main` the default branch again.** The branch it was asks for the approval too, from then on.
- **It removes a deploy key that is not the gateway's own**, and a gateway's key from any other repository.
- **It gives a renamed repository its name back**, and turns proposals on where they were off.

The forge no longer fetches from another host or pushes to one. A migration, a pull mirror and a push mirror
are refused, in every repository of the forge, one that already stands included.

#### What you do

Nothing, unless you gave somebody a gateway's repository by name. Give that person a role on
**Access Control** instead.

#### What to look at

The log names each repository where one of these was needed:

```bash
kubectl -n aber logs deploy/supabase-functions --since=24h \
  | grep -E 'was held by|put back|admitted pushes|removed the branch rule|the default branch of|dismissed an approval|and is again|took no proposals|deploy keys are removed'
```

No line means that every repository was as enrolment makes it. For each repository named:

1. Read its commits on `main` in the forge. A change merged past the approval is still there, and where
   somebody held the repository it need not have left a looser rule. To undo one, revert it by pull
   request. If you do not know it and it changed `custom.yml` or `platform.yml`, rebuild the machine: the
   appliance ran that as root.
2. If the line says it was renamed (*was … and is again*), set the gateway up again, so that its appliance
   has the repository's own address.
3. If the line says its deploy keys are removed, it is a mirror, or it has a branch rule that cannot be
   removed. The appliance goes on running what it has. Remove the rule as
   [`supabase/README.md`](../../supabase/README.md#the-appliance-reports-on-a-branch-of-its-own-archived-migration-0104)
   says, or keep a clone of the repository and delete it. A new name is not enough: it would have its name
   back. Then set the gateway up again.
4. If the line says the default branch was another one, the appliance may have enrolled on it. Put what it
   should run on `main`, and set the gateway up again. Until then, an appliance on this release's platform
   says *REFUSING TO SYNC* and goes on running what it has. One on an earlier platform follows that
   branch, which now needs the approval.

#### What an approval does not cover

A repository made by hand arrives as its maker left it. **What `main` holds when the gateway enrols is
deployed as it is**, and nobody approved it. Read it before you set the appliance up.

### From 1.10.0, a schema names the derived metrics its devices get

Before 1.10 a derived metric was on every device that reported all its inputs. From 1.10 a device has the
derived metrics its schemas name. You choose them in the schema editor, under **Derived Metrics**.

#### What the upgrade does for you

The upgrade fills the list once, so what you see today stays. Each schema version a device uses, and each
draft, names the derived metrics whose inputs that version models. No Audit Trail entry is made.

#### What to check

Read db-init's log after the upgrade, and look for lines that start `0336:`.

1. **A device with no schema no longer has any derived metric.** The line names each device and its metrics.
   Give the device a schema that names them.
2. **A device whose schemas each model only some of the inputs loses that derived metric.** The line names
   these devices too. Add the missing inputs to one of their schemas, name the derived metric there, and
   publish the version.

The log names up to 100 devices in each line. The values are not lost. They are computed from the
readings, so they are back, with their whole past, as soon as a schema names the metric.

#### Files of schemas exported before 1.10

**Such a file takes the derived metrics away when you apply it.** It has no `derived_metrics` list, and a file
says what is saved. The preview warns you and names each one before anything is written, and the change is a
draft you can discard. Export the schemas again, and edit that file.

#### Automations, the AAS export and scripts

- **An automation you have goes on as it was.** Where none of the device's schemas names the derived metric it
  watches, the editor marks it with a warning. A new threshold on such a metric is refused.
- **The AAS export's `DerivedMetrics` submodel** holds the derived metrics the device's schemas name.
- **A script that deletes a derived metric** gets HTTP 409 while a schema names it. Deprecate it, or remove it
  from the schemas first.
- **`schemas.derived_metrics`** is a new field of the API. A schema made without it names none, and a new
  version without it takes the ones of the version before.
- **The result of `apply_device_schemas`** has `derived_metrics`, with what a changed schema gains and loses.
  Its `changes` now lists a key the file leaves out, such as a description.

### From 1.10.0, a replaced 3D model's file is deleted

Replacing a device's 3D model deletes the file it replaced, as removing a model does. A `File` URL in a
shell exported before the replacement then stops answering.

- **Files left by earlier replacements are deleted too, within the hour after the upgrade.** A new CronJob,
  `device-model-sweep`, runs every hour at 50 minutes past. It deletes each file in the `asset-3d-models`
  bucket that no device names, once the file is a day old. That includes any other file put in the bucket,
  and the model of a device that was deleted without being archived first.
- **A deleted device's last model is kept** if the device was archived before it was deleted.
- **To keep a file,** copy it out before upgrading: a backup with `backup.includeStorage` on holds it. Or
  set `deviceModelSweep.enabled: false` first. This lists what the first run deletes:

  ```bash
  kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
    "SELECT o.name, o.updated_at FROM storage.objects o WHERE o.bucket_id = 'asset-3d-models'
       AND o.updated_at <= now() - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM public.devices d WHERE d.model_3d_path = o.name)
       AND NOT EXISTS (SELECT 1 FROM public.retired_entities r
                        WHERE r.entity_type = 'devices' AND r.old_data ->> 'model_3d_path' = o.name)
       AND NOT EXISTS (SELECT 1 FROM public.change_proposals p
                        WHERE p.entity_type = 'devices' AND p.status = 'open'
                          AND p.patch ->> 'model_3d_path' = o.name) ORDER BY 1;"
  ```

- **Under NetworkPolicies of your own** beyond the chart's, admit `device-model-sweep` to `supabase-envoy`
  on port 8000. The chart's own policies already do. Without it, each run fails and deletes nothing.

### From 1.10.0, `devices.connection_method` is removed

1.9.0 deprecated a device's `connection_method` (see
[*`devices.connection_method` is deprecated*](upgrading.md#from-190-devicesconnection_method-is-deprecated)).
From 1.10.0 the column is gone (#1521). Nothing replaces it: every device reaches Aber over
Sparkplug B.

- **Stop any API client that writes or reads it before upgrading.** After the upgrade, a request
  that names it gets HTTP 400.
- **To keep its values, read them before upgrading.** The upgrade drops them with the column. This
  lists every device that holds one. No rows means none:

  ```bash
  kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
    "SELECT id, name, connection_method FROM public.devices WHERE btrim(connection_method) <> '' ORDER BY name;"
  ```

- **What the upgrade does.** Migration `0317` drops the column. db-init's log says how many devices
  held a value. There is nothing to run.
- **A change proposal that names it can no longer be approved.** A new one is refused when it is
  filed. One filed before the upgrade stays open on the **Approvals** page, and approving it is
  refused. Reject it, and ask for a new proposal without the field. Nothing is approved with the
  field left out. To list the open ones, run this before or after upgrading. No rows means none:

  ```bash
  kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
    "SELECT id, entity_id, proposed_by_email, proposed_at FROM public.change_proposals
       WHERE status = 'open' AND entity_type = 'devices' AND patch ? 'connection_method' ORDER BY proposed_at;"
  ```

- **The Audit Trail keeps its old rows.** A past change to a device's connection method still shows
  in them, and is still filed as **Configuration**.

### From 1.10.0, aas-api no longer answers a Submodel's old id

From 1.10.0, the AAS API finds a schema's Submodel by its current id only. 1.9.0 announced this in
[*a schema's Submodel ids follow its lineage and carry its version*](upgrading.md#from-190-a-schemas-submodel-ids-follow-its-lineage-and-carry-its-version).
There is nothing to run. Read this if an ERP, PLM or MES reads Submodels from the AAS API.

**Before you upgrade, move each client that stored an old id to the current one.** An old id carries
the name of a version after the first: `<globalAssetId>/submodel/Robot_Arm_Schema_v2/OperationalTelemetry`.
Since 1.9.0, that Submodel's id is `<globalAssetId>/submodel/Robot_Arm_Schema/OperationalTelemetry`.
To find the current ids, read the shell's submodel references again:
`GET /functions/v1/aas-api/shells/{aasIdentifier}/submodel-refs`, with the shell's id
base64url-encoded. The current ids already work in 1.9.x.

**After the upgrade, an old id answers 404.** Both Submodel routes, `/submodels/{submodelIdentifier}`
and `/shells/{aasIdentifier}/submodels/{submodelIdentifier}`, answer it as they answer any id the
shell does not carry. The current id is answered as before.

**Files don't change.** A JSON export and an `.aasx` have held only the current id since 1.9.0.

### From 1.10.0, a complete Digital Nameplate names its template

Read this if something reads Aber's AAS exports or `aas-api`. Nothing on the site has to be changed.

From 1.10.0, a device's `DigitalNameplate` submodel carries
`https://admin-shell.io/idta/nameplate/3/0/Nameplate` (IDTA 02006) as its `semanticId`, once every element the
template asks for has a value. Until then it carries none, as before. To let it conform, the submodel changed
in four ways, all in this release. There is no window in which both forms are written.

#### What moved, and what is gone

| Was in `DigitalNameplate` | From 1.10.0 |
| :--- | :--- |
| `AssetSparkplugId` | In a new submodel, idShort `PlatformConnection`, id `<globalAssetId>/submodel/PlatformConnection`. The same id is in the shell's `specificAssetIds`, as `sparkplugId` |
| `EdgeGatewayName` | In `PlatformConnection` |
| `EdgeGatewaySparkplugId` | In `PlatformConnection` |
| `ManufacturerProductDesignation` holding the device's own name, where nothing was recorded | Gone. The device's name is the site's. The element is there only where somebody recorded a designation, or the device publishes one |

The properties keep their idShorts, and neither they nor the new submodel carry a `semanticId`.

#### What changed type

The template types these four, and they were all `xs:string` Properties:

| Element | From 1.10.0 |
| :--- | :--- |
| `ManufacturerName`, `ManufacturerProductDesignation` | A MultiLanguageProperty. `value` is a list with one entry, `[{ "language": "en", "text": "..." }]`. `/$value` answers `[{ "en": "..." }]` |
| `URIOfTheProduct` | A Property of `xs:anyURI` |
| `DateOfManufacture` | A Property of `xs:date` |

#### What is new

- `OrderCodeOfManufacturer`, and `AddressInformation` with `Street`, `Zipcode`, `CityTown`, `StateCounty` and
  `NationalCode`. Each is there when it has a value.
- **A device with no nameplate value has no `DigitalNameplate` submodel.** `aas-api` answers its id with a `404`,
  and the shell does not list it. It always had one before, because the platform's properties and the device's
  name were in it.

#### What to do

1. In a client that reads the three platform properties, read them from `PlatformConnection`.
2. In a client that reads `ManufacturerName` or `ManufacturerProductDesignation`, read `value[0].text`.
3. To have a nameplate name its template, open the device's **Digital Nameplate**. The dialog lists the fields
   that are still empty: the product URI, manufacturer, product designation, order code, and the manufacturer's
   street, postal code, town or city, and country code.

A shell exported before the upgrade still has the old form. Export it again for a server that keeps a copy.

#### The dialog

The dialog marked **Year of Construction** as mandatory and the order code not at all, which is version 2.0's
answer. Version 3.0 swapped the two. From 1.10.0 the year is not marked and **Order Code** is, and
`idta_submodel_templates.is_mandatory` says the same.

### From 1.10.0, Aber opens the pull request that moves a gateway to the new platform

Until 1.10.0, somebody on your site changed the `tag` in a gateway's `platform.yml` after an upgrade,
by a pull request of their own. A site with one Administrator could not merge it: a gateway's `main`
needs one Administrator's approval, and the forge never lets an author approve their own.

From 1.10.0 Aber opens it. Nothing needs doing before you upgrade. Within about fifteen minutes
afterwards, the repository of each Remote gateway in service that is on an older release holds one
pull request, *Converge to the platform at* `v1.10.0`, from Aber's own account. It changes that one
line. A site with more than ten such gateways gets ten every fifteen minutes.

1. Start with one gateway. Open its drawer, and its **Health** block. The **Platform** row says
   *v1.10.0 waits for approval*, which is a link to the pull request. A gateway that has reported no
   health has no such row: choose **Open in the forge** in its drawer, then **Pull Requests**.
2. As an Administrator, read the change and approve it. Nobody on your site wrote it, so you may.
3. Merge it. The appliance converges within the hour, and the drawer's **Platform** row shows the new
   release. Then do the others: **Release waiting** on the Gateways page lists them.

Nothing moves until you merge, so a gateway you leave alone keeps running as it is.

- **To keep a gateway on its release**, close its pull request. Aber does not open another for that
  release, and opens one for the next. You can reopen it.
- **A tag you chose yourself is left alone**: a branch, a commit, a pre-release, or a newer release. A
  `platform.yml` that Aber cannot change safely is left alone too, and the functions log says why.
- **A pull request of your own still works.** Close Aber's if you move the tag yourself.
- **Coming from 1.9.0 or earlier,** merge Aber's pull request in place of the one
  [*a tag cannot stand in for a gateway's branch*](upgrading.md#from-191-a-tag-cannot-stand-in-for-a-gateways-branch)
  asks you to make. The platform at `v1.10.0` carries 1.9.1's fix, and needs no second Administrator.
- **An appliance whose `flow-sync` never started**, on a tag before `v1.9.0`, cannot fetch the merge.
  Merge Aber's pull request, then do step 2 of
  [*flow sync starts on an appliance the install command set up*](upgrading.md#from-190-flow-sync-starts-on-an-appliance-the-install-command-set-up)
  once, with the tag the pull request names in place of `v1.9.0`.

Every gateway repository also gets a fourth branch rule, `aber-platform-*`. It gives those branches to
Aber's account and closes them to everyone else, and to the appliance's key. The page on
[remote gateways](remote-gateways.md#who-may-approve-and-the-change-aber-proposes) has
the rest.

### From 1.10.0, the id of a record cannot be changed

From 1.10.0 the database refuses an API request that gives a record another `id`. There is nothing to run.
Read this if a script of yours writes to Aber's API.

- **What is refused.** A `PATCH` whose body holds an `id` other than the record's own, on `areas`,
  `cells`, `gateways`, `devices`, `schemas`, `metric_catalog`, `metric_groups`, `links`,
  `directory_services` or `change_proposals`. So is an upsert on another key that brings an `id` of its own.
- **The answer is HTTP 400,** and its message names the record: `the id of device "Press 4" cannot be
  changed.`
- **What to do.** Leave `id` out of the body, or send the one the record has. Both are accepted, as
  before.
- **No earlier change is undone.** A record whose id was changed before the upgrade keeps the id it has
  now.

### From 1.10.0, a nameplate and an attached schema stay with their device

From 1.10.0 the database refuses an API request that moves a nameplate or an attached schema to another
device. There is nothing to run. Read this if a script of yours writes to Aber's API.

- **What is refused.** A `PATCH` of `device_nameplate` or `device_submodels` whose body holds a `device_id`
  other than the row's own.
- **The answer is HTTP 400,** and its message names the device: `the device_id of the nameplate of "Press 4"
  cannot be changed.`
- **What to do.** Delete the row and post it again with the other device. The Audit Trail then shows it under
  both devices.

### From 1.10.0, a link's kind is one of four

The database refuses a link whose `entity_type` is not `area`, `cell`, `device` or `gateway`, with HTTP 400. A
link your site already holds with another word is kept: db-init's log names it at each boot until you give it one
of the four or delete it.

### From 1.10.0, a registered device held in Quarantine again is not deleted

A device that was registered before and is held in Quarantine again has no **Reject**. There is nothing to
run.

- **What is refused.** A `DELETE` of such a device, through PostgREST or with the service key, while it is
  not archived. The answer is HTTP 400, and `message` is a sentence that names the device.
- **What to do.** Use **Approve & Onboard** to admit the device again. Its schemas, nameplate and links are
  kept. To delete it, archive it first. **Permanent Delete** and the nightly purge then delete it as before.
- **What is not changed.** A device nobody registered is rejected as before.

### From 1.10.0, a merge from Quarantine is refused for a registered device

A device that was registered before and is held in Quarantine again is offered no match. There is nothing
to run.

- **What is refused.** **Accept Match**, or a call of `approve-quarantine` with `merge_into_device_id`. It
  is refused when the held device was registered before or is no longer in Quarantine. It is also refused
  when the other device is archived, is in Quarantine, or has sent its first birth.
- **The answer is HTTP 409,** and `error` is a sentence that names the device.
- **What to do.** Use **Approve & Onboard** to admit the device again. Its schemas, nameplate and links are
  kept. The dialog starts from the location and the gateway the device has, so approving it moves nothing.
- **Devices held at the upgrade.** The Audit Trail says which were registered before. db-init's log
  counts them.

### From 1.10.0, the page of archived entities is Entities

The dashboard page that listed archived and retired entities is now **Entities**. It has a new first tab,
**Active**, which lists everything in service. One search on the page finds what any ID names
([the page's help](../pages/archives.md)).

**Nothing needs doing.** What you may notice:

- **Every role now has the page in the sidebar.** It was for Administrators and Shopfloor Managers. Each
  role sees only what it could already see on the other pages. Nobody gains **Restore**, **Export Bundle…**
  or **Permanent Delete**: those are still for Administrators and Shopfloor Managers.
- **Every role can open the Archived tab.** It lists archived areas, cells, gateways and devices, which every
  role could already read with each page's lifecycle filter. The **Retired** tab is still for Administrators,
  Shopfloor Managers and Auditors.
- **Old links still work.** `/archives` opens the Archived tab, and `/archives/retired` the Retired one.
- **Written instructions of your own** that send people to the page by its old name need the new one. So do
  alerts or scripts that match the old name in a log line: ingestion's line for traffic from an archived
  device now says *Restore it on the Entities page*.
- **The API has two new reads:** the view `entity_directory` and the function `find_entities()`. Both run as
  their caller.

### From 1.10.0, the Gateways page leaves the Playback gateway off its list

Nothing needs doing. Until 1.10.0 the Playback gateway, which every install has, took a row of the
Gateways page. The page now leaves it off. Tick **Show Playback gateway**, under **Filters**, to list it,
for example to issue its broker credential. The lifecycle and the type are under **Filters** too, as on
Devices.

A link to it lists it, and something wrong with it lists it by itself. Every count still includes it.

### From 1.10.0, aas-api says where a device's live readings are read

Read this if something reads shells from `aas-api`. Nothing on the site has to be changed, and exported
files do not change.

From 1.10.0, a shell `aas-api` serves has one more submodel, `AssetInterfacesDescription` (IDTA 02017), id
`<globalAssetId>/submodel/AssetInterfacesDescription`. It names the live surfaces that are on:

- **the i3X server,** on by default, with the device's and each modelled metric's `elementId`;
- **the UNS bridge's broker,** while `ingestion.unsMqttEnabled` is on and the broker is published, with each
  modelled metric's topic.

So every signed-in reader of `aas-api` can read those two addresses. The submodel names the security scheme a
client uses, never a credential. With neither surface on, a shell has no such submodel.

**A client that compares a shell from `aas-api` with an exported one** finds one more submodel reference in
`aas-api`'s. An exported JSON file, an `.aasx` and a bundle never carry this submodel, because they leave the
site. [Connecting an AAS client](../../supabase/README.md#connecting-an-aas-client) says what each interface
holds.

### From 1.10.0, a shell and its i3X device name each other

Read this if something reads Aber's AAS shells or its i3X server. Nothing on the site has to be changed.

From 1.10.0, the two views of a device say that they describe one device, and i3X carries its nameplate.

#### In a shell

Each telemetry submodel's `Segments` collection holds a second history link, `I3XLinkedSegment`, after
`LinkedSegment`. It is there while the chart publishes the i3X server, which it does by default:

- `Endpoint` is the i3X server's `/v1/objects/history`.
- `Query` is a JSON body naming the submodel's metrics by their i3X elementIds,
  `{"elementIds": ["<sparkplug_id>/<metric name>", ...]}`. A client adds a `startTime` and an `endTime`.

`LinkedSegment` is as it was, so a client that reads only it is not affected. Exported files, `.aasx`
packages and `aas-api` all carry the new link.

#### On the i3X server

- **Each device names its shell.** `metadata.system` holds `aasShellId` and `aasGlobalAssetId` beside
  `quarantined`. They are under the base IRI the chart gives the AAS export
  (`supabaseFunctions.aas.baseIri`), which the i3X server is now given too.
- **A device's nameplate is a component.** A device whose nameplate has a value has a `Nameplate`
  object, `i3x:nameplate:<sparkplug_id>`, in its `HasComponent` list. Its value is the nameplate's
  fields, and it has no history.
- **A device's components are not all metrics.** A client that took every `HasComponent` child of a
  device for a metric should skip the one typed `i3x:type:nameplate`. A device with no metrics but a
  nameplate is now `isComposition: true`.
- **One more namespace while a device has a nameplate:**
  `https://admin-shell.io/idta/nameplate/3/0?projection=i3X`, for the `Nameplate` type.

### From 1.11.0, aas-api pages every list by `limit`, filters `/shells`, and writes one element's `$value` as an object

Read this if a client reads `aas-api`'s lists, or one element with `/$value`. Nothing on the site has to
be changed, and exported files do not change.

From 1.11.0, `aas-api` answers these as IDTA-01002 defines them:

- **`/submodels` counts submodels.** In 1.10.0, `limit` counted devices, and a page held every
  submodel of each. A page now holds `limit` submodels. Its cursor names the next submodel by its
  device and its place there, so a cursor from 1.10.0 is refused with `400`. Start the walk again
  from the first page.
- **A shell's submodel references and a submodel's elements are paged.** In 1.10.0 one page held
  them all. A page now holds `limit` of them, 20 unless asked, with a cursor to the next. **A client
  that read one page** follows `paging_metadata.cursor` until it is gone. `limit=100`, the most a page
  holds, reads a list of up to 100 in one page.
- **`/shells` reads `idShort` and `assetIds`.** In 1.10.0 it ignored both and listed every shell. It
  now keeps the shells that match. An `assetIds` that is not a base64url-encoded SpecificAssetId is
  refused with `400`.
- **`level` and `extent` are checked.** A value other than `deep` or `core`, or `withBlobValue` or
  `withoutBlobValue`, is refused with `400` on the submodel routes. The answer to either valid value
  is as before.
- **One element's `$value` is an object under its idShort.** In 1.10.0,
  `/submodel-elements/SerialNumber/$value` answered the bare value, such as `"SN-0001"`. It now
  answers `{"SerialNumber": "SN-0001"}`. **A client that read the bare value** reads it under the
  element's idShort. An item of a list, reached by `[n]`, has no idShort, so it answers as before.

See [Connecting an AAS client](../../supabase/README.md#connecting-an-aas-client).

### From 1.11.0, aas-api's `$value` writes a Property by its type, and a path can name a list's item

Read this if something reads `aas-api` with `/$value`, the ValueOnly form. Nothing on the site has to be
changed, and exported files do not change.

From 1.11.0, a Property in the ValueOnly form is its value in the JSON kind of its `valueType`, as
IDTA-01001's table gives it:

| `valueType` | In 1.10.0 | From 1.11.0 |
| :--- | :--- | :--- |
| `xs:boolean` | `"true"` | `true` |
| A number type, such as `xs:int`, `xs:long` or `xs:double` | `"42"` | `42` |
| Any other type, such as `xs:string`, `xs:date` or `xs:anyURI` | `"42"` | `"42"`, as before |

A value that does not parse as its type is still a string. So is a whole number larger than 2^53, because
a JSON number would round it. A Property with no value is still `null`.

So the Asset Interfaces Description's `observable` reads `true`, and a telemetry metric's number reads as a
number. **A client that compared a value to a string,** such as `observable == "true"`, compares it to the
JSON value instead. A request without `/$value` answers as before: every value there is a string, as the
metamodel requires.

An idShortPath can also name an item of a list, as `name[n]`, counted from 0. So
`I3X.EndpointMetadata.security[0]` is the first item of that `security` list. In 1.10.0 it answered `404`.
An index past the end of a list answers `404`.

### From 1.11.0, aas-api's `$value` writes a list as the array of its items' values

Read this if something reads `aas-api` with `/$value`, the ValueOnly form. Nothing on the site has to be
changed, and exported files do not change.

From 1.11.0, a `SubmodelElementList` in the ValueOnly form is the array of its items' values, in order, as
IDTA-01001 writes one. A `ReferenceElement` is its Reference, an object of `type` and `keys`. In 1.10.0
each item in a list kept its metamodel, as `{"modelType": "ReferenceElement", "value": {...}}`.

The only lists a shell carries are the `security` lists of the Asset Interfaces Description, which 1.10.0
added. So `security` now reads `[{"type": "ModelReference", "keys": [...]}]`. **A client that read
`security[0].value`** reads `security[0]` instead. A request without `/$value` answers as before.

### From 1.11.0, a capture uploaded through the API must list its devices

Read this if a script of your own uploads captures through the API. The dashboard needs nothing: its upload
always sends the list.

From 1.11.0, `register_uploaded_capture()` refuses a manifest whose `device_ids` is missing or is not an array
of strings. The refusal is HTTP 400, and its message names `device_ids`. The capture already stored stays as
it was.

- **Send `device_ids` in `p_manifest`:** the id of each device the file records messages from, as the device
  segment of its topics (`spBv1.0/<group>/<type>/<edge node>/<device>`). Send `[]` for a file with no device
  messages.
- **When the register is refused,** call it again with the list: the upload stays open for an hour. Or
  delete the file you uploaded, as the dashboard does. The ingestion daemon deletes one left behind at its
  first hourly sweep after the upload is two hours old.

Playback makes its replay lanes from this list. Before 1.11.0 a capture uploaded without it was stored, and
could not then be played back from the dashboard. Such a capture is left as it is, and the playback dialog
still says why it cannot map it. To play it, **Download** it, then **Play a File…**.

### From 1.11.0, i3X's Nameplate takes what the device publishes first

Read this if something reads a device's `Nameplate` on Aber's i3X server, or a shell's Digital Nameplate.
Nothing on the site has to be changed.

From 1.11.0, a device's i3X `Nameplate` gives each field as its AAS shell's Digital Nameplate does. In
1.10.0 it gave the recorded nameplate alone.

#### On the i3X server

- **A field the device publishes comes first.** A device may publish a field under its OPC 40001
  Machinery id, such as its serial number over OPC UA. That value is now the field's, and the recorded one
  fills the fields the device does not publish. `SerialNumber` and `FirmwareVersion` then fall back to the
  `SERIAL_NUMBER` and `Controller/FIRMWARE` metrics, as the shell's do.
- **More devices have a `Nameplate`.** A device with nothing recorded now has one when its last DBIRTH
  declared a metric that may answer a field. Until that metric has a value, the `Nameplate`'s value is
  null and its quality `GoodNoData`.
- **Its timestamp is its newest value's.** That is the newest time a field it gives was recorded or
  published. In 1.10.0 it was the time the nameplate was saved.
- **It can be `Uncertain`.** After the i3X server restarts, it reads a value a device published only at
  its birth from the stored birth. A metric the device declared that neither the historian nor a stored
  birth holds is missing until the device publishes it. Until then, a field that falls back to the
  recorded value makes the `Nameplate` `Uncertain`.

#### In a shell

- **A recorded value of only spaces gives way.** A `SerialNumber` or `FirmwareVersion` recorded as spaces
  was left empty. It now takes the `SERIAL_NUMBER` or `Controller/FIRMWARE` metric's value.
- **A value from those two metrics says the device published it.** Its element's description was
  "Recorded against the asset by an operator." It is now "Published by the device at DBIRTH."
- **A field is answered from the metrics the device declared.** Of the metrics its last DBIRTH declared,
  one carrying the field's Machinery id as its own id answers first, then one carrying it as a further id,
  each the first by name. The i3X server chooses the same. In 1.10.0 one metric answered each id for the
  whole site, the first in the order the catalogue was read in, which nothing fixed. A device that
  published another metric under that id did not answer from it.

### From 1.11.0, a shell's Asset Interfaces Description names the device's Sparkplug B topic

Read this if something reads the `AssetInterfacesDescription` submodel that `aas-api` serves. Nothing on
the site has to be changed, and exported files do not change.

From 1.11.0, the submodel has a third interface, `SparkplugB`, after `I3X` and `UnifiedNamespace`:

- **Its base is the broker as an enrolled gateway dials it,** `mqtts://<MQTT_PUBLIC_HOST>:<MQTT_PUBLIC_TLS_PORT>`.
  These are the values the chart already gives enrolment (`supabaseFunctions.gatewayEnrolment`).
- **Each modelled metric is a property,** and its form is the device's DDATA topic,
  `spBv1.0/<group>/DDATA/<edge node>/<device>`. The device's part is the id it publishes under, which
  for a device admitted from Quarantine is its own id. The `device_sparkplug_topics` view gives the same
  topic.
- **The payload is Sparkplug B protobuf** (`application/x-protobuf`). A metric is named by the device's
  DBIRTH, so a generic MQTT client cannot read the values from the description alone.

So on a site with neither the i3X server nor the UNS bridge on, a shell now carries an Asset Interfaces
Description. **A client that reads the first interface,** `submodelElements[0]`, should pick the one it
wants by its `idShort` instead. There is no `SparkplugB` interface for a device with no gateway or no
modelled metric, or while `MQTT_PUBLIC_HOST` is unset or names a host only the stack resolves.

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
[An archived schema version is listed as archived (0356)](../../supabase/README.md#an-archived-schema-version-is-listed-as-archived-0356).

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

### From 1.11.0, the primary host answers a death on its own STATE topic

Read this if a gateway on the site watches the primary host's STATE topic, as a Sparkplug edge node
configured with the site's primary host id does. Nothing on the site has to be changed.

- **The ingestion daemon subscribes to its STATE topic by name**, `spBv1.0/STATE/<primary host id>`,
  beside `spBv1.0/#`. The broker's `ingestion` role already allows it.
- **A death published there is answered with the birth.** The topic then says `online: true` again,
  with the same timestamp as before. In 1.10.0 a death could stay on the topic while the daemon was
  running. That happened when the broker published an earlier connection's will after the daemon had
  reconnected. A gateway that follows STATE then held its data back until the daemon next connected.

[`ingestion/README.md`, *The Primary Host*](../../ingestion/README.md#the-primary-host-and-the-state-every-gateway-watches)
says what is answered and what is left alone.

### From 1.11.0, a site adds its own submodel templates

The Vocabulary page's Templates tab has **Add Template**. An Administrator adds a submodel template from an
`.aasx`, AAS JSON or AAS XML file, such as one IDTA published after this release. Nothing needs doing on the
upgrade: the site starts with none of its own.

- **A template the site added builds a schema as a seeded one does.** Build Schema from Template lists it,
  marked as the site's, and a file of device schemas may name it in `template`.
- **A draft built from a template can move to another template, or to none,** in the schema editor. The
  editor says what the move does to the element each metric fills and to the semantic id before it is saved.
- **A script that reads `/rest/v1/idta_template_elements`** still reads the seeded templates alone.
  `/rest/v1/template_elements` reads every template Aber holds, with `site_template_id` set on one the site
  added, and `/rest/v1/site_templates` the site's own.
- **A script that reads the Audit Trail** finds a new `entity_type`, `site_templates`, in the asset lane, with
  two new actions: `SITE_TEMPLATE_ADDED` and `SITE_TEMPLATE_REMOVED`.
- **Adding and removing ask for the second factor** while it is required, as importing a vocabulary does.
  The dashboard reads the file in the browser. The browser checks the file's SHA-256 only on a page served
  over HTTPS, so a dashboard on plain HTTP cannot add a template, and says so, as with Import Vocabulary.

## Backups

`backup.enabled=true` turns backups on, in one of two ways depending on a second setting. Both write
one folder per backup to a volume that survives `helm uninstall`, since deleting the release is
exactly when a backup is most wanted.

- **`backupService.enabled=true`: Dashboard → Backups.** An Administrator asks for a backup on the
  page, and a worker takes it; the nightly job steps aside for it. A backup taken this way is
  **pinned**, so retention does not remove it until an Administrator releases it. That is what you
  want of the one you took before an upgrade. It is the only way that needs no shell, and the only one
  that can include the forge.
- **Otherwise, the nightly job.** It is a safety net as of its last run and no newer, so it is no
  substitute for a backup taken just before an upgrade.

Either way, both databases are always backed up. **The stored files and the forge's volume are not**,
unless you turn on `backup.includeStorage` and `backup.includeForge`. Both are off by default, because
each ties the backup to the node that holds that volume. [`deploy/k8s/README.md`](../../deploy/k8s/README.md)
explains.

From a machine with a shell, against any Postgres you can reach:

```bash
STORAGE_HOST_PATH=<dir> bash scripts/backup-databases.sh   # both databases plus the storage objects in <dir>
bash scripts/restore-databases.sh                          # the other half
```

**Restoring is a runbook, not a button**: [`supabase/README.md`](../../supabase/README.md),
*Backup and Recovery*. A backup holds every account, every OAuth secret's hash and the whole Audit
Trail, so it is never handed to a browser.

**The Audit Trail is why backups matter more than they look.** It can only be added to, and it cannot
be rebuilt from anything else, so a backup is its only recovery.

---

## What to check after an upgrade

None of this is required: the point of the sections above is that an upgrade is uneventful. These
are the places to look if you want to confirm it.

**Check the two job logs within the hour.** `initJobs.ttlSecondsAfterFinished` is 3600, so a finished
job is cleaned up an hour later, and `kubectl logs job/...` then says it does not exist. That is the
cleanup, not a failed upgrade, but it means the first two checks below must be run while the upgrade
is fresh.

| Check | Where |
| :--- | :--- |
| Every migration applied cleanly | `kubectl -n aber logs job/aber-db-init` — it exits non-zero on any failure |
| The databases' link, the API, the broker, ingestion and the dashboard answer | `helm test aber -n aber` — every test Pod Succeeded; none of them writes anything |
| The broker kept its 1.3.x document for a rollback (upgrading to 1.4.0) | `kubectl -n aber exec deploy/mosquitto -c mosquitto -- ls -l /mosquitto/data/` — `dynamic-security.json.pre-2.1` is there |
| Which self-registered OAuth clients were deleted (upgrading to 1.6.0) | `kubectl -n aber logs job/aber-db-init \| grep 'dynamically registered'` — no line means there were none |
| Which cells kept a `grafana_url` that is not a web address (upgrading to 1.7.0) | `kubectl -n aber logs job/aber-db-init \| grep 'keeps grafana_url'` — no line means every address moved to Attached Links |
| Which cells lost a `grafana_url` that was not a web address (upgrading to 1.8.0) | `kubectl -n aber logs job/aber-db-init \| grep '0219: cell'` — no line means none; each old value is in its cell's Audit Trail |
| Which role rows named no account and were deleted (upgrading to 1.8.0) | `kubectl -n aber logs job/aber-db-init \| grep 'user_roles: deleted'` — no line means none; each row that named no account is a `ROLE_REVOKED` row in the Audit Trail |
| Whether Studio's sign-in was removed (upgrading to 1.8.0 with Studio off) | `kubectl -n aber logs job/aber-db-init \| grep 'approval(s) revoked'` — no line means Studio had no sign-in to remove |
| Which settings had a part value rounded down (upgrading to 1.9.0) | `kubectl -n aber logs job/aber-db-init \| grep '0285:'` — no line means none; each is a change in the Audit Trail, from the migration |
| The historian's extension matches its image | `kubectl -n aber logs job/aber-timescaledb-maintenance` — the first step names the version, and fails the step if it drifted |
| Policy jobs are getting workers | `kubectl -n aber logs statefulset/timescaledb \| grep -c 'failed to start a background worker'` — expect `0` |
| Gateways still reporting | Dashboard → Gateways: under each **Status**, the last heartbeat is under 90s old, so none is **STALE** |
| Telemetry still landing | Grafana → *Stack & Ingestion Health* → rows ingested per second |
| Ingestion is not dropping anything new | `curl localhost:9108/metrics \| grep dropped` — every reason is a separate series |
| Gateway bundles still current | Dashboard → Gateways → `Bundle`, per gateway |

---

## Related

- [`releases.md`](../../docs/releases.md): how long a release is supported, what makes a version major, and how
  a site learns that a release matters to it
- [`remote-gateways.md`](../../docs/remote-gateways.md): the gateway design, including issuing a new bundle and
  what that invalidates
- [`kubernetes-architecture.md`](../../docs/kubernetes-architecture.md): the chart, and how a release is
  published from a single `v*` tag
- [`incidents.md`](../../docs/incidents.md): the CA re-minting incident, the one failure that took a whole fleet
  offline at once, and what now warns about it
