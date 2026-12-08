### From 1.12.0, an outside app can be given reads

Read this if an Administrator has registered an app on **Access Control › Apps**. Nothing needs
doing.

Before 1.12.0, an app an Administrator registered learned who the person was and read nothing in
Aber. From 1.12.0 it still reads nothing until an Administrator selects **Change Grant** in its
drawer and chooses what it may read as the person who signed in: **Read AAS**, **Read Audit Trail**,
or both ([#1193](https://github.com/Harri-Llewelyn/Aber/issues/1193)). The app reads a choice only
where the person's own role reads it too, and it never changes anything. The consent page tells
each person what the app will read as them. Every app keeps the grant it has, which after the
upgrade is none.

The upgrade also closes a gap: an allowed app's token no longer receives, over Realtime, the changes
to areas, cells, devices, gateways and platform alerts unless its grant reads them. Aber's own apps
open no Realtime connection, so nothing of Aber's changes.

The gateway now lets an outside app's token through on reads of the API and of the AAS, and the
database decides what it reads. An upgrade deploys both, so use the release's chart in full rather
than updating one image.
