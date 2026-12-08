import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Callout } from '../common/Callout'
import { IconUser, IconLock, IconCopy, IconCheck } from '../common/Icons'
import { CardHeading } from '../common/CardHeading'
import { TabStrip } from '../common/TabStrip'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { copyText } from '../../utils/copyText'
import { useUrlTab } from '../../hooks/useUrlState'
import { PROFILE_TABS } from '../../navigation'
import { SIDEBAR_MODES } from '../../hooks/useSidebarMode'
import { MIN_PASSWORD_LENGTH } from '../../utils/passwords'
import { DISPLAY_NAME_MAX, displayNameProblem, normaliseDisplayName } from '../../utils/displayName'
import { formatClockTime, formatDateTime, NO_VALUE } from '../../utils/format'
import { supabase } from '../../lib/supabaseClient'
import { SUPABASE_GATEWAY_KEY } from '../../config'
import { SaveDiscard } from '../common/SaveDiscard'
import { ActionButton } from '../common/ActionButton'
import { useFormCheck } from '../../hooks/useFormCheck'
import { SessionsSection } from './SessionsSection'
import { SecondFactorSection } from './SecondFactorSection'
import { AccountAvatar } from '../common/AccountAvatar'
import { useFilePicker } from '../common/DropZone'
import { IconUpload, IconTrash } from '../common/Icons'
import { PICTURE_TYPES, pictureFileProblem, shrinkPicture } from '../../utils/picture'
import { AllowedAppsSection } from './AllowedAppsSection'
import { tabUrl } from '../../routes'
import { useNotificationPermission } from '../../hooks/useNotificationPermission'
import { ALLOWED_WORDS, NOT_ASKED_WORDS, REFUSED_WORDS, SAVE_ASKS_WORDS, UNAVAILABLE_WORDS } from '../../utils/notificationPermission'

/** The page's tabs (navigation.jsx). The ids are the page's anchors: the search bar opens one by id. */
export const PROFILE_SECTIONS = PROFILE_TABS

/** The Account tab, which holds the display name's row. */
const ACCOUNT_URL = tabUrl('profile', 'account')

const THEME_OPTIONS = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
]

/** One row of the Settings page's table: the name, what it does, its value, and what can be done. */
function ProfileRow({ id, label, description, value, actions }) {
  return (
    <tr className="setting-row" data-profile-setting={id}>
      <td className="setting-cell setting-cell-name">
        {/* A label only where the value is a field: a label for nothing is no label at all. */}
        {typeof value === 'string'
          ? <span className="setting-label">{label}</span>
          : <label className="setting-label" htmlFor={`profile-${id}`}>{label}</label>}
      </td>
      <td className="setting-cell setting-cell-description">
        <p className="setting-description">{description}</p>
      </td>
      <td className="setting-cell setting-cell-value">
        {typeof value === 'string' ? <span className="profile-value">{value}</span> : value}
      </td>
      <td className="setting-cell setting-cell-actions">{actions}</td>
    </tr>
  )
}

const COPIED_MS = 1600
const COPY_BLOCKED = 'The browser would not copy it. Try again.'
const NO_SESSION = 'There is no session to copy. Sign in again.'

/**
 * A Copy button with the help code block's feedback. `read` runs on each press and returns the
 * text, or throws with the sentence to show; the text itself is never rendered.
 */
function CopyAction({ label, read }) {
  const [state, setState] = useState(null) // null | 'copied' | the sentence saying why not
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    let next
    try {
      next = (await copyText(await read())) ? 'copied' : COPY_BLOCKED
    } catch (err) {
      next = err.message || COPY_BLOCKED
    }
    setState(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState(null), COPIED_MS)
  }

  return (<>
    <div className="setting-actions">
      <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
        {state === 'copied' ? <><IconCheck size={13} /> Copied</> : <><IconCopy size={13} /> {label}</>}
      </button>
    </div>
    {state && state !== 'copied' && <div className="setting-error" role="status">{state}</div>}
  </>)
}

