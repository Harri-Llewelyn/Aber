## What this page is for

Use this page to record what the broker actually carried, and play it back later. A capture is the raw traffic: birth certificates and the data that followed. Keep one so a fault can be examined after the machine has been fixed. Or use one to try a change against real plant behaviour rather than a guess.

## What the controls do

- **The page has four tabs.** **Gateways** and **Devices** list what you can record. **Captures** and **Playbacks** list the recordings and playbacks that have finished. Each tab has its own address, and the sidebar lists all four.
- **On the Gateways and Devices tabs**, you record one subject at a time. A gateway's capture holds everything it publishes, including every device beneath it. A device's capture holds that one device, plus its gateway's birth certificate. It records the device under its Sparkplug ID, its Published ID if it has one, and its UUID. There is no capture of the whole broker.
- **The search box** finds a name or a Sparkplug ID, on the Gateways and Devices tabs. **The Capture filter** beside it narrows the list to subjects with or without a capture. Both stay set when you move between Gateways and Devices. On the Devices tab, **the gateway filter** narrows the list to the devices of the gateways you tick. Each value shows how many subjects have it.
- **The columns** are the subject and its Type (Remote, Third-party, Host or Simulated). The last column is the one stored capture, with its messages, size and date. **UPLOADED** marks a file that was not recorded here. **NO BIRTH** marks a capture with no birth certificate in it.
- **A column's heading sorts the table** by that column, on every tab. Click it again to reverse the order, and a third time to go back to the usual order. A status sorts the most serious first, and an empty cell always sorts last. The page's address keeps the order, so a link or a reload shows the table the same way.
- **Gateway**, on the Devices tab, is a chip that opens the device's gateway on the Gateways page. A device whose gateway is not a capture subject reads **Unbound**.
- **The table fits the window.** With less room, the Devices tab hides **Gateway** first. Then both tabs hide **Type**. The details panel shows both. Every row is the same height: a long name or text is cut, and slides to show the rest when you point at the row or move to it.
- **Selecting a row**, by clicking it or pressing Enter on it, opens the details panel. It shows the subject's UUID first, then its Sparkplug ID. It also shows how long the recording ran and why it stopped, the recorded rate, the devices and metrics the capture holds, and the actions.
- **The devices and metrics the capture holds** are chips. A device opens on the Devices page, and its tooltip gives the ID it was recorded as. A device this site no longer has shows that ID, and opens nothing.
- **Gateway Metrics** lists what the gateway reported about itself, such as an Aber gateway's **Uptime_s** and **Gateway_Status**. A third-party gateway's own metrics are listed here too. The metric catalog does not hold these. An Aber gateway's details panel shows its own under **Health**. Each opens the gateway the capture was recorded under. If this site no longer has that gateway, they open nothing. An older capture tells apart only an Aber gateway's metrics. It lists a third-party gateway's with the devices' metrics.
- **Captured Metrics** lists every other metric. Each opens the Metrics page, with its catalog searched for the name. Each list's number counts the names it shows.
- **The capture lists its first 50 metric names**, the gateway's and the devices' together. It also lists the first 50 of the gateway's own. Past those, **and N more** says how many are in neither list. The capture holds them all.
- **View in Gateways**, or **View in Devices** for a device, opens the subject on its own page with its details panel open.
- **Record Capture** asks for an optional note and a duration. **Record Again** does the same, and replaces the stored capture. **Download** saves the file. **Delete Capture** removes the capture and its file. Neither **Record Again** nor **Delete Capture** can be undone, so each asks you to type the name of the gateway or device. Deleting a gateway or device deletes its capture too.
- **The upload zone** in the details panel stores a capture file recorded elsewhere, filed against the selected subject. Drop a file on it, or click it to choose one. If the subject has a capture already, the upload replaces it, and asks you to type the subject's name. An upload is refused while that subject is being recorded. Upload again when the recording has finished.
- **Play a File…**, at the right-hand end of the toolbar on every tab, stores a capture file and goes straight on to playing it back. Drop the file on the zone in its dialog, or click the zone to choose it. **Choose Another** takes a different file. Dropping a file anywhere on the card opens the dialog with that file in it. Replacing a stored capture asks for the name here too. If the file does not name its subject, **File It Against** in the dialog names it. Every device the file recorded must exist on this site. A file from another site is refused, and nothing is stored.
- **The strips above the list** show a recording or a playback that is queued or running, on every tab. They also show one that has just failed. **Stop** ends a running recording early and keeps what it has recorded, or stops a running playback. If the ingestion service has not reported on a recording for two minutes, Stop ends it and nothing from it is stored. Nothing shows there when nothing is in progress.
- **Play Back…** is in the details panel of a subject with a stored capture. It publishes the capture as the **Playback gateway**, through the real broker and the real ingestion path. The capture's timestamps are shifted so it starts now.
- The playback dialog names the Playback gateway, and asks for a **Device mapping** and a **Speed**. The Playback gateway is the only one a capture can be played back onto, and no one can mark another gateway as one. The mapping moves each captured device onto its own **replay lane** on that gateway. Playback refuses a real device, and it refuses the lane of a different device. So replayed traffic is always visibly not live traffic.
- **A replay lane has no 3D model of its own.** On the Devices page, its details panel shows the model of the device it was recorded from, and only when that device has one. You cannot add, replace or remove a model on a lane. Do that on the device, and the lane follows at once.

## What the states mean

