import React from 'react'
import { IconX } from '../common/Icons'
import { ConfirmModal } from './ConfirmModal'

/**
 * The question a YAML editor's dialog asks before it closes on edits nobody saved: the Automations
 * page's Edit YAML and the Derived tab's editor ask it alike (useUnsavedEdits). Drawn over the editor,
 * so Escape answers the question first, and Cancel goes back to the editor with the edits as they were.
 */
export function DiscardChangesModal({ onDiscard, onKeep }) {
  return (
    <ConfirmModal
      title="Discard Changes"
      icon={<IconX size={18} />}
      message="What you typed in the editor has not been saved. Discarding it closes the editor and writes nothing."
      confirmLabel="Discard Changes"
      pendingLabel="Discarding…"
      onConfirm={onDiscard}
      onCancel={onKeep}
    />
  )
}
