import React from 'react'
import { render } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { MetricPicker } from '../components/common/MetricPicker'
import { declaration } from '../test/themeColours'

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')

const metric = (name) => ({ metric_uuid: name, name, datatype: 10, standard: null, semantic_id: null, description: '', units: null })

/*
 * A metric group is a name, not a state: the schema dialogs' picker heads each group in its own case
 * (MotionDevice), by the one rule the Metrics catalogue's group rows read.
 */
describe('the schema dialogs\' metric picker headings', () => {
  it('name a group in its own case, by the Metrics catalogue\'s rule', () => {
    for (const selector of ['.metric-table .table-group-label', '.metric-picker-group .table-group-label']) {
      expect(declaration(APP_CSS, selector, 'text-transform')).toBe('none')
      expect(declaration(APP_CSS, selector, 'letter-spacing')).toBe('0')
    }
    // One rule, not a second copy of it.
    expect(APP_CSS).toMatch(/\.metric-table \.table-group-label,\s*\.metric-picker-group \.table-group-label \{/)
  })

  it('writes the group as its metrics name it', () => {
    render(<MetricPicker metrics={[metric('MotionDevice/SPEED'), metric('Systems/STATE')]} isPicked={() => false} onPick={() => {}} />)
    const labels = [...document.querySelectorAll('.metric-picker-group .table-group-label')]
    expect(labels.map(l => l.textContent)).toEqual(['MotionDevice', 'Systems'])
  })
})