/** The access token supabase-js holds now (renewed first if it had expired), or null. Never the refresh token. */
async function currentAccessToken() {
  const { data } = (await supabase.auth.getSession()) ?? {}
  return data?.session?.access_token ?? null
}

/** A JWT's `exp` in epoch ms, or null. Unverified: it only labels a token the browser already holds. */
function tokenExpiry(token) {
  try {
    const { exp } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return Number.isFinite(exp) ? exp * 1000 : null
  } catch {
    return null
  }
}

/** "Valid until 14:32", with the date when that is not today. */
function validUntil(expiresAt) {
  if (expiresAt === undefined) return 'Loading…'
  if (expiresAt === null) return NO_VALUE
  const today = new Date(expiresAt).toDateString() === new Date().toDateString()
  return `Valid until ${today ? formatClockTime(expiresAt) : formatDateTime(expiresAt)}`
}

/**
 * The person's own access token, for calling the API as themselves. The row shows when it stops
 * working, never the token. Copy reads the session again, so it copies the token supabase-js holds
 * at that moment, and the time shown becomes that token's.
 */
function AccessTokenRow() {
  // undefined while the session is read, null when there is no token with an `exp`.
  const [expiresAt, setExpiresAt] = useState(undefined)

  useEffect(() => {
    let live = true
    currentAccessToken()
      .then(token => { if (live) setExpiresAt(tokenExpiry(token)) })
      .catch(() => { if (live) setExpiresAt(null) })
    return () => { live = false }
  }, [])

  const read = useCallback(async () => {
    const token = await currentAccessToken()
    setExpiresAt(tokenExpiry(token))
    if (!token) throw new Error(NO_SESSION)
    return token
  }, [])

  return (
    <ProfileRow
      id="access-token"
      label="Access token"
      description="Paste it into Swagger UI or i3X Explorer to call the API as yourself. It acts as you, with your role, until it expires or you sign out. Copy again for the current one."
      value={validUntil(expiresAt)}
      actions={<CopyAction label="Copy Token" read={read} />}
    />
  )
}

/**
 * The person's own display name (0203): shown first wherever they appear, with their email beside it
 * where trust matters. Held as a draft until Save, as the other rows are; an empty name clears it.
 * `displayName` is undefined while it is read. A machine identity has none. `onSave` resolves to the
 * name now held, which the toast says, as Change Name's on People does.
 */
function DisplayNameRow({ displayName, onSave, isPerson, showToast }) {
  // null while the row shows what is saved.
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const loading = displayName === undefined
  const shown = draft ?? (displayName || '')
  const problem = displayNameProblem(shown)
  // Shown as it is typed; Save stays pressable, and a press with it sends nothing and goes to the field.
  const check = useFormCheck({ name: { id: 'profile-display-name', wrong: problem } })
  const dirty = draft !== null && normaliseDisplayName(draft) !== (displayName || null)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const held = await onSave?.(normaliseDisplayName(draft))
      setDraft(null)
      showToast?.(held ? `You are now shown as ${held}` : 'You are now shown by email alone', 'success', { to: ACCOUNT_URL })
    } catch (err) {
      setError(err.message || 'Your display name was not saved.')
    } finally {
      setSaving(false)
    }
  }

  if (!isPerson) {
    return (
      <ProfileRow
        id="display-name"
        label="Display name"
        description="The name shown beside a person's email address."
        value="None: a machine identity is named on the Access Control page"
      />
    )
  }
  return (
    <ProfileRow
      id="display-name"
      label="Display name"
      description="Shown first wherever you appear, with your email address beside it on the Audit Trail, Approvals and People. Leave it empty to be shown by your email address alone."
      value={(<>
        <input
          id="profile-display-name"
          className="form-control"
          type="text"
          value={shown}
          onChange={e => { setDraft(e.target.value); setError(null) }}
          placeholder={loading ? 'Loading…' : 'Your name, as colleagues know it'}
          disabled={loading || saving}
          autoComplete="name"
          {...fieldErrorProps(check.errors.name, 'profile-display-name-error', 'profile-display-name-detail')}
        />
        <div id="profile-display-name-detail" className="setting-bounds profile-detail">
          {`Up to ${DISPLAY_NAME_MAX} characters.`}
        </div>
        <FieldError id="profile-display-name-error" error={check.errors.name} />
      </>)}
      actions={(<>
        <SaveDiscard dirty={dirty} disabled={saving}
          onSave={() => check.press(save)}
          onDiscard={() => { setDraft(null); setError(null) }} />
        {error && <div className="setting-error" role="status">{error}</div>}
      </>)}
    />
  )
}

