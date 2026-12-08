/**
 * One answer to whether this viewer may open a page, and Access Control and which of its tabs, as
 * the rail decides (hooks/useMayOpenPage.js). The Audit Trail, Approvals, Capture, the vocabulary
 * pages and the Entities drawer link a person, a machine identity or a record only where it says so.
 */
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PERMISSION_UUIDS } from '../constants'
import { TABS } from '../navigation'
import { mayOpenPage, useAccessControl, useMayOpenPage } from '../hooks/useMayOpenPage'

const ROLES = ['Administrator', 'Shopfloor_Manager', 'Operator', 'Auditor']
const accessControlTabs = TABS.find(t => t.id === 'access-control').pageTabs.map(t => t.id)

describe('useAccessControl', () => {
  it('opens Access Control and every one of its tabs to an Administrator', () => {
    const { result } = renderHook(() => useAccessControl('Administrator'))
    expect(result.current.open).toBe(true)
    expect([...result.current.tabs]).toEqual(accessControlTabs)
    expect(accessControlTabs).toEqual(expect.arrayContaining(['people', 'apps', 'identities']))
    expect(result.current.people).toBe(true)
    expect(result.current.identities).toBe(true)
  })

  it('opens none of it to any other role, or to a viewer with none', () => {
    for (const role of [...ROLES.slice(1), null, undefined]) {
      const { result } = renderHook(() => useAccessControl(role))
      expect(result.current.open, String(role)).toBe(false)
      expect(result.current.tabs.size, String(role)).toBe(0)
      expect(result.current.people, String(role)).toBe(false)
      expect(result.current.identities, String(role)).toBe(false)
    }
  })

  it('is decided by the role alone unless permissions are given, as a role alone gates the page', () => {
    const none = vi.fn(() => false)
    expect(renderHook(() => useAccessControl('Administrator')).result.current.open).toBe(true)
    // Access Control names no permission, so even none at all leaves it open to an Administrator.
    expect(renderHook(() => useAccessControl('Administrator', none)).result.current.open).toBe(true)
  })

  it('keeps one answer while the role stays the same, and gives another when it changes', () => {
    const { result, rerender } = renderHook(({ role }) => useAccessControl(role), { initialProps: { role: 'Administrator' } })
    const first = result.current
    rerender({ role: 'Administrator' })
    expect(result.current).toBe(first)
    rerender({ role: 'Operator' })
    expect(result.current.open).toBe(false)
  })
})

describe('mayOpenPage', () => {
  it('finds a page by its id or by its label', () => {
    expect(mayOpenPage('access-control', 'Administrator')).toBe(true)
    expect(mayOpenPage('Access Control', 'Administrator')).toBe(true)
    expect(mayOpenPage('Access Control', 'Operator')).toBe(false)
  })

  it('asks the permission a page names, and every role may open an ungated page', () => {
    const only = (granted) => (uuid) => uuid === granted
    expect(mayOpenPage('Audit Trail', 'Auditor', only(PERMISSION_UUIDS.AUDIT_TRAIL_READ))).toBe(true)
    expect(mayOpenPage('Audit Trail', 'Operator', only(PERMISSION_UUIDS.PROPOSAL_CREATE))).toBe(false)
    for (const role of ROLES) expect(mayOpenPage('Settings', role, () => false), role).toBe(true)
  })

  it('answers no for a page nobody has, or none named', () => {
    expect(mayOpenPage('No Such Page', 'Administrator')).toBe(false)
    expect(mayOpenPage(undefined, 'Administrator')).toBe(false)
    expect(mayOpenPage(null, 'Administrator')).toBe(false)
  })

  it('is the hook\'s answer too, as the Entities drawer asks it', () => {
    const hasPermission = (uuid) => uuid === PERMISSION_UUIDS.AUDIT_TRAIL_READ
    const { result, rerender } = renderHook(({ page }) => useMayOpenPage(page, 'Auditor', hasPermission),
      { initialProps: { page: 'Audit Trail' } })
    expect(result.current).toBe(true)
    rerender({ page: 'Access Control' })
    expect(result.current).toBe(false)
  })
})
