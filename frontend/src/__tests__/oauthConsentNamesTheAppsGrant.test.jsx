/**
 * The OAuth consent page says, beside the app's name, what the app will read as the person: the
 * reads its grant names that their own role reads too, in words (`app_reads_for_consent()`, 0381),
 * and a read the grant names that their role does not, which the app does not read as them. An app
 * with no grant learns who they are and reads nothing else, and the sign-in service's own answer
 * carries no grant, so a request with no client id reads none.
 */
import React from 'react'
import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OAuthConsent } from '../pages/OAuthConsent'
import { supabase } from '../lib/supabaseClient'
import { APP_READS } from '../utils/apps'

vi.mock('../lib/supabaseClient', () => ({
  SUPABASE_URL: 'https://api.site.test',
  SUPABASE_GATEWAY_KEY: 'sb_publishable_test',
  supabase: {
    auth: {
      getSession: vi.fn(),
      signOut: vi.fn(),
      mfa: { getAuthenticatorAssuranceLevel: vi.fn(), listFactors: vi.fn(), challengeAndVerify: vi.fn() },
    },
    rpc: vi.fn(),
  },
}))

vi.mock('../utils/studioSignOut', () => ({
  signOutOfStudio: vi.fn(() => Promise.resolve(true)),
  signOutOfForge: vi.fn(() => Promise.resolve(true))
}))

const VIEWER = 'a0d17070-0000-4000-8000-0000000381e1'
const details = (client) => ({ client, user: { email: 'auditor@site.test' }, scope: 'openid email' })
const level = { data: { currentLevel: 'aal1', nextLevel: 'aal1', currentAuthenticationMethods: [{ method: 'password' }] }, error: null }

let fetchSpy
let reads

beforeEach(() => {
  vi.clearAllMocks()
  window.history.pushState({}, '', '/oauth/consent?authorization_id=auth-381')
  supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'person-token', user: { id: 'u1' } } } })
  supabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue(level)
  reads = { data: [], error: null }
  supabase.rpc.mockImplementation((name) => (name === 'app_reads_for_consent'
    ? Promise.resolve(reads)
    : { abortSignal: vi.fn().mockResolvedValue({ data: 0, error: null }) }))
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
    JSON.stringify(details({ id: VIEWER, name: 'Line AAS Viewer' })),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  ))
})

afterEach(() => {
  fetchSpy.mockRestore()
  window.history.pushState({}, '', '/')
})

const section = async () => within(await screen.findByRole('region', { name: 'What Line AAS Viewer may read' }))

describe("the consent page names the app's grant", () => {
  it('lists each read the person\'s role holds, in words, and asks for it once', async () => {
    reads = { data: [{ permission: 'telemetry:read', held: true }, { permission: 'audit_trail:read', held: true }], error: null }
    render(<OAuthConsent />)
    const grant = await section()
    expect(grant.getByText('It may also read, as you, and change nothing:')).toBeInTheDocument()
    for (const read of APP_READS) {
      expect(grant.getByText(read.label)).toBeInTheDocument()
      expect(grant.getByText(new RegExp(read.detail.slice(0, 30).replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')))).toBeInTheDocument()
    }
    expect(supabase.rpc).toHaveBeenCalledWith('app_reads_for_consent', { p_client_id: VIEWER })
    expect(screen.getByRole('heading', { name: 'Authorize Line AAS Viewer' })).toBeInTheDocument()
  })

  it("says what the grant names that the person's role does not read, and that the app does not read it", async () => {
    reads = { data: [{ permission: 'telemetry:read', held: false }, { permission: 'audit_trail:read', held: true }], error: null }
    render(<OAuthConsent />)
    const grant = await section()
    expect(grant.getByText('Read Audit Trail')).toBeInTheDocument()
    expect(grant.getByText(/Its grant names Read AAS too, which\s+your role does not read, so it does not read it as you\./)).toBeInTheDocument()
  })

  it('says an app with no grant reads nothing else', async () => {
    render(<OAuthConsent />)
    expect((await section()).getByText('It learns who you are, and reads nothing else in Aber.')).toBeInTheDocument()
  })

  it('says when the grant could not be read, and still offers the choice', async () => {
    reads = { data: null, error: { message: 'insufficient privileges to read what an app may read' } }
    render(<OAuthConsent />)
    expect((await section()).getByText(/could not be read: insufficient privileges/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
  })

  it('reads no grant for a request that names no client id', async () => {
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify(details({ name: 'Aber Grafana' })),
      { status: 200, headers: { 'Content-Type': 'application/json' } }))
    render(<OAuthConsent />)
    expect(await screen.findByRole('heading', { name: 'Authorize Aber Grafana' })).toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalledWith('app_reads_for_consent', expect.anything())
  })
})
