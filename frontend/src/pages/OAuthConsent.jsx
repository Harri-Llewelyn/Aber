import React, { useEffect, useState } from 'react'
import { supabase, SUPABASE_URL } from '../lib/supabaseClient'
import { api } from '../api'
import { SecondFactorChallenge } from '../components/auth/SecondFactorChallenge'
import { ActionButton } from '../components/common/ActionButton'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { MFA_TAB_URL } from '../hooks/useToast'
import { appReadDetail, appReadLabel } from '../utils/apps'
import { isMfaRequired, secondFactorDue } from '../utils/secondFactor'
import { signOutOfThisBrowser } from '../utils/signOut'

/**
 * OAuth consent screen for Supabase Auth's OIDC server. GoTrue implements the OAuth 2.1
 * authorization server but ships no consent UI: on /oauth/authorize it creates a pending row in
 * auth.oauth_authorizations and redirects to GOTRUE_SITE_URL +
 * GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH with ?authorization_id=..., and this page POSTs the
 * decision back. Approving requires the user's Supabase access token, so arriving without a session
 * shows a prompt to sign in first; this is not an identity provider login screen. A session that
 * still owes its MFA code gives it here first, as the dashboard asks for it. Beside the app's name
 * it says what the app will read as the person: its grant, in words, from Aber's own record
 * (`app_reads_for_consent()`, 0381), since the sign-in service carries no grant in the scope.
 */
const API_BASE = `${SUPABASE_URL}/auth/v1`

