import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import { ActionButton } from '../common/ActionButton'
import { AutomationEditor } from '../common/AutomationEditor'
import { Callout } from '../common/Callout'
import CopyableId from '../common/CopyableId'
import { IconChartLine, IconCheck, IconPencil, IconPlus } from '../common/Icons'
import { LoadingState } from '../common/LoadingState'
import { Modal } from '../common/Modal'
import { ApplyAutomationsModal } from './ApplyAutomationsModal'
import { DiscardChangesModal } from './DiscardChangesModal'
import { TryAgainstHistoryModal } from './TryAgainstHistoryModal'
import { useFormCheck } from '../../hooks/useFormCheck'
import { useUnsavedEdits } from '../../hooks/useUnsavedEdits'
import { renderAutomationsYaml } from '../../utils/automationYaml'
import { buildFacts } from '../../utils/automationEditorHelp'
import { historyDevices } from '../../utils/history'
import { AUTOMATION_EXAMPLE, AUTOMATION_WRITE_TITLE, schemaComment } from '../../utils/automations'

/** A read the editor can go on without: its rows, or [] when it failed. */
const tolerated = (load) => load.then(rows => rows || [], () => [])

/**
 * Edit YAML: one automation, or a new one, in the YAML editor, in a `wide` dialog as the Derived tab's
 * editor is; `fill` gives the editor the height the rest leaves. The text is rendered from
 * `automations_document([key])` as the dialog opens, and the example in docs/automations.md for a new one. **Save** checks the text first (ApplyAutomationsModal,
 * over this dialog) and applies it only when confirmed; **Try Against History** (TryAgainstHistoryModal,
 * over it too) tries what the editor holds, saved or not. A refusal from either is marked on its lines
 * here; what only a backtest cannot try marks nothing. Closing with edits unsaved asks first
 * (useUnsavedEdits), as the Derived editor does. For a role that may not write, the editor is read-only
 * and both acts are held with the reason.
 *
 * @param {string|null} automationKey The automation's `id:`, or null for a new one.
 * @param {string} [alias] Its name, from the list, for the title until the text is read.
 * @param {boolean} canWrite
 * @param {Function} showToast
 * @param {Function} onSaved Called with the results once the text is saved; the caller closes the dialog.
 * @param {Function} onClose
 */
