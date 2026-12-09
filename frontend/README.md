# Web Dashboard

**In short:** how the dashboard is built: its layout, how it reads and updates data, and the
conventions its pages share. Read this if you are changing the dashboard. To learn how to use it,
open the help panel on any of its pages.

React 18 SPA served by NGINX. Talks to Supabase directly via PostgREST, subscribes to a Realtime
change feed, and invokes edge functions for privileged operations.

```bash
cd frontend
npm install
npm test           # Vitest
npm run test:cov   # with coverage
npm run build      # production bundle
```

**To see a change running**, rebuild the image into the dev cluster from the repository root with
`npm run dev:up -- --only=frontend`, then open http://app.localhost.

**`npm run dev` (Vite on :3000) needs a stack that admits its origin.** The dashboard throws at
load until `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are set (on the dev cluster,
`http://api.localhost` and the `publishableKey` in `values-dev.yaml`), and the gateway answers only
the origins the chart derives, so `http://localhost:3000` must also be in `global.corsExtraOrigins`.

---

## Layout

```
src/
├── App.jsx                  shell, routing, auth gate, theme
├── routes.js                the addresses one page links to on another -- see Routing
├── api.js                   every server call, in one module
├── constants.js             PERMISSION_UUIDS and role mappings
├── lib/supabaseClient.js    the single Supabase client
├── components/
│   ├── tabs/                one file per tab, lazy-loaded
│   ├── modals/              detail and edit dialogs
│   └── common/              TagList, Model3DUploader, VocabularyPanel
├── help/                    the repository's help/, parsed at build time, and its search -- see Contextual help
├── hooks/                   usePermissions, usePolling, useRealtimeTable, useToast, …
├── utils/                   pure, unit-tested derivations
└── __tests__/               Vitest suites
```

---

## Key Patterns

### Derived state is computed client-side, never stored

A device's metric groups and findings (unmodelled metrics, values out of vocabulary), gateway
staleness, effective cell and provisioning-overdue all follow the same shape: **a pure function in
`src/utils/`, unit-tested, with no backend cron and nothing persisted that could go stale.**

The reason is concrete. Editing a schema reclassifies its devices *immediately*; a stored flag
would stay wrong until the device's next birth, and rebirths are rare.

### Several utils mirror SQL, and must be kept in step

| Util | Mirrors |
| :--- | :--- |
| `utils/sparkplugId.js` | the `sparkplug_id` generated column, and `gateways_sparkplug_group_format` (`sparkplugGroupProblem()`) |
| `utils/metricGroup.js` | the `metric_group` generated column and the spelling trigger |
| `utils/cellResolution.js` | `public.device_locations` |
| `utils/gatewayStatus.js` | `public.gateway_status` (90 s threshold) |
| `utils/schemaVersion.js` | the name `fork_schema()` gives a new version (`nextVersionName()`, mirror check 142), and `public.schema_version_base_name()` |
| `utils/deviceTags.js` | `ingestion/validate.py`'s Python mirror |
| `utils/sparkplugDatatype.js` | `functions/_shared/aas/sparkplugToXsd.ts` |
| `utils/model3d.js` | `functions/_shared/aas/model3dContentType.ts` |
| `utils/standards.js` (`mtconnectSemanticId()`) | `mtconnect_vocabulary.semantic_id`, as `0002` seeds it |
| `utils/units.js` (`UNIT_SYMBOLS`) | the units the Add Metric dialog's list offers, which `0002` seeds as the MTConnect `UNIT` and `NATIVE_UNIT` rows, the units the ISO 22400 and OPC UA rows prefill, and the example metrics' units (mirror checks 102 and 103) |
| `utils/ashrae223.js` (`ASHRAE223_GROUP`) | the one metric group registered under ASHRAE 223P, and the group its seeded metrics file under |
| `utils/standards.js` (`VDA5050_GROUP`, `vda5050FieldType()`, `VDA5050_SEMANTIC_NAMESPACE`) | the metric group registered under VDA 5050, the name `metric_catalog_name_format` admits for each seeded field, and the namespace the generator, the table's CHECK and i3X mint and read the ids under (mirror checks 117 and 118) |
| `utils/standards.js` (`STANDARDS`) | the `standard` each arm of `concept_definitions` carries, and the one a metric group is registered under (mirror check 119) |
| `utils/qudt.js` (`QUDT_VERSION`, `QUDT_KIND_NAMESPACE`, `QUDT_LABEL`) | the release the generator reads, the namespace the tables' CHECKs, i3X and the exporter name a quantity kind's id under, and the label the view gives QUDT's arm, which `STANDARDS` leaves out because no metric is filed under it (mirror checks 123 and 124) |
| `utils/idtaTemplates.js` (`CARDINALITY_LABELS`) | the cardinalities `idta_template_elements` admits and the template generator reads (mirror check 153) |
| `utils/nameplate.js` (`MANDATORY_ADDRESS_ELEMENTS`, `mandatoryNameplatePaths()`) | what a nameplate must hold before the exporter (`functions/_shared/aas/shell.ts`) names its template (mirror check 160) |
| `utils/historianBackupSchedule.js` (`nextHistorianBackup()`) | the historian backup sidecar's schedule, `physical_backup_missed_slot()` and `physical_backup_type()` in `timescaledb/physical_backup.sql` |
| `hooks/usePermissions.js` (`DEFAULT_ROLE_PERMISSIONS_MAP`) | the `role_permissions` grants, as the chain seeds and withdraws them |
| `utils/alertAcknowledgement.js` | the acknowledgement reasons `platform_alerts_acknowledgement_reason_valid` and `acknowledge_alert()` admit, and the roles `acknowledge_alert()` and `withdraw_alert_acknowledgement()` allow (mirror checks 45 and 46) |
| `utils/unsPath.js` (`placeNameProblem()`) | the characters `areas_name_topic_safe` and `cells_name_topic_safe` refuse in a name (mirror check 64) |
| `components/tabs/SettingsTab.jsx` (`coerceValue()` and a number field's `step`) | `system_settings.whole_number` and the sentence of `system_settings_whole_number_guard()`: a whole setting's field takes a step of 1 and refuses a part value, any other number takes any step (mirror checks 98 and 99) |
| `utils/gatewayType.js` (`gatewayTypeChange()`) | what `clean_up_after_a_gateway_type_change()` ends when a gateway's type crosses Remote's boundary: the setup state, the enrolment states, and the remote arm of `gateway_has_broker_credential()` (mirror check 68) |

Each is guarded, by `scripts/check-mirror-drift.mjs`, a CI step, or `test_aas_export.py`.
`sparkplugId.js` matters most — it derives an **immutable wire identity**, so a divergence cannot
be corrected in place.

`check-mirror-drift.mjs` reads the **whole applied migration chain in filename order and takes the
last definition of each function**, because migrations are replayed on every boot with no ledger:
`ensure_gateway_status_view()` was declared in `0001` and redeclared in archived `0025`, and for a
while the guard was reading the dead one.

One more mirror — `modelledMetrics()` — is behaviour rather than a literal, so it has a **fixture
contract** instead: `test-harness/fixtures/modelled-metrics.json`, asserted by five implementations in
four languages. See [Migrated design notes](#migrated-design-notes) for what that fixture caught.

`utils/payloadConformance.js`, Validate Payload's copy of `ingestion/conformance.py`, has one too:
`test-harness/fixtures/payload-conformance.json`, asserted by vitest and by
`ingestion/test_payload_conformance.py`. Where the languages differ it gives Python's answer:
Python's equality in an `enum`, `repr()` and `'%g'` in a detail, and a `pattern` translated to
match as Python's `re` does (`.`, `$`, `\d`, `\w`, `\s` and `\b` all differ). A pattern outside that
translation is reported as not checked here, never guessed. The translation leaves Unicode
versions aside: a character newer than one side's tables can still class differently.

What the two schema builders write is held to what ingestion reads the same way:
`test-harness/fixtures/schema-builder-output.json` is a catalog, some typed ranges and the
definition both builders must produce from them (`schemaBuilderContract.test.jsx`), plus readings
whose findings `ingestion/test_schema_builder_contract.py` asserts against that definition. Both
builders build each entry with `catalogPropertyEntry()` in `utils/schemaProperty.js`.

### Permission gating

`hasPermission(uuid)` from `usePermissions`, against `PERMISSION_UUIDS` in `constants.js`. Gating
is a UI affordance only — RLS is the enforcement, and every gated action is independently refused
by the database.

### A tab can be gated by role

A page's `TABS` entry takes a `role` or a `permission`, and so does each of its `pageTabs`. System's
Logs tab (`SYSTEM_LOGS_TAB`) carries `role: 'Administrator'` on a page every role opens.
`tabIsVisible()` decides both, and `visiblePages(hasPermission, userRole)` in `navigation.jsx`
returns the pages a viewer may open, each with only the tabs they may see. `App.jsx` computes it
once, and the four places a tab is offered read that one answer:

- **the rail**, whose list of a page's tabs is the page's `pageTabs` as `visiblePages` gives them;
- **the search**: `buildTargets()` offers a card that opens a tab only while the page's tabs hold
  it;
- **the page's tab bar**: the page asks `tabIsVisible()` for the gated tab itself, as System does
  for Logs, because it builds its bar from more than the list;
- **the address**: `urlNamesWithheldTab()` sends anyone who opens a tab they may not see to the
  page's first tab, query and all, as a hidden page sends them to the Site Map. It waits for the
  role, so an Administrator reloading on the tab stays there; System holds its own address too,
  through `useUrlTab`'s `ready`, until `rolePending` is false.

Hiding a tab removes a signpost and nothing more. Logs is read through `service-logs`, which refuses
everyone but an Administrator for itself. `tabRoleGating.test.jsx` holds the four places.

### What looks clickable

Only what acts looks clickable. `.mono` is a typeface and takes the text colour; accent colour
means a real link (the System page's open chip, a `.count-link`). An id that copies is a
`CopyableId`: a bordered monospace chip with its copy icon at rest and a tick after a copy. A value a
dialog hands over is a `CopyField` ([A value to copy](#a-value-to-copy)). A long
id passes `truncate="start"` to keep its last 24 characters and cut the middle
(`https://aber.lo…s/iso22400/EFFECTIVENESS`). A cut value slides on
hover or focus (`OverflowText`); with `truncate="start"` the cut part slides towards the end it keeps.
The copy and the aria label always carry the full value. The tooltip carries it whenever the chip is
cut, measured as the pointer or focus arrives, and otherwise says "Click to copy this {label}". A read-only or disabled `.form-control` takes the page background and muted
text, and `.btn-warning` is the amber button for a risky action that is not destructive.

### The rail opens when the pointer rests on it

In the rail's Hover mode, `Sidebar` opens the panel only once the pointer has rested on the rail for
150ms (`RAIL_OPEN_DELAY_MS`, through `hooks/useHoverIntent.js`). A pointer crossing the 52px strip
on its way somewhere else takes less, so the panel no longer flicks open and shut. Chrome and Edge on
Windows send hover events to a window that is not the active one, so a pointer passing to another
app did exactly that. Leaving shuts the panel at once, and a click during the wait still navigates.

Keyboard focus opens the rail at once, in every mode. Two kinds of focus are not keyboard focus:

- **A click's focus.** A focus that arrives while the pointer is on the rail is a click, and is
  ignored so the panel does not stay open over the page it opened. "On the rail" is a flag set the
  moment the pointer enters, not the delayed open state: read against a panel still shut, a quick
  click would look like a Tab and hold the panel open.
- **The window coming back.** A link clicked with the mouse keeps focus. When the window is activated
  again (Alt+Tab, a screenshot overlay closing), the browser focuses it again, with no previous
  focus (`relatedTarget` is null). The rail's blur notes whether the panel was open as the window
  lost focus (`document.hasFocus()` is already false then), and that return puts it back as it was.

Tab moving from one of the rail's controls to another is not leaving it, so the blur in between
does not shut the panel. Shutting it would hide a page's chevron and tabs, which show only on the
wide rail, from under the focus arriving on them, and the browser would drop that focus.

### The rail lists each page's tabs

A page with tabs (`pageTabs` on its `TABS` entry) is a `SidebarPage`: its link, a chevron, and a
list of its tabs' links beneath it. It is the WAI-ARIA disclosure navigation pattern, not a tree:
the chevron is a `<button>` with `aria-expanded`, `aria-controls` and a name of its own ("Show the
Devices tabs"), 28px square, and the list is a `<ul>` of `<a href>`s to each tab's address. Tab
reaches the page's link, the chevron, then each tab; Enter or Space on the chevron toggles it.
There are no arrow-key rules, which a tree would bring and nobody expects in a menu.

- **Which pages are open.** Arriving on a page opens its tabs and marks the current one
  `aria-current="page"` (its page's link then says `aria-current="true"`); a change of tab moves
  the mark. Arriving also closes every other page's tabs, those opened by hand included: any change
  of page does, from the rail, a link, `[` and `]` or the address bar. Until then, pages opened by
  hand stay open together. Closing the current page lasts until the next arrival on it.
- **Collapse all tabs**, the foot's item under the account control, closes every list, the current
  page's and Profile's included. While none is open it is `aria-disabled`, dimmed and inert but still a Tab stop,
  rather than hidden, so the foot never changes height. It is 34px, the row the account menu's
  arrow is measured from.
- **Counts.** A signal from `useNavSignals` belongs to a page and is built from parts, one for each
  condition the viewer can act on there (`utils/navSignal.js`). `signalTabs` names the tab each
  part is about: Devices' firing alerts on Registered, its quarantine on Quarantine and its replay
  lanes' firing alerts on Replay, and Approvals' proposals on Awaiting a decision. While the page's tabs are on screen each number
  moves to its tab, named as the tab bar names it ("Quarantine, 3 waiting"), and the page's link
  reads plain. Otherwise the page's link carries the most urgent part's number, `danger` before
  `warning`, and its title and label name every part ("2 devices with a firing alert · 1 device
  awaiting zero-touch onboarding approval"), so no number shows twice and none is the sum of two.
  A page whose tabs are not listed, Gateways, keeps both counts on its link the same way.
  A `tabOnly` part shows on its tab alone, and never on the page's link, whatever the rail
  shows: Devices' replay lanes, which are not the plant's devices. Devices' firing alerts count the
  devices Registered lists by default (`deviceAlertsByTab()`): an alert on a lane, an archived
  device or one in the queue is not among them.
- **A firing alert is `danger`.** The rail's danger tone is `--danger-text` on a page or tab and a
  count filled with `--danger` under `--danger-contrast`, as the warning tone is, held to AA in
  both themes by `railDangerContrast.test.js`. The alert counts read the list `usePlatformAlerts`
  keeps for the header's counter, handed to `useNavSignals` by App: no second read and no second
  Realtime subscription. An alert counts while nobody has acknowledged it and no window keeps it
  quiet, once for each device or gateway, for a viewer who may acknowledge it (`mayAcknowledge()`,
  the check a drawer's Acknowledge button uses). The rail entry opens the tab its lead count is
  about (`signalTabOf()`): Registered, the bare page, while an alert leads, Quarantine while
  quarantine is all it flags.
- **No tooltips** on the tab entries. A tooltip on every row would flash as the pointer moves down
  the rail, and the tab bar's tabs already carry each tab's sentence.
- **The modes.** The list shows only on the wide rail: as it opens in Hover mode, always in Expanded
  mode, and on keyboard focus. Collapsed mode has no room for it, and the page's own tab bar is one
  click away, so a click on a tabbed page's icon opens the page, as any page's does.
- **Settings' categories** come from the database, so the rail lists `SETTINGS_TABS`, the frontend's
  copy in the database's order, before the page has read them. A category missing from it still
  shows on the page. System lists its three groups, and Logs for an Administrator ([A tab can be
  gated by role](#a-tab-can-be-gated-by-role)); the page adds a tab for any service type no group
  claims.
- **Profile's tabs are at the foot.** Profile is not among the pages, so its `TABS` entry carries
  `foot`, and `Sidebar` draws its chevron beside the account control, in `.sidebar-account-row`,
  and its list with the same `SidebarTabList` every page's list is drawn by. The list follows the
  chevron in the markup, so the Tab order is the account control, the chevron, each tab, then
  Collapse all tabs; `order: -1` draws it above the account row, so the row does not move under
  the pointer. The foot is pinned, so an open list takes its rows from the page list, which scrolls
  behind it. It opens on arrival, closes on the next, counts towards Collapse all tabs and shows
  only on the wide rail, as a page's does. The account control still opens the account menu.

### Tooltips

Every tooltip in the dashboard is its own bubble (`common/Tooltip.jsx`), never the browser's
`title`. A `title` shows after about a second, never to a keyboard and never on a touch screen,
screen readers read it unevenly, and on an icon-only button it was often the only name.

- **Three outcomes for a `title`.** *Drop* it where the control already says the same in visible
  text. *Convert* it where it says something a keyboard or touch user needs: wrap the control in
  `<Tooltip text="…">`, and give an icon-only button an `aria-label`, so its name never depends on
  the tooltip. *Move* it where it is a hint repeated on every row: say it once, on the column
  header. `SortHeader`'s `title` is its button's tooltip, and `ColumnHeader` is a header that
  cannot be sorted with one.
- **Converting a control** is one wrapper:

  ```jsx
  <Tooltip text="Send the bundle to the gateway again">
    <button type="button" className="btn btn-ghost btn-sm" onClick={resend}>Resend</button>
  </Tooltip>
  ```

  It adds `useTooltip`'s handlers and `aria-describedby` to the control, keeps the control's own,
  and draws the bubble beside it. With no `text` it draws the control alone, in the same place, so
  a tooltip that comes and goes never remounts it. Text that is the control's name (its
  `aria-label`, or its own text shown whole where it is cut short) is not read again as its
  description. A tooltip shows on hover and focus, so it goes on something that takes focus; a
  sentence about anything else belongs in visible text or a `HelpTip`, or on the column header.
  A control that gets focus back, as a dialog's opener does, shows its tooltip, and the first
  Escape closes that. A field that is wrong (`fieldErrorProps`) shows its tooltip to the pointer
  alone: the bubble opens where its `FieldError` is. A component that draws a control takes the text as a prop and wraps its own
  element: `ActionButton`'s `title` and `deniedTitle`, `RouteLink`'s, `CopyableId`'s and
  `AreaPlanPin`'s `title`, and a `ContextPanel` action's. `Badge`'s `title` is the one on
  something that takes no focus, so a pointer alone sees it. An icon-only button is a `TipButton`,
  whose name is its `label` and whose bubble repeats it without describing it again
  (`describe={false}`). A drawer field's sentence is its `help`, a HelpTip beside the label, which
  a keyboard and a touch screen reach; fields take no tooltip.
- **In a test**, `src/test/tooltips.js` finds a control by its tooltip (`getByTooltip`), reads
  one (`tooltipOf`) and reads a HelpTip's sentence (`helpTipText`). A closed bubble is in the document, hidden, so a `getByText` that would also
  match a tooltip's words passes `{ ignore: '[role=tooltip]' }`.
- **The words.** About 20 words, plain sentences, no code, and never the visible label again.
- **The guard.** `npm run lint:js` fails on a `title` on an HTML element or an `Icon*` (which
  passes it to its `<svg>`) in `frontend/src`, a `no-restricted-syntax` rule in
  `scripts/lint/eslint.config.mjs`. A component's prop named `title`, such as a dialog's heading,
  is not matched. `title` stays where it is what the element
  means: `<abbr>` and `<iframe>`, which the rule lets through, and an SVG's `<title>` element,
  which is not an attribute. A link whose text is its own address, cut short, wants
  `<Tooltip text={url}>`, which shows it whole; a `title` there takes an
  `eslint-disable-next-line no-restricted-syntax -- the text is the address`. No file is let off
  the rule: `scripts/lint/browser-tooltip.test.mjs` fails on a block that turns it off, on a line
  let off with no reason, and on any `title` left in the dashboard.

### Tooltips on a tab

A tab explains itself in a tooltip, its `description` in `TabStrip`'s `tabs`. It is there to help
someone choose a tab, so it must be readable before the tab is opened. The browser's own tooltip
(`title`) is not used: it shows after about a second, never to a keyboard and never on a touch
screen, and screen readers read it unevenly.

- **One bubble.** `common/Tooltip.jsx` draws the bubble for HelpTip and for every tab, so the two
  always look alike (`.tooltip-bubble`, beside `.help-tip` in `App.css`). Inside an open native
  dialog it goes into the dialog, which sits in the top layer above anything portalled to `<body>`.
  The Audit Trail drawer's step buttons use `useTooltip` too, so a button at an end can say why on
  keyboard focus.
- **It points at its control.** The bubble carries an arrow on the border facing the control, drawn
  as the popovers' are (*Popover arrows* in `App.css`). `placeTooltip` puts the bubble below the
  control, or above a control low in the window, with the arrow hanging from the bottom border. It
  sets `--arrow-x` to the control's centre, measured from the bubble's edge. Near the window's right
  side the bubble ends at the control's right edge rather than being pushed left, so a short bubble
  still reaches it. The script places the arrow for the widest bubble, 320px; the stylesheet keeps
  it 14px (`ARROW_INSET`) inside a narrower one, which only the browser can measure.
- **When it shows.** `useTooltip` shows it once the pointer has rested on the tab for 300ms
  (`TOOLTIP_DELAY_MS`, through `useHoverIntent`, as the rail does), so bubbles do not flash as the
  pointer crosses the bar. Keyboard focus shows it at once. A press, the pointer leaving, blur, a
  scroll and a resize close it, and so does Escape, from the shared stack, before a drawer behind it.
  A press's focus is not keyboard focus, and the focus a window hands back when it is activated
  again is treated as the rail treats it.
- **What a screen reader hears.** The tab's `aria-describedby` names the bubble, which is in the
  document, hidden, while closed. So the sentence is read with the tab's name, "Quarantine,
  3 waiting", whether or not the bubble shows.
- **How long.** Plain sentences, 20 words at most, no code: the tooltip appears whenever the
  pointer rests on the bar, which is more often than a `?` is opened. Anything longer goes on the
  page's help page. `tabTooltips.test.jsx` holds each page's sentences to that.
- **Where the sentences live.** Beside each page's tab list (`SECTIONS`, `QUEUES`, `VIEWS` and the
  like). Settings' categories come from the database, which has no description for one, so their
  sentences are `CATEGORY_DESCRIPTIONS` in `SettingsTab.jsx`; a category missing from it has no
  tooltip. Vocabulary's are each standard's `hint`, and each standard's description and caveats
  are on the Vocabulary page's help page. System's are its groups' descriptions.

### Derived lists in a tab are memoised, and the dependency list is the contract

`DevicesTab` holds around thirty pieces of state, so *any* of them — opening a modal, a Realtime
tick, one keystroke in the search box — re-renders the whole component. Its filter predicate is not
cheap: it resolves each device's schemas, tags, gateway and effective cell. Recomputing that for
every device on every render is what turns a search box sticky on a real fleet, and the cause is
nowhere near the search box.

So the roster's facets (`applyFacets()`, whose rows sort into `filteredAssets` and whose counts
give `attentionCount` as `facetCounts.attention`), the Replay tab's and `tagOptions` are `useMemo`d,
the helpers a facet calls (`needsAttention`, `statusesOf`, `cellLanesOf`) are `useCallback`s of
what they read, and the per-row `gateways.find(...)` / `cells.find(...)` scans are hoisted into
`gatewayById` / `cellById` Maps. **Miss a dependency and the table silently stops responding to
that filter** — a worse bug than the slowness, so the list names every value the facets read.

### A group of rows opens and closes under one heading

`common/GroupHeading.jsx` is the heading of a group of rows a reader can close. It is a disclosure
button (the WAI-ARIA Disclosure pattern) with a chevron, an optional icon, the group's name and its
count: "Devices · 12". The chevron points up while open and down while closed, and the name takes
`.table-group-label`'s look. `detail` takes words, cut before the name is (`OverflowText`): a Filters
panel's section says what is chosen in its list. Beside a count they come after it, as on the Entities
page: "Gateways · 81 · last deleted 25 Nov". Drift check `600` refuses a page's own heading.

```jsx
<GroupHeading open={open} onToggle={() => toggle(kind)} label="Devices" count={12}
  countLabel="12 lanes" icon={<IconCpu size={12} />} controls={lanesId} />
```

- **The page keeps the state.** The button only reports a press. The page decides which groups are
  open, hides the element named in `controls` while its group is closed, and lays out the row the
  button sits in. A screen reader hears the name and `countLabel`: "Devices, 12 lanes".
- **A list whose groups start closed keeps them with `useOpenGroups()`** (`hooks/useOpenGroups.js`): the
  Metric Catalog, the Vocabulary page and the Entities page. A search or a filter opens every group it
  matched, whatever a person had closed before it, and a person may close one of those. Once the search
  goes the groups are as they were. Which are open is kept while the page is open, and not in the address.
- **A closed group still shows what happened in it.** On the Audit Trail a closed section's heading
  row keeps one summary track, with every event of its lanes clustered as a lane's are. Opening an
  event there opens the section too. History's Overview groups its lanes by area and cell under the
  same heading, and a closed group's row carries its devices' counts merged.
- **Which groups are closed belongs to the viewer, in this browser.** The Audit Trail keeps its
  closed sections in localStorage (`aber_audit_trail_closed_sections`, read and written inside
  `try`), not in the address, so a shared link opens every section. Expand all and Collapse all
  (`ExpandAllToggle`, outlined) sit at the start of the row above the sections
  ([The toolbar](#the-toolbar) says why it is not in it).

### Cut text slides on hover or focus

`common/OverflowText.jsx` draws one line that may not fit, cut with an ellipsis at rest. While the
pointer is on it, or on the button, link or label it sits in, or that control has keyboard focus,
text that is really cut slides at about reading pace (`SLIDE_PX_PER_SECOND`) until its end shows. It
slides back when they leave. A label's focus is its checkbox's. An option highlighted while the focus is
elsewhere, as in the top bar's search, passes `active`, which slides it as focus does.

- It never moves by itself, and under `prefers-reduced-motion` it does not move at all, so the
  control's tooltip must carry the whole text, or the text must wrap there (a list picker's rows,
  and the rail's tabs, which carry no tooltips).
- A tap slides nothing. The mouse events and the focus a tap raises are ignored, and a tooltip
  carries the whole text there too.
- The control is the nearest button, link, label or element a keyboard reaches. A dialog or a
  panel that takes the focus by script (`tabindex="-1"`) is not one, so a line with no control of
  its own reacts to the pointer on itself. `host`, a ref, names the control where the line sits
  beside it: `SearchInput`'s placeholder over its field, and a plan's pin inside a card that takes
  the focus.
- It measures as it activates (`scrollWidth` against `clientWidth`), so a drawer opening needs no
  listener. `onMeasure(cut)` hears each measurement.
- Where a tooltip does not already say the whole text, it says it while the text is cut, through
  `onMeasure`: a group's name and `detail` (`GroupHeading`), a list filter's chosen values, a copy
  chip's value, an area card's name and a plan pin's label. Where the words are the control's
  name, the tooltip does not describe it again (`describe={false}`).
- `SearchInput` draws its placeholder through it, over the empty field. The field keeps its native
  `placeholder`, transparent, for a screen reader.
- The whole text is always in the DOM, so a screen reader hears all of it.

Every line the dashboard cuts is one. Drift check 614 refuses `text-overflow: ellipsis` outside
OverflowText's own rule, an inline `textOverflow`, and a chip's name (`.chip-name`) on anything else.

### A unit is a symbol where it is read, and a code where it is exchanged

The catalogue holds MTConnect's unit names, and a person reads `°C` for `CELSIUS`: `unitSymbol()`,
`withUnit()` and `unitAndCode()` in `utils/units.js`, from the one map `UNIT_SYMBOLS`.

- **A symbol is read** in History's chart titles, heads, ticks, ranges and heat maps, the Metric tab's
  list, the Devices drawer's derived values and the Automations editor's help. The words functions in
  `utils/history.js` (`readingWords()`, `chartTitle()`) say it, so a chart cannot print a code.
- **A code is exchanged.** The export's CSV, the AAS exports and the APIs keep the catalogue's code,
  which other programs read. The data in the page's state is the code too: the symbol is made where
  it is printed.
- **The Metrics page says both**, `°C (CELSIUS)` (`unitAndCode()`), in its Units column and its
  drawer, because it is where a code is chosen. The Add Metric and Add Derived Metric dialogs, the
  metric picker and the vocabulary pages show the code.
- **A code with no symbol shows as it is.** A derived rate takes its counter's symbol per hour
  (`kW/h`). `%` and `°` stand against the number (`42%`, `90°`) and any other symbol follows a space
  (`18.8 °C`), so a range says them at each end (`0% to 50%`). A time in state is `SHARE_UNIT`, a
  percentage of its own, and is not in the map.
- **Checks.** Mirror checks 102 and 103 (`scripts/check-mirror-drift.mjs`) fail on a unit the Add
  Metric dialog's list, a prefill or an example offers that has no symbol, and on a symbol no source
  offers. Docs-drift check 373 holds the files that read to the map and the files that write data out
  away from it, and 374 the symbols the documents name.

### A page's summary is one row of figures

Backups, Cold Storage and the System page's Ingestion & Messaging tab sum up their list in one row
of `common/SummaryCard.jsx` figures between the toolbar and the table. **The row is a band of the
page's card, and each figure a segment of it:** a 1px rule runs between two segments, and nothing
frames the row or any figure. Each title follows a marker: a dot in the figure's `hue` (grey without
one), which becomes the warning or danger icon while the figure warns or fails. That segment alone
then keeps a faint tint of its tone. Backups gives its four figures a hue each, blue, violet, teal
and slate, chosen away from the state colours. A figure that opens something is a `<button>` that
ends in a chevron; one that opens nothing is a focusable group, so its tooltip still shows from the
keyboard. A figure that opens another application's page, as the System page's figures open their
Grafana panels, is a link to a new tab, with the external-link icon where the chevron goes. A
`wide` figure takes two segments' room, for a figure in three parts. The state is in words on a
`role="status"` line, and the whole figure in sentences is the shared Tooltip and, after the title,
the accessible name.

This reverses the look decided for Backups on 2026-10-20 (#894): a card per figure, drawn like the
Site Map's lanes with a 4px cap, inside the page's card. Three frames deep, the borders and gaps took
room from the figures, and the row read as cards stacked on a card rather than one summary. #894's
other decisions stand: the state in words, Backup runs opening the newest run, the last run's
duration and the oldest restorable backup in the tooltip, the fixed height, and the load error and a
backup in flight at full width. The Site Map's lanes keep their own look.

A segment that opens something hovers as a table row does, with `--bg-glass`, except one that warns
or fails, which keeps its tint alone: the two together cost its muted lines AA in the dark theme.
The open segment carries the rail's current-page bar laid along its foot, a 3px accent border, and
focus is the accent outline inside it, since the row clips anything outside a segment.

**Every line is one line high, cut short with an ellipsis**, so a warning changes a figure's marker,
tint and words but never its height, and the list does not move. That is the point of the design:
the stat strip and the full-width callouts it replaced grew a row per warning, and at 1366×768 the
Backups list showed one run under two warnings. A figure whose state comes and goes passes
`state={null}` while it has none, which keeps its status line, empty: the row stays as tall, and
the line is there to announce the state when it arrives. What a figure holds is chosen for what someone acts
on; the rest (a duration, the oldest restorable backup) is in its tooltip. Anything with a button
of its own, such as a backup in flight with Cancel, stays full width outside the row, since a
button cannot sit inside a segment that is one. The row is four across, two by two below 1100px and
one column on a phone, by the window rather than the card, so a drawer opening beside the page
does not move a figure from under the pointer. The tints, the markers and the hues are measured in
`themeContrast.test.js`; a badge in a figure sits on `.summary-card-badge`, the card's own ground,
because a badge's ink has too little headroom over its own tint to survive a second one.

### A dialog's header names its act

`Modal` draws one header for every dialog: the act's icon, the title, the record after a dash, and
a lead under them. `dialogFooters.test.js` and drift check 612 read every dialog's.

- **The title is the act, in Title Case:** Edit Area, Archive Device, Upload Capture, never
  "Confirm". It names the act as the button that opens it does. A viewer names what it shows: Area
  Plan, Digital Nameplate.
- **The record goes in `subject`.** `Modal` and `ConfirmModal` draw it after the title, in `mono`:
  "Edit Area — Assembly", "Archive Device — CNC Mill 01". No dialog writes the dash, quotes or
  brackets itself. A long name wraps in the title and is never cut. A form that makes a record has
  none yet, so New Area has no subject.
- **Every dialog has an icon, sized 18, and it follows the act.** The table below says which. An act
  not in it keeps the icon it has. One with none takes the icon of the button that opens it, such as
  Set Up Gateway's download arrow, or else its page's. When a long name wraps the title, the icon
  keeps its size beside the first line, which is as tall as the close button and level with it.
- **Every form has a lead:** one sentence saying what the dialog will do. It is the dialog's
  accessible description, read after the title. A sentence that said it elsewhere, in a callout's
  first line, a hint or a paragraph at the bottom, is the lead instead. A confirmation's message is
  its lead. A viewer, and a step that shows a result, may have none.

| Act | Icon |
| :--- | :--- |
| Edit | `IconPencil` |
| Archive | `IconArchive` |
| Remove, Delete, Permanently Delete | `IconTrash` |
| Restore | `IconRefreshCw` |
| New, Add, Register | `IconPlus` |
| Upload | `IconUpload` |
| Export | `IconDownload` |
| Delivery Log, a viewer of a log | `IconClipboardList` |

### A dialog keeps its buttons in view

`Modal` is a flex column capped at the window height. The header row, the error slot and the footer
(`.modal-actions`) keep their size; only `.modal-body` (the lead and the children) scrolls, so Save
never scrolls away and an error never pushes it down. `.modal` itself must not scroll. A dialog
whose list should take the leftover height passes `fill` and marks that child `modal-fill`; the
schema editor's metric list does, and so do the two YAML editors (Edit YAML and the Derived tab's),
whose text scrolls inside the editor. A fixed `max-height` on a list inside a dialog is a guess at the
window and is not needed any more.

**A dialog keeps a margin from the window's edge** at every width: the page's `--gutter`, the same
on both sides. A step wider than the window narrows to the window less that margin, so at 600 wide
the `wide` step is 576px. `window` is that width at every window size, with no maximum: 1896px at
1920 wide. `full` sets its own margin.

**A table in the body keeps its header row in view** while its rows scroll, with its sort buttons.
`.modal-body thead tr` is sticky at the top of the body, so every dialog with a table gets it: the
Delivery Log, Device Configuration Parameters and Play Back Capture's devices. The table's
`.table-wrap` does not scroll inside the body, since a wrap that did would hold the header to itself.
A table that scrolls inside itself (`.table-scroll`, or a `modal-fill`) pins to its own scroller.

The header row holds the title and the controls: a dialog's `headerActions`, then the close button.
The title takes the rest of the row and wraps inside its own column, with `overflow-wrap: anywhere`
for a file name that has no break. It is never cut with an ellipsis, since the end of a file name
is the part that tells two apart. The controls keep their size and sit at the top, so the close
stays on the title's first line however long the title is. Controls too wide to leave the title 12
characters (the Site Map's legend in the expanded plan) wrap to a line below it, and narrow to the
row.

**A long list is chosen from a list picker** (`common/ListPicker.jsx`): a search, then rows with a
tick that scroll inside themselves. The search narrows what is shown, never what is chosen, because
the dialog holds the choice. `single` makes the ticks radio buttons for a dialog that takes one. The
list takes the height the dialog leaves; a caller that cannot show a long list at the window's height
gives it a class with `listClass` (`.dialog-picker-list` is 220px), or a size computed from its rows
with `listStyle`, as `SchemaPicker` does. With a `legend` it is a fieldset, named by
the legend and by how many are selected. Its rows are native checkboxes, so Tab and Space need no
handler. Two pickers build on it.

- **`MetricPicker`** groups the catalog's metrics and adds the standard filter. A catalog metric is
  always chosen from it, never from a dropdown, which stops being usable as the catalog grows: the
  schema editor, which adds a draft's stored keys with `renderNote`, Add Derived Metric, and Deprecate
  Metric's Superseded By. The vocabulary pickers in Add Metric (MTConnect's data item types and the
  others) are still grouped dropdowns.
- **`SchemaPicker`** lists the schemas a device can have, in Register New Device and Edit Device
  Configuration. A row is two lines: the name and version, with the Schemas page's badge while the
  version is not in force, over the metric count and the description. The search reads the name, the
  description and the names of the metrics a schema models, all from the definition the page already
  holds. A schema found by a metric names it in place of its description, so the row is no taller. The
  list is as tall as the schemas it offers, up to 200px (three rows and the next one's name), and a
  search never changes it. The schemas ticked as it opens come first, and ticking moves no row. Under
  reduced motion a row's cut text wraps, since a tooltip on a row would cover the rows under it, and
  the list is always 200px.

**A schema has one editor** (`common/SchemaEditor.jsx`), the body of Build Schema from Catalog, of a
draft and of a read-only version, so a person meets one form. Drift check 592 holds it.

- **The fields stand in one order:** the name, the description, the semantic id, then the metrics with
  their ranges. They are two to a row while there is room, at the `wide` step, so the dialog's body does
  not scroll at 1920 × 917. The metric list takes the height they leave, and below 210px the body scrolls
  instead. What is said about the list stands around it, so it never draws over what is below.
- **Derived Metrics is under the metrics** (`common/SchemaDerivedMetrics.jsx`): the same picker, with the
  derived metrics the ticked metrics cover (`schemaDerived()`). A ticked one whose input is unticked stays
  ticked, so nothing is lost by mistake. It is said at once over the section, in the database's own words
  (`derivedProblems()`, mirror check 174), and refuses the save. A save writes the metrics and the list in one
  request, because the database judges them together.
- **Build Schema from Template is the same editor with a template** (`template`, `schemaTemplate()`). The
  Template field is the last of the fields, so none of the others moves. Choosing one makes its id the semantic
  id, shown as text, and ticks the metrics that fill its elements, in place of those the last one ticked. A
  metric's row says the element it fills, and **Template Elements** (`common/SchemaTemplateElements.jsx`), a
  closed `<details>` under the metrics, lists the elements nothing fills. A required one unfilled refuses the
  save at the Template field, in the database's words (`templateProblems()`, mirror check 182). The rule is
  `templateElementFill()`, held to the SQL by `test-harness/fixtures/schema-template-elements.json`. A version
  built from a template shows it as a link to the Templates tab, and reads what it fills as stored until its
  metrics change, as the database does.
- **A version adds little:** its UUID and Change Description, the keys stored for each metric, the counts
  against the last saved draft, and its acts. Version History is a closed `<details>` under the metrics.
- **What stands under the metrics is a closed `<details>`,** in `.schema-asides`: closed ones share a line, so
  the two take no more from the metric list than one, and the dialog's body does not scroll at 1920 × 917.
  Opened, the Derived Metrics section takes its height from the metric list, which then goes below 210px.
  Neither opens by itself, since the list would move under the pointer.
- **A read-only version is the same body as text.** Each value is a `StaticField` where its field was, a
  range is in words, and the list is as tall as its metrics, or scrolls inside itself. A draft is read the
  same way by a role that may not manage schemas.

### A dialog's width is named by its content

`Modal`'s `size` is a step of one scale in `App.css`, named by what earns it: `sm` 400px for a
question with no field, the default 480px for stacked form fields, `md` 560px for a form with a list
in it, `lg` 640px for content rather than input, `xl` 720px for two columns of fields, and `wide`
900px for a table. `window` is the window less the gutter, with no maximum and as tall as its
content, for a table whose columns need the room: the Delivery Log, Recent Firings, Try Against
History, a device's Configuration Parameters and a drawer's table expanded. `full` is the window,
for a viewer. A form is never `sm`. A dialog with steps keeps its widest step from first to last,
so one that ends by showing a secret is `lg` throughout.
Sibling dialogs share a step: an asset's create and edit forms are all `md`, both Add Metric dialogs
are `xl`, and the dialogs that build a schema and show a version are `wide`. Drift check 530 holds the
families, and fails when one's members disagree or an `sm` dialog holds a field. Every step uses
`.modal`'s padding except `full`, and a rule for one dialog's layout hangs on its own class
(`className`), never on its step.

### A dialog is drawn by classes

A dialog's look is in `App.css`, where a reader finds it and a breakpoint can change it. Its contents
use classes, never `style={{…}}`.

- **A shared pattern has one class**, beside the modal rules. Every `textarea.form-control` resizes
  downwards only. `.form-hint-above` is a hint between a label and its control, `.dialog-note` a muted
  note, and `.fieldset-plain` a fieldset that only groups its controls.
- **The bordered list box is the picker's.** `.list-picker-list` draws it, and `.dialog-list` (with
  `.dialog-list-row`) shares it for any other list in a dialog. `.dialog-picker-list` gives a picker
  a fixed height in a longer form.
- **Add Metric and Add Derived Metric size each field with a modifier of `.metric-form`**, named by
  what the field holds: `.metric-form-group`, `-instance`, `-name` and the rest. A field is one width
  in both dialogs.
- **One dialog's layout hangs on a class named for it**, such as `.entity-link` or
  `.telemetry-export-chips`.
- **What stays inline is computed**: a position, a size from data, or a CSS variable set per row.
  Drift check 654 counts the `style={…}` in `components/modals/`, `MetricPicker` and
  `SemanticIdField`. It fails when the count rises above its ceiling, which is 0.

### A dialog takes focus

`Modal` renders a native `<dialog>` and opens it with `showModal()`, following the WAI-ARIA dialog
(modal) pattern. The browser draws it in the top layer, above every z-index, and makes the rest of
the page inert: Tab and Shift+Tab stay inside it, and neither a pointer nor a screen reader reaches
the page behind. `.modal-overlay` is the `<dialog>`, sized to the window; `.modal` is the box inside
it; the dimmed page is `.modal-overlay::backdrop`. A click on the dialog outside the box is a click
on the backdrop.

- **Where focus starts.** On the dialog itself (`tabIndex={-1}`), named by its title and described
  by its lead, so a screen reader reads both first. A dialog whose first field is the obvious start
  passes a ref to that field as `initialFocus`: Add a Person, Change Password, Take a Backup, and
  the machine identity's create and describe dialogs. A dialog that guards an act which revokes or
  overwrites keeps the default, as ConfirmModal's typed gate does, so its warning is read before
  its field. No dialog starts on a button. `autoFocus` does nothing inside a dialog, because React
  focuses the control before the dialog is shown; `modalFocus.test.jsx` fails on a dialog that
  uses it.
- **Where focus goes back.** To what had it as the dialog opened. When that has gone (its row was
  deleted), to the dialog still open beneath, or else to `main`, which is focusable for that moment
  only. A dialog opened over another hands focus back to the control in the one beneath; when both
  close in one update, focus goes to what opened the first.
- **While it is open.** When the control holding focus is removed, as when a dialog moves on to its
  next step, focus goes back to the dialog.
- **Escape** stays on the `useEscapeKey` stack, which cancels the keypress, so the browser does not
  close the `<dialog>` itself and a dialog opened over another answers first. A field that answers
  Escape itself (the semantic ID search) cancels it too. Any other close request, such as Android's
  back gesture, arrives as the dialog's `cancel` event and calls `onClose`.
- **What must be inside.** The page under a dialog is inert and drawn beneath it, so anything that
  must be used over a dialog goes into it: `overlayHost()` returns the open dialog, or `<body>`. The
  clipboard fallback's scratch field (`copyText`) and the help tip's bubble go there. The toasts do
  not, so a message a person must see while a dialog stays open is shown in the dialog: a failure in
  its error slot, a refused copy beside the value.
- jsdom has no `showModal()`. `src/test/setup.js` stubs it to set `open`, so the tests assert what
  `Modal` does itself; the inert page and the top layer are checked in a real browser.

### A dialog says why it cannot go ahead

A dialog whose act cannot go ahead yet says why where the person is looking, when they press it.
`dialogSaysWhy.test.jsx` holds the pattern, and drift check 578 refuses a primary that is disabled
instead.

- **The primary is never disabled for what the form still needs.** A disabled button cannot be
  pressed, so it cannot say what is missing. It is disabled only while its work runs, behind a typed
  gate, or where nobody looking at it can act at all, as for a role that may not. The reason for the
  last is then in view, not only in a tooltip.
- **`useFormCheck()` (`hooks/useFormCheck.js`) holds what a form needs.** It takes the fields in the
  order they appear, each with what is `missing` or `wrong`. The dialog presses its act through
  `check.press()`, passes `check.problem` to `Modal` and draws `check.errors` beside the fields. A
  press with something in the way sends nothing. It shows every field's error at once, names the first
  above the buttons and puts the focus there.
- **What is missing waits for the press; what is wrong with a value shows as it is typed.** A dialog
  that has just opened does not scold, and neither does one being filled in. Each error goes as its
  field is put right.
- **An edit that changes nothing says so.** The press sends nothing, and the problem line says "Nothing
  has changed." A form that opens with a record passes `unchanged`; `sameForm()` compares the two.
- **The first problem is said above the buttons.** `Modal` draws `problem` between the body and the
  error slot, so it stays in view while the body scrolls. It is the form's warning hint
  (`form-hint hint-danger`, with its icon), in a live region. A dialog that can be refused and takes no
  input says why from the start: Export Readings, and a file whose checks fail.
- **A form with buttons of its own** inside a dialog (Attach a link, a further semantic id) has its own
  `useFormCheck()` and draws `FormProblem` above them.
- **A field's error is a `FieldError`, under the field and its hint.** It has `FormProblem`'s look,
  and the hint keeps its own text. `fieldErrorProps(error, errorId, hintId)`, spread on the control,
  sets `aria-invalid`, which takes the danger border from `App.css`, and names the hint and then the
  error in `aria-describedby`. When an error shows is the form's to decide. It is announced once, as
  it appears; one that changes with each key is drawn at once, and announced when it has stood still
  for a second. Drift checks 560 and 561 refuse one drawn by hand and one no control names.
- **A required field says so on its label** with `RequiredMark`, and its control carries
  `aria-required`. `App.css` draws the asterisk, so the label's text stays the field's name.
- **A refusal from the database or a function is shown in `Modal`'s `error`,** worded as it came.
  The dialog stays open with what was typed. A handler run from a dialog throws its refusal, rather
  than toasting it behind the dialog.
- **`ConfirmModal` shows a rejected `onConfirm` in its own error slot.** So its `onConfirm` closes
  the dialog only once the act has succeeded.
- **A held act is greyed.** `ActionButton` adds `btn-disabled` whenever it is disabled and not
  pending, as it does for `permitted={false}`. A pending one keeps `btn-loading`, which stays
  legible. A `.btn` with the `disabled` attribute alone takes the same greyed look from `App.css`,
  unless it is `btn-loading`. Pointing at a greyed button changes nothing: no variant takes its
  hover colour.
- **A greyed button's reason can be read**, by pointing at it and by tabbing to it. A held button
  with a tooltip is `aria-disabled`, not `disabled`: it keeps its Tab stop, a press does nothing, and
  its tooltip shows on hover and on focus. React drops the pointer's arrival on a `disabled` button,
  and Tab never reaches one, so a reason given there is never seen. `ActionButton` does it for
  `disabled` with a `title` and for `permitted={false}` with `deniedTitle`, and a drawer's actions are
  `ActionButton`s. `disabled` is kept while a button's own work runs (`pending`, or a dialog's
  `busy`), where a second press must be refused, and for a held button with no tooltip. Drift check
  726 refuses any other `disabled` button in a `Tooltip`.
- **A button that runs its own work is an `ActionButton` with `pending`** and a `pendingLabel`, so it
  reads as running, not refused: Sign In, Send reset link, Set password and continue, Approve, Verify
  and a setting's Save among them.

Two kinds of dialog explain themselves another way:

- **A typed gate** holds its button until the text matches, and says what to type in its label:
  ConfirmModal's `requireTyped`, the same `TypedGate` in a form, and a gateway's credential and setup
  dialogs. It is the one thing missing that holds a button. What else such a form needs is said on the
  press.
- **A role that may not act** sees `permitted={false}`, with the roles that may in the tooltip, on
  hover and on focus ([Permission gating](#permission-gating)).

A dialog with two acts that ask for different things has a `useFormCheck()` for each, and the last one
pressed speaks. In a draft schema, Save Draft asks for a change and Publish does not.

### A dialog is closed and confirmed one way

`Modal` draws the dismiss button and holds the dialog open while its work runs, so every way out of a
dialog agrees. `dialogFooters.test.js` reads every dialog's footer, and drift check 577 refuses a no-op
`onClose`.

- **`Modal` holds itself open with `busy`.** While it is true, Escape, the × and the dismiss button do
  nothing, nor does a close request from the browser or a click on the backdrop. The layer stays on the
  Escape stack, so the key does not reach the dialog beneath. The two buttons are greyed.
- **`dismiss` is one of three words.** "Cancel" while anything can be lost, "Close" when nothing can,
  and "Done" after a result. Cancel and Close are ghost and come first. Done is the primary and comes
  last. A viewer, such as an expanded plan, has none: the × closes it.
- **`footer` holds the acts,** in order: a lesser act as ghost, the one primary, and a destructive act
  rightmost as `btn btn-danger`.
- **A question inside a dialog is a `ConfirmModal` over it,** drawn inside it so that Escape closes the
  question first. Its own dismiss is Cancel. A dialog's footer never turns into the question.
- **The same act has one label and one class on every page.** The drawer's action, the dialog's title
  and its button name it alike: Propose a Change, End Session (danger, wherever it is). Saving names the
  thing: Save Area, Save Device.
- **Title Case for buttons, dialog titles and field labels. Sentence case for hints, messages, help and
  an option that is a sentence.** A name in a title keeps its own case, and "(optional)" after a label is
  a hint. A typed gate's label is the instruction it is. `App.css` draws field labels in capitals, so
  theirs is read rather than seen.

### Typed text guards removing access and what cannot be undone

Typed text guards removing a person's access, whoever they are, and every act that cannot be
undone. An act cannot be undone when it destroys something the site holds that nobody can make
again from the dashboard: a record with its history or readings, a draft's work, a stored file or a
backup. It does not guard:

- a security response that must stay quick and can be repeated or replaced: ending a token, a
  credential, an app's approval, a session or a second factor;
- what a person can simply make again, such as a link, a suppression window, a picture, or an area
  plan, 3D model or vocabulary uploaded from a file;
- an archive, which Restore undoes;
- a deletion that is not a person's click, such as a timer's.

Those words are ConfirmModal's `requireTyped` too (drift check 545). Removing access can be undone
with Restore Access; it is guarded because a slip blocks a person's sign-in at once.

- **The text to type is the record's own name,** as the dialog shows it: a person's email address,
  because a display name may not be unique, and a capture's gateway or device. The label says which
  ("Type the device name to confirm"), through `requireTypedLabel`.
- **A dialog with fields of its own** holds the same field, `TypedGate`, with `useTypedGate()`. It
  goes straight after the words that say what is lost, so it is in view as the dialog opens, and the
  dialog's button takes the gate's `open` and `reason`. Recording again and uploading over a stored
  capture do this, because each destroys that capture.
- **A dialog that says its act cannot be undone has a gate,** or is in drift check 544's list with
  the reason it has none. The check also names every gated dialog.
- **A 3D model and an area plan take a plain confirm,** to replace and to remove. Each can be
  downloaded first, and the confirm says so in one wording for both (`utils/storedFile.js`).
- **A gateway's credential and setup dialogs ask for its name too,** before they cut off whatever
  uses the credential or command the gateway already has.

### A value nobody can change is a label

A value that no one looking at it can change is text, never a greyed-out input. A disabled control
reads as "you could change this if you were allowed", which is wrong for a fixed or computed value.
In a table cell, as on Settings, the value is `.setting-static`.

**In a dialog or a form it is a `StaticField`** (`common/StaticField.jsx`), where the field would be.
It reads as a drawer field reads: the field's name over its value, and Not set for an empty one. It is
a description list, so a screen reader reads the name with the value. Drift check 613 refuses
`.form-static` outside it, a read-only input, and a control switched off for a proposer.

- **The reason is in words under the value** (`reason`), not only in a tooltip: "A proposal can't
  change this", "Fixed at install", "Decided by the gateway's type".
- **An identifier is `mono`, and `copyable`** where a person takes it elsewhere: a metric's name, a
  Sparkplug group, a semantic id, a site key, a schema's UUID. The copy is a `CopyableId`, as in a drawer.
- **Two side by side** are in `StaticFields`, as Edit Metric's name and datatype. A list in a form that
  has nothing to show says so in `StaticEmpty`.
- **Fixed for everyone:** Add Metric's Units for a type that takes none, a derived metric's units and
  datatype, a nameplate value the device publishes, Cold Storage's site key, a schema version's name,
  the one Playback gateway a capture plays on, and a replay lane's Serving Gateway, which stays on
  Playback.
- **Decided by something else:** the field says what decides it. A device whose gateway takes no cell
  follows the gateway, and a Simulated gateway's location is decided by its type.
- **Fixed for this role.** A proposer's Edit Device Configuration shows the gateway, the schemas and
  Schema Conformance as static fields, and Edit Gateway the type, each with the sentence
  `nonProposableFields()` gives. What a proposal can change stays an input. A Settings row for
  anyone but an Administrator shows its value as text, and Actions says who can change it. The
  Notifications tab's rows are the same rows. So is a draft schema for a role that may not manage
  schemas, and a Digital Nameplate for one that may neither edit nor propose; a notice at the top says
  so. The nameplate's problem line says from the open, in every mode, which fields the template still
  asks for before an export names it. That is no problem with the form, so `.nameplate-standing` gives
  the line the hint's look. A refused press takes the line's place until the next edit.
- **Conditional stays a control, with its reason in words.** A field that opens once something else is
  set keeps its control: Reference Type until an id is given. The reason sits beside it, in `form-hint`.
- **A label is not a `<label>`.** A `<label htmlFor>` names a control. A value drawn as text has none,
  so its name is the field's `<dt>`.
- **A value to copy has a box** ([A value to copy](#a-value-to-copy)), and is text all the same.

### A value to copy

A secret, a setting or an address that a dialog hands to a person is a `CopyField`
(`common/CopyField.jsx`): its label, the value in a box, and a copy button whose icon is a tick for a
moment. `CopyBlock`, beside it, is the same for a block of text, such as a client's setup. A command
for an appliance is an `ApplianceCommand`.

- **The value is text, never an input.** It is `.form-static`'s text in mono, in the box a block of
  commands has, so it does not read as a field to fill. A click or Tab selects all of it, for a person
  whose browser refuses the copy. A long value wraps, then scrolls inside its box.
- **A refused copy is said under its own value,** as a `FieldError`, until that value is copied. It is
  scrolled into view, and a block says it before its hint. It is never in the dialog's error slot, which
  is for what the server refused, nor in a toast, which is behind the dialog. In a drawer, an
  appliance's command says it in a toast.
- **`useCopy()`** (`hooks/useCopy.js`) holds the tick's time and the refusal's words, for these and for
  `CopyableId`. `copyText()` (`utils/copyText.js`) copies. Over plain HTTP the browser has no clipboard
  API, so it selects a scratch field, which takes the focus. The control gets it back where the
  keyboard was on it, and the dialog has it otherwise.
- **The step that shows a secret once ends with Done,** its primary and its last button.

### A file is chosen with one drop zone

**One component takes a file.** `DropZone` (`common/DropZone.jsx`) is where a person gives one, dropped on
it or chosen in the browser's picker: Import Vocabulary, an area's plan, a device's 3D model, Capture's
drawer, Play a File…, and the uploads of schemas, derived metrics and automations. Drift check 595 refuses
a file input anywhere else.

- **The zone is the button.** Tab reaches it once, and a click, Enter or Space opens the picker. It is
  named by its label and described by what to drop, the kinds and the limit, and then by its error.
- **Each state is in words.** A file held over it, one being read, and the name of the one it holds, with
  **Choose Another**. A border that turns solid or red only goes with them. Capture's card, which takes a
  file to play, has the zone's look while one is over it.
- **A drop is held to what the picker offers.** `accept` filters the picker and checks a drop, and two files
  at once are refused. The page's own check (`refuse`) runs on a file given either way.
- **A refusal is a `FieldError` at the zone, which stays.** A file it already held stays too, and is not
  marked wrong. A plan's and a model's refusals are toasted as well.
- **An upload's dialog opens first, and asks for the file.** Another file takes the first one's place in the
  same dialog, and nothing is lost but that file's own checks. `hooks/useYamlFile.js` holds a YAML file's,
  and `UploadCaptureModal` a capture's. The page takes no drop, but for Capture's card, which opens Play a
  File…'s dialog with the file in it.
- **What opened Capture's dialog says whether the file is played.** Play a File… and the card store it and
  play it back. The drawer's zone only stores it, and so does another file chosen in the dialog it opened.
- **A button where a zone has no place** uses the same picker, `useFilePicker()`: Replace on a plan and a
  model, and Choose Picture. A zone that says what a zone says made the Picture row 111 to 148px tall, where
  the tallest other row is 85px.

### A plan opens expanded

An area's plan (on a Site Map card, and in the Areas and Cells panels) has an Expand button
(`common/ExpandButton.jsx`). It opens `Modal` at size `full`, the window less a 24px margin, with
`fill`. The button's hover text is the shared tooltip (`common/TipButton.jsx`), and the dialog hands
focus back to it on close. A device's 3D model opens in the same kind of dialog, from an action in
its drawer ([A device's 3D model opens on request](#a-devices-3d-model-opens-on-request)).

- **Where the button sits.** In the top-right corner of what it enlarges, so nobody misses it: one
  rule, `.expand-corner`, inside an `.expand-frame` that holds the view and the button side by side.
  On a Site Map card the frame is the space under the header (`.expand-frame-fill`), which the plan
  is centred in. In the panels it is `.plan-card`, which draws the frame the plan used to draw,
  across the panel, because the preview is a link and a button cannot sit inside one. The button is
  above the pins, inside the plan's margin where the plan
  fills the frame's width: it covers at most 16 by 5px of the drawing, at three columns. A pin
  placed on the drawing's top-right corner has the upper part of its disc under the button; the
  rest of the pin, and its label, can still be clicked.

- **The plan viewer** (`common/PlanViewer.jsx`) zooms by laying the drawing out wider, never by a
  CSS scale: the SVG is redrawn sharp at every size, and the pins over it (`AreaPlanPin`, 40px) keep
  their size on screen and spread apart. It holds the view as the zoom and the drawing's fraction
  at the viewport's centre, so a resize keeps the same place in view. A plan smaller than the
  viewport is centred, a larger one always covers it, so it cannot be panned out of view.
- **Input.** Wheel and trackpad pinch zoom about the pointer (a native, non-passive listener, so the
  page neither scrolls nor zooms); two fingers pinch; one pointer pans once it has moved 4px, and
  the click that ends a pan is swallowed so a pin under it is not opened. The keys (+, = and −, 0,
  the arrows) are bound on the `<dialog>`, so they act wherever focus is in it and nowhere else;
  App's single-key shortcuts already stand down while a dialog is open (`shortcuts.js`).
- **The cap is 4 times the fitted size,** measured on the plan of an office floor with about a
  hundred room labels (3 units high in a 387-unit-wide drawing). Fitted, the labels are 7.7px on
  screen in a 1280×720 window, 10.1px at 1440×900 and 13.4px at 1920×1080; they pass 12px by 1.6×,
  and are 31 to 54px at 4×. Memory did not grow with the zoom: zoomed and panned up to 8× (a drawing
  13,865px wide), the JS heap stayed at 12 to 15 MiB and Chrome's private memory showed no trend, at
  a device pixel ratio of 1 and of 2. Chrome draws an SVG image by tiles, so the cap is about use,
  not memory.
- **The Site Map's dialog** draws the card's own pins (`React.cloneElement` of `cellPin`, at the
  one-column icon size), so their state comes from the same data. A click opens the area's panel at
  that cell and closes the dialog; it opens rather than toggles, as the panel behind cannot be seen. The
  page's legend is repeated in the dialog's header. The dialog is rendered outside the grid and the
  cards, whose click and `--pin-size` are not its own. The Areas and Cells dialogs draw the
  preview's marks (`previewPins` in `AreaPlanPreview.jsx`) at full size.

### A drawer's table opens expanded

A drawer is at most 560px, so a table in it wraps a long value over many lines. Two have the same
Expand button as a plan, with the hover text **Expand table** (`ExpandButton`'s `tip`): the Audit
Trail's change (**Changed properties**, **Initial properties** and the rest, `EventDiff`) and the
Approvals drawer's (**What would change**, **What changed**, **What was proposed**, `ProposalDiff`).

- **It opens the same table** in `Modal` at size `window`, the window less the page's gutter. The
  drawer's element (`EventDiff`) or component (`DiffTable`) is drawn again, never a copy. The dialog
  is a viewer: its title is the section's heading in Title Case, the record is its `subject`, its
  icon is the button's, and it has Close and closes on the backdrop.
- **The button ends the section's heading row** (`.expand-heading-row`, `corner={false}`), not the
  table's corner. A table's corner is its last column's heading, and in a 320px drawer that heading
  fills its third of the table. The accessible name says which table: "Expand table: Changed
  properties". It is drawn only while there is a table.
- **The two tables read alike.** The Approvals table (`.proposal-diff-table`) takes the Audit Trail's
  grid: equal thirds, or the field 130px beside one value, its padding, dividers and 12px rows, the
  field name muted, and a long value wrapping anywhere. Its values are names and pictures rather than stored
  text, so they are not mono, and Now is not struck through, since it is still true.

### A device's 3D model opens on request

The device drawer shows no model. One action after View in History opens it in a full-window dialog
(`Model3DUploader`, which is that dialog): **View 3D Model** when a model is attached, **Add 3D
Model…** when none is. Both open the same dialog. With a model it holds the viewer, the file's name
and size, a **Public** marker, **Download** (every role), and **Replace** and **Remove** (permission
to manage devices; each asks first, and Remove closes the dialog once the model is gone, so its toast
is in view). With none it holds the drop zone, and a model dropped on it appears in the same dialog
when the page reloads the device.

- **Nothing loads until it is asked for.** The dialog is mounted only while it is open
  (`modelOpen` in `DevicesTab`), so the viewer, `@google/model-viewer` (a dynamic import in
  `Model3DViewer`, which no other file imports), the model file and the size lookup all start when
  it opens and stop when it closes. A drawer that held the viewer loaded the file, started a WebGL
  context and turned the model for as long as it was open, so moving between devices that had
  models lagged (#1380).
- **The viewer keeps still.** `<model-viewer>` has no auto-rotate, so it draws only while someone
  moves it. The camera's start (`START_VIEW`, the element's defaults) is set as attributes so Reset
  view can set it again. The element animates to a camera property set to its own value.
- **Add is offered but off for a role that may not manage devices**, with the roles in its tooltip,
  as the drawer's other gated actions are. It is also off for an archived device, which can be
  viewed but not given a model. View 3D Model has no permission: reading a public-read object is
  not a write.
- **The file's row wraps**, with the name and size on the left and the buttons on the right, and a
  long name wraps rather than being cut. The dialog has the width, so the buttons keep their words.
- **A replay lane shows its machine's model, read-only.** The lane holds none of its own, and the
  database keeps its `model_3d_path` NULL, so the drawer reads the machine's. `DevicesTab` hands the
  dialog that machine as `modelOf`. The dialog then reads its path, says "<machine>'s model" in place
  of **Public**, and draws no Replace, Remove, drop zone or file input. A lane whose machine has no
  model gets no 3D action, neither View nor Add, and a dialog open when the model goes closes.

### An area's plan turns in quarter turns

`areas.plan_rotation` (`0221`) turns a plan on screen, clockwise, by 0, 90, 180 or 270 degrees. The
SVG and every cell's `plan_x`/`plan_y` stay as uploaded; the arithmetic is in `utils/areaPlans.js`.

- **Two aspects.** `planFrameAspect()` is the shape of the frame, `1 / plan_aspect` on its side.
  `AreaPlan` and `PlanViewer` draw with it, so the viewer fits and centres fractions of the turned
  frame. `planAspect()` stays the drawing's own, and the spacing check measures places on the
  drawing with it, so a quarter turn changes no distance.
- **Only the image turns.** `AreaPlan` lays the `<img>` out at the drawing's own shape
  (`drawingBoxInFrame()`), the frame's height wide when it is on its side, and turns it about the
  frame's centre with a CSS `rotate()`. A pin is not inside the turned box: it turns its place into
  the frame (`placeInFrame()`, with the turn `AreaPlan` provides by context), so its label stays
  upright and still slides inward at the frame's edges. A click is read as fractions of the frame
  and turned back (`placeOnDrawing()`) before `onPlaceClick` sees it.
- **A turn is a draft until Save Turn.** `AreaPlanPanel`'s Turn Left and Turn Right change a turn
  held in the panel for the area it was made on, and pass the preview a copy of the area at that
  turn, so the preview and the expanded plan draw it with no request. The page's own copy keeps
  the saved turn, which the Site Map, the Cells page and the table read. While the draft differs
  from the saved turn the shared `SaveDiscard` pair (`components/common/SaveDiscard.jsx`, as on
  Profile) offers Save Turn, which calls `setAreaPlanRotation()` once and reloads, and Discard.
  Replace Plan and Remove Plan are held until then. Opening another area or closing the panel
  drops the draft.

---

## Migrated design notes

Reasoning that used to sit as long header comments in the files it describes. It was moved here
because it explains **why the code looks like this**, which is a question a reader asks once,
rather than **what this line does**, which they ask every time. The mechanism-level notes stayed
where they were.

### Why entity detail is a drawer, not a modal or an expanding row

`components/common/ContextPanel.jsx` is the third way this dashboard has shown entity detail, and
the first two are why it looks like it does:

- **Modals covered the list.** Comparing two devices meant open, read, close, open, read — and the
  row you came from was hidden behind the thing describing it.
- **Expanding rows** kept the list visible but pushed every row below the one you opened, so the
  table reflowed under the cursor and a second click landed somewhere else.

A drawer in the layout flow does neither. It is **not an overlay**: `.page-layout` is a flex row
and the panel is a sibling of the list, so opening it narrows the table instead of hiding it. Rows
stay clickable while it is open, which is what makes flicking between entities work at all.

It is also **presentational only** — it renders `fields` and `actions` and knows nothing about
cells, gateways, devices or schemas. Four pages sharing a panel that understood all four would be
the same component four times over, each conditional branch reachable from exactly one caller.

### What sits where in a drawer

Top to bottom: the title, what is wrong (`alert`, then `warnings`), the record's id (`recordId`), its
description (`description`), the other fields, the facts (`beforeActions`, such as a gateway's devices, or
the plan of an area or of a cell's place in one), the tools (`children`, such as Capture's drop zone), and the actions, pinned at the foot. `ContextPanel`
draws that order, so no page chooses its own.

- **A drawer about a record starts with the record's id, then its description, then the rest.** The id
  is `recordId={{ label, value }}`, labelled `<Kind> UUID` for a uuid and `<Kind> ID` otherwise (App ID,
  Mutation ID), monospace, and copied on a click. The description comes next wherever the record has
  one, and reads *Not set* while it is empty. A drawer that is not about a record passes no id: a broker
  role, a database's own backup, a backup run, a Site Map lane and a built-in rule, which keeps its Rule
  UID among its fields. A person's drawer starts with their email, which is how every page finds them.
  `drawerOrder.test.jsx` fails a drawer that passes none and is not on that list.
- **Everything wrong is at the top, in full.** `alert` is drawn first, because it alone has a deadline,
  then `warnings`, `[{ id, tone, text }]`, `danger` before `warning`. Each is a sentence that says what
  is wrong and what to do. A row it explains may keep a short mark (a badge, a tone, a group's summary),
  and never the sentence. So a field with `danger` or `warning` has its sentence in `warnings`, and no
  callout stands among the fields or in a section. A failed read is one too: the section it was for says
  *Not read*. A tone is an icon of its own shape and a word for a screen reader (*Problem*, *Warning*),
  never a colour alone. A cell's warnings and an area's are `utils/drawerWarnings.js`, because the Site
  Map's drawers say what the Cells and Areas pages' do.
- **The actions stay at the foot while the rest scrolls.** The band is `position: sticky` at the bottom
  of the drawer's one scroll box, on a surface of its own with a rule above it. At 1920×917 a Remote
  gateway with a full health report opens with Launch UI at 739px and Archive Gateway ending at 884px,
  above the drawer's foot at 896px. With the actions after the fields they were at 1,038px and 1,183px,
  and 1,331px with six devices. The band takes 194px of the drawer's 833px there.
  - **It is unpinned where it would crowd the fields out:** in a window under 701px high
    (`@media (min-height: 701px)` in `App.css`), and where the actions would take more than 40% of the
    drawer (`PIN_MAX_SHARE`, measured by `useActionsPin()`). At both limits together about six fields
    stay in view beside a pinned band. A one-column drawer with ten actions takes half of a 1440×900
    window's, so there its actions scroll with the rest.
  - **A focused field is never behind it.** What takes focus in the drawer has a `scroll-margin-bottom`
    of the band's height. Not `scroll-padding` on the scroll box: the band's own actions are inside that
    padding, so focusing one scrolled the fields away under it, by 339px for the first and to the end by
    the fourth. Tab still reaches the fields, then the tools, then the actions.
  - **Below 800px the drawer is an overlay as tall as the window**, and its actions are at its foot
    however short the rest is.
- **An action that opens a page of the dashboard is named `View in <page>`**, with the page's own name in
  the rail: View in Audit Trail, View in History, View in Site Map, View in Devices. A count of what it
  would show goes in brackets after it ("View in Automations (2)"), and `title` says the rest. An action
  that does something, and a link that leaves the dashboard (Grafana, the forge, Node-RED), keeps its own
  words. So does Add to this proposal, which opens the subject's page to extend the request. Drift check
  562 holds the names, the pages they open and the help that quotes them.
- **Suppression windows are a tool.** The device, gateway and cell drawers pass
  `common/SuppressionWindows.jsx` as `children`, since its list has no fixed height. It lists the
  current and upcoming windows with `context-panel-section-label`, as a gateway's Devices are, each
  with a NOW or UPCOMING badge beside its reason, its times by `formatDateTime()` and who scheduled
  it. A device's drawer passes its current cell, whose windows are listed marked From cell and
  changed from the cell's drawer. A Shopfloor Manager or an Administrator (`maySuppress()`) gets
  Schedule Window…, Change… and End Now, or Cancel Window before it starts. The dialogs
  (`modals/SuppressionWindowModal.jsx`) take local times with `datetime-local`, as the time control's
  custom range does; End Now and Cancel Window ask first, and the confirm repeats the act's name.
  The end field's `max` is the window's own start plus `alerts.suppression_max_days` (`useSetting`,
  falling back to `SUPPRESSION_MAX_DAYS`, 7), and a hint under it names the limit and its Settings
  tab. An end past it is refused inline, as an end in the past is; a change of the reason alone is
  not measured, as the writer does not measure it. The section reads again at its next window's
  start or end.
- **The alert names no evaluator.** Each banner above the fields (`ContextPanel`'s `alerts`, one
  `AlertBanner` each) says Alert firing, Alert acknowledged or Alert suppressed, since when, with the
  counter's lines under it (`AlertStateLines`): who acknowledged it and why, or until when a window
  keeps it quiet and why. A suppressed one takes a dashed neutral outline and a crossed bell, since
  it colours nothing. The Devices page hands the drawer every alert on the device, worst first
  (`alertsForDevice()` in `utils/alertSubjects.js`), suppressed ones last.
- **A finding is a badge in the subtitle, not a row.** A device's drawer has a **Metric groups**
  row, which holds the groups its schemas model and no finding. Each finding (Unmodelled, Out of
  vocabulary: `deviceFindings()`) is a warning badge beside the lifecycle badge, its hover text
  listing the metrics; the roster's Status column draws the same badges. One name serves the drawer
  row, the roster column, the filter and the edit form: Metric groups. "Type" is left for an AAS
  `assetType`. The filter's address key is `group`, and `utils/devicesAddress.js` rewrites an old
  `?type=` link once, the findings becoming Status values.
- **A control that changes what the drawer shows goes in `nav`**, a slot at the drawer's full width
  under its header and above the fields. It continues the header's band, takes the header's rule,
  and stays in view while the body scrolls. The Audit Trail's step buttons are there, in their two
  rows under the position line ("Event 3 of 7 · Entity 2 of 9"). In the header's subtitle they
  stopped short of the close button.
- **A person or a machine identity links where the viewer can follow it.** In the Audit Trail's
  drawer, User ID and Machine identity are the name as a link to Access Control › People
  (`personUrl`, which opens a removed person too) or the identity's drawer on › Machine identities
  (`machineIdentityUrl`, which opens a withdrawn one too), for a viewer the rail shows Access
  Control to (`tabIsVisible`). For anyone else the name is text. The id's `CopyableId` chip sits
  beside the name, since a link and a copy cannot share one click. In the Approvals drawer, Proposed by and the decider (`ActorLabel`) are a
  `RecordChip` to the person's drawer on People (`personUrl`) or the identity's on Machine
  identities (`machineIdentityUrl`), "you" to your own, under the same test. A person's chip is their
  name, with the address stamped from their token under it, since a name alone is anyone's to type.
  Its Audit Trail row is a `copyable` field, and View in Audit Trail sets `?event=` to it
  (`trailUrl`'s `event`), so the trail opens on that row.
- **An entity's own page is one action away** (`entityUrl`). The Audit Trail's drawer and its List
  view's Entity chip ask one rule, `trailRecordLink()` in `utils/entityPages.js`, so the two always
  agree. A record opens on its own page (`ENTITY_PAGES`, every kind with one) while it still exists and
  the viewer may open that page (`tabIsVisible`), by the id that page finds it by: a capture's subject,
  a backup's run and an automation's key from `entity_directory`'s `page_id` (one read,
  `api.trailDirectory()`), a setting's key from the row, a nameplate's and a device schema's device, a
  further semantic id's metric on its tab, a change proposal on Approvals' Decided queue once its row says
  it is no longer open. A kind nothing looks up (a recording, a playback, an imported vocabulary, an app,
  a setting, a proposal) counts as there unless an event the page holds deleted it. Approvals is gated by
  a permission, so the page is given the rail's `hasPermission`. Otherwise View in Entities (`findEntityUrl`), where `entity_directory` lists
  the record, retired ones included; otherwise nothing, so no link opens an empty page. People and apps
  are not in the directory, so they are text for anyone who cannot open Access Control.
- **A drawer section's buttons use the Actions grid.** Each is a `context-action` in a
  `context-buttons` grid, the rule the Actions section uses. A section's only button spans the
  drawer, as the primary and a danger action do, and the rest are two to a row where they fit.
  Suppression windows, a gateway's Repository links, an area's plan buttons and the Audit Trail's
  Show whole transaction use it, so a drawer has one kind of button. A section adds a class for its
  own spacing, never a grid of its own.
- **A row the item's kind can never fill is not shown. A row it could fill, but has not yet, says
  *Not set*.** A Host gateway has no appliance, so a CA expiry, a disk, memory, load, a flow hash, a
  platform tag and a custom playbook can never be reported for it: seven rows that would read *Not set*
  for good. The Gateways drawer keeps the rule in one table, `NEVER_FILLED_ROWS` in
  `utils/gatewayType.js`, keyed on the gateway's kind and read by `gatewayShowsRow()`, so a row is
  hidden by listing its label there, not by a condition beside the row.
  - **Host and Simulated** keep Health Reported and Runtime Uptime, which a heartbeat fills, and
    lose the seven appliance rows and the three forge rows (Bundle, Committed, Reported).
  - **Playback** loses the health rows too: the ingestion daemon records none for a shadow gateway.
  - **Third-party** loses every one of them, and says so in a Not Provided row.
  - **Remote** loses none. Where it has not reported a figure the row says *Not set*. Its three
    forge rows show only once they hold a value: as *Not set* on a new appliance they would add
    three rows to its drawer. One whose appliance should have reported, and has not, has the closed
    group **Reported** in that row's place (below).
- **A place's equipment is a tree** (`PlaceTree`): the Site Map's area and lane panels and the Areas
  and Cells drawers list an area's cells, a cell's gateways and a gateway's devices as disclosure
  navigation, the rail's pattern (`DisclosureButton`), not an ARIA tree. Each row is the record's
  `RecordChip`, a link to its page, carrying its state: a cell's rolled-up dot, a gateway's live status,
  a device's dot and alert flag. The chevron after it opens the branch, one at a time at each level, and
  a closed branch says what it holds. A device's cell is its own or its gateway's, so a gateway can
  serve a cell it is not filed in: there it is dashed and muted, with where it is filed as a link, and
  lists only the devices filed here. The tree lists what is in service, as every count of a place does.
  A branch's list takes `.context-subtree`. On the Site Map the open cell is in the address (`?cell=`),
  and its pin is drawn selected.
- **A group of rows a reader seldom needs opens on request, and says its worst state while it is
  closed.** A Remote gateway's seven appliance rows (CA Expires, Disk Free, Memory Available, Load (1m),
  Flow, Platform and Custom) are one group, **Health**, closed when the drawer opens. Health Reported
  and Runtime Uptime, which a heartbeat fills, stay outside it.
  - **Its open rows are a sub-tree.** `.context-subtree` indents them under the heading's label, with a
    guide line down the left from its chevron to the last of them, so it is plain which rows the heading
    opened. Anything else in a drawer that belongs to what is above it takes the same class.
  - **`ContextPanel` takes a group as a field**: `{ group, id, summary, tone, fields }`. Its heading
    is a `GroupHeading`, a button with `aria-expanded` that a keyboard reaches. The rows stay in the
    page and are `hidden` while it is closed, as History's groups are. `id` is distinct for each
    entity, so a drawer that shows another gateway starts closed. Nothing is remembered: no other
    drawer section keeps its state either.
  - **A row joins the block by `health: true`**, and `foldHealthRows()` (`utils/gatewayHealth.js`)
    folds the rows the kind shows (`gatewayShowsRow()`) into one group. A kind that shows none has
    no block, and nor has a gateway that has not reported its health. A new row of the same kind
    is marked the same way. What arrives from the gateway is not one: it is a group of its own, below.
  - **The summary is the worst state in words, never a colour alone.** "Disk 3.0 GiB free" or "CA
    expires in 12d", with "and 2 more" when others need attention, or "Nothing needs attention".
    The tone adds a circle (danger) or a triangle (warning) and the tone's text colour.
    `gatewayHealthProblems()` is the one answer that the rows' colours, the summary and the drawer's
    warnings (`healthWarnings()`) all read.
    Disk follows the Gateway Fleet Health dashboard, amber under 5 GiB and red under 1 GiB; memory
    and load have no threshold anywhere, so the summary never names them.
- **What arrives from a gateway is a group of its own, read on its own.** **Arriving** holds
  Messages Per Second (5m), Sequence Gaps (1h) and Messages Missed (1h), and is closed when the
  drawer opens, as Health is. Its summary says the rate and whether a gap was counted ("12.5
  messages/s · no gaps"), and a gap adds the warning triangle and the amber text, and its sentence to
  the drawer's warnings (`arrivalWarning()`). Each device in
  the list has the time of its last reading beside it, or *No reading yet*.
  - **The two come from two reads.** The figures are `gateway_arrivals` (Prometheus, once a
    minute) and the times are `gateway_devices_last_reading()` (the historian, as the drawer
    opens), which `useGatewayArrivals()` starts separately and settles separately. A historian that
    cannot be read makes every time *Last reading not observed* and leaves the figures standing.
    Neither read reports the page as having stopped updating.
  - **A figure with no fresh answer reads *Not observed*,** in the muted words of an empty field,
    never as a zero and never as the last value. The view blanks a figure Prometheus did not
    evaluate in the last 3 minutes (`ARRIVAL_FRESH_MINUTES`). A gateway ingestion has counted
    nothing from reads 0, because ingestion was observed. The label tip says which it is.
  - **Not for an archived gateway or the Playback gateway,** which are not read either. The group
    shows once the first read of the gateway has settled, so another gateway's figures never sit
    under this one's name.
- **A command to run on the appliance is one block, read from one module.** `utils/applianceCommands.js`
  holds each command, and `common/ApplianceCommand.jsx` draws it in the setup dialog and in the drawer,
  so each looks and copies the same way. Drift check 546 holds the help page's *Commands on the
  appliance*, the appliance README and the installer's refusal to the same text. No component spells a
  command of its own. Two lines that each need `sudo` are joined with `&&`, because a password prompt
  would read the second pasted line as the password.
  - **In the drawer it stands where its state is said.** Platform's and Flow's are under those rows while
    they are red, inside the closed Health block. In a drawer its copy button is a `context-action`, as
    a section's buttons are.
  - **Reported is a group in place of its row** when the appliance enrolled with a repository two of
    flow-sync's passes ago or more and has pushed nothing (`applianceReportMissing()`). Its summary
    says *No report from the appliance yet*, with no tone, since what was never reported is not known
    to be wrong. The health figures are not flow-sync's, so *No figures reported yet* does not offer
    its log.
  - **Editor Password is a group among the tools** (`FieldGroup`, in `children`). It shows for any
    Remote gateway that has enrolled, archived or not, as Launch UI does.
  - **The setup dialog shows the clean-up when the gateway has ever enrolled** (`enrolled_at`), not when
    it holds a credential: a restored gateway's was revoked, and that is the case that needs it most.
- **A missing repository is one line.** `GatewayRepositoryPanel` draws the drawer's field shape:
  the label *Repository* with a help tip, then one muted line such as *None: edit it in Node-RED*.
  The reason is in the tip, in about 35 words. Every case without a repository does the same:
  Host, Simulated, Playback, Third-party, not yet enrolled, and enrolled with none created.

- **The actions are two to a row** in a drawer wide enough for two 200px columns, about 440px and
  up, and one to a row below that. The first primary action, a danger action and a lone action take
  the whole row. Eight actions take 230px of the drawer two to a row, and 339px one to a row.
- **A drawer holds no tool that loads or draws as it opens.** The device's 3D model was the
  example: it sat as a section between the fields and the actions, then loaded its file and turned
  for as long as the drawer was open. It is one action now
  ([A device's 3D model opens on request](#a-devices-3d-model-opens-on-request)), and the drawer
  is the fields, the tools and the actions. A section that is a fact about the entity goes with the
  fields, in `beforeActions`.

### What the modelled-metrics fixture caught, twice

`modelledMetrics()` answers "which metrics does this schema model?" and exists five times, in four
languages, because it runs in five processes that cannot import one another:
`utils/deviceTags.js`, `ingestion/validate.py`, `i3x/i3x_service.py`,
`supabase/functions/_shared/aas/shell.ts` and the database's `schema_modelled_metrics()` (`0336`).

`typeof [] === 'object'`, so a schema with `properties: ['Temp','Pressure']` reached `Object.keys`
and came back modelling two metrics named **`'0'` and `'1'`**. The dashboard judged the device
against those, so nearly everything it published read as Unmodelled, while `validate.py` read the
same schema as having no model at all.

Writing the fixture found it. Adding a fourth implementation without adding it to the fixture let
it happen **again**: the AAS exporter was written from the uncorrected JavaScript and carried the
same bug, unchecked, while the fixture's own comment described it. That copy was the worst place
for it — those names become Submodel Property `idShort`s in an exported AAS shell, a document
handed to a third party, and `'0'` cannot begin an `idShort`, so the shell fails validation at the
**consumer** while the exporter reports success.

The lesson is the one the fixture already taught: *an implementation that is not listed in the
fixture is an implementation that is not checked.*

### Why the Audit Trail groups overlapping markers into a badge

`components/tabs/AuditTrailTab.jsx` draws one lane per asset with a marker per event. Events
written by one transaction share a timestamp exactly (`recorded_at` is the transaction start time),
so a commissioning burst of five or six rows lands on one pixel. Two fixes were tried and rejected:

- **A vertical fan** displaced colliding markers off the lane's centre line. The track is 32px and
  a marker 15px, so it held three; a fourth cycled back into the first slot, and the densest
  moments on the page were the ones it could not draw. Three fanned dots and five look alike, so
  it could not be counted either.
- **Nudging along the time axis** would make the same pair of events appear different distances
  apart depending on the time window, and it would erase the causation signal: perfect overlap
  is the visual signature of one act.

Markers closer than `CLUSTER_GAP_PX` (14px, one marker plus its ring) become one badge carrying the
count. Grouping is by **pixel** distance, not by time, so the time window acts as a zoom and a
cluster dissolves into its members as the same events move apart on screen. A drag across the trail
or Zoom in narrows the window ([One time control](#one-time-control-for-every-period)). The badge sits at the
mean of its members' positions, so the x-axis still tells the truth, and its hover says whether the
members share a `causation_id` (one act) or merely a timestamp. Ordering inside a cluster falls
back to `event_id`, the order the rows were written, which is also how `causationSiblings()` orders
the rows of one transaction.

### How the Audit Trail drawer steps

The event drawer moves along a lane and between lanes, like a cursor in a grid:

- **← and →, or ◀ Previous and Next ▶,** step through the open lane's events. A lane is a kind and
  an id (`laneKeyOf`), so a device, its nameplate and its schemas are three lanes and "Event 3 of 7"
  counts the one on screen. A metric's further semantic ids are the one exception: their rows carry
  the metric's id and are drawn in its lane (0299), each said in words (`eventWords`). The order is `byTimeThenId`, the badge's order: oldest first, and the
  rows of one transaction, which share a time, in the order they were written.
- **↑ and ↓, or Previous Entity and Next Entity,** move to the lane drawn above or below, across
  section headings, and open its event nearest in time to the one open (`nearestInTime`; the
  earlier of two as near). A closed section's lanes are skipped. An event open in a closed section
  stays lit on that section's summary track, ← and → still step along its lane there, and ↑ and ↓
  leave it for the drawn lanes either side. The order is the one on screen when the key is pressed,
  so a poll that re-ranks the lanes moves the next press with it. Neither pair wraps. While the
  drawer is open the page keeps all four keys, so ↑ and ↓ do not scroll the timeline; Page Up and
  Page Down still do.
- **A lane's name opens its newest loaded event,** the change a reader most often wants, and ←
  steps back from there. The name is the label's button, named "Open the latest change to Line 1".
- **An event the address names opens whatever is loaded,** as a run does on Backups. One the list does
  not hold is read on its own (`api.auditTrailEvent()`): the row by id from `audit_trail`, then its
  entity's newest page through the page's own read, or the page that ends at it, so it has a loaded
  row's class and transaction size. ← and → step along what was read, and the tooltips at its ends
  say when more was not read. On arrival (`useArrivalSelection`, once for each) a kind, action,
  person or class filter, a window or the hidden deleted entities that leave it out are cleared. A
  search is cleared only when the page's own read for its entity under the filters does not return
  it. No row, or one the policies hide, opens the drawer to say so.
- **They stand down** where `shortcutAllowed` (`shortcuts.js`) says, so a dialog in front, a field,
  a select and Ctrl, Cmd or Alt all keep them, and for a key a control has already taken. They are
  not character keys, so the Single-key shortcuts setting does not cover them.
- **At an end** a button is `aria-disabled`, not `disabled`: it stays in the Tab order, a press does
  nothing, and its tooltip (the shared one, which shows on focus) says why. Previous at the oldest
  event says what is loaded: Show more may hold older ones.
- **What a screen reader hears.** The drawer does not take focus, so a step would change it
  silently. A visually hidden `role="status"` line says what each step opened ("Event 4 of 7:
  Updated, 14:02, Press 4"). It is drawn with the drawer and speaks after a step only, by key or
  button, so opening the drawer reads as it does on every page.
- **The marker follows.** After every step the selected marker is scrolled into view (`nearest`).
  Its `scroll-margin` keeps it clear of the pinned axis row and the section heading. The timeline
  never scrolls sideways: the label column is a share of the width (140px to 260px) and the track
  takes the rest, however much the drawer takes.

### The Audit Trail's views

**The Audit Trail has two views of one read**: the timeline, and a List view with an event a row.
A `SegmentedControl` in the toolbar, the theme switch's, chooses between them, after Filters as a
view control is. The address carries it as `view=list`, and the timeline is the default. Both draw
the events `load()` holds, under the same search, filters, classes and window, 200 at a time
(`PAGE_SIZE`), so a switch in the default order reads nothing again.

- **The list's columns are the CSV's, in the UI's words.** Time; Entity, named as its lane is
  (`resolveLaneName()`, through `laneOf`), with its kind after it; Category, with its marker
  (`TrailMarker`, `MARKERS`); Action, in the Action filter's words; Who (`actorLabel()`); and
  Changed fields, from the diff the drawer and the CSV read. An empty cell is the muted `NO_VALUE`.
- **A cell that names a record is a `RecordChip` where the drawer links one.** The Entity is a chip to
  wherever the drawer's View in opens it, its own page or the Entities page (`trailRecordLink()`).
  Who is a chip to Access Control for a viewer who may open it, as the drawer's User ID is, and the
  name or the kind of actor as text for anyone else. Names are cut and slide (`OverflowText`).
- **Time sorts both ways on the server**, as a paged table does. It is the one `SortHeader`; the
  others are `ColumnHeader`s, since each is a filter already. Unsorted and descending, the read is the
  timeline's, newest first. Ascending asks for `order=oldest`, which `api.js` reads through
  `audit_trail_page_ordered()` (`0348`) with an `after_` cursor. The keyset cursor stays, as Time is
  the one column the read orders by. Oldest first, the poll reads on from the newest event held once
  the end is loaded, and appends what it finds (`appendAfter()`); before that it reads the figures.
- **A row opens the drawer** (`rowSelectHandler`, Enter or Space), and again closes it. The drawer
  steps as it does on the timeline, but across every lane, since the list draws every event. A step
  scrolls the selected row into view.
- **One transaction's rows sit together**: the read's order puts them side by side, as they share a
  time, and `transactionRuns()` makes each run of two or more a `<tbody>` headed by a `th
  scope="rowgroup"` reading Same transaction with its count, as the drawer's section does. A rule runs
  down the rows' left edge as well. The heading row carries `table-group-row`, so `table-fit` hides a
  column at no width rather than taking it out from under the heading's span.
- **It is a real table**: a caption, six column headers, and rows in the read's order, so a screen
  reader moves through the events in order (WCAG 2.2 SC 1.3.1). It fits its card (`table-fit`):
  Changed fields goes below 1100px, Who below 880px and Category below 700px. No word in it breaks
  inside itself: Time keeps its date and its time each whole (`DateThenTime`), so a narrow card gives
  it two lines, and the Entity gives way before an action's longest word would break.
- **Only the timeline has Expand all.** The row above the list holds the key alone, at its
  right-hand end, as the key is the Category column's filter.

### What the Access Control page claims, and how it says so

`components/tabs/AccessControlTab.jsx` shows two sources side by side and never merges them. The
**Credential** column is what the platform issued and recorded; the **Broker** column is what the
broker holds right now, read live from its Dynamic Security plugin through `broker-inventory`. The
difference shows up wherever a credential was minted outside a dashboard session:
`record_gateway_credential_issued()` cannot be called on a script's behalf, because `has_role()`
resolves through `auth.uid()`, which is NULL for the service-role key. Such a gateway reads *No
platform record* and *Active*, and connects perfectly well. The recorded state is named for the
record and not for the credential: *No credential* would be a claim about the broker.

The broker read may fail without failing the page. The Broker column then reads *Not read*, which
is a fact about the page load and not about any account, and the reason is stated once in the
card. Beside the state, the same read counts the account's live sessions: *Connected*,
*Connected (N)* above one, or *Not connected*, and nothing when the broker was not read, since
unknown is not *Not connected*. The broker also reports each session's address, and
`summariseInventory()` drops it: every client outside the cluster reaches the broker under the
node's address.

*Broker accounts* makes and deletes read-only accounts through `broker-subscriber`. *New Read-Only
Account* (`modals/BrokerSubscriberModal.jsx`) is offered once the broker was read, which only an
Administrator can do. It shows the password once, as `GatewayCredentialModal` shows a gateway's,
with the broker address `EdgeNodeSettings`' `useDirectoryBroker()` reads and the topics the page's
read of the `subscriber` role reports. An account in the scheme (`isSubscriberAccount()` in
`utils/serviceIdentities.js`) shows the name and description the broker holds, and is the only row
with *Delete*, which a `ConfirmModal` names first.

People, Broker credentials and Machine identities are searched and filtered in the browser: each
list is tens of rows, read whole. What is gone is hidden the same way on every tab, behind a **Show
… (N)** toggle that appears only while N is above 0: removed people (`accessRemoved()` in
`utils/people.js`, which leaves out a removal whose sign-in is still open, since that row needs
Remove Access again), archived gateways and withdrawn identities. The tab and the filters are in
the address (see [Routing](#routing)), which is why the page has no Refresh: every action reads its
list again, and a reload returns to the same view.

The **People** tab (`components/tabs/PeopleSection.jsx`) is offered only when `App.jsx` passes
`userRole` Administrator, and the page opens on it. A row shows the person, their role as text,
status and last sign-in; a click or Enter opens the person's drawer, in the address as
`?person=<user id>`, which holds every action. `personUrl()` writes the id and no search: People
checks `person` against everyone it lists, filtered or not, and the id survives a change of address.
When the id names a person whose access is removed, the arrival (`useArrivalSelection`) turns Show
removed on, so their row is in view beside the drawer; a caller such as the Approvals drawer, which
cannot know, leaves `personUrl()`'s `removed` off. A link from before, `?person=<email>`, opens whoever has that address now, matched without case,
and the address is rewritten to the id with replace. The drawer's View in Audit Trail is the Audit
Trail with `?changed_by=<user id>` (`changesByUrl()`), offered when `App.jsx`'s `hasPermission`
grants `audit_trail:read`, as the other drawers' is. The drawer
is drawn into an element `AccessControlTab` renders beside its card, where the broker-role drawer
sits, so it pushes the table as every page's drawer does. A role changes only through the drawer's
Change Role (`ChangeRoleModal`), which starts on the person's role and says what the chosen one lets
them do (`consequence` in `PERSON_ROLES`) before anything is sent. A role change can take access
away from the person's next request, so it asks first, as the drawer's other changes do; a select
on the row saved a stray click or arrow key at once. Roles go through
`set_person_role()` and ending sessions through `end_person_sessions()`; adding, removing,
restoring, Set New Password, Reset MFA and Change Email go through `manage-people`, because GoTrue's
admin API needs the secret key. The drawer's Sessions row is `person_session_summary()`, a number and a time.
Its Show sessions opens the list below the fields, read then (`person_sessions()`, `supabase/README.md`
`0212`) and not with every drawer, in the Security tab's table (`components/common/SessionsTable.jsx`)
with End on every row. End asks first with `endSessionQuestion()` naming the person, then calls
`end_person_session()` and reads the list and the count again. Your own drawer links to Profile's
Security tab instead, where the session in use is marked. The controls the database would refuse (your own row, the last Administrator who can
sign in, a removed person's role, password or address) are disabled with the reason as their
tooltip, computed in `utils/people.js`, so the page and the database state the same rule. A new
address is the drawer's key, so after Change Email the list takes it before the address bar does,
and the drawer moves with it rather than being tidied away. A password
`manage-people` mints, for Add Person on a site with no mail relay or for Set New Password, is shown
by `PasswordShownOnce` and lives in its dialog's state until it closes, as a minted token does in
`ServiceTokenModal`.

The **Apps** tab (`components/tabs/AppsSection.jsx`), after People and gated as it is, lists the
apps that sign people in: GoTrue's OAuth clients, from `list_apps()` (`supabase/README.md`
`0217`). A row is the app by the name the Sessions list uses (`appLabel()` in `utils/apps.js`),
how and when it was registered, the addresses it sends people back to, its client type and the
people who allow it: one line of chips, each opening the person on People (`personUrl()`), then
"and N more" to the app's drawer (`TagList`'s `line`, with `count`). `api.listApps()` reads the
first six of each with `list_app_people()` (`0366`) beside `list_apps()`, whose `people_allowing`
counts them all, so the table reads no app's approvals one at a time; an app nobody allows has a
dash. The drawer has no count of them: the list in it names them. A click or Enter opens its
drawer, `?app=<id>` (`appUrl()`), into the same host as a person's. The drawer reads
`app_approvals()` when it opens and draws the people in `components/common/AppApprovalsTable.jsx`,
the table Profile's list of approvals shares; Revoke calls `revoke_app_approval()` and Remove App
`remove_app()`, each after a dialog that says what ends.
Remove App is disabled for Aber's own apps, which db-init registers again on every boot.

**Register App** (`components/modals/RegisterAppModal.jsx`) adds an app that signs people in:
`register_app()` (`0260`) takes a name, public or confidential, and one to ten addresses the app
sends a person back to. The dialog says before it asks what the database would refuse, with
`redirectAddressProblem()` in `utils/apps.js`, one fixture
(`test-harness/fixtures/app-redirect-addresses.json`) with the database's rule, and the site's domain
read from the API address as `site_domain()` reads the Directory's. A confidential app's secret
is shown once, in the dialog's state until it closes, beside the client ID and the discovery address
(`<API address>/auth/v1/.well-known/openid-configuration`); a public app has none. The success toast
links to the app's row, and the drawer says an app that is not Aber's own is sign-in only.

The **Machine identities** tab lists `list_service_principals()`. A row is the identity, its
principal ID, what it holds and reaches, and how many of its tokens are active, a count it sorts by.
A click or Enter opens its drawer (`components/tabs/MachineIdentityDrawer.jsx`), in the address as
`?identity=<principal id>` (`machineIdentityUrl()`), which the tab checks against every identity it
read, filtered or not; a withdrawn one's link shows the withdrawn. When the id names a withdrawn
identity, the arrival (`useArrivalSelection`) turns Show withdrawn on, once both reads are in, so its
row is in view beside the drawer, as People does for a removed person; the Audit Trail and the
Approvals drawer, which cannot know, leave `machineIdentityUrl()`'s `withdrawn` off. A token alert
opens its identity's drawer too (`alertPage()`), since it names one identity by its principal id.
So does `entityUrl('identity', …)`, which the search bar, the Entities drawer and the Audit Trail's
record links use, since `entity_directory` names an identity by its principal id as well.
The drawer gives the facts, then the tokens, then the actions: Issue Token or Reinstate, Copy Command, Edit Details for an identity
created here, View in Audit Trail (`changesByUrl()`, what it changed, offered as People's is), and
Withdraw. The tokens are each mint the Audit Trail recorded, the expired left off until **Show expired
(N)** is on, the tab's Show withdrawn drawn in the section's grid and kept in the address as
`?expired=1`; the sentence above the list is about every token. They are newest expiry first
and sortable while the drawer shows them: Issued, Expires, Last Used (how long ago, with the hour in
its tooltip), and State, which is Revoke for an active token and REVOKED or EXPIRED otherwise. Revoke
asks first and calls `revoke_service_token()`; a refusal stays in its dialog. The list runs edge to
edge across the drawer: `table-bleed` on a drawer section's `.table-wrap` takes the body's side padding
for its header band and row rules and gives it back to the outer cells, so their text lines up with
the fields. The four columns fit the drawer at its narrowest, 336px of text inside the overlay, so the
list never scrolls sideways; at 1920×917 a dozen tokens scroll under the pinned actions.

**Change Password**, the Password row's action on Profile's Account tab, opens `ChangePasswordModal`.
`utils/passwords.js` sends the current password with the new one in one
`supabase.auth.updateUser()`, and GoTrue checks the current one before it sets anything
(`docs/security-model.md`, *People*). The button is disabled for a session with no email address,
a machine identity, which has no password.

### The Issue Token dialog says how to connect

After a mint, `ServiceTokenModal` shows a **Connect** section when the identity holds
`telemetry:read`; without it an identity sees nothing through i3X, so a setup would mislead. It
gives the i3X server's address with `/v1` on it, the authentication (a bearer token), and one setup
per client from `utils/i3xClientSetups.js`: i3X Explorer, the MCP block that
`scripts/mint-api-token.mjs --json` prints (`serviceTokenModal.test.jsx` holds the two to the same
package pin), and a `curl` of `GET /v1/objecttypes`, which needs a token where `/v1/info` does not.
The setups are built from the minted token in the dialog's state, so they close with it.

The address is `i3xUrl()` in `constants.js`, from `VITE_I3X_URL`. The chart renders it from
`aber.i3xUrl`, the helper the i3x Ingress host is built from, and blank when `i3xService` or
`ingress.routes.i3x` is off; CI's *Verify The Dashboard Names The i3X Server The Ingress Routes*
holds it to that host. Blank in a built bundle leaves the address and every setup out. Only the
Vite dev server falls back, to `http://localhost:8090`, as `GRAFANA_URL` does.

### A Third-party gateway's dialog gives every setting its edge node needs

A Third-party gateway (`deployment = 'third_party'`, migration `0196`) is an edge node on its own
machine, running software Aber does not manage. `credentialIssuedHere()` in `utils/gatewayType.js`
is true for it and for a Host gateway, and every page that decides whether to offer a credential or
a bundle asks it. Placement follows Remote: `cellResolution.js` and the Site Map's host flag test
`deployment === 'host'` only, so a Third-party gateway holds a cell and carries no flag.

Its credential dialog shows `EdgeNodeSettings` (`components/modals/EdgeNodeSettings.jsx`) in place
of the Node-RED steps, and so does Show Broker Credential. Each value comes from where the dashboard
already learns it (`utils/edgeNodeSettings.js`):

- **The broker address and port** from the broker's `directory_services` row, which db-init keeps
  to the chart's public broker address, the one an appliance is handed. A row still naming an
  in-stack host is shown with a warning, and a failed read is said rather than guessed.
- **The primary host id** from `VITE_PRIMARY_HOST_ID`, which the chart renders from
  `ingestion.primaryHostId`. Absent, the dialog says where it is set.
- **The root certificate** from `/.well-known/aber/ca.pem` on the dashboard's own host, which
  `nginx.conf` serves when ingress TLS is on. It is offered as a download and an address to copy.

The link to *Bringing your own edge node* is a `HelpLink` to `site/bring-your-own-edge-node`, as
every link into help is: a plain click opens the help panel there, and a new tab opens the help
window at `/help/site/bring-your-own-edge-node`, which reads offline.

Saving a new Third-party gateway opens the dialog with `confirmFirst={false}`, which issues on open
once, as the setup dialog does for a new Remote gateway: there is nothing yet to replace. The drawer
says what the gateway does not get (**Not Provided**), and shows no appliance health rows for it.

### Why the cold-archive destination is one dialog

`ColdStorageDestinationModal` holds the whole destination, the write-only secret key and the
archiving switch, as Backups' destination dialog does, so each value has one editor: the Settings
page does not list those six rows. The switch refuses "on" until the destination is complete,
because archiving switched on with nowhere to write cannot run. The values stay `system_settings` rows written by `api.patchSetting`, so RLS, `sensitive` and the audit
trail are unchanged. The secret key is a `CredentialField` (`components/common/CredentialField.jsx`),
the field Backups' destination dialog uses for its key too. A stored key reads as stored and is never
shown, and replacing it asks first: `set_archive_credential()` overwrites it with no undo, and
nothing can show either value again. A first key goes straight in. Its `useCredential()` hook
writes the key when the dialog saves, before archiving is switched on, and names a 403 as a refusal.

### Why Settings › Notifications has a panel of its own

A settings row holds a string, a number, a boolean or JSON, and the webhook needs more:
`NotificationsPanel` (`components/tabs/NotificationsPanel.jsx`) wraps the category's table, which
keeps its header row, with a toolbar above it and, between them, only the relay's warning. The
toolbar is an Administrator's, as every change on Settings is; anyone else is told whose it is. An
Administrator's reads, left to right: **Issue Signing Key** (**Rotate** once issued), a button of its
own because the key signs the webhook and every subscription; the webhook's `SplitButton`, **Set Up
the Webhook** or **Change Webhook** with **Send a Test** in its menu; email's, **Set Up Email** or
**Change Email** with **Email a Test**; **Subscriptions (n)** with **Add Subscription**; and
**Delivery Log**. Subscriptions (n) and Delivery Log are every role's. A test that cannot be sent yet
stays in its menu, with its reason.

- **`WebhookModal`** holds the address, a `CredentialField` as the destination dialogs' keys are, and
  the allowed hosts, so `notifications.webhook_allowed_hosts` is left out of the table
  (`WEBHOOK_DIALOG_KEYS`) and the search opens this tab for it. The hosts are saved before the
  address, and an address whose host is not listed is said while it is typed.
- **`SigningKeyModal`** shows the key once, as `ServiceTokenModal` shows a machine identity's token:
  asked first, revealed with a copy button, gone on close. Rotating says the old key stops at once.
- **Send a Test**, in the webhook button's menu, queues the message through `queue_test_notification()`, since the dispatcher is
  never reachable from a browser, and reads its log row each second until it has left `pending`.
  Its toast links to the log at that row (`deliveryLogUrl(id)`).
- **The delivery log is a dialog**, `DeliveryLogModal`, not a section under the table: it is not a
  setting, and it was the longest thing on the tab. Its address is `?log=1`, and `&delivery=<id>`
  highlights a row as `?setting=` highlights a setting (`setting-row-found`). The tab reads the log
  once as it opens and after each test, for the button's count; the dialog reads it every 30 seconds
  while open, as Backups polls. It sorts by Time, Event, Channel and Outcome in the browser
  (`useLocalSortableRows`), as the token inventory does: a sort orders the newest 50 only.
- **Delivery Log warns while messages are failing**, as the webhook and email buttons warn while
  nothing can be sent: `btn-warning`, the number among the newest 50 whose state is `dead`, and a
  tooltip that says so. Each outcome in the dialog is a word in its badge, and a long subject or
  error is cut and slides on hover (`OverflowText`). The table fits the dialog (`table-fit`): below
  700px Event, Channel and Attempts give way, and the About cell takes the event and the channel as
  a second line in every row.
- **`notifications.webhook_min_severity`** is a choice in its row, from `SETTING_OPTIONS`
  (`utils/notifications.js`), which mirror check 58 holds to the database's guard.
- **Email has the webhook's layout.** Its button is **Set Up Email** (amber while no role is told or
  the site has no relay, **Change Email** after), with **Email a Test** in its menu. **`EmailModal`** ticks
  the roles told, in the dashboard's order (`PERSON_ROLES`), and saves
  `notifications.email_roles`, which is left out of the table (`EMAIL_DIALOG_KEYS`) as the hosts are.
  A save that changes no role sends nothing. `notifications.email_min_severity` is a choice in its row.
  **Email a Test** queues `queue_test_email_notification()` and toasts how it went, in the
  dispatcher's words.
- **Who is emailed is an Administrator's to read**, in the email button's tooltip, as the webhook's
  address is. Every role reads the warning under the toolbar that says in words when the site cannot
  send: the relay and the sender are the functions pod's environment, so the page asks the dispatcher (`GET
  /functions/v1/notification-dispatch`, `api.notificationEmail()`). If it cannot be asked the page
  says nothing about the relay rather than guess.
- **The delivery log has a Channel column**, and an email row's badge says how many people the relay
  took it for. The log never holds an address.
- **The platform's events go to subscriptions** (`0373`). Every role reads them in a dialog,
  **`SubscriptionsModal`**, that the toolbar's **Subscriptions (n)** opens, as Delivery Log opens the
  log, since a page shows one table ([The toolbar](#the-toolbar)): the name, the events it is sent in
  words, and when it changed, sorted in the browser. The address is a vault secret and never shown.
  With none, an Administrator's button is a plain **Add Subscription** and anyone else has none. For
  an Administrator **Add Subscription** is in the button's menu, each name in the dialog is a
  link-styled button that opens **`SubscriptionModal`** over it, and the button is amber, and the
  dialog says why, while no signing key is issued, since no event is sent until one is.
  `SubscriptionModal` follows `WebhookModal`: the address is a `CredentialField`, the events are ticked
  from `OUTBOX_EVENTS` (`utils/notifications.js`, which mirror check 237 holds to
  `event_outbox_vocabulary()`) and saved in that order, and an address whose host is not allowed
  offers **Allow It**, which the panel saves to `notifications.webhook_allowed_hosts` before the
  subscription. The panel makes both writes and the toast, as it does for the webhook's remove.
- **An event's row in the delivery log** has Event `Event`, its subscription's name as its Channel
  (or *A removed subscription*), and the event and its subject's name in About, a column named for
  a row about an alert, a test or an event alike. About links to the record as the event left it, as
  the dispatcher's `eventPath()` does: a held device on the Quarantine tab, an archived one under
  Archived, and nothing for a deletion.

### Why a reload waits for the auth server

A session can end on the server while the browser still holds its tokens: a Sign Out in another
browser, a password change, a wiped `auth.sessions`. PostgREST checks only the JWT's signature, so
reads on such a token still succeed. `App.jsx`'s `restoreSession` therefore asks the auth server
with `getUser()` before anything renders. The spinner stays up for that round trip, and the
`INITIAL_SESSION` and `SIGNED_IN` events supabase-js raises for the stored session do not end it.

- **An ended session reaches the page as a 400.** auth-js turns GoTrue's 403 `session_not_found`
  into an `AuthSessionMissingError` with status 400, and deletes the stored session before it
  returns. `isSessionRejected()` names that error. `restoreSession` also keeps only the session
  `getSession()` still returns after the check, so a later auth-js that names the error differently
  cannot bring back a session supabase-js has dropped. A page holding one sends every request with
  the publishable key alone, and PostgREST refuses them all.
- **An unreachable auth server is not a rejection.** A fetch failure or a 5xx comes back as
  `AuthRetryableFetchError`, supabase-js keeps the session, and the dashboard opens on it. The
  connection strip then says whether the page is updating.
- **The wait is bounded.** A connection that never answers would hold the spinner until the browser
  gives up, so after `AUTH_CHECK_TIMEOUT_MS` (10 seconds) the page opens as it would for an
  unreachable server. It uses the session supabase-js last announced. A refusal that arrives later
  still signs the page out, with the same notice.
- **Coming back to the tab asks again.** A session that ends while the person is in another window
  would otherwise go unnoticed until its token expires, up to an hour later.
  `hooks/useSessionRecheck.js` asks the auth server when the tab becomes visible, at most once a
  minute (`SESSION_RECHECK_MS`), with the `askAuthServer()` the reload uses. A refusal takes the
  reload's path: a local sign-out, then the sign-in screen with its notice. An unreachable server
  signs nobody out, even when an expired token could not be refreshed through it and supabase-js
  holds no session for the moment.

### The sign-in asks for a second factor's code

A password sign-in by someone with a verified factor is `aal1`. `hooks/useSecondFactorDue.js` asks
`getAuthenticatorAssuranceLevel()` whenever the access token changes, and `secondFactorDue()` is
true when the current level is `aal1` and the next `aal2`, unless `amr` names a federated method
(`oauth`, `sso/saml`), which is never asked twice. While it is true, `App.jsx` shows
`SecondFactorScreen` (`components/auth/SecondFactorChallenge.jsx`) in the sign-in page's frame
instead of the dashboard, and
before a password reset too: GoTrue refuses a new password from `aal1` for an account with a
factor. The screen lists the person's factors from GoTrue, takes six digits, and has GoTrue check
them with `challengeAndVerify()`. The `aal2` session reaches `App.jsx` through
`onAuthStateChange`. Sign Out is on the screen. `pages/OAuthConsent.jsx` asks the same before it
reads an authorization request, because Grafana, Node-RED, Studio and the forge sign in through
the dashboard's session. The question is a prompt, not a gate, and an answer that cannot be read
opens the dashboard. The gate is the server's, while Settings requires MFA (`0251`): the consent
page shows the gateway's refusal with a link to Profile › MFA and no note about expiry.

### Profile, and the preferences that follow the person

Two pages, two scopes, and each says which in its heading's note. **Profile**
(`components/tabs/ProfileTab.jsx`, page id `profile`, tabs `account`, `appearance` and `security`) is
the signed-in person's own: "Applies to you, on any browser". **Settings** is the site's: "Applies to
everyone on this site". Account, Appearance and Notifications reuse the Settings table (Setting, Description,
Value, Actions), header row and all, so the two read alike.

- **Security is a tab of sections, each with its own heading, About tip and line under it.** The
  first is Sessions (`components/tabs/SessionsSection.jsx`): every session the person holds
  (`list_my_sessions()`, `supabase/README.md` `0206`), the one in use first and marked This browser,
  then by last activity, in `components/common/SessionsTable.jsx`, which a person's drawer on People
  shares. Where is the browser and system from the user agent, or the service by
  the name the help uses (`utils/sessions.js`, no parsing library): the OAuth client's name without
  "Aber ", and "Studio" for "Aber Supabase Studio", whose name the consent page still shows. End calls
  `end_my_session()` on any other row, after a dialog that names the session and when it was last
  active; Sign Out of All Other Sessions calls `end_my_other_sessions()` (`supabase/README.md`
  `0211`), which keeps the session the token names. Each writes one `SESSIONS_ENDED` row, and the
  Audit Trail's drawer names that row's session with the same `sessionLabel()`. Each act toasts
  with a link back to the tab and reads the list again.
- **The second is Second factor** (`components/tabs/SecondFactorSection.jsx`): the person's verified
  TOTP factors, read with auth-js `supabase.auth.mfa` through `api.js`, no new dependency. Add
  Second Factor (`modals/AddSecondFactorModal.jsx`) takes a name, enrols, and shows GoTrue's QR code
  and the secret as text; `qrImageSource()` (`utils/secondFactor.js`) percent-encodes the SVG auth-js
  leaves raw, and the CSP's `img-src` admits `data:`. The factor counts once GoTrue accepts a code;
  Cancel removes the half-made one. Remove (`modals/RemoveSecondFactorModal.jsx`) asks first, and
  takes a code first when the session is `aal1`, since GoTrue removes a verified factor only from
  `aal2`. A removal renews the token, so the dashboard sees a session GoTrue lowered to `aal1`.
- **The third is Apps you have allowed** (`components/tabs/AllowedAppsSection.jsx`): each app
  the person allowed (`list_my_app_approvals()`, `supabase/README.md` `0217`), in
  `components/common/AppApprovalsTable.jsx`. Revoke calls GoTrue's own `DELETE /user/oauth/grants`
  through `supabase.auth.oauth.revokeGrant()`, which also ends that app's sessions for the person,
  then toasts and reads the list again. A trigger on GoTrue's table writes the Audit Trail row.

- **Profile is not in the page list.** Its `TABS` entry has no group, so `groupedNav()` leaves it
  out of the rail; the router, the help drawer, the tab title and the search still know it. Its tabs
  are listed at the rail's foot, behind a chevron beside the account control ([The rail lists each
  page's tabs](#the-rail-lists-each-pages-tabs)). The way in is the account menu, App.jsx's `UserMenu`, which `Sidebar` draws at the rail's pinned foot
  above Collapse all tabs: the session's facts, then the Theme switch and the Sidebar layout switch,
  each a section of its own, then Profile, Report Bug and Sign Out. Each switch is a
  `SegmentedControl` with `menu` and `fill`, edge to edge across the whole row: a `role="group"` of
  `menuitemradio`s, each its icon and its name, the current one checked. Theme holds Light and Dark (a sun, a moon).
  Sidebar layout holds Hover, Expanded and Collapsed, the three `SIDEBAR_MODES` in short words so
  they fit the menu; each segment's tooltip is its layout's description, in the shared bubble. Neither
  row has a visible label: the segments' names say what they are, and
  the group's name tells a screen reader what the row is for. Choosing applies at once and the menu
  stays open, since the result shows behind it. A third theme would be a third segment.
- **Settings is every role's.** Every signed-in account may read a setting, so the page is in every
  rail and the search offers its rows to everyone. `SettingsTab`'s `readOnly`, which `App.jsx`
  passes for anyone but an Administrator, disables each field and puts "Only an Administrator can
  change this" in Actions. RLS already withholds the rows marked `sensitive`; a row another page's
  dialog edits is offered by the search only while that page is in the rail.
- **Theme, sidebar layout and single-key shortcuts are the person's `user_settings` row**
  (`supabase/README.md`, `0188`, `0194`), read and written by `hooks/useUserSettings.js`. `useTheme`,
  `useSidebarMode` and `useSingleKeyShortcuts` keep the browser's copy in localStorage
  (`aber_theme`, `aber_sidebar_mode`, `aber_single_key_shortcuts`), so the page paints at once and
  the sign-in screen shows the theme last used here; once the row loads it wins. A person with no
  row is seeded from that copy's theme and layout (`utils/userSettings.js`, ON CONFLICT DO NOTHING,
  then a second read); the shortcuts take the column's default, on. Each change goes to the copy at once and to the row behind it, and the menu's two switches
  and Appearance all write through the one hook's setters. A choice made before the row
  arrives is not undone by it.
- **Without the row the page works as it did before.** A failed read or write leaves `source` at
  `browser`: Appearance says the choices are this browser's, and a change holds here only.
- **Desktop notifications are one more column of that row** (`supabase/README.md`, `0264`):
  Profile › Notifications has one switch, off until the person turns it on, held until Save as
  Appearance's are. Saving it on asks the browser for permission, in the click that is the gesture
  (`useNotificationPermission`), and a refusal leaves the choice on, because it follows the person to
  their other browsers; the tab says so and how to allow it again. Over plain HTTP, or with no
  `Notification` API, the switch is disabled and says why, each in its own words
  (`UNAVAILABLE_WORDS` in `utils/notificationPermission.js`), as the clipboard falls back where
  `CopyableId` has none. A choice already on can still be turned off there. The browser's copy is
  `aber_desktop_notifications`. See *A firing alert can raise a desktop notification*, below.
- **A person may have a display name** (`supabase/README.md`, `0203`). Profile's Account tab has a
  Display name row (`DisplayNameRow` in `ProfileTab.jsx`), where the person sets or clears it. The
  account menu shows the name with the email address under it. People, the Audit Trail, Approvals
  and the other pages that say who did something show it beside the address
  (`hooks/useDisplayNames.js`, and `personLabel()` in `utils/displayName.js` for "Name (email)").
  The email address stays the account's identifier: where a page says who someone is, the name
  never stands without it. Where space is short, the email is the name's tooltip
  (`PersonName`'s `emailOnHover`), as it is for who acknowledged an alert and who scheduled a
  suppression window (below).
- **A person may have a picture, which everyone who signs in sees** (`supabase/README.md`, `0213`,
  `0365`). Profile's Account tab has a Picture row (`PictureRow` in `ProfileTab.jsx`), and the
  account control at the foot of the rail shows it (`components/common/AccountAvatar.jsx`). With no
  picture the control shows the display name's initials, then the icon. Beside a person's name it
  is `PersonPicture`, or `PersonName` with `picture`: on People's table and drawer, Approvals' Proposed
  by and decider, and the Audit Trail drawer's User ID. It sits beside the name and email, never in
  place of them, since anyone can upload any face; a machine identity has none. A table row keeps
  its height: the mark is the line's height and sits outside the line that is cut.
  `hooks/usePersonPicture.js` collects every id a page asks for in one tick, and `api.pictureUrls()`
  signs them all in one `createSignedUrls` request and fetches each as a blob URL, which
  `img-src` allows. Each is kept for the session, and `forgetPersonPicture()` drops one after
  Profile's Save or Remove, People's Remove Picture or Remove Access. An Administrator's Remove
  Picture, in a person's drawer, goes through `manage-people`, and the Audit Trail records it. `shrinkPicture()` in
  `utils/picture.js` crops a centred square and redraws it at 256x256 on a canvas as WebP, or JPEG,
  so a photo's metadata never leaves the browser. `hooks/useOwnPicture.js` downloads it with the
  session as a blob URL, only when `person_profiles.avatar_path` says there is one, and revokes each
  URL it replaces.

---

## Realtime

`supabase-realtime` publishes `cells`, `gateways`, `devices`, `areas`, `platform_alerts`,
`capture_jobs` and `playback_jobs`, and deliberately not `audit_trail`. Tabs subscribe through `hooks/useRealtimeTable.js`.

- **`captures` is not published either.** Realtime tells a subscriber that a published table
  changed even when RLS hides the row ([`docs/security-model.md`](../docs/security-model.md)), and
  an Operator may not read captures. The Capture page re-reads its list on every capture job change
  and whenever the upload dialog opens, and `begin_capture_upload()` decides any replace on the
  server, so a page that has not caught up cannot replace a capture it never showed.

- **`telemetry` is unpublishable, not merely unpublished.** It is a `postgres_fdw` foreign table
  whose rows enter TimescaleDB's WAL, never Supabase's. Adding it to the publication does not
  error — it silently emits nothing, which is the worse failure. **Do not "fix" History's charts
  (`tabs/HistoryDevice.jsx`) by subscribing them**: they read again on Refresh and on its timer.
- **Never delete `usePolling`.** Realtime has no replay: a dropped socket loses every change in the
  gap and the client is not told. The 60 s poll is also the only path carrying the exponential
  backoff, and the only one that reports a refresh's outcome (see **When the dashboard stops
  updating** below).
- **The replication slot is created lazily, *after* `SUBSCRIBED`.** A client can be subscribed and
  receiving nothing, so the hook reloads once on `SUBSCRIBED` to close that window. This is not
  redundant with the initial load.
- **Channels open only after authentication.** An unauthenticated subscriber still receives the
  event *envelope* (payload redacted, plus a 401), so subscribing pre-login leaks change timing.
  The hook checks `getSession()` itself rather than trusting callers.
- **Wall-clock-derived state needs `useClockTick`.** A gateway going quiet writes nothing and emits
  no event, so it would otherwise keep its last-rendered status until the next poll.

`VITE_ENABLE_REALTIME` is resolved by `src/config.js` — see **Configuration** below. It comes
from the frontend ConfigMap and flips with a `helm upgrade`.

### When the dashboard stops updating

A page that keeps its last rows after the API has gone looks live, and people act on it. So every
poll and every Realtime channel reports into one module, `lib/connectionState.js`, and the shell
shows `common/ConnectionStrip.jsx` under the top bar once a failure has lasted
`STALE_AFTER_MS` (10 seconds). The tab title then leads with "Not updating · ", for a background
tab; the strip is the signal that matters, because full screen and pinned tabs hide the title.

- **Two flags, each cleared only by its own kind of success.** A poll that fails with a network
  error, a 5xx or a PostgREST connection error, or the browser's `offline` event, sets the refresh
  flag; the next poll that succeeds clears it. A channel's `CHANNEL_ERROR` or `TIMED_OUT` sets the
  Realtime flag; only `SUBSCRIBED` clears it. Coming back online clears nothing by itself, but
  every waiting poll then runs within `ONLINE_RETRY_JITTER_MS` (1 second, spread at random so the
  pages' polls do not land together) instead of at its next turn, which with Realtime on is up to a
  minute away; the first success clears the strip.
- **The refresh flag counts at once; the Realtime flag only once no poll has succeeded for
  `REALTIME_RECONCILE_WINDOW_MS` (90 seconds).** Every Realtime page pairs its channel with a
  60-second reconcile poll (`refreshInterval(true)`), which keeps bringing data while the channel is
  down, so "Not updating" would be false. Letting each poll clear a Realtime failure instead made
  the strip show for 50 seconds and hide for 10 in every cycle, which on a wall display is worse
  than either steady state. The threshold counts from when the connection became failing under
  this rule; "since" is still the last refresh that worked.
- **What does not:** a 4xx other than 401. The server answered, so the connection is not the
  problem, and a page that never loads for one role should not claim the network is down.
- **The status is mostly gone by the time an error reaches a poll.** supabase-js returns a
  PostgREST error without its HTTP status, a non-JSON proxy body (Envoy's "no healthy upstream")
  as a bare message, and a fetch rejection as "TypeError: Failed to fetch"; `api.js` sometimes
  rethrows only the message. `classifyRefreshError()` therefore reads the status where there is
  one, then the PostgREST code, then the message.
- **A 401 says "Your session has ended."** with **Sign In Again**, which is the rejected-session
  path `App.jsx` already uses (`clearInvalidSession()`, then the sign-in screen). The poll keeps
  going at its longest interval instead of stopping, so a token the auth client refreshes a moment
  later gets through and clears the strip. The strip lives in the signed-in shell, so it never
  shows over the sign-in page, and the state is reset when the shell mounts and unmounts.
- **An edge function's refusal shows at once and stays.** Each function checks its caller as it is
  called: most ask the auth server (`auth.getUser()`), and aas-api and the Factory+ Directory ask
  PostgREST (`auth_pre_request()`, which refuses an ended session with `session_not_found` since
  0205). So a function call can be the first request to meet a session that ended elsewhere. Every
  function call's error in `api.js` passes through `functionFailure()`. A 401 whose body says the
  session no longer exists (`isSessionRefusal()` in `utils/sessionError.js`) is then checked with
  the auth server's `/user` (`authServerRefusesSession()`). The functions that ask the auth server
  answer the same "Invalid user token" when they could not reach it at all, and the strip stays
  until the next sign-in, so the label
  alone is not enough. Only a 401 or 403 from `/user` calls `reportSessionRefused()` and gives the
  error the code `SESSION_REFUSED`. A live session, an unreachable server or no answer within 10
  seconds leaves the error as it was. Refusals that arrive together share one check. The check is a
  plain fetch, not `getUser()`: auth-js drops a refused session and announces `SIGNED_OUT` before
  `getUser()` returns, which would swap the page for the sign-in screen with no word of why. The
  strip then says the session has ended without waiting for the threshold, and no refresh clears
  it: a refresh that works says nothing about the session, and no refreshed token can arrive. A 401
  for a request with no token, a 403 and every other refusal stay with the page that called.
  Access Control's broker callout reads the code and says the session ended instead of naming what
  the read needs.
- **Device status is not touched.** The chips still show the stored status; the strip is what says
  it may be stale.
- **The strip takes its own row**, so it covers nothing. Below 800px a drawer overlays the page
  from a fixed `top`; the strip publishes its height as `--connection-strip-height` on the shell so
  the drawer starts below it.

---

## Configuration

`src/config.js` resolves every `VITE_*` setting **at runtime first, build time second**, so one image
can serve any environment.

**Why this layer exists.** Vite inlines `import.meta.env` when the bundle is built, so every setting
used to be frozen into the image by `Dockerfile`'s build args. It means **one image cannot serve two
environments**: a bundle built for staging carries staging's Supabase URL wherever it is deployed,
which defeats build-once/promote-the-artefact.

`public/config.js` is a shipped **no-op placeholder** that a deployment replaces — on Kubernetes, a
ConfigMap mounted over `/usr/share/nginx/html/config.js`. A bundle served without the ConfigMap keeps
its build-time values.

| | Build-time (plain `docker build`) | Runtime (the chart) |
| :--- | :--- | :--- |
| Build | values inlined by Vite | `--build-arg VITE_RUNTIME_CONFIG=true`, nothing inlined |
| Source of values | `Dockerfile` build args | a ConfigMap mounted at `/config.js` |
| Changing one | rebuild the image | `helm upgrade` |

Five things about it are load-bearing, and each has a comment in the file saying so:

- **Never read `import.meta.env` in a component again.** Go through `readSetting()` / `readFlag()` and
  add the name to `RUNTIME_SETTING_NAMES`. Reading it directly reintroduces exactly the freezing this
  layer exists to undo.
- **`BUILD_TIME_SETTINGS` must spell each name out as a static property access.** Vite substitutes
  `import.meta.env.VITE_FOO` *textually*; a dynamic `import.meta.env[name]` is not a substitution site
  and reads `undefined` for everything in a production bundle.
- **`/config.js` loads from `<head>` as a plain classic script.** A classic script is parser-blocking
  and a module script is deferred, so it runs first regardless of position — adding `type`, `defer` or
  `async` silently inverts that. It is in `<head>` because `vite build` injects the bundle's own module
  script there, so the built `index.html` would otherwise read in the opposite order to the one it
  executes in.
- **An unsubstituted `${…}` / `__X__` placeholder counts as absent**, never as a value. A rendered but
  unsubstituted config is worse than an empty one: the client constructs and every request fails
  against a nonsense origin with nothing naming the cause.
- **NGINX serves it `no-store`.** Fixed filename, environment-specific contents — a cached copy points
  a redeployed dashboard at the previous environment's Supabase URL.

`__tests__/runtimeConfig.test.js` pins all of it, including that the placeholder's key set matches
`RUNTIME_SETTING_NAMES`. The publishable key moving from the bundle to a ConfigMap is **not** a
security change: it stands for the `anon` role, is public by construction, and is already readable
in any built bundle.

### The Content-Security-Policy names what a page may load

The chart sends the dashboard's policy from nginx, built from the same addresses as `/config.js`
([`help/site/running-the-server.md`](../help/site/running-the-server.md#what-a-browser-may-load-the-content-security-policy)
lists each directive). Under it, the browser refuses:

- a request to an origin `/config.js` does not name: a new `fetch`, image or WebSocket elsewhere;
- an inline `<script>`, an event-handler attribute, or `eval`;
- a `<style>` element, or a `style="..."` attribute in parsed markup. React's `style` prop and
  Lit's adopted stylesheets are not affected.

The one inline stylesheet admitted is the 3D viewer's, by its hash. Check 68 of
`scripts/check-docs-drift.mjs` fails when an `@google/model-viewer` upgrade changes it, and names
the new hash. `node test-harness/csp-walk.mjs` walks every page against a running stack and lists
each refusal. `npm run dev` sends no policy, and nor does the image without the chart.

### nginx sends the built files gzipped, and keeps the hashed ones a year

- **Gzipped once, at build.** The Dockerfile runs `precompress.mjs` over `dist`, which writes a
  `.gz` beside each built text file. nginx sends it to a client that accepts gzip (`gzip_static`)
  and compresses nothing per request. Only built files are compressed, so nothing secret or echoed
  is (no BREACH). `config.js` has none, because the chart mounts its own over it.
- **`/assets/` is kept a year**, `Cache-Control: public, max-age=31536000, immutable`: Vite names
  each file there by a hash of its content.
- **A missing asset answers 404**, never the index page. A tab left open across an upgrade asks for a
  chunk that has gone, and an HTML answer would be kept as that chunk.
- **Everything else is `no-cache`**: the index page, a route's fallback to it, and the files whose
  names stay the same (the icons, the 3D decoders). An upgrade is seen on the next load. `/config.js`
  keeps its `no-store`.

The sign-in page's first load was 2,074 kB in 12.7 s at DevTools' *Slow 4G*. It is now about
314 kB, gzipped as nginx sends it: 282 kB for the page, the entry chunk, the dashboard's chunk that
`main.jsx` imports, the chunks those import and their styles, and 32 kB for the Latin face of the
text font. The index page preloads the dashboard's chunk and the chunks it imports, with a
`<link rel="modulepreload">` for each that `appPreload.js` writes at build. So they load with the
entry chunk, not after it has run. At *Slow 4G* the form shows in about 3.9 s, after two requests in
turn: the page, then every file the page names, together. Over plain HTTP, as the chart's ingress
serves by default, a browser fetches six of them at a time. Help's 277 kB follow once the form is drawn.
`test-harness/frontend-delivery.mjs` checks each rule above and the preload through the ingress, in
CI's stack job.

### A page whose file has gone offers Reload

A tab opened before an upgrade asks for the old build's file names, and nginx answers 404 for each
name that has gone. The page the person opens then says so in its place, *This page could not be
loaded*, with **Reload**. The 3D viewer says the same in its own frame. Nothing reloads by itself,
because a person may be typing in a dialog.

- **How it knows.** Vite reports a failed import as a `vite:preloadError` event on `window`, then
  rejects the import with the same error. `main.jsx` remembers each one before the first render
  (`utils/chunkLoadErrors.js`). `NewerVersionBoundary` sits round the page area in `App.jsx` and
  shows the banner for those errors alone. Any other error goes on up, as it did.
- **The App and the help window are chunks too.** `main.jsx` loads one of them, by the path. One
  that cannot be loaded shows *Aber could not be loaded*, with Reload, in place of a blank window.
- **Without it the dashboard goes blank.** A lazy page that fails to load throws, and React with no
  boundary unmounts the whole tree.
- **It says a newer version *may* have been installed.** A dropped connection fails an import the
  same way, and the event does not tell the two apart. Reload is the remedy for both.
- **A failed page stays failed until the reload.** React keeps a failed lazy import, so opening the
  page again shows the banner again; another page draws. A dialog a page loads later, such as the
  derived-metrics editor, takes the page's banner with it.
- **The 3D viewer forgets a failed import**, so opening it again imports again. Chrome and Firefox
  fetch the file again. WebKit keeps a failed import for the page's life, so in Safari only a reload
  retries.

### The bundle's version and the release's are two different facts

`src/version.js` states what **this bundle** is, baked at image build, and is the one setting that
deliberately has no runtime twin — a deployment must not be able to claim a version its bundle is
not. `VITE_RELEASE_VERSION` states what **the release** is, `Chart.AppVersion` arriving through the
same ConfigMap as everything else.

`utils/releaseVersion.js` compares them and the account menu shows a line under the version when
they disagree: *Update available — 1.11.1*.

**A pod is self-consistent**, so this is not a rollout progress indicator: `config.js` is mounted
with `subPath` and never updates in place, and the chart's `checksum/config` annotation rolls the pod
when it changes. The two disagree in two situations:

- the browser is running an `index.html` and bundle **cached from before an upgrade**, while
  `config.js` — served `no-store` — came fresh from the new pod. nginx sends the index page
  `no-cache`, so only a cache that ignores that does this, and a forced reload is the fix;
- `frontend.image.tag` is **pinned or overridden**, so the running image is not the one the release
  names. That survives a reload, which is how the two are told apart.

Three things it is not:

- **It does not reach the network**, so it cannot see a release published upstream — only the one
  this stack was told to run. Checking GHCR would need an egress allowance the chart does not grant,
  and would fail closed on a plant network with no route out.
- **It compares `MAJOR.MINOR.PATCH` only.** A development bundle names itself with `git describe`
  (`v1.11.0-12-g04374f9-dirty`), so anything stricter would warn on every dev cluster permanently.
  The describe takes release tags only (`--match 'v[0-9]*'`), so a GPL source-mirror tag
  (`gpl-sources-…`) never becomes the name.
- **It is a statement, not a button.** Nothing in a browser can upgrade the stack; the upgrade is
  [`docs/upgrades.md`](../docs/upgrades.md).

Unknown renders nothing, and that is the point: an unlabelled build, or a plain image build that
supplies no release version, is not evidence of drift.

---

## Routing

**The address names the view on screen**, so a view can be bookmarked, shared, reloaded and walked
back with Back. There is no router library: `hooks/useAppRouting.js` reads the page from the first
path segment, and `hooks/useUrlState.js` holds everything below it.

| Part of the view | Where it lives | Example | A change |
| :--- | :--- | :--- | :--- |
| Page | first path segment | `/devices` | adds a history entry |
| Tab | second path segment, `useUrlTab(page, ids, fallback)` | `/devices/quarantine` | adds a history entry, so Back returns to the previous tab |
| Filter | query parameter, `useUrlState(key, default)` | `/devices?lifecycle=archived&gateway=<id>` | rewrites the current entry, so Back does not replay each keystroke |
| Table sort | query parameter `sort`, `useSortableRows` ([Sortable tables](#table-and-row-conventions)) | `/gateways?sort=-last_heartbeat` | rewrites the current entry |
| Open drawer | query parameter, `useUrlState` | `/devices?device=<uuid>` | rewrites the current entry |

- **Defaults are left out**: `/devices`, not `/devices/registered?lifecycle=active`. A value the
  page does not offer reads as the default, and the address is tidied to match. A list that loads
  (gateway ids, settings categories) passes `allowed: null` or `ready: false` until it arrives, so a
  good value is not tidied away first.
- **A tab change drops the query**, so each tab opens on its own defaults. `keep` names the filters a
  page shares across its tabs: the Vocabulary search, and Capture's stored filter and search. A
  function `keep(tab)` names them for the tab being opened: Capture keeps the search between
  Gateways and Devices, and between Captures and Playbacks, and the stored filter between the first
  two only. A `job` never crosses a tab.
- **`useUrlState` returns `[value, setValue]`**, as `useState` does. A setter reads the address when
  it runs, so several setters called in one handler compose.
- **A new tab needs only an entry in its page's list**, in `navigation.jsx` (`DEVICES_TABS` and the
  rest), which holds its id, its name and its tooltip; the page, the rail and the search all read
  it. `useUrlTab` returns `[tab, setTab, hrefFor]`: `hrefFor(id)` is the address `setTab(id)` goes
  to, kept filters included, and it is what the tab bar's links carry.
- **A rail click goes to the bare page**, so nothing a drill-down set comes along. A drill-down goes
  to an address built in `routes.js` (`deviceUrl(id)` is `/devices?search=<id>`); the page reads its
  filters from it, and `useArrivalSelection` opens the drawer on an exact id.
- **The rail's entries and the drill-downs are real links**, `common/RouteLink.jsx`: an `<a href>`
  that navigates in place on a plain click and leaves Ctrl, Cmd, Shift and middle clicks to the
  browser, which opens a new tab. A `ContextPanel` action takes `to` for the same, and the tab
  bar's tabs follow the same rule ([Tabs](#tabs)).
- **A hand-over that carries an object stays state.** The Vocabulary page's Use
  (`pendingVocabularyEntry`) opens Add Metric prefilled: an act to perform once, not a view.
- **Nothing goes in the address that should not be in a log**: nginx writes query strings to its
  access log. Search text and ids are fine.
- **Any path loads.** nginx serves `index.html` for any path but one under `/assets/` (`try_files`),
  and every asset URL is absolute (Vite's `base` is `/`). An address carrying the sign-in callback's `code` or `state` is
  left alone for supabase-js to read.
- **A renamed page keeps its old address.** `MOVED_PAGES` in `hooks/useAppRouting.js` maps the old
  first path segment to the new one, and the router replaces the address with the new page's, tab
  and query string kept: `/directory/ingestion?sort=name` becomes `/system/ingestion?sort=name`.
  `MOVED_TABS` maps a tab, or a bare address whose page has a new first tab: `/archives` opened on
  Archived, so it becomes `/entities/archived`.
  `tabFromUrl` reads the old address as the new page, so nothing else mounts first. An entry stays
  for as long as a bookmark or an old link may name it.
- **Tests start at `/`** (`src/test/setup.js`). A test that needs a view sets the address before it
  renders the page.

| Page | Tabs in the path | Query keys (drawer last) |
| :--- | :--- | :--- |
| Site Map | | `archived`; the panel: `area` (with `cell`, the branch open in its tree) or `lane` |
| History | `overview` (the default, also the bare `/history`) or `device`, then the device's id (`/history/device/<id>`; `/history/device` is the picker) | the time window (`span` and `at`, `range`, or `from` and `to`); `replay`; the picker: `search`, `sort` |
| Areas | | `search`, `lifecycle`, `sort`; `area` |
| Cells | | `search`, `lifecycle`, `attention`, `empty`, `sort`; `cell` |
| Gateways | | `search`, `lifecycle`, `status`, `type`, `quarantined`, `release`, `playback`, `sort`; `gateway` |
| Devices | `quarantine`, `replay` | `search`, `status`, `attention`, `lifecycle`, `type`, `schema`, `gateway`, `area`, `cell`, `sort`; `device`. Quarantine: `sort`; `device`, the held device whose drawer is open. Replay: `search`, `lifecycle`, `status`, `sort`; `device`, the lane whose drawer is open. A `replay` on Registered, an old link's, opens Replay |
| Audit Trail | | `search`, `type`, `action`, `changed_by`, the time window (`span` and `at`, `range`, or `from` and `to`; [One time control](#one-time-control-for-every-period)), `deleted`; `view` (`list`) and the list's `sort` (`time`, `-time`); `event` |
| Schemas | | `search`, `status`, `metric`, `sort`; `schema` |
| Metrics | `derived`, `deprecated`, `uncatalogued` | `search`, `standard`, `unmapped`, `sort`; `metric`. Derived: `derived-search`, `sort`. Uncatalogued: `name`, `sort`; `declared`, the name a row's drawer is open on |
| Automations | `<id>`, an automation's `id:`, which opens its drawer (`/automations/lathe-3-spindle-hot`); `new`, Edit YAML on the starter; `blueprints` for the Blueprints tab; `built-in` for the Built-in tab | `search`, `entity` (a device's id), `blueprint` (a blueprint's id: the automations made from it), `sort`; `trigger`, which opens the drawer of the automation that owns an alert's trigger, its name in `search`; `edit` (Edit YAML) and `firings` (Recent Firings), the drawer's dialogs; `from`, on `/automations/new`, a blueprint's id, which starts the editor on a new automation made from it (Use Blueprint); `open`, on `/automations/new`, `/automations/blueprints` and `/automations/built-in`, for an automation whose id is `new`, `blueprints` or `built-in`. Blueprints: `search`, `sort`, `blueprint` (a blueprint's id, which opens its drawer). Built-in: `search`, `sort`, `rule` (a built-in alert's uid, which opens its drawer), `firings` (its Recent Firings) |
| Vocabulary | the standard, as a slug (`opc-ua`), or `templates` or `imported` | `search`; on Imported, `sort` and `file`, an imported vocabulary's id, which opens its drawer and its concepts |
| Approvals | `decided` | `kind`, `search`, `sort`; `proposal` |
| Capture | `device`, `captures`, `playbacks` | Gateways and Devices: `stored`, `search`, `gateway`, `sort`; `subject`. Captures and Playbacks: `search`, `sort`; `job` |
| Entities | `archived`, `retired` | `find`, which the three tabs share; `kind`, the groups that start open; `sort`; `entity` |
| System | the group, `logs` | `sort`. Logs: `service`, `level`, `search`, the time window (`span` and `at`, `range`, or `from` and `to`; [One time control](#one-time-control-for-every-period)) |
| Access Control | `credentials`, `identities`, `accounts`, `roles` | Every tab: `sort`. People: `search`, `role`, `status`, `removed`. Broker credentials: `search`, `state`, `archived`. Machine identities: `search`, `withdrawn`; `identity`, `expired`. Broker roles: `broker-role` |
| Backups | | `status`, `sort`; `run` |
| Cold Storage | | `sort`; `chunk`, the chunk whose object's drawer is open |
| Settings | the category, as a slug (`cold-storage`) | `setting`, the search bar's highlight |

### The Entities page lists every kind, and finds any id

`EntitiesTab` reads `entity_directory` (0321) for what is in service. The view runs as its reader, so the
database decides the rows and the page gates nothing. `utils/entities.js` holds the kinds, what sets a row
apart within its kind, and what each kind's further ids are called.

- **Two things are beside the view's rows,** for an Administrator and an Auditor alone: people, and the
  identities a migration pinned. No table holds either. People come from `list_people()` for an
  Administrator, who sees whose access was removed, and from `list_user_accounts()` for an Auditor. The
  pinned identities are `KNOWN_PRINCIPALS`. Nobody else asks for either. `useLocalEntities()` is the read, here
  and in the top bar's search.
- **A quarantined device in service takes `requarantined_at` from its own row** (`withHeldAgain()` in
  `api.js`), in `/api/v1/entities` and `find_entities()` alike: the view has no such column, and a view a
  released file states inline cannot grow one. Its badge and warning then say, in the Devices panel's words,
  whether it is registered and held again or new to Aber. Where that read fails, the words fit both.
- **The search is `find_entities()`,** asked once typing rests. Each tab lists what it found and nothing
  else, so a tab and the search cannot disagree. `findRank()` applies the same rule to the rows the
  browser holds, and mirror check `159` holds the two to it.
- **`?find=` is the search, and the three tabs share it.** It is the address of a "what is this?" link:
  `/entities?find=<id>`. A whole id that names one row opens that row's drawer, on the tab that lists it.
  It opens once, as an arrival by id does (`useArrivalSelection`), so a drawer that is closed stays closed.
- **Each tab's rows are groups by kind,** in `ENTITY_KINDS`' order and closed to begin with, as the Metric
  Catalog's are. A tab that shows one group starts with it open. A tab is one table, so its columns line
  up from group to group, and a column sorts inside each. Beside its count a heading says the one fact an
  order across kinds used to show: on Retired the day of the last deletion (`lastDeleted()`), and on
  Archived the next purge's, with how many a playback holds (`nextPurge()`).
- **An open group draws `GROUP_PAGE` rows at a time,** with a `ListFoot` of its own, so *Expand all* draws
  the first of each. `KindRows` and each row are memoised: typing in the search draws no row again.
- **`?kind=devices` opens that group and no other,** for a link from when Kind was a filter. A list opens
  each it names. Once a person opens or closes a group, or types a search, the address lets go of it and
  the groups stay as they are.
- **An arrival opens the group its row is in:** `?entity=`, or a whole id. Closing that group leaves the
  drawer open.
- **`EntityDrawer` is the same for every kind, and every row opens it.** It reads the row and nothing more,
  except how many automations apply to a device in service and which devices are on a replaced schema
  version. `entityUrl()` in `routes.js` knows each kind's
  own page (`ENTITY_PAGES` in `utils/entityPages.js` is the rail's name for it), and `tabIsVisible()` decides
  whether this reader may open it: an Auditor reads an identity here, and Access Control is an
  Administrator's.
  - **An archived row's has the acts,** as every drawer has its own: Restore first, its page with the lifecycle
    filter on Archived, its Audit Trail, Export Bundle for a device, and Permanent Delete last. Restore and
    Permanent Delete close it, since the row leaves the tab. Its auto-purge is a row, or a warning where it
    is due within a week or a playback holds it (`purgeWarning()`). `/api/v1/archives` gives each row its
    own of `entity_directory` (`directory`), for the description, the further ids and the place.
  - **A schema version a newer one replaced is archived too** (`0356`), under *Schema Versions*. The publish
    archived it, not Archive, so its drawer has none of those acts and no auto-purge: it says why
    (`isReplacedVersion()`, `REPLACED_VERSION_WORDS`) and offers its page first, which widens the Schemas
    page's status filter to show it. `/api/v1/archives` takes such versions from `entity_directory`'s
    archived rows, the read it makes already, so without that read none is listed. Neither it nor a
    disabled automation is badged (`variantBadge()`): the tab says the one, and the Automations page the
    other. Its Auto-Purge cell is the quiet dash, as its Archived At is: no purge applies, so *Never
    auto-purged* is left to an archived entity whose timer is off. Its drawer's Devices names the devices in service still on it, a
    chip each, and past six "and N more" to the Devices page on that version (`devicesForSchemaUrl()`, which
    the Schema filter keeps, since `/api/v1/schemas` lists every status). The ids are the drawer's one read
    of `device_schemas` (`api.deviceIdsOnSchema()`); the page's Active rows name those in service and not
    held. With none the field is left out.
  - **A retired row's is read-only.** It has no page, so it has no actions: the links of *What Survives* are a
    section. Its ids are read from the tombstone the page holds already, as the view's own arm for them
    reads them (`retiredRow()`, mirror check `168`).
- **A retired row is for `archive:manage` or `audit_trail:read`.** A reader with neither is told so, rather
  than that nothing has been retired.

### The Captures and Playbacks tabs: a search, and one job

The two tabs (`components/tabs/CaptureHistory.jsx`) list the finished jobs of one kind, newest first,
read a page at a time (`api.jobHistory()`). Started, Subject, Status and Length sort on the server, as
a paged table does ([Sortable tables](#table-and-row-conventions)).

- **Subject is a `RecordChip`** that opens the gateway or device on its tab of this page, drawer open
  (`captureSubjectUrl`), where the page lists it: a recording's subject by its id, a playback's by the
  Sparkplug ID its capture recorded (`findSubject`, from `CaptureTab.jsx`). Any other is its name, or
  that Sparkplug ID, as text. **Started by** is a chip that opens the person on Access Control › People
  for a viewer who may open that page, as the Audit Trail and the Imported table link a person, and
  their name for anyone else.
- **The search is the toolbar's first control**, as on every list page, and `/` focuses it. It writes
  `?search=`. `jobSearchText()` is what it matches, one field to a line: the capture's note, the file's
  name, the subject's name and Sparkplug ID, who started the job (their name, and their id), the status
  as the database and the tab say it, the failure a row shows, and the job's id. The search reads on,
  `SEARCH_STEP` more rows at a time up to `SEARCH_ROWS`, so a job past the first page is found and not
  reported missing. Past the cap the foot says how many it did not search: the oldest, or with a column
  sorted, the last in that order.
- **`?job=<id>` lists that one job**, by `captureJobUrl(kind, id)` in `routes.js`, with a line above
  the table saying so and Show all to leave it. It reads the job alone (`jobHistory(kind, { job })`), so
  a job past the first page is there. A job still in progress, or an id that is no job's, is not listed:
  the empty state says so, and the strip above the table shows the one in progress. Typing a search
  leaves the job, and Clear filters counts it.
- **A notification opens its job.** The toast for a recording or its stop opens Captures, one for a
  playback or its stop opens Playbacks, each narrowed to the job (`start_capture_job()` and
  `start_playback_job()` return its id), and a job's alert does the same from the `job` label
  (`alertPage()`). Narrowed to a job, the page draws the job's firing alerts at the top of its strips,
  an `AlertBanner` each, so a job's alert is acknowledged where it leads. A download and an upload make no job, so they open the subject whose capture it is.
  The toast for a deleted capture is in `NO_LINK` (`notificationLinks.test.js`): its record is gone.

---

## Tabs

**A page has one card.** Its title and description are the card's `CardHeading`. The seamless tab bar
(`common/TabStrip.jsx`, one underline style, no pills) sits under the heading and shows one tab's
content at a time; the card scrolls, the page does not. Each tab explains itself in a tooltip, its
`description` ([Tooltips](#tooltips-on-a-tab)), so the bar holds the tabs and nothing after them.
Under the bar is a toolbar row, the existing `.filter-bar`, drawn only when the tab has
filters or actions: its filters first, its actions in `.filter-bar-actions` at the right. Tabs carry
no counts. A tab with work waiting takes `attention={n}`: the label turns
the warning colour and gains an icon and the number, only while n is above 0. The row's filters are
the search box and one Filters button (`common/FiltersPopover.jsx`), as
[Words and rules](#words-and-rules) has it.

**The tabs are links, not the WAI-ARIA tabs pattern.** The bar is a `<nav>` named for the page,
holding an `<a href>` per tab, the open one `aria-current="page"`. The tabs pattern is for panels
within one page, and each tab here is an address of its own with a history entry
([Routing](#routing)), so changing tab is navigation. As links, a tab opens in a
new browser tab with Ctrl-click or middle-click, and "Copy link address" works; a plain click still
changes tab in place, through the page's `onChange`, so any reset the page does still happens. Each
tab is its own Tab-key stop and the arrow keys do nothing: `[` and `]` step between tabs from
anywhere on the page ([The toolbar](#the-toolbar)). The tabs pattern was dropped because each tab
gained an address; bringing `role="tab"` back would first need a case against the addresses.

```jsx
const [view, setView, viewHref] = useUrlTab('devices', DEVICES_TABS.map(t => t.id), 'registered')

<div className="card">
  <CardHeading title="Devices" description="…" />
  <TabStrip ariaLabel="Devices" value={view} onChange={setView} hrefFor={viewHref}
    tabs={DEVICES_TABS.map(t => (t.id === 'quarantine' ? { ...t, attention: waiting } : t))} />
  {/* Only a tab with filters or actions draws this row. */}
  <div className="filter-bar">
    <SearchInput … />
    <FiltersPopover activeCount={extraCount} onClear={clearExtras}>{/* the other controls */}</FiltersPopover>
    <div className="filter-bar-actions"><button className="btn btn-sm btn-primary">New …</button></div>
  </div>
  {/* the tab's content */}
</div>
```

| Tab | Notes |
| :--- | :--- |
| `SiteMapTab` | The Site Map page (tab id `site-map`), one card: the enterprise (the gateways' Sparkplug group) and the site (the `site.name` setting) named at the top, then **Site-Wide, Simulated and Unassigned as three coloured lanes** that open the context panel, then every area in service drawn as its plan (`common/AreaPlan.jsx`) with its cells as pins (archived areas only under **Show archived areas**; `?area=<id>` opens on one), one to three areas to a row by how many there are. Read only: nothing is filed or placed here. One context panel serves a lane or an area, each listed as the shared tree (`common/PlaceTree.jsx`); a pin opens its area with its cell's branch open. Cells in no area sit in a tray under the grid. The counts the page used to carry are the rail's signals (`hooks/useNavSignals.js`) |
| `HistoryTab` | The History page (tab id `history`), ungated: a device's readings over a window ([History and its chart](#history-and-its-chart)). Overview, its first tab and default, draws where readings arrived, a lane per device (`HistoryOverview`). Device lists the devices to pick from, then charts one device's metrics (`HistoryDevice`), one `TimeSeriesChart` each, stacked under one time axis (`ChartTimeline`), each head showing its latest reading. Export CSV, on the Device, Overview, Metric, Cell and Area tabs, is the readings export ([History's Export](#historys-export)). Cell compares one metric across a cell's machines on one scale, with an hour-of-day heatmap (`HistoryCell`, [History's Cell tab](#historys-cell-tab)) |
| `AreasTab` | The ISA-95 areas. Cells are filed by dragging a chip onto an area row; unfiled cells sit in a queue row above the table. Devices are never filed here: a device's area is its cell's, or its own when Area-Wide. An area's SVG plan is managed from its details panel (`common/AreaPlanPanel.jsx`); a plan is parsed as the browser parses it before upload (`utils/areaPlans.js` `readSvgPlan`), so a file that would draw as nothing, or whose stated size is not the one the browser would use, is refused with the reason. An area is archived from its panel the way a cell is, through the shared `ArchiveModal`, and hidden behind the lifecycle filter; it is deleted only from Entities' Archived tab. Its panel shows the Unified Namespace filter for everything beneath the area, and Edit Details says how many devices' topics a rename moves, while the bridge is on (`common/UnsPlace.jsx`) |
| `CellsTab` | Cell management. Device membership is grouped from its own `/api/v1/devices` load. The area and the place on the area's plan are on the form; the place is picked by clicking the plan (`common/CellPlacementPicker.jsx`), which refuses a spot closer than `site_map.min_pin_spacing` to another pin. Its panel shows the Unified Namespace filter beneath the cell, and Edit Details what a rename moves, as the Areas page does |
| `GatewaysTab` | Every action is in the details drawer, with one primary listed first; **Restore replaces Edit** on an archived gateway. The toolbar is Devices': search, Status and the page's toggles in the row, and Lifecycle, Type and the Playback check in the Filters panel, so it keeps to one line at 1366px. The seeded Playback gateway, found by `is_shadow`, is left off the list until **Show Playback gateway** is on (`utils/playbackGateway.js`), as History's replay lanes are; the Devices page lists its lanes on a Replay tab of their own. Its drawer opening turns that on. Something wrong with it lists it with the check off, and the check says so. It is taken out after the facets have counted, so every count includes it. It reads Playing back or Idle rather than Offline. **Has quarantined devices** lists the gateways a held device names. **Release waiting** lists the gateways with a platform release to approve (`releaseWaits()`, which the drawer's Platform row reads too). Each is a facet of one value, so its count is of those the other filters let through. Release waiting is drawn only while that is above zero or it is on |
| `DevicesTab` | One card, tabs **Registered**, **Quarantine** and **Replay**. A device in the Quarantine queue renders **on the Quarantine tab only** — `filteredAssets` excludes it (`isInQueue()`) before every other filter, so no filter combination can list one twice. An archived device is not in the queue, whose births it no longer holds, and is listed with the archived. A replay lane (`shadow_of`) renders **on the Replay tab only**, so Registered's facets, Needs attention and Status count the plant's devices alone. The Replay tab's toolbar is the search and Filters (Lifecycle, and Status without Awaiting first birth (24h+), which a lane never is); its table is the name, **Machine** (the device the lane plays back, `deviceChipProps()`; `fit-520`, and the drawer's Machine row has it) and the status, drawn by `statusCell()` as Registered's is, and a row opens the lane's drawer, the Registered drawer with that one row more. A link to a lane lands on that tab: `deviceUrl()` by `useArrivalSelection`, which moves a lane's arrival there as it moves a held device's to Quarantine, and `replayLaneUrl()`, `replayLanesUrl()` and `devicesOnGatewayUrl(id, true)` name it directly. A `?device=` opens a drawer only on the tab that lists that device. An old `?replay=1`, from when Registered showed the lanes behind a check, opens the Replay tab. `suggestMatches()` offers no lane as a merge target. A Quarantine row opens a drawer of its own (`QuarantineDrawer`, by `?device=` on that tab, where a link to a held device lands): every field the row has, each metric its birth declared (a catalogued one a link to its entry), its suggested match, and the row's acts. The row keeps **Approve & Onboard** until the narrowest step; Reject is the drawer's. A registered device held again has **Archive Device** in that drawer for Reject, the Registered drawer's `ArchiveModal`, and is then deleted from Entities. **Approve & Onboard** starts from the device's own location and gateway when it was registered before (`requarantined_at`), and from Follow Gateway when nobody registered it (`utils/quarantineHold.js`). For a `GATEWAY_MISMATCH` it names the gateway the device came through under the picker, which stays on the one it is bound to. The Filters panel's **Area** is the device's `effective_area_id`: its cell's area, or the one it or its gateway is Area-Wide in, so the Areas table's devices' "and N more" opens on it (`devicesInAreaUrl()`). The panel's **Export…** opens `modals/DeviceExportModal.jsx` (AAS JSON, AASX or Bundle), which Entities opens too. The panel's **Unified Namespace Topic** is the device's row in `device_uns_paths` (0214) under the chart's root, or the reason it has none in words (`utils/unsPath.js`); while the bridge is off (`VITE_UNS_MQTT_ENABLED`) it says so, and no page reads the view. Its **Sparkplug Topic Path** is the device's `ddata_topic` in `device_sparkplug_topics` (0346, `/api/v1/sparkplug-topics`), never built in the browser, so it names the group the gateway last published under, as the shell's Asset Interfaces Description does; a device with no gateway has wildcards for the group and the edge node (`sparkplugTopicField()`, `utils/sparkplugId.js`). A metric group, in the Metric groups column and the drawer's row, sets the Metric groups filter (`?group=`) to that group alone (`devicesInGroupUrl()`) |
| `SchemasTab` | The schema registry: each schema, its versions and the devices on it. **Building from the catalog is the form for a schema, and Upload the file** ([Schemas read and write YAML](#schemas-read-and-write-yaml)); changing one is versioning, not editing. **Metric**, under Filters, lists the versions that model a metric or name a derived one (`?metric=`), and a line under the toolbar names it, as Devices names its schema; the Metrics drawer's "and N more" opens on it |
| `AutomationsTab` | The Automations page (tab id `automations`), ungated: rules that watch a device's readings and raise an alert, written as YAML ([Automations and its editor](#automations-and-its-editor)). The list shows each automation's alias, its triggers in words, whether it is enabled, firing now and last fired, and a row opens `AutomationDrawer`. Its dialogs are `AutomationEditorModal` (Edit YAML, and a new one on an example) and `RecentFiringsModal`. The page's second tab, **Blueprints**, is `BlueprintsTab` and its drawer `BlueprintDrawer`, with Upload's dialog `ApplyBlueprintModal`: one rule with inputs, used for many machines ([The Blueprints tab](#the-blueprints-tab-makes-one-rule-for-many-machines)). Its third, **Built-in**, is `BuiltInAlerts` and its drawer `BuiltInAlertDrawer`: the alerts Aber raises about itself, read-only ([The Built-in tab](#the-built-in-tab-lists-the-alerts-aber-raises-about-itself)) |
| `AuditTrailTab` | Audit trail. The log records what was true when each row was written, and the UI says so |
| `SystemTab` | The read-only registry of the services this deployment runs, a tab per group, with each one's version, address and reach. A service's row opens its drawer (`ServiceDrawer`, `?service=<uuid>`) with every field, the columns a narrow card hides among them, and Open Endpoint or Copy Endpoint URL pinned; Liveness's *Not observed* is the shared `NotObserved`. The Ingestion & Messaging tab opens with `SystemFigures`: what the stack is doing now, from `directory_figures_fresh` and two live counts (`utils/systemFigures.js`), each figure *Not observed* (`NotObserved`) when it has no fresh value (a Prometheus figure older than 3 minutes, `FIGURE_FRESH_MINUTES`, or a live count that could not be read), and each with a Grafana panel linked to it when this browser can reach Grafana. **Logs**, an Administrator's alone, is `SystemLogs`: a service's newest lines from `service-logs`, rendered as text, each with a copy button. The filter is read once typing settles, since each new read writes an Audit Trail row. The window is the shared `TimeWindowControl` with Day and Week only: a rolling window is sent as its range and any other as its `from` and `to`, so a refresh repeats a fixed window exactly and writes no row. The Service list follows the window, read again when it moves, and a chosen service the new list lacks is kept and said so |
| `EntitiesTab` | The Entities page (tab id `entities`), ungated: one card, a tab for each state of one lifecycle, and one search over the three ([The Entities page](#the-entities-page-lists-every-kind-and-finds-any-id)). Each tab's rows are groups by kind, with `EntityDrawer` for the open row. **Active**: everything in service this reader may see, of every kind. **Archived**: areas, cells, gateways and devices taken out of commission, with Restore, Permanent Delete (behind a [typed gate](#typed-text-guards-removing-access-and-what-cannot-be-undone)) and, on a device, Export Bundle in the drawer, which downloads the AASX with its history (`/api/v1/devices/asset-export`). **Retired**: the tombstones `retired_entities` holds for rows that were archived and then deleted, each drawer linking to what survives it: the Audit Trail page with deleted entities shown, a gateway's forge repository, and any bundle taken while it was alive (`api.assetExportDownloadUrl`) |

---

## The toolbar

**Every page has one toolbar, in one place, with one look.** It is the `.filter-bar` row straight
under the `CardHeading`, or under the tab bar on a tabbed page, a direct child of the card. The
filters go on the left, **the search box first when the toolbar has one**, so the control people
reach for most is in the same place on every page; `toolbarSearchFirst.test.js` reads every
toolbar in the source and holds to it. The other filters follow in the page's own order. The
page's buttons go in `.filter-bar-actions` at the right-hand end: `ClearFilters` first, then other
buttons such as Export or a destination button, then the main button last. A legend that explains
the page, as on the Site Map, goes there too. The row runs edge to edge and is ruled off from what
is below it. A page or tab with nothing to filter and no buttons draws no toolbar.

**Actions are filled, filter controls are outlined.** Every action in `.filter-bar-actions` is
`btn-primary`: New Device, Export CSV, Play a File…, Take a Backup, a destination button. A filter
control is `btn-ghost`, because it changes what the page shows rather than doing something: Clear
filters, Filters (n), and an on/off toggle such as Needs attention, which is filled
only while it is on, so its look says whether it is. **Amber (`btn-warning`) marks a destination
that needs finishing**: Set a destination and Complete the destination. Its ink is the primary
button's in both themes, so the two read as a pair: white on a darker amber (`--warning-strong`) in
the light theme, dark on bright amber in the dark one. Backups shows two filled
buttons side by side, Change destination and Take a Backup, with the main one still last. Only the
toolbar follows this rule: a side panel keeps exactly one primary action, and Discard stays
outlined beside Save. `toolbarActionsFilled.test.js` reads every `.filter-bar-actions` group in
the source and fails on an outlined button written into one.

**A control for a page's groups sits over them, not in the toolbar.** Expand all and Collapse all
(`ExpandAllToggle`) act on the groups the page draws, not on what it filters, so they are the first
control, at the far left, of the row above the groups. That row is `.groups-header`, which the Audit
Trail, History, Metrics, Vocabulary and Entities all use. A line saying what is shown goes beside it, as on
History, and a key goes at its right-hand end. The row sits outside the scroller, so it stays on
screen. Check 371 (`scripts/check-docs-drift.mjs`) reads the source and fails on a toggle written
into a toolbar, or anywhere but first in this row.

**Refresh and its interval are one control**, `RefreshButton` (`common/RefreshButton.jsx`), as
Grafana's refresh picker is. The filled Refresh button reads again now. The select joined to its
right half sets how often it happens by itself: Off, then the page's intervals. A page that
refreshes both by hand and on a timer uses it, not a button and a select apart: System › Logs and
History. `everyDisabledReason`, a sentence, turns the interval half off and is its tooltip, while
the Refresh half still reads; History passes one while its window has ended.

**Actions on one thing are one control**, `SplitButton` (`common/SplitButton.jsx`), as Refresh and
its interval are. Its filled half does the main action, and its chevron opens a menu of the rest:
the arrow keys, Home and End move through it, and Escape returns to the chevron. An action that
cannot run yet stays in the menu, with its reason as its tooltip. Settings › Notifications' toolbar
is the example: Change Webhook with Send a Test, Change Email with Email a Test, and Subscriptions
(n) with Add Subscription. Amber turns both halves. Its shape is RefreshButton's, `.split-button` in
App.css.

**A page shows one table.** A second list opens in a dialog from a toolbar button that counts it,
as Delivery Log (n) and Subscriptions (n) do on Settings › Notifications. A list split into groups
is one table, and a table in a drawer or a dialog does not count. `oneTablePerPage.test.js` follows
every component a page renders, so a panel that draws a table beside the one its page hands it counts
both. It lists the pages that draw one table per sub-tab, with their tables.

**Every list filter takes several values, through one shared part**, `common/FilterChecklist.jsx`,
as Home Assistant's entity filters do. A filter that picks from a list is never a `<select>`. Under
Filters ([Words and rules](#words-and-rules)) it is a `FilterList`, and a yes-or-no choice is a
`FilterCheck`.

- **In the toolbar it is a `FilterDropdown`**, on a page built before every filter went under
  Filters: a `ToolbarPopover` button where the select was,
  the same width (`width`: `sm`, `md` or `lg`), so the row keeps its shape whatever is chosen. It
  reads "Any status" with nothing chosen, the value with one, and "2 statuses" with several
  (`filterWords`). A page may name a choice, as Schemas' Current is Active and Draft. Its name is
  "Status: Any status", and its panel ends in Clear, which returns it to its default.
- **In a Filters panel it is a `FilterList`**, with an optional HelpTip, and the panel's own Clear
  resets it. A yes-or-no choice in a panel is a `FilterCheck` checkbox: Show deleted entities, Show
  replay lanes.
- **A Filters panel with several lists makes each a section that opens and closes**, as Home
  Assistant's filter pane does, so the panel is the one scroller. `FiltersPopover` finds the
  `FilterList`s written into it and draws each under a `GroupHeading` that says what is chosen in
  it: "Entity · 2 chosen", the value's name when one is chosen, or the name alone.
  - One section is open at a time. As the panel opens, the first list whose choice differs from its
    `defaultValue` opens, or else the first list. Devices' Lifecycle at Active does not count.
  - An open list is at full height, with its search box over it. Only a toolbar dropdown's list
    scrolls on its own. The panel's `FilterCheck` boxes stay under the sections.
  - Which section is open is not in the address, and starts again each time the panel opens. A
    pressed heading keeps the focus while the list it closes goes.
  - A panel with one list draws its label, not a heading.
  - Write each list straight into the panel, not inside a `<div>`, or the panel cannot find it.
    Check 203 holds this, and that nothing in App.css scrolls a list inside the panel.
- **The checklist** draws the values under headings when the options carry a `group`, and flat
  when none does. A heading's checkbox chooses or clears its group, and is mixed while some of it
  is chosen. Over eight values it has a search box; while a search is typed, a heading acts on the
  values it shows. Each value's count is the rows that have it among those the page's other
  filters let through (`applyFacets`, `utils/listFilters.js`). ↑ and ↓ move between the
  checkboxes, Space ticks one, and Escape clears the search before it closes the panel.
- **An option is `{ value, label, group?, note? }`.** `note` is why a value cannot occur with what
  else is chosen ("not with Cells"). The row dims its name and shows the note before the count, and
  the note is part of the checkbox's name. A page keeps such a value listed only while it is chosen,
  so a choice that stops applying stays to be undone and is never cleared by itself.
- **One meaning everywhere**: any value within a filter, every filter together, and nothing chosen
  is no constraint. Lifecycle (`LIFECYCLE_OPTIONS`) is Active and Archived and opens on Active;
  both chosen, like none, shows every row.
- **The address carries the list** (`useUrlList`, `hooks/useUrlState.js`): `?status=online,offline`,
  with a comma inside one value escaped. A link written with one value opens as a list of one. An
  old single value, such as `lifecycle=all`, is read through its alias and the address rewritten
  as the values it meant. A change replaces the history entry, as `useUrlState` does.
- **The Audit Trail's three lists are the server's** (`audit_trail_page()`'s arrays, `0227`), so
  they filter before the row limit. Its kinds are grouped by `group` in `AUDIT_TRAIL_ENTITY_TYPES`
  (the plant, the model, capture, security), its actions by `AUDIT_TRAIL_ACTION_GROUPS`, and
  Changed by into People and Machine identities.
- **Its kinds and actions carry the server's counts** (`p_counts`, `0228`), each under every filter
  but its own, asked for with the first page and the poll. **They narrow each other by
  `AUDIT_TRAIL_ACTION_KINDS`**, the mirror of `audit_trail_action_kinds()` (`0229`, mirror check 43):
  a list offers a value that can occur with the other lists' choices and the legend's classes, one
  that did occur, and one that is chosen, noted where it cannot occur. With no kind chosen, an action
  is one the role's own kinds can have.
- **The Audit Trail's legend is its class filter.** The server names each event's class
  (`audit_event_class()`, `0228`) and the page draws that marker; it has no rules of its own.
  Each class's entry is a counted toggle, `btn-ghost` or `btn-primary` with `aria-pressed`, as a
  toolbar's counted toggles are. Several may be on, none on is every class, and the address keeps
  them as `?class=lifecycle,read`. `AUDIT_TRAIL_CLASSES` lists them in the legend's order and mirror
  check 44 holds them, and `MARKERS`, to the function and its indexes. Read is a grey eye in
  `--text-muted`. In a toggle each marker sits on a disc in `--bg-card` (`.trail-legend-disc`), as
  it sits on the card on the track, so a pressed toggle's accent fill never meets it.
  `themeContrast.test.js` holds every marker at 3:1 on the track and in its toggle, pressed or not,
  in both themes. The legend sits at the right-hand end of the row above the timeline, with Expand
  all and Collapse all at its start, over the section headings they act on.
- **Checks.** Check 193 (`scripts/check-docs-drift.mjs`) refuses a select in a toolbar, but System ›
  Logs' Service and Level, each one value `service-logs` takes. Check 194 holds the Audit Trail
  help's group names to `constants.js`. Mirror check 42 (`scripts/check-mirror-drift.mjs`) holds
  each kind's domain, and so its group, to `audit_domain_for()`.

`CardHeading` takes no buttons: it has no `actions` prop, and `cardHeading.test.jsx` fails on a
page that passes one. So a page's main button is in the same place whether or not it has tabs.

`/` focuses the open page's search box (`focusPageSearch` in `common/SearchInput.jsx`, bound in
`App.jsx` beside `?`). It finds the first shown `SearchInput` in a `.filter-bar` inside `main`, so a
search box added to a toolbar is reached with no wiring of its own. The top bar's search is outside
`main`, and Ctrl K owns it. The box shows a `/` hint while it is empty and unfocused, and App.css
draws it only where `/` reaches.

`[` and `]` move to the open page's previous and next tab (`stepPageTab` in `src/shortcuts.js`,
bound beside `?`). They find the tab bar the way `/` finds the search box, the first shown
`nav.tab-strip` inside `main`, its links and the one marked `aria-current="page"`, so a page with a
`TabStrip` needs no wiring. They click the tab, so the address, the history entry and the page's
own reset follow as they do for a click, then focus it, so a screen reader reads its name. They stop
at the first and last tab and do nothing on a page without tabs.

**One check decides when a shortcut may act** (`shortcutAllowed` in `src/shortcuts.js`). It stands
down in a text field, a select or a contenteditable, with Ctrl, Cmd or Alt held, and while a dialog
or popover is open: `role="dialog"`, `aria-modal="true"` or a native `dialog[open]`. AltGr passes,
though Windows reports it as Ctrl+Alt, because German, French and Nordic layouts type `[` and `]`
with it. Every shortcut is read from `e.key`, the character, never the key code. Ctrl K uses the
dialog part alone: with a dialog open it does nothing, rather than moving focus behind it.

**Single-key shortcuts can be turned off** (WCAG 2.2 SC 2.1.4, Character Key Shortcuts). `?`, `/`,
`[` and `]` are one character with no modifier, which speech input can type by mistake. Profile ›
Appearance has a Single-key shortcuts switch, on by default and saved in `user_settings`
(`singleKeyShortcutAllowed`). Ctrl K and the arrow keys are not character keys, so it leaves them
alone. While it is off, the shortcuts list stays one click away on the top bar's Keyboard shortcuts
button, and marks the four rows Off. `aria-keyshortcuts` names `?` on that button, `/` on the page's
search box (read from `SingleKeyShortcutsContext`) and Control+K or Meta+K on the top bar's search.
The first two, and the `/` hint, go while the switch is off. `[` and `]` are named on no element,
because the tab they open changes; the shortcuts list covers them.

### One time control for every period

**A page that shows a period uses `common/TimeWindowControl.jsx`**, the Audit Trail first. The
arithmetic is `utils/timeWindow.js`, and `hooks/useTimeWindow.js` keeps the window in the address.
A page needs three lines:

```jsx
const [win, setWin] = useTimeWindow({ ranges: TIME_PRESETS, allTime: true, fallback: ALL_TIME })
<TimeWindowControl value={win} onChange={setWin} ranges={TIME_PRESETS} allTime />
const { since, until } = timeWindow(win)   // at fetch time: ISO instants, '' for no bound
```

- **The props.** `value` and `onChange` are the window. `ranges` is the rolling ranges the page
  offers: `TIME_PRESETS` (15 minutes to 30 days) or some of them. `allTime` adds All time. `spans`
  is the spans the switch offers: `SPAN_IDS` (all four, the default) or some of them. Pass the
  same to `useTimeWindow`, with `fallback`, the window shown when the address names none. Pass
  module-level constants, as the window is memoised on them. The Audit Trail offers every range,
  every span and All time, and falls back to All time. System › Logs offers its own five ranges
  (Last 6 hours among them), Day and Week, and no All time, since a read covers at most 7 days; it
  falls back to Last 1 hour, and passes a `limit` (below) for a custom range wider than that.
- **A span a page does not offer is passed over** in the address, which then falls back, and Jump
  to lands on Day, or on the first span offered where Day is not.
- **Left to right**: ‹, the window in words with a chevron, ›, then the Day | Week | Month | Year
  `SegmentedControl`, then Zoom in and Zoom out where the page asks for them. Today is in the
  popover's Jump to, not a button of its own. It goes after the search box, which stays first. It is one unit that does
  not wrap inside itself, so a toolbar that wraps moves it whole.
- **The words open a `ToolbarPopover`**, the frame `FiltersPopover` is drawn in: the same place,
  arrow, Escape and click-outside rules, and the chevron every popover's button ends in. Focus moves to the panel's first control as it opens,
  in the Filters panel too. The groups are Jump to (Today, Yesterday, A week ago, A month ago,
  Start of the year, and a date field), Rolling, and Custom range (two `datetime-local` boxes and
  Show range).
- **The arithmetic is local calendar time.** A day runs from one local midnight to the next, so a
  step moves by date, never by 24 hours: 25 October 2026 was 25 hours long in London. Weeks start on
  Monday. Choosing a span keeps the day shown. Under a rolling or custom window, or All time, no
  span is chosen; choosing one shows the span that holds the window's end. A rolling window
  becomes fixed when stepped, measured from the current minute. A custom window steps by its own
  length, by date when it is whole days.
- **The arrows** are named by the span (Previous day, Next week), or Earlier and Later for a window
  that steps by its own length. › is `aria-disabled` while the window holds now, as the Audit Trail
  drawer's end buttons are, and both are under All time. The tooltip says why. No key is bound: `[`
  and `]` change tab, and the arrow keys step the Audit Trail's drawer. An arrow, Today or a span
  is said in a polite `role="status"` line ("Showing Tue 3 Nov").
- **The address.** A calendar window is `span` and `at` (`?span=day&at=2026-11-02`; no `at` means
  today). A rolling one is `range`. A custom one is `from` and `to`, local `YYYY-MM-DDTHH:mm`, and
  `to` is the first minute outside the window. The Audit Trail's older `since` and `until` are read
  as `from` and `to`, and the address is rewritten that way. The old `until` included its whole
  minute, so its `to` is a minute later and the same rows come back. A step, a span or a choice in
  the popover replaces the history entry; a zoom adds one.
- **Zoom is opt-in: `zoom`.** It adds Zoom in and Zoom out after the switch, in the expanded plan's
  order and with its glyphs (`IconZoomIn`, `IconZoomOut`). Zoom in shows the middle half of the
  window and Zoom out twice it about the same middle, each as a custom window to the second
  (`zoomIn`, `zoomOut`). Zoom in stops at `ZOOM_FLOOR_MS` (one minute), since under an hour the axis
  prints seconds. Zoom out has no limit of its own, other than a page's `limit` (below), but a
  window that would end past the current minute is moved back to end with it, so it holds now. A rolling window is measured from the current minute,
  as a step measures it. Where a window has no bounds of its own (All time, or a custom range with
  an end left out), Zoom in halves `extent`, the `{ start, end }` the page's axis draws; Zoom out is
  off under All time. An off button is `aria-disabled` with its reason in the tooltip, as the arrows
  are. The Audit Trail and History pass `zoom`; System › Logs does not.
- **A page's limit: `limit={{ maxSpanMs, reason }}`.** A page that cannot read a window longer than
  `maxSpanMs` says so here, rather than in a message of its own. `reason` is the one sentence for it,
  and it names the limit and how to lift it: "With more than 40 devices, Overview shows 7 days at
  most. Search for a cell, or for up to 40 devices, to see a longer window." Pass a module-level
  object, or null where nothing limits the window, and the control does the rest:
  - **A span over the limit** stays in the switch, `aria-disabled` and not `disabled`, so it keeps
    its Tab stop. Its tooltip is the reason, on hover and on focus. Pressing it changes nothing and
    says the reason under the control, in the form fields' error style (`.time-window-problem`, a
    `role="alert"`). The span shown is never marked, since it is already on screen. A span is over
    when the window it would show is longer, so a week holding a clock change (169 hours) is not.
  - **A rolling range, All time or a custom range over the limit** is refused in the popover, where
    its own validation is. A rolling range stays in its group, marked as a span is, and says the
    reason under the group. A custom range says it under the boxes once one is edited, never on open,
    and Show range is held. The window stays as it was.
  - **Zoom out** is off, with the reason in its tooltip, where the window it would show is over.
  - **When the limit goes,** as it does when a search narrows to 40 devices, the spans and ranges come
    back by themselves, and the sentence under the control clears. It clears too when the window
    changes. `overLimit(win, limit, now)` and `windowLength()` in `utils/timeWindow.js` are the check.
  - **A window already over the limit** (arrived at by the address) is not refused: the page still
    has to say why it shows nothing. Overview does, in the body, with the same sentence.
  - **Not an action's limit.** History's export has its own, `exportWindowProblem()`, which holds
    Export CSV at a window over the setting. It does not limit what is shown, so it is not this.
- **Back undoes a zoom.** A zoom calls `onChange(next, { replace: false })`, and `useTimeWindow`'s
  setter then adds a history entry (`navigate()` without `replace`). Everything else calls
  `onChange(next)`, which replaces the entry. A page that wraps `onChange` passes the second
  argument on.
- **A drag across the Audit Trail zooms too.** A mouse or pen press on the axis or an empty part of a
  track, moved at least `BAND_DRAG_PX` (4px), shades a band (`.trail-band`) through
  `hooks/useBandDrag.js`. It is drawn on the axis, on each section heading and in the gridlines
  layer, as the hatched parts are. The axis words
  it with `bandWords` ("10:05 – 10:40, 35 min"), and a release sets `bandWindow(start, end,
  axisMs)`: to the minute on an axis of an hour or more, to the second under one, and never under
  the floor. A press on a marker or a badge starts no band, so it still opens; nor does touch, so a
  finger scrolls the page. Escape drops a band, and keeps the key from the drawer. Both functions
  take times, not pixels, so another timeline's drag can use them: History's does, through the same
  `useBandDrag`, which takes the track to press, what to skip and the track's end padding.
- **The words** come from `windowWords`, in the browser's locale, as the axis ticks are, so a
  language setting can pass its own. No date library.
- **The axis is the window.** On the Audit Trail, All time's axis is the events'; any other window's
  is the window itself. Its ticks are History's, `timelineTicks()` at the axis track's width less
  its two 14px end paddings (`useTrackWidth()`), so a narrow page takes fewer and no two labels
  touch; each says its full time on hover. A window that runs on past now gives "Now 15:20" a row of
  its own under the labels (`AxisNowRow`, as History's axes do), and the axis is taller by it
  (`.trail-swimlanes-future` sets `--trail-axis-height` to 44px), so the headings pin under it. The
  part after now is hatched and says "Nothing recorded yet" (`.trail-shade`).
- **A bounded window loads everything in it.** Under any window but All time the Audit Trail asks
  for page after page by itself, until no page is left or `WINDOW_EVENT_CAP` (2,000) events are
  loaded. Each page is a request that scans the whole match, and every event is a marker to lay out
  and cluster, so a busy month stops there. Only then, when loading stopped short of the window's
  start, is the part before the oldest loaded event hatched, and it says when the cap stopped it.
  Show more goes on from there a page at a time. A page that fails, or adds nothing, stops the loop,
  and a page asked for under an older filter is dropped when it lands. All time loads one page and
  keeps Show more.

### History and its chart

**History charts a device's readings over a window** (`tabs/HistoryTab.jsx`, `tabs/HistoryDevice.jsx`).
Its arithmetic is `utils/history.js`, and `__tests__/history.test.js` holds each rule.

- **The window** is the shared `TimeWindowControl` with every rolling range (`TIME_PRESETS`) and
  every span, and no All time. It falls back to Last 24 hours (`DEFAULT_HISTORY_WINDOW`).
- **The read** is `api.readCarriedTelemetry()`, the RPC `telemetry_carried()` (`0233`): one row per
  metric per bucket, a bucket with no reading carried forward and marked `is_carried`. Text and
  flags take the change read beside it (below).
- **The row cap picks the resolution.** `pickResolution()` takes the finest of `HISTORY_RESOLUTIONS`
  (`api.js`: the rollups' 1 minute, 5 minutes and 1 hour, then 1 day) whose rows, buckets times
  the metrics of one group, fit `HISTORY_MAX_ROWS` (5,000, `TELEMETRY_MAX_ROWS`). A bucket is counted from
  the one holding the window's start, on the epoch grid the rollups use. When no resolution fits
  every metric of a group, the coarsest reads them in parts. The status line says how many metrics
  are charted ("3 of 10 metrics", then ", read in 4 parts" when a group took more than one read),
  and each group's heading says the size that group is read in.
- **Each group has its bucket choice** (`HistoryGroupHead`, `common/HistoryGroupHead.jsx`: the
  `GroupHeading` and, at the row's right-hand end, a `SegmentedControl` named "Double buckets", the
  shared heading row of History's chart pages). Its options are `bucketOptions()`: Auto, then each
  of `HISTORY_RESOLUTIONS` by `BUCKET_SEGMENT_LABELS` ("1 min", "5 min", "1 hour", "1 day"), each
  with its words, "5-minute buckets", as its tooltip. A size finer than the finest the group's own
  rows allow is `unavailable` (`aria-disabled`, still a tab stop) with `TOO_MANY_BUCKETS` as its
  tooltip; Auto's tooltip says the size it takes now. `SegmentedControl` needed no change: it
  already offers an unavailable segment with its reason, as the time window's does, and its other
  users look and behave as they did. The heading's `detail` says the size read ("5-minute buckets"),
  and where the choice was too fine for the window, "5-minute buckets, as 1-minute buckets are too
  many here": the group reads at Auto and the switch keeps the choice. The toolbar has no Buckets
  control (check 193 keeps a toolbar free of a `<select>`; this is not one).
- **The choices are in the address** (`?bucket=Double:5m,String:1h`, `useBucketChoices()`): one
  entry for each group that is not Auto, the group named as its heading names it, the colon
  written as a colon (`withBucketColons()`). `parseBuckets()` and `bucketsText()` read and write
  them. Each change replaces the history entry, as a filter does. A link naming a group the device
  has none of keeps its entry, which another device's group of that name takes. An older link, one
  size for every chart (`?bucket=5m`), reads as that size for every group of the device and the
  address is rewritten to one entry for each, replacing the entry. Clear filters writes none. A
  closed group keeps its entry and its switch.
- **Each group is a read of its own** (`readPlan()`: `groups` of `{ key, names, text, bucket }`, one
  for each `metricGroups()` group of the metrics charted). A group counts its own row cap. Under
  Auto, a text group reads at `readableResolution()`: the finest whose buckets are each at least
  `TEXT_BUCKET_MIN_PX` (3px) across the chart and whose rows fit the cap, since one-minute buckets
  over a day run a strip's words together. A metric's kind is known before it is read, from its
  catalog datatype (`datatypeKind()`: String, Text and UUID are text, Boolean a flag, the rest
  numbers). The width is a chart box's, measured at each read; a change of width settles for
  300 ms and reads a text group again only when it changes its pick under Auto. Every other group
  reads at `pickResolution()` for its own metrics. A size chosen reads the group at it, every
  metric in one read, when it is as coarse as the group's `pickResolution()` or coarser: a text
  group may read finer than its readable Auto. A finer one would pass the cap, so the group reads
  at its own Auto and the plan's `refused` names the size. Each chart's summary names its own
  bucket.
- **Text and flags take the change read too** (`readPlan()`'s `changes`, whatever the buckets):
  `api.readTelemetryChanges()`, the RPC `telemetry_changes()` (`0254`), beside the bucket read, in
  parts of `HISTORY_CHANGE_SERIES` (50), on each group's buckets. A row that is every change is
  drawn from it (`changeSeries()`); `change_cap` (past `HISTORY_MAX_CHANGES`, 2,000),
  `reading_cap` (past `HISTORY_CHANGE_READINGS`, 20,000) and `retention` draw the bucket read,
  each with the buckets that held more than one value marked (`markBuckets()`). A bucket older
  than raw comes from the historian's state rollups (`0313`), with no count (`uncounted`). A bucket
  keeps only its last value, so without the change read a state held inside one would not be
  drawn ([#1370](https://github.com/Harri-Llewelyn/Aber/issues/1370)). The status line names the
  state charts' read (`stateReadLine()`): "…; text and flags show every change", else the first
  chart's fallback, "the last value in each 5-minute bucket, past the 2,000-change cap"
  (`readWords()`), and a chart reading otherwise says its own in its head (`note`). A metric with
  no change row, the catalog not knowing it, keeps the bucket read and the old wording. Export CSV
  does not follow it.
- **The metrics** are those the device's last birth declared and those its schemas model
  (`deviceMetrics()`); each one's valid range is its schemas' `minimum` and `maximum`
  (`validRanges()`), and its unit the catalog's. **Metrics** in the toolbar is a `FilterDropdown`
  over them (`?metric=`, `useUrlList`); nothing chosen charts every one. A name the device does not
  have is dropped from the address, so a device switched to keeps the names it shares.
- **Clear filters** counts and resets the window (off `DEFAULT_HISTORY_WINDOW`), the metrics and
  the buckets (one filter, whichever groups have a choice). The device is the page's subject, not a
  filter, and stays.
- **The charts are grouped by catalog datatype** (`metricGroups()`), each group named as the
  Metrics page names the type (`datatypeLabel()`) and in `GROUP_ORDER`: Double, Float, the
  integers, Boolean, String, Text, any other type by its code, then Other for a metric the catalog
  does not know. Each group is a `HistoryGroupHead` (a `GroupHeading` with its count, which opens and closes it, and its bucket choice), and
  `ExpandAllToggle` does every group from the start of the row above the charts (`groups-header`), as the Audit Trail has it over its sections. A closed
  group only unmounts its charts: the reads, the row cap and the Metrics filter are unchanged. Which
  are closed is kept in this browser (`CLOSED_GROUPS_KEY`, localStorage, by datatype code, read and
  written in try/catch), not in the address. The Metrics dropdown's options carry the same
  `group`, so its checklist draws them under the same headings.
- **The charts scroll inside the card**, as Overview's lanes do (`.card-fill-scroll.trail-timeline`,
  then `.trail-scroll`): the toolbar and the row above the charts stay, and a group's heading pins
  under the time axis while its charts are in view. A chart is its box's width, so a scrollbar
  narrows it (`TimeSeriesChart` resizes uPlot on its box), and never sideways.
- **One time axis is over the charts** (`common/ChartTimeline.jsx`: `ChartTimeline` is a
  `TimelineProvider` and a `ChartAxis` over the groups, in the scroller as `.history-groups`). The axis
  is `position: sticky; top: 0` on the base surface, as the Audit Trail's `.trail-axis` is, and the
  headings pin under it by `--chart-axis-height` (24px, 44px while the window reaches past now).
  Its track takes the plot area's two gutters, `PLOT_LEFT_PX` and `PLOT_RIGHT_PX`, through
  `--plot-left` and `--plot-right`, which `ChartTimeline` sets from the constants: a tick is above
  the same time in every plot area and strip. It is `aria-hidden`; each chart's summary names the
  window. `TimelineProvider` is the page's state and draws nothing, so a page whose lanes have an
  axis of their own can provide it alone.
  - **The ticks** are `timelineTicks()` (`utils/timelineAxis.js`): round local times from a ladder of
    steps (seconds, minutes and hours from local midnight, then days, Mondays, months, years). It
    takes the finest step whose ticks are as far apart as the longest label needs (`labelPx()`, 7px
    a glyph, plus `COMFORT_GAP_PX`) and `MIN_TICK_SPACE_PX`, and where no two labels, as drawn, are
    closer than `TICK_GAP_PX` (14px). A label at an end is held inside the axis. The axis measures
    its track with `useTrackWidth()` (a `ResizeObserver`), so a narrower one takes fewer ticks: Day
    at 360px is 00:00, 12:00, 00:00. A span with no step that fits takes the coarsest, thinned from
    the left.
  - **Now and the future** have a row of their own under the labels, only while the window reaches
    past now (`AxisNowRow`, `.axis-now-row`, which Overview and the Audit Trail draw too): the Now
    badge (`.trail-now`) at the start of the hatch and, when it is `FUTURE_WORDS_PX` wide beyond
    the badge, "No readings yet" once. The badge never covers a label.
  - **A chart under it** (`useChartTimeline()` is not null) draws no time labels: `axes[0]` is
    `size: 0`, with no tick marks and empty labels, and its `splits` read the page's ticks, so the
    gridlines are under every label, moved by `redraw()` when the ticks change and never by building
    the chart again. It keeps a thin Now line and the hatch (`.chart-future`, empty), is shorter by
    the room its own axis took (`TIMED_SAVED_PX`, 25px, with `TIMED_PAD_PX` above and below the
    plot), and has `cursor.y: false`, so its pointer is a vertical line. A chart outside a
    `ChartTimeline` draws its own axis, Now badge and words as before: the Metric, Cell and Area
    tabs. Its labels are `timelineTicks()` too (`ownTicks()`, asked at uPlot's width as it draws):
    uPlot centres every label on its tick, so the call is `centred` and a label that would run
    past the gutters beside the plot (`roomPx`, `PLOT_LEFT_PX` and `PLOT_RIGHT_PX`) is left out.
  - **One pointer** is `{ at, by }` in the provider, `by` being `plot`, `strip` or `axis`. A number
    chart publishes its uPlot cursor (`syncKey` still syncs one number chart to the next). A strip
    and the axis publish from `pointermove`; the number charts put their cursor there with
    `setCursor(…, true, false)`, which fires the head's hook and publishes nothing, so a cursor
    is never echoed. A strip derives its run, mark and alerts from `at` and draws `.chart-cursor`;
    the axis says `pointerWords()` in a `.trail-band-words` pill, except while a band is drawn.
- **Refresh** is `RefreshButton` with `HISTORY_REFRESH_EVERY` (Off, 30 s, 1 min, 5 min; no 10 s,
  since each read reads every chart again). The interval is the page's state, as Logs keeps it, so
  it outlasts a change of device. `usePolling` runs it only while the window reaches now
  (`holdsNow()`); for a window that has ended the interval half is off with the reason. A read in
  flight keeps the charts on screen, and only the newest read lands.
- **Export CSV** (`filter-bar-actions`, after Clear filters and before Refresh, as the Audit
  Trail places its own) opens `TelemetryExportModal` with what the page shows: the device, the
  metrics chosen and the window, resolved to ISO bounds as it opens. It is for an Administrator or
  a Shopfloor Manager, and for a window within `history.export_max_days`; every rule is in
  [History's Export](#historys-export).
- **Zoom** is the time control's `zoom` and a drag across any chart or the axis (`useChartBand`, shared with the Cell
  tab, over `useBandDrag` on each `.u-over`, state strip and `.chart-axis-track`, which are the window's width). The page holds the
  band and every chart shades it (`band`, `.chart-band` with the trail's look); the axis says its words once
  (`.trail-band-words`, `bandWords()`), where a chart outside a `ChartTimeline` says them itself; a release calls
  `setWin(bandWindow(start, end, axisMs), { replace: false })`, so Back undoes it, keeping the
  metrics and the buckets. uPlot's own selection stays off: one band covers the number charts and
  the state strips alike, and Escape, the 4px click and touch behave as on the Audit Trail.
- **Replay lanes are out of the Device tab's two lists**, the picker with no device chosen and the
  toolbar's switcher, until the Show replay lanes check is on, as on Overview: the same
  `FilterCheck` in the same words (`utils/replayLanes.js`, drawn by `ReplayLanesCheck`) and the
  same key, `?replay=1`. The Devices page has no such check: it lists the lanes on its Replay tab. The picker holds it in a Filters panel and the switcher in its own panel,
  and each offers it only while a lane exists (`isReplayLane()`: placed `shadow`, or a
  `shadow_of`). The device charted now stays in the switcher's list, and the switcher carries the
  check to the next device. A link to a lane's charts sets the check, once for each lane opened
  (`HistoryTab`'s `openedLane`), and the lane charts either way: unticking it later removes the
  other lanes from the lists and leaves this one.
- **The address** is `/history/device/<id>` with the window's keys, `metric`, `bucket` (the groups' choices, above) and `replay`;
  `/history` is the picker. `pickedAddress()` builds both, and the device drawer's View in History links to `deviceHistoryUrl()`
  (`routes.js`). Choosing a device adds a history entry.

**Overview is History's first tab and its default** (`tabs/HistoryOverview.jsx`): where readings
arrived over the window, a lane per device, before anything is charted. Its arithmetic is in
`utils/history.js` too, and `__tests__/historyOverview.test.jsx` holds each rule.

- **The layout is the Audit Trail's lane grid**, on its classes (`.trail-swimlanes`, `.trail-axis`,
  `.trail-section`, `.trail-lane`, `.trail-lane-label`, `.trail-track`): a label column of
  `--trail-label-width`, then a 28px track a row, under the trail's axis with its empty corner. A
  group is a section row, its `GroupHeading` in the label column (a cell's a step in, pinned one
  row below its area's) and, when closed, its merged strip in the track. The grid scrolls inside
  the card (`.card-fill-scroll.trail-timeline`, then `.trail-scroll`), so the axis and the headings
  pin and the row above the lanes stays. Overview's axis follows the Audit Trail's, not the Device
  tab's charts: the tracks run from the label column to the card's edge, and no longer span the
  charts' plot gutters (`PLOT_LEFT_PX`, `PLOT_RIGHT_PX`). Its ticks are `axisTicks()`:
  `timelineTicks()` at the axis track's width, measured by `useTrackWidth()`, so no two labels touch
  at any span or width, a calendar window's included. A label at an end is held inside the track
  (`TICK_SHIFT`). While the window reaches now, the Now badge has a row of its own under the labels
  (`AxisNowRow`), as on the Device tab and the Audit Trail. Overview's own rules (`.overview-*`) are
  only what it adds.
- **The read** is `api.readCoverage()`, the RPC `telemetry_coverage()` (`0245`): one row per device,
  its readings in each block as an array, and the stretch the historian's device rollups have
  counted. It reads every device in parts of `COVERAGE_MAX_DEVICES` (1,000), again on Refresh and
  its timer, and when a settled width changes the blocks. A window older than the 5-minute device
  rollup reaches comes back in hours (`block_width`); the strips are laid on the width that came back
  (`readWidth()`), and the status line names it.
- **The blocks** (`coverageBlock()`): `COVERAGE_SMALL_SELECTION` (40) devices or fewer take the
  finest of `COVERAGE_BLOCKS` at about one block per `COVERAGE_BLOCK_PX` (4px) of the strip. More
  take the device rollups' own widths only, 5 minutes up to 26 hours and 1 hour up to
  `COVERAGE_LARGE_MAX_HOURS` (a week), so nothing is summed on the historian. A longer window reads
  the devices the search matches when they are 40 or fewer, and otherwise says why
  (`TOO_LONG_FOR_MANY`). The status line names the block size.
- **The groups** (`overviewGroups()`) place devices as the Site Map does, from the same helpers
  (`inServiceDevices()`, `groupDevicesByCell()`, `areaWideInService()`, the location sources): each
  area in service with its cells and its Area-Wide devices, the cells in no area, then Site-Wide,
  Simulated, Replay lanes and Unassigned. Archived devices are left off, as on the Site Map.
  **Replay lanes** (`REPLAY_LANES_GROUP`) are the devices placed `shadow`, the Playback gateway's.
  The group is not an area or a cell, so the Site Map, the Areas page, the UNS topic and i3X never
  see one. Overview leaves it out until Filters' Show replay lanes is on (`?replay=1`, the Device
  tab's check too, offered only while a lane exists), and then reads and draws its lanes as any other. Each heading is a
  `GroupHeading` with "4 devices" as its `detail`; a closed group draws one strip of its devices'
  counts merged and renders none of its lanes. Which are open is kept in this browser
  (`OVERVIEW_GROUPS_KEY`, `{ key: open }`, in try/catch); on a first visit every group is open
  unless there are more than `OVERVIEW_OPEN_LANES_MAX` (200) lanes.
- **A lane's label** is its tick box, its status dot (`badge-dot` with `deviceDotStyle()`, and
  "Offline" in words, as the trail's deleted flag is), its name (`OverflowText` in a link to its
  charts) and its metric count as `.trail-lane-qualifier`. **Its track** holds its strip, runs of
  one shade (`coverageSteps()`, `coverageRuns()`), four steps of `--coverage-1` to `--coverage-4`
  against the strip's busiest block, each run one box, a block with none the track's own colour;
  and at its right-hand end "No readings since 15:00" (`readingsStopWords()`). The steps
  are one sequential blue ramp a theme, held by `themeContrast.test.js` to the ordered-ramp rule:
  lightness moves one way and the step nearest the card clears 2:1. The future is the trail's
  `.trail-shade-future`; a stretch the rollups have not counted yet (`uncountedStretches()`) is
  `.overview-uncounted`, cross-hatched, and the status line says "Coverage before 3 Oct is still
  being computed" (`uncountedWords()`).
- **The readout**: the block under the pointer, on a lane's track or a closed group's, in words
  (`blockReadoutWords()`): "10:05–10:10 · 412 readings", "No readings", "No readings yet" after
  now, or "Not counted yet". A step under 3:1 is why: the count never depends on the colour. It is
  the tooltip's bubble and arrow (`.tooltip-bubble`), portalled as the tooltip is, centred under the
  block and kept to its track (`placeReadout()`), above it only where the scroll area has no room
  below, as on the last lane: never over the strip it reads. A scroll closes it, and none is drawn
  while a box is drawn or held.
- **The selection box** is a drag across the tracks (`useBandDrag` over `.overview-swimlanes
  .trail-track`, whose band carries the press's and the pointer's `clientY`; the rows under that
  stretch are the box's devices). While it is drawn, the axis names it (`.trail-band-words`, held
  inside the track near either end, with `boxWords()`). Once released it stays, and
  `SelectionPopover` opens beside it, as on AMRC ACS's Datasets page: its words, **Chart** (the
  Device tab for one device at the box's window, and for several the Metric tab narrowed to them,
  `chartAddress()`), **Zoom** (the window as a new history entry) and **Clear**. It is portalled to
  `<body>` and fixed, as `ToolbarPopover` is, so the card cannot clip it, below the box's visible
  part or above it where the window has no room (`placeSelection()`), with the popovers' arrow
  (*Popover arrows*, `.overview-popover::before`). The popover itself takes focus as it opens, not
  its first action, whose tooltip would cover the box; Tab reaches the actions and stays inside it. Escape, Clear, a press outside, a scroll and a resize close it and clear the
  box, and focus goes back to the box's first lane. The tick boxes (`?device=`, telemetry keys) are
  the other way: the toolbar's **Chart** charts them at the control's window.
  **Export CSV** is in the popover, after Zoom, and in the toolbar beside Chart for the devices
  ticked ([History's Export](#historys-export)). `.groups-header` holds Collapse all, the status line and
  the key, on Overview and the Device tab alike.
- **The address** is `/history/overview` with the window's keys and `device`; bare `/history` opens
  Overview too (`historyPath()`, `overviewAddress()`), and `/history/device` is the picker.

**`common/TimeSeriesChart.jsx` is the one time-series chart**, on uPlot, which later tabs reuse.
It draws the bucket's average as the line and its minimum to maximum as a band. A carried bucket
is on a dashed line, never on the solid one, so a quiet stretch never reads as a measured one. A
state and a flag are not lines: each is one band of its runs (`common/StateBand.jsx`), a state's in
text and a flag's true and false.

- **The head** reads the bucket under the pointer, and otherwise the latest reading
  (`latestWords()`): the newest bucket a reading arrived in, never a carried one, with its `last`
  value and the bucket's start, since a bucket is not a reading's timestamp.
- **A number's key** (`common/NumberKey.jsx`) is under the chart, in the text key's place and style:
  `numberKey()`'s four entries for `numberFigures()`. The lowest and highest come from the buckets' own
  `min_double` and `max_double`, so they are the true extremes at any bucket size, with the bucket
  each was in (a bucket read before a carried one wins a tie, and a carried one says so). The mean and
  median are over time: each bucket counts once, carried buckets included and any at or after `now`
  left out, over the buckets' averages. Under report by exception a reading comes when a value moves,
  so a mean of the readings leans to where it moved, and this does not; it is at the bucket's
  resolution. Each carries the unit as the head does (`readingWords()`). Pointing at an entry hands
  its `mark` to the chart, which places it with the plot's own `valToPos()` in the `u-over` layer
  (`chart-point-mark`, `chart-level-mark`); the words carry every figure, so hover is an aid only.
  `chartSummary()` adds the mean and the median. Text and flags keep their own keys.
- **A state** is `stateRuns()`, clipped to the window and to now, drawn by `common/StateBand.jsx`:
  one band of its runs, edge to edge, on the window's own scale. It takes the runs and the window
  alone, so a lane of Overview can place it as a chart does. The runs meet with no gap; only a
  band's two ends are rounded (`chart-state-first`, `chart-state-last`), a break in the readings
  ending one band and starting the next, and the edge runs along its top and foot. Each value's
  colour comes from its text: `stateHue()` hashes it (djb2, then murmur3's finaliser, so names a character apart do
  not land a degree apart) to a hue, which the box carries as `--state-hue` through React's style,
  the CSSOM, so the CSP is unchanged. App.css draws it as `oklch()` of the theme's
  `--chart-state-l` and `--chart-state-c` and that hue, with a stronger edge. The same value is the
  same colour on every chart, device, refresh and session, and a value never seen before has one.
  At those tokens every hue is inside sRGB, the label clears 7.4:1 (dark) and 13:1 (light) on its
  box, and the edge 3:1 on the card; `themeContrast.test.js` walks all 360 hues. A hash is not a
  meaning: two values can land near each other (about one pair in twelve within 15°), and IDLE is
  not grey, so each run keeps its name where it fits and colour is never the only cue. Two
  neighbours within `NEAR_HUE_DEG` (40°) are not told apart side by side, which
  `themeContrast.test.js` measures in both themes, so the later run takes a hairline in its edge
  colour (`chart-state-divided`), never on a run under 4px, which it would fill. No other run has a
  divider. `colourLiterals.test.js` allows an `oklch()` of three tokens alone, which writes no colour. A carried stretch inside a run
  is hatched. Under the strip, `stateKey()` names the `STATE_KEY_MAX` (6) values with the most time
  and counts the rest as others. The head reads the run under the pointer (`runWords()`). A run
  under 36px has no name (`chart-state-thin`), and every run is at least 1px wide (`min-width`),
  over its neighbours when thinner, so a change of seconds over a day still shows.
- **A flag** is the same band with `flag`: its runs' `state` is `flagWord()`, "true" or "false", and
  App.css colours a run from two fixed tokens per theme (`--chart-true`, `--chart-false` and their
  edges), never the hash. True is a lit blue and false a dim amber, 2.0:1 apart in lightness in the
  dark theme and 1.6:1 in the light, 90° or more apart in hue; `themeContrast.test.js` holds the label
  at AA on each fill and each edge at 3:1 on the card. The runs name `true` and `false`, never a schema's
  words: nothing in the dashboard labels a Boolean's values (the schema builder's `permitted_values` is
  a vocabulary check, not a label). Its key (`StateBandKey` with `flag`) says each value's share and
  time (`durationWords()`), then `changeCount()`: the places one run gives way to another, exact for a
  change read, and `atLeast` for a bucket read, which shows each bucket's last value only. A spell
  shorter than a bucket is missed there, so the shares are over buckets too, and the help says so.
- **Every change** (`changeSeries()`): a text's or a flag's series laid on its changes' own times,
  with `runs`, `exact`, each value's real stretch. `starts` are the window's start when a value was
  carried in, each change, and where the last run stops, so a run starts when the value did, and its
  carried start is hatched. The head reads the run at the pointer's time
  (`runNear()`, which prefers a run thinner than 8px within 4px of it) to the second. A bucket
  series may carry `marked` (`markBuckets()`): a text's or a flag's bucket that held more than one
  value is dotted along the band's foot (`chart-state-mixed`), named in the key and read under the
  pointer (`markWords()`): "3 values in this bucket", or "more than one value" for a mark with no
  count.

| Prop | What it is |
| :--- | :--- |
| `metric`, `unit` | The title, "Spindle/LOAD (kW)", which names the figure and its chart. `unit` is the catalogue's code, `KILOWATT`; the chart says its symbol |
| `starts` | Each bucket's start in seconds: `bucketStarts(start, end, minutes)` |
| `series` | `chartSeries(rows, starts)`: `kind`, then `avg`, `min`, `max`, `carried`, `states` and `last`, one entry a bucket |
| `start`, `end` | The window in milliseconds. The time axis is exactly the window |
| `now` | The clock. Inside the window, a Now line and label, and a hatched "No readings yet" after it |
| `minutes` | The bucket's width: a state strip's runs, and the times the head says |
| `validRange` | `{ minimum, maximum }` from the schemas, or null: a dotted line labelled "valid range" |
| `summary` | `chartSummary()`: the metric, the window, the resolution, the latest reading and its bucket, the lowest and highest, the mean and median over time, a state's shares, the carried buckets and the valid range, for a screen reader |
| `syncKey` | Charts sharing it share the cursor, so every chart of a device shows the same moment |
| `band` | A drag's band, `{ lo, hi, mid, words }` (fractions of the window, and `bandWords()`), shaded over the plot or the strip, or null |
| `height` | The plot's height in pixels, 140 by default |
| `yRange` | A number chart's value scale, `[low, high]`, or null for uPlot's own: charts that compare share one (`sharedScale()`). Pass the same array while it is the same: a new one draws the chart again |
| `label`, `head` | `label` names the chart in place of the metric and unit. `head` is what the title line shows in place of that name, such as a status dot and a link: the figure keeps `label` as its name |
| `plugins` | uPlot plugins for a number chart, such as the alert bands, or none. A new array draws the chart again, so pass the same one while it is the same. A state or flag band is not drawn by uPlot: it shades the `bands` the alert plugins carry, in the DOM |
| `note` | Which read the chart shows, in the head, when the status line says another (`readWords()`), or null |
| `derived` | True for a derived metric: a `DerivedTag` beside the title, and "a derived metric" in the summary ([History's derived metrics](#historys-derived-metrics)) |

- **No sideways scrolling.** The chart is its container's width, and a `ResizeObserver` resizes it.
- **Colours and the font are the theme's tokens** (`chartPalette()`), read again when
  `<html data-theme>` changes, so a theme switch redraws it.
- **uPlot's own drag selection is off** (`cursor.drag` x and y false, `select` hidden): a chart
  never rescales itself, and the page's window is the only zoom. A drag zooms that window (`band`).
- **Under the Content-Security-Policy**, uPlot sets styles through the DOM (`element.style`), which
  `style-src` allows, and its stylesheet is imported through the bundle. The chart's first comment
  carries uPlot's MIT notice, because the build drops uPlot's own (NOTICE.md).
- A browser that cannot draw on a canvas gets the summary and a line saying the chart could not be
  drawn.

### History's Cell tab

**History's Cell tab compares one metric across the machines of a cell** (`tabs/HistoryCell.jsx`,
`/history/cell/<id>?metric=…`). Its arithmetic is `utils/history.js`, `__tests__/historyCell.test.js`
holds each rule and `historyCellPage.test.jsx` the page. It is the first tab built on the shared parts the Area and
Metric tabs reuse: `common/SmallMultiples.jsx`, `common/HourHeatmap.jsx`, `common/DeviceStatusDot.jsx`,
`common/AlertKey.jsx`, `hooks/useChartBand.js` and `useAlertBandsFor()`.

- **The cell** is picked from a table at `/history/cell` (`CellPicker`, searchable and sortable
  as the device picker is, its machines a chip each and past three "and N more" to the Devices page on
  the cell, `devicesInServiceInCellsUrl()`), by the toolbar's cell name (a `ToolbarPopover` of the others, keeping the window and the
  metric), or from the Cells drawer's **View in History** (`cellHistoryUrl()`, worded and drawn as the
  Devices drawer's). Its machines are its devices in service (`historyCells()`, from
  `groupDevicesByCell()` and `inServiceDevices()`, as the Site Map and Overview place them). An archived cell is listed, with a badge, so the
  action is never a dead end; it has no machine in service. The tab lists no device status: that is the Cells page.
- **The metric** is one of those the machines report (`cellMetrics()`: the last birth's and the schemas', as
  `deviceMetrics()`), with how many report it. `?metric=` holds it; with none, the tab opens on the metric
  most machines report (`defaultCellMetric()`), and an address naming one the cell does not report is tidied
  away. A machine that does not report it is named in words (`silentWords()`), never given an empty chart.
- **One read, at the finest resolution the row cap allows.** `pickResolution()`, as the Device tab has it, with the
  reporting machines as the series: the finest of `HISTORY_RESOLUTIONS` whose buckets times machines fit
  `HISTORY_MAX_ROWS`, the status line saying which (`multiplesWords()`, "20 machines, in 5-minute buckets"). One
  `telemetry_carried()` call carries every machine; only past the cap at the coarsest resolution does it read in
  parts of `perRead` machines, and says so. A text or flag metric takes `telemetry_changes()` too, in parts of
  `HISTORY_CHANGE_SERIES`, and draws every change per machine as the Device tab does.
- **`SmallMultiples` draws one chart a member on one scale.** `sharedScale()` is the lowest minimum to the highest
  maximum across every number series, padded by 8%, and is each chart's `yRange`; the line above the charts says it
  in words. A text or flag band has no scale. The time axis, the cursor (`syncKey`) and the zoom band are shared, as on the Device
  tab: `useChartBand()` holds the drag, which both tabs use. A member's title line is its status dot
  (`DeviceStatusDot`, as the Site Map draws it, with "Offline" in words), its name as an `OverflowText` link to its
  charts on the Device tab, and the alert shading from one `alert_occurrences()` read for every machine
  (`useAlertBandsFor()`, applied apart from the series, so the alerts arriving does not draw a chart again).
  A member is `{ key, name, device?, to?, series?, starts?, validRange?, read?, plugins?, absent? }`; one without `series`
  says `absent`.
- **The heatmap is `HourHeatmap`, a plain HTML grid** (no second library): a row a machine, 24 columns `00` to `23`
  that share the width after a column of names, so nothing scrolls sideways. A cell is coloured by `heatStep()`: the
  Overview's four shades (`--coverage-1` to `--coverage-4`, `.heatmap-step-N`, held by `themeContrast.test.js` and
  drift check 308), in equal widths between the lowest and the highest mean across every machine, so one scale holds
  them all. Never colour alone: the key names each shade's values in words (`heatBands()`, "20 to 40.75 kW") and an
  hour with no value, a cell is read in words under the grid on the pointer and on keyboard focus (`heatCellWords()`,
  "Lathe 3 · 14:00–15:00 · 54 kW, the mean of 7 days"), and its `aria-label` says the same. It is an ARIA grid with one
  cell in the tab order; the arrow keys, Home and End (with Ctrl, the first or last row) move between cells. A machine
  that does not report the metric is a row of words.
- **The hours are in the browser's time zone** (`browserTimeZone()`, `Intl`; UTC where it cannot say), read by
  `api.readHourOfDay()`, the RPC `telemetry_hour_of_day()` (`0265`), which folds `telemetry_carried()` at one hour into
  machines times 24 rows where the read is made. So a cell of 20 over a Month brings 480 rows to the browser, not 14,400.
  It refuses more than `HOUR_OF_DAY_MAX_ROWS` (50,000) hours times machines, as `telemetry_carried()` does, so the page checks first
  (`hourOfDayPlan()`) and says the longest window those machines allow in words, "for 20 machines it covers at most
  104 days", while the charts go on. A text or flag metric has no mean: the heatmap says it needs a number and reads nothing.
  The charts and the heatmap are two reads that refresh together and fail apart.
- **The address** is `/history/cell/<id>` with the window's keys and `metric` (`cellAddress()`); `/history/cell` is the picker.

### History's Metric tab

**History's Metric tab compares one metric across every device that reports it**
(`tabs/HistoryMetric.jsx`, `/history/metric/<name>?area=&cell=&devices=&page=`). Where the Cell tab
groups by place, this groups by metric: "how do the bearing temperatures of all our lathes compare?",
where the lathes sit in several areas. Its arithmetic is `utils/history.js` and `utils/historyReads.js`;
`__tests__/historyMetricArea.test.js` holds each rule and `historyMetricPage.test.jsx` the page.

- **The metric** is picked from a table at `/history/metric` (`MetricChooser` in `HistoryTab.jsx`: the
  metric, its unit and how many devices report it, searchable and sortable as the other pickers are), or by
  the toolbar's metric name (a `ToolbarPopover`, keeping the window and the filters), from **Chart** in
  Overview's selection box, or from any Metrics drawer's **View in History** (`metricHistoryUrl()`, ungated like
  the other drawers'). The metrics offered are those some device in service reports (`historyMetrics()`:
  `cellMetrics()` over every device, a last birth's or a schema's), with the catalog's unit and kind where it
  has them. A metric the catalog does not know is offered all the same, with no unit: it is reported, and the
  Cell tab charts it. A derived metric is offered where some device's schemas name it (`deviceMetrics()`
  with the catalog), with its *derived* tag. A name is one line, cut and sliding, its tag whole beside
  it, as every table's name is ([Table and Row Conventions](#table-and-row-conventions)).
- **The name is one path segment**, `encodeURIComponent()`, so `Spindle/LOAD` is `Spindle%2FLOAD`
  (`metricHistoryPath()`, `metricNameFrom()`). An address naming a metric no device reports says so and links
  the picker.
- **The devices** are those in service that report the metric (`metricDevices()`), narrowed by the Filters
  panel's Area, Cell (listed under their areas) and Device lists, which offer only what reports the metric.
  `area` and `cell` are ids and `devices` telemetry keys, comma-separated, as Overview's `device` is. A
  device in no cell and no area is in none of an Area or Cell filter's choices, so any choice leaves it out.
  A value the metric does not offer is tidied away. A new set of devices starts at the first page.
- **One read at the finest resolution the row cap allows**, as the Cell tab has it, with the devices as the
  series (`metricPages()`, `pickResolution()`), the status line saying which ("12 devices, in 5-minute
  buckets"); more devices than one read carries are read in parts (`readDeviceSeries()`). A text or flag metric
  takes `telemetry_changes()` too and draws every change per device, as the Cell tab does. Each chart's title
  line is the device's status dot, its name as a link to its charts on the Device tab, "Offline" in words, and
  where it sits (`place`, "Turning · Hall B", an `OverflowText`).
- **It pages** (`page` in the address), `METRIC_PAGE_SIZE` (12) devices a page, past the number the row cap
  can carry at the coarsest resolution, a day (`pickResolution()` giving `perRead` fewer than the devices:
  13 for a Year of day buckets), and past `METRIC_DRAW_MAX` (200) devices where the cap would carry them all,
  since a page of hundreds of canvases does not draw. Each page is read apart at the finest resolution its own
  devices fit, and has its own scale ("One scale for every device on this page", `SmallMultiples`' `scope`).
  The status line says so in words (`pagingWords()`) and a pager, Previous and Next with "Page 2 of 5", sits
  after the scroller as `ListFoot` does. A page past the last is the last. A page of 12 is one read for any
  window up to 416 days.
- **The alert shading, the zoom, Refresh and the refresh timer** are the Cell tab's: `useAlertBandsFor()`
  over the devices on the page, `useChartBand()`, and one read made again on a change of metric, filters, page
  or window.

**Chart in Overview's selection box** opens the Device tab for one device, as it did, and for several the Metric tab
narrowed to them (`devices`), on the metric most of them report (`chartAddress()`, `defaultCellMetric()`), at the
window the box or the time control holds; with none in common, the picker narrowed to their metrics.

### History's Area tab

**History's Area tab compares one metric across the cells of an area**
(`tabs/HistoryArea.jsx`, `/history/area/<id>?metric=&agg=mean|total`): the Cell tab one level up, a chart
for each cell where the Cell tab has one for each machine. `__tests__/historyMetricArea.test.js` holds the
arithmetic and `historyAreaPage.test.jsx` the page.

- **The area** is picked from a table at `/history/area` (`AreaPicker`: its cells and machines, searchable
  and sortable, a chip each; past three, the cells' "and N more" opens the area's drawer on the Areas page,
  which lists them, and the machines' the Devices page on those cells), by the toolbar's area name, or from the Areas drawer's **View in History** (`areaHistoryUrl()`,
  worded and drawn as the Cells and Devices drawers'; drift check 326 holds the four alike). Its cells are the
  cells in it in service (`historyAreas()`), archived ones left out. A device that is Area-Wide in it belongs
  to no cell, so is in no chart, and the status line says how many.
- **Each cell's chart is its mean or its total of the metric in every bucket**, which one control picks for
  the tab (`SegmentedControl`, `agg` in the address, the mean by default). One `telemetry_carried_by_group()`
  call (`0276`, `api.readCarriedByGroup()`) returns both for every cell, so the control draws the other without
  a read.
  - **The mean** is of the machines of the cell that have a value in the bucket, carried or measured.
  - **A total is drawn only for a bucket in which every machine of the cell has a value**, since a partial
    sum reads as a real one (`groupSeries()`). Where it was withheld the chart has no point, its head says so in
    words ("total of 3 machines, withheld from 10:05 to 10:35, where a machine had no value"
    (`withheldWords()`)), the pointer reads "total withheld, a machine had no value" there (`series.withheld`)
    and a cell with none at all says it has no total. A machine counts toward its cell when it reports the metric
    (`deviceMetrics()`): one that does not is left out of the cell's figure, and the cell's count says how many
    there are.
- **The browser does not fold.** A telemetry_carried() read is held to the row cap with every machine a series,
  which would draw an area of 20 machines at 1-hour buckets for a Day and a Week and 1-day buckets for a Month.
  The function is held to the cells times buckets it returns and the machines times buckets it reads
  (`pickGroupResolution()`, `HISTORY_GROUP_READ_ROWS`, 50,000, mirror check 88), so it is 5 minutes, 1 hour and
  1 hour. `supabase/README.md`, *History folds one metric across the devices of each group (0276)*, has the
  numbers. A window too long for it even at a day says so, and reads nothing.
- **Each chart is a cell**: its title links to that cell on the Cell tab at the same window and metric
  (`SmallMultiples`' `to` and `linkTitle`), with its machine count after it. A cell whose machines report
  nothing of the metric says so in words. The charts share one value scale, said in words ("One scale for every
  cell"), the time axis, the pointer and the zoom band. A chart's alert shading is the periods an alert on any
  machine of the cell was firing, one `alert_occurrences()` read for every machine.
- **The heatmap has a row for each cell** (`HourHeatmap`, its `noun` "Cell"): the cell's mean at each hour of
  the day across the window's days, in the browser's time zone. `telemetry_hour_of_day()` is read for every
  machine, as the Cell tab reads it, and each cell's hour is the mean of its machines' that have a value
  (`cellHourGrid()`, the hour's `machines` said in its words: "the mean of 7 days, across 5 machines"). It stays the
  mean when the total is chosen. Its window is limited as the Cell tab's is, by `hourOfDayPlan()`, for the area's
  machines.
- **A text or flag metric** has no mean or total: the tab says a mean or a total needs a number, offers each
  cell's own tab, and reads nothing.
- **The address** is `/history/area/<id>` with the window's keys, `metric` and, for the total, `agg=total`
  (`areaAddress()`); `/history/area` is the picker.

### History's Export

Export downloads the readings a view shows, as a CSV, from five places. One dialog
(`modals/TelemetryExportModal.jsx`) and one database call (`export_telemetry()`, `0279`;
[supabase/README.md](../supabase/README.md#an-export-of-readings-is-checked-bounded-and-recorded-0279))
serve them all, so there is one set of rules.

- **The Device tab:** this device, the metrics chosen and the window. **Overview:** the devices
  picked and every metric they report, over the box's window from the popover's **Export CSV**, or
  over the time control's window from the toolbar's, which is on for any devices ticked: the box is a
  shortcut, never the only way. **The Cell tab:** the machines that report the metric, the metric
  and the window. **The Area tab:** the machines behind the charts, every machine of the area's cells
  that reports the metric, and the metric and the window. A cell's chart is a mean or a total of its
  machines, a fold and not a reading, so the file holds none of those, and the dialog says so
  (`areaExportNote()`, which also counts the Area-Wide devices, in no cell and so in no chart). A
  text or flag metric has no cell figure to draw, so the tab greys its Export and names the Cell tab.
  **The Metric tab:** every device the tab lists under its filters, all pages and not only the one
  shown (`allKeys`, not the page's `keys`), the metric and the window; where the tab pages, the
  dialog says the file holds them all (`metricExportNote()`). Each opens the dialog with `devices`
  (`[{ id, name }]`, the Sparkplug ids readings are keyed by), `metricNames`, the window as ISO bounds
  fixed as it opens, and `windowWords`. The Area and Metric tabs add `scope`, their subject in words
  for the dialog's first line ("Boardroom · 14 machines in 3 cells · Spindle/LOAD · Last 24 hours",
  `areaExportScope()`, `metricExportScope()`), and `note`. Every entry point sits in the toolbar's
  `filter-bar-actions`, after Clear filters and before Refresh, and holds the role gate (mirror
  check 97).
- **The dialog picks the resolution, and raw is the default.** A bucket average is never
  substituted silently: the dialog labels each resolution with its horizon (`telemetry_horizons`),
  warns, with the finest that covers it, when the window starts before the one chosen, and the
  file's first line names the resolution (`provenanceRow()`). The call takes `raw` or one rollup and
  the database reads that one alone.
- **Only an Administrator or a Shopfloor Manager exports** (`TELEMETRY_EXPORT_ROLES`,
  `mayExportReadings()`, held to `export_telemetry()` by mirror check 90). Anyone else sees the
  button greyed, with "Requires Administrator or Shopfloor Manager" (`EXPORT_DENIED_TITLE`), and the
  charts stay. The Operator holds `telemetry:read` and so reads whatever a chart reads: this
  bounds the export, not access to the readings. The role comes from `userRole`, which `HistoryTab`
  passes to each tab; the old gate on `telemetry:read` is gone. The Overview's popover buttons
  keep their Tab stop (`aria-disabled`), as Chart does, so the reason reaches a keyboard.
- **The longest window is a setting, 14 days** (`history.export_max_days`, History on Settings),
  read with `useSetting()` and held to the database's reading by `exportMaxDays()` (mirror check 91).
  Each entry point says so **before** the dialog: the button is greyed with `exportWindowProblem()`
  as its tooltip, the database's own sentence ("An export can cover at most 14 days, set on
  Settings › History. This window is 20 days."), and Overview's box adds "over the 14-day export
  limit" to its words as it is drawn, for a role that may export. The dialog says it again as its
  `problem` from the start and holds its confirm: the person cannot change the window here, so no
  press of theirs could say more. A window of exactly the limit is allowed.
  More than 1,000 devices or 500 metrics, which the database refuses too, is said the same way
  (`exportSizeProblem()`).
- **One call, `api.exportTelemetry()`, returns the rows.** The database refuses, bounds, reads and
  records, so the dialog pages nothing: it writes one CSV of `time, device, metric, value, unit`, a
  row to a reading, the device by the name the dashboard shows. The file's comment rows come first:
  the resolution, then where it stops short (`noticeRows()`: raw begins later than the window, or
  the rows end at the 50,000-row cap, `TELEMETRY_EXPORT_MAX_ROWS`, mirror check 92). A refusal the
  database makes anyway is shown in the dialog's error slot as it came, and the dialog stays open.
- **The toast links to the Audit Trail row** (`auditEventUrl(audit_id)`, `/audit-trail?event=…`),
  and is a warning when the file stops at the cap. An export with no rows writes no file, no row and
  no toast, and says why in the dialog. The row is in the **Readings** lane (`READINGS`, `telemetry`),
  its action **Readings exported** (`TELEMETRY_EXPORTED`), a Read. The drawer names its devices and
  shows its window in local time, as a service-logs read's is. Where a derived metric was exported it
  names each as `name = definition`.
- **A derived metric is exported like any other, per bucket.** Every entry point names the metrics it
  chose, derived ones among them, and hands the dialog the catalog (`catalog`), which says which are
  derived (`splitDerived()`). `export_telemetry()` reads them through `derived_series()` and names
  them in the document's `derived`. The dialog says what the file will hold: a value at 1 minute where
  Raw is chosen, and for each bucket otherwise (`derivedNote()`). The file gets one `# DERIVED:` comment
  row for each (`derivedRows()`), which gives its definition in the words the Derived tab uses and says
  what a row is. A time in state is a fraction from 0 to 1 in the file, with the unit `% of the time`
  History draws it in, and its comment row says so. A Raw export of derived metrics alone holds no raw
  reading, so its first line, its name and the dialog's warnings follow the 1-minute buckets it holds
  (`fileResolutionKey()`). The columns stay the five.
- **Settings gains a History tab** (`SETTINGS_TABS`), with the one setting.
- `telemetryExport.test.js`, `telemetryExportModal.test.jsx`, `historyPage.test.jsx`,
  `historyOverview.test.jsx`, `historyCellPage.test.jsx`, `historyExportAreaMetric.test.jsx` and
  `auditTrailReadingsExported.test.jsx` hold the gate, the words over the limit, the five entry points,
  the toast's link, raw by default and the CSV's columns.

### History's derived metrics

A derived metric ([#324](https://github.com/Harri-Llewelyn/Aber/issues/324)) is a catalogue row with a
definition, computed where it is read. History offers it, draws it and tags it; the Devices drawer shows
its current value; Export saves its values. The database's rules are in
[supabase/README.md](../supabase/README.md#history-draws-a-derived-metric-from-the-minutes-0282).

- **A device has the derived metrics its schemas name.** `derivedMetricsOfDevice()` is the rule: several
  schemas' together, and a replay lane its original's (`derived_schema_ids`, which `api.js` gives each device
  with `derivedSchemaIds()`). `deviceMetrics(device, schemas, catalog)` adds them to what a device declared
  and its schemas model. So the Device tab's charts and Metrics filter, the Cell and Area tabs' metric lists,
  and the Metric tab's picker and its devices all follow it. Without the catalog it lists measured metrics
  only. Overview reads it with the catalog, so its box exports the derived metrics its devices have. The
  database and the AAS exporter answer the same (mirror check 173, `device-derived-metrics.json`).
- **A read is split by the catalogue** (`splitDerived()`): a measured name goes to
  `api.readCarriedTelemetry()`, a derived one to `api.readDerivedSeries()`, which returns the same
  columns, so `chartSeries()` draws both. A derived series draws its value as the line and has no band
  of its own: a rate and a share have the one value, and a sum's band is its lowest to highest minute.
- **A window can be too long for a derived metric.** It is read from the minutes at every bucket width,
  so what it costs is the window and the devices, not the bucket: the database refuses more than
  `DERIVED_MAX_MINUTES` minutes of input (mirror check 95). `derivedReadProblem()` says so before the
  read, in the chart (Device tab) or as the tab's problem (Cell, Metric and Area), and the measured
  charts are unaffected. The row cap is the page's own (`DERIVED_MAX_ROWS`, the same 5,000).
- **The Area tab folds in the browser.** It asks `derived_series()` for every machine at the finest
  resolution where machines times buckets fit one read (`pickGroupResolution()` with
  `readRows: DERIVED_MAX_ROWS`), then `foldByGroup()` makes the rows `telemetry_carried_by_group()`
  makes, so `groupSeries()` draws both and a cell's total is withheld wherever a machine has no value.
  A measured metric folds in the database and gets a finer bucket for the same area.
- **A time in state is shown as a percentage, and is a fraction as data.** Its unit in a chart, a
  picker and a drawer is `SHARE_UNIT` (`unitOf()` gives it, from the definition), which `readingWords()`
  says with `percentWords()`: one decimal at most and a trailing zero dropped, "42%" and "42.5%". So a
  chart's value axis ticks, its hover and latest readings, its summary, the Area tab's cell means and
  the Devices drawer's value all say it, and the chart is titled "(% of the time)". The data, the API,
  an alert's `values` and a threshold in YAML are the fraction (`below: 0.9` is 90%); the Automations
  editor says so in the metric's completion and hover (`SHARE_FRACTION_NOTE`), and the derived drawer's
  Units says the percentage. An alert says it in the database's own words, `automation_value_words()`.
- **The tag is one component, `common/DerivedTag.jsx`**, the Derived tab's own badge. It is on a chart's
  title (`TimeSeriesChart`'s `derived`), beside the name in each metric list and picker
  (`FilterChecklist`'s option `tag`), in the Cell, Metric and Area toolbars, in a line above their
  charts (`SmallMultiples`'s `derived`) and in the Devices drawer. The word is the tag, never a colour.
- **The hour-of-day grids say they do not apply.** They read measured readings; a derived metric is
  computed over a stretch of time and has no mean at an hour.
- **Export saves a derived metric's values.** Every place that offers Export passes the names chosen,
  derived ones included, and the catalog to `TelemetryExportModal`. *History's Export* has the rest.
- **The Devices drawer lists a device's derived metrics** (`common/DeviceDerivedValues.jsx`): each a
  `RecordChip` that opens it on the Metrics page's Derived tab, with its current value, with its unit, its tag and its window in words (`currentWords()`), from one
  `api.readDerivedCurrent()` when the drawer opens on the device. A device with no value says so, a
  failed read says that, and a device none apply to has no line. The windows are `derivedWindowMinutes()`,
  held to `derived_window_minutes()` by mirror check 94.
- **The derived drawer's Applies To lists the devices in service whose schemas name the metric**, by the
  Metric tab's own function (`metricDevices()`): a chip each that opens the device, in name order
  (`appliesToDevices()`) and with no cap, as the Schemas drawer's Devices field lists them. The field's
  help says the rule once (`APPLIES_TO_RULE`). With none, the field says why: no schema names the metric, or
  none in service is bound to one that does (`appliesToNone()`).
- **Its Schemas field lists the versions that name it** (`schemasNaming()`), as a measured metric's lists
  the versions that model it: a `RecordChip` each with its version, newest first, that opens it on the
  Schemas page. Past six, "and N more" links to the Schemas page on its Metric filter with every status
  listed (`schemasUsingMetricUrl()`), the versions the field counts. With none it says "No schema names it yet", with a link to the Schemas
  page: until one does, no device has the metric.
- `derivedMetricReads.test.js`, `historyDerivedMetric.test.jsx`, `devicesDerivedValues.test.jsx`,
  `derivedMetrics.test.jsx` and `metricAppliesToChips.test.jsx` hold the rule, the reads, the tag, the
  fold, the Export rule, the drawer's line and Applies To.

### History's Alerts tab

**History's Alerts tab lists the alert occurrences that fired over the window** (`tabs/HistoryAlerts.jsx`,
`/history/alerts`), from every writer, as the viewer may read them. Its arithmetic is
`utils/alertHistory.js`, and `__tests__/alertHistory.test.js` and `historyAlerts.test.jsx` hold it.

- **The read** is `api.readAlertOccurrences()`, the RPC `alert_occurrences()` (`0243`): the
  occurrences that overlap the window, not only those that started in it, newest first, at most
  `ALERT_HISTORY_LIMIT` (1,000). It asks for one more, and the status line says when more fired.
  Each row is `{ occurrence, ended_at, replaced }`, which `occurrenceRow()` flattens: the whole
  `platform_alerts` row, when it ended, and whether a later occurrence of the same alert replaced
  it. `firing` is a firing occurrence nothing replaced. `overlapsWindow()` states the overlap rule
  in the browser, for the tests and the shading.
- **The window** is the page's: the same `TimeWindowControl`, ranges, spans, zoom and fallback as
  the Device tab, read by `HistoryTab` and passed in. The refresh timer is the page's too.
- **The toolbar**: the search first (the alert's name, summary, subject, acknowledger and note, in
  the browser), the window, then **Asset**, a `FilterDropdown` of every device and gateway by
  name, valued by Sparkplug id (`assetOptions()`, `?asset=`), which goes into the read. Clear
  filters resets the window and the assets. Area and cell filters are not built.
- **The address** is `alertsAddress(win, { assets })`: `/history/alerts` with the window's keys and
  `asset`, and `search` and `sort` as the toolbar and the table write them.
- **The columns**, each sortable (`ALERT_SORT`) and newest first until one is chosen: Alert (name
  and summary, `AlertCell`), Severity (a badge with its word), Subject (`alertSubject()`: a device
  or gateway linked through `onSelectDevice` and `onSelectGateway`, as the alert counter's row is;
  Platform-wide or Machine identity in words, linked where `alertPage()` names a page), Started,
  Ended (`EndedCell`: Firing, or "(fired again)" with why for a replaced one), Duration
  (`lengthText()`, "so far" while firing) and Acknowledged (who, the reason, when and the note). A
  mark about the occurrence itself goes in `AlertCell`, after the name. `SuppressedMark` is one:
  the alert counter's crossed bell and "Suppressed", where the row's `suppression_window_id`
  (`0240`) names the window that first covered it. That stamp says neither whether a window covers
  it now nor until when, so the mark has no "until".
- **The acknowledger is named by display name, with their email as its tooltip** (`PersonName` with
  `emailOnHover`), here and in the alert counter, the drawer's banner and the drawer's Suppression
  windows. With no display name it is the email alone, and with neither "someone"
  (`personShown()` in `utils/displayName.js`, `acknowledgerName()` for the text a sort and a search
  read). The names are read once for the whole list through `useDisplayNames()`, and
  `display_names_for()` answers for an alert, or a window, the reader may read (`0290`), so every
  role that reads the alert reads its acknowledger's name.
- **The empty states** say which: nothing fired, nothing on the assets chosen, nothing matches the
  search, or, for a role that is not an Administrator, nothing the viewer may see, since a machine
  identity's alerts reach an Administrator alone. `retentionWords()` adds that alerts are kept for
  `alerts.retention_days` (`useSetting`, falling back to `ALERT_RETENTION_DAYS`, 90) when the window
  starts before that.

**The Device tab shades the periods an alert on the device was firing** (`hooks/useAlertBands.js`,
`common/alertBands.js`). With each read the charts make, the hook reads the device's alerts over
the same window and builds `alertBands()`: each occurrence clipped to the window, a still-firing
one running to the read's moment, where the lines stop. `alertBandsPlugin()` passes them to every
chart through `plugins`, and carries the bands it shades (`bands`, read by `bandsOf()`).

- **Inside the plot area only**, from `bbox`, so a band lines up with the text strips' gutters.
  Under the series, a translucent fill of `--danger`. Over them, a solid `--danger` edge where the
  occurrence's own start or end falls inside the window, and its name in `--danger-text` inside the
  band's foot where it fits. Several alerts each draw their own, so an overlap is deeper.
- **Never colour alone**: the edges and names, a readout and a key. While the pointer is on a
  chart (not on the charts its cursor is synced to), `.chart-alert-readout` at the plot's foot
  names each alert firing at that moment (`bandText()`). The row above the charts keys the shading
  in words with a link to the Alerts tab for the device and window (`AlertKey`).
- **A failed read shades nothing.** The charts go on, and the read's thunk lets a stub without the
  method read as no alerts.
- **A state or flag band shades the same bands in the DOM** (`StateBand`'s `alerts`, which
  `TimeSeriesChart` takes from its plugins with `bandsOf()`), so a plot and a band read one
  `alertBands()` and cannot disagree about a span, its edges or its name. `bandBox()` places each as
  percentages of the window. `.chart-alerts` is a layer over the runs and the dotted marks, translucent
  at `ALERT_FILL_ALPHA` (12%, as the plot's fill), with the solid `--danger` edge where the occurrence
  starts or ends inside the window (`chart-alert-starts`, `chart-alert-ends`). It takes no pointer, so
  the runs' readout, a drag across the band and the hatching work as before. A run's name sits in the
  middle of the band, so the alert's name takes a row of its own under it, `--danger-text` on the
  fill (`themeContrast.test.js`), where its band is 48px wide (`NAMED_PX`, as on the plot). A band
  with alerts is that row taller (`chart-box-states-alerted`, 50px against 34px); one without is not.
  The head names each alert firing under the pointer after the run, "Alert: …" with `bandText()`, as
  the plot's readout does; the readout itself cannot sit in a band, whose box clips.

---

## Automations and its editor

**The Automations page writes each automation as YAML and keeps it as rows**
(`tabs/AutomationsTab.jsx`, `tabs/AutomationDrawer.jsx`, `modals/AutomationEditorModal.jsx`,
`/automations`). The rows are the record, so the YAML is never stored: the page renders it from
`automations_document()` and parses it back into one `apply_automations()` call (`0255`-`0257`). The
format is `docs/automations.md`'s, and the page's help is `help/pages/automations.md`.

- **The routes** ([Routing](#routing)): `/automations` is the list, `/automations/<id>` the list with one
  automation's drawer open (#1727), `?edit=1` its Edit YAML and `?firings=1` its Recent Firings, each a
  dialog, `/automations/new` the list with Edit YAML open on an example, and `/automations?entity=<uuid>`
  the list of those that apply to one device. Opening or closing a drawer keeps the list's `search`,
  `entity` and `sort`, and a dialog closes to the drawer it was opened from. An id no automation has opens
  the list with a notice. An automation whose id is `new` or `built-in` opens with `?open=1`, which
  `automationUrl()` writes. `/automations?trigger=<trigger id>` is an alert's link: the fingerprint names a
  trigger and not an automation, so the page finds the owner (`api.automationOfTrigger()`) and replaces
  the address with its drawer and its name in the search. **Clear filters** gives the whole list back, and
  closing the drawer leaves the search.
- **Who may write.** The page is ungated, since every role reads the tables. An Administrator or a
  Shopfloor Manager writes (`AUTOMATION_WRITE_ROLES`, mirror check 85 holds it to the three
  writers), and for anyone else each write control is greyed with that sentence in its tooltip (the
  drawer's Disable and **Delete Automation**, Edit YAML's **Save** and **Try Against History**), Edit
  YAML's editor is read-only, and the list's switch is disabled. The page waits for the role (`App.jsx`),
  as Settings does.
- **The list** is `api.readAutomations()`: the document (alias, triggers, devices' names), each
  automation's row and trigger ids, the alerts firing now (`platform_alerts_active`) and the newest
  `AUTOMATION_ALERT_LIMIT` occurrences, from which each automation's last firing comes. A trigger's
  alerts are found by the fingerprint's trigger id (`automation_alert_fingerprint()`, mirror check
  87). Search is `search`, in the browser; the sort is `sort`. A row's switch calls
  `set_automation_enabled()` and ends with a toast that links to the automation. The toolbar is
  search, then **Upload**, **Export** and **New Automation** last. **Export** writes the rows ticked,
  or every automation when none is. A row opens the automation's drawer, as a row of every list with a
  drawer does (a press anywhere on it but its box and its switch, or Enter), and a second press closes
  it; its name is no link. Its firing count, a badge, sits on a `.badge-line`, so the row is one height.
- **The drawer** (`AutomationDrawer`) reads as a built-in rule's does: the automation's id and
  description, **Watches** (each trigger in words), **Enabled**, **Applies To** (the devices its triggers
  name, as chips, or Site-wide when one names none) and **Last Fired**, then **Firing now**
  (`common/FiringNow.jsx`), one row an alert with its severity, device, metric and start, its state and
  Acknowledge or Withdraw (`AlertActs`). Its actions are **Edit YAML**, **Recent Firings**, Disable or Enable (at once, with a toast that
  links to it), **Export** (this one alone), **View in Audit Trail** (its history by its row's uuid, for
  a reader of the trail) and **Delete Automation**, which asks for the name and ends on the list.
- **Edit YAML** is `AutomationEditorModal`, a `wide` dialog as the Derived tab's editor is: the YAML in the
  editor, rendered from `automations_document([key])` as it opens, the note on comments and the schema
  line. Its footer is Cancel, **Try Against History** and **Save**. **Save** opens
  `ApplyAutomationsModal` over it, which parses the text, calls `apply_automations(doc, true)` and lists each
  automation as new, changed, unchanged or refused with every reason and its line. Its confirm repeats
  the act and the count (**Save 1 Automation**, **Apply 3 Automations**) and applies the same document with
  `false`, all or nothing. An upload is the same dialog with the file as its first step, in a drop zone,
  and never deletes. The dialog toasts the success itself, because it makes the call. Pressed before an
  edit, Save says **Nothing has changed.** (`useFormCheck`). Once saved, Edit YAML closes to the drawer,
  read again, or to the drawer of an automation saved under another id. **New Automation** opens the same
  dialog on the example, which a save leaves for the new automation's drawer.
- **Closing on an edit nobody saved asks first** (`hooks/useUnsavedEdits.js`): Cancel, the header's close
  and Escape open **Discard Changes** over the editor (`modals/DiscardChangesModal.jsx`), whose Cancel goes
  back to the edits as they were. While an edit is unsaved, a reload or a closed tab asks the browser's own
  question (`beforeunload`). The Derived tab's editor asks the same, of what was typed into it.
- **Try Against History** sits beside Save in Edit YAML and opens `TryAgainstHistoryModal` over it, a
  `window` viewer with no act of its own. It parses the editor's text, saved or not, and calls
  `backtest_automation()` (`0364`) over the last 7 days, or the last 24 hours or 30 days from a `SegmentedControl` of the time control's rolling
  ranges (`utils/automationBacktest.js`): `TimeWindowControl`'s popover is drawn in `<body>`, which an open
  dialog makes inert. It says how often the draft would have fired, what only some results have (short
  occurrences, one still firing, nothing read), the near misses apart and what a minute hides; then a
  table of each device when it watches more than one, of each occurrence and of each near miss, a row
  each one line high with the device opening its page. Each table opens in the database's order, the
  noisiest device or the oldest first, and sorts in the dialog (`useLocalSortableRows`), as the delivery
  log's does; a start or a length keeps one line, as the Alerts tab's times do. What Save would refuse
  (`refused`) is listed with its lines and handed to `onChecked`, which marks the editor as Save's does.
  What only a backtest cannot try (`cannot_try`: a condition, a window too long for its devices) is
  listed with its lines and marks nothing: the automation is not at fault. History's chart is not drawn: it has no threshold
  line, and a draft watches many devices. Writers alone press it, as the database's check is the save's.
- **Recent Firings** is `modals/RecentFiringsModal.jsx`, a `window` viewer: the newest 20 times the
  automation raised an alert, from the list's read, each with its device, metric, severity, whether it is
  firing still and how long it fired, and the labels and values it kept. Each column but those two sorts
  in the dialog (`useLocalSortableRows`), every row is one line (the severity on a `.badge-line`), and
  narrower than 700px the labels and values go, narrower than 520px the metric. A built-in rule's drawer
  opens the same dialog.
- **A refusal is marked without an edit.** `forceLinting()` runs only a lint already due, so the editor
  says a change of its refusals with an effect its linter's `needsRefresh` answers, and then forces it.
- **The text is rendered, never kept.** `renderAutomationsYaml()` puts each automation's keys in
  the order a file reads best (the database's jsonb has its own), leaves an empty `description` out, and
  writes a comment beside each device id from the document's `devices`. Edit YAML says in one line
  that comments typed there are not kept. A refusal's JSON path (`$[0].triggers[1].above`) is read by
  `pathSegments()` and located in the text by `locatePath()`, through `yaml`'s node positions.
- **A file is parsed in the browser** by `yaml` in its YAML 1.2 core schema, so `on` and `yes` stay text
  and the database says `enabled` is true or false. A syntax error is shown with its line and the
  database is not asked; an alias bomb is refused; a file over 2 MiB is refused before it is read.

### The Blueprints tab makes one rule for many machines

**A blueprint is one automation with inputs where the machines differ** (`tabs/BlueprintsTab.jsx`,
`tabs/BlueprintDrawer.jsx`, `modals/ApplyBlueprintModal.jsx`, `utils/automationBlueprints.js`,
`/automations/blueprints`). The format is [the reference's](../docs/automations.md#blueprints).

- **The database expands, the browser does not.** `apply_automations()` expands each `use_blueprint`
  before its parse (0376), so the page never builds an automation's rows from a blueprint. The list's
  rows of an automation made from one are `automations_document()`'s `expanded`, merged by
  `api.readAutomations()`. Try Against History asks `api.expandAutomationBlueprints()` for an unsaved
  use's rows and tries those, and `placeBlueprintReasons()` puts a refusal back on the input it came from.
- **`!input` is a YAML tag both ways.** `INPUT_TAG` in `utils/automationYaml.js` reads `!input limit`
  as `{"!input": "limit"}`, the JSON the database takes, and writes it back. `yaml`'s "Unresolved tag"
  warning for any other use of it is an error with the line.
- **Use Blueprint starts the editor on `/automations/new?from=<id>`.** `blueprintStartText()` writes a
  free id, the blueprint's name as the alias, and each input under `input:`: a required one empty, one
  with a default as a comment, each with what it takes in a comment above it.
- **Upload previews before it saves**, as the Automations tab's does (`useApplyPreview`): a change says
  how many automations made from it it changes, and lists them as links. One that would leave any of
  them refused lists those, and Save Blueprint is held.
- **The list and the drawer read `automation_blueprints` with `automations(key, alias)`**, polled as the
  Automations tab is. The table is not in the realtime publication.

### The Built-in tab lists the alerts Aber raises about itself

**The Built-in tab is the third tab of the Automations page** (`tabs/BuiltInAlerts.jsx`,
`tabs/BuiltInAlertDrawer.jsx`, `/automations/built-in`). Every role reads it, and nothing on it
changes anything. Its help is `help/pages/built-in-alerts.md`, one section for each rule.

- **The list is the rules file, read when the bundle is built.**
  `scripts/generate-built-in-alerts.mjs` reads `grafana/provisioning/alerting/alert-rules.yaml` and writes
  `utils/builtInAlerts.generated.json`, which the dashboard bundles. It never asks Grafana: that would need a
  service-account token, and Grafana leaves the default install. The copy is committed, since the frontend
  image builds from `./frontend` and cannot see `grafana/`. CI runs the script with `--check` (check 465), a
  vitest reads the file again with the parser alone and compares rule by rule
  (`builtInAlertsGenerated.test.js`), and check 462 compares the uids, titles and groups with no parser. A
  rule's words come from the comment above it, which the file's header makes the convention: the first sentence
  is the row's **Fires when**, the rest the drawer's description. A rule with no such comment is refused.
- **A row says** its name and uid, group, severity, subject (the `entity_type` label), hold (`for`), what
  fires it and what evaluates it (`evaluator`, Grafana for every rule today; when the rules move, only this
  value changes). The default order is the file's, group by group. Search matches the name, uid, group, subject
  and description. With the drawer open, the columns it repeats are dropped (as the Gateways table drops
  its own) and the table keeps the name, the severity and the state. The severity and the state sit on a
  `.badge-line`, so a row is one line high whichever badges it holds.
- **Its state is honest.** `api.readBuiltInAlerts()` reads every row of `platform_alerts_active` that has a
  `rule_uid`, acknowledged and suppressed ones too, and `builtInStates()` counts them by rule. **Firing** has a
  count. **Could not be evaluated** is an instance whose `labels.alertname` is `DatasourceError` or
  `DatasourceNoData`, the instance Grafana sends for a rule it could not run, which the webhook records as
  "<rule> could not be evaluated" under the rule's uid (mirror check 120 holds the two names to the
  webhook's). Otherwise **Not firing**, never OK, since Aber cannot see that Grafana evaluated the rule. A
  read that fails says **Not known** and a notice, rather than call every rule quiet.
- **The drawer** is `?rule=<uid>`, beside the table like every drawer. Its fields are the uid, the
  description, the query (read-only, monospace, each query under what runs it), the threshold (`last(A) above
  0`: the condition read off the file), the hold, the labels and the summary, then the group and what
  evaluates it. Under them is what the rule is firing now, as an automation's drawer says it (`FiringNow`,
  from the tab's own read of the open alerts), and the actions **View Help**, which opens
  `pages/built-in-alerts` at the heading that is the rule's title, **Recent Firings**, the rule's newest
  twenty occurrences (`api.readBuiltInOccurrences()`) in an automation's dialog (`RecentFiringsModal`,
  `?firings=1`), and **View in Grafana**, offered while `evaluator` is `grafana`. A uid this release does
  not ship, such as a rule a site wrote itself or one a release has retired, opens the tab with a notice and no drawer, and the
  notice offers **View in Grafana** for that uid, where a site's own rules live, and lists that rule's alerts
  firing now in `FiringNow`, each with its acts.
- **Every surface that shows a platform alert opens its drawer**, by `builtInAlertUrl()` in `routes.js`:
  the toast (`alertToastUrl()`), the counter's platform-wide rows, the drawer banner's **View rule**, the
  message about an alert (`alertSubjectUrl()`) and the desktop notification (`alertOpener()`). The link
  puts the rule's title in the search (`labels.rulename` for an instance that could not be evaluated, whose
  name says so), so the list beside the drawer holds that rule, and **Clear filters** gives them all back.
  A row written before `rule_uid` (0220) opens the tab searched by the alert's name. An automation's alert
  answers null, and keeps its own page. **View in Grafana**, in the drawer and in the notice for an unlisted uid, is the only
  place that builds a Grafana address for a platform alert (`grafanaAlertUrl()`, offered while
  `grafanaEvaluatesBuiltIns`); `builtInAlertSurfaces.test.jsx` reads the source for any other, and check 464
  holds the five surfaces.
- **`built-in` is a path segment, as an automation's id is**, so an automation with that id opens with
  `?open=1`, as one named `new` does (`automationUrl()`). The tab's `help` in `navigation.jsx` names its own
  help page, which drift check 16 allows.

### The editor's help comes from the JSON Schema

**Completion, hover and the marks are pure functions of the text, the cursor and what the site holds**
(`utils/automationEditorHelp.js`), laid over CodeMirror by `common/AutomationEditor.jsx`. They read the
vocabulary from the schema file the dashboard serves, imported from `public/json-schema/`, so the
editor and the served file cannot differ. There is no third package: `codemirror-json-schema` was
declined, since the vocabulary is two triggers (`threshold` and `stopped_reporting`) and one action
(`alert`), and check 322 refuses any dependency but CodeMirror, Lezer and `yaml`.

- **Context is read from the lines' indentation**, not from a parse: text being typed is not YAML.
  It reads the block YAML the page renders; flow style is left to the database.
- **A list holds types.** `triggers` and `actions` are a `oneOf` of definitions, one for each type, told
  apart by the key whose value each fixes with a `const` (`trigger: threshold`). A map has its own type's
  keys, values, required keys and words once its type is written, and every type's before. A type needs no
  editor code: its snippet is written from its required keys unless the model has one for it. Its words in
  the list are its entry in `TRIGGER_WORDS` in `utils/automations.js`, and a type with none is shown by its
  name.
- **Completion** offers an automation's, a trigger's and an action's keys (those not yet written,
  required first, one of `above` and `below`), a new trigger or action under `triggers:` and `actions:`,
  the type and severity values, `true` and `false`, common holds, a device by its name (completing to its
  id and the comment the page writes beside one), and a metric from the catalogue, measured ones only,
  those the trigger's device models first. A trigger whose `metric` is marked `"x-completes": "metric"`,
  as `stopped_reporting`'s is, offers any metric but a derived one, and its hover says so of a derived one.
- **Hover** says what a key is, from the schema; a device id's name and place; a metric's unit and the
  valid range its devices' schemas allow (`validRanges()`, the widest across a list); and a threshold's unit.
- **A threshold outside the valid range is a warning**, never an error: it can never fire, or is
  always breached. The database's refusals and syntax errors are errors, on the line each names.
  Marks are a wavy line, a gutter icon and a message, never colour alone.
- **`conditions:` offers nothing**: this release has no condition types.

### Schemas read and write YAML

**The Schemas page reads and writes YAML with the Automations page's machinery, and shares it**: no second
YAML style. Its list has **Upload** and **Export** beside **Build Schema from Catalog** and **Build Schema from
Template**, in the order the Automations toolbar has them. A row's box ticks it for **Export**, which says how many (**Export (2)**) and
saves them, or every schema in force with none ticked. A schema's one export is **Export YAML**, in its
drawer: neither the drawer nor the detail dialog offers **Download JSON**. The format is
`docs/device-schemas.md`.

- **One JSON Schema each.** `public/json-schema/device-schemas.schema.json` is served beside the
  automations one. `AutomationEditor` takes the schema as a prop (`schema`, the automations' when left
  out), and `modelOf()` in `utils/automationEditorHelp.js` reads it into the kinds of map a file holds and
  which list holds which. The help functions take that model last and default to the automations', so the
  Automations page is unchanged. A schema that is not the automations' gets its keys, its required keys, the
  values of an `enum`, every description on hover, and the catalogue's metrics for a property marked
  `"x-completes": "metric"`. What is a threshold's alone (devices, holds, valid ranges) is the automations'
  model's. No page hosts the editor for schemas yet: the YAML is exported and uploaded, not edited in place.
- **Upload is the Automations upload.** `ApplySchemasModal` is `ApplyAutomationsModal`'s pattern on the
  same parts: `useYamlFile()` takes the file, `useApplyPreview()` makes the dry run and holds its phases,
  `describeApply()` says why a file cannot be applied, and `ApplyResults` draws each result with its reasons
  placed on their lines. The text is read by
  `parseAutomationsYaml()`, which is not about automations. A refusal's path (`$[0].metrics[1].minimum`)
  is placed by `locatePath()`. A changed schema is a **new draft**, and the preview says which metrics it
  adds, removes and changes the range of.
- **The dialog toasts the success itself**, because it makes the call: one schema links to it, several to
  the list. Export is a read, and toasts too.
- **The export is rendered, never kept.** `renderDeviceSchemasYaml()` writes the keys of a schema and a
  metric in the order a file reads best. It holds the version in force of each lineage ticked, since a
  schema is found by its name and a draft is not in force.

### Derived metrics read and write YAML

**The Metrics page's Derived tab reads and writes YAML with the same machinery, and is the first page that
hosts the editor for a file it uploads.** Its toolbar has **Upload**, **Export**, **New in YAML** and
**Add Derived Metric**, which stays. A row's box ticks it for **Export** (**Export (2)**), which saves them,
or every derived metric listed with none ticked. The format is `docs/derived-metrics.md`.

- **Upload asks for the file and opens it in the editor, and checking is a step of its own.**
  `DerivedMetricsEditorModal` holds `AutomationEditor` with `public/json-schema/derived-metrics.schema.json`
  as its schema, and **New in YAML** opens it empty. **Apply Derived Metrics** opens `ApplyDerivedMetricsModal` over it, which is
  `ApplySchemasModal`'s pattern on the same parts (`useApplyPreview()`, `describeApply()`, `ApplyResults`).
  A refused line is marked in the editor when the preview is closed (`onChecked`), as the Automations page
  marks the lines of its Save. Closing the dialog on text typed since it opened asks first, as Edit YAML
  does (`useUnsavedEdits`); a file chosen is still on disk, so its own text closes at once.
- **A property says what a derived metric cannot do there.** `x-derived-says`, on a property marked
  `"x-completes": "metric"`, is what its hover says when the name is a derived metric. The device schemas'
  hover says a schema names one under `derived_metrics`. This file's says no derived metric is built on another.
- **The preview changes a description and nothing else.** Its statuses are **New**, **Changed**, **Unchanged**
  and **Refused**. A definition is fixed once saved, so a changed one is refused with the way to a new
  metric, and what **Changed** means is a description: the same definition under the name with another
  description, or none, since a file says what is saved. `ApplyResults` takes an optional `changesOf(result)`
  (`resultChanges()` reads a result's `changes`, `before` and `after`) and draws each changed key under the
  result's head with **Before** and **After** in words, and None for an empty side, so the change reads
  without colour. The Schemas and Automations dialogs do not pass it. The note says how a metric is computed
  and its unit (`derivedResultNote()`); the unit is the database's, from the inputs.
- **The state is a hook.** `hooks/useDerivedMetricsYaml.js` holds the ticks, the export and which editor is
  open, so `MetricsTab` only draws them. The dialog toasts the success itself, as the
  Schemas upload does, counting what was added and what changed: one metric, added or changed, links to
  its row on the Derived tab, several to the tab. Export toasts too, linking to the tab.
- **The export is rendered, never kept.** `renderDerivedMetricsYaml()` writes the keys in the order a file
  reads best, from `derived_metrics_document()`, which leaves out a deprecated metric.

### The Automations editor draws in a shadow root

**CodeMirror writes `<style>` elements into the document it is mounted in, and the dashboard's
Content-Security-Policy refuses them** ([The Content-Security-Policy names what a page may
load](#the-content-security-policy-names-what-a-page-may-load)): `style-src` admits only the 3D viewer's
hash. So `AutomationEditor` attaches an open shadow root and passes it to `EditorView` as `root`, where
style-mod adopts a stylesheet instead, as the 3D viewer's components do. `style-src` stays as it is, and a
proxy with a policy of its own needs no change. Check 324 holds the policy, the shadow root and this
paragraph together.

- **The theme is inherited.** Custom properties pass into a shadow root, so the editor's colours are
  `var(--…)` tokens and follow the light and dark themes with no rule of its own. Its syntax colours are
  the accent, primary text, warning and muted text tokens, which hold their contrast on the card in both.
- **A key typed in it does not reach the page.** The document sees a key from inside a shadow root as the
  host's, which is no text field, so `?`, `/`, `[` and `]` would open the shortcuts, focus the search box
  and change tab. The host stops those four (`SINGLE_KEY_SHORTCUTS`), and no other key.
- **It is not a keyboard trap.** `Tab` is not bound, so it moves on; indenting is by `Enter`'s
  auto-indent and spaces. `Ctrl Space` asks for completion.
- **Loaded with the page.** The editor and the schema are in the Automations chunk, and `yaml` in the
  chunks of the Automations, Schemas and Metrics pages, not the main bundle. The Metrics page loads the
  editor only when Upload or New in YAML first opens it (`lazy()` in `MetricsTab`). Neither package's
  files carry a notice the build keeps, so `AutomationEditor.jsx` and `utils/automationYaml.js` open with
  theirs as `/*!` comments (`NOTICE.md`, check 322, `legalComments.test.js`).
- **jsdom lays nothing out**, so a test of the editor stubs the two measurements CodeMirror asks a `Range`
  for (`automationEditor.test.jsx`), and finds the view with `EditorView.findFromDOM()` in the shadow root.

### An alert opens its automation, a device its automations

- **An alert's link** is `alertPage()`'s: a `condition:` alert opens `/automations?trigger=<id>`, which
  opens the automation's drawer with its name in the search, from the
  counter (a row with a page of its own goes there, not to its device), the toast that announces it, and
  the messages about it (`alertSubjectUrl()`). History's Alerts tab and the device drawer's alert banner
  are unchanged: the first is about a device, and the second links the rule's Built-in entry, **View rule**.
- **The Devices drawer's View in Automations** shows how many automations apply
  (`api.automationsForEntity()`, each counted once) and opens `/automations?entity=<id>`. A failed read
  leaves it without a number. The list names the entity in a chip that clears the filter, and says why
  each applies, **Named** or **Site-wide**.

---

## Words and rules

The words and rules every page follows, so a page is checked against one list rather than against
the page beside it. They were settled by the frontend consistency audit
([#579](https://github.com/Harri-Llewelyn/Aber/issues/579)) and amended by the 2026-10-01 review
([#629](https://github.com/Harri-Llewelyn/Aber/issues/629)). Change them here, not page by page.
Retired names are the other half of the record: check 19c of `scripts/check-docs-drift.mjs` refuses
them. Nothing checks this list, because a word that is allowed cannot be policed by a pattern.

| Thing | Use | Not |
| :--- | :--- | :--- |
| The Devices queue | Quarantine queue | Zero-Touch Onboarding Quarantine Queue, onboarding queue, the banner |
| Approving a queued device | Approve & Onboard | Approve & Assign |
| A device before its first birth | Awaiting first birth | Never sent a birth |
| A non-human principal | machine identity | database/service principal, service identity |
| A machine identity taken out of use | Withdraw / Reinstate, WITHDRAWN | Revoke(d) |
| A token or broker credential taken back | Revoke, REVOKED | Withdraw |
| Out of commission | Archived | Decommissioned, Out of Commission, Inaccessible |
| Entities' three tabs | Active, Archived, Retired | |
| The alert flag | WARNING | WARN |
| The shadow target for playback | Playback gateway | simulated gateway, replay lane, Shadow, Shadow lane |
| A shadow device | replay lane | SHADOW |
| The ISA-95 site | site | campus, as a name |
| A group of cells | area | building, floor |
| A cell | cell | cell zone, zone, work center |
| Any audited row | entity | asset, unless it is the shopfloor class |
| A filter's no-constraint option | Any … (Any gateway, Any status) | All … (All gateways) |

**Site and campus.** "Site" is the term: the page, the setting, the Site-Wide scope and the ISA-95
level all say it. "Campus" may gloss it in running text and tooltips, as in "the site is this
campus", but never names a control, a setting or an identifier. "Area" is used everywhere except
in "building management system".

- **Look first.** Before building a feature or an element, look for something similar: `components/common`
  and `hooks` ([What the dashboard already has](#what-the-dashboard-already-has) lists them), `utils`, `App.css`
  and the sibling pages. Use it, or extend it for every caller. A second one drawn
  apart is two looks for one thing. The pull request says what was found, and whether it was used, extended or
  could not be ([`CONTRIBUTING.md`](../CONTRIBUTING.md#three-rules-worth-stating-up-front)).
- **Page identity.** A page has one card. Its icon, title and one-sentence description are the
  card's `CardHeading`, stated once; there is no `PageHeading` above it. A tabbed page puts its tab
  bar inside that card, and the tabs' tooltips and the toolbar row follow [Tabs](#tabs). Buttons go
  in the toolbar, never the heading ([The toolbar](#the-toolbar)).
- **Scroll.** Every page scrolls inside its card, Access Control, System and Approvals included.
- **Counts.** None on a card's heading, a section that does not close, or a tab. A group that opens and
  closes says how many rows it holds, on every page, because a closed one hides them. A count stays
  where it states what is loaded ("30 runs of 55 runs" beside Show 25 More Runs), what a filter value or toggle holds
  (Active 4 beside its checkbox, "Needs attention (3)"), what an export will write, or how much work is
  waiting (a Quarantine or Awaiting tab, the sidebar).
- **Queues are tabs.** Devices' quarantine queue is its Quarantine tab, not a card above the roster;
  a tab with work waiting takes `attention`.
- **Clear filters (N).** N counts every control that is off its default, the lifecycle filter
  included, and a list filter once however many values it holds. The button (`common/ClearFilters.jsx`) sits at the right end of the toolbar, first in
  `.filter-bar-actions` when the page has buttons.
- **Every filter is under Filters.** A list's toolbar row holds the search box and one Filters
  button (`common/FiltersPopover.jsx`), and no other filter. Status and a page's main toggle go in
  the panel too, as a `FilterList` or a `FilterCheck`. After the Filters button come the controls
  that change how the list is drawn, not what it holds, such as the time window and History's
  bucket and chart choices. Then come `.filter-bar-actions`. This was decided on 2026-11-27
  ([#892](https://github.com/Harri-Llewelyn/Aber/issues/892)) and replaces the rule that kept
  status and the main toggle in the row. A page that adds or changes a filter puts it under Filters
  now. Pages built before the rule still have filters in the row, and #892 moves them. #892 also
  gives each filter that is set a chip in the row. It moves a count that says work is waiting, such
  as Needs attention's, to somewhere it shows while the panel is closed.
- **Empty states** tell "none yet" from "none match".
- **An empty cell in a list is one quiet dash**, `NO_VALUE` ("—", `utils/format.js`) in `.cell-meta`:
  a cell's gateways or devices, an area's cells or devices, a schema's devices, an empty `TagList`.
  The column's header says what is missing, so the cell does not say it again in words. A drawer's
  field keeps its own words ("No devices assigned").
- **Permission hints** name the roles that hold the permission ("Requires Administrator or Shopfloor
  Manager"), from one helper, never "Admin".
- **Clickable cues.** A chevron at the right end means it opens a side panel, and anything that
  opens one shows it: a table row through `row-selectable`, and a lane, card or line that is not a
  row through a trailing `IconChevronRight` in the shared chevron colours (`.area-card-chevron` and
  its siblings in `App.css`). The copy chip copies.
  Accent colour is a real link. A button acts. Monospace text takes the text colour. Nothing else
  looks clickable ([What looks clickable](#what-looks-clickable)).
- **Side panels.** The title carries the entity's icon, and there is exactly one primary action,
  listed first, picked in the order under [The drawer is `ContextPanel`](#the-drawer-is-contextpanel).
- **Tables.** Every header row, group band and section band is one opaque colour, `--bg-base`
  ([Table and Row Conventions](#table-and-row-conventions)).
- **A callout is a `Callout`.** `common/Callout.jsx` draws every one: in a dialog, a card or a
  drawer, and above a page's first card as its banner (`page`). The tone picks the colours and the
  icon, at one size (14px): info `IconInfo`, warning `IconAlertTriangle`, danger `IconShieldAlert`,
  success `IconCheck`. A `title` is the strong first line, and an `action` (Stop, Cancel, a dismiss)
  stands at the end. A caller passes `icon` only with a reason, said beside it: the strip of a
  running recording, playback or backup names its job. Drift check 611 refuses a callout written by
  hand.
- **A label that could be a link is one**: a label that names or counts records shows the records, each
  a link to its page or drawer, and past a handful the rest is one link to their list.
  - **A table's cell names a record as a `RecordChip`**, as a drawer's field does: the Gateways table's
    devices and cell, the Cells table's area, gateways and devices, the Devices table's cell (or the area
    of an Area-Wide device), the Capture Devices table's gateway, History's pickers' cells and areas.
    Alone in a cell it is as wide as its name, not the column (`td > .chip-link`). **A chip column is
    one line high** (`TagList`'s `line`): the whole chips that fit on one line of the cell, never a chip
    squeezed beside another, then `more`'s "and N more", a link to the page filtered to them, or to
    the row's drawer where no page lists them (a cell's gateways, an area's cells). A chip beside the
    link may be cut, but never to fewer than four letters of its name; where even that and the link do
    not fit, the cell shows no chip and its count alone, "2 devices", as the same link. That is the one
    place a count stands for records: the cell has no room for one. The link is never wider than its
    cell; it is cut and slides instead. The row never grows taller for its chips. A page's callout
    keeps five before the rest, and the devices on no gateway open in place (+N), as no list holds
    them. Drift check 647 refuses a cell that prints a record it looks up by id as text.
  - **A count shows its records, not a number.** Where a label would count records, it draws them as
    chips, and past a handful "and N more" opens the page filtered to them; none is the list's one
    quiet dash. A number linked to a list is not enough. The Areas and Schemas tables' Devices (the
    Devices page's Area and Schema filters), History's pickers' machines, cells and devices, the
    Imported table's In use (the file's drawer), and the callouts over the Gateways and Cells pages.
    A heading over chips that are all shown may keep its count, as a group or a drawer's subtitle does.
    Drift check 648 refuses a new `.count-link` whose words are a number of records; the few left
    (a token count, alerts in a window, matches on another tab) are listed there with why.
  - **A drawer's list of a handful draws them and links the rest**: the Metrics drawer's Schemas (the
    Schemas page's Metric filter), a broker role's Held by (Broker credentials or Broker accounts). A
    person is a chip to Access Control only for a viewer who may open it (Imported by), as the Audit
    Trail links one.
- **A chip that opens a record is a `RecordChip`.** `common/RecordChip.jsx` draws every one, in a
  drawer's field, a Site Map panel or a table's cell: the kind's icon, the name as an `OverflowText`, a
  status dot and flags in words where they apply, and the tooltip "Open {name} on the {page} page",
  with a sentence after it where there is more to say (a device's state or alert). Without a link it
  is a button that acts on the page: the Audit Trail's Changed by, a list's "N more". Drift check 620 refuses one written by hand.
- **Callouts in a dialog.** A callout in a dialog's body leaves the gap it has above itself (12px)
  before a table, a list or a form, so a banner never sits flush on what it qualifies. One rule in
  `App.css` does it for every dialog. A replay lane that is offline gets an info callout, not the
  DDEATH warning: a lane is offline between playbacks by design (the Device Configuration
  Parameters dialog).
- **Colour is never the only signal.** Tabs, sidebar flags, warning buttons and the Audit Trail
  markers each carry an icon, a shape or a number as well (WCAG 2.2 SC 1.4.1).
- **The sidebar** colours an icon only when the viewer can act on what it flags, and shows how many.
- **Cut text.** A line too long for its place ends in an ellipsis. On hover or keyboard focus it
  slides to show the rest, and back when they leave. It never moves on its own or for a tap, and
  only text that is really cut moves. Every such line is a `common/OverflowText`, a search box's
  placeholder included, and its rule is the only one in `App.css` with the ellipsis (drift check 614).
  Under reduced motion nothing moves, so the tooltip carries the whole text while it is cut, or the
  line wraps ([Cut text slides on hover or focus](#cut-text-slides-on-hover-or-focus)).
- **Archived things are hidden by default**, in every list and on the Site Map. A list opens on
  Active, archived rows are one filter away, and Entities' Archived tab lists them all.
- **Sizes** use binary units labelled KiB and MiB. There is one relative-time style and one absolute
  date-time format (`utils/format.js`).
- **Help pages** state nothing wrong and name the page's main controls; they are not full manuals.
  A `HelpTip` is about 35 words or fewer, and a tab's tooltip 20 words at most.
- **Comments** state the current state only. An archived migration is cited as "archived migration
  NNNN", never as a bare number, which a live migration will reach; where that is ambiguous (the
  archive has two numbering schemes, and two files numbered 0074), cite the file name.

**Earlier decisions the 2026-10-01 review reversed**, recorded so the next audit does not undo them:
counts always showing, including on headings (a group that opens and closes says its own again, since
2026-11-25); Settings and Vocabulary keeping a `PageHeading`;
Access Control, System and Approvals scrolling the page; the Devices queue as a card above the
roster.

### What the dashboard already has

Look here before you build one: in the group it belongs to, then under
[Used by one page](#used-by-one-page). Every file of `src/components/common` is below once; the section
that describes a component keeps the detail, and *Not* names what to use instead. A component added to
`common` goes in the table, in its place by name (drift check 610).

#### A dialog

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `Modal` | Every dialog's frame: header, body that scrolls, problem line, error slot, footer | A question with two answers: `ConfirmModal`, in `components/modals` |
| `TypedGate` | The name typed before an act that cannot be undone | |

#### A form field

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `AutomationEditor` | A YAML editor: highlighting, completion, each refusal marked on its line | |
| `CredentialField` | A stored secret's field, which never shows what is stored | A secret shown once: `CopyField` |
| `FieldError` | What is wrong with one field, under it | The form's first problem: `FormProblem` |
| `FormProblem` | A form's first problem, above its buttons; `Modal` draws one | One field's error: `FieldError` |
| `HoldToReveal` | Shows a typed password while its button is held | |
| `RequiredMark` | The asterisk after a required field's label | |
| `SaveDiscard` | Save and Discard for an unsaved choice, on a page or in a drawer | |
| `SegmentedControl` | One choice from a few, as one pill of segments or edge to edge | A page's tabs: `TabStrip` |
| `SemanticIdField` | A semantic id and its reference type, with the vocabulary search | |
| `StaticField` | A value nobody can change, where its field would be, with why | A value to copy: `CopyField` |

#### A picker

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `ListPicker` | A long list to choose from: search, filters and rows that scroll | Metrics: `MetricPicker`. Schemas: `SchemaPicker` |
| `LocationPicker` | Where a device or gateway is: a cell, an area or the site | A place on a plan: `CellPlacementPicker` |
| `MetricPicker` | The catalog's metrics to choose from, grouped, with a standard filter | |

#### A file

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `ApplyResults` | What each item of an uploaded file would become, before it is applied | |
| `DropZone` | One file, dropped or chosen; `useFilePicker` where a zone has no place | |

#### A list or a table

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `AppApprovalsTable` | Approvals of apps that sign people in, with Revoke | |
| `EmptyState` | What a list says with no rows: none yet, or none match | Rows not read yet: `LoadingState` |
| `ExpandAllToggle` | Opens or closes every group of a list | One group: `GroupHeading` |
| `GroupHeading` | A group's name and count, which opens and closes its rows | Every group at once: `ExpandAllToggle` |
| `ListFoot` | Show 30 More Runs, under a list that loads in steps, naming what it counts | |
| `LoadingState` | A list's first load | No rows: `EmptyState` |
| `OverflowText` | One line that may not fit: cut, then slid on hover or focus | |
| `SessionsTable` | Sessions, with End | |
| `SortHeader` | A column that sorts; `ColumnHeader` only says what its column holds | |
| `SummaryCard` | The row of figures above a page's list (`SummaryCards`) | |
| `TagList` | Tags or record chips in a cell, the rest behind +N or one link | |

#### Filters

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `ClearFilters` | Clear filters (N), at the end of a toolbar | |
| `FilterChecklist` | `FilterDropdown` in a toolbar; `FilterList` and `FilterCheck` in a Filters panel | A choice in a form: `ListPicker` |
| `FiltersPopover` | The Filters button and panel; `ToolbarPopover` is any toolbar button's panel | |
| `SearchInput` | A list's search box, which `/` focuses | The whole site's records: `GlobalSearch` |

#### A drawer

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `ContextPanel` | Every drawer's frame: fields, warnings, sections and pinned actions | |
| `GatewayRepositoryPanel` | A gateway's repository in the forge, and what its appliance runs | |
| `PlaceTree` | A place's cells, gateways and devices as a tree, a branch open at a time | A drawer's group of rows: `ContextPanel`'s group |
| `SuppressionWindows` | The Suppression windows section | |
| `UnsPlace` | The Unified Namespace rows, and a rename's note | |

#### Status, badges and messages

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `AlertActs` | Acknowledge or Withdraw for one firing alert, with their dialogs | Its state in words: `AlertStateLines` in `ContextPanel` |
| `AlertBadge` | A row's alert, beside its status: ALARM, WARNING or ACKNOWLEDGED | The drawer's: `ContextPanel`'s `alerts` |
| `AlertPill` | The top bar's alert counter, and the list behind it | Acknowledging one: `AlertActs`, where its row leads |
| `Badge` | A status or category chip; `ArchivedBadge` is ARCHIVED | A gateway's status: `StatusBadge`. A derived metric: `DerivedTag` |
| `Callout` | What the reader must not miss, tinted, with its tone's icon; `page` is a banner | A dialog's failure: `Modal`'s `error` |
| `ConnectionStrip` | The row that says the page has stopped updating | |
| `DerivedTag` | Marks a derived metric wherever one is named | |
| `NewerVersion` | A view whose file has gone since the tab opened, with Reload | |
| `NotificationHistory` | The top bar's bell, and the list behind it | |
| `NotObserved` | A figure with no fresh value: Not observed, never a zero or the last value | A field with no value: `StaticField`'s Not set |
| `PersonName` | A person's display name, with their email, and with `picture` their picture before it | The account's own mark: `AccountAvatar` |
| `StatusBadge` | A gateway's status chip; `gatewayDotStyle()` is the same status as a record chip's dot | Any other status: `Badge` |
| `Toast` | The toasts in the corner; a page calls the showToast it is given | |

#### A button, or a value to copy

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `ActionButton` | A button that says it is running, or who may press it | An icon alone: `TipButton` |
| `ApplianceCommand` | A command to run on a gateway's appliance | Any other block of text: `CopyBlock` |
| `CopyableId` | An id in a row or a drawer, copied by a click | A named value in a dialog: `CopyField` |
| `CopyField` | A named value to copy; `CopyBlock` is a block of text | An id in a row: `CopyableId` |
| `TipButton` | An icon-only button with its tooltip | A button with words: `ActionButton` |

#### Time and charts

The charts are History's alone so far, under [Used by one page](#used-by-one-page).

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `AxisNowRow` | Now's badge and the hatch after it, in a row under an axis's labels | |
| `RefreshButton` | Refresh now, and how often it happens by itself | |
| `TimeWindowControl` | The period a page shows: arrows, spans and a choice of range | |

#### Help and tooltips

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `HelpBrowser` | What the help panel shows: its search, Back and Home, and its pages | |
| `HelpLink` | A link that opens the help; `OnlineLink` and `RepoLink` leave the dashboard | A link to a page: `RouteLink` |
| `HelpMarkdown` | Draws one help file | |
| `HelpPanel` | The help drawer | A page's drawer: `ContextPanel` |
| `HelpTip` | The ? beside a label, explained on demand | A control's own tooltip: `Tooltip` |
| `Tooltip` | The one tooltip on a control, never a `title` | A label's explanation: `HelpTip` |

#### Navigation

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `Breadcrumb` | Where the thing on view sits, from the top down, on one line | The way taken: Back |
| `CardHeading` | A page's icon, title and one sentence, stated once | |
| `DisclosureButton` | The chevron that shows or hides a list of links under the link it follows | A group of rows: `GroupHeading` |
| `GlobalSearch` | The top bar's search: pages, settings, help and records | One list's search: `SearchInput` |
| `RecordChip` | A record another names, as a chip that opens it | A link in running text: `RouteLink` |
| `RouteLink` | A link to a page of the dashboard | The help: `HelpLink` |
| `Sidebar` | The rail of pages, with each page's tabs | |
| `TabStrip` | A page's tabs, each with an address | A choice within a page: `SegmentedControl` |

#### A picture or a plan

| Component | What it is for | Not |
| :--- | :--- | :--- |
| `AberMark` | Aber's emblem | |
| `AccountAvatar` | The account's round mark: its picture, initials or icon | Someone named in a list: `PersonName` |
| `AreaPlan` | An area's plan, with an `AreaPlanPin` for each pin | |
| `AreaPlanPreview` | A plan in a drawer, read-only, with Expand | |
| `ExpandButton` | The button that opens a plan, or a drawer's table, window-sized | |
| `Icons` | Every icon, each with what it stands for | |
| `PlanViewer` | A plan window-sized, to zoom and move | |

#### Used by one page

A page is an entry of `TABS` in `navigation.jsx`, with the tabs, drawers and dialogs that are its own.
The sign-in screens count as one. What `App.jsx` draws round every page is in the groups above. When a
second page uses one of these, its row moves to the group it belongs to.

| Page | Component | What it is for | Not |
| :--- | :--- | :--- | :--- |
| Areas | `AreaPlanPanel` | An area's plan in its drawer: attach, turn, replace, remove | |
| Automations | `BuiltInStateBadge` | A built-in alert's state, in words | |
| Automations | `FiringNow` | What an automation or a built-in rule is raising now, in its drawer | What it raised before: `RecentFiringsModal` |
| Cells | `CellPlacementPicker` | A cell's place, by clicking its area's plan | Which cell or area: `LocationPicker` |
| Devices | `DeviceDerivedValues` | The drawer's derived metrics, with their values now | |
| Devices | `Model3DUploader` | A device's 3D model in a dialog: the viewer, or the drop zone | |
| Devices | `Model3DViewer` | The 3D model itself, to turn | |
| Devices | `QuarantinePayloadCell` | A held birth's metric names, in a cell | Any other tags: `TagList` |
| Devices | `SchemaPicker` | Schemas to choose from, found by name or by a metric | |
| History | `alertBands` | When an alert was firing, as bands on a chart | |
| History | `AlertKey` | The key to the alert bands, with a link to the alerts | |
| History | `ChartTimeline` | One time axis over a page's charts | |
| History | `DeviceStatusDot` | A device's status dot, as the Site Map draws it | |
| History | `HistoryGroupHead` | A group of charts' heading, with its bucket choice | A group of rows: `GroupHeading` |
| History | `HourHeatmap` | A row a machine and a column an hour of the day | |
| History | `NumberKey` | A number chart's lowest, highest, mean and median, under it | |
| History | `ReplayLanesCheck` | Show replay lanes, in a Filters panel | Any other check: `FilterCheck` |
| History | `SmallMultiples` | One metric across several machines, a chart each on one scale | |
| History | `StateBand` | A text or flag metric, as a band of its values | |
| History | `TimeSeriesChart` | One metric over the window, drawn by uPlot | |
| Metrics | `FurtherSemanticIds` | A metric's further semantic ids, as text or to edit | Its own id: `SemanticIdField` |
| Metrics | `PermittedValuesField` | A metric's permitted values, as one line of text | |
| Schemas | `PropertyRange` | A numeric metric's valid range, beside its row | |
| Schemas | `SchemaDerivedMetrics` | A schema's derived metrics, chosen or read | |
| Schemas | `SchemaEditor` | A schema's form, to build, edit or read | |
| Schemas | `SchemaTemplateElements` | A template's elements no metric of a schema fills | |
| Settings | `SplitButton` | One thing's main action, and a chevron's menu of the others on it | One action beside its setting: `RefreshButton` |
| Sign-in | `AmbientPipeline` | The moving background behind the sign-in card | |
| Vocabulary | `ASHRAE223VocabularyPanel` | The ASHRAE 223P tab | |
| Vocabulary | `IDTATemplatePanel` | The Templates tab | |
| Vocabulary | `ISO22400VocabularyPanel` | The ISO 22400 tab | |
| Vocabulary | `MTConnectVocabularyPanel` | The MTConnect tab | |
| Vocabulary | `OPCUAVocabularyPanel` | The OPC UA tab | |
| Vocabulary | `QUDTVocabularyPanel` | The QUDT tab | |
| Vocabulary | `SiteVocabularyPanel` | The Imported tab | |
| Vocabulary | `VDA5050VocabularyPanel` | The VDA 5050 tab | |
| Vocabulary | `VocabularyPanel` | The page's card: its tabs, search and sections | |
| Vocabulary | `VocabularySections` | A vocabulary's sections, and a chip for each entry | |

#### Hooks a page is built with

The hooks of `src/hooks` that two pages or more call themselves. Left out are what `App.jsx` alone
mounts, what one page uses, and what a component above calls for you.

| Hook | What it is for | Not |
| :--- | :--- | :--- |
| `useApplyPreview` | A file's dry run, and what an apply dialog says of it | Reading the file: `useYamlFile` |
| `useArrivalSelection` | Opens the drawer of the record a link named | The open drawer's address: `useUrlState` |
| `useBandDrag` | A band dragged across a timeline | |
| `useClockTick` | Draws again on an interval, for words such as "12s ago" | Reading again: `usePolling` |
| `useDisplayNames` | The names of the people whose ids a page shows | |
| `useFormCheck` | What a form still needs, said by the press that asks for it | |
| `useMayOpenPage` | Whether the viewer may open a page; `useAccessControl`, Access Control and which of its tabs | |
| `useOpenGroups` | Which groups of a list are open, for `GroupHeading` | |
| `usePendingAction` | One button's running state, started once; `usePendingKey` for a list's | |
| `usePermissions` | What the role may do; `requiresRolesTitle` says who may | |
| `usePolling` | Reads again on an interval, and slows down after failures | As a row changes: `useRealtimeTable` |
| `useRealtimeTable` | Reads again as a table's rows change | On an interval: `usePolling`, which it does not replace |
| `useSettings` | `useSetting`: one runtime setting, or its default | |
| `useTableSort` | A table's sort, in the address; `useLocalTableSort` in a dialog | |
| `useTimeWindow` | A page's time window, in the address | |
| `useTrackWidth` | A timeline track's width, as it mounts and as it changes | |
| `useUnsavedEdits` | A dialog asks before closing on edits nobody saved, as a reload does | |
| `useUrlState` | A filter, tab or open record in the address (`useUrlList`, `useUrlTab`) | |
| `useYamlFile` | The YAML file a dialog reads, for its `DropZone` | |

---

## Contextual help

A control in the top bar opens a drawer describing **the page you are on** — what it is for, what
its controls do, and what its states mean ([issue #39](https://github.com/Harri-Llewelyn/Aber/issues/39):
*"going to the GitHub to read the documentation takes a lot of time"*).

**The hard part was never the button.** The documentation this repository already had is written for
somebody changing the stack — it argues why things are built as they are, at length. A help panel
needs the other half, in a few hundred words per page, and shipping the control before the corpus
would have produced a help system whose honest content is a link to the README. That is what the
request called too slow in the first place.

A help page uses the words in [Words and rules](#words-and-rules), as the page it describes does.

### One file per page, resolved by filename

[`help/pages/<tab id>.md`](../help/pages) at the top of the repository. `src/help/index.js`
names every Markdown file in `help/` with one eager `import.meta.glob` of `**/*.md` there,
and keys each by its path under `help/` without `.md`: `pages/devices`, `guides/tutorial`,
`site/install`, and `README` for the contents. The page for a tab is `pages/<tab id>`, or the file its entry
in `navigation.jsx` names with `help`: Entities keeps `pages/archives`, the path code and docs cite. There is no
manifest: a second list is the one that goes stale. `scripts/check-docs-drift.mjs` (check 16)
asserts the correspondence **in both directions** — every page in `navigation.jsx` has a file, and
every file names a page that exists. The second direction is the one that rots silently: a help
file left behind by a renamed page is never resolved again, and the renamed page quietly has none.

**The folder is the list.** [`help/`](../help/README.md) holds every page written for newcomers:
the install guide, the tutorial, the glossary and the page files. What the dashboard bundles comes
from that folder and from nowhere else, so a contributor document under `docs/` cannot reach the
bundle by accident. Everything in it ships, and `help/README.md` lists all of it (check 109).

**How the image build sees it.** `frontend/Dockerfile`'s build context is `./frontend`, which
holds neither `help/` nor `.git`. The build is handed `help/` as a BuildKit named context,
`--build-context help=./help`: `release.yml` passes it in the image matrix's `build-contexts`,
`scripts/dev-cluster.mjs` in its `docker build`, and the runbook's build command spells it out. The
Dockerfile copies the context to `/app/help` and builds from `/app/frontend`, so `index.js`'s
`../../../help` resolves the same in the image as in a checkout. A build not handed the
context stops at `COPY --from=help` with `pull access denied`: BuildKit reads `help` as an image
name. In a checkout, `vite.config.js` adds `../help` to `server.fs.allow`, without which the dev
server and vitest refuse to read a file outside this package. Drift check 105 holds the glob to
every file in `help/` and to nothing outside it, and check 106 holds every build of the image to
passing the context. The nginx stage takes `licenses/` the same way, `--build-context
licenses=./licenses`, for the script that writes the OS packages' licences into the image
([`NOTICE.md`](../NOTICE.md)). `scripts/check-image-licences.mjs` holds every build to passing it.

The pages are still free in CI: `ci.yml` classifies a diff with `*.md|docs/*`, and a `case` glob's
`*` spans directory separators, so a `.md` file anywhere skips the end-to-end stack
(`k8s-validation`).

### Parsed when the bundle is built, drawn by a walker

The glob imports each file with the `?help` query, and a small Vite plugin, `helpCorpus.js` beside
`vite.config.js`, answers it. The plugin parses the file with [marked](https://marked.js.org/), a
devDependency with no dependencies of its own, and hands the app the result as plain data: the glob
gets `{ title, titleId }`, and `virtual:help-corpus` every file's `tokens` (below). `title` is the
text of a leading `# ` heading (the guides have one, the page files do not), and the tree leaves that
heading out because the drawer's title shows it.
At runtime `HelpMarkdown.jsx` walks `tokens` into React elements. The parser never reaches the
bundle (after `npm run build`, `dist/assets/*.js` has no `markedjs`), and nothing in the app uses
`dangerouslySetInnerHTML`, so there is no HTML sink for the next thing to be piped into. Vitest
runs the same plugin, so the suites see what the bundle sees.

**What the walker draws** is the list in `src/help/syntax.js`, which the plugin, the walker and the
drift check share. The tree's shapes:

| Node | Shape |
| :--- | :--- |
| Text | a plain string; a line break inside a paragraph is a space |
| Heading | `{ type: 'heading', depth, id, children }`: `##` is an h3, one level under the drawer's title |
| Paragraph; a tight list item's text | `{ type: 'paragraph' \| 'text', children }` |
| List | `{ type: 'list', ordered, start, items }`, each item an array of blocks, so lists nest |
| Code block | `{ type: 'code', lang, text }`, drawn with a Copy button (`utils/copyText.js`) |
| Quote | `{ type: 'blockquote', children }` |
| Table | `{ type: 'table', align, header, rows }`, each cell an array of inline nodes |
| Rule | `{ type: 'hr' }` |
| Inline | `{ type: 'strong' \| 'em', children }`, `{ type: 'codespan', text }`, `{ type: 'br' }` |
| Link | `{ type: 'link', children }` with `help` and `anchor`, `repo` and `anchor`, or `href` |

A table and a code block scroll sideways inside the panel rather than widen it, and each is
focusable so a keyboard can scroll it. **Anything else stops the build**, `npm run dev` and the
suites, with the file and line: raw HTML, an image, a task list, strikethrough, an HTML entity
(GitHub draws `&amp;` as `&`, the walker would draw it as typed), or a link the panel cannot follow.
Drift check 108 finds the same without a build. Before the walker, an unsupported construct
rendered as its own source text, a defect the reader saw and the author never did.

**Heading ids are GitHub's.** A heading's id is GitHub's slug of its text, with `-1`, `-2` for a
repeat, as check 1 computes it, so a `#anchor` that works on GitHub works in the panel. The element
carries `id="help-<slug>"`, prefixed so it cannot meet an id of the page's, and `data-heading="<slug>"`,
which the panel scrolls to.

**Links.** Each is resolved against its file's folder, as GitHub resolves it (`resolveLink()` in
`syntax.js`):

- **To another file of `help/`**, or to `#heading` in the same one: it opens in the panel, at that
  heading. It is a `HelpLink`, an `<a data-help>` (below).
- **To anything else in the repository** (a component README, a chart file, a workflow, `docs/`): it
  opens on GitHub at the release this bundle was built from, in a new tab. A relative link would
  resolve against the dashboard's routes and 404. `src/help/links.js` names the ref: the tag `v<x.y.z>`
  when `VITE_APP_VERSION` is a release's version, and `main` for anything else (`git describe` output
  with commits after a tag, a dirty tree, no version). The repository is `GITHUB_REPO_URL`.
- **To another site**: a new tab.

The last two need the internet, which a shopfloor network often does not have, so `OnlineLink` marks
them: a globe and the word *online*, and an `aria-label` that says it opens a new tab and needs the
internet. Never a `title`. A local address, such as the laptop's `http://app.localhost` that the
install guide names, needs no internet and is not marked. Drift check 109 holds every link in `help/` to a file and heading that
exist, and `help/README.md` to listing every page exactly once.

### The trees are fetched once the first page is drawn, then kept

**Help must open when the connection has failed.** A person whose connection has failed is the one
who needs help, so the panel cannot wait for the server when it is opened. It need not be in the
bundle for that, though. Help was most of the entry chunk, about 1,050 kB of its 1,248, sent again
by every release whatever it changed.

**So the titles are in the bundle and the trees are not.** The plugin writes every file's `tokens`
to one file of its own, `assets/help-<hash>.json`, named by its content, so a release that changes
no help sends none. `prefetchHelp()` (`main.jsx`) fetches it once the browser is idle after the
first page is drawn, and `JSON.parse` reads it, five times faster than the same data as a script.
The trees then stay in memory for the page's life, so help opens with the server unreachable.
nginx sends the file gzipped (277 kB) and the browser keeps it a year (*Configuration*, below).

- **Opened first**, the panel says *Loading help…*. If the trees did not arrive, it says so and
  offers **Try Again**; opening the panel again tries too. The titles, the drawer's title and a
  link's target (`helpTarget()`) need no trees.
- **The top bar's search** shows no Help group until the trees are in. Opening it fetches them if
  the first fetch failed.
- **A fetch, not a dynamic `import()`.** The HTML standard as written, and WebKit, keep a failed
  module import for the page's life, so Try Again could fail without asking the server.
- **The build checks the file against the glob.** The plugin walks `help/` for the trees, and a file
  that one has and the other lacks stops the build.
- **Under `npm run dev` and vitest** the plugin hands over the text inline (`inlineCorpus`), so
  there is no file to fetch. A suite that reads the trees first awaits `loadHelp()`.
  `__tests__/helpLoading.test.jsx` runs the build's path, with `fetch` answering for the server.

### Home, Back and search

The panel opens on the page's help, which follows the page as the person moves between tabs. Over
it, a search box, then **Back** and **Home**, two equal buttons sharing one row. They are a drawer's
pair of actions (`.context-buttons`, each a `.context-action`), kept two to a row at every width.
A view is the page's help, a file at a heading, Home, or the search results (`HelpBrowser.jsx`).
Back steps through the panel's own history, not the browser's: the panel is not a route. A view
Back returns to gets its scroll position back. A view sent to a heading is scrolled to it again once
`document.fonts` is ready, unless the reader has scrolled since: text drawn before the web fonts
arrive reflows when they do, and moves the heading. On the first view Back is greyed and
`aria-disabled`, as the Audit Trail drawer's step buttons are, so its tooltip, "Nothing to go back to
yet", shows to the pointer and the keyboard. Closing the panel forgets the history, so the top
bar's **?** always starts on the page's help.

**Home** is the panel's start page. It draws `help/README.md`'s own tree, after a link to this
page's help. A page added to that file is in the panel in the same section and order, with nothing
else to edit. Help for another language (#446) would be another set of files, and Home and the
search follow whichever set is loaded.

**A breadcrumb says where a document sits**
([#1832](https://github.com/Harri-Llewelyn/Aber/issues/1832)). It takes the panel's subtitle line,
under the title, which stays the document's name: *Home › Site › Installing Aber*.

- **The trail is the document's place, not the path taken.** It is the same however the document was
  reached, and Back keeps the way taken. `helpSection()` (`src/help/index.js`) names the place. A
  page's own help is under *This page* while the person is on that page. Any other file is under its
  folder's section, *Site*, *Guides* or *Pages* (`src/help/sections.js`). Drift check 741 holds each
  folder to a section, and each section to a `##` heading of `help/README.md`.
- **Home opens Home, and a section opens Home at its heading.** A section is a heading on Home, not a
  page of its own. On Home the trail is *Home* alone, and on the search results *Home › Search help*.
- **The last crumb is the document**, as plain text with `aria-current="page"`. Each crumb before it
  is a link, with the help window's address as its `href`, so Ctrl-click opens it in a new tab.
- **One line at every width.** The crumbs before the last keep their width. The last is cut and
  slides, as cut text does (`OverflowText`), and the title above it names it whole.
- **A breadcrumb to assistive technology:** a `nav` labelled *Breadcrumb* round an ordered list. The
  `›` between crumbs is hidden from a screen reader.
- **The help window draws it under its title, and the help dialog over its search box**, having no
  subtitle line. The **Home** button stays beside Back. It is a large target that never moves, where
  the crumb is small text.
- **`Breadcrumb`** (`components/common/Breadcrumb.jsx`) is shared, the dashboard's first, so a later
  trail reuses it.

**Search** covers every heading of every file in `help/`, and every block of prose under one: a
paragraph, a list item, a table row. `src/help/searchIndex.js` builds the index from the trees the
first time it is asked for once they are in, so the corpus's text ships once. The matcher is written by
hand: lower case, split on anything that is not a letter or a digit, every term must start a word
of the entry (prose is read with its heading's words). It gives one result per heading, ranked
heading matches first, then prose; within each, the current page's first; then reading order. The
panel shows the first 20, as *heading · page* with the prose that matched. Choosing one opens the
file at that heading. The index and the matcher are exported for the top bar's search:

| Export | What it is |
| :--- | :--- |
| `helpIndex()` | every entry, `{ file, page, id, heading, kind, text }`: `file` a key of `HELP_FILES`, `id` the heading it sits under (`''` before the first), `page` the file's title, `kind` `'heading'` or `'text'`; none before the trees are in |
| `searchHelp(query, { currentFile, limit, index })` | ranked results, `{ file, id, heading, page, kind, snippet }`; `limit` defaults to `HELP_RESULT_LIMIT` (20) |
| `helpTerms(text)` | the matcher's split, for highlighting |

**The top bar's search has a Help group** (`GlobalSearch.jsx`). It calls `searchHelp` on the same
index, ranked for the open page's help file, and shows at most five results (`HELP_GROUP_LIMIT`),
so a common word leaves room for pages and records. The panel's own search lists the rest. The
group sits after the pages, cards and settings and before the records, under a Help label, and
waits for two characters as the name search does. A row is the heading, with the title of the page
or guide it is in beside it (none when the heading is that title). The arrow keys and Enter walk it
like any other row. Choosing one calls `openHelpAt(file, id)` and closes the search. The panel
opens itself on that call, so `App.jsx` needs no wiring for it.

**The top bar's search finds its records with `find_entities()`** (0321), by a name or an id, as
[the Entities page](#the-entities-page-lists-every-kind-and-finds-any-id) does, with people from the same
`useLocalEntities()`, read as the bar first opens. It asks from two characters, once typing has rested 180 ms.
`shortlist()` orders them: a whole id, a whole name, the start of an id, part of a name, and in service
first among equals. It keeps 10 of a kind (`RECORD_KIND_LIMIT`), and asks the database for no more of each
(`p_per_kind`), so one request answers and four hundred devices leave room for a cell. The browser
orders them again, with people's rows. A row opens `recordUrl()`: its own page while the rail has that page,
else `/entities?find=<id>`. An id adds *View in Entities* and *Find This ID in the Audit Trail*, whatever it
names; a text is one by its shape (`isIdShaped()`) or by what it found (`idFoundBy()`). The trail is handed
the record's own id for a further id of one record, since its search does not read every further id. Nothing
moves as the records arrive: they are last, the two id rows come with them, and the highlight follows its row
by key. Until the answer is in, the last answer's rows that the new text names as well stay. With 4,950
devices and 2,000 tombstones, the records were in 250 to 310 ms after the last key, however broad the text.

### Opening help from anywhere

- **From code:** `openHelpAt(file, headingId?)` in `src/help/openHelp.js` opens the panel at a file
  (`'guides/tutorial'`) and heading. While the panel is open it is a step Back returns from. It
  returns false, and does nothing, for a file the bundle does not carry.
- **From markup:** a plain click on any `<a data-help="site/install">` or
  `data-help="guides/glossary#quarantine"`, anywhere in the app, opens the panel there instead of
  following the link. `HelpPanel.jsx` takes it at the document. Give the link a real `href` as the
  fallback; `HelpLink` (`components/common/HelpLink.jsx`) renders one, the file's address in the help
  window (`helpUrl(file, heading)`), which reads offline and in the dashboard's theme. A Ctrl, Shift or
  middle click, and a file the bundle does not carry, follow the href.
- **From inside a dialog**, by either route: a modal dialog makes the rest of the page inert, so the
  panel could be neither read nor reached. The help opens in a dialog of its own over that one,
  with the same search, Back and Home, and closing it returns to the dialog beneath.

### The drawer is `ContextPanel`

The same component the entity pages use, with `subject="help"` for its region label and close
control. It is a sibling of `.content` rather than of a page's list, so it survives a tab switch,
works on pages that have no drawer of their own, and cannot be unmounted by the page it describes —
`tabId` follows the active tab, so it re-reads as you navigate. Every drawer, this one included,
stays beside the page down to 800px wide; narrower, it slides over the page as a dismissible
overlay.

**One drawer at a time below 1440px.** From 1440px wide, help opens beside a page's drawer and the
flex row narrows the page between them. Narrower, help replaces the page's drawer:

- **Opening help hides the page's drawer without closing it.** The page keeps its selection, and
  closing help (its X, Escape, or the top bar's ?) shows the same details again. Escape closes the
  most recently opened drawer first, so with help opened second it closes help. The hiding is CSS,
  `@media (max-width: 1439px)` in `App.css`, and `display: none` also takes the hidden drawer out of
  the tab order and the accessibility tree.
- **Selecting a row, a pin or a lane while help is open closes help** and shows the details, rather
  than changing a panel nobody can see. A page's `ContextPanel` that opens or turns to another
  entity calls the App's `HelpDrawerContext` when `ONE_DRAWER_QUERY` matches. The help drawer sits
  outside that provider. The query and the media query must agree; `contextPanel.test.jsx` checks
  that they do.

**The help drawer docks; a page's drawer floats.** Help belongs to the app's frame, like the rail,
so it is drawn as the rail's mirror: flush with the window's right edge under the bar, on the rail's
`--bg-surface`, with one border on the page side and no margin, rounding or shadow. A page's drawer
belongs to the list beside it and stays a card, with its border, rounding and shadow. With both
open, the look is what tells them apart. Below 800px help is an overlay and keeps the shadow, as
the rail does when it opens over the page.

**Where 1440px comes from.** A drawer is `--context-panel-width`, `clamp(320px, 28vw, 560px)`. With
the rail collapsed (52px), the page's column is the window less the rail, the 12px gutter either
side of the page, and the page's drawer with its 16px gap. The docked help drawer adds no margin:
`W − 92 − 2 × clamp(320, 0.28W, 560)`. Between 1143px and 2000px that is `0.44W − 92`, which
reaches 500px at 1346px. A card in the column loses another 48px to its border and padding. The
Site Map card body measured 552, 411, 168 and 108px at 1600, 1280, 960 and 900px wide with both
drawers open, while help still had a 12px margin; docked, each is 12px wider. At 1440px the
column is 542px (Gateways, measured docked) and a card's body about 494px.

**The threshold stays at 1440px, though 1366px now clears 500px.** Two drawers on a 1366px laptop
would leave a 509px column and a card body of about 461px. That is 9px over the line, and a body
narrower than the 480px that 1440px was first chosen for. Moving the threshold would change what
the commonest laptop width does today, where help replaces the page's drawer, for those 9px. So
`ONE_DRAWER_QUERY` stays `(max-width: 1439px)`. The expanded rail (232px) takes 180px more at
every width; the threshold does not move with it.

**Pop out opens help in a window of its own**, so it stays in view while the person works: on
another page, below 1440px where a row's drawer closes help, or in Node-RED's or Grafana's tab. It
sits in help's header before the X, in ContextPanel's `headerActions` slot. No page's drawer has one.
It replaced Expand ([#1389](https://github.com/Harri-Llewelyn/Aber/issues/1389)), which widened the
panel to half the window and did nothing about those three. `HelpPanel` removes Expand's stored
choice, `aber_help_expanded`, as it is drawn.

- **An act, not a toggle.** It is "Pop out help", with the tooltip "Open help in its own window",
  and no `aria-pressed`. Its icon is a window with its title bar and an arrow (`IconPopOut`), not
  `IconExternalLink`, which marks a link to another site.
- **It opens what the panel shows.** That is the view, at the heading at the top of the panel
  (`headingInView()`), so a reader who scrolled to step 5 finds step 5. Scrolled to the end, where a
  late heading cannot reach the top, the heading the view was sent to stays the place while it is
  in sight. A page's help opens as its
  file, so the window stays on it while the person moves around the dashboard. The panel closes.
- **One window.** `openHelpWindow()` (`src/help/openHelp.js`) opens the address in the window named
  `aber-help` and brings it forward, so a second press loads into the same window. It opens 720px
  wide, Expand's width at 1440px, as tall as the screen, at its right-hand edge. The person can
  resize it, and the guides' tables get the width they are given. On a phone the browser opens a
  tab instead.
- **A blocked pop-up leaves the panel open**, with an error toast: *The browser blocked the help window*.
  `window.open` is not given `noopener`, because its handle is how a block is seen (null, or a
  window already closed). Both pages are this origin's, so `Cross-Origin-Opener-Policy:
  same-origin` lets the handle work (`nginx.conf`).
- **Help opened over a dialog has it too**, in Modal's `headerActions`. That dialog is a `Modal` of
  size `lg`. Pop out closes it and leaves the dialog beneath. A block is said in the help dialog's
  error box, because the toasts are behind an open dialog.
- **The ? and a page's help links still open the panel while the window is open** (decided on
  2026-12-03). The window keeps what the person chose to keep there, and a link they select on a
  page does not move it.

**The help window is help alone** (`src/HelpWindow.jsx`, a root beside `App.jsx`). Its address is
the view: a file at `/help/<file>#<heading>`, a search at `/help?q=<words>`, and Home at `/help`, or
at one of its sections at `/help#<heading>`. `routes.js` builds them, and `viewAddress()` and
`addressView()` in `HelpBrowser.jsx` turn a view into one and back. An address it cannot read opens
Home.

- **`main.jsx` picks the root by the path.** A `/help` address loads `HelpWindow`, anything else the
  `App`, each by a dynamic `import()`, so each root is a chunk of its own. The App's modules create
  the Supabase client, which restores the session as it loads. So the window runs no App, and
  starts no session restore, realtime channel or query. The index page preloads the App's chunks,
  and a preload fetches a module without running it. It stays readable after a sign-out in the
  dashboard. Help is bundled and is the repository's public documentation, so it needs no session.
  A root whose chunk cannot be loaded offers Reload, as
  [a page whose file has gone](#a-page-whose-file-has-gone-offers-reload) does.
- **It draws the panel's `HelpBrowser`**, so search, Back, Home and links work as they do in the
  panel. It has no page of the dashboard, so Home has no *This page* section. Under the panel's header
  band, its own body scrolls, with the panel's insets.
- **The address keeps the place.** It follows the view, and the heading at the top of it as the reader
  scrolls, by `history.replaceState`: Back is help's own button, and a reload opens the same place.
  A second Pop out at another heading of the same file changes only the `#heading`, which the browser
  does without a reload, so the window takes a `hashchange` as a step to that heading.
- **Its title is the view's, then "Aber help"**, as *Installing Aber · Aber help*, so the taskbar
  tells it from the dashboard.
- **It follows the dashboard's theme.** `useFollowedTheme()` (`hooks/useTheme.js`) paints
  `aber_theme` and repaints on the `storage` event, which a change in any dashboard tab fires. It
  stores nothing.

**Wide content scrolls inside its own box.** A table or command wider than the panel scrolls
sideways in `.help-table-wrap` or `.help-code pre`. The inner shell holds the drawer's width, so
nothing on a help page can widen the drawer. A code token in a table cell breaks only where its
text allows, such as at a space or after a hyphen, never inside a word (`overflow-wrap: normal`).
With `anywhere` the tutorial's topic table fitted the docked panel by showing `NBIRTH` as `NBIR`
above `TH`. With `normal` alone a topic had nowhere to break, so the table scrolled and its *What
it is for* column started off-screen. So HelpMarkdown also puts a `<wbr>` after each `/` that ends a
segment of a code span in a cell: a topic wraps between its parts, and the table fits the docked
panel again. A `<wbr>` adds no character, so a copy is the text as written, and `//` is never split.

**Its contents are mounted only while it is open**, which the per-page drawers do not need to do.
The panel stays in the DOM so its width can transition, but a page of prose whose first line is the
page name put a second *"Devices"* into the document on every page — a duplicate for find-in-page
and for anything reading the document as text. `aria-hidden` kept it out of the accessibility tree;
nothing was keeping it out of the text.

**Icon and primary action.** `icon` (a node) is drawn before the title and hidden from assistive
technology; the title stays the accessible name. The first action marked `primary` is listed first
and highlighted; a later one marked `primary` renders as a plain action in its own position. A page
picks its primary in this order: setup while a gateway is pending; otherwise the destination where
one exists (a gateway's Launch UI); otherwise Restore when archived; otherwise Edit Details
(Propose a Change in propose mode).

---

## Toasts and the notification history

`showToast(msg, type)` (`hooks/useToast.js`) is the one call every page makes, with `type` one of
`success` (the default), `info`, `warning` or `error`. Each call puts a toast in the bottom-right
corner and records the same message in the history behind the bell in the top bar, unless it
passes `{ record: false }`, as an alert's toast does.

- **Three groups, and the group is not the severity.** Every message is in one group: **Info**
  (routine news, successes included), **Warning** (the dashboard's own failures and warnings) or
  **Alert** (a Grafana alert, firing or resolved, whatever its severity). `success` and `info`
  default to Info, `warning` and `error` to Warning, and a caller passes `{ group }` only to
  override that: `usePlatformAlerts` passes `'alert'`. The group picks the icon (`GROUP_ICONS` in
  `common/Toast.jsx`: `IconInfo`, `IconAlertTriangle`, `IconShieldAlert`, the firing partner of the
  pill's resting shield), and Info and Warning are the notification filter's groups. Alert has no
  filter, because alerts are not recorded (below). The type is still the severity: it sets the
  timer and the live region, so a critical alert (`error`) stays until dismissed and is read out
  assertively, and within the group it picks the icon's colour (`toastTone`): Info is `--accent`;
  Warning is `--danger` for a failure and `--warning` otherwise; Alert is `--danger` critical,
  `--warning` warning and `--success` resolved. A success has no tick: its words say it worked.
- **A calm card.** A toast is `--bg-card` with the plain `--border` and `--text-primary` text, like
  the panels it floats beside. Only the signal is coloured: the icon, and a 3px stripe on the
  leading edge (an inset `box-shadow`, as Carbon's low-contrast notifications draw it), both from a
  `signal-tone-*` class whose icon colour the history's rows share. Each tone clears the 3:1 an icon
  needs on the card (WCAG 1.4.11); the light theme's amber is the tightest at 3.19:1. The four types
  used to tint the whole card and set the text in the signal colour, so a failure was red text on
  red, and a critical alert looked like a failed save.

- **Each toast owns its timer.** Up to three stack, each keyed by its id; a fourth pushes the oldest
  off. A message already on screen is replaced, restarting its timer, rather than shown twice. The
  single slot this replaced let a second toast inherit what was left of the first one's 3.2 s.
- **How long it stays.** Success and info 4 s, warning 8 s, or the reading time if that is longer:
  1 s plus 60 ms a character, capped at 20 s (`toastDuration` in `common/Toast.jsx`). An error
  stays until it is dismissed. The pointer or focus on a toast pauses it, and leaving resumes it
  with at least 2 s left. Every toast has a Dismiss button. Escape is not bound to toasts, because
  it already closes the modal or drawer beneath them. Pause, dismiss and sticky errors are what
  WCAG 2.2 SC 2.2.1 (Timing Adjustable) asks for.
- **Announced.** `ToastStack` renders two live regions all the time, empty when idle, because a
  region inserted together with its first message is not announced: errors in `role="alert"`, the
  rest in `role="status"`. Each message is prefixed with its group in text only a screen reader
  reads ("Info:", "Warning:", "Alert:"), and a failure with "Error:" (`spokenPrefix`).
- **The history** (`common/NotificationHistory.jsx`) keeps the latest 50 messages, newest first. A
  repeat of the newest entry is counted on it rather than filling the list. The bell's badge counts
  the unread entries, is not rendered at zero, and takes the tone of the worst unread entry; a
  success leaves it neutral. Opening the list reads what it shows, dismissing a toast reads its
  entry, and a toast that times out stays unread. The list is a `role="dialog"` popover built like
  the alert pill's (`useEscapeKey`, `useClickOutside`): focus moves into it as it opens, and Escape
  or its close button hands focus back to the bell.
- **The filter.** Under the heading, sticky with it, a `SegmentedControl` offers All, Info and
  Warnings edge to edge (`fill`), sharing the panel's width. Each segment shows its icon and its
  name. Its count is in its tooltip and its accessible name ("Info, 3"), which starts with the
  visible word, so someone using voice control can say "Info" (WCAG 2.5.3, Label in Name).
  It is back on All each time the panel opens, because opening reads what the list shows: a filter
  left on would hide entries that opening then marked read. While a filter is on, only the entries
  on show are read (`markRead(ids)` in `useToast`), so one that arrives in another group stays
  unread until All is chosen. An empty group says so, and Clear still empties the whole list, which
  its tooltip says while a filter is on. The list's footer, its empty state and the bell's tooltip
  say that Grafana alerts are in the alert counter.
- **`common/SegmentedControl.jsx`** is one choice from a few as a pill: on its own a
  `role="radiogroup"` of `radio` segments, one Tab stop whose arrow keys move and choose (the WAI-ARIA
  radio group pattern); with `menu`, a `role="group"` of `menuitemradio` segments for use inside a
  `role="menu"`, where each is a Tab stop like the menu's other items and Left and Right move without
  choosing. Every segment draws its icon and its `label`; an option's `count` is said after the label
  in the tooltip and the accessible name. Inline in a row (the time window, History's and the Audit
  Trail's choices, the service token dialog) the segments sit in one outlined pill. With `fill`, as
  the account menu's two switches and the notification filter set it, there is no outline and no
  padding round the section: the segments share the pop-up's width equally between the section's
  rules, each as tall as a menu item (`.user-popover-action`), and the focus ring is drawn inside.
  In both the chosen segment has no outline of its own: it takes a sunken fill (`--bg-base`; on
  History's group head, which is `--bg-base` itself, the card's) and a 2px `--accent` bar along its
  bottom edge, so the choice is not shown by colour alone (WCAG 1.4.1). The bar is a border on
  `::after`, which forced-colours mode keeps where it drops a fill or a shadow. It clears 3:1 on the
  fill and on every ground the control sits on, in both themes (WCAG 1.4.11; `themeContrast.test.js`).
  Its icon takes the option's `tone`. Tooltips are the shared bubble (`common/Tooltip.jsx`): an
  option's `description`, tied by
  `aria-describedby`, as the Sidebar layout switch's segments are; otherwise the name with its
  count, which the label does not show; and none where the label says it all, as on the theme
  switch.
  An option with `unavailable`, the sentence that says why and how to lift it, is offered and
  refused: `aria-disabled`, not `disabled`, so it keeps its Tab stop and the arrow keys land on it
  (they choose nothing there). Its tooltip is that sentence, on hover and on focus. A press, Enter
  or Space calls `onRefuse(option)` and never `onChange`; the page says the reason where the person
  acted, as the time control does under itself (`segmented-option-unavailable` greys it as a held
  button is).
- **Where it is kept.** In `sessionStorage` under `aber_notification_history`, so it survives a
  reload and stays in that browser tab. It holds text only (the message, its group and its
  destination), and every read and write is wrapped so a blocked store degrades to memory. `App` clears it whenever the tab is left without a
  session (Sign Out, a sign-out in another tab, a rejected stored session), so the next person to
  sign in there starts with an empty list. Nothing goes to the server: most entries never touched
  it, and an unread state that followed a user between browsers would need a per-user table with
  RLS. Supabase Queues (pgmq) does not fit that either, because a queue is single-consumer and
  cannot fan one event out to several signed-in users.
- **Alerts are toasts only.** `usePlatformAlerts` passes `{ group: 'alert', record: false }`
  for a firing and a resolved alert. The toast shows, with the Alert group's icon and colour and a
  link where `alertToastUrl()` says, which is where the counter's row leads: the alert's own page
  if the viewer may open it, else its device's or gateway's drawer, else its rule on Automations ›
  Built-in. Nothing is recorded, so the bell's badge never counts what the alert
  counter already counts. `readStoredHistory` drops any Alert entry a tab stored before this. The
  counter shows what is firing now. History's Alerts tab, linked from the counter's footer
  (**Alert history**), is the record of what fired and cleared, including an alert that came and
  went while nobody was looking, from every writer ([History's Alerts tab](#historys-alerts-tab)).
- **A firing alert toasts its name only.** The summary can be several sentences with a SQL
  statement, which stacked as tall blocks, kept a warning up longer and was read aloud in full by
  the `role="alert"` region. The summary is in the alert counter's list.
- **The counter counts what nobody has acknowledged** (`common/AlertPill.jsx`, 0231). The pill's
  number, the tab title and the favicon count the firing alerts with no acknowledgement
  (`unacknowledgedAlerts()` in `utils/alertAcknowledgement.js`, which `App` passes to the title and
  the favicon). The list keeps an acknowledged alert, after the others, with a hollow dot, a tick and
  who acknowledged it, when, the reason and the note.
- **An alert is acknowledged in its drawer, not in the counter** (#1728). The counter keeps the
  state, not the act: each row leads where its alert is acknowledged, and its foot says so. A
  device's or a gateway's drawer, a machine identity's, and the Capture page narrowed to a job draw
  one `AlertBanner` per alert; an automation's drawer and a built-in rule's list theirs in
  `FiringNow`, as does the Built-in tab's notice for a rule a site wrote, which is where a platform
  alert, the playback worker's and one whose subject matched nothing are acknowledged. A job's alert
  leads to its rule for a viewer who cannot open Capture, such as an Operator: the counter's row, the
  toasts and the desktop notification all ask `canOpen(page)`, which App answers from the pages the
  role may open (`canOpenPage`). `anAlertLinksWhereTheViewerMayGo.test.jsx` holds them to one
  answer. Each banner and row ends with
  `AlertActs` (`common/AlertActs.jsx`): **Acknowledge** opens `AcknowledgeAlertModal`, a reason from
  the closed set, unchosen to start, and a note Other requires; **Withdraw** asks first, and is
  offered to the acknowledger, a Shopfloor Manager and an Administrator. Both write an Audit Trail
  row, so each ends with a success toast that is recorded and links to what the alert is about
  (`alertSubjectUrl()`). App provides `AlertActsContext` around the pages, `{ alerts, userRole,
  userId, showToast, canOpen }`, so every surface reads the counter's live rows: a firing-now row shows its
  alert's state as the banner does, and no page reads alerts again for it. Another person's
  acknowledgement arrives as an `UPDATE` on `platform_alerts`, which the counter's subscription
  already carries. `everyAlertIsAcknowledgedInItsDrawer.test.jsx` follows each kind from the
  counter to its surface: every `entity_type` the table admits, the job rules, the worker, an
  automation's fingerprint, a site's rule and every built-in rule. The pages draw the *Alert
  acknowledged* state from `alertIndex()` (`utils/alertSubjects.js`), where an unacknowledged alert
  outranks any acknowledged one. The acknowledger is named by display name with their email as its
  tooltip, else by email (`PersonName`, `acknowledgerName()` in `utils/alertHistory.js`), the same on
  every surface. `usePlatformAlerts` reads the names once for the whole list and gives each
  acknowledged alert its `acknowledged_by_name`, so the counter, the banner and the Devices and
  Gateways tables read the same.
- **A suppressed alert is not counted and colours nothing** (0240). `platform_alerts_active` says
  whether a suppression window covers each alert as it is read, with the window's reason and end.
  `countedAlerts()` (`utils/alertSuppression.js`) leaves acknowledged and suppressed alerts out of
  the pill's number, the tab title and the favicon, and `alertIndex()` leaves a suppressed one out,
  so no pin, chip or row colours it. The list keeps it, after the acknowledged ones, with a muted
  ring struck through, a crossed bell, "Suppressed until" its end, and the reason under it. **A
  window's start and end write nothing**, so `usePlatformAlerts` reads again a second after the
  nearest end of a window that covers an alert, or start of one still to come (`nextSuppressionChange()`),
  and at least two seconds after a read, so a clock ahead of the server's asks again until the
  answer changes. An alert whose window ends while it fires toasts as if it had just fired; a
  suppressed alert toasts neither firing nor resolved. A drawer that schedules, changes or ends a
  window calls `requestAlertsRefresh()`, so this tab reads at once; another tab learns of an early
  end at its next reconcile. The windows table is not in the realtime publication.
- **A message links to what it is about, inside the dashboard.** `showToast(msg, type, { to })`
  takes a destination as text: a path from `routes.js`. It is stored with the history entry, so the
  toast's message and the list's row are both links (`MessageLink` in `common/Toast.jsx`), each a
  `RouteLink`: a plain click navigates in place, and Ctrl-click or a middle click opens a new tab.
  Following a toast's link dismisses it; a plain click on a row's link closes the list. The tooltip
  names the page and tab (`destinationTitle`). `isSafeDestination` checks `to` as the message comes
  in and again as the history is read back: one leading `/` (never `//`), and no space, control
  character or backslash, which browsers strip or read as a slash. Anything else is dropped and the
  entry stays plain text, so no message, new or stored, leads outside the dashboard: not to another
  site, not to Grafana, and never as a `javascript:` link (`__tests__/toastLeadsInside.test.jsx`).
  A platform alert opens its rule's entry on Automations › Built-in, the one place that links to
  Grafana. This replaced
  `onOpen`/`openTitle`, a function the history could not store; a firing alert's toast used to open
  the pill's list, and the pill no longer takes `open`/`onOpenChange` from `App`.
- **Every message about a record links to it** (#1019), because the list is read later, from any
  page: "Cell 'Bay 3' created" is a link to the cell however long after the save it is read. So a
  message names its record ("Cell created" would be no help in the list), and passes `to` from
  `routes.js`: the record's page with its drawer open (`cellUrl`, `areaUrl`, `deviceUrl`,
  `gatewayUrl`, `schemaUrl`, or `entityUrl(type, id)`), a proposal on Approvals (`proposalUrl`,
  which `proposalNotice` in `utils/proposeFromForm.js` builds with the message), a metric
  (`metricUrl`), a setting (`settingUrl`), a capture's subject (`captureSubjectUrl`), a backup run
  (`backupUrl`), a person or a machine identity on Access Control (`personUrl`, `identityUrl`). A
  plan attached goes to the area on the Site Map (`siteMapAreaUrl`), where it is drawn. A platform
  alert goes to its rule's entry on Automations › Built-in (`builtInAlertUrl`; [The Built-in tab](#the-built-in-tab-lists-the-alerts-aber-raises-about-itself)),
  and an automation's, which has none, to its device. A
  device new to the Quarantine queue goes to
  `tabUrl('devices', 'quarantine')`, and an AAS export's warning about metrics with no semantic id
  to `unmappedMetricsUrl()`, which `App` passes only to a reader who has the Metrics page. An
  arrival at an archived device or gateway turns the list's lifecycle filter to All, as Cells and
  Areas already did, so the record is in the list as well as the drawer. What links nowhere: a
  record that is gone (a permanent delete, a discarded draft, a rejected quarantined device, a
  deleted capture), a file (downloads and exports), the clipboard, the person's own password, and
  a failure of what was just tried, since the person is still on the form; a failure whose fix is
  elsewhere still links there. `__tests__/notificationLinks.test.js` reads every `showToast` call:
  one that is not an error passes `to`, or is in its `NO_LINK` list with the reason.
- **A refusal for want of MFA links to Profile › MFA, from any page.** While Settings requires MFA,
  the database, the edge functions and the gateway's consent step refuse a manager or an
  Administrator whose session gave no code with one sentence, `MFA_REQUIRED_MESSAGE` in
  `utils/secondFactor.js` (mirror check 60). `showToast` recognises it (`destinationOf` in
  `hooks/useToast.js`): an error or warning carrying it, given no `to`, links to `MFA_TAB_URL`. So
  no page recognises it itself. A form's own inline error shows the sentence as text.
- **Every action that writes an Audit Trail row ends with a success toast** (#1316), so the bell
  lists it as well as the trail. Save Turn, Show Credential, a capture's Download, Prepare replay
  lanes and your own display name's Save each toast, as every other audited action does. It is one
  toast for each action, however many rows it writes: Add Person writes two and toasts once, and
  publishing a schema toasts once for all its devices. The type is `success`; one chosen at run
  time may be `info` when nothing changed, as Cancel's is for a backup the service already took.
  `__tests__/auditedActionsToast.test.js` reads what writes the trail from the migrations: the
  functions that insert into `audit_trail`, the tables whose triggers do, and the functions and
  edge functions that write those. It finds each `api.js` method and route that reaches one, and
  requires each call of it under `src/` to reach a success `showToast` after it, in its own
  function and outside a `catch`. `TOASTED_BY` names a call whose toast is made by the code it
  hands over to, such as the Profile row a hook returns to, and `NO_TOAST` an exception with its
  reason: OAuth consent's Allow, which leaves the dashboard. Rows nobody writes from the dashboard
  (the backup service, the cron, ingestion, a machine's edge function) have nobody to toast to.
- **It is not the alert pill.** The pill says what is firing now, and its count is a reason to act;
  it drops when the alert resolves or a person acknowledges it. The history says what the dashboard
  said, and its count drops when the list is opened. One badge cannot follow both: if opening the
  list cleared it, a critical alert still firing would vanish from the bar, and if it did not,
  routine messages would add to the alarm's number. So each counts its own, and an alert is counted
  once, by the pill.

### A firing alert can raise a desktop notification

For a person who turned it on (Profile › Notifications), a dashboard tab raises a browser
notification as an alert starts firing. It is not a toast and not a message: nothing is queued and
nothing is recorded, and with no dashboard tab open nothing arrives. `hooks/useDesktopAlerts.js`
returns `sync(rows)`, which `usePlatformAlerts` calls with every read of `platform_alerts_active`,
so a notification has the visibility the alert counter has and follows the same set.

- **One notification per occurrence, when it starts firing.** An occurrence is a row, by `id`: new
  to the tab since its last read, or out of a suppression window while still firing, as the toast
  decides it. The first read, a refresh, a Grafana repeat (the webhook upserts the same row) and a
  dismissed notification raise nothing. Turning the setting on raises nothing for what is already
  firing. `tag` is the id, so a second open tab's notification replaces this one's instead of
  stacking; the shared tag is the specification's, and has not been tried in every browser.
- **It closes with the alert.** When the occurrence resolves, is acknowledged or becomes suppressed,
  and when the person turns the setting off or the dashboard closes. An acknowledged or suppressed
  alert raises nothing, so a withdrawn acknowledgement raises nothing either.
- **What it says.** The title is the alert's name. The body is the severity in words, then the
  subject and where it is: *Critical on device Press 4, in Machine Shop › Cell 3.* The name and
  place are read for that one alert (`api.readAlertSubject`), for at most two seconds, and the
  Sparkplug id stands in when they cannot be. No value from the summary: those are in the counter.
  The icon is `/favicon.svg`; a browser that draws no SVG icon shows its own.
- **A click opens the alert where the counter's row and the toasts do.** It
  focuses this window, then opens the page `alertPage()` names, such as a machine identity, a
  capture job or the automation that raised it, if the person may open it (`canOpen`); else calls
  `showDevice` or `showGateway` with the Sparkplug id, at the asset's own address; else opens the
  rule's entry on Automations › Built-in, in this tab (`alertOpener` in
  `utils/desktopNotifications.js`).
- **The browser asks once per session.** A person with it on, in a browser that has not been asked,
  is asked at the first click or key press, the gesture Firefox and Safari require; the tab keeps an
  Allow Notifications button for when they dismiss it. Nothing is asked where the browser cannot raise one.
  The tab remembers that it asked, with a constant in session storage and nothing of the person: who
  is signed in is held in memory only, so a reload keeps the answer, while signing out or another
  person's id clears it and the next person is asked. Nothing derived from the session (an id, an
  email, a token) is written to browser storage.

---

## Theming

Colours come from **CSS variables in `App.css`** (`:root` / `[data-theme="light"]`). There is no
Tailwind in this project. Prefer `.card`, `.form-control`, `.form-label` over inline colour styles.

Three rules that were each learned from a real bug:

- **Write a colour only in the two theme blocks.** Every other rule, and every `style={{…}}`, takes
  a token: `var(--warning)`, a tint token (`--success-tint`, `--warning-tint`, `--danger-tint`, or
  `--accent-dim` for the accent), or a tint of a token,
  `color-mix(in srgb, var(--warning) 12%, transparent)`. 47 rules once wrote the dark theme's colour
  with an alpha, so the light theme tinted its badges, chips and toasts in the dark theme's colours.
  `colourLiterals.test.js` fails on a hex, `rgb()`, `rgba()` or `hsl()` value outside the two
  blocks, in any other stylesheet under `src/`, and in any inline style. A token whose value holds
  `var()` resolves on the element that declares it, so a tint token is declared in both blocks.
  `themeContrast.test.js` reads each tint from the rule that paints it and measures the text on it
  in both themes.

- **A floating surface needs an opaque background.** A toast floats over arbitrary content, so its
  `rgba(…, 0.15)` tint once composited against whatever table was underneath. A toast is now an
  opaque `background-color: var(--bg-card)` with no tint at all, and the bell's unread badge paints
  its tint as a `background-image` over that same opaque colour. **Never fold the badge's into the
  `background:` shorthand** — that resets `background-color` and brings the transparency straight
  back. `themeContrast.test.js` asserts the toast's opaque base and both halves for every badge tone.
- **Do not give `var()` a hardcoded fallback.** The sign-in card rendered white-on-white in light
  mode because it referenced `--text-main` / `--bg-main`, neither of which exists; the fallbacks
  made the typo look correct in dark mode and fail silently in light mode.
  `authScreenTheme.test.jsx` now asserts that every variable referenced in `App.jsx` is one the
  stylesheet defines.

**A panel that opens from a button points at it.** The alert list, the notifications, the account
menu and the Filters panel share one radius (`--radius-sm`), one shadow
(`--shadow-popover`) and one arrow rule (App.css, *Popover arrows*): a 10px square turned 45°,
centred on the panel's border on the side that faces the button, so the outline runs on into the
point. It is pure CSS, as each panel's position is already known: a placement library such as
Floating UI would add only what these panels have. The arrow is the wrapper's `::after`, shown with
`:has(> panel)` while the panel is open, because the alert, notification and account panels clip or
scroll their own overflow; the Filters panel clips nothing and draws its own `::before`. The top-bar
arrows point up from `left: 50%` of the wrapper, so they follow the pill as its count widens it. The
account menu is `position: fixed`, and so is its arrow: it points left from the panel's left border,
60px or 240px, 65px above the window's bottom, the centre of the account row over the foot's
padding and its 34px Collapse all tabs row. Change the foot's padding or its rows and that number
moves with it. The Filters panel, and the time window's in the same frame (`ToolbarPopover`),
is shifted to stay inside the window, so `ToolbarPopover` sets `--arrow-x`, the button's centre from
the panel's left edge, and the arrow stays over the button. `popoverArrows.test.jsx` holds the rules
to these numbers; jsdom lays nothing out, so screenshots are the check that they line up.

---

## Table and Row Conventions

- **A list page's table fits its card at every width** (#1671). Nothing scrolls sideways: a column
  the card has no room for is hidden, and the row's drawer, which has every field, shows it. The table
  takes `table-fit` (`App.css`), which makes its `.table-wrap` a container, so the steps below are
  read from the card and not the window: a drawer opening or the rail closing is a narrower card.
  - **A column marked `fit-N` needs a card of N px**, and is hidden below it, header and cells alike.
    The steps are 1400, 1280, 1100, 880, 700 and 520: the cards a 1920, 1366 and 600px window give,
    rail open or closed, drawer open or closed. The chevron moves to the last column shown.
  - **The name, the status and the page's key column stay.** An id column (`fit-id`) takes a fifth
    of the card, and its `CopyableId` is cut to it, ending in an ellipsis; its tooltip and the drawer
    have the whole of it. Below 520px an id goes to the drawer too: a cut id would show three
    characters.
  - **Every row of a table is one height, at every card width** (#1770). The name column (`fit-name`)
    takes a quarter of the card, and a third below 520px: at a 342px card a quarter showed six to eight
    letters of a name, a third shows eleven to thirteen, and a chip column beside it still has room for
    a chip and its "and N more", where two fifths left it the count alone (#1803). The name and its
    description are a line each, cut with an ellipsis
    that slides on hover or focus (`OverflowText`), and what follows the name on its line (Archived, a
    lock, Derived) stays whole, no taller than the text (`.fit-name-line`), after the name's four
    letters; under 520px a tag with an icon (Archived) is its icon and Derived its letter, the
    word still its text and its tooltip saying what it means. A person's picture (`PersonPicture`)
    comes before the name, outside the cut, no taller than the text. Any other text is one line,
    cut to the room its column is given (`.cut-line`); a chip column is one line (`TagList`'s `line`),
    a line of text high when its chips are badges; badges beside a status are one line (`.badge-line`),
    and so is a badge alone in a cell, a type, a state or a severity: its border makes it about a
    pixel taller than the text.
    The Devices tables' Status is such a line of badges, a firing alert first, then the state and the
    findings (Gateways' status line puts its alert first too): at a 342px card a state, an alert and both findings are wider than the room the name
    leaves, and the line has room for one badge and "and N more", which opens the device's drawer. A row's button (End, Revoke, Delete) takes no more height than a line of
    text, so a row with one is no taller than a row without. A cell takes two lines only where it takes
    them in every row: a time's date then its time, Gateways' status then its heartbeat, a Backups
    run's When and Status, a stored capture. A second line that some rows have (a description, a
    warning, why an export failed) is kept, empty, in every row while any row has one. Gateways goes
    below 1100 on Areas and Cells, so at 1366 with the drawer open the Devices column has room for a
    flagged chip, cut, and its "and N more".
  - **Text never widens its column**: a name is cut to its share and any other text to the room left,
    so no word breaks inside itself. Anything else a cell draws breaks anywhere rather than widen it.
    Below 880px the cells close up to 8px, and below 520px a table with no group rows wraps its header
    labels.
  - **A table with a grid of its own** (the Metrics tables' colgroup) hides its `<col>` with the
    column and narrows the columns left in the same steps (`.metric-col-*`), so its tabs still line up.
    When Description goes, the name takes what it left.
  - **A table with group rows** (Metric Catalog, Entities) keeps a hidden column in its grid at no
    width, out of sight, rather than taking it out: a group row spans every column, and a column taken
    out leaves the span a phantom one at the end, which takes the room the others should have. A cell
    kept so gives back the padding a wider step gave it for the chevron or the sort arrow, or its column
    would stay a blank strip.
  - **The tables outside the list pages that read as lists follow the rule too** (#1803): Entities,
    Approvals, Access Control's six, History's Alerts, Blueprints, Built-in alerts, and Profile's Sessions, Allowed
    Apps and MFA, which People's and Apps' drawers draw too (`SessionsTable`, `AppApprovalsTable`).
    Each takes `table-fit`, a name in `fit-name`, every other text one line, and the steps in the
    table here. Where a row opens a drawer, a column goes to it; where a row opens nothing, the name and
    what the row is for stay, and the rest go at a narrow card, what another place also says first. A
    broker credential's issue date is in its badge's tooltip, and Built-in alerts send their columns to
    the drawer by the card's width, as a list page does, rather than dropping five whenever it is open.
    System › Logs is a row per line, its time whole and its message's first line cut, with how many
    lines follow; the row opens the line's drawer, with the whole message as written and Copy Line.

    | Where | Table | Row opens | Stays | Hidden below 1400 | 1280 | 1100 | 880 | 700 | 520 |
    | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
    | Entities | Active | its drawer | Name, Second IDs | | | | | | UUID |
    | Entities | Archived | its drawer | Name, Auto-Purge | | | | | Archived At | UUID |
    | Entities | Retired | its drawer | Name, Retired At | | | | By | Historian ID | UUID |
    | Approvals | proposals | its drawer | Subject, Status, When | | | | Change | Field(s) changed | |
    | Access Control | People | its drawer | Person, Role, Status | | | | | Last signed in | |
    | Access Control | Apps | its drawer | App, Registered, People | | | | Sends people back to | Type | |
    | Access Control | Broker credentials | nothing | Gateway, Credential | | | | Type | Broker | MQTT username |
    | Access Control | Machine identities | its drawer | Identity, Holds | | | | Reaches | | Principal ID, Tokens |
    | Access Control | Broker accounts | nothing | MQTT username, Broker | | | | Roles | | Purpose, Actions |
    | Access Control | Broker roles | its drawer | Role, Access, Purpose | | | | | | Rules |
    | History | Alerts | nothing | Alert, Subject, Started | | | Duration | Acknowledged | Severity | Ended |
    | Automations | Blueprints | its drawer | Blueprint, Used by | | | Description | Inputs | | |
    | Automations | Built-in | its drawer | Alert, Severity, State | Evaluated by | Group | Hold | Subject | | Fires when |
    | Profile | Sessions | nothing | Where, Last active | | | | | | Started |
    | Profile | Allowed Apps | nothing | App, Allowed, Can read | | | | | | |
    | Profile | MFA | nothing | Name, Added | | | | | | |
    | System | Logs | its drawer | Time, Message | | | | | | Level, Copy |

  - **A key-value table keeps its two-line values**: a drawer's field table, such as a proposal's
    Field, Now and Proposed in its Approvals drawer or a change in the Audit Trail's, and a dialog's
    preview of one record, such as a device's configuration. Its rows are the record's fields, not a
    list. Settings' and Profile's settings tables are forms, a field and what it does a row, and stack
    below 1000px. An automation's recent firings, once a table on its own page, are a dialog's rows of
    one line each since its drawer replaced the page (#1727). A machine identity's tokens, in its
    drawer, are a list: one line each, and every row one height whatever its state (#1893). Revoke
    reaches further into the padding than a list's button, since the drawer's text is 12px, and
    Revoked or Expired stands on a `.badge-line`. A person's sessions, in their People drawer, are
    the same 12px text, and End reaches as far, so a row with End is a line of text high too.
  - `tablesFitTheirCards.test.jsx` holds each list page's table to the table below, and each table
    outside the list pages to the table above: its header and every cell of a column carry the same
    step, and the steps are App.css's. `tableRowsAreOneHeight.test.jsx` holds each one's name cell to
    `fit-name`, cut to one line, and every other text in a table outside the list pages to one line.
    Whether a table fits, and whether its rows are one height, is measured in a browser; jsdom lays
    nothing out.

  | Page | Table | Stays | Hidden below 1400 | 1280 | 1100 | 880 | 700 | 520 |
  | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
  | Gateways | gateways | Gateway Name, Status | | | Location | Type | Devices | |
  | Cells | cells | Cell, Area | | | Gateways | | Devices | |
  | Devices | Registered | Name, Status | | | Metric groups | Gateway | | Cell |
  | Devices | Quarantine | Reported Name | | Discovered At | Payload | | Gateway | Published ID, Actions |
  | Schemas | schemas | Schema Name, Version, Devices | | | | | Change Description | |
  | Metrics | Metric Catalog | Name, Units | Category | Standard | Description | Semantic ID | Datatype | |
  | Metrics | Deprecated Metrics | Name, Superseded By | Category | Standard | Description | Semantic ID | Datatype | Units |
  | Metrics | Derived | Name, Definition | | | Description | Kind | Units | |
  | Metrics | Uncatalogued | Name, Declared By | | | Devices | Last Declared | Datatype | |
  | Automations | automations | Automation, Enabled, Firing now | | | | Applies because | Last fired | Watches |
  | Capture | Gateways | Gateway, Stored capture | | | | Type | | |
  | Capture | Devices | Device, Stored capture | | | Gateway | Type | | |
  | Areas | areas | Area, Devices | | | Gateways | | Cells | |
  | Vocabulary | Imported | Vocabulary | | | Imported by, Imported | Concepts, In use | What it is, Version | Definitions |
  | Capture | Captures | Started, Subject, Status, Failure | | | | | Started by | Length |
  | Capture | Playbacks | Started, Subject, Status, Failure | | | | | Started by | Length |
  | Backups | runs | When, Status | Holds | Retention | Origin | Note | Off site | Size |
  | Cold Storage | catalogue | Chunk, State | | | | Object | Rows, Size | Range |
  | System | services | Service Name, Endpoint URL, Liveness | | | | | Service Type | Version, Reach |
  | Audit Trail | events | Time, Entity, Action | | | Changed fields | Who | Category | |
  | History | Device | Device, Cell, Area | | | | | | |
  | History | Metric | Metric, Unit, Devices | | | | | | |
  | History | Cell | Cell, Area, Machines | | | | | | |
  | History | Area | Area, Cells, Machines | | | | | | |

  Automations' rows open the automation's drawer, which has every field.
  History's pickers open no drawer, so every column stays: a name is a link to its charts, and the
  other columns are a line of chips or a unit cut to one line.
  A Quarantine row's name has one line of flags under it (why the device is held, a possible match,
  held again), each cut to its share; its Payload is one line of the metric names, and "and N more"
  opens the row's drawer, which lists them all, as Uncatalogued's Declared By opens its row's.
  A Captures or Playbacks row opens no drawer, so its Failure never goes: the column takes a share of
  the card, and the message is cut to it with an ellipsis that slides on hover or focus, its tooltip
  whole. A Backups run opens the run's drawer, which has every field; below 520px its Release button goes
  there too, and Status takes a share of the card, its outcome cut to it. A Cold Storage row opens its
  object's drawer, which has every column of the row.
  A System row opens its service's drawer (`ServiceDrawer`), with the endpoint's Open or Copy pinned.
  Its Endpoint URL is cut as an id is (`fit-id`), and the drawer has the whole address.
  Service Type goes first, since the tab already names the group; Reach, which says why an endpoint
  opens or copies, stays to 520px. Version goes there too: with the rail open, a 600px window's card
  has no room for a Version that reads *not recorded* beside the name, the endpoint and Liveness. Below
  880px the System tables' badges close up, and below 700px a header may take two lines.
- **Every table header, group band and section band is one opaque colour, `--bg-base`**, sticky or
  not. A tint (`--bg-glass`, or the card colour mixed with text) was tried and either vanished on a
  white card or showed rows through a pinned header. A header never takes an inline background.
- **Group and section headings pin to the top of their scroller** while their own rows are in
  view: `.table-group-row` (Metrics, Entities) and `.vocab-section-head` (Vocabulary). A group row sits below
  a pinned `thead` at `--table-head-height`, which `.table-scroll` and `.card-fill > .table-wrap`
  set to the header's fixed height (12px padding twice plus a 16px line, so keep header cells on one
  line). It works the same whether the scroller is a `.card-fill` card body or a `.table-scroll`.
- **A badge is one line** (`.badge`, `white-space: nowrap`). Its pill radius rounds a badge that
  wraps into an oval. A long label widens its column instead, or is split into several badges that
  wrap between them (`badgeOneLine.test.js`). Every badge is one height: a 1px border, transparent
  unless its variant draws one, so a row with a bordered badge is no taller (`badgeOneHeight.test.js`). A devices column has no summary of figures: each
  device is a chip whose dot says its state.
- **A row that opens a side panel has `row-selectable` and shows a chevron.** The CSS draws it on
  the row's last cell as a mask, reserving space on the right; a row without the class shows none.
  Row click opens the panel; a click on a button, link or input inside the row does not
  (`rowSelectHandler`).
- **A table can be sorted by its columns** (#801). The rows go through
  `useSortableRows(rows, columns)` (`hooks/useTableSort.js`) and each sortable header is a
  `<SortHeader sort={sort} column="name" title="…">Name</SortHeader>` (`common/SortHeader.jsx`).
  Its `title` is the column's hint, said once in the shared tooltip ([Tooltips](#tooltips)); a
  header that cannot be sorted takes one as a `ColumnHeader`.
  A click sorts ascending, a second descending, and a third returns the table to the order it had,
  which is left as it was: a table nobody sorts reads as before, and no header claims that order.
  - **Every sortable header shows its arrow at rest**: the sorted column its up or down arrow, the
    others a double arrow in `--text-dim` that steps up to `--text-primary` on hover or focus. A
    touch screen has no hover, and the arrow is what tells a sortable header from a plain one, so
    no rule hides it (`sortableTables.test.js`) and it holds 3:1 on the header's ground
    (`themeContrast.test.js`). A `ColumnHeader` has no arrow.
  - **A column sorts by what it means, not by its text** (`utils/tableSort.js`): `text` in natural
    order ("Line 9" before "Line 10"), `number`, `time` by instant, and `rank`, a number the column
    works out. A status ranks by its badge's colour, `severityRank(tone)`, so ascending puts red and
    amber first. Where a row's alert sits beside its status (Devices, Gateways, `AlertBadge`), a
    firing alert ranks first, then an acknowledged one, then the status (`statusSortRank()`); a status with a fixed order of its own (Cold Storage's export sequence) uses
    `rankIn(order, value)`. A column sorts on the value its cell shows, so a count column counts
    what the cell counts.
  - **An empty cell goes last** in either direction: Never, no gateway, a dash that stands for no
    value. A count of zero is a number, even where the cell shows it as a dash, so it sorts as 0.
    Rows that compare equal keep their default order.
  - **A column with no order between its rows is not sortable**: actions, an icon, a list of chips
    another column counts, or a value column whose rows are different metrics in different units.
  - **The sort is in the address**, `?sort=name` or `?sort=-name` for descending. A page shows one
    table per tab, so the key is always `sort`, and a tab change drops it with the other filters.
    A component that holds several tabs' tables passes `{ active: tab === '…' }`, so a hidden
    table neither reads the sort nor tidies away one meant for the table on screen. A table in a
    modal has no address and uses `useLocalSortableRows`.
  - **Groups sort inside themselves.** The Metric Catalog's and the Entities page's groups keep their order,
    and `useTableSort(columns).apply(rows)` sorts each group's rows.
  - **A table loaded a page at a time sorts on the server**, since a sort in the browser would sort
    only the rows on screen. Backups and the Capture page's Captures and Playbacks are the three.
    Each looks and behaves as every other table: the same `SortHeader`, the same `?sort=` and the same
    three clicks. It takes `useTableSort(columns)` alone, with `columns` naming what its read can
    order by (`BACKUP_RUN_SORT` and `JOB_HISTORY_SORT` in `api.js`), and passes the sort to the read.
    The read orders by a view's sort key (`0347`): the column with its empty cells last either way,
    then the list's own order, newest first, then `id`, so equal rows keep that order and a page
    boundary never repeats or skips a row. The rows are drawn as they arrive. Show more asks for more
    from the top in the same order, a growing `limit` rather than a cursor, which would need a cursor
    for every column. A key holds what its cell shows: a status ranks in `severityRank()`'s order
    (mirror check 190), and text compares in natural order (the `natural_sort` collation). A column
    the server cannot order by, such as a name resolved in the browser or a value worked out there,
    stays a `ColumnHeader`, and `sortableTables.test.js` says why. The Audit Trail's List view sorts on
    the server too, by Time alone, so it keeps its keyset cursor and reads oldest first through
    `audit_trail_page_ordered()` (`0348`; [The Audit Trail's views](#the-audit-trails-views)).
  - **The arrow hangs in the header cell's right padding**, so a sortable column is no wider than it
    was and the header keeps its one line. The focus ring goes round the label and the arrow. `sortableTables.test.js` lists every file that draws a
    table, with the reason each unsortable one keeps its order, so a new table cannot ship unsorted.
- **Row actions live in the details drawer.** Keep one or two primary actions visible in the row; the rest go in the drawer, which can also say *why* an action is disabled.
- **`common/TagList.jsx` collapses long tag lists**, with `priority` entries pinned ahead of the
  cut — the entry that matters most is not the one that sorts first. The Cells page pins an archived
  gateway; the Devices roster's Metric groups need no pin, since a finding is no longer in the list.
  An entry's `chip` is a `RecordChip`, drawn as it is. With `more`, the rest is one link to the page
  that lists them ("and N more", named "and N more devices" by its `noun`), not "+N": the Gateways,
  Cells, Areas and Schemas tables' devices open on the Devices page filtered to them. Metric groups
  are not records: the Devices roster draws each in its own case, as a `RecordChip` with no icon that
  sets the Metric groups filter to that group alone (`devicesInGroupUrl()`, `onNavigate`; the drawer's
  closes the drawer onto the list), and its "and N more" opens the device's drawer.
  - **`line` measures what fits.** The cell's width is watched (`useTrackWidth()`), and each chip's
    natural width and the widest "and N more" are read once off-screen (`.tag-list-measure`), again
    when the chips or the fonts change. It shows the whole chips that fit with room for the link, up to
    six (`chipsThatFit()`). The first chip may be cut to its least: all of it but its name, and four
    letters of that, as a probe in the chips' font measures them; below that, the count alone. Hidden
    chips are not drawn, so they are out of the tab order and not read.
    A column measured while a narrower card hid it (`fit-N`, `display: none`) read every chip as 0
    wide, so it measures again, once, when it first has a width (`tagListShownLate.test.jsx`).
  - **The cell's width is the table's, not the chips'.** The shown row adds nothing to its column
    (`contain: inline-size`), and an empty sizer asks the column for room for three chips at their
    natural width (one grid track, at least nothing and at most that), so what is shown never changes
    the width it was counted for. Before it is measured, and in jsdom, it shows three
    (`tagListOneLine.test.jsx` gives the widths).

---

## Error Handling

Async handlers invoked from `onClick` must terminate their own promise chain. `SchemaDetailModal`'s
`write()` demonstrates the case: `SchemasTab.handleSaveDraft` throws a refusal, so a failed save aborts
the publish that would otherwise activate a version whose edits were rejected. `write()` catches it and
shows it in the dialog's error slot, as it was worded. Nothing is toasted behind the dialog.

---

## Testing

Vitest with globals enabled and a jsdom environment. **462 test files** at the last count (2026-11-26).

The suite treats an unhandled promise rejection as a defect, not noise — Vitest reports them
separately and they can mask real failures.

A test waits for the condition it checks, not for a time. Use `waitFor` or a `findBy` query. A fixed
`setTimeout` wait passes on a quiet machine and fails on a busy one, and one long enough for the
busiest machine slows every run. When the rule under test is about a limit the page reads from
`../api`, mock the limit small in that test, as `historyAlerts.test.jsx` does for
`ALERT_HISTORY_LIMIT`, so the test does not render a thousand rows to check a line of text. No test
waits for a time now. A `setTimeout` or `setImmediate` in `src/__tests__/` fails the docs drift
check unless that check lists it with its reason.

Three cases come up. To check that nothing happened, follow the step that should do nothing with
one that does something, or run what is queued with `await act(async () => {})`. Where the test is
about a delay, fake the timer with `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })`,
move it on with `vi.advanceTimersByTime()`, and use real timers again before a `waitFor`, which
waits on a timer of its own. A page that `App.jsx` opens with `lazy()` is imported in `beforeAll`,
so compiling it is not a second for a `findBy` to wait out.

---

## Related

- [`../supabase/README.md`](../supabase/README.md) — the API this consumes, RLS, edge functions
- [`../ingestion/README.md`](../ingestion/README.md) — where device state comes from
