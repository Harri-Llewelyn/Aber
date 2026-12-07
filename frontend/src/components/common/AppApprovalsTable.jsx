import React from 'react'
import { OverflowText } from './OverflowText'
import { ColumnHeader } from './SortHeader'
import { Tooltip } from './Tooltip'
import { formatDateTime, formatRelative } from '../../utils/format'
import { SCOPES_TIP, scopesText } from '../../utils/apps'

/**
 * Approvals of apps that sign people in, one row each, in the Sessions table's shape: who or what,
 * when it was allowed, what it may read, and Revoke. The Profile page's Allowed Apps tab lists the
 * apps a person has allowed (`list_my_app_approvals()`, 0217); an app's drawer on Access Control ›
 * Apps lists the people who allowed it (`app_approvals()`).
 *
 * Each row is `{ key, label, badge?, detail?, description, granted_at, scopes }`: `label` is the
 * first column's one line, cut and sliding, with `badge` whole after it; `detail` is a second line
 * under it (a person's email under their name), kept empty in every row while any row has one; and
 * `description` names the row in Revoke's accessible name. `onRevoke(row)` only asks, through the
 * caller's dialog. `first` is the first column's heading and tip. `className` is added to the
 * scrolling wrapper, which must stay a direct child of the card or section that holds it.
 *
 * It fits where it is (`table-fit`): every other cell is one line, cut to its column.
 */
export function AppApprovalsTable({ rows, onRevoke, first, className = '' }) {
  const detailed = rows.some(r => r.detail)
  return (
    <div className={`table-wrap${className ? ` ${className}` : ''}`}>
      <table className="table-fit">
        <thead>
          <tr>
            <ColumnHeader className="fit-name" title={first.tip}>{first.title}</ColumnHeader>
            <ColumnHeader title="When the app was allowed, the last time it asked.">Allowed</ColumnHeader>
            <ColumnHeader title={SCOPES_TIP}>Can read</ColumnHeader>
            <th className="row-actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.key}>
              <td className="fit-name">
                <div className="fit-name-line">
                  <OverflowText>{r.label}</OverflowText>
                  {r.badge}
                </div>
                {r.detail
                  ? <OverflowText className="cell-meta">{r.detail}</OverflowText>
                  : detailed && <div className="cell-meta">{'\u00a0'}</div>}
              </td>
              <td className="cell-meta">
                <div className="cut-line">
                  <Tooltip text={formatDateTime(r.granted_at)}>
                    <span><OverflowText>{formatRelative(r.granted_at)}</OverflowText></span>
                  </Tooltip>
                </div>
              </td>
              <td className="mono cell-meta"><div className="cut-line"><OverflowText>{scopesText(r.scopes)}</OverflowText></div></td>
              <td className="row-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onRevoke(r)}
                  aria-label={`Revoke: ${r.description}`}
                >
                  Revoke
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
