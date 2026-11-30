import React from 'react'
import { Callout } from './Callout'
import { IconRefreshCw } from './Icons'
import { isChunkLoadError, reloadPage } from '../../utils/chunkLoadErrors'

/**
 * What a view says, after its own first sentence, when a file of the dashboard could not be loaded
 * (utils/chunkLoadErrors). "May have been": a dropped connection fails the same way.
 */
export const NEWER_VERSION_TEXT = 'A newer version of Aber may have been installed since this tab was opened. Reload to open it.'

/** Reload, for a view whose file could not be loaded. Nothing reloads by itself: a person may be typing. */
export function ReloadButton() {
  return (
    <button type="button" className="btn btn-ghost btn-sm" onClick={reloadPage}>
      <IconRefreshCw size={13} />
      Reload
    </button>
  )
}

/**
 * Round the page area (App.jsx). A page whose chunk could not be loaded shows a callout with Reload
 * in its place, where it would otherwise take the whole dashboard down; any other error goes on up
 * as it did. `resetKey` is the page, so opening another page draws it.
 */
export class NewerVersionBoundary extends React.Component {
  state = { resetKey: this.props.resetKey, caught: false, error: undefined }

  static getDerivedStateFromProps({ resetKey }, state) {
    return resetKey === state.resetKey ? null : { resetKey, caught: false, error: undefined }
  }

  static getDerivedStateFromError(error) {
    return { caught: true, error }
  }

  render() {
    const { caught, error } = this.state
    if (!caught) return this.props.children
    if (!isChunkLoadError(error)) throw error
    return (
      <Callout tone="danger" page role="status" title="This page could not be loaded." action={<ReloadButton />}>
        {NEWER_VERSION_TEXT}
      </Callout>
    )
  }
}
