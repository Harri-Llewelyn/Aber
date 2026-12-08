import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { RouteLink } from '../common/RouteLink'
import { deviceUrl, devicesForSchemaUrl, metricUrl, schemaUrl, templatesUrl, trailUrl } from '../../routes'
import { api } from '../../api'
import { PERMISSION_UUIDS } from '../../constants'
import { requiresRolesTitle } from '../../hooks/usePermissions'
import { ValidatePayloadModal } from '../modals/ValidatePayloadModal'
import { SchemaBuilderModal } from '../modals/SchemaBuilderModal'
import { SchemaDetailModal } from '../modals/SchemaDetailModal'
import { SchemaForkModal } from '../modals/SchemaForkModal'
import { ApplySchemasModal } from '../modals/ApplySchemasModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { downloadBlob } from '../../utils/downloadBlob'
import { renderDeviceSchemasYaml } from '../../utils/deviceSchemaYaml'
import { DEVICE_SCHEMAS_FILE_NAME } from '../../utils/deviceSchemas'
import {
  schemaVersionLabel, schemaStatus, statusBadgeClass, statusLabel, isSchemaEditable,
  canForkSchema, nextVersion, schemaVersion, lineageName, lineageVersionLabel, SCHEMA_STATUS
} from '../../utils/schemaVersion'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { ActionButton } from '../common/ActionButton'
import { SearchInput } from '../common/SearchInput'
import { SortHeader } from '../common/SortHeader'
import { ClearFilters } from '../common/ClearFilters'
import { EmptyState } from '../common/EmptyState'
import { LoadingState } from '../common/LoadingState'
import { RecordChip } from '../common/RecordChip'
import { TagList } from '../common/TagList'
import { OverflowText } from '../common/OverflowText'
import { DerivedTag } from '../common/DerivedTag'
import {
  IconCheck, IconClipboardList, IconCpu, IconFileCode, IconLock, IconGitBranch, IconPencil, IconDownload, IconUpload, IconTrash, IconHistory
} from '../common/Icons'
import { CardHeading } from '../common/CardHeading'
import { useArrivalSelection } from '../../hooks/useArrivalSelection'
import { useUrlList, useUrlState } from '../../hooks/useUrlState'
import { FilterDropdown, FilterList } from '../common/FilterChecklist'
import { FiltersPopover } from '../common/FiltersPopover'
import { applyFacets } from '../../utils/listFilters'
import { useSortableRows } from '../../hooks/useTableSort'
import { NO_VALUE, plural } from '../../utils/format'
import { modelledMetrics, schemaIdsForDevice } from '../../utils/deviceTags'
import { isDeviceInService } from '../../utils/inService'
import { isShadowDevice } from '../../utils/fleetCounts'
import { deviceChipProps } from '../../utils/deviceStatus'
import { templateList, versionRelease } from '../../utils/idtaTemplates'

/**
 * The devices a schema's count counts: those in service, quarantined ones aside. So the count is
 * the length of the list it opens, where the Devices page keeps quarantined devices on its
 * Quarantine tab.
 */
const countsTowards = (d) => isDeviceInService(d) && !d.is_quarantined

/**
 * The Status filter's values. It opens on Current, the active and draft versions, so superseded
 * ones stay out of the working list until asked for, and a draft stays in, since opening one is the
 * only way to finish it. A link from before reads `current` and `all` as the statuses each meant.
 */
const STATUS_OPTIONS = [
  { value: SCHEMA_STATUS.ACTIVE, label: 'Active' },
  { value: SCHEMA_STATUS.DRAFT, label: 'Draft' },
  { value: SCHEMA_STATUS.ARCHIVED, label: 'Archived' },
]
const STATUS_VALUES = STATUS_OPTIONS.map(o => o.value)
const CURRENT = Object.freeze([SCHEMA_STATUS.ACTIVE, SCHEMA_STATUS.DRAFT])
const STATUS_ALIASES = Object.freeze({ current: CURRENT, all: STATUS_VALUES })
const sameSet = (a, b) => a.length === b.length && a.every(v => b.includes(v))
/** The status a schema is filtered under; one the filter does not name is Active, as a missing one is. */
const statusValueOf = (sc) => (STATUS_VALUES.includes(schemaStatus(sc)) ? schemaStatus(sc) : SCHEMA_STATUS.ACTIVE)
/** The button says Current for the default. */
const statusWords = (value) => (sameSet(value, CURRENT) ? 'Current' : null)

/** No metric chosen. Hoisted: useUrlList's default is compared, not copied. */
const NO_METRICS = Object.freeze([])

