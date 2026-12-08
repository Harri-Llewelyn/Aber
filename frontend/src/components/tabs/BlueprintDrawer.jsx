import React, { useMemo, useState } from 'react'
import { api } from '../../api'
import { navigate } from '../../hooks/useUrlState'
import { AutomationEditor } from '../common/AutomationEditor'
import { ContextPanel } from '../common/ContextPanel'
import { RecordChip } from '../common/RecordChip'
import { TagList } from '../common/TagList'
import { IconDownload, IconFileCode, IconHistory, IconPlus, IconTrash, IconZap } from '../common/Icons'
import { ConfirmModal } from '../modals/ConfirmModal'
import { automationUrl, automationsForBlueprintUrl, blueprintsUrl, newAutomationFromBlueprintUrl, trailUrl } from '../../routes'
import { renderBlueprintYaml } from '../../utils/automationYaml'
import { BLUEPRINT_SCHEMA, USES_SHOWN, inputWords } from '../../utils/automationBlueprints'
import { AUTOMATION_WRITE_TITLE } from '../../utils/automations'
import { formatDateTime, formatRelative, plural } from '../../utils/format'

/** Why Delete is held while automations are made from the blueprint: what to do first. */
export const deleteHeldWords = (uses) => {
  const n = uses.length
  return `${plural(n, 'automation')} ${n === 1 ? 'is' : 'are'} made from it. Detach ${n === 1 ? 'it' : 'them'} from it, or delete ${n === 1 ? 'it' : 'them'}, first`
}

/**
 * One blueprint's drawer, beside the Blueprints list, as an automation's is beside its list (#1223): its
 * id and description, its inputs in words, the automations made from it, each opening in its drawer,
 * past USES_SHOWN "and N more" opening the Automations tab on all of them, and when it last changed.
 * Then its file, read-only in the YAML editor: a blueprint is changed by uploading its file again.
 * Its actions are Use Blueprint, a new automation made from it in the editor with its inputs to fill
 * in; View in Automations, the Automations tab on those made from it; Export; View in Audit Trail, for
 * a reader of the trail; and Delete Blueprint, which asks for its name and is held while any automation
 * is made from it. A role that may not write has its write actions held, with who may.
 *
 * @param {object|null} entry The blueprint as blueprintEntries() gives it, or null when closed.
 */
export function BlueprintDrawer({ entry, canWrite, canReadTrail, showToast, onClose, onExport, onDeleted }) {
  const [deleting, setDeleting] = useState(null)
  const yaml = useMemo(() => (entry ? renderBlueprintYaml(entry) : ''), [entry])

  const remove = async () => {
    await api.deleteAutomationBlueprint(deleting.key)
    setDeleting(null)
    showToast(`Blueprint '${deleting.name}' deleted`, 'success', { to: blueprintsUrl() })
    onDeleted()
  }

  const uses = entry?.uses ?? []
  const fields = entry ? [
    {
      label: 'Inputs',
      value: entry.inputs.length === 0 ? null : (
        <div className="automation-watches">
          {entry.inputs.map(i => <div key={i.input}>{inputWords(i)}</div>)}
        </div>
      ),
      full: true,
      help: 'What an automation made from it gives: each input by its name, with what it takes. One with a default may be left out.',
    },
    {
      label: 'Used By',
      value: uses.length === 0 ? null : (
        <TagList
          limit={USES_SHOWN}
          tags={uses.map(u => ({ key: u.key, label: u.alias, chip: <RecordChip kind="automations" to={automationUrl(u.key)} name={u.alias || u.key} /> }))}
          more={{ to: automationsForBlueprintUrl(entry.key), title: 'Open the Automations tab on every automation made from this blueprint', noun: 'automations' }}
        />
      ),
      full: true,
      help: 'The automations made from it, each opening in its drawer. A change of the blueprint changes every one of them.',
    },
    {
      label: 'Changed',
      value: entry.updated_at ? `${formatRelative(entry.updated_at)} (${formatDateTime(entry.updated_at)})` : null,
    },
  ] : []

  const actions = entry ? [
    {
      label: 'Use Blueprint',
      icon: <IconPlus size={13} />,
      primary: true,
      disabled: !canWrite,
      // The New Automation dialog, on the Automations tab: a dialog, so a button.
      onClick: () => navigate(newAutomationFromBlueprintUrl(entry.key)),
      title: canWrite ? 'Write a new automation made from this blueprint, with its inputs to fill in' : AUTOMATION_WRITE_TITLE,
    },
    {
      label: 'View in Automations',
      icon: <IconZap size={13} />,
      to: automationsForBlueprintUrl(entry.key),
      title: 'Open the Automations tab on the automations made from this blueprint',
    },
    {
      label: 'Export',
      icon: <IconDownload size={13} />,
      title: `Download this blueprint as ${entry.key}.yaml, to upload here or on another site`,
      onClick: () => onExport(entry),
    },
    canReadTrail && entry.id && {
      label: 'View in Audit Trail', icon: <IconHistory size={13} />,
      to: trailUrl(entry.id, 'BLUEPRINT'),
      title: "Open the Audit Trail on this blueprint's own history",
    },
    {
      label: 'Delete Blueprint',
      icon: <IconTrash size={13} />,
      danger: true,
      disabled: !canWrite || uses.length > 0,
      title: !canWrite ? AUTOMATION_WRITE_TITLE : uses.length > 0 ? deleteHeldWords(uses) : 'Delete this blueprint. No automation is made from it',
      onClick: () => setDeleting(entry),
    },
  ].filter(Boolean) : []

  return (
    <>
      <ContextPanel
        open={Boolean(entry)}
        onClose={onClose}
        type="BLUEPRINT"
        onCopy={showToast}
        title={entry?.name || ''}
        icon={<IconFileCode size={16} />}
        recordId={entry && { label: 'Blueprint ID', value: entry.key }}
        description={entry && { value: entry.description }}
        fields={fields}
        beforeActions={entry && (
          <section className="automation-section blueprint-yaml" aria-labelledby="blueprint-yaml-title">
            <h4 className="automation-section-title" id="blueprint-yaml-title">YAML</h4>
            <p className="automation-note">To change it, change this file and upload it: a file with the same id changes the blueprint, and every automation made from it with it.</p>
            {/* Keyed by the blueprint, so another starts the editor afresh, scrolled to its top. */}
            <AutomationEditor key={entry.key} value={yaml} readOnly label="Blueprint YAML" schema={BLUEPRINT_SCHEMA} />
          </section>
        )}
        actions={actions}
      />
      {deleting && (
        <ConfirmModal
          title="Delete Blueprint"
          subject={deleting.name}
          icon={<IconTrash size={18} />}
          message={<>Delete <strong>{deleting.name}</strong>? No automation is made from it. The Audit Trail keeps the record of it. This cannot be undone: export it first to keep its file.</>}
          requireTyped={deleting.name}
          requireTypedLabel="blueprint name"
          confirmLabel="Delete Blueprint"
          pendingLabel="Deleting…"
          onConfirm={remove}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  )
}
