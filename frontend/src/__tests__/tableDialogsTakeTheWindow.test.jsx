/**
 * A dialog whose point is a table takes the window's width: the `window` step, the window less the
 * page's gutter with no maximum, as tall as its content. jsdom lays nothing out, so what is asserted
 * is what the width is built from: the step's class on each dialog's box, and the step's rule, which
 * leaves `.modal`'s gutter, height cap and padding standing. The pixels are measured in a browser.
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '../components/common/Modal'
import { AssetConfigModal } from '../components/modals/AssetConfigModal'
import { DeliveryLogModal } from '../components/modals/DeliveryLogModal'
import { TryAgainstHistoryModal } from '../components/modals/TryAgainstHistoryModal'
import { api } from '../api'

vi.mock('../api', async () => ({ ...(await vi.importActual('../api')), api: { get: vi.fn(), backtestAutomation: vi.fn() } }))

const CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
/** The declarations of the one rule whose selector is exactly `selector`, by property. */
const declarations = (selector) => {
  const found = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) => selectors.trim() === selector)
  expect(found, `App.css has one "${selector}" rule`).toHaveLength(1)
  return new Map(found[0][2].split(';').map(d => d.split(':').map(s => s.trim())).filter(([name]) => name))
}

/** The box inside the open <dialog>, which carries the step's class. */
const box = () => screen.getByRole('dialog').firstElementChild

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockResolvedValue([])
})

describe('the window step', () => {
  it('is a step Modal maps onto its own class', () => {
    render(<Modal title="T" size="window" onClose={vi.fn()} />)
    expect(box().className).toBe('modal modal-window')
  })

  it('has no maximum and sets nothing else, so the gutter, the height cap and the padding are .modal\'s', () => {
    const step = declarations('.modal-window')
    expect([...step]).toEqual([['max-width', 'none']])
    const base = declarations('.modal')
    expect(base.get('width')).toBe('calc(100% - 2 * var(--gutter))')
    expect(base.get('max-height')).toBe('calc(100dvh - 48px)')
  })
})

describe('the dialogs whose point is a table', () => {
  it('opens the Delivery Log at the window step, its table fitting the dialog', () => {
    const rows = [{
      id: 'd-1', created_at: '2026-12-01T10:00:00Z', event: 'firing', channel: 'email', state: 'dead', attempts: 3,
      last_error: 'connection refused by smtp.example.test:25 after three attempts',
      platform_alerts: { alert_name: 'Spindle bearing hot', sparkplug_id: null },
    }]
    render(<DeliveryLogModal rows={rows} error={null} onRead={vi.fn()} onClose={vi.fn()} />)
    expect(box()).toHaveClass('modal', 'modal-window')
    expect(box()).not.toHaveClass('modal-wide')
    // table-fit: its wrap is the container its column steps read, so they read the dialog's width.
    expect(box().querySelector('.modal-body .table-wrap > table.table-fit')).not.toBeNull()
  })

  it('opens Try Against History at the window step, with its tables fitting the dialog', async () => {
    api.backtestAutomation.mockResolvedValue({
      status: 'tried', from: '2026-11-26T12:00:00Z', to: '2026-12-03T12:00:00Z', minutes: 10081, every_seconds: 60,
      series: 1, read: 1, count: 1, seconds: 600, short: 0, still_firing: 0, short_seconds: 0, listed_at_most: 500,
      occurrences: [{ device: 'dev-1', device_name: 'Press 1', metric: 'Spindle/BEARING_TEMPERATURE', trigger: 0, start: '2026-11-27T08:05:00Z', end: '2026-11-27T08:15:00Z', seconds: 600, value: 83.25 }],
      near_misses: { count: 0, listed: [] }, devices: [],
    })
    const yaml = '- id: one\n  alias: One\n  triggers:\n    - trigger: threshold\n      metric: Spindle/BEARING_TEMPERATURE\n      above: 80\n  actions:\n    - action: alert\n'
    await act(async () => { render(<TryAgainstHistoryModal text={yaml} onClose={vi.fn()} />) })
    expect(box()).toHaveClass('modal', 'modal-window')
    await waitFor(() => expect(box().querySelector('.backtest-result .table-wrap > table.table-fit')).not.toBeNull())
  })

  it('opens Device Configuration Parameters at the window step, its columns in proportions', async () => {
    api.get.mockResolvedValue([{ metric_name: 'Axes/X/DISPLACEMENT', val_double: 1, datatype: 10, updated_at: '2026-08-10T10:00:00Z' }])
    render(<AssetConfigModal asset={{ asset_id: 'dev-1', asset_name: 'Simulated_CNC_01', last_birth_metrics: [] }} schemas={[]} onClose={vi.fn()} />)
    await screen.findByText('Axes/X/DISPLACEMENT')
    expect(box()).toHaveClass('modal', 'modal-window')
    // A colgroup's percentages: every column grows with the dialog.
    const cols = [...box().querySelectorAll('table.modal-table colgroup col')].map(c => c.className)
    expect(cols).toEqual(['config-col-name', 'config-col-value', 'config-col-datatype', 'config-col-updated'])
    for (const col of cols) expect(declarations(`.${col}`).get('width')).toMatch(/^\d+%$/)
  })
})
