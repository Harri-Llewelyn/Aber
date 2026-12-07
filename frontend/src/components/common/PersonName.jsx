import React from 'react'
import { Tooltip } from './Tooltip'
import { AccountAvatar } from './AccountAvatar'
import { usePersonPicture } from '../../hooks/usePersonPicture'

/**
 * A person's round mark, the height of the line it sits on: their picture, else the initials of
 * `name`, else the person icon. Read once per session with every other picture the page shows
 * (usePersonPicture). Decorative, beside the name and email that say who it is: anyone can upload
 * any face, so it never stands in for them. Not for a machine identity, which has none.
 */
export function PersonPicture({ id, name, className = '' }) {
  const pictureUrl = usePersonPicture(id)
  return (
    <span className={`person-picture${className ? ` ${className}` : ''}`}>
      <AccountAvatar pictureUrl={pictureUrl} displayName={name} />
    </span>
  )
}

/**
 * A person as the dashboard draws them: the display name first, the email beside it. Two people can
 * share a name and anyone can type any name, so the email stays in view wherever trust matters;
 * `emailOnHover` moves it into the tooltip where space is short. `stacked` puts the email on a line
 * of its own. With no name, the email alone, and with neither, the id.
 *
 * `picture`, with `id`, puts the person's PersonPicture before the name: beside it, never instead
 * of it. Where the line is cut and slides, the page puts PersonPicture outside the cut line itself.
 *
 * The name is in a `bdi`, so text in another direction cannot reorder the email beside it.
 *
 * `fallback` is the word for a person with neither a name nor an email, such as "someone", shown
 * instead of an id the reader never asked for.
 */
export function PersonName({ name, email, id, emailOnHover = false, stacked = false, className = '', fallback, picture = false }) {
  const classes = ['person-name', stacked && 'person-name-stacked', className].filter(Boolean).join(' ')
  const mark = picture && id ? <PersonPicture id={id} name={name} /> : null
  if (!name) {
    if (email) return <span className={classes}>{mark}{email}</span>
    if (fallback !== undefined) return <span className={classes}>{mark}{fallback}</span>
    return <span className={`${classes} mono`}>{mark}{id ? String(id) : ''}</span>
  }
  if (!email) {
    return <span className={classes}>{mark}<bdi>{name}</bdi></span>
  }
  if (emailOnHover) {
    return (
      <Tooltip text={email}>
        <span className={classes}>
          {mark}
          <bdi>{name}</bdi>
          {/* Read out, since a tooltip is not. */}
          <span className="sr-only"> ({email})</span>
        </span>
      </Tooltip>
    )
  }
  return (
    <span className={classes}>
      {mark}
      <bdi>{name}</bdi>
      {stacked ? null : ' '}
      <span className="person-name-email">{email}</span>
    </span>
  )
}
