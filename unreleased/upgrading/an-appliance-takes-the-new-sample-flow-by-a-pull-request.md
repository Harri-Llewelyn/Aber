### From 1.12.0, the appliance's sample flow is new, and a gateway takes it by a pull request

Read this if your site has Remote gateways. Nothing has to be changed on the upgrade: each appliance
goes on running the flow it runs now.

From 1.12.0, the sample flow an appliance is set up with:

- **subscribes to its primary host's own STATE topic**, `spBv1.0/STATE/<primary host id>`, at QoS 1.
  Before, it subscribed to every host's, `spBv1.0/STATE/+`, and kept its own. Sparkplug asks for the
  host's own topic, and Eclipse's Sparkplug TCK now passes the flow on it
  ([#1924](https://github.com/Harri-Llewelyn/Aber/issues/1924)).
- **gives a metric's datatype in its births only.** NDATA and DDATA carry the value alone, 2 bytes
  less a metric. The platform takes the type from the birth
  ([#1925](https://github.com/Harri-Llewelyn/Aber/issues/1925)).
- **waits a random time before it connects again**, up to 5 s after a drop and doubled after each
  attempt that fails, up to 60 s. Before, it tried every 5 s, so a fleet that lost a restarting
  broker came back in the same second
  ([#404](https://github.com/Harri-Llewelyn/Aber/issues/404)).
- **can send metric aliases, and batch a device's readings**, to spend fewer bytes on a metered
  link. Both are off, so nothing changes until a site sets `METRIC_ALIASES` or `BATCH_S` at the top
  of **store and forward**. Aliases leave i3X without this appliance's values after i3X restarts,
  until the node next births
  ([#408](https://github.com/Harri-Llewelyn/Aber/issues/408); *What this costs on the link* in
  [Remote gateways](../../help/site/remote-gateways.md#what-this-costs-on-the-link)).

#### Which appliances get it

An appliance runs the `flows.json` on `main` of its gateway's own repository in the forge. Until somebody
commits one there, it runs the flow it was set up with.

- **A gateway whose repository holds no `flows.json`** gets the new flow when it is set up again, from a
  new install command or bundle ([*Starting over*](../../forge/gateway-platform/appliance/README.md#starting-over)).
- **A gateway whose repository holds a `flows.json`** keeps it. Setting the appliance up again does not
  change it either: `flow-sync` deploys `main`'s flow again. It takes the new flow through a pull request
  of your own, like any flow change ([*Proposing a flow*](../../help/site/remote-gateways.md#proposing-a-flow)).

#### Taking it into a gateway's own flow

The new sample flow is `appliance/flows.template.json` in the forge's `platform/gateway-platform`
repository, at the tag `v1.12.0`.

1. In your gateway's `flows.json`, replace the function in **store and forward** (`aber-sf`) with the new
   one. Put your gateway's values in place of its placeholders, `__SPARKPLUG_GROUP__` and
   `__SPARKPLUG_ID__`, as the old function has them. Keep the constants at its top that your site
   changed.
2. Give **store and forward** a seventh output, wired to **primary host STATE** (`aber-state-in`).
3. Set **primary host STATE** to a dynamic subscription: `"inputs": 1` and `"topic": ""`.
4. Propose the change, have it approved, and merge it.

**Change the three together.** A **primary host STATE** node set to a dynamic subscription subscribes
only to what **store and forward** gives it. With the old **store and forward**, it subscribes to
nothing, the appliance never hears its host, and it never births.

A gateway that keeps its old flow goes on working: its host's STATE reaches it among the others'.
