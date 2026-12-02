/**
 * Profile's tabs in the sidebar: a chevron beside the account control, at the rail's foot, lists
 * them as every page's are listed. Arriving on Profile opens the list with the current tab marked
 * and closes every other list; a list opened by hand stays open until the next arrival; Collapse all
 * tabs closes it, and counts it as open. The list is drawn by the code that draws a page's, above the
 * account control, which still opens the account menu. The chevron shows only on the wide rail.
 */
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { Sidebar } from '../components/common/Sidebar'
import { PROFILE_TABS, TABS, visiblePages } from '../navigation'
import { navigate } from '../hooks/useUrlState'

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\r\n/g, '\n')

/** What App.jsx hands the rail: every page an Administrator sees, Profile among them. */
const adminPages = () => visiblePages(() => true, 'Administrator')
const rail = () => document.querySelector('.sidebar')
const foot = () => rail().querySelector('.sidebar-foot')
const primary = () => within(rail()).getByRole('navigation', { name: /primary/i })
const chevron = (page) => screen.getByRole('button', { name: `Show the ${page} tabs` })
const tabList = (page) => document.getElementById(chevron(page).getAttribute('aria-controls'))
const entry = (page, name) => within(tabList(page)).getByRole('link', { name })
const collapseAll = () => within(rail()).getByRole('button', { name: 'Collapse all tabs' })

const openAccount = vi.fn()
const ACCOUNT = <div className="user-menu"><button type="button" onClick={openAccount}>Signed in as ann@example.test</button></div>

const renderRail = (props = {}) => render(
  <Sidebar tabs={adminPages()} currentTab="site-map" mode="expanded" account={ACCOUNT} {...props} />
)

beforeEach(() => {
  openAccount.mockClear()
  window.history.replaceState(null, '', '/site-map')
})

describe('Profile\'s chevron', () => {
  it('sits beside the account control at the rail\'s foot, a disclosure that controls Profile\'s list', () => {
    renderRail()
    const button = chevron('Profile')
    expect(button.closest('.sidebar-account-row')).toBe(foot().querySelector('.sidebar-account-row'))
    expect(button.previousElementSibling).toHaveClass('user-menu')
    expect(button).toHaveClass('disclosure-toggle', 'sidebar-disclosure')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(tabList('Profile')).toHaveAttribute('hidden')
    expect(tabList('Profile').closest('.sidebar-foot')).toBe(foot())
  })

  it('lists Profile\'s tabs as a page\'s are listed, a link to each tab\'s address', () => {
    renderRail()
    fireEvent.click(chevron('Profile'))
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'true')
    expect(tabList('Profile')).not.toHaveAttribute('hidden')
    expect(tabList('Profile')).toHaveClass('sidebar-tabs')
    expect(tabList('Profile')).toHaveAttribute('aria-label', 'Profile tabs')
    const links = within(tabList('Profile')).getAllByRole('link')
    expect(links.map(a => a.textContent)).toEqual(PROFILE_TABS.map(t => t.label))
    expect(links.every(a => a.classList.contains('sidebar-tab'))).toBe(true)
    expect(entry('Profile', 'Account')).toHaveAttribute('href', '/profile')
    expect(entry('Profile', 'Sessions')).toHaveAttribute('href', '/profile/sessions')
    // The Devices list, opened the same way, is the same markup.
    fireEvent.click(chevron('Devices'))
    expect(tabList('Devices').className).toBe(tabList('Profile').className)
  })

  it('is a control of its own: the account control still opens the account menu, and the chevron does not', () => {
    renderRail()
    fireEvent.click(chevron('Profile'))
    expect(openAccount).not.toHaveBeenCalled()
    fireEvent.click(within(foot()).getByRole('button', { name: /Signed in as/ }))
    expect(openAccount).toHaveBeenCalledTimes(1)
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'true')
  })

  it('puts the account control, the chevron, each tab and Collapse all tabs in that Tab order', () => {
    renderRail()
    fireEvent.click(chevron('Profile'))
    const order = [...primary().querySelectorAll('a[href], button')]
    const at = (el) => order.indexOf(el)
    const account = within(foot()).getByRole('button', { name: /Signed in as/ })
    expect(at(chevron('Profile'))).toBe(at(account) + 1)
    PROFILE_TABS.forEach((t, i) => expect(at(entry('Profile', t.label))).toBe(at(account) + 2 + i))
    expect(at(collapseAll())).toBe(at(account) + 2 + PROFILE_TABS.length)
  })

  it('is not drawn for a page list with no foot page in it', () => {
    render(<Sidebar tabs={TABS.filter(t => t.group)} currentTab="site-map" mode="expanded" account={ACCOUNT} />)
    expect(screen.queryByRole('button', { name: 'Show the Profile tabs' })).toBeNull()
    expect(foot().querySelector('.sidebar-tabs')).toBeNull()
  })
})

