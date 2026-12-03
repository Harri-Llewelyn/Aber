import React from 'react'
import { ActionButton } from './ActionButton'
import { IconX } from './Icons'

/**
 * Save and Discard for an unsaved choice, as the Profile page and an area's plan show them; nothing
 * otherwise.
 * `disabled` holds both while a save runs. `saveBlocked` holds Save alone where nobody here can make it
 * possible, and says why in its tooltip, which shows on hover and focus (ActionButton). What a field
 * still needs is never a `saveBlocked`: Save stays pressable and the press says it beside the field.
 * `saveLabel` names the act where plain Save would not say what is kept. `buttonClassName` is added to
 * both buttons: `context-action` in a drawer section, whose grid then takes them as two buttons.
 */
export function SaveDiscard({ dirty, onSave, onDiscard, disabled = false, saveBlocked = null, saveLabel = 'Save', buttonClassName = '' }) {
  if (!dirty) return null
  const extra = buttonClassName ? ` ${buttonClassName}` : ''
  return (
    <div className="setting-actions">
      <ActionButton type="button" className={`btn btn-primary btn-sm${extra}`} onClick={onSave} disabled={disabled || !!saveBlocked} title={saveBlocked}>
        {saveLabel}
      </ActionButton>
      <button type="button" className={`btn btn-ghost btn-sm${extra}`} onClick={onDiscard} disabled={disabled}>
        <IconX size={13} /> Discard
      </button>
    </div>
  )
}
