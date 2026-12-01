import React from 'react'
import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ContextPanel } from '../components/common/ContextPanel'
import { HelpPanel } from '../components/common/HelpPanel'
import { declaration } from '../test/themeColours'

/**
 * A drawer's close X and help's Expand are 16px icons in a 26px box with a 1px border: 4px in, so a
 * 24-unit glyph's strokes start and end on whole pixels at 100% zoom. A 15px icon sits 4.5px in, and
 * its anti-aliased edges draw one side heavier.
 */
const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')

describe('the drawer header\'s icon buttons', () => {
  it('have a 26px box with a 1px border', () => {
    expect(declaration(APP_CSS, '.context-panel-close', 'width')).toBe('26px')
    expect(declaration(APP_CSS, '.context-panel-expand', 'height')).toBe('26px')
    expect(declaration(APP_CSS, '.context-panel-close', 'border')).toBe('1px solid var(--border)')
  })

  it('draw the close X at 16px', () => {
    render(<ContextPanel open type="Gateway" title="Line 1" onClose={() => {}} />)
    const svg = screen.getByRole('button', { name: 'Close details' }).querySelector('svg')
    expect(svg).toHaveAttribute('width', '16')
    expect(svg).toHaveAttribute('height', '16')
  })

  it('draw help\'s Expand at 16px, expanded or not', () => {
    const { rerender } = render(<HelpPanel open tabId="gateways" onClose={() => {}} expanded={false} onExpandedChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Expand the help panel' }).querySelector('svg')).toHaveAttribute('width', '16')
    rerender(<HelpPanel open tabId="gateways" onClose={() => {}} expanded onExpandedChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Expand the help panel' }).querySelector('svg')).toHaveAttribute('width', '16')
  })
})
