import React, { useId, useMemo, useState } from 'react'
import { api } from '../../api'
import { Modal } from '../common/Modal'
import { ActionButton } from '../common/ActionButton'
import { ApplyResults } from '../common/ApplyResults'
import { DropZone } from '../common/DropZone'
import { RecordChip } from '../common/RecordChip'
import { IconFileCode, IconUpload } from '../common/Icons'
import { RequiredMark } from '../common/RequiredMark'
import { describeApply, useApplyPreview } from '../../hooks/useApplyPreview'
import { useFormCheck } from '../../hooks/useFormCheck'
import { useYamlFile } from '../../hooks/useYamlFile'
import { AUTOMATION_FILE_MAX_BYTES, parseAutomationsYaml } from '../../utils/automationYaml'
import { plural } from '../../utils/format'
import { automationUrl, blueprintUrl, blueprintsUrl } from '../../routes'
import { changeWords, refusedCount, resultStatus } from '../../utils/automations'

/** The automations a blueprint's change reaches, as the preview lists them: each made from it, changed or refused. */
function UsesList({ uses }) {
  return (
    <ul className="apply-results" aria-label="The automations made from this blueprint, as the change leaves them">
      {uses.map(u => {
        const status = resultStatus(u.status)
        return (
          <li key={u.key} className="apply-result">
            <span className={`badge badge-sm badge-${status.tone}`}>{status.label}</span>
            <RecordChip kind="automations" to={automationUrl(u.key)} name={u.alias || u.key} />
            {u.status === 'changed' && u.changes?.length > 0 && <span className="apply-changes">changes {changeWords(u.changes)}</span>}
          </li>
        )
      })}
    </ul>
  )
}

/** What the preview says the change does to the automations made from the blueprint, in one sentence. */
export function usesWords(result) {
  const uses = result?.uses || []
  if (uses.length === 0) return result?.status === 'new' ? null : 'No automation is made from it.'
  const changed = uses.filter(u => u.status === 'changed').length
  const refused = uses.filter(u => u.status === 'refused').length
  if (refused > 0) return `It would leave ${plural(refused, 'automation')} made from it refused, so it cannot be saved as it is.`
  if (changed === 0) return `${plural(uses.length, 'automation')} made from it ${uses.length === 1 ? 'stays' : 'stay'} as ${uses.length === 1 ? 'it is' : 'they are'}.`
  const rest = uses.length - changed
  return `This changes ${plural(changed, 'automation')}${rest > 0 ? `. ${plural(rest, 'other')} made from it ${rest === 1 ? 'stays' : 'stay'} as ${rest === 1 ? 'it is' : 'they are'}` : ''}.`
}

/**
 * Upload Blueprint: a file of one blueprint, checked and shown before anything changes, as an upload of
 * automations is (ApplyAutomationsModal, useApplyPreview, ApplyResults). The check is
 * `apply_automation_blueprint(doc, true)`, and confirming is the same call with `false`. A file with the
 * id of a blueprint already here changes it, and every automation made from it is expanded again with
 * it, in one act: the preview says how many that changes and lists them, and one the change would leave
 * refused refuses the change, with its name and why on the line of the blueprint that causes it.
 *
 * @param {Function} showToast Says the act once it is saved, linking to the blueprint.
 * @param {Function} onApplied Called with the result once it is saved; the caller closes the dialog.
 * @param {Function} onClose
 */
export function ApplyBlueprintModal({ showToast, onApplied, onClose }) {
  const uid = useId()
  const upload = useYamlFile({ maxBytes: AUTOMATION_FILE_MAX_BYTES, holds: 'a blueprint' })
  const source = upload.file?.name ?? null
  const parsed = useMemo(() => upload.file && parseAutomationsYaml(upload.file.text), [upload.file])
  const [preview, setPreview] = useApplyPreview(parsed, () => api.applyAutomationBlueprint(parsed.document, true))
  const [applyError, setApplyError] = useState(null)
  const [applying, setApplying] = useState(false)
  const { results, unread, checking, problem, held, unchanged } = describeApply(preview, parsed, 'blueprint')
  const check = useFormCheck({ file: { id: `${uid}-file`, missing: upload.missing } }, { unchanged })
  const result = results[0] ?? null
  const shownUses = (result?.uses || []).filter(u => u.status !== 'unchanged')

  const confirm = async () => {
    setApplyError(null)
    setApplying(true)
    try {
      const done = await api.applyAutomationBlueprint(parsed.document, false)
      // Another writer may have changed an automation made from it since the preview.
      if (refusedCount(done) > 0) {
        setPreview({ phase: 'ready', results: done, error: null })
        return
      }
      const saved = done[0]
      const changed = (saved.uses || []).filter(u => u.status === 'changed').length
      showToast(`Blueprint '${parsed.document?.blueprint?.name ?? saved.key}' ${saved.status === 'new' ? 'created' : 'changed'}${changed ? `, and ${plural(changed, 'automation')} made from it` : ''}`,
        'success', { to: saved.key ? blueprintUrl(saved.key) : blueprintsUrl() })
      onApplied(done)
    } catch (e) {
      setApplyError(e.message || 'The blueprint could not be saved.')
    } finally {
      setApplying(false)
    }
  }

  return (
    <Modal
      title={source ? 'Save Blueprint' : 'Upload Blueprint'}
      subject={source}
      icon={source ? <IconFileCode size={18} /> : <IconUpload size={18} />}
      size="lg"
      lead="A file of one blueprint. A file with the id of one already here changes it, and every automation made from it changes with it, all of them or none. Nothing changes until you confirm."
      problem={problem ?? check.problem}
      error={applyError}
      busy={applying}
      onClose={onClose}
      dismiss="Cancel"
      footer={(
        <ActionButton
          className="btn btn-primary"
          pending={applying || checking}
          pendingLabel={checking ? 'Checking…' : 'Saving…'}
          disabled={held}
          onClick={() => check.press(confirm)}
        >
          Save Blueprint
        </ActionButton>
      )}
    >
      <div className="form-group">
        <label className="form-label" id={`${uid}-file-label`} htmlFor={`${uid}-file`}>File <RequiredMark /></label>
        <DropZone
          id={`${uid}-file`}
          labelledBy={`${uid}-file-label`}
          required
          prompt="Drop a blueprint file here, or click to choose one"
          {...upload.zone}
          error={check.errors.file}
          disabled={applying}
          testId="blueprint-file"
        />
      </div>

      {preview.phase === 'checking' && <p className="apply-note" role="status">Checking the file…</p>}
      {preview.phase === 'failed' && <p className="apply-note apply-note-problem" role="alert">{preview.error}</p>}

      {unread && (
        <ul className="apply-results" aria-label="Problems in the file">
          {parsed.errors.map((e, i) => (
            <li key={i} className="apply-result">
              <span className="apply-line mono">Line {e.line}</span>
              <span>{e.message}</span>
            </li>
          ))}
        </ul>
      )}

      {preview.phase === 'ready' && result && (
        <>
          {unchanged && <p className="apply-note">The blueprint here is already as the file says. Nothing would change.</p>}
          <ApplyResults
            results={results}
            parsed={parsed}
            label="What the blueprint would become"
            nameOf={r => r.key ?? 'The file'}
            noteOf={r => (r.status === 'changed' && r.changes?.length > 0 ? `changes ${changeWords(r.changes)}` : null)}
          />
          {usesWords(result) && <p className="apply-summary" role="status">{usesWords(result)}</p>}
          {shownUses.length > 0 && <UsesList uses={shownUses} />}
        </>
      )}
    </Modal>
  )
}
