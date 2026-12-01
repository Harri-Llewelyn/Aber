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
