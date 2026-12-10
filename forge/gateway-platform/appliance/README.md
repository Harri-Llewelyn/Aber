# Aber Remote gateway — `__GATEWAY_NAME__`

This folder turns a machine on your shopfloor into a gateway for the Aber platform. It runs
Node-RED in Docker, enrols itself on first boot, and publishes Sparkplug B over MQTTS.

## Before you start

- Docker and the Compose plugin on the appliance.
- A network route from the appliance to the platform (HTTPS) **and** to the broker on **8883**.
- A route to the forge's SSH, where `flow-sync` fetches approved flows: port **2222** on a platform
  set up with `npm run setup`, **22** on one that kept the chart's default.
- **The enrolment token in `.env` expires 30 minutes after the install command or the bundle was
  issued, and is single-use.** If it lapses, issue a new install command, or a new bundle, from the
  gateway's page in the dashboard — nothing here needs deleting first.
- `platform-root.pem` is the root that issued the platform's certificate, which `bootstrap` trusts
  for its call to the platform. It is empty only when the platform serves no TLS. Keep it in
  this folder.

## Run it

```bash
docker compose up -d --build
docker compose logs bootstrap
```

The second command prints the **Node-RED editor password**. It is shown **once** and is not stored
anywhere in plaintext. Write it down before you close the terminal.

Then open `http://<this-appliance>:1880` and sign in as `admin`.

## What just happened

`bootstrap` ran once and did the following, in order:

1. exchanged the token for a **broker account of this gateway's own** — the platform generated the
   password, and it is not recoverable from either side afterwards;
2. wrote the broker's **CA certificate** to `/data/certs/ca.crt`, so this appliance *verifies* the
   broker rather than trusting whatever answers on port 8883;
3. wrote the sample flow with this gateway's Sparkplug identity substituted in;
4. wrote the broker password into `flows_cred.json`, **encrypted** with the secret in `.env`;
5. generated the editor password and wrote its bcrypt hash into `settings.js`;
6. generated this appliance's **own SSH keypair** and registered the public half against this
   gateway's repository in the forge. The key can pull `main`, which is what was approved, and push
   `appliance`, which is what is running; `main` and every other branch refuse it, so the appliance
   can report and can never author what it will be asked to deploy;
7. wrote the **forge's SSH host key** to `/data/gitops/known_hosts`, which arrived in the enrolment
   response. That is what lets `flow-sync` *verify* the forge rather than trusting whatever answers
   on the SSH port — the same decision as the broker CA in step 2, one credential plane along.

`node-red` then started against that configuration, and `flow-sync` began watching for approved
flows. Within about a minute the gateway shows **ONLINE** in the dashboard.

## What this appliance reports to the forge

Every five minutes `flow-sync` also pushes what is running to the `appliance` branch of this
gateway's repository: `flows.json` exactly as Node-RED is running it, and `deployed.json`, the
record of what was last deployed and from which commit. Nothing else is ever committed, and
`flows_cred.json` never will be. The branch is append-only and only this appliance's key can write
it, so it is the record that survives a decommission; the forge's compare view between `main` and
`appliance` is the diff between what was approved and what is running, and the dashboard links it
from the gateway's drawer. An edit made in this appliance's editor shows there as **edited on the
appliance** until the next approved deploy overwrites it.

## The sample flow

Four things:

- **a heartbeat every 30 seconds**, which is what keeps this gateway reported ONLINE. Leave it, or
  replace it with something that beats at least as often — the dashboard calls a gateway `STALE`
  after 90 seconds of silence. It updates the gateway's row; it writes nothing to the historian.
- **`publish by exception`**, where device readings go. Send it
  `msg.payload = { device, metrics: { <name>: <value> } }` — from your own flows through the
  **device readings** link. It births each device, then publishes only the metrics that moved:
  any change for a boolean or a string, and for a number any change unless you set a deadband for
  it at the top of the node. Every 120 seconds it republishes every metric at its last value; that
  refresh is each device's proof of life, and it must stay well inside the platform's 300-second
  device-offline timeout.
- **`▶ SEND A DEVICE READING`**, which sends an example reading for a machine called `press-01`.
- **`store and forward`**, which everything above publishes through. It holds the Sparkplug
  session, encodes every message as Sparkplug B protobuf, and keeps readings on this appliance
  while the platform cannot be reached; see below.

