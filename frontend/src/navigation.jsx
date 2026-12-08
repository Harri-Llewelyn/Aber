import React from 'react'
import { PERMISSION_UUIDS } from './constants'
import { leadKey } from './utils/navSignal'
import { STANDARDS } from './utils/standards'
import { QUDT_LABEL } from './utils/qudt'
import { TEMPLATES_LABEL } from './utils/idtaTemplates'
import { pathSegments, pathSlug } from './hooks/useUrlState'
import {
  IconMap,
  IconLayoutDashboard,
  IconFactory,
  IconRadio,
  IconCpu,
  IconArchive,
  IconClipboardList,
  IconFileCode,
  IconHistory,
  IconRecord,
  IconDatabase,
  IconHardDrive,
  IconServer,
  IconLock,
  IconSettings,
  IconInbox,
  IconTag,
  IconUser,
  IconChartLine,
  IconZap
} from './components/common/Icons'

/*
 * The navigation model, read by the sidebar, the search palette and App.jsx. It lives here
 * rather than in App.jsx because a component App renders cannot import App without a cycle.
 */

/*
 * Each page's tabs, in order. The id is the tab's path segment (`/devices/quarantine`) and the first
 * tab is the bare page; `description` is the tooltip on the page's tab bar (TabStrip). The sidebar
 * lists them under their page, the page draws its tab bar from them, and the search's tab cards
 * take their names from them. A page imports its list from here, never the reverse: App.jsx loads
 * the pages lazily, and the sidebar must not pull them into the first bundle.
 */
export const DEVICES_TABS = [
  { id: 'registered', label: 'Registered', description: 'Devices admitted to Aber. Their status says when one publishes what its schema does not include, or nothing yet.' },
  { id: 'quarantine', label: 'Quarantine', description: 'Births from devices Aber does not know, and registered ones held again. Their readings are dropped until someone approves them.' },
  { id: 'replay', label: 'Replay', description: 'The lanes a playback publishes through, one for each device a capture recorded. They are recordings, not machines.' },
]

export const APPROVALS_TABS = [
  { id: 'open', label: 'Awaiting a decision', description: 'Proposed changes nobody has decided yet, oldest first. Approving one makes the change.' },
  { id: 'decided', label: 'Decided', description: 'Proposals applied, rejected, withdrawn or expired, newest decision first. Each is kept for a period an Administrator sets.' },
]

export const METRICS_TABS = [
  { id: 'catalog', label: 'Metric Catalog', description: "The metrics schema authors build from, grouped by their name's first segment. A name cannot change once created." },
  { id: 'derived', label: 'Derived', description: 'Metrics Aber computes from others, such as a rate or a total. Each shows its definition, which cannot change.' },
  { id: 'deprecated', label: 'Deprecated Metrics', description: 'Metrics withheld from the schema builder, and what replaced each. Schemas that model one keep it, with its readings.' },
  { id: 'uncatalogued', label: 'Uncatalogued', description: 'Metric names devices declare that no catalog row describes. Their readings are stored, but carry no unit or meaning.' },
]

/**
 * The Automations page. `built-in` is a path segment as an automation's id is, so an automation
 * with that id opens by `automationUrl()`, which says it is the automation with `?open=1`. `help` names
 * a tab's own page of help in help/pages/ (drift check 16 allows one), which the tab's drawers open.
 */
export const AUTOMATIONS_TABS = [
  { id: 'automations', label: 'Automations', description: "The site's own rules: each watches a device's reading and raises an alert. Write one as YAML, or upload a file of them." },
  { id: 'blueprints', label: 'Blueprints', description: 'One rule with inputs where the machines differ, used for many machines. Each automation made from one gives its inputs.' },
  { id: 'built-in', label: 'Built-in', description: 'The alerts Aber raises about itself, from the rules this release ships, and which are firing. Read-only: nothing here changes.', help: 'built-in-alerts' },
]

