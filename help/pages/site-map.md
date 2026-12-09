## What this page is for

The front page of Aber, on one card. The top names the enterprise and the site, and holds three lanes for equipment that belongs to no area. Below them, each area in service is drawn as its plan, with its cells pinned where they stand.

Open it to see whether the plant is up. When something is wrong, every lane, pin and chip takes you to the page that can fix it.

## What the controls do

- **The legend**, at the right-hand end of the toolbar, names the five states below. Hover an entry for its meaning.
- **Show archived areas** appears at the left of the toolbar while any area is archived, with the number archived. Archived areas, and the cells in them, are left off the map; hover the button to see how many cells and devices that is. Turned on, each archived area is drawn faded, with its plan and pins, because its cells are still in it and its topics still carry its name. An archived cell is never pinned.
- **Archived gateways and devices** are never on the map, whichever areas are shown. The lanes, the cards and the pins count only equipment in service. The Entities page's **Archived** tab lists the rest.
- **The hierarchy line** names the enterprise and the site. The enterprise is the Sparkplug group chosen at install (the `sparkplug.group_id` setting). The site is set on the Settings page, under Site. The Unified Namespace publishes under the site's name, so the line says when it is not set.
- **The lanes** hold equipment that belongs to no area: **Site-Wide**, **Simulated**, and **Unassigned** (devices and gateways nobody has given a location). Each lane has its own colour: Site-Wide is blue, Simulated grey, and Unassigned amber. A lane is filled with its colour only while it holds something. An empty lane stays grey, and shows its colour when you point at it or open it. Click a lane to list its gateways in the panel on the right, each with its devices under it (see **The tree** below). Click a name to open that item on its own page. **View in Devices** and **View in Gateways** appear in the panel only while the lane holds something to file, and the first is the main action. On a narrow card a lane shrinks to its icon; hover it for its name and counts.
- **A device set to Follow Gateway** is placed where its gateway is: in the gateway's cell, under Area-Wide in the gateway's area, or in the Site-Wide lane. It moves when the gateway moves. If the gateway has no location, the device is in the Unassigned lane. A device with a place of its own stays there.
- **The area cards** draw each area as its plan. Its cells, gateways and devices are counted at the top right. Area-Wide equipment is included in those counts and also shown on its own. A narrow card drops the counts: open the area to see its cells, gateways and devices in the panel's tree. A line under the plan says when some cells have no place on it.
- **Click an area card**, or press Enter on it, to open the area in the panel. Under its UUID and description is the area as a tree: its cells, then **Area-Wide** for the gateways and devices that serve the whole area. **View in Areas** opens the page that edits the area or uploads its plan. A card turns red while an alert nobody has acknowledged fires for a device in it. The panel lists every alert firing on the area's devices at the top, worst first, each with **Acknowledge**.
- **The pins** are the cells, coloured by the state of their devices. Click one to open its area in the panel, with that cell open in the tree. The pin of the open cell is drawn selected. Click it again to close the cell. To edit a cell or move its pin, open the cell on the Cells page from its name in the tree.
- **The tree** lists a cell's gateways under it, and each gateway's devices under the gateway. Click the arrow after a name to open or close what is under it. One cell is open at a time, and one gateway in it. A closed row says how many gateways and devices it holds. Click a name to open it on its own page.
  - Each row shows its state. A cell has its dot, coloured as its pin is. A gateway has its status dot, and **OFFLINE** or **STALE** when it is not reporting. A device has its dot, and **ALARM**, **WARNING** or **ACKNOWLEDGED** while an alert fires on it. Point at the device for the alert's name and summary. Acknowledge it in the device's drawer: click its name, or select the alert in the alert counter in the top bar.
  - **NOT PLACED** marks a cell with no place on the plan yet.
  - A device is in its own cell, or in its gateway's cell if it has none. So a gateway can serve a cell it is not filed in. There it is dashed, with where it is filed, such as **in Paint Shop** or **Site-Wide**, and lists only the devices filed here. Point at a gateway in its own cell to see how many of its devices are filed elsewhere.
  - A device with no gateway is listed straight under its cell.
- **Cells, Gateways and Devices (1/3 online)** over the tree does not count a quarantined device as online, or one awaiting its first birth. Each kind is counted on its own after the online figure.
- **Expand**, the two arrows at the top right of an area card's plan, opens the plan to fill the window. It is there when the area has a plan, or pins on its outline. Scroll or pinch to zoom in where the pointer is, and drag to move the plan. The **+**, **−** and **Fit** buttons in the corner do the same as the keys +, − and 0, and the arrow keys move the plan. The pins keep their size as you zoom, so pins that overlap on the card move apart. Click a pin to close the view and open its area at that cell. Esc closes it.
- **Unfiled cells** are listed under the areas until they are filed on the Areas page. A cell in no area has no plan to be pinned on. Click one to open it on the Cells page.

## What the states mean