The example is worth clicking, because it is the whole onboarding model:

> You do not pre-register devices. A device announces itself with a `DBIRTH`, the platform puts it
> in a **quarantine queue** and drops its data, and an operator approves it in the dashboard. Only
> then is its telemetry stored.

Click the inject node, then look at **Devices → quarantine** in the dashboard. Click again and only
the metrics that moved are published. Edit `DEVICE_ID` in **example reading** to name your machine.

**Why by exception.** On a shopfloor most values are static most of the time: a machine state that
changes a few times an hour, a setpoint that changes once a shift. Publishing them on a timer writes
the same row into the historian thousands of times a day. Reading them back needs the gaps filled,
since a missing bucket means unchanged rather than unknown: `telemetry_gapfill()` on the historian
does that.

All of this shares one Sparkplug `seq` for the edge node, as the specification requires. The
platform follows it across every message type, and a gap is how it knows a change was lost.

**When a change is lost, the platform asks for a rebirth, and this appliance answers it.** The
platform publishes `Node Control/Rebirth` on this node's `NCMD` topic; **answer a rebirth
request** replies with an `NBIRTH` and then a `DBIRTH` for every device at its last values, so the
lost change is restated at once rather than at the next refresh. A `Device Control/Rebirth` on a
device's `DCMD` topic re-births that device alone. Any other command is logged and ignored: this
appliance writes nothing to the machines behind it.

## What this appliance reports about itself

Every 30s the heartbeat carries a handful of facts about the appliance, so "what is that gateway
actually doing" is answerable from the dashboard instead of by getting a shell on it:

| Reported | From |
| :--- | :--- |
| uptime | the Node-RED runtime's own start |
| 1-minute load, available memory, free disk on `/` | `node_exporter`, polled locally |
| bundle version | recorded by `bootstrap` at enrolment |
| flow hash | `/data/gitops/deployed.json`, written by `flow-sync` after every deploy and by `bootstrap` for the enrolment flow |
| broker root expiry | `/data/certs/ca.json`, written by `bootstrap` for the root enrolment installed and by `aber-gateway-converge` for every bundle the platform publishes afterwards |

**`node_exporter` runs here and is never scraped from the centre.** It has no published port. The
platform's Prometheus does not reach into plants: this appliance dials out to the broker and
nothing assumes traffic the other way, gateways enrol dynamically so a static scrape config could
not know them, and an inbound path per gateway is the thing an outbound-only design exists to
avoid. The flow polls it over the appliance's own Docker network and republishes three series on
the MQTT connection it already holds.

**A collector that is down costs three metrics, never the heartbeat.** The poll runs on its own
timer and writes to a cache that the heartbeat reads. Wiring it into the heartbeat would let a slow
disk read stop the gateway reporting ONLINE — which is a worse failure than any it measures.
Readings go stale after five minutes and are then omitted rather than repeated, so a number on the
dashboard is always one this appliance really took.

**The root's expiry is the one that earns its place.** Re-issuing the broker's root does not fail
loudly — it succeeds, and every appliance still holding the old one drops off at once with no
signal but absence. Reporting the date *this* appliance holds turns the worst fleet-wide failure
into a dated warning, and after a re-issue it is also how the platform says which appliances have
been given the new root and which have not.

**The root follows the bundle, not the enrolment.** `aber-gateway-converge` reads
`trust/ca-bundle.pem` from `main` of the platform repository on every pass, tries each root in it
against the broker this appliance actually dials, and installs the bundle only if one of them
verifies. Then it writes `/data/certs/ca.json` and restarts Node-RED, which is what makes the
reported date move. A bundle that verifies nothing is refused and recorded; this appliance keeps
the root it has.

## What this gateway is allowed to publish

The broker confines this appliance to `spBv1.0/+/+/<its own Sparkplug id>/#`.

A message published under any *other* edge node is **dropped by the broker without an error** —
`mosquitto_pub` exits 0, and nothing arrives. That is deliberate: it is what stops one gateway
forging another's telemetry, and it is enforced independently of anything in this flow. If a
message seems to vanish, check the edge-node segment of your topic first.

## When the platform cannot be reached

**Readings wait on this appliance's disk, and nothing is lost unless the buffer fills.**