/**
 * The person's own picture (0213): on their account control, here, and beside their name wherever
 * the dashboard names them, so everyone who signs in sees it (0365).
 * Choose Picture shrinks the file to the 256x256 square that will be uploaded and shows it; Save
 * uploads it and Discard drops it. Remove deletes the saved one. `pictureUrl` is the saved one's
 * blob URL, or null. A machine identity has none. A drop zone here would make the row taller than the
 * others, so the picker is a button's.
 */
function PictureRow({ pictureUrl, displayName, onSave, onRemove, isPerson }) {
  // The shrunk picture and its preview URL until Save or Discard, or null.
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => () => { if (draft) URL.revokeObjectURL(draft.url) }, [draft])

  const choose = async (file) => {
    const problem = pictureFileProblem(file)
    setError(problem)
    if (problem) return
    setBusy(true)
    try {
      const blob = await shrinkPicture(file)
      setDraft({ blob, url: URL.createObjectURL(blob) })
    } catch (err) {
      setError(err.message || 'That picture could not be read. Choose another.')
    } finally {
      setBusy(false)
    }
  }

  const { picker, open } = useFilePicker({ id: 'profile-picture', accept: PICTURE_TYPES.join(','), onFile: choose })

  const act = async (work, failure) => {
    setBusy(true)
    setError(null)
    try {
      await work()
      setDraft(null)
    } catch (err) {
      setError(err.message || failure)
    } finally {
      setBusy(false)
    }
  }

  if (!isPerson) {
    return (
      <ProfileRow
        id="picture"
        label="Picture"
        description="The picture on a person's own account control."
        value="None: a machine identity has no picture"
      />
    )
  }
  return (
    <ProfileRow
      id="picture"
      label="Picture"
      description="Everyone who signs in to Aber sees your picture, beside your name. It is also on your account control at the foot of the sidebar. It is cropped to a square and shrunk before it is uploaded."
      value={(
        <div className="profile-picture">
          <AccountAvatar pictureUrl={draft?.url ?? pictureUrl} displayName={displayName} />
          <div id="profile-picture-detail" className="setting-bounds profile-detail">
            {draft ? 'Not saved yet: this is how it will look.' : 'PNG, JPEG or WebP, up to 10 MB.'}
          </div>
          {picker}
        </div>
      )}
      actions={(<>
        {draft ? (
          <SaveDiscard dirty disabled={busy}
            onSave={() => act(() => onSave?.(draft.blob), 'Your picture was not saved.')}
            onDiscard={() => { setDraft(null); setError(null) }} />
        ) : (
          <div className="setting-actions">
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
              onClick={open} aria-describedby="profile-picture-detail">
              <IconUpload size={13} /> Choose Picture
            </button>
            {pictureUrl && (
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => act(() => onRemove?.(), 'Your picture was not removed.')}>
                <IconTrash size={13} /> Remove
              </button>
            )}
          </div>
        )}
        {error && <div className="setting-error" role="status">{error}</div>}
      </>)}
    />
  )
}

/** Said only when it is true: a quiet tab means the row was read and each change is saved to it. */
function SourceNotice({ settingsSource }) {
  if (settingsSource !== 'browser') return null
  return (
    <div className="card-body profile-source">
      <Callout tone="warning" role="status">
        Your choices could not be read from your account, so this browser&apos;s are shown.
        A change you make now applies in this browser only.
      </Callout>
    </div>
  )
}