/** The standards in the page's order; each tab's tooltip is its standard's own hint (VocabularyPanel). */
export const VOCABULARY_TABS = [
  STANDARDS.MTCONNECT, STANDARDS.ISO22400, STANDARDS.OPCUA, STANDARDS.ASHRAE223, QUDT_LABEL, STANDARDS.VDA5050
]
  .map(label => ({ id: pathSlug(label), label }))

/** The tab after the standards: the IDTA submodel templates. Not a standard, so it is not in VOCABULARY_TABS. */
export const TEMPLATES_TAB = { id: pathSlug(TEMPLATES_LABEL), label: TEMPLATES_LABEL }

/**
 * The last tab: what the site imported itself (VocabularyPanel's Imported tab, whose panel loads its
 * own rows). Not a standard either.
 */
export const SITE_VOCABULARY_TAB = { id: 'imported', label: 'Imported' }

/** The two subjects a capture records, then the recordings and playbacks that have finished. */
export const CAPTURE_TABS = [
  { id: 'gateway', label: 'Gateways', description: 'Record everything one gateway publishes, every device beneath it included.' },
  { id: 'device', label: 'Devices', description: "Record one device, plus its gateway's birth certificate." },
  { id: 'captures', label: 'Captures', description: 'Every recording that has finished, newest first, with who started it and why a failed one failed.' },
  { id: 'playbacks', label: 'Playbacks', description: 'Every playback that has finished, newest first, with who started it and why a failed one failed.' },
]

/**
 * The Entities page's tabs: the three states of one lifecycle, each tab's id the `state` an
 * entity_directory row has (0321).
 */
export const ENTITIES_TABS = [
  { id: 'active', label: 'Active', description: 'Every entity in service that your role may see, with its IDs. Open one for its own page.' },
  { id: 'archived', label: 'Archived', description: 'Out of commission but kept, with its history and identifiers. Restore returns one intact, until its auto-purge date.' },
  { id: 'retired', label: 'Retired', description: 'Archived and then deleted. Only a tombstone remains, linking to what survives: the Audit Trail, a forge repository, a bundle.' },
]

/**
 * The service groups. The page draws a group's tab only while it has rows, and adds a tab for any
 * service type no group claims, so these three are the ones a link can count on.
 */
export const SYSTEM_TABS = [
  { id: 'applications', label: 'Applications & User Interfaces', description: 'The things with a front door: each link opens something the dashboard does not do itself.' },
  { id: 'ingestion', label: 'Ingestion & Messaging', description: 'The path a reading takes from a machine to the historian. If telemetry stops, look here first.' },
  { id: 'infrastructure', label: 'Data & Backend Infrastructure', description: 'What the services on the other tabs are built on: the databases, APIs and sign-in behind them.' },
]

/**
 * After the groups, and Administrator only: the lines carry sign-ins and addresses, and the
 * service-logs function refuses anyone else. A tab of its own, never a group, so it shows while no
 * service row would put it there.
 */
export const SYSTEM_LOGS_TAB = {
  id: 'logs',
  label: 'Logs',
  description: "Each service's recent log lines, newest first. Every new read is recorded in the Audit Trail.",
  role: 'Administrator',
}

/** People leads, and is offered to an Administrator only, as the page itself is. */
export const ACCESS_CONTROL_PEOPLE_TAB = {
  id: 'people',
  label: 'People',
  description: 'Everyone who signs in to the dashboard, with their role. Add people, change roles, or remove access here.',
}

/** Administrator only too, beside People: the apps that sign those people in. */
export const ACCESS_CONTROL_APPS_TAB = {
  id: 'apps',
  label: 'Apps',
  description: 'Apps that sign people in with Aber, such as Grafana, and who allows each. Register one of your own here.',
}

