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
