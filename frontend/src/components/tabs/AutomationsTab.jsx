import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api'
import { PERMISSION_UUIDS, REALTIME_ENABLED, refreshInterval } from '../../constants'
import { navigate, pathSegments, queryOf, useUrl, useUrlState } from '../../hooks/useUrlState'
import { usePolling } from '../../hooks/usePolling'
import { useRealtimeTable } from '../../hooks/useRealtimeTable'
import { useSortableRows } from '../../hooks/useTableSort'
import { automationUrl, automationsUrl, blueprintUrl, deviceUrl, newAutomationUrl } from '../../routes'
import { ActionButton } from '../common/ActionButton'
import { Callout } from '../common/Callout'
import { CardHeading } from '../common/CardHeading'
import { ClearFilters } from '../common/ClearFilters'
import { rowSelectHandler } from '../common/ContextPanel'
import { EmptyState } from '../common/EmptyState'
import { LoadingState } from '../common/LoadingState'
import { OverflowText } from '../common/OverflowText'
import { RouteLink } from '../common/RouteLink'
import { SearchInput } from '../common/SearchInput'
import { TabStrip } from '../common/TabStrip'
import { SortHeader, ColumnHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { IconDownload, IconPlus, IconUpload, IconX, IconZap } from '../common/Icons'
import { ApplyAutomationsModal } from '../modals/ApplyAutomationsModal'
import { AutomationEditorModal } from '../modals/AutomationEditorModal'
import { RecentFiringsModal } from '../modals/RecentFiringsModal'
import { AutomationDrawer } from './AutomationDrawer'
import { BlueprintsTab } from './BlueprintsTab'
import { BuiltInAlerts } from './BuiltInAlerts'
import { AUTOMATIONS_TABS, tabHref } from '../../navigation'
import { renderAutomationsYaml } from '../../utils/automationYaml'
import { downloadBlob } from '../../utils/downloadBlob'
import { formatDateTime, formatRelative, plural } from '../../utils/format'
import { isUuid } from '../../utils/isUuid'
import { lengthText, severityOf } from '../../utils/alertHistory'
import {
  APPLIES_BECAUSE, AUTOMATIONS_FILE_NAME, AUTOMATION_KEY_PATTERN, AUTOMATION_WRITE_TITLE, automationEntries, fingerprintParts, mayWriteAutomations, pairsText,
  reasonsByKey, recentFirings, worstSeverity,
} from '../../utils/automations'

/** The list's sortable columns; with none chosen, the automations are in name order. */
const COLUMNS = {
  alias: { type: 'text', value: e => e.alias },
  enabled: { type: 'number', value: e => (e.enabled ? 1 : 0) },
  firing: { type: 'number', value: e => e.firing.length },
  last: { type: 'time', value: e => e.lastFiredAt },
}

/** How many recent firings the dialog lists. */
const FIRINGS_SHOWN = 20

/** The list's own part of the address, kept as a drawer or a dialog opens and closes: its search, its entity, its blueprint and its sort. */
const LIST_KEYS = ['search', 'entity', 'blueprint', 'sort']
const listParams = () => {
  const query = queryOf()
  return Object.fromEntries(LIST_KEYS.map(k => [k, query.get(k) ?? '']))
}

/** The key a path segment names, or null for a segment that is not valid percent-encoding. */
const keyFrom = (segment) => {
  if (!segment) return null
  try { return decodeURIComponent(segment) } catch { return null }
}

/** An automation's recent firings, as RecentFiringsModal draws them. */
function firingsOf(entry, history, devices) {
  return recentFirings(entry, history, FIRINGS_SHOWN).map(f => {
    const parts = fingerprintParts(f.fingerprint)
    const id = f.entity_id ?? null
    return {
      id: f.id,
      startsAt: f.starts_at,
      subject: devices?.[id ?? parts?.deviceId]?.name || f.sparkplug_id || id || '',
      subjectTo: id ? deviceUrl(id) : null,
      metric: parts?.metric ?? null,
      severity: f.severity,
      firing: f.firing,
      length: lengthText(f),
      labels: pairsText(f.labels),
      values: pairsText(f.values),
    }
  })
}

/**
 * The Automations list: every automation with its alias, what its triggers watch in words, whether it
 * is enabled, whether it is firing now and when it last fired. Search narrows it; `?entity=<uuid>`
 * narrows it to the automations that apply to one device, each with why, and `?blueprint=<id>` to those
 * made from one blueprint. A row opens the automation's drawer beside the list (`/automations/<id>`),
 * and the drawer opens its YAML (`?edit=1`) and its recent firings (`?firings=1`) as dialogs;
 * `/automations/new` opens the YAML on the example, and `/automations/new?from=<id>` on a new
 * automation made from that blueprint (Use Blueprint). A row's
 * switch enables or disables it at once (set_automation_enabled(), audited), and a row's checkbox picks
 * it for the toolbar's Export, which exports the selection, or every automation with none. An alert's
 * link, `?trigger=<id>`, opens the automation that owns the trigger, with its name in the search.
 */
function AutomationList({ head, showToast, canWrite, canReadTrail, openKey, creating, fromBlueprint, triggerId }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [search, setSearch] = useUrlState('search', '')
  const [entityId, setEntityId] = useUrlState('entity', '', { allowed: v => v === '' || isUuid(v) })
  const [blueprintKey, setBlueprintKey] = useUrlState('blueprint', '')
  const [editing, setEditing] = useUrlState('edit', false)
  const [showingFirings, setShowingFirings] = useUrlState('firings', false)
  // The entity the filter names, and the reason each automation applies to it.
  const [entity, setEntity] = useState(null)
  const [selected, setSelected] = useState(() => new Set())
  const [changing, setChanging] = useState(null)
  const [uploading, setUploading] = useState(false)
  // An alert's trigger that no automation owns any more.
  const [triggerGone, setTriggerGone] = useState(false)

  const load = useCallback(async (signal) => {
    try {
      setData(await api.readAutomations({ signal }))
      setError(null)
    } catch (e) {
      setError(e.message || 'The automations could not be read.')
      throw e
    }
  }, [])
  usePolling(load, refreshInterval())
  // An alert firing or resolving changes what the list says; the polling is the reconciliation.
  useRealtimeTable('platform_alerts', load, { enabled: REALTIME_ENABLED })
  const reload = () => load().catch(() => {})

  const filtered = entityId !== ''
  useEffect(() => {
    if (!filtered) { setEntity(null); return undefined }
    let live = true
    Promise.all([
      api.automationsForEntity(entityId),
      api.findEntities(entityId).catch(() => []),
    ]).then(([rows, found]) => {
      // The entity this id is the key of: a search finds a name that holds it as well.
      const named = found.find(row => row.id === entityId.toLowerCase())
      if (live) setEntity({ id: entityId, name: named?.name ?? null, reasons: reasonsByKey(rows) })
    }).catch(() => { if (live) setEntity({ id: entityId, name: null, reasons: new Map() }) })
    return () => { live = false }
  }, [entityId, filtered, data])

  // The fingerprint names the trigger and not the automation, so the owner is found, and its drawer
  // opens with its name in the search: the list beside it holds that one.
  useEffect(() => {
    setTriggerGone(false)
    if (!triggerId) return undefined
    let live = true
    api.automationOfTrigger(triggerId).then(
      found => {
        if (!live) return
        if (found) navigate(automationUrl(found.key, { search: found.alias }), { replace: true })
        else setTriggerGone(true)
      },
      () => { if (live) setTriggerGone(true) }
    )
    return () => { live = false }
  }, [triggerId])

  const entries = useMemo(() => (data ? automationEntries(data) : []), [data])
  const needle = search.trim().toLowerCase()
  const shown = useMemo(() => entries
    .filter(e => !filtered || !entity || entity.reasons.has(e.key))
    .filter(e => !blueprintKey || e.blueprint?.key === blueprintKey)
    .filter(e => !needle || e.search.includes(needle)), [entries, filtered, entity, blueprintKey, needle])
  const [rows, sort] = useSortableRows(shown, COLUMNS)

  // The drawer's automation: any automation, whether or not the filters show its row.
  const open = openKey ? entries.find(e => e.key === openKey) ?? null : null
  const unknown = openKey !== null && data !== null && open === null

  const clear = () => { setSearch(''); setEntityId(''); setBlueprintKey('') }
  const filterCount = (needle ? 1 : 0) + (entityId ? 1 : 0) + (blueprintKey ? 1 : 0)
  // The blueprint the filter names, by its name where an automation made from it says it.
  const blueprintName = blueprintKey ? entries.find(e => e.blueprint?.key === blueprintKey)?.blueprint?.name || blueprintKey : null

  // A row opens its drawer, and a second press closes it; the list keeps its search and its sort.
  const select = (e) => navigate(openKey === e.key ? automationsUrl(listParams()) : automationUrl(e.key, listParams()))
  const closeDrawer = () => navigate(automationsUrl(listParams()))

  const toggle = (e) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(e.key)) next.delete(e.key); else next.add(e.key)
      return next
    })
  }
  const allShown = rows.length > 0 && rows.every(r => selected.has(r.key))
  const someShown = rows.some(r => selected.has(r.key))
  const headBox = useRef(null)
  useEffect(() => { if (headBox.current) headBox.current.indeterminate = someShown && !allShown }, [someShown, allShown])
  const toggleAll = () => setSelected(prev => {
    const next = new Set(prev)
    for (const r of rows) { if (allShown) next.delete(r.key); else next.add(r.key) }
    return next
  })
  // Only what is still in the list: a deleted automation leaves the selection.
  const picked = entries.filter(e => selected.has(e.key)).map(e => e.key)

  const setEnabled = async (e, enabled) => {
    // The switch is disabled for a reader; the database would refuse the call all the same.
    if (!canWrite) return
    setChanging(e.key)
    try {
      await api.setAutomationEnabled(e.key, enabled)
      showToast(`Automation '${e.alias}' ${enabled ? 'enabled' : 'disabled'}`, 'success', { to: automationUrl(e.key) })
      await reload()
    } catch (err) {
      showToast(err.message || 'The automation could not be changed', 'error')
    } finally {
      setChanging(null)
    }
  }

  const exportAutomations = async (keys) => {
    try {
      const { automations, devices } = await api.automationsDocument(keys)
      if (automations.length === 0) {
        showToast('There is no automation to export', 'error')
        return
      }
      const text = renderAutomationsYaml(automations, devices)
      downloadBlob(new Blob([text], { type: 'application/yaml;charset=utf-8' }), AUTOMATIONS_FILE_NAME)
      showToast(`Exported ${plural(automations.length, 'automation')} to ${AUTOMATIONS_FILE_NAME}`, 'success')
    } catch (err) {
      showToast(err.message || 'The automations could not be exported', 'error')
    }
  }

  // The editor closes to the drawer it opened from, or to the list for a new one.
  const closeEditor = () => (creating ? navigate(automationsUrl(listParams())) : setEditing(false))
  const saved = async (results) => {
    await reload()
    const written = results.filter(r => r.status === 'new' || r.status === 'changed')
    const only = written.length === 1 ? written[0] : null
    // Saved under another id, or new: that automation's drawer is the one to show; an old one is as it was.
    if (only && only.key !== openKey) navigate(automationUrl(only.key, listParams()), { replace: creating })
    else closeEditor()
  }

  const chip = entityId ? (
    <span className="automation-chip">
      <span>Applies to <strong>{entity?.name || entityId}</strong></span>
      <Tooltip text="Show every automation again">
        <button type="button" className="automation-chip-clear" aria-label="Show every automation, not only those that apply to this entity" onClick={() => setEntityId('')}>
          <IconX size={11} aria-hidden="true" />
        </button>
      </Tooltip>
    </span>
  ) : null
  // The blueprint's name opens it on the Blueprints tab.
  const blueprintChip = blueprintKey ? (
    <span className="automation-chip">
      <span>Made from <RouteLink to={blueprintUrl(blueprintKey)} className="count-link" title="Open this blueprint on the Blueprints tab"><strong>{blueprintName}</strong></RouteLink></span>
      <Tooltip text="Show every automation again">
        <button type="button" className="automation-chip-clear" aria-label="Show every automation, not only those made from this blueprint" onClick={() => setBlueprintKey('')}>
          <IconX size={11} aria-hidden="true" />
        </button>
      </Tooltip>
    </span>
  ) : null

  const loading = data === null && !error
  const waiting = loading || (filtered && entity === null)

  const rowProps = (e) => ({
    className: `row-selectable${openKey === e.key ? ' row-selected' : ''}`,
    tabIndex: 0,
    onClick: rowSelectHandler(() => select(e)),
    onKeyDown: (ev) => {
      if (ev.target !== ev.currentTarget || (ev.key !== 'Enter' && ev.key !== ' ')) return
      ev.preventDefault()
      select(e)
    },
  })

  return (
    <div className="page-layout page-fill">
      <div className="page-main">
        <div className="card card-fill">
          {head}
          <div className="filter-bar">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Search automations…"
              ariaLabel="Search automations by name, id, metric or device"
            />
            {chip}
            {blueprintChip}
            <div className="filter-bar-actions">
              <ClearFilters count={filterCount} onClear={clear} />
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canWrite}
                deniedTitle={AUTOMATION_WRITE_TITLE}
                title="Choose an automations.yaml file. It is checked and shown to you before anything changes"
                onClick={() => setUploading(true)}
              >
                <IconUpload size={13} aria-hidden="true" /> Upload
              </ActionButton>
              <ActionButton
                className="btn btn-primary btn-sm"
                disabled={entries.length === 0}
                title={picked.length
                  ? `Download the ${plural(picked.length, 'automation')} you ticked as ${AUTOMATIONS_FILE_NAME}`
                  : entries.length === 0 ? 'There is no automation to export' : `Download every automation as ${AUTOMATIONS_FILE_NAME}. Tick some to export only those`}
                onClick={() => exportAutomations(picked.length ? picked : null)}
              >
                <IconDownload size={13} aria-hidden="true" /> {picked.length ? `Export (${picked.length})` : 'Export'}
              </ActionButton>
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canWrite}
                deniedTitle={AUTOMATION_WRITE_TITLE}
                title="Write a new automation in the YAML editor, from an example"
                onClick={() => navigate(newAutomationUrl(listParams()))}
              >
                <IconPlus size={13} aria-hidden="true" /> New Automation
              </ActionButton>
            </div>
          </div>

          {unknown && (
            <Callout tone="info" role="status">
              No automation has the id <span className="mono">{openKey}</span>. It may have been deleted.
            </Callout>
          )}
          {triggerGone && (
            <Callout tone="info" role="status">The automation that raised this alert has been deleted.</Callout>
          )}

          {error && data === null ? (
            <Callout tone="danger">{`The automations could not be read: ${error}`}</Callout>
          ) : waiting ? (
            <LoadingState label="automations" />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<IconZap size={36} />}
              filtered={entries.length > 0}
              message="No automation yet. Choose New Automation to write one, or Upload to apply a file of them."
              filteredMessage={needle
                ? <>No automation matches <strong>{search.trim()}</strong>.</>
                : blueprintKey && !entityId
                  ? 'No automation is made from this blueprint. Use Blueprint, in its drawer on the Blueprints tab, makes one.'
                  : 'No automation applies to this entity. An automation applies when a trigger names it, or is site-wide.'}
            />
          ) : (
            <div className="table-wrap">
              {/* Fits its card: a column the card has no room for goes; the automation's drawer has it (App.css). */}
              <table className="table-fit table-automations">
                <caption className="sr-only">Automations, with what each watches and whether it is firing</caption>
                <thead>
                  <tr>
                    <th className="automation-select">
                      <input
                        ref={headBox}
                        type="checkbox"
                        aria-label="Select every automation shown"
                        checked={allShown}
                        onChange={toggleAll}
                      />
                    </th>
                    <SortHeader sort={sort} column="alias" className="fit-name" title="The name each automation is given, with its id under it">Automation</SortHeader>
                    <ColumnHeader className="automation-summary fit-520" title="What its triggers watch, in words. Open the automation to read them in full.">Watches</ColumnHeader>
                    {entity && <ColumnHeader className="fit-880" title="Why the automation applies to this entity">Applies because</ColumnHeader>}
                    <SortHeader sort={sort} column="enabled" title="Whether it is evaluated. Turning one off resolves its open alerts.">Enabled</SortHeader>
                    <SortHeader sort={sort} column="firing" title="How many alerts it is raising now, one for each device that breaches">Firing now</SortHeader>
                    <SortHeader sort={sort} column="last" className="fit-700" title="When it last raised an alert">Last fired</SortHeader>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(e => {
                    const worst = worstSeverity(e.firing)
                    return (
                      <tr key={e.key} {...rowProps(e)}>
                        <td className="automation-select">
                          <input
                            type="checkbox"
                            aria-label={`Select ${e.alias}`}
                            checked={selected.has(e.key)}
                            onChange={() => toggle(e)}
                          />
                        </td>
                        {/* The name and its id a line each, cut and sliding, so every row is one height. */}
                        <td className="fit-name">
                          <div className="fit-name-line"><strong><OverflowText>{e.alias}</OverflowText></strong></div>
                          <OverflowText className="cell-meta mono">{e.key}</OverflowText>
                        </td>
                        <td className="automation-summary fit-520">
                          <Tooltip text={e.summary} describe={false}>
                            <span tabIndex={0} className="automation-summary-text"><OverflowText>{e.summary}</OverflowText></span>
                          </Tooltip>
                        </td>
                        {entity && (
                          <td className="fit-880">
                            {/* One line of badges, so a row is no taller for a second reason. */}
                            <div className="badge-line">
                              {(entity.reasons.get(e.key) || []).map(reason => (
                                <Tooltip key={reason} text={APPLIES_BECAUSE[reason]?.title}>
                                  <span className="badge badge-sm badge-neutral" tabIndex={0}>{APPLIES_BECAUSE[reason]?.label ?? reason}</span>
                                </Tooltip>
                              ))}
                            </div>
                          </td>
                        )}
                        <td>
                          <Tooltip text={canWrite ? undefined : AUTOMATION_WRITE_TITLE}>
                            <label className="automation-switch">
                              <input
                                type="checkbox"
                                role="switch"
                                aria-label={`Enabled: ${e.alias}`}
                                checked={e.enabled}
                                disabled={!canWrite || changing === e.key}
                                onChange={ev => setEnabled(e, ev.target.checked)}
                              />
                              <span aria-hidden="true">{e.enabled ? 'On' : 'Off'}</span>
                            </label>
                          </Tooltip>
                        </td>
                        <td>
                          <div className="badge-line">
                            {e.firing.length > 0
                              ? <span className={`badge badge-sm badge-${severityOf(worst).tone}`}>{e.firing.length} firing</span>
                              : <span className="cell-meta">—</span>}
                          </div>
                        </td>
                        <td className="cell-meta fit-700">
                          {e.lastFiredAt
                            ? <Tooltip text={formatDateTime(e.lastFiredAt)}><span tabIndex={0}>{formatRelative(e.lastFiredAt)}</span></Tooltip>
                            : 'Never'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <AutomationDrawer
        entry={open}
        devices={data?.devices ?? {}}
        canWrite={canWrite}
        canReadTrail={canReadTrail}
        toggling={open !== null && changing === open.key}
        showToast={showToast}
        onClose={closeDrawer}
        onEdit={() => setEditing(true)}
        onFirings={() => setShowingFirings(true)}
        onToggle={() => setEnabled(open, !open.enabled)}
        onExport={() => exportAutomations([open.key])}
        onDeleted={() => { closeDrawer(); reload() }}
        onDetached={reload}
      />

      {(creating || (open && editing)) && (
        <AutomationEditorModal
          key={creating ? `new:${fromBlueprint ?? ''}` : open.key}
          automationKey={creating ? null : open.key}
          fromBlueprint={creating ? fromBlueprint : null}
          takenKeys={entries.map(e => e.key)}
          alias={open?.alias}
          canWrite={canWrite}
          showToast={showToast}
          onSaved={saved}
          onClose={closeEditor}
        />
      )}
      {open && showingFirings && !editing && (
        <RecentFiringsModal
          subject={open.alias}
          lead={`The newest ${FIRINGS_SHOWN} times this automation raised an alert, newest first, with the labels and values each kept.`}
          rows={firingsOf(open, data.history, data.devices)}
          subjectHeading="Device"
          withMetric
          withValues
          emptyText="This automation has not fired yet."
          onClose={() => setShowingFirings(false)}
        />
      )}
      {uploading && (
        <ApplyAutomationsModal
          verb="Apply"
          showToast={showToast}
          onApplied={() => { setUploading(false); reload() }}
          onClose={() => setUploading(false)}
        />
      )}
    </div>
  )
}

/**
 * The Automations page: rules that watch a device's readings and raise an alert, each kept as rows
 * and written as YAML. `/automations` is the list, `/automations/<id>` the list with one automation's
 * drawer open, `/automations/new` the list with the YAML editor open on an example, and
 * `/automations?entity=<uuid>` the list of those that apply to one device (AutomationList).
 * `/automations/blueprints` is the Blueprints tab: one rule with inputs, used for many machines
 * (BlueprintsTab). `/automations/built-in` is the Built-in tab: the alerts Aber raises about itself,
 * read-only (BuiltInAlerts). Ungated: every role reads all three. Administrators and Shopfloor Managers
 * write, and for anyone else every control that would change something is held, with who may.
 */
export function AutomationsTab({ showToast, userRole, hasPermission }) {
  const url = useUrl()
  const segments = pathSegments(url)
  const params = queryOf(url)
  const second = segments.length > 1 ? keyFrom(segments[1]) : null
  const canWrite = mayWriteAutomations(userRole)
  const canReadTrail = Boolean(hasPermission?.(PERMISSION_UUIDS.AUDIT_TRAIL_READ))
  const trigger = params.get('trigger')

  // `?open=1` says the segment is an automation's id, for `new`, `blueprints` and `built-in`.
  const named = params.has('open')
  const builtIn = second === 'built-in' && !named
  const blueprints = second === 'blueprints' && !named
  const creating = second === 'new' && !named
  const openKey = second !== null && !builtIn && !blueprints && !creating ? second : null
  const from = creating ? params.get('from') : null

  const head = (
    <>
      <CardHeading
        icon={<IconZap size={15} />}
        title="Automations"
        description="Rules that watch a device's readings and raise an alert. Write one as YAML, or upload a file. A blueprint is one rule used for many machines. Built-in lists the alerts Aber raises about itself."
      />
      <TabStrip
        ariaLabel="Automations"
        value={builtIn ? 'built-in' : blueprints ? 'blueprints' : 'automations'}
        hrefFor={id => tabHref('automations', id)}
        tabs={AUTOMATIONS_TABS}
      />
    </>
  )
  if (builtIn) return <BuiltInAlerts head={head} showToast={showToast} />
  if (blueprints) return <BlueprintsTab head={head} showToast={showToast} canWrite={canWrite} canReadTrail={canReadTrail} />

  return (
    <AutomationList
      head={head}
      showToast={showToast}
      canWrite={canWrite}
      canReadTrail={canReadTrail}
      openKey={openKey}
      creating={creating}
      fromBlueprint={from && AUTOMATION_KEY_PATTERN.test(from) ? from : null}
      triggerId={!openKey && !creating && trigger && isUuid(trigger) ? trigger : null}
    />
  )
}
