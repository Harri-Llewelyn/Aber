import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import { ActionButton } from '../common/ActionButton'
import { useAlertActs } from '../common/AlertActs'
import { Badge } from '../common/Badge'
import { ContextPanel } from '../common/ContextPanel'
import { IconArchive, IconBot, IconCopy, IconHistory, IconLock, IconPencil, IconRefreshCw, IconShieldAlert } from '../common/Icons'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { ConfirmModal } from '../modals/ConfirmModal'
import { useLocalSortableRows } from '../../hooks/useTableSort'
import { useUrlState } from '../../hooks/useUrlState'
import { changesByUrl, identityUrl } from '../../routes'
import { copyText } from '../../utils/copyText'
import { NO_VALUE, formatDate, formatDateTime, formatRelative } from '../../utils/format'
import { REVOCATION_REACHES, SIGNATURE_ONLY } from '../../utils/revocationScope'
import { isMintableFromPage, lastUseIsRecorded, permissionReach, tokenStatusDetail } from '../../utils/serviceIdentities'
import { worstFirst } from '../../utils/alertSubjects'
import { severityRank } from '../../utils/tableSort'

const LAST_USED_HELP = 'When a client last presented this token to the i3X server, to the hour. '
  + 'Calls straight to the REST API are not recorded, so Never does not prove a token is unused.'

const NOT_RECORDED_HINT = 'This identity’s service calls the REST API directly, never through the '
  + 'i3X server, so its use is not recorded.'

const STATE_HELP = 'An active token has Revoke. Revoked and expired ones are kept, so a revocation can be checked.'

/**
 * What a token's Last Used cell says: how long ago, with the hour in its tooltip. Never sorts as the
 * oldest use, so ascending brings the tokens nobody presents to the top. Not recorded and a last use
 * that could not be read are empty, and sort last either way.
 */
function lastUse(t, now) {
  if (t.lastUsedAt) return { text: formatRelative(t.lastUsedAt, now), when: formatDateTime(t.lastUsedAt), sortKey: t.lastUsedAt }
  if (t.lastUsedAt === undefined) return { text: NO_VALUE, sortKey: null, hint: 'Last use could not be read.' }
  if (!lastUseIsRecorded(t.principal_id)) return { text: 'Not recorded', sortKey: null, hint: NOT_RECORDED_HINT }
  return { text: 'Never', sortKey: 0 }
}

/** A withdrawal in a sentence: when, why if one was given, and what it does. */
export const withdrawnNote = (revocation) => `Withdrawn ${formatDateTime(revocation.revoked_at)}`
  + (revocation.reason ? ` — ${revocation.reason}` : '')
  + '. Every token naming this identity is refused by the API, including any issued afterwards.'

/** A word with its tooltip, focusable so a keyboard reaches the sentence too. */
const Hinted = ({ text, hint }) => <Tooltip text={hint}><span className="column-hint" tabIndex={0}>{text}</span></Tooltip>

/**
 * What a machine identity holds, as a one-line TagList on its row draws it: a withdrawal first, then
 * a badge per permission and that it cannot sign in, as the drawer's IdentityHolds lists them.
 */
export function identityHoldsTags(principal, revocation = null) {
  const badge = (key, label, tone, title) => ({ key, label, chip: <Badge size="sm" tone={tone} title={title}>{label}</Badge> })
  return [
    revocation && { ...badge('withdrawn', 'WITHDRAWN', 'danger', withdrawnNote(revocation)), priority: true },
    ...(principal.permissions || []).map(perm => badge(perm, perm)),
    principal.can_sign_in === false && badge('cannot-sign-in', 'CANNOT SIGN IN', 'success'),
  ].filter(Boolean)
}

/**
 * What a machine identity holds, as its drawer shows it: a badge per permission, and that it cannot
 * sign in, which `list_service_principals()` states rather than the page inferring it.
 */