export function AutomationEditorModal({ automationKey = null, alias = null, canWrite, showToast, onSaved, onClose }) {
  const isNew = automationKey === null
  // `base` is what the database rendered (or the example); `text` is what the editor holds.
  const [base, setBase] = useState(() => (isNew ? { text: AUTOMATION_EXAMPLE, devices: {}, alias: null } : null))
  const [text, setText] = useState(isNew ? AUTOMATION_EXAMPLE : '')
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState(null)
  const [site, setSite] = useState(null)
  const [refusals, setRefusals] = useState(null)
  const [saving, setSaving] = useState(false)
  const [trying, setTrying] = useState(false)
  // After a save, while the page reads the list again before it closes this dialog.
  const [closing, setClosing] = useState(false)

  useEffect(() => {
    if (isNew) return undefined
    let live = true
    api.automationsDocument([automationKey]).then(
      doc => {
        if (!live) return
        if (doc.automations.length === 0) {
          setMissing(true)
          return
        }
        const rendered = renderAutomationsYaml(doc.automations, doc.devices)
        setBase({ text: rendered, devices: doc.devices, alias: doc.automations[0].alias })
        setText(rendered)
      },
      e => { if (live) setError(e.message || 'The automation could not be read.') }
    )
    return () => { live = false }
  }, [automationKey, isNew])

  // What the editor knows of this site. Each read is tolerated: the editor completes less without one.
  useEffect(() => {
    let live = true
    Promise.all([
      tolerated(api.get('/api/v1/devices')),
      tolerated(api.get('/api/v1/cells')),
      tolerated(api.get('/api/v1/areas')),
      tolerated(api.get('/api/v1/schemas')),
      tolerated(api.get('/api/v1/metric-catalog')),
    ]).then(([devices, cells, areas, schemas, catalog]) => {
      if (live) setSite({ devices: historyDevices(devices, cells, areas), schemas, catalog })
    })
    return () => { live = false }
  }, [])

  const facts = useMemo(
    () => (site ? buildFacts({ ...site, documentDevices: base?.devices ?? {} }) : null),
    [site, base]
  )

  const dirty = base !== null && text !== base.text
  const unsaved = useUnsavedEdits(dirty, onClose)
  // Save stays pressable: pressed with nothing changed, it says so (useFormCheck).
  const check = useFormCheck({}, { unchanged: !isNew && !dirty })

  const change = (next) => {
    setText(next)
    // Marks of a refusal are for the text it refused; any edit makes them stale.
    setRefusals(null)
  }

  const applied = async (results) => {
    setSaving(false)
    setClosing(true)
    try {
      await onSaved(results)
    } finally {
      setClosing(false)
    }
  }

  const name = base?.alias ?? alias ?? automationKey
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const ready = base !== null

  return (
    <>
      <Modal
        title={isNew ? 'New Automation' : 'Edit YAML'}
        subject={isNew ? null : name}
        icon={isNew ? <IconPlus size={18} /> : <IconPencil size={18} />}
        size="wide"
        fill
        lead={!canWrite
          ? 'The automation as YAML, to read and copy. Only an Administrator or a Shopfloor Manager can change it.'
          : isNew
            ? 'Write the automation as YAML, starting from the example. Nothing is saved until you check the text and confirm what it would do.'
            : 'Change the automation as YAML. Nothing is saved until you check the text and confirm what it would do.'}
        onClose={unsaved.close}
        busy={closing}
        problem={check.problem}
        dismiss={canWrite ? 'Cancel' : 'Close'}
        footer={ready && (
          <>
            <ActionButton
              className="btn btn-ghost"
              permitted={canWrite}
              deniedTitle={AUTOMATION_WRITE_TITLE}
              title="See when what the editor holds would have fired over a past window. Nothing is saved"
              onClick={() => setTrying(true)}
            >
              <IconChartLine size={13} aria-hidden="true" /> Try Against History
            </ActionButton>
            <ActionButton
              className="btn btn-primary"
              permitted={canWrite}
              deniedTitle={AUTOMATION_WRITE_TITLE}
              title="Check the YAML, and see what saving it would do, before anything is written"
              onClick={() => check.press(() => setSaving(true))}
            >
              <IconCheck size={13} aria-hidden="true" /> Save
            </ActionButton>
          </>
        )}
      >
        {missing ? (
          <Callout tone="info" role="status">
            No automation has the id <span className="mono">{automationKey}</span>. It may have been deleted.
          </Callout>
        ) : error && !ready ? (
          <Callout tone="danger">{`The automation could not be read: ${error}`}</Callout>
        ) : !ready ? (
          <LoadingState label="automation" />
        ) : (
          <div className="automation-editor-stack modal-fill">
            {isNew && <p className="automation-note">Starts from the example in the reference. Replace its device with one of yours.</p>}
            <p className="automation-note">
              Comments you type here are not kept: put words in <code>description:</code>. The name beside each device id is written again every time this opens.
            </p>
            <AutomationEditor
              value={text}
              onChange={change}
              facts={facts}
              refusals={refusals}
              readOnly={!canWrite}
            />
            <div className="automation-schema-line">
              <span>In VS Code, start your own file with this line to get the same help:</span>
              <CopyableId value={schemaComment(origin)} label="schema line" onNotify={showToast} truncate="end" />
            </div>
          </div>
        )}
      </Modal>
      {saving && (
        <ApplyAutomationsModal
          text={text}
          verb="Save"
          showToast={showToast}
          onChecked={setRefusals}
          onApplied={applied}
          onClose={() => setSaving(false)}
        />
      )}
      {trying && (
        <TryAgainstHistoryModal
          text={text}
          subject={isNew ? null : name}
          onChecked={setRefusals}
          onClose={() => setTrying(false)}
        />
      )}
      {unsaved.asking && <DiscardChangesModal onDiscard={unsaved.discard} onKeep={unsaved.keep} />}
    </>
  )
}