export function OAuthConsent() {
  const [state, setState] = useState({ status: 'loading' })
  const [submitting, setSubmitting] = useState(false)
  // Bumped once a code is accepted, so the request is read again with the aal2 session.
  const [attempt, setAttempt] = useState(0)
  useDocumentTitle('Authorize')

  const authorizationId = new URLSearchParams(window.location.search).get('authorization_id')

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      if (!authorizationId) {
        setState({ status: 'error', message: 'No authorization_id in the URL.' })
        return
      }

      const { data: { session } } = await supabase.auth.getSession()
      if (cancelled) return
      if (!session) {
        setState({ status: 'unauthenticated' })
        return
      }

      // An answer that cannot be read asks nothing, as the dashboard does.
      const level = await api.assuranceLevel().catch(() => null)
      if (cancelled) return
      if (secondFactorDue(level)) {
        setState({ status: 'second-factor' })
        return
      }

      try {
        const res = await fetch(`${API_BASE}/oauth/authorizations/${authorizationId}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        })
        const body = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setState({ status: 'error', message: body?.msg || `Request failed (${res.status})` })
          return
        }

        // Previously granted consent is remembered in auth.oauth_consents. When GoTrue finds a
        // matching grant it answers this GET with the finished redirect (code + state) instead of
        // the authorization's details, and following it is the whole of the flow.
        if (body.redirect_url) {
          window.location.replace(body.redirect_url)
          return
        }

        // What the app's grant lets it read as this person, read before the page shows, so the
        // person decides knowing it. Aber's own apps and an app with none read nothing.
        let reads = []
        let readsError = null
        if (body.client?.id) {
          try {
            reads = await api.appReadsForConsent(body.client.id)
          } catch (err) {
            readsError = err.message
          }
        }
        if (cancelled) return
        setState({ status: 'ready', details: body, token: session.access_token, reads, readsError })
      } catch (err) {
        if (!cancelled) setState({ status: 'error', message: err.message })
      }
    }

    load()
    return () => { cancelled = true }
  }, [authorizationId, attempt])

  const decide = async (action) => {
    setSubmitting(true)
    try {
      const res = await fetch(`${API_BASE}/oauth/authorizations/${authorizationId}/consent`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${state.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action }),
      })
      const body = await res.json()
      if (!res.ok) {
        setState(s => ({ ...s, status: 'error', message: body?.msg || `Request failed (${res.status})` }))
        setSubmitting(false)
        return
      }
      // GoTrue returns the redirect back to the OAuth client, carrying the authorization code or
      // the denial. Navigating there completes the flow.
      if (body.redirect_url) {
        window.location.replace(body.redirect_url)
      } else {
        setState(s => ({ ...s, status: 'error', message: 'No redirect_url returned.' }))
        setSubmitting(false)
      }
    } catch (err) {
      setState(s => ({ ...s, status: 'error', message: err.message }))
      setSubmitting(false)
    }
  }

  const shell = (children) => (
    <div className="auth-shell" style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}>
      <div className="card" style={{ maxWidth: 460, width: '100%', padding: 28 }}>{children}</div>
    </div>
  )

  if (state.status === 'loading') return shell(<p>Loading authorization request…</p>)

  if (state.status === 'second-factor') {
    return shell(
      <>
        <h2 style={{ marginTop: 0 }}>Enter your code</h2>
        <p>
          Your account uses MFA. Give the code your authenticator app shows before the
          application you were connecting signs you in.
        </p>
        <SecondFactorChallenge
          onVerified={() => { setState({ status: 'loading' }); setAttempt(n => n + 1) }}
          onSignOut={async () => {
            await signOutOfThisBrowser()
            setState({ status: 'unauthenticated' })
          }}
        />
      </>
    )
  }

  if (state.status === 'unauthenticated') {
    return shell(
      <>
        <h2 style={{ marginTop: 0 }}>Sign in required</h2>
        <p>
          Sign in to the Aber dashboard first, then retry the application you were
          connecting.
        </p>
        <a className="btn btn-primary" href="/">Go to sign in</a>
      </>
    )
  }

  if (state.status === 'error') {
    // The gateway's consent step refuses a manager or an Administrator who has given no code
    // while Settings requires MFA; its msg says so, and the way on is Profile › MFA.
    if (isMfaRequired(state.message)) {
      return shell(
        <>
          <h2 style={{ marginTop: 0 }}>MFA is required</h2>
          <p>{state.message}</p>
          <p>
            <a className="auth-link" href={MFA_TAB_URL}>Open Profile › MFA</a>
          </p>
          <p style={{ fontSize: 13, opacity: 0.75 }}>
            Once you have added one, start the sign-in again from the application.
          </p>
        </>
      )
    }
    return shell(
      <>
        <h2 style={{ marginTop: 0 }}>Authorization failed</h2>
        <p className="mono" style={{ color: 'var(--danger)' }}>{state.message}</p>
        <p style={{ fontSize: 13, opacity: 0.75 }}>
          Authorization requests expire a few minutes after they are created. Start the sign-in
          again from the application.
        </p>
      </>
    )
  }

  const { client, user, scope } = state.details || {}
  const reads = state.reads || []
  const yours = reads.filter(r => r.held)
  const notYours = reads.filter(r => !r.held)

  return shell(
    <>
      <h2 style={{ marginTop: 0 }}>Authorize {client?.name || 'application'}</h2>
      <p>
        <strong>{client?.name || 'An application'}</strong> is requesting access to your
        Aber identity as <strong>{user?.email}</strong>.
      </p>
      <p style={{ fontSize: 13, opacity: 0.8 }}>
        Requested scope: <span className="mono">{scope || 'openid'}</span>
      </p>
      <section aria-label={`What ${client?.name || 'the application'} may read`}>
        {state.readsError ? (
          <p style={{ fontSize: 13 }}>What it may read in Aber could not be read: {state.readsError}</p>
        ) : yours.length === 0 ? (
          <p style={{ fontSize: 13 }}>It learns who you are, and reads nothing else in Aber.</p>
        ) : (
          <>
            <p style={{ fontSize: 13, marginBottom: 6 }}>
              It may also read, as you, and change nothing:
            </p>
            <ul style={{ fontSize: 13, marginTop: 0, paddingLeft: 20 }}>
              {yours.map(r => (
                <li key={r.permission}>
                  <strong>{appReadLabel(r.permission)}</strong>
                  {appReadDetail(r.permission) && <>: {appReadDetail(r.permission)}</>}
                </li>
              ))}
            </ul>
          </>
        )}
        {!state.readsError && notYours.length > 0 && (
          <p style={{ fontSize: 13, opacity: 0.8 }}>
            Its grant names {notYours.map(r => appReadLabel(r.permission)).join(' and ')} too, which
            your role does not read, so it does not read {notYours.length === 1 ? 'it' : 'them'} as you.
          </p>
        )}
      </section>
      <div style={{ display: 'flex', gap: 10, marginTop: 22 }}>
        <ActionButton className="btn btn-primary" pending={submitting} pendingLabel="Working…" onClick={() => decide('approve')}>
          Approve
        </ActionButton>
        <button className="btn btn-ghost" disabled={submitting} onClick={() => decide('deny')}>
          Deny
        </button>
      </div>
    </>
  )
}