1. The broker becomes unreachable, or the platform says its ingestion service is offline. In the
   second case the appliance ends its session and connects again, as Sparkplug requires of an edge
   node that waits for its primary host (`GATEWAY_PRIMARY_HOST_ID`, given at enrolment).
2. Device readings are written to `/data/buffer` instead of being sent. A link that dies without
   closing is noticed only at the keepalive (30 s, within 45 s), so the readings sent in the last
   minute are written there too; the platform ignores the copies that did arrive. The same minute
   is written there when the platform says its ingestion service is offline: if the broker stopped
   or the service died, the broker may not have passed them on.
3. Both come back and the appliance births again. It connects again after a random wait of up to
   5 s, doubled after each attempt that fails, up to 60 s, so a fleet does not return all at once.
   An attempt is one connection, and fails if it has no session in 15 s. Node-RED's MQTT nodes here
   retry a connection after 20 s, not Node-RED's usual 5 s (`mqttReconnectTime` in
   `/data/settings.js`), so the broker node does not retry inside an attempt. An MQTT node in a flow
   of your own retries after 20 s too.
   The readings are sent again in the order they were taken, marked as replayed, so the platform
   files each at the time it was read.
4. The next heartbeats report the outage: when it started and ended, and how many readings were kept
   and dropped. The platform alerts if any were dropped.