export const ACCESS_CONTROL_TABS = [
  { id: 'credentials', label: 'Broker credentials', description: "Every gateway's broker credential: what Aber issued and recorded, beside what the broker holds now." },
  { id: 'identities', label: 'Machine identities', description: "Aber's own processes on the database side. None can sign in: each holds a token and permissions of its own." },
  { id: 'accounts', label: 'Broker accounts', description: "The broker's own accounts, read live, including any that look like a gateway's but that no gateway claims." },
  { id: 'roles', label: 'Broker roles', description: 'What each broker role may publish, receive and subscribe to, read live. Open a role to read its rules.' },
]

/**
 * The Settings categories. The page's tabs are the categories the database returns, in its order
 * (by name); this is the copy the sidebar lists before the page has read them, and each category's
 * tooltip, since the database holds no description for one. A category missing here still shows on
 * the page, with no tooltip. The id is `pathSlug(label)`.
 */
export const SETTINGS_TABS = [
  { id: 'approvals', label: 'Approvals', description: 'How many proposals one person may hold open, when an open one expires, and how long decided ones are kept.' },
  { id: 'audit-trail', label: 'Audit Trail', description: 'How often the Audit Trail page reads the audit log again while it is open.' },
  { id: 'cold-storage', label: 'Cold Storage', description: "When readings move out to the cold archive, and the key that names this site's archive." },
  { id: 'history', label: 'History', description: 'The longest window one export of readings may cover, which History holds every export to.' },
  { id: 'notifications', label: 'Notifications', description: 'Where Aber sends alerts: the webhook and email, their lowest severity, reminders, and what was sent.' },
  { id: 'retention', label: 'Retention', description: 'How long Aber keeps records, such as resolved alerts, before the nightly prune removes them.' },
  { id: 'security', label: 'Security', description: 'Whether managers and Administrators need MFA to change the platform and to sign in to its apps.' },
  { id: 'site', label: 'Site', description: "The site's name, the Sparkplug group its gateways publish under, and how close cells may sit on a plan." },
]

/** History's views. Overview is the first and the default, so it is the bare page as well as /history/overview. */
export const HISTORY_TABS = [
  { id: 'overview', label: 'Overview', description: 'Where readings arrived over the window: a lane for each device, darker where more arrived, grouped by area and cell.' },
  { id: 'device', label: 'Device', description: "One device's metrics over the window you choose, a chart each, on one time axis." },
  { id: 'metric', label: 'Metric', description: 'One metric across every device that reports it, a chart each on one scale, narrowed by area or cell, wherever the devices sit.' },
  { id: 'cell', label: 'Cell', description: "One metric across every machine in a cell, a chart each on one scale so the odd one stands out, and its mean at each hour of the day." },
  { id: 'area', label: 'Area', description: "One metric across the cells of an area, a chart each of its mean or total on one scale, and each cell's mean at each hour of the day." },
  { id: 'alerts', label: 'Alerts', description: 'Every alert that fired over the window you choose, with who acknowledged it and why.' },
]

/** The ids are the page's anchors: the search bar opens one by id. */
export const PROFILE_TABS = [
  { id: 'account', label: 'Account', description: 'Your picture, the address you sign in with, your role, and your password.' },
  { id: 'appearance', label: 'Appearance', description: 'How the dashboard looks and behaves for you: theme, sidebar layout and single-key shortcuts.' },
  { id: 'notifications', label: 'Notifications', description: 'Whether a firing alert raises a notification on your desktop. Your choice follows you to any PC.' },
  { id: 'sessions', label: 'Sessions', description: 'Every browser and service you are signed in to, and ending them. Ending one stops its access at once.' },
  { id: 'mfa', label: 'MFA', description: 'Multi-factor authentication: apps that give a code after your password. Settings can require one of managers and Administrators.' },
  { id: 'allowed-apps', label: 'Allowed Apps', description: 'The apps you have let sign you in, and what each may read about you. Revoking one signs it out.' },
]