- **Online** (green): at least one device here is online. Others may be offline; this says the place is talking to Aber.
- **Needs attention** (amber): a device here is quarantined, waiting to be approved. It outranks Online.
- **Nothing live** (grey): no device here is online, and none is waiting to be approved.
- **Alert firing** (a red pin with a pulsing ring; an amber or red badge in the panel): an alert is firing against a device here, and nobody has acknowledged it. The badge is red when the alert is critical and amber otherwise. The map shows the alert and judges nothing itself.
- **Alert acknowledged** (a pale red pin with a tick and no pulse; a pale red badge with a tick in the panel): an alert against a device here has been acknowledged, and is still firing. A device chip says **ACKNOWLEDGED**. If another alert here is not acknowledged, the place shows **Alert firing** instead.

A suppressed alert colours nothing. A suppression window keeps a device's alerts quiet during planned work, so the place shows the state it would have without them. Windows are set in the panel of a device, gateway or cell: see [Suppression windows](devices.md#suppression-windows).

Every state is what Aber last read. If the dashboard cannot reach the server for about 10 seconds, a strip under the top bar says **Not updating since** and a time. While it shows, treat what you see as out of date. It goes away when the next refresh works. If your session has ended, the strip says so instead and offers **Sign In Again**.

The sidebar marks the pages that have work waiting, with the reason in the item's tooltip. A firing alert that nobody has acknowledged turns the page red: Devices while a device has one, and Gateways while a gateway does. The count is of devices or gateways, not alerts. Amber marks the other work. Devices turns amber while a device is in quarantine. Gateways turns amber while a gateway that should be reporting is offline, but one still being set up does not count. Areas turns amber while a cell is in no area. When a page has both, it shows the red number and the tooltip names both. They are never added together. When a page's tabs are open in the sidebar, each number moves to the tab the work is in: Registered, Quarantine and Replay under Devices. Replay turns red while a replay lane has a firing alert, and only there: Devices does not count it.

Nothing on this page changes anything. Equipment is filed on the Devices, Gateways and Cells pages, an area's plan is uploaded on the Areas page, and a cell is placed on its plan from the Cells page. **View in Site Map**, in an area's or a cell's panel on those pages, opens this map on that area.

## The alert counter

The alert counter is the shield or warning sign in the top bar, on every page. Its number is how many alerts are firing that nobody has acknowledged. A suppressed alert is not counted either. The browser tab's title and its icon count the same. Select the counter to list every firing alert. To see an alert start while you work in another window, turn on desktop notifications: see [Desktop notifications](profile.md#desktop-notifications).

Select an alert in the list to open the place where it is acknowledged:

- **A device's or a gateway's alert** opens on the Devices or Gateways page. Click the row to open its drawer.
- **A machine identity's alert** opens the identity's drawer on the Access Control page.
- **A recording's or a playback's alert** opens the Capture page with only that job listed. The alert is above the list. An Operator cannot open the Capture page, so for an Operator it opens the alert's rule instead.
- **An alert an automation raised** opens that automation's drawer, under **Firing now**.
- **Any other alert** opens its rule on the **Built-in** tab of the **Automations** page, under **Firing now**. That includes an alert about a device or a gateway that Aber does not know.

The message that pops up when an alert fires or resolves opens the same place. So does a desktop notification.

To acknowledge an alert:

1. Open it from the counter, then select **Acknowledge** under the alert. A drawer lists every alert firing on its device or gateway at the top, worst first, each with its own button.
2. Choose a reason: **Investigating**, **Known cause**, **Planned work**, **Sensor or model fault**, **Threshold wrong** or **Other**.
3. Add a note if it helps. **Other** needs one. Everyone who can see the alert reads it.
4. Select **Acknowledge Alert**.

In the counter, the alert stays in the list, after the others, with a tick. It says who acknowledged it, when, and why. It names the person by their display name. Point at the name to see their email address. A person with no display name shows as their email address. It leaves the number until it resolves. If it fires again before it resolves, it stays acknowledged. Once it resolves, the next time it fires it counts again.

Operators, Shopfloor Managers and Administrators can acknowledge an alert. If someone else acknowledged it first, the dialog says who and when. **Withdraw**, under an acknowledged alert where it is acknowledged, puts it back in the number. The person who acknowledged it can withdraw it, and so can a Shopfloor Manager or an Administrator. Each acknowledgement and withdrawal is recorded in the Audit Trail.

A suppressed alert is listed last, with a crossed-out bell. It says until when, and the window's reason. It is not counted, it colours nothing, and nothing is sent about it. When its window ends, it counts again if it is still firing, and it shows as if it had just fired. See [Suppression windows](devices.md#suppression-windows).

To see the alerts that fired and cleared, select **Alert history** at the foot of the list. It opens the **Alerts** tab of the History page on the last 24 hours, with who acknowledged each and why. See [Alerts](history.md#alerts).