describe('arriving on Profile', () => {
  it('opens its list with the current tab marked, and closes every other page\'s', () => {
    window.history.replaceState(null, '', '/devices')
    const { rerender } = renderRail({ currentTab: 'devices' })
    fireEvent.click(chevron('Metrics'))
    act(() => navigate('/profile/sessions'))
    rerender(<Sidebar tabs={adminPages()} currentTab="profile" mode="expanded" account={ACCOUNT} />)
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'true')
    expect(entry('Profile', 'Sessions')).toHaveAttribute('aria-current', 'page')
    expect(entry('Profile', 'Account')).not.toHaveAttribute('aria-current')
    for (const page of ['Devices', 'Metrics']) {
      expect(chevron(page), page).toHaveAttribute('aria-expanded', 'false')
      expect(tabList(page), page).toHaveAttribute('hidden')
    }
    // A change of tab moves the mark.
    act(() => navigate('/profile/appearance'))
    expect(entry('Profile', 'Appearance')).toHaveAttribute('aria-current', 'page')
  })

  it('leaves a list opened by hand open until the next arrival, which closes it', () => {
    window.history.replaceState(null, '', '/devices')
    const { rerender } = renderRail({ currentTab: 'devices' })
    fireEvent.click(chevron('Profile'))
    act(() => navigate('/devices/quarantine'))
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'true')
    act(() => navigate('/cells'))
    rerender(<Sidebar tabs={adminPages()} currentTab="cells" mode="expanded" account={ACCOUNT} />)
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'false')
    expect(tabList('Profile')).toHaveAttribute('hidden')
  })
})

describe('Collapse all tabs', () => {
  it('counts an open Profile list, and closes it', () => {
    renderRail()
    expect(collapseAll()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(chevron('Profile'))
    expect(collapseAll()).toHaveAttribute('aria-disabled', 'false')
    fireEvent.click(collapseAll())
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'false')
    expect(tabList('Profile')).toHaveAttribute('hidden')
    expect(collapseAll()).toHaveAttribute('aria-disabled', 'true')
  })

  it('closes Profile\'s list on Profile itself, which stays closed through a change of tab', () => {
    window.history.replaceState(null, '', '/profile')
    renderRail({ currentTab: 'profile' })
    expect(collapseAll()).toHaveAttribute('aria-disabled', 'false')
    fireEvent.click(collapseAll())
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'false')
    act(() => navigate('/profile/mfa'))
    expect(chevron('Profile')).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('the collapsed rail', () => {
  it('draws no list, and hides the chevron, as it does a page\'s', () => {
    window.history.replaceState(null, '', '/profile')
    renderRail({ currentTab: 'profile', mode: 'collapsed' })
    expect(rail()).not.toHaveClass('sidebar-expanded')
    expect(chevron('Profile')).toHaveClass('sidebar-disclosure')
    expect(tabList('Profile')).toHaveAttribute('hidden')
    // The stylesheet shows a .sidebar-disclosure only on the wide rail.
    expect(APP_CSS.match(/\n\.sidebar-disclosure \{([\s\S]*?)\n\}/)[1]).toMatch(/display:\s*none/)
    expect(APP_CSS).toMatch(/\.sidebar-expanded \.sidebar-disclosure \{ display: inline-flex; \}/)
  })
})

describe('the stylesheet', () => {
  it('draws the open list above the account row, inside the pinned foot', () => {
    expect(APP_CSS).toMatch(/\n\.sidebar-foot > \.sidebar-tabs \{ order: -1; \}/)
    expect(APP_CSS.match(/\n\.sidebar-foot \{([\s\S]*?)\n\}/)[1]).toMatch(/position:\s*sticky/)
    expect(APP_CSS).toMatch(/\n\.sidebar-account-row > \.user-menu \{ flex: 1 1 auto; min-width: 0; \}/)
  })
})