The buffer holds up to 256 MiB and seven days. When it is full, the oldest readings are dropped and
counted. To change either limit, edit the constants at the top of **store and forward** and propose
the change like any other ([below](#changing-this-appliances-flow)). `BUFFER_ENABLED = false` keeps
nothing, and the platform is still told what each outage cost.

Heartbeats are not kept: they say the gateway is alive now. The gateway shows OFFLINE as soon as its
link drops, because the broker sends its last will (an NDEATH) on its behalf. Each connection's
NDEATH carries the next birth-death sequence number (bdSeq), so the platform pairs it with the
birth it ends. The number advances only when the broker accepted a connection, and there is one
NBIRTH a connection unless the platform asks for a rebirth.

If you change the broker node's keepalive, set `KEEPALIVE_S` at the top of **store and forward** to
the same value: it sizes the window of readings sent again after a dead link or an offline
ingestion service.

## Spending fewer bytes on the link

Two settings at the top of **store and forward** cut what this appliance sends. Both are off. Change
them like any other flow change ([below](#changing-this-appliances-flow)).

- `METRIC_ALIASES = true` gives each metric a number, its alias, in the births. Data messages then
  carry the number instead of the name. **The cost:** i3X learns aliases only from the births it
  sees. After i3X restarts, this appliance's values stay unresolved there until the node next births.
- `BATCH_S` holds each device's readings for that many seconds and sends them as one message. Each
  reading keeps its own time, and arrives up to `BATCH_S` + 1 s later. A batch never passes 64 KiB.

Aber's help page on Remote gateways measures what each costs in a day.

## Judged by Eclipse's Sparkplug TCK

Aber's CI runs Eclipse's test kit for Sparkplug 3.0 (the TCK) against this flow. The TCK plays the
primary host and runs its seven Edge Node tests. Each statement in the specification has a name,
its `tck-id`. The flow meets every statement the TCK tests.

A metric's datatype goes in the births only. Data messages carry its value alone
(`tck-id-payloads-metric-datatype-not-req`), and the platform takes the type from the birth.

**store and forward** subscribes to the primary host's own STATE topic, `spBv1.0/STATE/<id>`, and
waits for it to say the host is online before it births.

The flow sends no templates, datasets or DDEATH, so the TCK's tests of those do not run. It sends
aliases only with `METRIC_ALIASES` on, and then the TCK's alias tests pass too.
`test-harness/README.md` in the Aber repository (*The Edge Node profile*) says how to run it.

## Changing this appliance's flow

Export `flows.json` from the Node-RED editor (**menu → Export → all flows**), commit it on a branch
of this gateway's own repository in the forge and open a pull request there. The gateway's drawer in
the dashboard links to that repository (**Open in the forge**, for Administrators and Shopfloor
Managers). **Nothing reaches this appliance until somebody approves it** — and once they do,
`flow-sync` pulls it within five minutes and reloads Node-RED. The commit is also the copy
that survives a failed SD card, so there is no separate backup step.

**Export from *this* appliance, and never re-import a flow into an editor that already holds it.**
Node-RED keys credentials by node id. The editor's **Import copy** option re-ids every node, and a
flow whose broker node has a new id would authenticate with an empty username — the broker refuses
it and the editor reports only *"Connection failed to broker"*. `flow-sync` refuses to deploy such
a commit for exactly that reason, and names the offending node in its log:

```bash
sudo docker logs --tail 20 aber-gateway-flow-sync
```

**`flows_cred.json` is deliberately never committed.** It is encrypted with the secret in this
`.env`; stored anywhere else it would be either useless (without the secret) or dangerous (with it).
A rebuilt appliance gets its credentials from a fresh enrolment, not from the repository.

**If `flow-sync` says it is refusing to sync**, read the reason. `known_hosts does not exist` means
the forge had not published its host key when this appliance enrolled — restart the forge and
re-enrol. There is deliberately no option to skip that check.

## Troubleshooting

**`bootstrap` exits with "the enrolment token was refused"** — the token is expired or already
used. Tokens are single-use: if you have run this bundle or install command before, even
unsuccessfully at a later step, it is spent. Issue a new install command, or a new bundle, from the
gateway's page in the dashboard.

**`bootstrap` retries and then gives up** — the appliance cannot reach the platform. The token was
*not* consumed; fix the route and `docker compose up` again with this same bundle. A certificate code
in the message, such as `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, means the route works and the platform's
certificate is not trusted: `platform-root.pem` must hold the root that issued it
(`/.well-known/aber/ca.pem` on the dashboard's host).

**Node-RED starts but the broker node stays disconnected** — almost always one of two things:

- the appliance cannot reach `<broker>:8883` (check a firewall between the shopfloor and the
  platform);
- the platform's broker certificate does not name the address you are dialling. It must carry that
  hostname or IP in its SAN. The certificate names `mqtt.<domain>` and
  `mosquitto.external.loadBalancerIP`; any other address goes in the platform chart's
  `mosquitto.tls.extraIpSans` or `mosquitto.tls.extraDnsSans`.

**The dashboard says the platform failed** — the last convergence stopped, and its journal says why:

```bash
sudo journalctl -u aber-gateway-converge -n 30 --no-pager
```

**The dashboard says there is no report from this appliance** — the report is `flow-sync`'s, and its
log says what stops it:

```bash
sudo docker logs --tail 20 aber-gateway-flow-sync
```

**You lost the editor password**

On an appliance set up with the install command, whose project is in `/opt/aber-gateway`:

```bash
sudo docker compose --project-directory /opt/aber-gateway run --rm bootstrap /bundle/bootstrap.mjs --reset-admin-password &&
sudo docker compose --project-directory /opt/aber-gateway restart node-red
```

On one set up with a bundle, in the bundle's folder:

```bash
docker compose run --rm bootstrap /bundle/bootstrap.mjs --reset-admin-password
docker compose restart node-red
```

Either prints a new password **once**. It keeps the enrolment, the flow and the broker credential —
it only rewrites `settings.js`.

## Starting over

Setting this machine up again needs its old enrolment cleared first. Clearing it deletes the
enrolment and anything this appliance has not reported, such as readings still in its buffer. The
token in `.env` is already spent, so a fresh start also needs a **new command or bundle** from the
dashboard.

**Set up with the install command**, or converged by the platform playbook since. Its project is in
`/opt/aber-gateway`:

```bash
sudo docker compose -p aber-gateway down -v &&
sudo rm -rf /var/lib/aber-gateway/data /opt/aber-gateway
```

- **`down -v` is not enough here.** The playbook binds the volume to `/var/lib/aber-gateway/data`.
  Docker removes the volume and leaves that folder, with the enrolment in it.
- **The folders are not enough either.** A container still running keeps the old folder mounted. The
  next install then stops with `error mounting ... no such file or directory`. Its token is not
  spent: run both lines, then the same install command.
- **Nothing else needs removing.** The converge timer does nothing until the appliance enrols again,
  and the installer replaces the rest.

**Set up with a bundle.** In the bundle's folder:

```bash
docker compose down -v
```

Here `/data` is a Docker volume of its own, so this removes the enrolment with it. Without it, a new
bundle started over the old one finds the enrolment, says *already enrolled* and does nothing. One
started in another folder stops, because the old one's containers hold their names.
