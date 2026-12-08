import React from 'react'
import ReactDOM from 'react-dom/client'
import { Callout } from './components/common/Callout'
import { NEWER_VERSION_TEXT, ReloadButton } from './components/common/NewerVersion'
import { prefetchHelp } from './help'
import { isHelpAddress } from './routes'
import { isChunkLoadError, watchChunkLoadErrors } from './utils/chunkLoadErrors'
import './App.css'

// Before the first render, so the first page's chunk is watched too: a file of this build that has
// gone since the tab was opened is told apart from any other error (NewerVersion.jsx says so).
watchChunkLoadErrors()

// A `/help` address is the help window (HelpWindow.jsx), help alone: it never runs the App, whose
// modules restore the session as they load. Each root is a chunk of its own; one that could not be
// loaded offers Reload, as a page does. The built index.html preloads the App's chunks
// (appPreload.js), and a preload fetches without running.
const root = ReactDOM.createRoot(document.getElementById('root'))
const element = isHelpAddress(window.location.pathname)
  ? import('./HelpWindow.jsx').then(({ HelpWindow }) => <HelpWindow />)
  : import('./App.jsx').then(({ default: App }) => <App />)
element.then((shown) => {
  root.render(shown)
  // Help's text is a file of its own, fetched once the first page is drawn and then kept in memory.
  // Not before: the browser is idle while it waits for the root's chunk, and help would share the
  // network with it.
  prefetchHelp()
}, (error) => {
  if (!isChunkLoadError(error)) throw error
  root.render(
    <Callout tone="danger" page role="status" title="Aber could not be loaded." action={<ReloadButton />}>
      {NEWER_VERSION_TEXT}
    </Callout>
  )
})

