import { useMemo } from 'react'
import { ACCESS_CONTROL_PEOPLE_TAB, TABS, tabIsVisible } from '../navigation'

const ALLOW_ALL = () => true
const ACCESS_CONTROL = 'access-control'
const IDENTITIES_TAB = 'identities'

/**
 * Whether this viewer may open a page, as the rail decides who may: `page` is its id in `TABS`
 * ('access-control') or its label ('Access Control'). `hasPermission` allows everything unless it
 * is given, for a link to a page that a role alone gates.
 */
export function mayOpenPage(page, userRole, hasPermission = ALLOW_ALL) {
  const def = page ? TABS.find(t => t.id === page || t.label === page) : null
  return Boolean(def) && tabIsVisible(def, hasPermission, userRole)
}

/** mayOpenPage(), worked out again only when the page, the role or the permissions change. */
export function useMayOpenPage(page, userRole, hasPermission = ALLOW_ALL) {
  return useMemo(() => mayOpenPage(page, userRole, hasPermission), [page, userRole, hasPermission])
}

/**
 * Whether this viewer may open Access Control, and which of its tabs, as the rail decides: where a
 * person or a machine identity a page names links to. `open` is the page; `tabs` holds the ids of
 * the tabs they may open; `people` and `identities` are the two a name links to.
 */
export function useAccessControl(userRole, hasPermission = ALLOW_ALL) {
  return useMemo(() => {
    const page = TABS.find(t => t.id === ACCESS_CONTROL)
    const open = Boolean(page) && tabIsVisible(page, hasPermission, userRole)
    const tabs = new Set(open
      ? (page.pageTabs || []).filter(t => tabIsVisible(t, hasPermission, userRole)).map(t => t.id)
      : [])
    return { open, tabs, people: tabs.has(ACCESS_CONTROL_PEOPLE_TAB.id), identities: tabs.has(IDENTITIES_TAB) }
  }, [userRole, hasPermission])
}
