import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { prefetchHelp } from './help'
import { watchChunkLoadErrors } from './utils/chunkLoadErrors'
import './App.css'

// Before the first render, so the first page's chunk is watched too: a file of this build that has
// gone since the tab was opened is told apart from any other error (NewerVersion.jsx says so).
watchChunkLoadErrors()

ReactDOM.createRoot(document.getElementById('root')).render(
    <App />,
)

// Help's text is a file of its own, fetched once the first page is drawn and then kept in memory.
prefetchHelp()
