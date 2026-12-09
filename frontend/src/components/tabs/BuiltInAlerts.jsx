import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import { REALTIME_ENABLED, grafanaAlertUrl, refreshInterval } from '../../constants'
import { useUrlState } from '../../hooks/useUrlState'
import { usePolling } from '../../hooks/usePolling'
import { useRealtimeTable } from '../../hooks/useRealtimeTable'
import { useSortableRows } from '../../hooks/useTableSort'
import { Badge } from '../common/Badge'
import { BuiltInStateBadge } from '../common/BuiltInStateBadge'
import { Callout } from '../common/Callout'
import { ClearFilters } from '../common/ClearFilters'
import { rowSelectHandler } from '../common/ContextPanel'
import { EmptyState } from '../common/EmptyState'
import { FiringNow } from '../common/FiringNow'
import { IconExternalLink, IconZap } from '../common/Icons'
import { OverflowText } from '../common/OverflowText'
import { SearchInput } from '../common/SearchInput'
import { ColumnHeader, SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { RecentFiringsModal } from '../modals/RecentFiringsModal'
import { BuiltInAlertDrawer } from './BuiltInAlertDrawer'
import { lengthText, severityOf } from '../../utils/alertHistory'
import { holdSeconds, pairsText } from '../../utils/automations'
import {
  BUILT_IN_RULES, EVALUATOR_WORDS, SEVERITY_RANK, SUBJECT_WORDS, builtInRule, builtInSearchText, builtInStates, grafanaEvaluatesBuiltIns,
  holdWords, isNotEvaluated, occurrenceSubject,
} from '../../utils/builtInAlerts'

/** The sortable columns; with none chosen, the rules are in the file's order, group by group. */
const COLUMNS = {
  title: { type: 'text', value: r => r.title },
  group: { type: 'text', value: r => r.group },
  severity: { type: 'number', value: r => SEVERITY_RANK[r.severity] ?? 0 },
  subject: { type: 'text', value: r => SUBJECT_WORDS[r.subject] ?? r.subject },
  hold: { type: 'number', value: r => holdSeconds(r.hold) ?? 0 },
  state: { type: 'number', value: r => (r.state ? (r.state.firing > 0 ? 2 : 0) + (r.state.notEvaluated > 0 ? 1 : 0) : 0) },
}

/** What an alert is about: a node's id as it is written, or the words for the platform or a token. */
const subjectOf = (row) => (row.sparkplug_id ? <span className="mono">{row.sparkplug_id}</span> : occurrenceSubject(row))

/**
 * A rule's Recent Firings dialog: its newest occurrences, read when it opens and again when the rule's
 * count of firing instances changes. `firingIds` is the ids of the rows firing now, or null when they
 * could not be read: a row is then firing by its own status.
 */
function BuiltInFirings({ rule, version, firingIds, onClose }) {
  const [found, setFound] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    api.readBuiltInOccurrences(rule.uid, { signal: controller.signal }).then(
      rows => { setFound(rows); setError(null) },
      e => { if (!controller.signal.aborted) setError(e.message || 'They could not be read.') }
    )
    return () => controller.abort()
  }, [rule.uid, version])

  const rows = useMemo(() => found && found.map(row => {
    const firing = row.status === 'firing' && (!firingIds || firingIds.has(row.id))
    return {
      id: row.id,
      startsAt: row.starts_at,
      subject: occurrenceSubject(row),
      severity: row.severity,
      notEvaluated: isNotEvaluated(row),
      firing,
      // A resolved row without its end says nothing of how long it fired.
      length: firing || row.ends_at ? lengthText({ starts_at: row.starts_at, ended_at: firing ? null : row.ends_at, firing }) : null,
      labels: pairsText(row.labels),
    }
  }), [found, firingIds])

  return (
    <RecentFiringsModal
      subject={rule.title}
      lead="The newest times this rule raised an alert, newest first, with the labels each carried. Those that record it could not be evaluated are here too."
      rows={rows}
      error={error}
      subjectHeading="Subject"
      emptyText="No alert from this rule is on record."
      onClose={onClose}
    />
  )
}

