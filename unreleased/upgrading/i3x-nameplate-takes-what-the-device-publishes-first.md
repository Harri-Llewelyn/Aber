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
