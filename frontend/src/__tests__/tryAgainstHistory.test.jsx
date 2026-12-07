import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { diagnosticCount } from '@codemirror/lint'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { TryAgainstHistoryModal } from '../components/modals/TryAgainstHistoryModal'
import { AUTOMATION_WRITE_TITLE } from '../utils/automations'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'

/**
 * Try Against History, on an automation's page: an act beside Save that tries what the editor holds,
 * saved or not, over the last 7 days, or the window chosen, and writes nothing. Its dialog says how
 * often it would have fired, each device's counts, each occurrence and each near miss, a device
 * opening its page; what Save would refuse is listed with its lines and marked in the editor, as
 * Save's is, and what only a backtest cannot try is listed and marks nothing; and a reader sees it
 * greyed with the writers named.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      readAutomations: vi.fn(),
      automationsDocument: vi.fn(),
      automationRow: vi.fn(),
      readAutomationAlerts: vi.fn(),
      backtestAutomation: vi.fn(),
      get: vi.fn(),
    },
  }
})

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getBoundingClientRect = () => rect
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} })
})

const LATHE = '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13'
const PRESS = '9b2d4c1a-7e3f-4a5b-8c6d-0e1f2a3b4c5d'
const NOW = Date.parse('2026-12-03T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000

const stored = {
  id: 'spindle-hot', alias: 'Spindle bearing hot', enabled: true,
  triggers: [{ trigger: 'threshold', device: [LATHE, PRESS], metric: 'Spindle/BEARING_TEMPERATURE', above: 80, for: '5m' }],
  actions: [{ action: 'alert', severity: 'warning' }],
}

const tried = {
  status: 'tried', from: '2026-11-26T12:00:00Z', to: '2026-12-03T12:00:00Z', minutes: 10081, every_seconds: 60,
  series: 2, read: 2, count: 3, seconds: 1200, short: 1, still_firing: 0, short_seconds: 120, listed_at_most: 500,
  occurrences: [
    { device: PRESS, device_name: 'Press 1', metric: 'Spindle/BEARING_TEMPERATURE', trigger: 0, start: '2026-11-27T08:05:00Z', end: '2026-11-27T08:15:00Z', seconds: 600, value: 83.25 },
    { device: PRESS, device_name: 'Press 1', metric: 'Spindle/BEARING_TEMPERATURE', trigger: 0, start: '2026-11-28T09:05:00Z', end: '2026-11-28T09:06:00Z', seconds: 60, value: 80.5 },
    { device: LATHE, device_name: 'Lathe 3', metric: 'Spindle/BEARING_TEMPERATURE', trigger: 0, start: '2026-12-01T10:05:00Z', end: '2026-12-01T10:14:00Z', seconds: 540, value: 91 },
  ],
  near_misses: {
    count: 2, held_short: 1, within_a_minute: 1,
    listed: [
      { device: LATHE, device_name: 'Lathe 3', metric: 'Spindle/BEARING_TEMPERATURE', trigger: 0, kind: 'within_a_minute', start: '2026-11-29T07:00:00Z', end: '2026-11-29T07:01:00Z', seconds: 60, value: 95.5 },
      { device: PRESS, device_name: 'Press 1', metric: 'Spindle/BEARING_TEMPERATURE', trigger: 0, kind: 'held_short', start: '2026-11-30T07:00:00Z', end: '2026-11-30T07:03:00Z', seconds: 180, value: 81 },
    ],
  },
  devices: [
    { device: PRESS, name: 'Press 1', occurrences: 2, seconds: 660, short: 1, near_misses: 1 },
    { device: LATHE, name: 'Lathe 3', occurrences: 1, seconds: 540, short: 0, near_misses: 1 },
  ],
}

const show = async ({ role = 'Shopfloor_Manager' } = {}) => {
  window.history.replaceState(null, '', '/automations/spindle-hot')
  await act(async () => { render(<AutomationsTab showToast={vi.fn()} userRole={role} hasPermission={() => true} />) })
}
const editorView = () => EditorView.findFromDOM(document.querySelector('.automation-editor').shadowRoot.querySelector('.cm-editor'))
const dialog = () => within(document.querySelector('dialog[open]'))
const tryIt = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /Try Against History/ })) })
/** A table's rows, each cell's text, under the section headed `heading`. */
const rowsUnder = (heading) => [...dialog().getByRole('heading', { name: heading }).closest('section').querySelectorAll('tbody tr')]
  .map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent.trim()))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  api.automationsDocument.mockResolvedValue({ automations: [stored], devices: {} })
  api.automationRow.mockResolvedValue({ id: 'row-1', key: stored.id, automation_triggers: [] })
  api.readAutomationAlerts.mockResolvedValue({ active: [], history: [] })
  api.readAutomations.mockResolvedValue({ automations: [], devices: {}, rows: [], active: [], history: [] })
  api.get.mockResolvedValue([])
  api.backtestAutomation.mockResolvedValue(tried)
})
afterEach(() => { vi.useRealTimers() })

