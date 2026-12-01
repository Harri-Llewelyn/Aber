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
