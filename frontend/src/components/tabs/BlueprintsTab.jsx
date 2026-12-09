import React, { useCallback, useMemo, useState } from 'react'
import { api } from '../../api'
import { refreshInterval } from '../../constants'
import { useUrlState } from '../../hooks/useUrlState'
import { usePolling } from '../../hooks/usePolling'
import { useSortableRows } from '../../hooks/useTableSort'
import { automationUrl, automationsForBlueprintUrl } from '../../routes'
import { ActionButton } from '../common/ActionButton'
import { Callout } from '../common/Callout'
import { ClearFilters } from '../common/ClearFilters'
import { rowSelectHandler } from '../common/ContextPanel'
import { EmptyState } from '../common/EmptyState'
import { IconFileCode, IconUpload } from '../common/Icons'
import { LoadingState } from '../common/LoadingState'
import { OverflowText } from '../common/OverflowText'
import { RecordChip } from '../common/RecordChip'
import { SearchInput } from '../common/SearchInput'
import { ColumnHeader, SortHeader } from '../common/SortHeader'
import { TagList } from '../common/TagList'
import { ApplyBlueprintModal } from '../modals/ApplyBlueprintModal'
import { BlueprintDrawer } from './BlueprintDrawer'
import { renderBlueprintYaml } from '../../utils/automationYaml'
import { blueprintEntries, blueprintFileName } from '../../utils/automationBlueprints'
import { AUTOMATION_WRITE_TITLE } from '../../utils/automations'
import { downloadBlob } from '../../utils/downloadBlob'

/** The sortable columns; with none chosen, the blueprints are in name order. */
const COLUMNS = {
  name: { type: 'text', value: e => e.name },
  inputs: { type: 'number', value: e => e.inputs.length },
  uses: { type: 'number', value: e => e.uses.length },
}

/**
 * The Blueprints tab of the Automations page (0376): one automation with named inputs where the machines
 * differ, used for many machines. Each row says the blueprint's name and id, its description, its
 * inputs, and the automations made from it as chips, each opening in its drawer, then "and N more",
 * which opens the Automations tab on all of them (`?blueprint=<id>`). A row opens the blueprint's drawer,
 * `?blueprint=<id>` here (BlueprintDrawer). Upload reads a blueprint file, checks it and shows what it
 * would change before it does (ApplyBlueprintModal): a file with the id of one here changes it, and every
 * automation made from it with it. None ship with Aber: the reference has example files to upload.
 * Every role reads it; Administrators and Shopfloor Managers write.
 *
 * @param {node} head The page's heading and tab strip, which the Automations tab owns.
 */
