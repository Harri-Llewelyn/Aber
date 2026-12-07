import React from 'react'
import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ContextPanel } from '../components/common/ContextPanel'
import { HelpPanel } from '../components/common/HelpPanel'
import { declaration } from '../test/themeColours'

/**
 * A drawer's close X and help's Pop out are 16px icons in a 26px box with a 1px border: 4px in, so a
 * 24-unit glyph's strokes start and end on whole pixels at 100% zoom. A 15px icon sits 4.5px in, and
 * its anti-aliased edges draw one side heavier.
 */
const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')

describe('the drawer header\'s icon buttons', () => {
  it('have a 26px box with a 1px border', () => {
    expect(declaration(APP_CSS, '.context-panel-close', 'width')).toBe('26px')
    expect(declaration(APP_CSS, '.context-panel-pop-out', 'height')).toBe('26px')
    expect(declaration(APP_CSS, '.context-panel-close', 'border')).toBe('1px solid var(--border)')
  })

  it('draw the close X at 16px', () => {
    render(<ContextPanel open type="Gateway" title="Line 1" onClose={() => {}} />)
    const svg = screen.getByRole('button', { name: 'Close details' }).querySelector('svg')
    expect(svg).toHaveAttribute('width', '16')
    expect(svg).toHaveAttribute('height', '16')
  })

  it('draw help\'s Pop out at 16px', () => {
    render(<HelpPanel open tabId="gateways" onClose={() => {}} />)
    expect(screen.getByRole('button', { name: 'Pop out help' }).querySelector('svg')).toHaveAttribute('width', '16')
  })
})
