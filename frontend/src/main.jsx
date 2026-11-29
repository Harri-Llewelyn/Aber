import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { prefetchHelp } from './help'
import './App.css'

ReactDOM.createRoot(document.getElementById('root')).render(
    <App />,
)

// Help's text is a file of its own, fetched once the first page is drawn and then kept in memory.
prefetchHelp()
