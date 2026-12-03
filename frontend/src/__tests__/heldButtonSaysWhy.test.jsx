/**
 * A greyed button's reason can be read, by pointing at it and by tabbing to it: a held button with a
 * tooltip is `aria-disabled`, keeps its Tab stop, drops the press and shows the tooltip on hover and
 * focus. React drops `onMouseEnter` on a `disabled` button, and nothing focuses one, so these presses
 * reach the tooltip only because the button is not `disabled`. A button disabled for missing input is
 * pressable and says what is missing beside the field, and one that runs its own work reads as running.
 * frontend/README.md, "A greyed button's reason can be read"; drift check 726 holds the sources.
 */
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionButton } from '../components/common/ActionButton'
import { ContextPanel } from '../components/common/ContextPanel'
import { SaveDiscard } from '../components/common/SaveDiscard'
import { TimeWindowControl } from '../components/common/TimeWindowControl'
import { SecondFactorChallenge } from '../components/auth/SecondFactorChallenge'
import { api } from '../api'
import { TIME_PRESETS } from '../utils/timeWindow'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { listMyFactors: vi.fn(), verifyFactorCode: vi.fn() } }
})

beforeEach(() => { vi.clearAllMocks() })

/** Focus as the keyboard gives it: nothing is pressed first. */
const tab = (el) => act(() => { el.focus() })

/** The held button's reason, shown on focus and then on hover, as a person reaches it. */
async function expectReasonShown(button, reason) {
  tab(button)
  expect(button).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent(reason)
  fireEvent.blur(button)
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  fireEvent.mouseEnter(button)
  expect(await screen.findByRole('tooltip')).toHaveTextContent(reason)
  fireEvent.mouseLeave(button)
}

