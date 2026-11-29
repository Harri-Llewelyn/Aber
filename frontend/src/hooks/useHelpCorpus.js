import { useSyncExternalStore } from 'react'
import { helpCorpusState, onHelpCorpus } from '../help'

/**
 * The help corpus's token trees, for a component that draws or searches them: `{ trees, failed }`
 * (src/help/index.js). `trees` is null until they are loaded; the component re-renders when they
 * arrive or fail. It starts no load itself: the caller calls loadHelp() where it needs them.
 */
export function useHelpCorpus() {
  return useSyncExternalStore(onHelpCorpus, helpCorpusState)
}
