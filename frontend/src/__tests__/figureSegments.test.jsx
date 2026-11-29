import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SummaryCard, SummaryCards, SUMMARY_HUES } from '../components/common/SummaryCard'
import { BackupsTab } from '../components/tabs/BackupsTab'
import { SystemFigures } from '../components/tabs/SystemFigures'
import { declaration } from '../test/themeColours'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      listBackupRuns: vi.fn(),
      backupRunSummary: vi.fn(),
      activeBackupJob: vi.fn(),
      newestBackupIds: vi.fn(),
      backupOffsiteDestination: vi.fn(),
      historianBackupState: vi.fn(),
      platformBackupState: vi.fn(),
      systemFigures: vi.fn(),
      gatewayCounts: vi.fn(),
      devicesReporting: vi.fn(),
    },
  }
})

import { api } from '../api'

/**
 * A page's figures as one row of segments: no frame around the row or any figure, a thin rule only
 * between two segments, a marker before each title (a dot in the figure's hue, or the state's icon
 * while it warns or fails), a faint tint on that segment alone, a table row's hover ground, the
 * rail's bar laid along the open figure's foot, and a state line kept, empty, on a figure whose state
 * comes and goes, so the row is as tall in every state.
 */

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
const rule = (selector, prop) => declaration(APP_CSS, selector, prop)

const figure = (props) => (
  <SummaryCards label="Figures" testId="row">
    <SummaryCard title="Historian" testId="f" value="2h ago" detail="Next 02:00" tip="t" {...props} />
  </SummaryCards>
)
const marker = () => screen.getByTestId('f').querySelector('.summary-card-head > .summary-card-marker')