/*
 * The groups. Each answers one question and the questions do not overlap:
 *
 *   Work           -- what is waiting for me? Approvals.
 *   Assets         -- what is out there? The physical estate.
 *   Modelling      -- what does it mean? Read down: the contract, the catalogue it is built from,
 *                     the standards the catalogue draws on.
 *   Automation     -- what is watched, and what happens then? The rules that act on readings as
 *                     they arrive. Acting is not modelling, so it is a group of its own, as Work is.
 *                     Most-worked to most-reference.
 *   History        -- what happened? Both pages are a record of the past.
 *   Retention      -- what is kept, and how is it got back? Every page here runs a retention
 *                     timer over something and offers a way to restore from it.
 *   Administration -- who may do what, what runs, how is it configured?
 *
 * The Site Map is the landing page, and leads `home`. The History page sits under it: the plant over
 * time, beside the plant now. Audit Trail leads the History group rather than sitting beside
 * Devices because it is the audit trace of every entity.
 *
 * The groups are not captioned in the rail: the separator is the whole of the grouping, and a
 * caption had to hold its box in the collapsed state to stop items jumping on hover.
 */
export const NAV_GROUPS = [
  { id: 'home' },
  // A work queue: it answers "what is waiting for me", which none of the subject groups asks, and
  // its rows are proposals against every kind of entity. Not in `admin`, because Approvals is the
  // one page an Operator has something to do on.
  { id: 'work' },
  { id: 'assets' },
  { id: 'model' },
  { id: 'automation' },
  { id: 'history' },
  { id: 'retention' },
  { id: 'admin' }
]

/*
 * The pages. `pageTabs` is a page's tabs, from the lists above. `signalTabs` says which tab each of
 * the page's signals is about (hooks/useNavSignals.js): the signal's part, by its key, to the tab's
 * id. While the sidebar lists the page's tabs, each count shows on its own tab instead of on the
 * page. A page can carry one signal on each of its tabs.
 */
