import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { ApplyAutomationsModal } from '../components/modals/ApplyAutomationsModal'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'
import { marksFor } from '../utils/automationEditorHelp'
import { checkMarks, silentDevices } from '../utils/automations'

/**
 * A device an automation names that has never sent the metric its trigger watches (#1919): the save
 * warns of it and saves, the editor marks the warning on its line as a warning, and the drawer's Applies
 * To marks the device "not reporting it", read as the drawer opens. A device that reports carries no
 * mark, and each stays a link.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      readAutomations: vi.fn(),
      automationsDocument: vi.fn(),
      automationDevicesNotReporting: vi.fn(),
      applyAutomations: vi.fn(),
      get: vi.fn(),
    },
  }
})

const LATHE = '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13'
const MILL = '7a2e4c1b-9d3f-4b6a-8e0c-1f5d2a7b9c34'
const AUTOMATION = 'c0ffee00-0000-4000-8000-000000001919'
const TRIGGER = 'aaaaaaaa-0000-4000-8000-000000001919'

const coolant = {
  id: 'coolant-hot', alias: 'Coolant hot', enabled: true,
  triggers: [{ trigger: 'threshold', device: [LATHE, MILL], metric: 'Coolant/Temp', above: 40 }],
  actions: [{ action: 'alert', severity: 'warning' }],
}
const devices = { [LATHE]: { name: 'Lathe 3', place: 'Cell 2' }, [MILL]: { name: 'Mill 1', place: 'Cell 2' } }
const listed = () => ({
  automations: [coolant],
  devices,
  rows: [{ id: AUTOMATION, key: coolant.id, updated_at: '2026-12-01T00:00:00Z', automation_triggers: [{ id: TRIGGER, is_archived: false }] }],
  active: [],
  history: [],
})

const show = async () => {
  window.history.replaceState(null, '', '/automations/coolant-hot')
  await act(async () => { render(<AutomationsTab showToast={vi.fn()} userRole="Shopfloor_Manager" hasPermission={() => true} />) })
}
const drawer = () => document.querySelector('.context-panel')
const appliesTo = () => [...drawer().querySelectorAll('.context-field')].find(f => f.querySelector('dt').textContent.trim() === 'Applies To')

beforeEach(() => {
  vi.clearAllMocks()
  api.readAutomations.mockResolvedValue(listed())
  api.automationsDocument.mockResolvedValue({ automations: [coolant], devices })
  api.get.mockResolvedValue([])
})
afterEach(() => { window.history.replaceState(null, '', '/') })

describe("the drawer's Applies To", () => {
  it('marks a device that has not reported the metric, and only that one, read as the drawer opens', async () => {
    api.automationDevicesNotReporting.mockResolvedValue([{ device_id: MILL, metric_name: 'Coolant/Temp' }])
    await show()
    expect(api.automationDevicesNotReporting).toHaveBeenCalledWith(AUTOMATION)
    const field = within(appliesTo())
    const mill = await field.findByRole('link', { name: /Mill 1/ })
    await waitFor(() => expect(mill).toHaveTextContent('not reporting it'))
    expect(mill.querySelector('.chip-flag-warning')).toHaveTextContent('not reporting it')
    expect(mill).toHaveAttribute('href', `/devices?search=${MILL}`)
    expect(tooltipOf(mill)).toBe('Open Mill 1 on the Devices page. Mill 1 has not reported Coolant/Temp.')
    // Label the exception: the device that reports carries no mark, and is still a link.
    const lathe = field.getByRole('link', { name: /Lathe 3/ })
    expect(lathe).not.toHaveTextContent('not reporting')
    expect(lathe).toHaveAttribute('href', `/devices?search=${LATHE}`)
    expect(appliesTo().querySelectorAll('.chip-flag')).toHaveLength(1)
  })

  it('marks nothing when every device reports', async () => {
    api.automationDevicesNotReporting.mockResolvedValue([])
    await show()
    await waitFor(() => expect(api.automationDevicesNotReporting).toHaveBeenCalled())
    expect(appliesTo().querySelectorAll('.chip-flag')).toHaveLength(0)
  })

  it('still shows every device as a link when the read fails', async () => {
    api.automationDevicesNotReporting.mockRejectedValue(new Error('the historian could not answer'))
    await show()
    await waitFor(() => expect(api.automationDevicesNotReporting).toHaveBeenCalled())
    expect(within(appliesTo()).getAllByRole('link')).toHaveLength(2)
    expect(appliesTo().querySelectorAll('.chip-flag')).toHaveLength(0)
  })
})

describe("a save's warnings", () => {
  const TEXT = [
    '- id: coolant-hot',
    '  alias: Coolant hot',
    '  triggers:',
    '    - trigger: threshold',
    '      device:',
    `        - ${LATHE}`,
    `        - ${MILL}`,
    '      metric: Coolant/Temp',
    '      above: 40',
    '  actions:',
    '    - action: alert',
    '      severity: warning',
    '',
  ].join('\n')
  const WARNING = { path: '$[0].triggers[0].device[1]', message: 'Mill 1 has not reported Coolant/Temp.' }
  const result = { index: 0, key: 'coolant-hot', status: 'new', id: null, changes: [], reasons: [], warnings: [WARNING] }

  it('are listed under the automation, on their line and as warnings, and the save goes ahead', async () => {
    api.applyAutomations.mockResolvedValue([result])
    const onChecked = vi.fn()
    const onApplied = vi.fn()
    render(<ApplyAutomationsModal text={TEXT} verb="Save" showToast={vi.fn()} onChecked={onChecked} onApplied={onApplied} onClose={vi.fn()} />)
    const dialog = within(screen.getByRole('dialog'))
    const save = await dialog.findByRole('button', { name: 'Save 1 Automation' })
    expect(save).toBeEnabled()
    const warnings = dialog.getByRole('list', { name: 'Warnings for coolant-hot' })
    expect(within(warnings).getByText('Line 7')).toBeInTheDocument()
    expect(warnings).toHaveTextContent('Warning: Mill 1 has not reported Coolant/Temp.')
    expect(warnings.querySelector('.apply-warning')).not.toBeNull()
    expect(onChecked).toHaveBeenLastCalledWith([{ ...WARNING, warning: true }])
    await act(async () => { fireEvent.click(save) })
    expect(api.applyAutomations).toHaveBeenLastCalledWith(expect.any(Array), false)
    expect(onApplied).toHaveBeenCalledWith([result])
  })

  it('are marked in the editor as warnings, and a refusal as an error', () => {
    const marks = marksFor(TEXT, null, checkMarks([{ ...result, reasons: [{ path: '$[0].triggers[0].above', message: 'Refused.' }] }]))
    expect(marks.map(m => [m.severity, m.message])).toEqual([
      ['error', 'Refused.'],
      ['warning', 'Mill 1 has not reported Coolant/Temp.'],
    ])
    expect(TEXT.slice(marks[1].from, marks[1].to)).toBe(MILL)
  })
})

describe('the helpers', () => {
  it('give each check its reasons and then its warnings, a warning flagged', () => {
    expect(checkMarks([{ reasons: [{ path: '$', message: 'a' }] }, { warnings: [{ path: '$[1]', message: 'b' }] }, {}]))
      .toEqual([{ path: '$', message: 'a' }, { path: '$[1]', message: 'b', warning: true }])
    expect(checkMarks(undefined)).toEqual([])
  })

  it('key the devices not reporting by id, with their metrics in order', () => {
    expect(silentDevices([
      { device_id: MILL, metric_name: 'Spindle/LOAD' },
      { device_id: MILL, metric_name: 'Coolant/Temp' },
      { device_id: LATHE, metric_name: 'Coolant/Temp' },
    ])).toEqual(new Map([[MILL, ['Coolant/Temp', 'Spindle/LOAD']], [LATHE, ['Coolant/Temp']]]))
    expect(silentDevices(null)).toEqual(new Map())
  })
})
