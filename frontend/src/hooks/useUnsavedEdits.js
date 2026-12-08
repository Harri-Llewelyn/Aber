import { useEffect, useState } from 'react'

/**
 * A dialog that holds a person's edits asks before it loses them. `close` is the dialog's `onClose`:
 * with edits unsaved (`dirty`) it asks first (`asking`, which DiscardChangesModal draws, answered by
 * `discard` or `keep`), and otherwise it closes at once. While edits are unsaved, a reload or a closed
 * tab asks the browser's own question too (`beforeunload`).
 *
 *   const unsaved = useUnsavedEdits(text !== opened, onClose)
 *   <Modal onClose={unsaved.close} …>
 *   {unsaved.asking && <DiscardChangesModal onDiscard={unsaved.discard} onKeep={unsaved.keep} />}
 */
export function useUnsavedEdits(dirty, onClose) {
  const [asking, setAsking] = useState(false)

  useEffect(() => {
    if (!dirty) return undefined
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  return {
    asking,
    close: () => (dirty ? setAsking(true) : onClose()),
    keep: () => setAsking(false),
    discard: () => {
      setAsking(false)
      onClose()
    },
  }
}
