import React, { useCallback, useState } from 'react'
import { api } from '../../api'
import { ActionButton } from '../common/ActionButton'
import { Badge } from '../common/Badge'
import { Modal } from '../common/Modal'
import { IconShieldCheck } from '../common/Icons'
import { appUrl } from '../../routes'
import { useFormCheck } from '../../hooks/useFormCheck'
import { APP_READS, appLabel, grantChangedText } from '../../utils/apps'

/**
 * Change Grant, from an outside app's drawer on Access Control › Apps: an Administrator chooses
 * what the app may read as the person who signed in (`set_app_grant()`, 0381). The menu is APP_READS,
 * reads alone; none leaves the app sign-in only. The app reads a choice only where the person's own
 * role reads it too, and the database refuses its token anything else from the next request.
 * `onChanged` runs once the grant is set, so the list behind it can reload.
 */
export function AppGrantModal({ app, onClose, onChanged, showToast }) {
  const [chosen, setChosen] = useState(() => new Set(app.grant || []))
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const grant = APP_READS.map(r => r.permission).filter(p => chosen.has(p))
  const held = (app.grant || []).filter(p => APP_READS.some(r => r.permission === p))
  const check = useFormCheck({}, { unchanged: grant.join() === held.join() })

  const toggle = (permission) => setChosen(s => {
    const next = new Set(s)
    if (next.has(permission)) next.delete(permission)
    else next.add(permission)
    return next
  })

  const save = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const now = await api.setAppGrant(app.id, grant)
      onChanged?.(now)
      showToast?.(grantChangedText(app.client_name, now), 'success', { to: appUrl(app.id) })
      onClose()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }, [app, grant, onChanged, onClose, showToast])

  return (
    <Modal
      title="Change the Grant"
      subject={appLabel(app.client_name)}
      icon={<IconShieldCheck size={18} />}
      busy={busy}
      onClose={onClose}
      lead="Choose what the app may read as the person who signed in to it. Nothing changes until you select Change Grant."
      problem={check.problem}
      error={error}
      dismiss="Cancel"
      footer={(
        <ActionButton pending={busy} pendingLabel="Changing…" className="btn btn-primary" onClick={() => check.press(save)}>
          Change Grant
        </ActionButton>
      )}
    >
      <fieldset id="app-grant-reads" className="form-group fieldset-plain">
        <legend className="form-label">Reads</legend>
        {APP_READS.map(r => (
          <label key={r.permission} className="principal-hold">
            <input
              type="checkbox"
              checked={chosen.has(r.permission)}
              onChange={() => toggle(r.permission)}
              disabled={busy}
            />
            <span>
              {r.label} <Badge size="sm">{r.permission}</Badge>
              <div className="cell-meta">{r.detail}</div>
            </span>
          </label>
        ))}
        {/* Why the menu stops where it does, said where the reader is choosing. */}
        <div className="form-hint">
          Reads alone: an app never changes anything in Aber. It reads a choice only where the
          person&apos;s own role reads it too, so an Auditor&apos;s sign-in reads no asset. Choose
          none to leave it sign-in only. A change answers from the app&apos;s next request.
        </div>
      </fieldset>
    </Modal>
  )
}