/**
 * The Built-in tab of the Automations page: every alert Aber raises about itself, read from the file
 * that provisions the rules (builtInAlerts.generated.json), never from Grafana. Read-only, and every
 * role reads it. Each row says what the rule is about, how long it holds, what fires it and what
 * evaluates it, and its state: how many instances are firing, whether a rule could not be evaluated,
 * or "Not firing", never "OK". A row opens the rule's drawer, `?rule=<uid>`, which is where every
 * surface that shows a platform alert leads, with the rule's title in the search; its Recent Firings
 * dialog is `?firings=1`. A uid no built-in rule has, a rule a site wrote for itself, gets a notice
 * instead, which lists that rule's alerts firing now, each with Acknowledge or Withdraw as a drawer's are.
 *
 * @param {node} head The page's heading and tab strip, which the Automations tab owns.
 */
export function BuiltInAlerts({ head, showToast }) {
  const [search, setSearch] = useUrlState('search', '')
  const [ruleUid, setRuleUid] = useUrlState('rule', '')
  const [showingFirings, setShowingFirings] = useUrlState('firings', false)
  // The alerts firing now: null until the first read, and again whenever a read has failed.
  const [active, setActive] = useState(null)
  const [error, setError] = useState(null)

  const load = useCallback(async (signal) => {
    try {
      setActive(await api.readBuiltInAlerts({ signal }))
      setError(null)
    } catch (e) {
      // An old answer is not kept: a rule is not said to be quiet on what was true before the failure.
      setActive(null)
      setError(e.message || 'The alerts that are firing could not be read.')
      throw e
    }
  }, [])
  usePolling(load, refreshInterval())
  // An alert firing or resolving changes a row's state; the polling is the reconciliation.
  useRealtimeTable('platform_alerts', load, { enabled: REALTIME_ENABLED })

  const states = useMemo(() => (active ? builtInStates(active) : null), [active])
  const entries = useMemo(() => BUILT_IN_RULES.map(rule => ({
    ...rule,
    // undefined while the first read is out, null once a read has failed.
    state: states ? states.get(rule.uid) ?? { firing: 0, notEvaluated: 0 } : error ? null : undefined,
    searchText: builtInSearchText(rule),
  })), [states, error])
  const needle = search.trim().toLowerCase()
  const shown = useMemo(() => entries.filter(e => !needle || e.searchText.includes(needle)), [entries, needle])
  const [rows, sort] = useSortableRows(shown, COLUMNS)

  const selected = ruleUid ? entries.find(e => e.uid === ruleUid) ?? null : null
  // A uid no built-in rule has: a rule a site wrote for itself, or one a release retired.
  const unlisted = ruleUid !== '' && !builtInRule(ruleUid)
  const firingIds = useMemo(() => (active ? new Set(active.map(a => a.id)) : null), [active])
  // The open uid's alerts firing now, a built-in rule's or a site's own: undefined while the first read is
  // out, null once a read has failed.
  const firing = useMemo(() => {
    if (!ruleUid) return undefined
    if (!active) return error ? null : undefined
    return active.filter(a => a.rule_uid === ruleUid)
      .sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at))
      .map(a => ({ id: a.id, severity: a.severity, notEvaluated: isNotEvaluated(a), subject: subjectOf(a), startsAt: a.starts_at }))
  }, [ruleUid, active, error])

  // Another rule, or none, leaves the dialog of the one before closed.
  const selectRow = (e) => { setShowingFirings(false); setRuleUid(current => (current === e.uid ? '' : e.uid)) }
  const closeDrawer = () => { setShowingFirings(false); setRuleUid('') }
  const rowProps = (e) => ({
    className: `row-selectable${ruleUid === e.uid ? ' row-selected' : ''}`,
    tabIndex: 0,
    onClick: rowSelectHandler(() => selectRow(e)),
    onKeyDown: (ev) => {
      if (ev.target !== ev.currentTarget || (ev.key !== 'Enter' && ev.key !== ' ')) return
      ev.preventDefault()
      selectRow(e)
    },
  })

  const clear = () => setSearch('')
  const filterCount = needle ? 1 : 0

  return (
    <div className="page-layout page-fill">
      <div className="page-main">
        <div className="card card-fill">
          {head}
          <div className="filter-bar">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Search built-in alerts…"
              ariaLabel="Search the built-in alerts by name, uid, group or what fires them"
            />
            <div className="filter-bar-actions">
              <ClearFilters count={filterCount} onClear={clear} />
            </div>
          </div>

          {error && (
            <Callout tone="warning" role="status">
              Which alerts are firing could not be read, so no rule says it is not firing: {error}
            </Callout>
          )}
          {unlisted && (
            <Callout tone="info" role="status">
              This release has no built-in alert with the uid <span className="mono">{ruleUid}</span>. A rule
              written on this site, or one a release has retired, is not listed here.
              {grafanaEvaluatesBuiltIns && (
                <>
                  {' '}
                  {/* A real anchor, as the drawer's action is: where a site's own rules live. */}
                  <a href={grafanaAlertUrl({ rule_uid: ruleUid })} target="_blank" rel="noopener noreferrer">
                    View in Grafana <IconExternalLink size={11} aria-hidden="true" />
                  </a>
                  , where a site's own rules live.
                </>
              )}
              {/* Its alerts firing now, each acknowledged here: the rule has no drawer to list them. */}
              <FiringNow rows={firing} />
            </Callout>
          )}

          {rows.length === 0 ? (
            <EmptyState
              icon={<IconZap size={36} />}
              filtered={entries.length > 0}
              message="This release ships no built-in alerts."
              filteredMessage={<>No built-in alert matches <strong>{search.trim()}</strong>.</>}
            />
          ) : (
            <div className="table-wrap">
              {/* Fits its card: a narrower card, or the drawer beside it, sends the columns the drawer
                  repeats to it, Evaluated by first and Fires when last (App.css). */}
              <table className="table-fit">
                <caption className="sr-only">Built-in alerts, with what each is about, what fires it and whether it is firing</caption>
                <thead>
                  <tr>
                    <SortHeader sort={sort} column="title" className="fit-name" title="The alert's name, with its rule's uid under it">Alert</SortHeader>
                    <SortHeader sort={sort} column="group" className="fit-1280" title="The group of rules it belongs to">Group</SortHeader>
                    <SortHeader sort={sort} column="severity" title="How urgent it is, as the rule sets it">Severity</SortHeader>
                    <SortHeader sort={sort} column="subject" className="fit-880" title="What the alert is about: a gateway, a machine identity's token, or the platform as a whole">Subject</SortHeader>
                    <SortHeader sort={sort} column="hold" className="fit-1100" title="How long the condition must hold before the alert fires. None fires at the first check.">Hold</SortHeader>
                    <ColumnHeader className="fit-520" title="What fires it, in words. Open the alert to read its query and threshold.">Fires when</ColumnHeader>
                    <ColumnHeader className="fit-1400" title="What checks the rule">Evaluated by</ColumnHeader>
                    <SortHeader sort={sort} column="state" title="How many instances are firing now. Not firing is not a promise: Aber cannot see that the rule was checked.">State</SortHeader>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(e => (
                    <tr key={e.uid} {...rowProps(e)}>
                      <td className="fit-name">
                        <div className="fit-name-line"><OverflowText><strong>{e.title}</strong></OverflowText></div>
                        <OverflowText className="cell-meta mono">{e.uid}</OverflowText>
                      </td>
                      <td className="cell-meta fit-1280"><div className="cut-line"><OverflowText>{e.group}</OverflowText></div></td>
                      <td><div className="badge-line"><Badge size="sm" tone={severityOf(e.severity).tone}>{severityOf(e.severity).label}</Badge></div></td>
                      <td className="cell-meta fit-880"><div className="cut-line"><OverflowText>{SUBJECT_WORDS[e.subject] ?? e.subject}</OverflowText></div></td>
                      <td className="cell-meta fit-1100"><div className="cut-line"><OverflowText>{holdWords(e.hold)}</OverflowText></div></td>
                      <td className="fit-520">
                        <div className="cut-line">
                          <Tooltip text={e.fires} describe={false}>
                            <span tabIndex={0} className="automation-summary-text"><OverflowText>{e.fires}</OverflowText></span>
                          </Tooltip>
                        </div>
                      </td>
                      <td className="cell-meta fit-1400"><div className="cut-line"><OverflowText>{EVALUATOR_WORDS[e.evaluator] ?? e.evaluator}</OverflowText></div></td>
                      <td className="built-in-state-cell"><div className="badge-line"><BuiltInStateBadge rule={e} state={e.state} /></div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <BuiltInAlertDrawer
        rule={selected}
        state={selected?.state}
        firing={selected ? firing : undefined}
        onFirings={() => setShowingFirings(true)}
        onClose={closeDrawer}
        onCopy={showToast}
      />
      {selected && showingFirings && (
        <BuiltInFirings
          key={selected.uid}
          rule={selected}
          version={`${selected.state?.firing}:${selected.state?.notEvaluated}`}
          firingIds={firingIds}
          onClose={() => setShowingFirings(false)}
        />
      )}
    </div>
  )
}