/** The four columns, with their header row even for a tab of one row. */
function ProfileTable({ children }) {
  return (
    <div className="table-wrap settings-wrap">
      <table className="settings-table">
        <thead>
          <tr>
            <th scope="col" className="setting-col-name">Setting</th>
            <th scope="col">Description</th>
            <th scope="col" className="setting-col-value">Value</th>
            <th scope="col" className="setting-col-actions">Actions</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

/**
 * The signed-in person's own page: who they are signed in as, the token and key that call the API as
 * them, how the dashboard looks to them, whether an alert raises a desktop notification
 * (Notifications), where they are signed in (Sessions), their authenticators (MFA) and the apps
 * they let sign them in (Allowed Apps).
 * Reached from the account menu at the foot of the sidebar, not from the page list. Appearance is
 * the person's `user_settings` row (useUserSettings.js), so it follows them to any browser.
 *
 * `singleKeyShortcuts` is whether `?`, `/`, `[` and `]` act (shortcuts.js), on unless turned off.
 * `desktopNotifications` is whether the person asked for a desktop notification when an alert starts
 * firing, off unless they did; `onChangeDesktopNotifications` saves it.
 * `settingsSource` is that hook's `source`; 'browser' means the row could not be read or written.
 * `passwordBlocked` is why Change Password is unavailable (a machine identity), or null.
 * `userRole` is undefined while it is still being read, and null for an account with no role.
 * `displayName` is the person's own (undefined while read, null for none); `onSaveDisplayName`
 * saves it and rejects with the database's sentence.
 * `pictureUrl` is their own picture's blob URL, or null; `onSavePicture(blob)` and
 * `onRemovePicture()` change it and reject with the sentence to show.
 * `showToast` is App's; the display name's Save and the Sessions tab say through it what was done.
 * The tab is the path: `/profile/appearance`.
 */
export function ProfileTab({
  email, userRole, passwordBlocked = null, onChangePassword, displayName, onSaveDisplayName,
  pictureUrl = null, onSavePicture, onRemovePicture,
  theme, onChangeTheme, sidebarMode, onChangeSidebarMode,
  singleKeyShortcuts = true, onChangeSingleKeyShortcuts,
  desktopNotifications = false, onChangeDesktopNotifications, settingsSource = 'account', showToast,
}) {
  const [section, setSection, sectionHref] = useUrlTab('profile', PROFILE_SECTIONS.map(s => s.id), PROFILE_SECTIONS[0].id)

  // Appearance holds a choice until Save, as Settings does; null means the row shows what is saved.
  const [themeDraft, setThemeDraft] = useState(null)
  const [modeDraft, setModeDraft] = useState(null)
  const shownTheme = themeDraft ?? theme
  const mode = SIDEBAR_MODES.find(m => m.id === (modeDraft ?? sidebarMode)) || SIDEBAR_MODES[0]
  const themeDirty = themeDraft !== null && themeDraft !== theme
  const modeDirty = modeDraft !== null && modeDraft !== sidebarMode
  const [shortcutsDraft, setShortcutsDraft] = useState(null)
  const shownShortcuts = shortcutsDraft ?? singleKeyShortcuts
  const shortcutsDirty = shortcutsDraft !== null && shortcutsDraft !== singleKeyShortcuts
  // Notifications holds the switch until Save too. Saving it on asks the browser for permission, in
  // the click that is its gesture; a refusal leaves the choice on, for the person's other browsers.
  const { support, permission, ask } = useNotificationPermission()
  const [desktopDraft, setDesktopDraft] = useState(null)
  const [asking, setAsking] = useState(false)
  const shownDesktop = desktopDraft ?? desktopNotifications
  const desktopDirty = desktopDraft !== null && desktopDraft !== desktopNotifications
  // A browser that cannot raise one still lets the person turn an earlier choice off.
  const desktopBlocked = !support.ok && !shownDesktop
  const desktopCanAsk = support.ok && desktopNotifications && !desktopDirty && permission === 'default'
  const desktopWords = !support.ok ? UNAVAILABLE_WORDS[support.reason]
    : !shownDesktop ? null
    : desktopDirty ? (permission === 'default' ? SAVE_ASKS_WORDS : null)
    : permission === 'granted' ? ALLOWED_WORDS
    : permission === 'denied' ? REFUSED_WORDS
    : NOT_ASKED_WORDS
  const saveDesktop = async () => {
    const next = desktopDraft
    setAsking(true)
    // First, before any await: the prompt must start inside the click.
    if (next && permission === 'default') await ask()
    onChangeDesktopNotifications?.(next)
    setDesktopDraft(null)
    setAsking(false)
  }
  // Nobody changes their own address or role, an Administrator included: another one does it on People.
  const whoChangesThis = userRole === 'Administrator'
    ? 'Another Administrator can change this, on Access Control › People'
    : 'Only an Administrator can change this'

  return (
    <div className="page-layout page-fill">
      <div className="page-main">
        <div className="card card-fill">
          <CardHeading
            icon={<IconUser size={15} />}
            title="Profile"
            description="Your account, how the dashboard looks to you, and where you are signed in."
            note="Applies to you, on any browser."
          />

          <TabStrip
            ariaLabel="Profile"
            value={section}
            onChange={setSection}
            hrefFor={sectionHref}
            tabs={PROFILE_SECTIONS}
          />

          {section === 'account' && (
            <ProfileTable>
              <PictureRow pictureUrl={pictureUrl} displayName={displayName} onSave={onSavePicture}
                onRemove={onRemovePicture} isPerson={!!email} />
              <ProfileRow
                id="email"
                label="Email address"
                description="The address you sign in with."
                value={email || 'None: this identity signs in with a token'}
                actions={email ? <span className="setting-fixed">{whoChangesThis}</span> : undefined}
              />
              <DisplayNameRow displayName={displayName} onSave={onSaveDisplayName} isPerson={!!email} showToast={showToast} />
              <ProfileRow
                id="role"
                label="Role"
                description="What you may see and change across the site. A page your role cannot use is left out of the sidebar."
                value={userRole === undefined ? 'Loading…' : userRole ? userRole.replace(/_/g, ' ') : 'No role'}
                actions={<span className="setting-fixed">{whoChangesThis}</span>}
              />
              <ProfileRow
                id="password"
                label="Password"
                description={`Give your current password, then the new one twice. It needs at least ${MIN_PASSWORD_LENGTH} characters. Your other sessions are signed out.`}
                value={passwordBlocked ? 'None' : 'Never shown'}
                actions={(
                  <div className="setting-actions">
                    <ActionButton
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={onChangePassword}
                      disabled={!!passwordBlocked}
                      title={passwordBlocked || null}
                    >
                      <IconLock size={13} /> Change Password
                    </ActionButton>
                  </div>
                )}
              />
              <AccessTokenRow />
              <ProfileRow
                id="publishable-key"
                label="Publishable key"
                description={<>
                  Swagger UI&apos;s Authorize asks for it as <span className="mono">apiKeyAuth</span>, beside
                  your token. It is public by design: every browser that opens the dashboard is given it.
                </>}
                value={SUPABASE_GATEWAY_KEY}
                actions={<CopyAction label="Copy Key" read={async () => SUPABASE_GATEWAY_KEY} />}
              />
            </ProfileTable>
          )}

          {section === 'appearance' && (<>
            <SourceNotice settingsSource={settingsSource} />
            <ProfileTable>
              <ProfileRow
                id="theme"
                label="Theme"
                description="Dark or light colours. The Theme switch in the account menu changes the same setting."
                value={(
                  <select
                    id="profile-theme"
                    className="form-control"
                    value={shownTheme}
                    onChange={e => setThemeDraft(e.target.value)}
                  >
                    {THEME_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                )}
                actions={<SaveDiscard dirty={themeDirty}
                  onSave={() => { onChangeTheme?.(themeDraft); setThemeDraft(null) }}
                  onDiscard={() => setThemeDraft(null)} />}
              />
              <ProfileRow
                id="sidebar"
                label="Sidebar layout"
                description="How the sidebar shows the page names. The Sidebar layout switch in the account menu changes the same setting."
                value={(<>
                  <select
                    id="profile-sidebar"
                    className="form-control"
                    value={mode.id}
                    onChange={e => setModeDraft(e.target.value)}
                    aria-describedby="profile-sidebar-detail"
                  >
                    {SIDEBAR_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                  <div id="profile-sidebar-detail" className="setting-bounds profile-detail">{mode.description}</div>
                </>)}
                actions={<SaveDiscard dirty={modeDirty}
                  onSave={() => { onChangeSidebarMode?.(modeDraft); setModeDraft(null) }}
                  onDiscard={() => setModeDraft(null)} />}
              />
              <ProfileRow
                id="shortcuts"
                label="Single-key shortcuts"
                description={(<>
                  Keys that act on one press: <kbd className="shortcut-key">?</kbd> lists the shortcuts,{' '}
                  <kbd className="shortcut-key">/</kbd> goes to the page&apos;s search box, and{' '}
                  <kbd className="shortcut-key">[</kbd> and <kbd className="shortcut-key">]</kbd> change tab.
                  Speech input can type them by mistake, so they can be turned off. Ctrl K and the arrow keys stay.
                </>)}
                value={(
                  <div className="profile-switch">
                    {/* Named by the Setting cell's label; the word beside it is for the eye. */}
                    <input
                      id="profile-shortcuts"
                      type="checkbox"
                      role="switch"
                      checked={shownShortcuts}
                      onChange={e => setShortcutsDraft(e.target.checked)}
                    />
                    <span aria-hidden="true">{shownShortcuts ? 'On' : 'Off'}</span>
                  </div>
                )}
                actions={<SaveDiscard dirty={shortcutsDirty}
                  onSave={() => { onChangeSingleKeyShortcuts?.(shortcutsDraft); setShortcutsDraft(null) }}
                  onDiscard={() => setShortcutsDraft(null)} />}
              />
            </ProfileTable>
          </>)}

          {section === 'notifications' && (<>
            <SourceNotice settingsSource={settingsSource} />
            <ProfileTable>
              <ProfileRow
                id="desktop-notifications"
                label="Desktop notifications"
                description="Shows a notification on your desktop when an alert starts firing, so you see it from another window. It needs a dashboard tab open somewhere. Acknowledged and suppressed alerts raise nothing. Select a notification to open its device or gateway."
                value={(<>
                  <div className="profile-switch">
                    {/* Named by the Setting cell's label; the word beside it is for the eye. */}
                    <input
                      id="profile-desktop-notifications"
                      type="checkbox"
                      role="switch"
                      checked={shownDesktop}
                      disabled={desktopBlocked || asking}
                      onChange={e => setDesktopDraft(e.target.checked)}
                      aria-describedby={desktopWords ? 'profile-desktop-detail' : undefined}
                    />
                    <span aria-hidden="true">{shownDesktop ? 'On' : 'Off'}</span>
                  </div>
                  {desktopWords && (
                    <div id="profile-desktop-detail" className="setting-bounds profile-detail" role="status">{desktopWords}</div>
                  )}
                </>)}
                actions={(<>
                  <SaveDiscard dirty={desktopDirty} disabled={asking}
                    onSave={saveDesktop}
                    onDiscard={() => setDesktopDraft(null)} />
                  {desktopCanAsk && (
                    <div className="setting-actions">
                      <button type="button" className="btn btn-ghost btn-sm" disabled={asking} onClick={ask}>
                        Allow Notifications
                      </button>
                    </div>
                  )}
                </>)}
              />
            </ProfileTable>
          </>)}

          {/* One subject per tab, each with its own heading, so its table has the card's height. */}
          {section === 'sessions' && <SessionsSection isPerson={!!email} showToast={showToast} />}
          {section === 'mfa' && <SecondFactorSection isPerson={!!email} showToast={showToast} />}
          {section === 'allowed-apps' && <AllowedAppsSection isPerson={!!email} showToast={showToast} />}
        </div>
      </div>
    </div>
  )
}