export function IdentityHolds({ principal, children = null }) {
  return (
    <div className="identity-holds">
      {(principal.permissions || []).map(perm => <Badge key={perm} size="sm">{perm}</Badge>)}
      {principal.can_sign_in === false && <Badge size="sm" tone="success">CANNOT SIGN IN</Badge>}
      {children}
    </div>
  )
}

/**
 * One identity's tokens, `rows`, newest expiry first, sortable while the drawer shows it. An active
 * token has Revoke; a revoked or expired one says so, and only those are labelled. `now` is the clock
 * the status was computed at, so the list and the row agree on what has expired.
 */
function IdentityTokens({ rows: listed, now, justRevoked, onRevoke }) {
  const newestFirst = useMemo(() => [...listed].sort((a, b) => b.expiresAtMs - a.expiresAtMs), [listed])
  // Expired is checked before revoked: the signature check refuses an expired token everywhere,
  // including the services a revocation never reaches.
  const stateOf = useCallback((t) => {
    if (t.expiresAtMs <= now) return { label: 'EXPIRED', tone: 'neutral' }
    if (t.revoked || justRevoked.has(t.jti)) return { label: 'REVOKED', tone: 'danger' }
    return { label: null, tone: 'success' }
  }, [now, justRevoked])
  const sortColumns = useMemo(() => ({
    issued: { type: 'time', value: t => t.issued_at },
    expires: { type: 'time', value: t => t.expiresAtMs },
    lastUsed: { type: 'time', value: t => lastUse(t, now).sortKey },
    state: { type: 'rank', value: t => severityRank(stateOf(t).tone) }
  }), [stateOf, now])
  const [rows, sort] = useLocalSortableRows(newestFirst, sortColumns)

  return (
    <div className="table-wrap table-bleed identity-tokens-table">
      <table>
        <thead>
          <tr>
            <SortHeader sort={sort} column="issued">Issued</SortHeader>
            <SortHeader sort={sort} column="expires">Expires</SortHeader>
            <SortHeader sort={sort} column="lastUsed" help={LAST_USED_HELP} helpLabel="What Last Used means">Last Used</SortHeader>
            <SortHeader sort={sort} column="state" title={STATE_HELP} className="row-actions">State</SortHeader>
          </tr>
        </thead>
        <tbody>
          {rows.map(t => {
            const state = stateOf(t)
            const used = lastUse(t, now)
            const issued = t.issued_at ? formatDate(t.issued_at) : NO_VALUE
            return (
              <tr key={t.jti || `${t.issued_at}-${t.expiresAtMs}`} data-jti={t.jti || undefined}>
                <td className="cell-meta">{issued}</td>
                <td className="cell-meta">{formatDate(t.expiresAtMs)}</td>
                <td className="cell-meta">
                  {used.hint ? <Hinted text={used.text} hint={used.hint} />
                    : used.when ? <Hinted text={used.text} hint={used.when} />
                      : used.text}
                </td>
                <td className="row-actions">
                  {state.label ? <div className="badge-line"><Badge size="sm" tone={state.tone}>{state.label}</Badge></div>
                    // revoke_service_token() takes a jti, so a row recorded without one cannot be revoked.
                    : !t.jti ? <Hinted text={NO_VALUE} hint="Recorded with no token ID, so it cannot be revoked here." />
                      : (
                        <ActionButton
                          className="btn btn-sm btn-danger btn-danger-reveal"
                          onClick={() => onRevoke(t)}
                          aria-label={`Revoke the token that expires ${formatDate(t.expiresAtMs)}`}
                          title="Revoke this token. The API refuses it from the next request onward; this cannot be undone."
                        >
                          Revoke
                        </ActionButton>
                      )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/**
 * A machine identity's drawer on Access Control › Machine identities: what it is, its tokens, and
 * every action for it. `identity` is the `list_service_principals()` row, or null while closed;
 * `meta` is describePrincipal()'s, `status` tokenStatus()'s at `now`, and `revocation` its
 * withdrawal, or null. Every alert firing on its tokens is at the top, read from the alert counter's
 * live list (AlertActs' context), each with Acknowledge or Withdraw.
 *
 * The tokens list leaves the expired off until Show expired is on (`?expired=1`), drawn as the tab's
 * Show withdrawn is, in the section's grid; the sentence above it is about every token.
 *
 * Revoke asks first, over the page, naming the token, and stays open with a refusal. The row's
 * state changes at once, and `onChanged` reads the page again. `onIssue`, `onWithdraw`,
 * `onReinstate` and `onDescribe` open the page's dialogs. `canReadTrail` offers View in Audit Trail,
 * the changes the identity made. The three keys `npm run keys:rotate` renews offer only their
 * rotation command: a token minted for one would be a second credential nothing reads. Only an
 * identity created from the page can be renamed.
 */
export function MachineIdentityDrawer({
  identity, meta, status, revocation, now, onClose, onIssue, onWithdraw, onReinstate, onDescribe, onChanged, showToast,
  canReadTrail = false,
}) {
  const principalId = identity?.principal_id || null
  // Every alert firing on its tokens, from the counter's live list, worst first.
  const live = useAlertActs()?.alerts
  const alerts = useMemo(() => worstFirst((live || []).filter(a => a.entity_type === 'service_identity' && a.entity_id === principalId)), [live, principalId])
  // The jtis revoked from this drawer since it opened on this identity, so a row changes at once.
  const [justRevoked, setJustRevoked] = useState(() => new Set())
  // The token whose Revoke dialog is open.
  const [confirming, setConfirming] = useState(null)
  useEffect(() => { setJustRevoked(new Set()); setConfirming(null) }, [principalId])

  const name = meta?.name || ''
  const revoke = useCallback(async (t) => {
    await api.revokeServiceToken(t.jti)
    setJustRevoked(prev => new Set(prev).add(t.jti))
    setConfirming(null)
    showToast?.(`A token for ${name} revoked — the API will refuse it from now on`, 'success', { to: identityUrl(name) })
    onChanged?.()
  }, [name, showToast, onChanged])

  // Expired tokens are left off the list until Show expired is on, kept in the address as the tab's
  // Show withdrawn is. The section's sentence is still about every token.
  const [showExpired, setShowExpired] = useUrlState('expired', false)
  const allTokens = status?.rows || []
  const expiredCount = allTokens.filter(t => t.expiresAtMs <= now).length
  const shownTokens = showExpired ? allTokens : allTokens.filter(t => t.expiresAtMs > now)

  const mintable = isMintableFromPage(meta)
  const command = identity && meta ? meta.mintCommand.replace('{id}', identity.principal_id) : ''
  const commandLabel = mintable ? 'mint command' : 'rotate command'
  const copyCommand = async () => {
    if (await copyText(command)) showToast?.(`Copied ${commandLabel} to clipboard`, 'success')
    else showToast?.(`Could not copy ${commandLabel} — select and copy it manually`, 'error')
  }

  return (
    <>
      <ContextPanel
        open={!!identity}
        onClose={onClose}
        subject="machine identity"
        onCopy={showToast}
        title={name}
        icon={<IconBot size={16} />}
        subtitle={revocation && <Badge size="sm" tone="danger" title={withdrawnNote(revocation)}>WITHDRAWN</Badge>}
        alerts={alerts}
        recordId={identity && { label: 'Principal ID', value: identity.principal_id, help: 'The subject a token for this identity must name.' }}
        fields={identity ? [
          { label: 'Purpose', value: meta.purpose, full: true },
          {
            label: 'Holds',
            value: (identity.permissions || []).length > 0 || identity.can_sign_in === false
              ? <IdentityHolds principal={identity} /> : 'No permission',
            full: true,
          },
          { label: 'Reaches', value: permissionReach(identity.permissions), full: true },
          revocation && {
            label: 'Withdrawn',
            value: (
              <>
                {formatDateTime(revocation.revoked_at)}
                {revocation.reason && <div className="cell-meta">{revocation.reason}</div>}
              </>
            ),
            full: true,
            help: 'Every token naming it is refused by the API, including any issued afterwards. Reinstate lets it hold tokens again; its earlier tokens stay revoked.',
          },
        ].filter(Boolean) : []}
        beforeActions={identity && (
          <section aria-label={`${name}'s tokens`}>
            <div className="context-panel-section-label">Tokens</div>
            <p className="identity-tokens-detail">{tokenStatusDetail(status, now)}</p>
            {allTokens.length > 0 && shownTokens.length === 0 && (
              <div className="context-field-empty">No token is active or revoked.</div>
            )}
            {expiredCount > 0 && (
              <div className="context-buttons identity-tokens-toggle">
                <Tooltip text="Expired tokens are left off the list. The signature check refuses them everywhere, so there is nothing to revoke.">
                  <button
                    type="button"
                    className={`btn btn-sm ${showExpired ? 'btn-primary' : 'btn-ghost'} context-action`}
                    onClick={() => setShowExpired(v => !v)}
                    aria-pressed={showExpired}
                  >
                    <IconArchive size={13} /> Show expired ({expiredCount})
                  </button>
                </Tooltip>
              </div>
            )}
            {shownTokens.length > 0 && (
              <IdentityTokens key={principalId} rows={shownTokens} now={now} justRevoked={justRevoked} onRevoke={setConfirming} />
            )}
          </section>
        )}
        actions={identity ? [
          mintable && (revocation ? {
            label: 'Reinstate', icon: <IconRefreshCw size={13} />,
            onClick: onReinstate,
            title: 'Let it hold tokens again. A withdrawn identity cannot be issued one; its earlier tokens stay revoked.',
          } : {
            label: 'Issue Token', icon: <IconLock size={13} />,
            onClick: onIssue,
            title: 'Sign a token and show it once. It is recorded in the Audit Trail first, and can be revoked later. Another token adds a credential; it replaces none.',
          }),
          {
            label: 'Copy Command', icon: <IconCopy size={13} />,
            onClick: copyCommand,
            // The rotation command's tooltip says where the key is, because rotating it, not minting,
            // changes what the process presents.
            title: mintable
              ? 'The break-glass path: it works when nobody can sign in to this page.'
              : `The key is ${meta.secretKey || 'a key'} in the release Secret, read by ${meta.readBy || `the ${meta.deployment || 'worker'} Deployment at start`}. Rotating it, not minting a token, changes what the process presents.`,
          },
          identity.name && {
            label: 'Edit Details', icon: <IconPencil size={13} />,
            onClick: onDescribe,
            title: `Rename ${name} or change its purpose. What it holds stays as it is.`,
          },
          // Withheld from a reader who may not open the Audit Trail, as every drawer's View in Audit Trail is.
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: changesByUrl(identity.principal_id),
            title: 'Open the Audit Trail filtered to the changes it made',
          },
          // Offered wherever minting is.
          mintable && !revocation && {
            label: 'Withdraw', icon: <IconShieldAlert size={13} />,
            onClick: onWithdraw,
            danger: true,
            title: 'Refuse every token naming this identity, including any issued later, unlike revoking tokens one at a time.',
          },
        ].filter(Boolean) : []}
      />

      {/* Over the page, so Escape closes it before the drawer. */}
      {confirming && (
        <ConfirmModal
          title="Revoke Token"
          subject={name}
          icon={<IconShieldAlert size={18} />}
          message={<>
            Revoke the token <span className="mono">{confirming.jti}</span>
            {confirming.issued_at ? `, issued ${formatDate(confirming.issued_at)},` : ''} for
            “{name}”? {REVOCATION_REACHES[0].toUpperCase() + REVOCATION_REACHES.slice(1)} refuse
            it from its next request. {SIGNATURE_ONLY} accept it until it expires on {formatDate(confirming.expiresAtMs)}.
            This cannot be undone.
          </>}
          confirmLabel="Revoke Token"
          pendingLabel="Revoking…"
          onConfirm={() => revoke(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  )
}
