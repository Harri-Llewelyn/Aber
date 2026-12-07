import React from 'react'
import { OverflowText } from './OverflowText'
import { RouteLink } from './RouteLink'

/**
 * Where the thing on view sits, from the top down: "Home › Site › Installing Aber". `items` are
 * `{ label, to, onSelect }`, the top first. The last is the thing on view: plain text, with
 * `aria-current="page"`. Each before it is a RouteLink to `to`, whose plain click runs `onSelect`
 * in place where one is given. One line: the crumbs before the last keep their width, and the last
 * is cut and slides (OverflowText), since a title near it names it whole. A `nav` labelled
 * Breadcrumb, round an ordered list; the separators are hidden from assistive technology.
 *
 *   <Breadcrumb items={[{ label: 'Home', to: '/help', onSelect: goHome }, { label: 'Glossary' }]} />
 */
export function Breadcrumb({ items, className = '' }) {
  return (
    <nav className={`breadcrumb${className ? ` ${className}` : ''}`} aria-label="Breadcrumb">
      <ol className="breadcrumb-list">
        {items.map((item, i) => {
          const here = i === items.length - 1
          return (
            <li key={`${i}-${item.label}`} className={`breadcrumb-item${here ? ' breadcrumb-item-here' : ''}`}>
              {i > 0 && <span className="breadcrumb-separator" aria-hidden="true">›</span>}
              {here
                ? <span className="breadcrumb-here" aria-current="page"><OverflowText>{item.label}</OverflowText></span>
                : <RouteLink className="breadcrumb-link" to={item.to} onNavigate={item.onSelect}>{item.label}</RouteLink>}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