A recording is **Queued** until the ingestion service picks it up. Then it is **Recording**, and then it is stored. A recording can also end **failed** or **cancelled**. Either shows here for fifteen minutes, or until you dismiss it. A device that sent nothing during its recording fails it, and its stored capture is kept. The failure names the IDs the recording listened for. Compare them with the ID the device publishes under.

A capture holds only the window it ran for. It does not reach back before it was started. It stops at the duration, 100,000 messages or 50 MiB, whichever comes first. If a cap stopped it before the duration was up, the details panel says it was cut short.

If the ingestion service restarts during a recording, it stores what was recorded, as **Stop** does. The details panel then says a restart cut the recording short. If storing a recording fails, the service tries up to three more times before the recording fails. A restart leaves time for one try only, and a failure then says the service restarted.

A capture with no birth certificate cannot be played back. A playback starts the way a gateway's own session does, with its birth certificate, so it refuses a capture without one. **NO BIRTH** marks such a capture in warning colour, and the top of its panel says so too. Record it again to replace it: recording asks the gateway to send its birth certificate. A playback also leaves out anything recorded before that birth certificate, and a device's messages before its own.

Some older captures were stored without a list of the devices they hold. The playback dialog cannot map their devices, so it says so and offers no playback. Opening the dialog does not download the file. To play such a capture, **Download** it, then play the file with **Play a File…**. That stores it again with its list of devices.

Playback needs the playback worker, which every install runs. If the playback dialog says the worker is not deployed, set `playback.enabled: true` in the site's Helm values and upgrade the release. Until then a playback cannot start.

Playback also needs a broker credential of its own, for the Playback gateway. **Show Playback gateway**, under **Filters** on the Gateways page, lists that gateway, and its drawer issues the credential. When it is issued, Aber delivers it to the playback worker within about a minute. It is not created by whoever presses the button. It is also not the credential of the gateway whose traffic is played back. So a playback cannot be mistaken for the machine it imitates, on the wire or in the historian. If delivery fails, the credential dialog says how to set the password in the Helm values instead. The worker then uses that password whenever the broker refuses the delivered one, and the playback dialog says which one it uses.

A playback waits for the ingestion service before it publishes anything. If ingestion stops while a playback runs, the playback stops too and says how far it got. Start it again once ingestion is back. If the broker connection drops, for example because the Playback gateway's credential was issued again, the playback fails the same way.

A playback you stop shows above the list as stopped, with how many messages went out. It is not a failure.

If a playback completes but loses readings whose timestamps were too old or too far in the future for the historian, it says so above the list. A slow playback speed can cause this. It stretches the gap between a reading's timestamp and its arrival. Try the playback again at 1x.

## The Captures and Playbacks tabs

**Captures** lists every recording that has finished, newest first. **Playbacks** lists every playback that has finished, newest first. A row says when it was started, what it was about, how it ended and how long it ran. It also says who started it. A failed row says why it failed.

**Subject** is a chip that opens the gateway or device on its tab of this page, with its details panel open. A subject this page does not list, such as an archived one, shows its name, or its Sparkplug ID. For an Administrator, **Started by** is a chip that opens the person on **Access Control › People**. The strips above the list show a failure for fifteen minutes; these tabs keep it.

Each tab shows the newest 20. The button at the foot of the table loads the next 20: **Show 20 More Recordings** on Captures, and **Show 20 More Playbacks** on Playbacks.

**Started**, **Subject**, **Status** and **Length** sort the whole list, not only the jobs loaded. So the longest recordings, or the failed ones, come first. The button at the foot then loads the next 20 in that order. **Started by** and **Failure** do not sort.

The table fits the window. With less room, it hides **Started by** first, then **Length**. **Failure** always stays, because a row has no details panel to show it. A long message is cut short. Point at it, or move to it with Tab, and it slides to show the rest. Its tooltip holds all of it.

**Search**, first in the toolbar, narrows the list. Press **/** to reach it. It matches the note or the file name, the subject's name and Sparkplug ID, who started the job, how it ended, why it failed, and the job's ID. It also looks through older jobs that the foot's button has not loaded, up to the newest 1,000. With a column sorted, it looks through the first 1,000 in that order. The address keeps the search, so a link can carry it.

A message about a recording or a playback opens its tab with only that job listed, under **Showing one recording** or **Showing one playback**. Select **Show all** to see the rest. A job that is still running is not listed until it ends. The strip above the table shows it meanwhile.

A failure also raises the Grafana alert **Capture or Playback Failed**, for an hour. A recording or playback that is still queued or running long past its limits raises **Capture or Playback Stuck**. Press **Stop** to end it. A playback waiting for a playback worker that has stopped reporting raises **Playback Worker Not Reporting**. Each reaches the alert counter in the top bar, so nobody has to be watching this page. Select one there, or its pop-up message, and this page opens on the **Captures** or **Playbacks** tab, whichever the job was, with only that job listed. The job's alert is above the list, with **Acknowledge**. **Playback Worker Not Reporting** is about no one job, so it opens its rule on the **Built-in** tab of the **Automations** page, where it is acknowledged.

## Who can use it

Any role that can see plant history can read and download captures. Recording, replacing, playing back, uploading, stopping and deleting are for an Administrator or Shopfloor Manager only. Each of these acts, downloads included, is recorded in the Audit Trail with who did it. Other roles see those controls disabled, and each one says who can use it. An Operator has no access to this page at all, so it is hidden from the sidebar rather than shown as an empty table.
