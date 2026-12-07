import React from 'react'
import { ActionButton } from './ActionButton'
import { IconX } from './Icons'

/**
 * Save and Discard for an unsaved choice, as the Profile page and an area's plan show them; nothing
 * otherwise.
 * `disabled` holds both while a save runs. What a field still needs never holds Save: it stays
 * pressable, and the press says it beside the field.
 * `saveLabel` names the act where plain Save would not say what is kept. `buttonClassName` is added to
 * both buttons: `context-action` in a drawer section, whose grid then takes them as two buttons.
 */
export function SaveDiscard({ dirty, onSave, onDiscard, disabled = false, saveLabel = 'Save', buttonClassName = '' }) {
  if (!dirty) return null
  const extra = buttonClassName ? ` ${buttonClassName}` : ''
  return (
    <div className="setting-actions">
      <ActionButton type="button" className={`btn btn-primary btn-sm${extra}`} onClick={onSave} disabled={disabled}>
        {saveLabel}
      </ActionButton>
      <button type="button" className={`btn btn-ghost btn-sm${extra}`} onClick={onDiscard} disabled={disabled}>
        <IconX size={13} /> Discard
      </button>
    </div>
  )
}