describe('Try Against History', () => {
  it('tries what the editor holds over the last 7 days, and writes nothing', async () => {
    await show()
    await tryIt()
    expect(api.backtestAutomation).toHaveBeenCalledTimes(1)
    const [doc, from, to] = api.backtestAutomation.mock.calls[0]
    expect(doc).toEqual([{ ...stored }])
    expect(Date.parse(to) - Date.parse(from)).toBe(7 * DAY)
    expect(Date.parse(to)).toBe(NOW)
    const d = dialog()
    expect(d.getByRole('heading', { level: 2 })).toHaveTextContent(/Try Against History/)
    expect(d.getByRole('radio', { name: 'Last 7 days' })).toHaveAttribute('aria-checked', 'true')
    // A viewer: the header's close and the dismiss, and no act of its own.
    expect(d.getAllByRole('button', { name: 'Close' })).toHaveLength(2)
  })

  it('says how often it would have fired, the short ones, the near misses, and what a minute hides', async () => {
    await show()
    await tryIt()
    const d = dialog()
    expect(d.getByText('Would have fired 3 times on 2 devices, for 20 min in all.')).toBeInTheDocument()
    expect(d.getByText('1 occurrence lasted under 2 min: the sign of an alarm that fires and clears again.')).toBeInTheDocument()
    expect(d.getByText('2 near misses: 1 breach ended before its hold, 1 crossing inside one minute.')).toBeInTheDocument()
    expect(d.getByText(/Judged at each minute, from the minute's last reading/)).toBeInTheDocument()
  })

  it('lists each device the noisiest first, each occurrence and each near miss, a device opening its page', async () => {
    await show()
    await tryIt()
    expect(rowsUnder('Each device')).toEqual([['Press 1', '2', '11 min', '1', '1'], ['Lathe 3', '1', '9 min', '0', '1']])
    const occurrences = rowsUnder('Occurrences')
    expect(occurrences.map(r => r.slice(1))).toEqual([
      ['Press 1', 'Spindle/BEARING_TEMPERATURE', '10 min', '83.25'],
      ['Press 1', 'Spindle/BEARING_TEMPERATURE', '1 min', '80.5'],
      ['Lathe 3', 'Spindle/BEARING_TEMPERATURE', '9 min', '91'],
    ])
    expect(rowsUnder('Near misses').map(r => r.slice(1))).toEqual([
      ['Lathe 3', 'Spindle/BEARING_TEMPERATURE', 'Inside one minute', '1 min', '95.5'],
      ['Press 1', 'Spindle/BEARING_TEMPERATURE', 'Ended before its hold', '3 min', '81'],
    ])
    const links = dialog().getAllByRole('link', { name: 'Press 1' })
    expect(links[0]).toHaveAttribute('href', `/devices?search=${PRESS}`)
  })

  it('sorts each table by the column chosen, the longest occurrence first on a second click', async () => {
    await show()
    await tryIt()
    const occurrences = within(dialog().getByRole('heading', { name: 'Occurrences' }).closest('section'))
    const lasted = () => rowsUnder('Occurrences').map(r => r[3])
    fireEvent.click(occurrences.getByRole('button', { name: 'Lasted' }))
    expect(lasted()).toEqual(['1 min', '9 min', '10 min'])
    fireEvent.click(occurrences.getByRole('button', { name: 'Lasted' }))
    expect(lasted()).toEqual(['10 min', '9 min', '1 min'])
    expect(occurrences.getByRole('columnheader', { name: 'Lasted' })).toHaveAttribute('aria-sort', 'descending')
    const devices = within(dialog().getByRole('heading', { name: 'Each device' }).closest('section'))
    fireEvent.click(devices.getByRole('button', { name: 'Device' }))
    expect(rowsUnder('Each device').map(r => r[0])).toEqual(['Lathe 3', 'Press 1'])
  })

  it('tries again over the window chosen', async () => {
    await show()
    await tryIt()
    await act(async () => { fireEvent.click(dialog().getByRole('radio', { name: 'Last 24 hours' })) })
    expect(api.backtestAutomation).toHaveBeenCalledTimes(2)
    const [, from, to] = api.backtestAutomation.mock.calls[1]
    expect(Date.parse(to) - Date.parse(from)).toBe(DAY)
  })

  it('says an occurrence still firing at the end, and leaves out the device table for one device', async () => {
    api.backtestAutomation.mockResolvedValue({
      ...tried, series: 1, count: 1, seconds: 300, short: 0, still_firing: 1, near_misses: { count: 0, held_short: 0, within_a_minute: 0, listed: [] },
      occurrences: [{ ...tried.occurrences[2], end: null, seconds: 300 }], devices: [{ ...tried.devices[1], near_misses: 0 }],
    })
    await show()
    await tryIt()
    const d = dialog()
    expect(d.getByText('Would have fired once, for 5 min in all.')).toBeInTheDocument()
    expect(d.getByText('1 occurrence was still firing when the window ended.')).toBeInTheDocument()
    expect(d.queryByRole('heading', { name: 'Each device' })).toBeNull()
    expect(d.queryByRole('heading', { name: 'Near misses' })).toBeNull()
    expect(rowsUnder('Occurrences')[0][3]).toBe('5 min so far')
  })

  /** The editor's line that holds `text`, counted from 1. */
  const lineOf = (text) => editorView().state.doc.toString().split('\n').findIndex(l => l.includes(text)) + 1

  it('lists what Save would refuse with its lines, and marks them in the editor as Save does', async () => {
    api.backtestAutomation.mockResolvedValue({
      status: 'refused',
      reasons: [{ path: '$[0].triggers[0].metric', message: 'No metric is named Spindle/BEARING_TEMPERATURE.' }],
    })
    await show()
    await tryIt()
    const d = dialog()
    expect(d.getByText('It cannot be tried yet. Fix the lines named below first.')).toBeInTheDocument()
    expect(d.getByText(`Line ${lineOf('metric:')}`)).toBeInTheDocument()
    fireEvent.click(d.getAllByRole('button', { name: 'Close' }).at(-1))
    await waitFor(() => expect(diagnosticCount(editorView().state)).toBe(1))
  })

  it('lists what a backtest cannot try with its lines, and says the automation is not at fault', async () => {
    api.backtestAutomation.mockResolvedValue({
      status: 'cannot_try',
      reasons: [{ path: '$[0].triggers[0].metric', message: '`Spindle/BEARING_TEMPERATURE` is a derived metric: its value at a run is computed from the hour before, and a backtest reads the minutes of a measured metric.' }],
    })
    await show()
    await tryIt()
    const d = dialog()
    expect(d.getByRole('status')).toHaveTextContent('A backtest cannot try it, for the reason below. Nothing is wrong with the automation, and Save is not affected.')
    expect(d.queryByText(/Fix the lines/)).toBeNull()
    expect(d.getByText(`Line ${lineOf('metric:')}`)).toBeInTheDocument()
    expect(d.getByText(/is a derived metric/)).toBeInTheDocument()
  })

  it('says reasons, plural, for more than one, as a window too long for its devices and a condition', async () => {
    api.backtestAutomation.mockResolvedValue({
      status: 'cannot_try',
      reasons: [
        { path: '$[0].triggers', message: 'This tries 20 devices and metrics over 43,201 minutes, 864,020 pair-minutes, and a backtest reads at most 500,000. Name at most 11 of them over this window, or try a window of at most 17 days.' },
        { path: '$[0].triggers[0].trigger', message: 'A `threshold` trigger cannot be tried against history yet.' },
      ],
    })
    await show()
    await tryIt()
    const d = dialog()
    expect(d.getByRole('status')).toHaveTextContent('for the reasons below')
    expect(d.getByText(`Line ${lineOf('triggers:')}`)).toBeInTheDocument()
    expect(d.getByText(/a backtest reads at most 500,000/)).toBeInTheDocument()
  })

  it('says why it could not be tried when the call fails', async () => {
    api.backtestAutomation.mockRejectedValue(new Error('Only a Shopfloor Manager or an Administrator may try an automation against history.'))
    await show()
    await tryIt()
    expect(dialog().getByRole('alert')).toHaveTextContent('Only a Shopfloor Manager or an Administrator may try')
  })

  it('is greyed for a reader, with the writers named', async () => {
    await show({ role: 'Operator' })
    const button = screen.getByRole('button', { name: /Try Against History/ })
    expect(tooltipOf(button)).toBe(AUTOMATION_WRITE_TITLE)
    fireEvent.click(button)
    expect(document.querySelector('dialog[open]')).toBeNull()
    expect(api.backtestAutomation).not.toHaveBeenCalled()
  })
})

describe('what the dialog hands the editor to mark', () => {
  const YAML = '- id: one\n  alias: One\n  triggers:\n    - trigger: threshold\n      metric: Rate\n      below: 1\n  actions:\n    - action: alert\n'
  const reasons = [{ path: '$[0].triggers[0].metric', message: '`Rate` is a derived metric.' }]
  // The answer's status and the hand-over are one step, so once the status is shown either has happened.
  const answered = async (status) => {
    api.backtestAutomation.mockResolvedValue({ status, reasons })
    const onChecked = vi.fn()
    await act(async () => { render(<TryAgainstHistoryModal text={YAML} onChecked={onChecked} onClose={vi.fn()} />) })
    await waitFor(() => expect(dialog().getByRole('status')).toHaveTextContent(/cannot try it|cannot be tried/))
    return onChecked
  }

  it('hands over what Save would refuse', async () => {
    expect(await answered('refused')).toHaveBeenCalledWith(reasons)
  })

  it('hands over nothing a backtest alone cannot try', async () => {
    const onChecked = await answered('cannot_try')
    expect(dialog().getByText('Line 5')).toBeInTheDocument()
    expect(onChecked).not.toHaveBeenCalled()
  })
})

describe('the dialog on text that is not YAML', () => {
  it('shows each problem with its line and asks the database nothing', async () => {
    await act(async () => { render(<TryAgainstHistoryModal text={'- id: one\n  alias: [unclosed\n'} onClose={vi.fn()} />) })
    expect(api.backtestAutomation).not.toHaveBeenCalled()
    expect(dialog().getByRole('list', { name: 'Problems in the YAML' })).toHaveTextContent(/Line \d/)
  })
})