export const TABS = [
  { id: 'site-map',       label: 'Site Map',       group: 'home',    icon: <IconMap size={16} /> },
  // Ungated, as the Site Map is: what it charts is what the telemetry views let the viewer read.
  { id: 'history',        label: 'History',        group: 'home',    icon: <IconChartLine size={16} />, pageTabs: HISTORY_TABS },
  // Gated on `proposal:create`: an Auditor holds neither it nor a decision gate, and RLS would
  // return them their own proposals, of which they can have none.
  { id: 'approvals',      label: 'Approvals',      group: 'work',    icon: <IconInbox size={16} />, permission: PERMISSION_UUIDS.PROPOSAL_CREATE, pageTabs: APPROVALS_TABS, signalTabs: { proposals: 'open' } },

  // The ISA-95 order, top down: an area holds cells, a cell holds gateways and devices. The
  // glyphs read the same way: the map is the site, the factory an area, the grid its cells. The
  // chips and section icons on the other pages use the same three.
  { id: 'areas',          label: 'Areas',          group: 'assets',  icon: <IconFactory size={16} /> },
  { id: 'cells',          label: 'Cells',          group: 'assets',  icon: <IconLayoutDashboard size={16} /> },
  { id: 'gateways',       label: 'Gateways',       group: 'assets',  icon: <IconRadio size={16} /> },
  { id: 'devices',        label: 'Devices',        group: 'assets',  icon: <IconCpu size={16} />, pageTabs: DEVICES_TABS, signalTabs: { alerts: 'registered', quarantine: 'quarantine', replay: 'replay' } },

  { id: 'schemas',        label: 'Schemas',        group: 'model',   icon: <IconClipboardList size={16} /> },
  // IconTag, not IconGauge (which already means a metrology cell) and not IconActivity (which
  // means live telemetry): this page is the definitions, never the readings.
  { id: 'metrics',        label: 'Metrics',        group: 'model',   icon: <IconTag size={16} />, pageTabs: METRICS_TABS },
  // Reference you read, where the two above are state you edit.
  { id: 'vocabulary',     label: 'Vocabulary',     group: 'model',   icon: <IconFileCode size={16} />, pageTabs: [...VOCABULARY_TABS, TEMPLATES_TAB, SITE_VOCABULARY_TAB] },

  // Ungated, as Settings is: every role reads an automation (RLS), and writing one is for
  // Administrators and Shopfloor Managers, so anyone else sees no write controls. IconZap: when this
  // happens, do that. Built-in is read-only and every role reads it; Blueprints is a later addition.
  { id: 'automations',    label: 'Automations',    group: 'automation', icon: <IconZap size={16} />, pageTabs: AUTOMATIONS_TABS },

  /* Gated on the permission, not on role names: the `audit_trail` SELECT policies resolve
     `audit_trail:read`, so one predicate decides visibility and access. Without it an Operator
     saw an empty table with no explanation, since RLS returns no rows rather than an error. */
  { id: 'audit-trail', label: 'Audit Trail', group: 'history', icon: <IconHistory size={16} />, permission: PERMISSION_UUIDS.AUDIT_TRAIL_READ },
  // The three roles the database admits: SELECT on `captures` and `capture_jobs` is granted to
  // Administrator, Shopfloor_Manager and Auditor. Operator is absent, which is why the page is
  // gated at all.
  { id: 'capture',        label: 'Capture',        group: 'history', icon: <IconRecord size={16} />, role: ['Administrator', 'Shopfloor_Manager', 'Auditor'], pageTabs: CAPTURE_TABS },

  // THE SAME THREE ROLES `cold_storage_rows()` RETURNS ROWS TO, and the function checks them in its
  // own body rather than relying on this: the catalogue names object keys, and the bucket policy
  // admits exactly these three to read what those keys point at.
  { id: 'cold-storage',   label: 'Cold Storage',   group: 'retention', icon: <IconDatabase size={16} />, role: ['Administrator', 'Shopfloor_Manager', 'Auditor'] },
  // Administrator alone, as request_backup() and the two tables' SELECT policies are: a backup
  // is an act on the whole database, and reading what exists sizes the security lane.
  { id: 'backups',        label: 'Backups',        group: 'retention', icon: <IconHardDrive size={16} />, role: 'Administrator' },
  /* Ungated: the Active tab is entity_directory, which runs as its reader, so the database decides the
     rows; Restore and Permanent Delete ask for `archive:manage` themselves. Filed here rather than with
     the assets because each page in this group runs a retention timer over something and offers a way
     back from it, and this is where an archived entity is restored or deleted. `help` is its page of
     help's name: code and docs cite `help/pages/archives.md`, so the file kept it (drift check 16). */
  { id: 'entities',       label: 'Entities',       group: 'retention', icon: <IconArchive size={16} />, pageTabs: ENTITIES_TABS, help: 'archives' },

  // What runs, who may touch it, and how it is tuned. System and Settings are ungated and Access
  // Control is Administrator-only, so for anyone else this group is the two. IconServer, not
  // IconActivity, which means live telemetry. System's Logs tab is gated on its own.
  { id: 'system',         label: 'System',         group: 'admin',   icon: <IconServer size={16} />, pageTabs: [...SYSTEM_TABS, SYSTEM_LOGS_TAB] },
  // Access Control is narrower than the API behind it: seeing who holds what is an access-control
  // question, and a Shopfloor_Manager who needs to issue a credential still can, from Gateways.
  { id: 'access-control', label: 'Access Control', group: 'admin',   icon: <IconLock size={16} />, role: 'Administrator', pageTabs: [ACCESS_CONTROL_PEOPLE_TAB, ACCESS_CONTROL_APPS_TAB, ...ACCESS_CONTROL_TABS] },
  // Ungated, because every signed-in account may read a setting (rows marked `sensitive` reach
  // Administrators only); changing one is the database's Administrator gate, and the page is
  // read-only for any other role.
  { id: 'settings',       label: 'Settings',       group: 'admin',   icon: <IconSettings size={16} />, pageTabs: SETTINGS_TABS },
  // No group, so the rail does not draw it among the pages: the account menu at the rail's foot is
  // its way in, and `foot` lists its tabs there, behind a chevron beside the account control.
  { id: 'profile',        label: 'Profile',        icon: <IconUser size={16} />, pageTabs: PROFILE_TABS, foot: true }
]