export function BlueprintsTab({ head, showToast, canWrite, canReadTrail }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [search, setSearch] = useUrlState('search', '')
  const [openKey, setOpenKey] = useUrlState('blueprint', '')
  const [uploading, setUploading] = useState(false)

  const load = useCallback(async (signal) => {
    try {
      setData(await api.readAutomationBlueprints({ signal }))
      setError(null)
    } catch (e) {
      setError(e.message || 'The blueprints could not be read.')
      throw e
    }
  }, [])
  // An automation made from one, or detached from it, changes what its row lists: the polling reads it.
  usePolling(load, refreshInterval())
  const reload = () => load().catch(() => {})

  const entries = useMemo(() => (data ? blueprintEntries(data) : []), [data])
  const needle = search.trim().toLowerCase()
  const shown = useMemo(() => entries.filter(e => !needle || e.search.includes(needle)), [entries, needle])
  const [rows, sort] = useSortableRows(shown, COLUMNS)

  // The drawer's blueprint: any blueprint, whether or not the search shows its row.
  const open = openKey ? entries.find(e => e.key === openKey) ?? null : null
  const unknown = openKey !== '' && data !== null && open === null

  const select = (e) => setOpenKey(current => (current === e.key ? '' : e.key))
  const clear = () => setSearch('')
  const filterCount = needle ? 1 : 0

  const exportBlueprint = (entry) => {
    const name = blueprintFileName(entry.key)
    downloadBlob(new Blob([renderBlueprintYaml(entry)], { type: 'application/yaml;charset=utf-8' }), name)
    showToast(`Exported blueprint '${entry.name}' to ${name}`, 'success')
  }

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
              placeholder="Search blueprints…"
              ariaLabel="Search blueprints by name, id, input or the automations made from them"
            />
            <div className="filter-bar-actions">
              <ClearFilters count={filterCount} onClear={clear} />
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canWrite}
                deniedTitle={AUTOMATION_WRITE_TITLE}
                title="Choose a blueprint file. It is checked, and what it would change is shown to you, before anything changes"
                onClick={() => setUploading(true)}
              >
                <IconUpload size={13} aria-hidden="true" /> Upload
              </ActionButton>
            </div>
          </div>

          {unknown && (
            <Callout tone="info" role="status">
              No blueprint has the id <span className="mono">{openKey}</span>. It may have been deleted.
            </Callout>
          )}

          {error && data === null ? (
            <Callout tone="danger">{`The blueprints could not be read: ${error}`}</Callout>
          ) : data === null ? (
            <LoadingState label="blueprints" />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<IconFileCode size={36} />}
              filtered={entries.length > 0}
              message="No blueprint yet. A blueprint is one rule with inputs where the machines differ. Choose Upload to add one: the Automations reference has example files."
              filteredMessage={<>No blueprint matches <strong>{search.trim()}</strong>.</>}
            />
          ) : (
            <div className="table-wrap">
              {/* Fits its card: a column the card has no room for goes; the blueprint's drawer has it (App.css). */}
              <table className="table-fit">
                <caption className="sr-only">Blueprints, with their inputs and the automations made from each</caption>
                <thead>
                  <tr>
                    <SortHeader sort={sort} column="name" className="fit-name" title="The name each blueprint is given, with its id under it">Blueprint</SortHeader>
                    <ColumnHeader className="fit-1100" title="What it is for, in its own words">Description</ColumnHeader>
                    <SortHeader sort={sort} column="inputs" className="fit-880" title="What an automation made from it gives. Open the blueprint to read what each takes.">Inputs</SortHeader>
                    <SortHeader sort={sort} column="uses" title="The automations made from it, each opening in its drawer">Used by</SortHeader>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(e => (
                    <tr key={e.key} {...rowProps(e)}>
                      {/* The name and its id a line each, cut and sliding, so every row is one height. */}
                      <td className="fit-name">
                        <div className="fit-name-line"><strong><OverflowText>{e.name}</OverflowText></strong></div>
                        <OverflowText className="cell-meta mono">{e.key}</OverflowText>
                      </td>
                      <td className="cell-meta fit-1100">
                        <div className="cut-line"><OverflowText>{e.description || ''}</OverflowText></div>
                      </td>
                      {/* The names alone: the drawer says what each takes. */}
                      <td className="cell-meta fit-880">
                        <div className="cut-line"><OverflowText>{e.inputsText}</OverflowText></div>
                      </td>
                      <td>
                        <TagList
                          line
                          tags={e.uses.map(u => ({ key: u.key, label: u.alias, chip: <RecordChip kind="automations" to={automationUrl(u.key)} name={u.alias || u.key} /> }))}
                          more={{ to: automationsForBlueprintUrl(e.key), title: `Open the Automations tab on every automation made from ${e.name}`, noun: 'automations' }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <BlueprintDrawer
        entry={open}
        canWrite={canWrite}
        canReadTrail={canReadTrail}
        showToast={showToast}
        onClose={() => setOpenKey('')}
        onExport={exportBlueprint}
        onDeleted={() => { setOpenKey(''); reload() }}
      />
      {uploading && (
        <ApplyBlueprintModal
          showToast={showToast}
          onApplied={(results) => {
            setUploading(false)
            reload()
            if (results[0]?.key) setOpenKey(results[0].key)
          }}
          onClose={() => setUploading(false)}
        />
      )}
    </div>
  )
}
