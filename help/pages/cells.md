## What this page is for

A cell is a line or a bay on the shopfloor: the place gateways and devices are put. Cells are how Aber records where things are, and most filters elsewhere in the dashboard come down to a cell. Each cell is filed in an area and can be placed on that area's plan.

In ISA-95 terms a cell is a work center. It is not a "work cell", which the standard uses for one kind of work unit.

## What the controls do

- **The filters** are a search on the cell's UUID or name; the lifecycle filter; **Needs attention**; and **Empty**. **Clear filters** appears while any of them is changed.
- **The lifecycle filter** opens on **Active**. Tick **Archived** as well to see every cell, or untick Active to see only archived ones. Each value shows how many cells it holds.
- **New Cell** and **Edit Details** open the form. **Cell Name** and **Cell Icon** are what the rest of the dashboard shows. The icon is a picture from a fixed set. Point at a picture, or move to it with the keyboard, to see its name. It helps tell cells apart on the Site Map and in lists, and does not say what a cell does. If you may not edit a cell, you see **Propose a Change** instead, and an approver decides.
- **Area** files the cell in an area, or leaves it unfiled. Once you choose an area, **Place on the Plan** shows its plan: click to pin the cell where it stands. **Clear Place** removes the pin and keeps the cell in the area. An area with no plan shows the default outline. The Site Map shows only cells that have a place.
- **Area plan**, after the fields of the details panel, draws the cell's area's plan with this cell's pin ringed and the other cells small and dimmed. **Expand**, the two arrows in the top-right corner of the plan's card, opens the plan to fill the window, this cell still ringed. Scroll to zoom and drag to move it; Esc closes it. A cell with no place yet says **Not placed — set a place in Edit Details** there. An unfiled cell has no plan to show. The plan itself is turned, replaced or removed on the Areas page.
- **Description** is optional. When a cell has one, it shows under its name in the table here, and in its details panel.
- **The table** opens a cell's details panel when you click its row, or press Enter on it.
- **A column's heading sorts the table** by that column. Click it again to reverse the order, and a third time to go back to the usual order. A status sorts the most serious first, and an empty cell always sorts last. The page's address keeps the order, so a link or a reload shows the table the same way.
- **The table fits the window.** With less room, it hides **Gateways** first, then **Devices**. The details panel shows both.
- **Cell UUID** is the identifier to quote in a query or a ticket. Copy it from the details panel, where it comes first.
- **The table** lists each cell with its area, its gateways and its devices, as the Areas page lists an area's. A cell's area is a chip that opens the area.
  - **Gateways** and **Devices** are what is in the cell and in service: archived ones are not listed. A quarantined device comes first. Each is a chip that opens it on its own page, its dot showing its state. A gateway that is not reporting says **OFFLINE** or **STALE**. A device with an alert firing says **ALARM**, **WARNING** or **ACKNOWLEDGED**.
  - Each list is one line: the chips that fit, then **and N more**. For the gateways it opens the cell's details panel, which lists them all. For the devices it opens the Devices page on the cell's devices in service. Where there is no room for one chip, it says how many, as the same link.
  - To move a gateway or a device, open it from its chip and use **Edit Details** on its own page.
- **Gateways and Devices**, in the details panel, lists the cell's gateways, each with its devices under it. Click the arrow after a gateway to see its devices. A device whose own cell is this one, behind a gateway filed elsewhere, is under that gateway, which is dashed and says where it is filed. A device with no gateway is listed on its own. It reads as the Site Map's tree does: see [The tree](site-map.md#what-the-controls-do). In **Gateways and Devices (1/3 online)**, a quarantined device is not counted as online, and neither is one awaiting its first birth. Each kind is counted on its own after the online figure.
- **View in Devices** opens the Devices page on this cell's devices, archived ones included.
- **Unified Namespace Filter**, in the details panel, is what a program subscribes to for every reading from the cell's devices, such as `uns/Aber/Cardiff/Machine Shop/Bay 1/#`. It is a filter, not a topic: nothing is published to the cell itself. `#` matches every level below it. Click the filter to copy it. While the bridge is off, the panel says so.
- **Renaming a cell** moves the topic of every device in it, because topics are made from names. A program still on an old topic gets no new readings. While the bridge is on, **Edit Details** says how many devices' topics a rename moves. Their Sparkplug IDs do not change.
- **Edit Details** is the panel's main action, or **Restore Cell** for an archived cell, which asks first. **Attached Links**, **View in Audit Trail** and **Archive Cell** are in the panel too. **View in Site Map** opens the Site Map on the cell's area. A cell in no area has no such action. Archiving takes a cell out of service and starts a retention timer on the Entities page's **Archived** tab.
- **Attached Links** holds the cell's links, such as its Grafana dashboard. A dashboard address set on the cell before 1.7 is there, as a link named **Dashboard**.
- **Archive Cell** is greyed out while any device or gateway is in the cell, archived and quarantined ones included. Hover it to see how many. Move each one to another cell, or delete it, then archive the cell.
- **To move an archived device or gateway**, restore it, move it, then archive it again. Archiving it again starts its retention timer again. Or delete it with **Permanent Delete** on the Entities page's **Archived** tab.
- **A quarantined device** is in the Quarantine table on the Devices page, not in its list. Approve it into another place. One nobody registered can be rejected instead, which deletes it.
- **Suppression windows**, at the foot of the details panel, keep the alerts of every device in the cell quiet during planned work. A device is covered while it is in the cell: move it out and its alerts count again. A device's panel lists its cell's windows too, marked **From cell**. Scheduling, changing and ending a window work as on the Devices page. See [Suppression windows](devices.md#suppression-windows).

## What the states mean

- **Needs attention**: a gateway in the cell needs attention, or a device in it is quarantined. This is not the same as offline. A gateway created a moment ago and still being set up is not in trouble.
- **Empty**: the cell has no gateway and no device in service. Archived ones do not count. A cell with a gateway and no devices is not empty. The **Empty** filter uses this test. In the table, an empty cell's **Gateways** and **Devices** read **—**.
- **Unfiled** and **NOT PLACED** are jobs to do: a cell in no area, or in an area but with no place on its plan. **NOT PLACED** is on the area's chip. An area with no plan of its own draws the default outline, and a cell takes a place on it the same way. A placed cell's area chip says nothing more. The banner above the table lists devices that belong to no cell, a chip each. Past five, **and N more** opens them on the Devices page.
- **Empty is not broken.** A new install has no cells at all, and a cell with nothing in it reads **—** under **Devices**: the heading says what is missing.
- Moving a device to another cell does not change its Sparkplug address, so everything pointed at it keeps working. Its Unified Namespace topic does move, because that is made from names.
