import React, { createContext, useContext, useState } from 'react'
import { api } from '../../api'
import { IconCheck, IconX } from './Icons'
import { ActionButton } from './ActionButton'
import { AcknowledgeAlertModal, WithdrawAcknowledgementModal } from '../modals/AcknowledgeAlertModal'
import { alertSubjectUrl, isAcknowledged, mayAcknowledge, mayWithdraw } from '../../utils/alertAcknowledgement'

/**
 * The firing alerts the counter holds (`platform_alerts_active`, with each acknowledger's name) and who
 * is looking: `{ alerts, userRole, userId, showToast, canOpen }`, `canOpen(page)` saying which pages
 * an act's toast may link to. App provides it around the pages, so every drawer that shows an alert
 * reads the same live row and offers the same acts. Absent, a surface shows no act.
 */
export const AlertActsContext = createContext(null)

/** The context's value, or null outside App. */
export const useAlertActs = () => useContext(AlertActsContext)

/** The live row of the alert with this id, or null: what a list read without its acknowledgement shows. */
export function useLiveAlert(id) {
  const acts = useAlertActs()
  return (id && acts?.alerts?.find(a => a.id === id)) || null
}

/**
 * Acknowledge, or Withdraw once it is acknowledged, for one firing alert, in the drawer's grid of
 * buttons, with their dialogs. Who may use each is `mayAcknowledge()` and `mayWithdraw()`; neither is
 * offered to anyone else, nor outside App. Each writes an Audit Trail row and ends with a toast that
 * links to what the alert is about. `open` is the drawer's, so a closed drawer's buttons are out of
 * the tab order.
 */
export function AlertActs({ alert, open = true }) {
  const acts = useAlertActs()
  const [dialog, setDialog] = useState(null)
  if (!alert || !acts) return null
  const acked = isAcknowledged(alert)
  const offered = acked ? mayWithdraw(alert, acts.userRole, acts.userId) : mayAcknowledge(acts.userRole)
  // The dialog stays while it is open: the alert may change under it as the counter reads again.
  if (!offered && !dialog) return null

  const acknowledge = async ({ reason, note }) => {
    await api.acknowledgeAlert(alert.id, reason, note)
    setDialog(null)
    acts.showToast?.(`Alert acknowledged: ${alert.alert_name}`, 'success', { to: alertSubjectUrl(alert, acts.canOpen) })
  }
  const withdraw = async () => {
    await api.withdrawAlertAcknowledgement(alert.id)
    setDialog(null)
    acts.showToast?.(`Acknowledgement withdrawn: ${alert.alert_name}`, 'success', { to: alertSubjectUrl(alert, acts.canOpen) })
  }

  return (
    <>
      {offered && (
        <div className="context-buttons alert-acts">
          {acked ? (
            <ActionButton type="button" className="btn btn-sm btn-ghost context-action" title="Count it again in the top bar"
              onClick={() => setDialog('withdraw')} tabIndex={open ? 0 : -1}>
              <IconX size={13} /> Withdraw
            </ActionButton>
          ) : (
            <ActionButton type="button" className="btn btn-sm btn-ghost context-action"
              title="Say you have it, with a reason: it stops counting in the top bar until it resolves"
              onClick={() => setDialog('acknowledge')} tabIndex={open ? 0 : -1}>
              <IconCheck size={13} /> Acknowledge
            </ActionButton>
          )}
        </div>
      )}
      {dialog === 'acknowledge' && (
        <AcknowledgeAlertModal alert={alert} onConfirm={acknowledge} onCancel={() => setDialog(null)} />
      )}
      {dialog === 'withdraw' && (
        <WithdrawAcknowledgementModal alert={alert} onConfirm={withdraw} onCancel={() => setDialog(null)} />
      )}
    </>
  )
}