describe('a row of figures', () => {
  it('draws no frame round a figure or the row: the row is a band of the page\'s card', () => {
    expect(rule('.summary-card', 'border')).toBe('none')
    expect(rule('.summary-card', 'border-top')).toBeNull()
    expect(rule('.summary-card', 'border-radius')).toBe('0')
    expect(rule('.summary-row', 'padding')).toBe('0')
    // The glows the boxed cards took on hover are gone with the boxes.
    expect(APP_CSS).not.toMatch(/\n\.summary-card[^{\n]*:hover\s*\{[^}]*box-shadow/)
  })

  it('divides two segments by a 1px rule on the left and the top, which the row clips at its edges', () => {
    expect(rule('.summary-cards', 'gap')).toBe('1px')
    expect(rule('.summary-cards', 'overflow')).toBe('hidden')
    expect(rule('.summary-cards > .summary-card::before', 'inset')).toBe('-1px 0 0 -1px')
    expect(rule('.summary-cards > .summary-card::before', 'border-top')).toBe('1px solid var(--border)')
    expect(rule('.summary-cards > .summary-card::before', 'border-left')).toBe('1px solid var(--border)')
  })

  it('insets a segment as a table cell, so the first figure lines up with the toolbar and the list', () => {
    expect(rule('.summary-card', 'padding')).toBe('10px var(--inset)')
  })

  it('shows a lone figure above an empty state as wide as its words, centred', () => {
    expect(rule('.cold-backlog-lead > .summary-card', 'max-width')).toBe('min(100%, 320px)')
    expect(rule('.cold-backlog-lead > .summary-card', 'width')).toBeNull()
  })
})

describe('a figure\'s marker', () => {
  it('is a dot before the title, hidden from a screen reader, in the figure\'s hue', () => {
    render(figure({ hue: 'violet', state: 'Up to date' }))
    expect(screen.getByTestId('f')).toHaveClass('summary-card-hue-violet')
    expect(marker()).toHaveAttribute('aria-hidden', 'true')
    expect(marker().nextElementSibling).toHaveClass('summary-card-title')
    expect(marker().querySelector('.summary-card-dot')).not.toBeNull()
    expect(marker().querySelector('svg')).toBeNull()
  })

  it('is grey without a hue, and ignores a hue it does not know', () => {
    render(figure({ hue: 'pink' }))
    expect(screen.getByTestId('f').className).not.toMatch(/summary-card-hue-/)
    expect(rule('.summary-card', '--summary-hue')).toBe('var(--text-dim)')
  })

  it.each(SUMMARY_HUES)('takes the %s hue from its own token', (hue) => {
    expect(rule(`.summary-card-hue-${hue}`, '--summary-hue')).toBe(`var(--figure-${hue})`)
    expect(rule('.summary-card-marker', 'color')).toBe('var(--summary-hue)')
  })

  it.each([
    ['warning', 'var(--warning-text)', 'color-mix(in srgb, var(--warning) 6%, transparent)'],
    ['danger', 'var(--danger-text)', 'color-mix(in srgb, var(--danger) 6%, transparent)'],
  ])('becomes the state\'s icon while the figure is %s, and the segment alone takes a faint tint', (tone, ink, tint) => {
    render(figure({ hue: 'teal', tone, state: 'Failed 1h ago' }))
    expect(marker().querySelector('svg')).not.toBeNull()
    expect(marker().querySelector('.summary-card-dot')).toBeNull()
    // The icon is the marker's, not the state line's: one icon per state, and the words beside it.
    expect(screen.getByTestId('f-state').querySelector('svg')).toBeNull()
    expect(screen.getByTestId('f-state')).toHaveTextContent('Failed 1h ago')
    expect(rule(`.summary-card-${tone} .summary-card-marker`, 'color')).toBe(ink)
    expect(rule(`.summary-card-${tone}`, 'background')).toBe(tint)
  })
})

describe('a figure\'s state line', () => {
  it('stays, empty, on a figure whose state comes and goes, so its lines are the same with a state', () => {
    const shape = (state) => {
      const { unmount } = render(figure({ state }))
      const lines = [...screen.getByTestId('f').children].map(c => c.className)
      const line = screen.getByTestId('f-state')
      const seen = { role: line.getAttribute('role'), text: line.textContent }
      unmount()
      return { lines, ...seen }
    }
    const quiet = shape(null)
    const down = shape('Historian not connected')
    expect(quiet.lines).toEqual(down.lines)
    expect(quiet).toMatchObject({ role: 'status', text: '' })
    expect(down.text).toBe('Historian not connected')
    expect(rule('.summary-card-state', 'height')).toBe('16px')
    expect(rule('.summary-card-detail', 'height')).toBe('16px')
    expect(rule('.summary-card-value', 'height')).toBe('22px')
  })

  it('is not drawn on a figure that has no state', () => {
    render(figure({}))
    expect(screen.queryByTestId('f-state')).toBeNull()
  })
})

describe('a figure that opens something', () => {
  it('takes a table row\'s hover ground, unless it warns or fails, when it keeps its tint alone', () => {
    expect(rule('tbody tr:hover', 'background')).toBe('var(--bg-glass)')
    expect(rule('.summary-card-opens:hover', 'background-image')).toBe('linear-gradient(var(--bg-glass), var(--bg-glass))')
    // The two together cost the muted lines AA on the dark theme's danger tint.
    expect(rule('.summary-card-warning.summary-card-opens:hover', 'background-image')).toBe('none')
    expect(rule('.summary-card-danger.summary-card-opens:hover', 'background-image')).toBe('none')
  })

  it('marks the open one with the rail\'s current-page bar laid along its foot, and focus inside it', () => {
    render(figure({ onOpen: () => {}, selected: true }))
    expect(screen.getByTestId('f')).toHaveClass('is-selected')
    const bar = (prop) => rule('.summary-card.is-selected::after', prop)
    expect(bar('border-bottom')).toBe(rule('.sidebar-item.active::before', 'border-left'))
    expect([bar('left'), bar('right'), bar('bottom')]).toEqual(['0', '0', '0'])
    expect(rule('.summary-card.is-selected', 'outline')).toBeNull()
    expect(rule('.summary-card:focus-visible', 'outline')).toBe('2px solid var(--accent)')
    expect(rule('.summary-card:focus-visible', 'outline-offset')).toBe('-2px')
  })
})

describe('the pages\' figures', () => {
  const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString()
  const physical = {
    hour_utc: 1, full_on: 0, first_recorded_at: hoursAgo(24 * 20), last_attempt_at: hoursAgo(2),
    last_success_at: hoursAgo(2), last_success_kind: 'diff', last_success_label: 'L', last_full_at: hoursAgo(72),
    repo_bytes: 1024, last_failure_at: null, last_failure_kind: null, last_failure_detail: null,
    request_at: null, request_claimed_at: null, request_finished_at: null, request_succeeded: null,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    delete globalThis.__ABER_CONFIG__
  })

  it('gives each of Backups\' four figures a hue of its own: blue, violet, teal and slate', async () => {
    globalThis.__ABER_CONFIG__ = { VITE_HISTORIAN_PHYSICAL_BACKUP: 'true', VITE_PLATFORM_PHYSICAL_BACKUP: 'true' }
    api.listBackupRuns.mockResolvedValue({ runs: [], total: 0 })
    api.activeBackupJob.mockResolvedValue(null)
    api.newestBackupIds.mockResolvedValue([])
    api.backupOffsiteDestination.mockResolvedValue(null)
    api.backupRunSummary.mockResolvedValue({
      firstRecordedAt: hoursAgo(24 * 30),
      lastSuccess: { id: 'j-1', status: 'COMPLETED', started_at: hoursAgo(2), finished_at: hoursAgo(2) },
      latestOutcome: { id: 'j-1', status: 'COMPLETED', started_at: hoursAgo(2), finished_at: hoursAgo(2) },
    })
    api.platformBackupState.mockResolvedValue(physical)
    api.historianBackupState.mockResolvedValue(physical)
    render(<BackupsTab showToast={vi.fn()} />)
    await screen.findByTestId('card-historian')
    expect(['runs', 'platform', 'historian', 'storage'].map(name => screen.getByTestId(`card-${name}`).className.match(/summary-card-hue-(\w+)/)?.[1]))
      .toEqual(['blue', 'violet', 'teal', 'slate'])
  })

  it('keeps the Ingestion links state line while both links are up, so the row is as tall when one goes down', async () => {
    const at = new Date().toISOString()
    const links = (historian) => [
      { key: 'ingestion_broker_link', value: 1, observed_at: at, detail: null },
      { key: 'ingestion_historian_link', value: historian, observed_at: at, detail: null },
    ]
    api.gatewayCounts.mockResolvedValue({ online: 1, enrolled: 1 })
    api.devicesReporting.mockResolvedValue(1)

    api.systemFigures.mockResolvedValue(links(1))
    const { unmount } = render(<SystemFigures grafanaOpen={false} />)
    const up = await screen.findByTestId('figure-links-state')
    expect(up).toHaveAttribute('role', 'status')
    expect(up).toHaveTextContent(/^$/)
    unmount()

    api.systemFigures.mockResolvedValue(links(0))
    render(<SystemFigures grafanaOpen={false} />)
    expect(await screen.findByTestId('figure-links-state')).toHaveTextContent('Historian not connected')
  })
})