/**
 * Whether a page, or one of a page's tabs, appears in the navigation. Only a courtesy: hiding one
 * removes a signpost, not an ability, and what refuses a request is the RLS policy or the function
 * behind the tab.
 */
export function tabIsVisible(tabDef, hasPermission, userRole) {
  // `role` takes a list as well as a string: the Capture page is admitted to three roles, and a
  // single-role gate would hide it from two the database admits.
  if (tabDef.role) {
    const allowed = Array.isArray(tabDef.role) ? tabDef.role : [tabDef.role]
    if (!allowed.includes(userRole)) return false
  }
  if (!tabDef.permission) return true
  return hasPermission(tabDef.permission)
}

/**
 * The pages this viewer may see, each with the tabs they may see: a tab with a `role` (System's
 * Logs) is left out for anyone else. Computed once in App.jsx, so the rail, the search and the
 * router's redirect all read the same answer.
 */
export function visiblePages(hasPermission, userRole) {
  return TABS
    .filter(page => tabIsVisible(page, hasPermission, userRole))
    .map(page => (page.pageTabs?.some(t => !tabIsVisible(t, hasPermission, userRole))
      ? { ...page, pageTabs: page.pageTabs.filter(t => tabIsVisible(t, hasPermission, userRole)) }
      : page))
}

/**
 * The visible pages, bucketed into the groups above, with empty groups dropped: a separator with
 * nothing under it reads as a page that failed to load. A page with no group is left out.
 */
export function groupedNav(visibleTabs) {
  return NAV_GROUPS
    .map(group => ({ ...group, tabs: visibleTabs.filter(t => t.group === group.id) }))
    .filter(group => group.tabs.length > 0)
}

/** A page's tabs, or an empty list for a page without them. */
export const pageTabsOf = (pageId) => TABS.find(t => t.id === pageId)?.pageTabs || []

/**
 * The tab a page's rail entry should open: the one its signal leads with (the most urgent
 * condition), or '' for the bare page. Devices leads with its firing alerts on Registered, the bare
 * page, and with quarantine on Quarantine.
 */
export const signalTabOf = (page, signal) => page?.signalTabs?.[leadKey(signal)] || ''

/** A tab's address, as useUrlTab writes it: the bare page for the first tab. */
export function tabHref(pageId, tabId) {
  const first = pageTabsOf(pageId)[0]
  return !tabId || tabId === first?.id ? `/${pageId}` : `/${pageId}/${tabId}`
}

/**
 * The tab `url` shows on `pageId`: the one its second path segment names, else the first, as the
 * page reads it. Null for a page without tabs.
 */
export function currentTabOf(pageId, url) {
  const tabs = pageTabsOf(pageId)
  if (tabs.length === 0) return null
  const [page, segment] = pathSegments(url)
  return (page === pageId && tabs.find(t => t.id === segment)) || tabs[0]
}

/**
 * Whether `url` names a tab of `pageId` that the viewer may not see, given `pages` from
 * visiblePages(). The router then opens the page's first tab instead, so the address of a gated
 * tab shows nothing of it.
 */
export function urlNamesWithheldTab(pages, pageId, url) {
  const [page, segment] = pathSegments(url)
  if (page !== pageId || !segment || !pageTabsOf(pageId).some(t => t.id === segment)) return false
  const shown = pages.find(p => p.id === pageId)
  return Boolean(shown) && !shown.pageTabs?.some(t => t.id === segment)
}

/** The page's name with its tab's, "Devices › Quarantine", for the browser tab's title. */
export function pageTitleOf(pageId, url) {
  const page = TABS.find(t => t.id === pageId)
  if (!page) return undefined
  const tab = currentTabOf(pageId, url)
  // A first tab named as its page ("Automations") adds nothing to the title.
  return tab && tab.label !== page.label ? `${page.label} › ${tab.label}` : page.label
}
