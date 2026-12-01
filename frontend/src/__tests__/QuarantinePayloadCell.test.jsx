import React from 'react'
import { render, screen, within } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { QuarantinePayloadCell } from '../components/common/QuarantinePayloadCell'

// The component renders a <td>, so it needs a table ancestor to be valid HTML.
const renderCell = (props) => render(
  <table><tbody><tr><QuarantinePayloadCell {...props} /></tr></tbody></table>
)

const EIGHT = [
  'Axes/DISPLACEMENT', 'Controller/EMERGENCY_STOP', 'Controller/EXECUTION',
  'Controller/FIRMWARE', 'SERIAL_NUMBER', 'Systems/TEMPERATURE',
  'max_temp_threshold', 'safety_interlock'
]

const MORE = { to: '/devices/quarantine?device=q1', title: 'Open the device\'s details', noun: 'metrics' }

describe('QuarantinePayloadCell', () => {
  /* The regression this guards: an unconstrained cell widened the table until "Approve & Onboard" was
     off-screen. One line of names, the rest in the row's drawer, so every row of the queue is one height. */
  it('shows one line of the names and links the rest to the row\'s drawer', () => {
    renderCell({ metrics: EIGHT, more: MORE })
    expect(screen.getByText('Axes/DISPLACEMENT')).toBeTruthy()
    expect(screen.queryByText('safety_interlock')).toBeNull()
    expect(screen.getByRole('link', { name: 'and 5 more metrics' })).toHaveAttribute('href', MORE.to)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('draws each name as a chip, cut and sliding', () => {
    renderCell({ metrics: ['Systems/TEMPERATURE', 'Controller/EXECUTION'], more: MORE })
    const name = screen.getByText('Systems/TEMPERATURE')
    expect(name.closest('.overflow-text')).toBeTruthy()
    expect(name.closest('.chip')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('falls back to parsing the stringified payload when the array is absent', () => {
    renderCell({ metrics: undefined, fallbackJson: JSON.stringify(EIGHT), more: MORE })
    expect(screen.getByText('Axes/DISPLACEMENT')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'and 5 more metrics' })).toBeTruthy()
  })

  it('renders unparseable payloads rather than swallowing them, cut to one line', () => {
    // Better to show an operator something odd than an empty cell.
    const { container } = renderCell({ metrics: undefined, fallbackJson: '{not json' })
    expect(within(container).getByText('{not json').closest('.overflow-text')).toBeTruthy()
  })

  it('says so plainly when a device declared nothing', () => {
    renderCell({ metrics: [] })
    expect(screen.getByText('No metrics reported')).toBeTruthy()
  })
})
