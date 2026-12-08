import React from 'react'
import { grafanaAlertUrl } from '../../constants'
import { ContextPanel } from '../common/ContextPanel'
import { Badge } from '../common/Badge'
import { BuiltInStateBadge } from '../common/BuiltInStateBadge'
import { FiringNow } from '../common/FiringNow'
import { IconBell, IconClipboardList, IconExternalLink, IconHelp } from '../common/Icons'
import { openHelpAt } from '../../help/openHelp'
import { AUTOMATIONS_TABS } from '../../navigation'
import { slugify } from '../../help/syntax'
import { severityOf } from '../../utils/alertHistory'
import { EVALUATOR_WORDS, QUERY_SOURCE_WORDS, evaluatedByGrafana, holdWords, labelsText } from '../../utils/builtInAlerts'

/** The help page with a section for each built-in alert, by the rule's title: the Built-in tab's own. */
export const BUILT_IN_HELP_FILE = `pages/${AUTOMATIONS_TABS.find(t => t.id === 'built-in').help}`

/** A rule's query or queries, as the file writes them, each under what runs it. */
function Queries({ queries }) {
  return (
    <div className="built-in-queries">
      {queries.map(q => (
        <div key={q.ref} className="built-in-query">
          <div className="built-in-query-label">{q.ref} · {QUERY_SOURCE_WORDS[q.datasource] ?? q.datasource}</div>
          {/* Scrolls inside the drawer rather than widen it, so it takes focus for a keyboard. */}
          <pre className="built-in-pre mono" tabIndex={0}>{q.text}</pre>
        </div>
      ))}
    </div>
  )
}

/**
 * One built-in rule's drawer, beside the Built-in tab's table: the rule as its file writes it, then
 * what it is raising now, as an automation's drawer shows it, a link to its help entry, Recent
 * Firings, and View in Grafana while Grafana evaluates it. That action and the Built-in tab's notice
 * for an unlisted uid are the only places in the dashboard that build a Grafana address for a
 * platform alert; every other surface opens this drawer instead. Each alert firing now has
 * Acknowledge or Withdraw (FiringNow), so every alert a built-in rule raises can be acknowledged here.
 *
 * @param {object} rule One entry of BUILT_IN_RULES, or null when the drawer is closed.
 *
 * @param {object} state The rule's entry of builtInStates(), or null when the open alerts are unread.
 *
 * @param {Array|null|undefined} firing The rule's alerts firing now, as FiringNow draws them:
 *   undefined while they are read, null when they could not be.
 *
 * @param {Function} onFirings Opens the rule's Recent Firings dialog.
 */
export function BuiltInAlertDrawer({ rule, state, firing, onFirings, onClose, onCopy }) {
  const fields = rule ? [
    { label: 'Rule UID', value: rule.uid, mono: true, copyable: true },
    { label: 'Description', value: rule.description, full: true },
    {
      label: 'Query',
      value: <Queries queries={rule.queries} />,
      full: true,
      help: 'Read-only: the query as the rule file writes it. Grafana runs it every minute.',
    },
    {
      label: 'Threshold',
      value: rule.threshold,
      mono: true,
      full: true,
      help: 'last(A) is the newest value the query named A returns. The alert fires when this holds for the hold below.',
    },
    { label: 'Hold', value: holdWords(rule.hold), help: 'How long the condition must stay true before the alert fires. None fires at the first check.' },
    {
      label: 'Labels',
      value: <div className="built-in-labels mono">{labelsText(rule.labels).split('\n').map(line => <div key={line}>{line}</div>)}</div>,
      full: true,
      help: 'Each alert instance carries these. The entity_type says what it is about, and severity how urgent it is.',
    },
    {
      label: 'Summary',
      value: rule.summary,
      full: true,
      help: 'The sentence the alert carries. Where it holds {{ }}, Grafana fills in a value when it fires.',
    },
    { label: 'Group', value: rule.group },
    { label: 'Evaluated by', value: EVALUATOR_WORDS[rule.evaluator] ?? rule.evaluator },
  ] : []

  const actions = rule ? [
    {
      label: 'View Help',
      icon: <IconHelp size={13} />,
      primary: true,
      title: 'What this alert means and what to check first',
      onClick: () => openHelpAt(BUILT_IN_HELP_FILE, slugify(rule.title)),
    },
    {
      label: 'Recent Firings',
      icon: <IconClipboardList size={13} />,
      title: 'The latest times this rule raised an alert, with their labels',
      onClick: onFirings,
    },
    evaluatedByGrafana(rule) && {
      label: 'View in Grafana',
      icon: <IconExternalLink size={13} />,
      href: grafanaAlertUrl({ rule_uid: rule.uid }),
      title: 'Open this rule in Grafana, in a new tab. Its state history is there.',
    },
  ].filter(Boolean) : []

  return (
    <ContextPanel
      open={Boolean(rule)}
      onClose={onClose}
      type="ALERT"
      subject="rule"
      onCopy={onCopy}
      title={rule?.title || ''}
      icon={<IconBell size={16} />}
      subtitle={rule && (
        <span className="built-in-subtitle">
          <Badge tone={severityOf(rule.severity).tone} size="sm">{severityOf(rule.severity).label}</Badge>
          <BuiltInStateBadge rule={rule} state={state} />
        </span>
      )}
      fields={fields}
      beforeActions={rule && <FiringNow rows={firing} />}
      actions={actions}
    />
  )
}