describe('ActionButton held with a reason', () => {
  it('is aria-disabled and greyed, keeps its Tab stop, and a press does nothing, in a form too', () => {
    const onClick = vi.fn()
    const onSubmit = vi.fn(e => e.preventDefault())
    render(
      <form onSubmit={onSubmit}>
        <ActionButton type="submit" disabled title="One backup runs at a time" onClick={onClick}>Take a Backup</ActionButton>
      </form>
    )
    const button = screen.getByRole('button', { name: 'Take a Backup' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    expect(button).toHaveClass('btn-disabled')
    expect(button).toHaveAccessibleDescription('One backup runs at a time')

    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('shows its reason on focus and on hover', async () => {
    render(<ActionButton disabled title="One backup runs at a time">Take a Backup</ActionButton>)
    await expectReasonShown(screen.getByRole('button', { name: 'Take a Backup' }), 'One backup runs at a time')
  })

  it('shows the roles that may act to a role that may not', async () => {
    const onClick = vi.fn()
    render(<ActionButton permitted={false} deniedTitle="Requires Administrator" onClick={onClick}>Remove Access</ActionButton>)
    const button = screen.getByRole('button', { name: 'Remove Access' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    await expectReasonShown(button, 'Requires Administrator')
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('is disabled while its own work runs, legible, and when it is held with nothing to say', () => {
    render(
      <>
        <ActionButton pending pendingLabel="Saving…" title="Save the setting">Save</ActionButton>
        <ActionButton disabled>Clear</ActionButton>
      </>
    )
    const running = screen.getByRole('button', { name: 'Saving…' })
    expect(running).toBeDisabled()
    expect(running).toHaveClass('btn-loading')
    expect(running).not.toHaveClass('btn-disabled')
    expect(running).toHaveAttribute('aria-busy', 'true')
    expect(running).not.toHaveAttribute('aria-disabled')

    const mute = screen.getByRole('button', { name: 'Clear' })
    expect(mute).toBeDisabled()
    expect(mute).not.toHaveAttribute('aria-disabled')
  })
})

describe("a drawer's action held with a reason", () => {
  it('is aria-disabled, shows its reason on focus and hover, and a press does nothing', async () => {
    const onClick = vi.fn()
    render(
      <ContextPanel
        open
        type="Person"
        title="operator@aber.local"
        onClose={() => {}}
        actions={[{ label: 'Change Role', disabled: true, title: 'You cannot change your own role', onClick }]}
      />
    )
    const button = screen.getByRole('button', { name: 'Change Role' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    expect(button).toHaveClass('context-action', 'btn-disabled')
    await expectReasonShown(button, 'You cannot change your own role')
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('reads as running while it runs', () => {
    render(
      <ContextPanel
        open type="Person" title="operator@aber.local" onClose={() => {}}
        actions={[{ label: 'End Sessions', pending: true, pendingLabel: 'Ending…', onClick: () => {} }]}
      />
    )
    const button = screen.getByRole('button', { name: 'Ending…' })
    expect(button).toBeDisabled()
    expect(button).toHaveClass('btn-loading')
  })
})

describe("SaveDiscard's Save", () => {
  it('held by saveBlocked shows why on focus and hover, and does not save', async () => {
    const onSave = vi.fn()
    render(<SaveDiscard dirty saveBlocked="Only an Administrator can change it" onSave={onSave} onDiscard={() => {}} />)
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toHaveAttribute('aria-disabled', 'true')
    await expectReasonShown(save, 'Only an Administrator can change it')
    fireEvent.click(save)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('is disabled while the save runs', () => {
    render(<SaveDiscard dirty disabled onSave={() => {}} onDiscard={() => {}} />)
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Discard/ })).toBeDisabled()
  })
})

describe('Verify, in the second-factor challenge', () => {
  const PHONE = { id: 'f-phone', friendly_name: 'Work phone', factor_type: 'totp', status: 'verified' }

  it('is pressable with no code, and the press says what is missing under the field', async () => {
    api.listMyFactors.mockResolvedValue([PHONE])
    render(<SecondFactorChallenge onSignOut={() => {}} />)
    const verify = await screen.findByRole('button', { name: 'Verify' })
    expect(verify).not.toBeDisabled()
    expect(verify).not.toHaveAttribute('aria-disabled')

    fireEvent.click(verify)
    const code = screen.getByLabelText('Code')
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the 6-digit code your app shows')
    expect(code).toHaveAttribute('aria-invalid', 'true')
    expect(code).toHaveFocus()
    expect(api.verifyFactorCode).not.toHaveBeenCalled()
  })

  it('reads as running while GoTrue checks the code', async () => {
    api.listMyFactors.mockResolvedValue([PHONE])
    let accept
    api.verifyFactorCode.mockReturnValue(new Promise((resolve) => { accept = resolve }))
    const onVerified = vi.fn()
    render(<SecondFactorChallenge onVerified={onVerified} onSignOut={() => {}} />)
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }))

    const running = await screen.findByRole('button', { name: 'Checking…' })
    expect(running).toBeDisabled()
    expect(running).toHaveClass('btn-loading')
    expect(api.verifyFactorCode).toHaveBeenCalledWith('f-phone', '123456')
    await act(async () => { accept() })
    expect(onVerified).toHaveBeenCalled()
  })
})

describe("the time control's Jump and Show range", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 2, 15, 20))
  })
  afterEach(() => { vi.useRealTimers() })

  const open = () => {
    const onChange = vi.fn()
    render(<TimeWindowControl value={{ kind: 'calendar', span: 'day', at: '2026-11-02' }} onChange={onChange} ranges={TIME_PRESETS} />)
    fireEvent.click(document.querySelector('.time-window-pick'))
    return { onChange, choices: screen.getByRole('dialog', { name: 'Choose a time window' }) }
  }

  it('Jump is pressable with no day, and the press asks for one beside the field', async () => {
    const { onChange, choices } = open()
    const jump = within(choices).getByRole('button', { name: 'Jump' })
    expect(jump).not.toBeDisabled()
    fireEvent.click(jump)

    const day = within(choices).getByLabelText('Another day')
    expect(await within(choices).findByRole('alert')).toHaveTextContent('Choose a day to jump to')
    expect(day).toHaveAttribute('aria-invalid', 'true')
    expect(day).toHaveFocus()
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.change(day, { target: { value: '2026-10-29' } })
    expect(within(choices).queryByRole('alert')).toBeNull()
  })

  it('Show range is pressable, and the press says what is wrong with the range beside it', async () => {
    const { onChange, choices } = open()
    const show = within(choices).getByRole('button', { name: 'Show range' })
    const from = within(choices).getByLabelText('From')
    const to = within(choices).getByLabelText('To')

    fireEvent.change(to, { target: { value: '' } })
    expect(show).not.toBeDisabled()
    fireEvent.click(show)
    expect(await within(choices).findByRole('alert')).toHaveTextContent('Set both ends of the range')
    expect(to).toHaveFocus()

    fireEvent.change(from, { target: { value: '2026-11-02T10:00' } })
    fireEvent.change(to, { target: { value: '2026-11-02T09:00' } })
    fireEvent.click(show)
    expect(await within(choices).findByRole('alert')).toHaveTextContent('Set the end after the start')
    expect(onChange).not.toHaveBeenCalled()
  })
})