/**
 * The metrics a version uses, the Metric filter's values: those it models and the derived ones it names,
 * as the Metrics drawer's Schemas field counts them.
 */
const metricsOf = (sc) => [...new Set([...(modelledMetrics(sc) ?? []), ...(sc.derived_metrics || [])])]

/**
 * @param {Function} onSelectSchema Opens the Devices page filtered to a schema.
 *
 * @param {Function} onSelectDevice Opens one device on the Devices page.
 *
 * A device drawer's Schema chip arrives as `?search=<uuid>`, which opens that schema's drawer. The Vocabulary
 * page's Templates tab arrives as `?template=<id>`, which opens Build Schema from Template with it chosen.
 */
export function SchemasTab({ showToast, hasPermission, onSelectSchema, onSelectDevice }) {
  const [schemas, setSchemas]         = useState([])
  const [catalog, setCatalog]         = useState([])
  const [devices, setDevices]         = useState([])
  // True after the first read, so a reload keeps the rows on screen.
  const [loaded, setLoaded]           = useState(false)
  const [showValidateModal, setShowValidateModal] = useState(false)
  const [showBuilderModal, setShowBuilderModal] = useState(false)
  // The rows of the submodel templates, and Build Schema from Template: null shut, '' open with none
  // chosen, or the id of the template it opened with.
  const [templateElements, setTemplateElements] = useState([])
  // The earlier releases of the site's templates (0371): a version built from one reads its checks there.
  const [templateReleases, setTemplateReleases] = useState([])
  const [templateBuilder, setTemplateBuilder] = useState(null)
  const [arrivingTemplate, setArrivingTemplate] = useUrlState('template')
  // `selectedId` is the row whose drawer is open, an id rather than the object because the list
  // reloads after every version created, publish and discard. `detailSchema` is the version being
  // read or edited; `forkTarget` the one a new version is created from, reachable from the drawer
  // and from the detail dialog. In the address as `?schema=`.
  const [selectedId, setSelectedId] = useUrlState('schema', '', { allowed: loaded ? schemas.map(sc => sc.schema_uuid) : null })
  const [detailSchema, setDetailSchema] = useState(null)
  const [forkTarget, setForkTarget] = useState(null)
  // The draft awaiting a discard confirmation. Held as the OBJECT so the dialog can name the
  // version it is about -- "discard the draft" is not a sentence somebody should have to trust.
  const [discardTarget, setDiscardTarget] = useState(null)
  // Current, the active and draft versions, is the default, so superseded versions stay out of the
  // working list until asked for.
  const [statusFilter, setStatusFilter] = useUrlList('status', CURRENT, {
    allowed: STATUS_VALUES, aliases: STATUS_ALIASES
  })
  const [schemaSearch, setSchemaSearch] = useUrlState('search')
  // The versions that use any of these metrics: the Metrics drawer's "and N more" arrives with one.
  const metricNames = useMemo(() => [...new Set(schemas.flatMap(metricsOf))].sort((a, b) => a.localeCompare(b)), [schemas])
  const derivedNames = useMemo(() => new Set(schemas.flatMap(sc => sc.derived_metrics || [])), [schemas])
  const [metricFilter, setMetricFilter] = useUrlList('metric', NO_METRICS, { allowed: loaded ? metricNames : null })
  // The versions ticked for the toolbar's Export, which exports the schemas they belong to, or every
  // schema in force with none ticked.
  const [ticked, setTicked] = useState(() => new Set())
  const [uploading, setUploading] = useState(false)

  const load = useCallback(async () => {
    try {
      // The catalog feeds the schema builder and the detail dialog's metric picker. Devices are for
      // the per-schema counts. The templates' rows are for a schema built from one; without them such a
      // schema still opens, with its template named by id.
      const [sch, cat, dev, tpl, rel] = await Promise.all([
        api.get('/api/v1/schemas'),
        api.get('/api/v1/metric-catalog'),
        api.get('/api/v1/devices'),
        api.get('/api/v1/idta-template-elements').catch(() => []),
        api.get('/api/v1/site-template-releases').catch(() => []),
      ])
      setSchemas(sch); setCatalog(cat); setDevices(dev); setTemplateElements(tpl || []); setTemplateReleases(rel || [])
    } finally { setLoaded(true) }
  }, [])

  useEffect(() => { load() }, [load])

  /**
   * Every device attached to one exact schema version by either path, the rule `schemasForDevice`
   * applies from the other direction. Publishing a version moves all of them, archived devices
   * and replay lanes too.
   */
  const attachedTo = (schemaUuid) =>
    devices.filter(d => schemaIdsForDevice(d).includes(schemaUuid))

  const devicesForSchema = (schemaUuid) => attachedTo(schemaUuid).filter(countsTowards)

  const deviceCountFor = (schemaUuid) => devicesForSchema(schemaUuid).length

  /**
   * Save a schema the builder composed. A device is given its schema on the Devices page. This and
   * the handlers below run from a dialog, which shows a refusal as the database worded it and stays
   * open, so each throws one rather than toasting it behind the dialog.
   */
  const handleBuilderSubmit = async (schemaPayload) => {
    const created = await api.post('/api/v1/schemas', schemaPayload)
    showToast(`Schema '${schemaPayload.schema_name}' saved`, 'success', { to: schemaUrl(created?.schema_uuid) })
    setShowBuilderModal(false)
    setTemplateBuilder(null)
    load()
  }

  /**
   * Create the next version of an active schema, as a draft. The version number is derived by
   * `fork_schema()`, and `enforce_schema_version_provenance()` refuses an insert that names one.
   * The draft opens immediately.
   */
  const handleFork = async (changeDescription) => {
    const parent = forkTarget
    const draft = await api.post(`/api/v1/schemas/${parent.schema_uuid}/versions`, {
      change_description: changeDescription
    })
    setForkTarget(null)
    const refreshed = await api.get('/api/v1/schemas')
    setSchemas(refreshed)
    setDetailSchema(refreshed.find(s => s.schema_uuid === draft.schema_uuid) || null)
    showToast(`Draft v${draft.version} created as '${draft.schema_name}'`, 'success', { to: schemaUrl(draft.schema_uuid) })
  }

  const handleSaveDraft = async (patch) => {
    if (!detailSchema) return
    // A refusal is thrown, so the dialog's publish path does not activate a version whose edits
    // were rejected.
    await api.put(`/api/v1/schemas/${detailSchema.schema_uuid}`, patch)
    const refreshed = await api.get('/api/v1/schemas')
    setSchemas(refreshed)
    setDetailSchema(refreshed.find(s => s.schema_uuid === detailSchema.schema_uuid) || null)
    showToast(`Draft '${detailSchema.schema_name}' saved`, 'success', { to: schemaUrl(detailSchema.schema_uuid) })
  }

  const handlePublish = async () => {
    if (!detailSchema) return
    // The draft becomes the active version, under the same id.
    const published = detailSchema
    const result = await api.post(`/api/v1/schemas/${published.schema_uuid}/publish`, {})
    setDetailSchema(null)
    // Devices carry the schema binding, so both lists are stale after a publish.
    load()
    const moved = result.devices_rebound || 0
    showToast(
      `'${lineageName(published)}' v${result.version} published${result.archived_schema_name ? `, v${result.version - 1} archived` : ''}` +
      (moved > 0 ? ` — ${plural(moved, 'device')} moved to v${result.version}` : ''),
      'success',
      { to: schemaUrl(published.schema_uuid) }
    )
  }

  /** Discard the open draft. One draft may exist per lineage, so this is the way out besides publishing. */
  const handleDiscardDraft = async () => {
    if (!discardTarget) return
    const result = await api.post(`/api/v1/schemas/${discardTarget.schema_uuid}/discard`, {})
    setDiscardTarget(null)
    setDetailSchema(null)
    // The lineage moved and so may device bindings, so both lists are stale.
    load()
    const detached = result.devices_detached || 0
    showToast(
      `Draft v${result.version} of '${discardTarget.schema_name}' discarded` +
      (detached > 0
        // Said out loud rather than left to be discovered: a draft can be attached to a machine
        // to try it out, and those attachments go with it.
        ? ` — ${plural(detached, 'device')} detached`
        : ''),
      'success'
    )
  }

  /**
   * Export schemas as YAML: those of the lineages the ids belong to, each as it is in force, or every
   * schema in force with no ids. The rows are rendered by `device_schemas_document()`, the file is
   * what an upload reads back, and an upload of it reports every schema unchanged.
   */
  const exportSchemas = async (ids) => {
    try {
      const docs = await api.deviceSchemasDocument(ids)
      if (docs.length === 0) {
        showToast('There is no schema in force to export. A draft is exported once it is published', 'error')
        return
      }
      downloadBlob(new Blob([renderDeviceSchemasYaml(docs)], { type: 'application/yaml;charset=utf-8' }), DEVICE_SCHEMAS_FILE_NAME)
      showToast(`Exported ${plural(docs.length, 'schema')} to ${DEVICE_SCHEMAS_FILE_NAME}`, 'success')
    } catch (e) {
      showToast(e.message || 'The schemas could not be exported', 'error')
    }
  }

  /** Every new schema and new draft is a row of the list, which the upload has just changed. */
  const applied = () => {
    setUploading(false)
    load()
  }

  const canManageSchema = hasPermission(PERMISSION_UUIDS.SCHEMA_MANAGE)
  const canReadTrail = hasPermission(PERMISSION_UUIDS.AUDIT_TRAIL_READ)

  // Arriving from the Templates tab: the builder opens once the rows are here, with the template chosen
  // where the rows hold it, and the address forgets it. A role that may not build a schema stays on the list.
  useEffect(() => {
    if (!loaded || !arrivingTemplate) return
    if (canManageSchema) setTemplateBuilder(arrivingTemplate)
    setArrivingTemplate('')
  }, [loaded, arrivingTemplate, canManageSchema, setArrivingTemplate])
  // A version built from an earlier release of a site's template is named by that release.
  const templateOf = (sc) => (sc?.template_id
    ? (versionRelease(sc, templateElements, templateReleases) ?? templateList(templateElements).find(t => t.id === sc.template_id))
    : null)

  /**
   * Narrows the registry by name, UUID, change description and the template a version is built from. The
   * UUID is not a column: the drawer shows it first, and a schema arrives from a log line as a UUID more
   * often than as a name. The template's id arrives from the Templates tab, for the versions built from it.
   */
  const schemaSearchTerm = schemaSearch.trim().toLowerCase()
  const matchesSchemaSearch = (s) =>
    !schemaSearchTerm || [s.schema_name, s.schema_uuid, s.change_description, s.template_id]
      .some(field => String(field || '').toLowerCase().includes(schemaSearchTerm))

  // Status and Metric are each any of their values, and combine; each value's count is over what the
  // other filter and the search let through.
  const { rows: matchingSchemas, counts: facetCounts } = applyFacets(schemas, [
    { key: 'status', chosen: statusFilter, values: sc => [statusValueOf(sc)] },
    { key: 'metric', chosen: metricFilter, values: metricsOf },
  ], matchesSchemaSearch)

  // Version sorts by its number. The device count is what the Devices column shows.
  const sortColumns = useMemo(() => {
    const deviceCounts = new Map()
    for (const d of devices.filter(countsTowards)) {
      for (const id of new Set(schemaIdsForDevice(d))) deviceCounts.set(id, (deviceCounts.get(id) || 0) + 1)
    }
    return {
      name: { type: 'text', value: s => s.schema_name },
      version: { type: 'number', value: s => schemaVersion(s) },
      change: { type: 'text', value: s => s.change_description },
      devices: { type: 'number', value: s => deviceCounts.get(s.schema_uuid) || 0 }
    }
  }, [devices])
  const [visibleSchemas, sort] = useSortableRows(matchingSchemas, sortColumns)
  // Drives the Clear button and its count. `current` is the resting state, not a filter.
  const schemaFilterCount = (sameSet(statusFilter, CURRENT) ? 0 : 1) + (schemaSearchTerm ? 1 : 0) + (metricFilter.length ? 1 : 0)
  const clearSchemaFilters = () => { setStatusFilter(CURRENT); setSchemaSearch(''); setMetricFilter([]) }

  /**
   * Arriving from a device drawer's Schema chip, as the search: an exact uuid opens that schema's
   * drawer and reveals the row. The search already matches the uuid; the status filter could still
   * hide the row, so the arrival widens it. Widen rather than clear: `current` is itself the filter
   * that hides a superseded version.
   */
  useArrivalSelection(
    schemaSearch,
    schemas,
    (s, term) => s.schema_uuid === term,
    (s) => {
      setSelectedId(s.schema_uuid)
      setStatusFilter(prev => (prev.length === 0 || prev.includes(schemaStatus(s)) ? prev : [...prev, schemaStatus(s)]))
    }
  )

  // Only what is still in the list: a version discarded leaves the ticks.
  const pickedIds = schemas.filter(sc => ticked.has(sc.schema_uuid)).map(sc => sc.schema_uuid)
  const allShown = visibleSchemas.length > 0 && visibleSchemas.every(sc => ticked.has(sc.schema_uuid))
  const someShown = visibleSchemas.some(sc => ticked.has(sc.schema_uuid))
  const headBox = useRef(null)
  useEffect(() => { if (headBox.current) headBox.current.indeterminate = someShown && !allShown }, [someShown, allShown])
  const toggleTicked = (id) => setTicked(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  const toggleAllShown = () => setTicked(prev => {
    const next = new Set(prev)
    for (const sc of visibleSchemas) { if (allShown) next.delete(sc.schema_uuid); else next.add(sc.schema_uuid) }
    return next
  })

  // Resolved fresh every render, from the id.
  const selectedSchema = schemas.find(s => s.schema_uuid === selectedId) || null
  const selectedStatus = selectedSchema ? schemaStatus(selectedSchema) : null
  // The version it was made from, a chip in its drawer; none for a first version.
  const selectedParent = selectedSchema?.parent_schema_id
    ? schemas.find(s => s.schema_uuid === selectedSchema.parent_schema_id) || null
    : null
  // A lineage may hold at most one open draft (a partial unique index), so creating another
  // version before it is published or discarded is refused.
  const selectedDraft = selectedSchema
    ? schemas.find(s => s.parent_schema_id === selectedSchema.schema_uuid && schemaStatus(s) === SCHEMA_STATUS.DRAFT)
    : null
  const selectedForkBlocked = !canManageSchema || !!selectedDraft
  // A role that may not manage schemas reads a draft as it reads any other version.
  const selectedIsEdited = canManageSchema && isSchemaEditable(selectedSchema)
  const forkAttached = forkTarget ? attachedTo(forkTarget.schema_uuid) : []

  return (
    <div className="page-layout page-fill">
      <div className="page-main">

      <div className="card card-fill">
        <CardHeading
          icon={<IconClipboardList size={15} />}
          title="Schemas"
          description="What each device is modelled to publish, built from the Metrics page. A published schema is read-only; version it to edit."
        />

          <div className="filter-bar">
            <SearchInput
              value={schemaSearch}
              onChange={setSchemaSearch}
              placeholder="Search name, UUID, change description or template…"
              ariaLabel="Search the schema registry"
            />

            <FilterDropdown
              label="Status"
              noun="status"
              plural="statuses"
              options={STATUS_OPTIONS}
              value={statusFilter}
              onChange={setStatusFilter}
              counts={facetCounts.status}
              defaultValue={CURRENT}
              words={statusWords}
              everyIsAny
              width="md"
              tip="Current is the active and draft versions: it hides superseded ones."
            />

            <FiltersPopover activeCount={metricFilter.length ? 1 : 0} onClear={() => setMetricFilter([])}>
              <FilterList
                label="Metric"
                plural="metrics"
                options={metricNames.map(name => ({ value: name, label: name, tag: derivedNames.has(name) ? <DerivedTag /> : undefined }))}
                value={metricFilter}
                onChange={setMetricFilter}
                counts={facetCounts.metric}
                tip="The versions that model a metric, or name a derived one."
              />
            </FiltersPopover>

            <div className="filter-bar-actions">
              <ClearFilters count={schemaFilterCount} onClear={clearSchemaFilters} />
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canManageSchema}
                deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE)}
                title="Choose a device-schemas.yaml file. It is checked and shown to you before anything changes"
                onClick={() => setUploading(true)}
              >
                <IconUpload size={13} aria-hidden="true" /> Upload
              </ActionButton>
              <ActionButton
                className="btn btn-primary btn-sm"
                disabled={schemas.length === 0}
                title={pickedIds.length
                  ? `Download the ${plural(pickedIds.length, 'schema')} you ticked, as they are in force, as ${DEVICE_SCHEMAS_FILE_NAME}`
                  : schemas.length === 0 ? 'There is no schema to export' : `Download every schema in force as ${DEVICE_SCHEMAS_FILE_NAME}. Tick some to export only those`}
                onClick={() => exportSchemas(pickedIds.length ? pickedIds : null)}
              >
                <IconDownload size={13} aria-hidden="true" /> {pickedIds.length ? `Export (${pickedIds.length})` : 'Export'}
              </ActionButton>
              {/* The form for a schema, as Upload is the file for one. Every metric is one the site adopted, with its
                  catalog name and datatype, and its standard and semantic id where the row has them
                  (both are nullable). The device tags and unmodelled detection read the names. */}
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canManageSchema}
                deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE)}
                title="Compose a schema from catalog metrics. Attach it to a device on the Devices page"
                onClick={() => setShowBuilderModal(true)}
              >
                <IconClipboardList size={14} /> Build Schema from Catalog
              </ActionButton>
              {/* The same form, which first asks for an IDTA submodel template and ticks the metrics that fill it. */}
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canManageSchema}
                deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE)}
                title="Compose a schema that implements an IDTA submodel template, from the catalog metrics that fill its elements"
                onClick={() => setTemplateBuilder('')}
              >
                <IconFileCode size={14} /> Build Schema from Template
              </ActionButton>
            </div>
          </div>

        {/* Named here because the metric filter sits inside the popover, out of sight, as Devices names its schema. */}
        {metricFilter.length > 0 && (
          <div className="card-body">
            <div className="form-hint">
              Showing the versions that use {metricFilter.length === 1 ? 'the metric' : 'any of the metrics'}{' '}
              {metricFilter.map((name, i) => (
                <React.Fragment key={name}>{i > 0 && ', '}<strong className="mono">{name}</strong></React.Fragment>
              ))}.
            </div>
          </div>
        )}

        {!loaded ? <LoadingState label="schemas" /> : visibleSchemas.length === 0 ? (
          <EmptyState
            icon={<IconClipboardList size={36} />}
            filtered={schemas.length > 0}
            message="No schemas registered yet — build one from the metric catalog."
            filteredMessage={schemaSearchTerm
              ? <>No schema matches <strong>{schemaSearch.trim()}</strong>.</>
              : metricFilter.length ? 'No schema version in this lifecycle state uses that metric.' : 'No schema versions in this lifecycle state.'}
          />
        ) : (
          <div className="table-wrap">
            {/* Fits its card: a column the card has no room for goes, and the drawer has it (App.css). */}
            <table className="table-fit">
              <thead>
                <tr>
                  <th className="automation-select">
                    <input
                      ref={headBox}
                      type="checkbox"
                      aria-label="Select every schema shown"
                      checked={allShown}
                      onChange={toggleAllShown}
                    />
                  </th>
                  <SortHeader sort={sort} column="name" className="fit-name">Schema Name</SortHeader>
                  <SortHeader sort={sort} column="version" title="Lineage position and lifecycle state. Only a draft is editable.">Version</SortHeader>
                  <SortHeader sort={sort} column="change" className="fit-700" title="Why this version exists, recorded when it was created">Change Description</SortHeader>
                  <SortHeader sort={sort} column="devices" title="Devices in service using this version, not counting quarantined ones, each opening on the Devices page.">Devices</SortHeader>
                </tr>
              </thead>
              <tbody>
                {visibleSchemas.map(sch => {
                  const count = deviceCountFor(sch.schema_uuid)
                  const status = schemaStatus(sch)
                  const toggle = () => setSelectedId(id => id === sch.schema_uuid ? null : sch.schema_uuid)
                  return (
                    <tr
                      key={sch.schema_uuid}
                      className={`row-selectable${selectedId === sch.schema_uuid ? ' row-selected' : ''}${status === SCHEMA_STATUS.ARCHIVED ? ' row-archived' : ''}`}
                      onClick={rowSelectHandler(toggle)}
                      // In the Tab order, and Enter or Space opens it. Only when the row itself has
                      // focus: the link and the copy chip inside it answer their own keys.
                      tabIndex={0}
                      onKeyDown={e => {
                        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                        e.preventDefault()
                        toggle()
                      }}
                    >
                      <td className="automation-select">
                        <input
                          type="checkbox"
                          aria-label={`Select ${sch.schema_name}`}
                          checked={ticked.has(sch.schema_uuid)}
                          onChange={() => toggleTicked(sch.schema_uuid)}
                        />
                      </td>
                      <td className="fit-name">
                        {/* One line, cut and sliding, so every row is one height. A published version
                            is read-only, and the lock says so on the row; the Version header says why. */}
                        <div className="fit-name-line">
                          <strong><OverflowText>{sch.schema_name}</OverflowText></strong>
                          {!isSchemaEditable(sch) && (
                            <span className="cell-meta badge-follow" role="img" aria-label="Read-only">
                              <IconLock size={11} />
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="badge-line">
                          <span className={`badge badge-sm ${statusBadgeClass(status)}`}>
                            {schemaVersionLabel(sch)}
                          </span>
                        </div>
                      </td>
                      {/* Free text, so one line cut to its share, sliding; the drawer has the whole. */}
                      <td className="cell-meta fit-700">
                        {sch.change_description ? <div className="cut-line"><OverflowText>{sch.change_description}</OverflowText></div> : NO_VALUE}
                      </td>
                      <td>
                        {/* The devices themselves, a chip each; past three, one link to the Devices
                            page filtered to this schema. None is the quiet dash. */}
                        {count > 0 ? (
                          <TagList
                            line
                            tags={devicesForSchema(sch.schema_uuid).map(d => ({
                              key: d.asset_id,
                              label: d.asset_name,
                              chip: <RecordChip {...deviceChipProps(d)} onNavigate={() => onSelectDevice?.(d.asset_id)} />
                            }))}
                            more={{ to: devicesForSchemaUrl(sch.schema_uuid), title: `Show every device using ${sch.schema_name} on the Devices page`, noun: 'devices' }}
                          />
                        ) : <span className="cell-meta">{NO_VALUE}</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Keyed on the schema UUID so switching versions remounts the modal; otherwise the editor's
          seeded metric selection would survive the switch. */}
      {detailSchema && (
        <SchemaDetailModal
          key={detailSchema.schema_uuid}
          schema={detailSchema}
          schemas={schemas}
          catalog={catalog}
          templates={templateElements}
          releases={templateReleases}
          deviceCount={attachedTo(detailSchema.schema_uuid).length}
          canManage={canManageSchema}
          showToast={showToast}
          onFork={() => { setForkTarget(detailSchema); setDetailSchema(null) }}
          onSaveDraft={handleSaveDraft}
          onPublish={handlePublish}
          onDiscard={() => setDiscardTarget(detailSchema)}
          onClose={() => setDetailSchema(null)}
        />
      )}

      {/* Typed confirmation, because this destroys work: a draft is somebody's editing session, and
          the delete cascades to device attachments made to try it out. */}
      {discardTarget && (
        <ConfirmModal
          title="Discard Draft"
          subject={discardTarget.schema_name}
          icon={<IconTrash size={18} />}
          message={
            <>
              Discard draft <strong>{discardTarget.schema_name}</strong> (v{discardTarget.version})?
              {' '}Its predecessor stays exactly as it is — active, attached, unarchived — so the
              lineage returns to the state it was in before the fork. Any devices attached to try
              this draft out are detached with it. This cannot be undone.
            </>
          }
          requireTyped={discardTarget.schema_name}
          requireTypedLabel="schema name"
          confirmLabel="Discard Draft"
          pendingLabel="Discarding…"
          onConfirm={handleDiscardDraft}
          onCancel={() => setDiscardTarget(null)}
        />
      )}

      {/* Every attachment, not the count's: publishing moves archived devices and replay lanes too. */}
      {forkTarget && (
        <SchemaForkModal
          schema={forkTarget}
          deviceCount={forkAttached.length}
          replayLaneCount={forkAttached.filter(isShadowDevice).length}
          archivedCount={forkAttached.filter(d => d.is_archived && !isShadowDevice(d)).length}
          onConfirm={handleFork}
          onCancel={() => setForkTarget(null)}
        />
      )}

      {/* The drawer's selection is the starting target; the dialog's own select still lets it be
          changed, so one payload can be tested against two versions without retyping it. */}
      {showValidateModal && (
        <ValidatePayloadModal
          schemas={schemas}
          initialSchemaUuid={selectedSchema?.schema_uuid}
          onClose={() => setShowValidateModal(false)}
        />
      )}
      {uploading && (
        <ApplySchemasModal
          showToast={showToast}
          onApplied={applied}
          onClose={() => setUploading(false)}
        />
      )}
      {showBuilderModal && <SchemaBuilderModal catalog={catalog} onSubmit={handleBuilderSubmit} onCancel={() => setShowBuilderModal(false)} />}
      {templateBuilder !== null && (
        <SchemaBuilderModal
          fromTemplate
          catalog={catalog}
          templates={templateElements}
          initialTemplate={templateBuilder}
          onSubmit={handleBuilderSubmit}
          onCancel={() => setTemplateBuilder(null)}
        />
      )}
      </div>

      <ContextPanel
        open={!!selectedSchema}
        onClose={() => setSelectedId(null)}
        type="SCHEMA"
        icon={<IconClipboardList size={16} />}
        onCopy={showToast}
        title={selectedSchema?.schema_name || ''}
        subtitle={selectedSchema && (
          <>
            <span className={`badge badge-sm ${statusBadgeClass(selectedStatus)}`}>
              {statusLabel(selectedStatus)}
            </span>
            <span className="badge badge-sm badge-neutral badge-follow">{schemaVersionLabel(selectedSchema)}</span>
          </>
        )}
        recordId={selectedSchema && { label: 'Schema UUID', value: selectedSchema.schema_uuid }}
        fields={selectedSchema ? [
          { label: 'Version', value: schemaVersionLabel(selectedSchema) },
          {
            label: 'Lifecycle',
            value: statusLabel(selectedStatus),
            help: isSchemaEditable(selectedSchema)
              ? 'A draft. This is the only state in which a schema can be edited.'
              : 'Published or archived, and therefore immutable. Create a version to make changes.'
          },
          { label: 'Change Description', value: selectedSchema.change_description || null, full: true },
          {
            // A link to the templates, as the template is reference data with no drawer of its own.
            label: 'Template',
            value: selectedSchema.template_id ? (
              <RouteLink className="count-link" to={templatesUrl()} title="Open the submodel templates on the Vocabulary page">
                {templateOf(selectedSchema)?.title ?? selectedSchema.template_id}
              </RouteLink>
            ) : null,
            full: true,
            help: 'The submodel template this version is built from: one Aber comes with, or one an Administrator added. Each metric that fills one of its elements exports with the element\'s semantic id.'
          },
          {
            label: 'Parent Schema',
            value: selectedSchema.parent_schema_id
              ? (selectedParent
                ? <RecordChip kind="schemas" to={schemaUrl(selectedParent.schema_uuid)} name={selectedParent.schema_name} />
                : selectedSchema.parent_schema_id)
              : null,
            full: true,
            help: 'The version this one was created from. Absent on the first version of a lineage.'
          },
          {
            label: 'Derived Metrics',
            value: selectedSchema.derived_metrics?.length > 0 ? (
              <div className="context-device-list">
                {selectedSchema.derived_metrics.map(name => {
                  const metric = catalog.find(m => m.name === name)
                  return (
                    <RecordChip key={name} kind="metric_catalog" to={metricUrl(metric?.metric_uuid, metric?.deprecated, true)} name={name} />
                  )
                })}
              </div>
            ) : null,
            full: true,
            help: 'The derived metrics a device bound to this version gets. Aber computes them, so no device publishes one.'
          },
          {
            // The chips answer which devices; the action below opens the Devices page filtered to
            // this schema, for when the answer is forty of them. Both are the column's count.
            label: 'Devices',
            value: (() => {
              const counted = devicesForSchema(selectedSchema.schema_uuid)
              if (counted.length === 0) return null
              return (
                <div className="context-device-list">
                  {counted.map(d => (
                    <RecordChip
                      key={d.asset_id}
                      kind="devices"
                      to={deviceUrl(d.asset_id)}
                      onNavigate={() => onSelectDevice?.(d.asset_id)}
                      name={d.asset_name}
                    />
                  ))}
                </div>
              )
            })(),
            full: true,
            help: 'Devices in service using this exact version, not counting quarantined, archived or replay-lane ones. Each opens on the Devices page.'
          },
        ] : []}
        actions={selectedSchema ? [
          {
            label: selectedIsEdited ? 'Edit Draft' : 'View Schema Detail',
            icon: selectedIsEdited ? <IconPencil size={13} /> : <IconClipboardList size={13} />,
            onClick: () => setDetailSchema(selectedSchema),
            primary: true,
            title: selectedIsEdited
              ? 'Edit this draft version and publish it'
              : 'View this version — its definition, change description and lineage'
          },
          // Offered only on the head of a lineage: a draft is not one and an archived version is
          // history. Shown disabled where meaningful but blocked, never where meaningless.
          canForkSchema(selectedSchema) && {
            label: `Create Version v${nextVersion(selectedSchema)}`,
            icon: <IconGitBranch size={13} />,
            onClick: () => setForkTarget(selectedSchema),
            disabled: selectedForkBlocked,
            title: !canManageSchema
              ? requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE)
              : selectedDraft
                ? `A draft (${selectedDraft.schema_name}) already exists — publish or discard it first`
                : `Create Version v${nextVersion(selectedSchema)}: an editable Draft v${nextVersion(selectedSchema)}, carrying every metric this version models`
          },
          {
            label: `View in Devices (${deviceCountFor(selectedSchema.schema_uuid)})`,
            icon: <IconCpu size={13} />,
            to: devicesForSchemaUrl(selectedSchema.schema_uuid),
            onClick: () => onSelectSchema?.(selectedSchema.schema_uuid),
            disabled: deviceCountFor(selectedSchema.schema_uuid) === 0,
            title: deviceCountFor(selectedSchema.schema_uuid) === 0
              ? 'No device in service uses this schema version'
              : 'Open the Devices page filtered to this schema'
          },
          {
            label: 'Validate Payload', icon: <IconCheck size={13} />,
            onClick: () => setShowValidateModal(true),
            disabled: !selectedSchema.schema_definition,
            title: selectedSchema.schema_definition
              ? `Judge one DDATA payload against ${lineageVersionLabel(selectedSchema)} (${statusLabel(schemaStatus(selectedSchema))}), by ingestion's Schema Conformance rules`
              : 'This version has no definition to validate against'
          },
          {
            // The schema as it is in force, whichever version is open: a file an upload reads back.
            label: 'Export YAML', icon: <IconDownload size={13} />,
            onClick: () => exportSchemas([selectedSchema.schema_uuid]),
            title: `Save this schema, as it is in force, as ${DEVICE_SCHEMAS_FILE_NAME}. Upload it on another site, or change it and upload it here`
          },
          // Withheld from a reader who may not open the Audit Trail, as every drawer's View in Audit Trail is.
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: trailUrl(selectedSchema.schema_uuid, 'SCHEMA'),
            title: 'Open the Audit Trail filtered to this schema version'
          },
        ].filter(Boolean) : []}
      />
    </div>
  )
}
