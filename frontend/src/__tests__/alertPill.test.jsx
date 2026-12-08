import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { AlertPill } from '../components/common/AlertPill'
import { POLL_INTERVAL_MS, RECONCILE_MS } from '../hooks/usePlatformAlerts'
import { getByTooltip, queryByTooltip, tooltipOf } from '../test/tooltips'

/**
 * The top bar's alert counter. What is pinned: it is permanent, including when healthy, because an
 * element absent when healthy is indistinguishable from one that is broken; a critical alert is not
 * averaged away by warnings; the count is spelled out rather than carried by colour; the healthy
 * state does not pulse and the firing states do; and its footer links to History's Alerts tab,
 * the record of what has fired and cleared.
 */

const alert = (over = {}) => ({
  id: 'a1',
  fingerprint: 'fp-thermal-mill01',
  sparkplug_id: 'dev220000000000400080000',
  alert_name: 'Thermal Excursion',
  severity: 'critical',
  summary: 'Sim_CNC_Mill_01 is above its configured thermal limit of 90.0 degC',
  starts_at: '2026-08-17T09:00:00Z',
  ...over
})

// Matched on the trailing "firing alert(s)", the pill's aria-label in all three states, which is
// not a substring of "Close alert list" or a row's "Show <id> on the Devices page".
const pill = () => screen.getByRole('button', { name: /firing alerts?$/i })

describe('AlertPill', () => {
  describe('the healthy state', () => {
    /**
     * Still renders when nothing is firing: a wall display with no alert control could mean nothing
     * is wrong or that Grafana has been down since Tuesday.
     */
    it('still renders when nothing is firing, so silence is distinguishable from absence', () => {
      render(<AlertPill alerts={[]} />)
      const button = screen.getByRole('button', { name: /no firing alerts/i })
      expect(button).toBeInTheDocument()
      // The glyph carries it. There is exactly one <svg> in the resting control.
      expect(button.querySelector('svg')).toBeTruthy()
    })

    /** No zero and no word: the healthy glyph already means zero. */
    it('prints no digit and no label when the count is zero', () => {
      render(<AlertPill alerts={[]} />)
      const button = screen.getByRole('button', { name: /no firing alerts/i })
      expect(button).toHaveTextContent('')
      expect(screen.queryByText('0')).toBeNull()
      expect(screen.queryByText(/^Alerts?$/)).toBeNull()
    })

    it('takes the quiet treatment, not the firing one', () => {
      render(<AlertPill alerts={[]} />)
      expect(pill()).toHaveClass('alert-pill-healthy')
      expect(pill()).not.toHaveClass('alert-pill-warning')
      expect(pill()).not.toHaveClass('alert-pill-critical')
    })

    it('defaults to healthy rather than throwing when handed nothing', () => {
      render(<AlertPill />)
      expect(screen.getByRole('button', { name: /no firing alerts/i })).toBeInTheDocument()
    })

    it('answers the panel with a state rather than an empty list', () => {
      render(<AlertPill alerts={[]} />)
      fireEvent.click(pill())
      expect(screen.getByText('No active alerts')).toBeInTheDocument()
      // Not an empty <ul>: this is the view an operator sees ninety-nine times in a hundred, and it
      // has to read as a finished answer rather than as a container that failed to fill.
      expect(document.querySelector('.alert-pill-empty')).toBeTruthy()
      expect(document.querySelector('.alert-pill-list')).toBeNull()
    })
  })

  describe('the firing states', () => {
    /**
     * The digit comes back exactly when it carries information: one thing wrong and twelve things
     * wrong are different situations, and no hue distinguishes them.
     */
    it('shows the count once there is one, since colour cannot say how many', () => {
      render(<AlertPill alerts={[alert(), alert({ id: 'a2', fingerprint: 'fp-2' })]} />)
      expect(screen.getByText('2')).toBeInTheDocument()
      // The word is gone in every state, not only the healthy one.
      expect(screen.queryByText(/^Alerts?$/)).toBeNull()
    })

    it('still singularises for a screen reader, which has no glyph to read', () => {
      // The visible control lost its word; the accessible name did not, and must not. "1" alone is
      // not a sentence, and this string is the whole of what the button announces.
      render(<AlertPill alerts={[alert()]} />)
      expect(screen.getByText('1')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /^1 firing alert$/ })).toBeInTheDocument()
    })

    it('takes the critical treatment when any alert is critical', () => {
      // A site with one critical and four warnings is a site with a critical on it. Averaging the
      // severities would be a summary nobody asked for.
      render(<AlertPill alerts={[alert({ severity: 'warning' }), alert({ id: 'a2', fingerprint: 'fp-2' })]} />)
      expect(pill()).toHaveClass('alert-pill-critical')
    })

    it('stays on the warning treatment when nothing is critical', () => {
      render(<AlertPill alerts={[alert({ severity: 'warning' })]} />)
      expect(pill()).toHaveClass('alert-pill-warning')
    })

    it('counts criticals in the hover text so the number is explained', () => {
      render(<AlertPill alerts={[alert(), alert({ id: 'a2', fingerprint: 'fp-2', severity: 'warning' })]} />)
      expect(pill()).toHaveAccessibleDescription(expect.stringContaining('1 critical'))
    })

    it('draws a different SHAPE per state, so severity does not rest on hue at 13px', () => {
      // Three states, three glyphs: shield / triangle / circle. Colour is the redundant channel
      // here, not the primary one -- this renders at 13px in a header on a shopfloor display.
      const paths = (c) => [...c.querySelectorAll('svg')].map(s => s.innerHTML).join('')
      const healthy = render(<AlertPill alerts={[]} />)
      const warning = render(<AlertPill alerts={[alert({ severity: 'warning' })]} />)
      const critical = render(<AlertPill alerts={[alert()]} />)

      const shapes = [paths(healthy.container), paths(warning.container), paths(critical.container)]
      expect(new Set(shapes).size).toBe(3)
      // The critical glyph is the circle; the warning glyph is not.
      expect(shapes[2]).toContain('circle')
      expect(shapes[1]).not.toContain('circle')
    })
  })

  describe('the list behind it', () => {
    it('is collapsed until asked, then lists each alert with its summary and id', () => {
      render(<AlertPill alerts={[alert()]} />)
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()

      fireEvent.click(pill())

      expect(screen.getByRole('dialog', { name: /Firing alerts/i })).toBeInTheDocument()
      expect(screen.getByText('Thermal Excursion')).toBeInTheDocument()
      // Grafana's own templated annotation, shown verbatim -- it already names the device and the
      // values that tripped the rule, so re-assembling it here would be a second version to keep in step.
      expect(screen.getByText(/above its configured thermal limit of 90.0 degC/)).toBeInTheDocument()
      expect(screen.getByText('dev220000000000400080000')).toBeInTheDocument()
    })

    it('names no evaluator, since more than one thing raises alerts, and says what is counted', () => {
      render(<AlertPill alerts={[alert()]} />)
      fireEvent.click(pill())
      const foot = document.querySelector('.alert-pill-foot')
      expect(foot).toHaveTextContent(/An acknowledged alert stays listed and is not counted until it resolves/)
      expect(foot.textContent).not.toMatch(/Evaluated by|silences/i)
      expect(tooltipOf(pill())).not.toMatch(/Grafana/)
    })

    /**
     * The feed mode lives in this footer, beside the count whose freshness it describes. The
     * figures must be usePlatformAlerts' own intervals, not a literal that can drift from them.
     */
    it.each([
      [true, new RegExp(`Delivered live, reconciled every ${RECONCILE_MS / 1000}s`, 'i')],
      [false, new RegExp(`Polled every ${POLL_INTERVAL_MS / 1000}s \\(Realtime disabled\\)`, 'i')]
    ])('states how the count is delivered when realtime=%s', (realtime, expected) => {
      render(<AlertPill alerts={[alert()]} realtime={realtime} />)
      fireEvent.click(pill())
      expect(screen.getByText(expected)).toBeInTheDocument()
    })

    it('links its footer to History\'s Alerts tab, in place, healthy or firing', () => {
      for (const alerts of [[], [alert()]]) {
        window.history.pushState({}, '', '/devices')
        const { unmount } = render(<AlertPill alerts={alerts} />)
        fireEvent.click(pill())
        const foot = document.querySelector('.alert-pill-foot')
        const link = within(foot).getByRole('link', { name: 'Alert history' })
        expect(link).toHaveAttribute('href', '/history/alerts')
        expect(link).not.toHaveAttribute('target')
        expect(foot.textContent).not.toMatch(/Grafana/)
        expect(tooltipOf(link)).toMatch(/last 24 hours/)
        // A page of the dashboard: a plain click goes there in place, and the panel closes.
        fireEvent.click(link)
        expect(window.location.pathname).toBe('/history/alerts')
        expect(screen.queryByRole('dialog', { name: 'Firing alerts' })).toBeNull()
        unmount()
      }
      window.history.pushState({}, '', '/')
    })

    it('closes again on a second click and on the close control', () => {
      render(<AlertPill alerts={[alert()]} />)

      fireEvent.click(pill())
      expect(screen.getByRole('dialog', { name: /Firing alerts/i })).toBeInTheDocument()
      fireEvent.click(pill())
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()

      fireEvent.click(pill())
      fireEvent.click(screen.getByLabelText('Close alert list'))
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()
    })

    it('renders an alert with no summary without inventing one', () => {
      render(<AlertPill alerts={[alert({ summary: null })]} />)
      fireEvent.click(pill())
      expect(screen.getByText('Thermal Excursion')).toBeInTheDocument()
    })

    it('keys the list on fingerprint, so two alerts on one device both render', () => {
      // Same device, two different rules. Keying on device would collapse them into one row and the
      // count in the pill would disagree with the list behind it.
      render(<AlertPill alerts={[
        alert(),
        alert({ id: 'a2', fingerprint: 'fp-estop', alert_name: 'Emergency Stop Engaged' })
      ]} />)
      fireEvent.click(pill())
      expect(screen.getByText('Thermal Excursion')).toBeInTheDocument()
      expect(screen.getByText('Emergency Stop Engaged')).toBeInTheDocument()
    })

    // Queried by title, not accessible name: the row's name is computed from its contents, so "Show
    // <id> on the Devices page" is hover text, and the only thing telling the operator the row
    // navigates.
    const row = () => queryByTooltip(/on the Devices page$/)

    it('navigates to the device on a row click, and closes on the way', () => {
      const onSelectDevice = vi.fn()
      render(<AlertPill alerts={[alert()]} onSelectDevice={onSelectDevice} />)
      fireEvent.click(pill())

      expect(tooltipOf(row())).toContain('dev220000000000400080000')
      // A link to the Devices page's address, so Ctrl-click opens the device in a new tab.
      expect(row()).toHaveAttribute('href', '/devices?search=dev220000000000400080000')
      fireEvent.click(row())
      // The sparkplug id, not a name: platform_alerts carries no device name, and the Devices search
      // matches on the id anyway.
      expect(onSelectDevice).toHaveBeenCalledWith('dev220000000000400080000')
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()
    })

    it("opens its rule's entry on Built-in when its subject matched no device", () => {
      // The webhook records an alert whose sparkplug_id matched no device row rather than dropping
      // it, so this row genuinely occurs. No device's drawer can hold it; its rule's entry lists it,
      // with Acknowledge.
      const onSelectDevice = vi.fn()
      render(<AlertPill alerts={[alert({ sparkplug_id: null, rule_uid: 'site-thermal' })]} onSelectDevice={onSelectDevice} />)
      fireEvent.click(pill())
      expect(row()).toBeNull()
      const link = document.querySelector('a.alert-pill-item-link')
      expect(link).toHaveAttribute('href', '/automations/built-in?rule=site-thermal&search=Thermal+Excursion')
      expect(link).toHaveTextContent('Thermal Excursion')
      expect(tooltipOf(link)).toMatch(/matched no device or gateway here/)
      fireEvent.click(link)
      expect(onSelectDevice).not.toHaveBeenCalled()
    })

    it('does not make rows clickable when no handler was supplied', () => {
      render(<AlertPill alerts={[alert()]} />)
      fireEvent.click(pill())
      expect(row()).toBeNull()
      expect(document.querySelector('.alert-pill-item-link')).toBeNull()
      expect(screen.getByText('Thermal Excursion')).toBeInTheDocument()
    })
  })

  /**
   * Where a row goes is decided by the alert's declared scope, not the id's prefix: of the 33 rules
   * shipped, 5 are gateway-scoped and 28 platform-scoped, and a stale gateway must not send an
   * operator to a Devices search.
   */
  describe('routing by the subject the alert is about', () => {
    const gatewayAlert = (over = {}) => alert({
      fingerprint: 'fp-stale-gwy16',
      entity_type: 'gateway',
      sparkplug_id: 'gwy160000000000400080000',
      alert_name: 'Gateway Stale',
      severity: 'warning',
      summary: 'Playback has not sent a heartbeat for 4509s.',
      ...over
    })

    const platformAlert = (over = {}) => alert({
      fingerprint: 'fp-ingestion-silent',
      entity_type: 'platform',
      sparkplug_id: null,
      alert_name: 'Ingestion Pipeline Silent',
      severity: 'critical',
      summary: 'No telemetry has been written for 10 minutes',
      ...over
    })

    it('sends a gateway alert to the Gateways page, not the Devices page', () => {
      const onSelectDevice = vi.fn()
      const onSelectGateway = vi.fn()
      render(
        <AlertPill
          alerts={[gatewayAlert()]}
          onSelectDevice={onSelectDevice}
          onSelectGateway={onSelectGateway}
        />
      )
      fireEvent.click(pill())

      const link = getByTooltip(/on the Gateways page$/)
      expect(link).toHaveAttribute('href', '/gateways?search=gwy160000000000400080000')
      fireEvent.click(link)
      expect(onSelectGateway).toHaveBeenCalledWith('gwy160000000000400080000')
      expect(onSelectDevice).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()
    })

    it('still sends a device alert to the Devices page', () => {
      const onSelectDevice = vi.fn()
      const onSelectGateway = vi.fn()
      render(
        <AlertPill
          alerts={[alert({ entity_type: 'device' })]}
          onSelectDevice={onSelectDevice}
          onSelectGateway={onSelectGateway}
        />
      )
      fireEvent.click(pill())
      fireEvent.click(getByTooltip(/on the Devices page$/))
      expect(onSelectDevice).toHaveBeenCalledWith('dev220000000000400080000')
      expect(onSelectGateway).not.toHaveBeenCalled()
    })

    it('treats a row with no entity_type as a device, the way the webhook does', () => {
      // Rows written before the column existed, and any rule that declares no scope. Reading the
      // absence as "unknown" would make every historical alert inert.
      const onSelectDevice = vi.fn()
      render(<AlertPill alerts={[alert()]} onSelectDevice={onSelectDevice} />)
      fireEvent.click(pill())
      fireEvent.click(getByTooltip(/on the Devices page$/))
      expect(onSelectDevice).toHaveBeenCalledWith('dev220000000000400080000')
    })

    it('leaves a gateway row inert rather than wrong when only the device handler exists', () => {
      // A consumer with one page and not the other degrades to plain text. The alternative -- fall
      // back to onSelectDevice -- is the bug this whole describe block exists to close.
      const onSelectDevice = vi.fn()
      render(<AlertPill alerts={[gatewayAlert()]} onSelectDevice={onSelectDevice} />)
      fireEvent.click(pill())
      expect(document.querySelector('.alert-pill-item-link')).toBeNull()
      expect(screen.getByText('Gateway Stale')).toBeInTheDocument()
      expect(onSelectDevice).not.toHaveBeenCalled()
    })

    it("opens a platform alert's rule on Automations › Built-in, because no page here is about the platform", () => {
      const onSelectDevice = vi.fn()
      const onSelectGateway = vi.fn()
      render(
        <AlertPill
          alerts={[platformAlert()]}
          onSelectDevice={onSelectDevice}
          onSelectGateway={onSelectGateway}
        />
      )
      fireEvent.click(pill())

      const link = document.querySelector('a.alert-pill-item-link')
      // A row with no uid (written before the column existed) opens the tab searched by its name. A
      // real anchor in this app, so middle-click and copy link address work, and it opens no new tab.
      expect(link).toBeTruthy()
      expect(link).toHaveAttribute('href', '/automations/built-in?search=Ingestion+Pipeline+Silent')
      expect(link).not.toHaveAttribute('target')
      expect(link.querySelector('svg')).toBeNull()
      expect(tooltipOf(link)).toMatch(/Automations › Built-in/)
      expect(onSelectDevice).not.toHaveBeenCalled()
      expect(onSelectGateway).not.toHaveBeenCalled()
    })

    it('leaves an alert the evaluator raised about the platform inert, since no built-in rule raised it', () => {
      render(<AlertPill alerts={[platformAlert({
        fingerprint: 'condition:not-evaluated', alert_name: 'Automations Not Evaluated', rule_uid: null
      })]} />)
      fireEvent.click(pill())
      expect(screen.getByText('Automations Not Evaluated')).toBeInTheDocument()
      expect(document.querySelector('a.alert-pill-item-link')).toBeNull()
      expect(screen.getByText('Platform-wide')).toBeInTheDocument()
    })

    it("still opens an automation's device alert on the Devices page", () => {
      const onSelectDevice = vi.fn()
      render(<AlertPill
        alerts={[alert({ fingerprint: 'condition:5d1f0c1e:dev22:Spindle/LOAD', rule_uid: null, alert_name: 'Spindle hot' })]}
        onSelectDevice={onSelectDevice}
      />)
      fireEvent.click(pill())
      const link = document.querySelector('a.alert-pill-item-link')
      expect(link).toBeTruthy()
      expect(link).not.toHaveAttribute('target')
      fireEvent.click(link)
      expect(onSelectDevice).toHaveBeenCalledWith('dev220000000000400080000')
    })

    it("opens the rule's drawer on the Built-in tab when the row carries its uid", () => {
      render(<AlertPill alerts={[{ ...platformAlert(), rule_uid: 'aber-ingestion-silent' }]} />)
      fireEvent.click(pill())
      expect(document.querySelector('a.alert-pill-item-link'))
        .toHaveAttribute('href', '/automations/built-in?rule=aber-ingestion-silent&search=Ingestion+Pipeline+Silent')
    })

    it('says what a fleet-wide alert is about instead of showing an empty id line', () => {
      render(<AlertPill alerts={[platformAlert()]} />)
      fireEvent.click(pill())
      // An empty mono line reads as a lookup that failed. This one has no asset BY CONSTRUCTION --
      // `platform_alerts_asset_has_wire_id` (0001_baseline_schema.sql) requires sparkplug_id to be null here.
      expect(screen.getByText('Platform-wide')).toBeInTheDocument()
    })

    it('opens an alert about a machine identity on Access Control, in this tab', () => {
      const principal = '5e000000-0204-4000-8000-0000000000a1'
      const onSelectDevice = vi.fn()
      const onSelectGateway = vi.fn()
      render(
        <AlertPill
          alerts={[alert({
            fingerprint: 'fp-token', alert_name: 'Service Token Expiring', severity: 'warning',
            entity_type: 'service_identity', entity_id: principal, sparkplug_id: null,
          })]}
          onSelectDevice={onSelectDevice}
          onSelectGateway={onSelectGateway}
        />
      )
      fireEvent.click(pill())
      const link = document.querySelector('a.alert-pill-item-link')
      expect(link).toHaveAttribute('href', `/access-control/identities?identity=${principal}`)
      expect(link).not.toHaveAttribute('target')
      expect(screen.getByText('Machine identity')).toBeInTheDocument()
      fireEvent.click(link)
      expect(onSelectDevice).not.toHaveBeenCalled()
      expect(onSelectGateway).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()
    })

    /**
     * The capture and playback rules (0226). Each summary sends the reader to the Capture page, so
     * the row does too, on the tab of the job's kind narrowed to that job, both of which the `job`
     * label names.
     */
    describe('a capture or playback alert', () => {
      const jobAlert = (ruleUid, job) => platformAlert({
        fingerprint: `fp-${ruleUid}-${job}`, alert_name: 'Capture or Playback Failed', severity: 'warning',
        rule_uid: ruleUid, labels: job === undefined ? null : { alertname: 'Capture or Playback Failed', job },
      })
      const rowLink = () => document.querySelector('a.alert-pill-item-link')

      it.each([
        ['aber-job-failed', 'capture job 7d2c0000-0000-4000-8000-000000000001', '/capture/captures?job=7d2c0000-0000-4000-8000-000000000001', 'capture'],
        ['aber-job-failed', 'playback job 7d2c0000-0000-4000-8000-000000000002', '/capture/playbacks?job=7d2c0000-0000-4000-8000-000000000002', 'playback'],
        ['aber-job-stuck', 'capture job 7d2c0000-0000-4000-8000-000000000003', '/capture/captures?job=7d2c0000-0000-4000-8000-000000000003', 'capture'],
        ['aber-job-stuck', 'playback job 7d2c0000-0000-4000-8000-000000000004', '/capture/playbacks?job=7d2c0000-0000-4000-8000-000000000004', 'playback'],
      ])('opens %s for a %s on the Capture page, in this tab', (ruleUid, job, href, kind) => {
        render(<AlertPill alerts={[jobAlert(ruleUid, job)]} />)
        fireEvent.click(pill())
        expect(rowLink()).toHaveAttribute('href', href)
        expect(rowLink()).not.toHaveAttribute('target')
        expect(tooltipOf(rowLink())).toBe(`Show this ${kind} on the Capture page`)
        // In the dashboard, so not marked as leaving it.
        expect(rowLink().querySelector('svg')).toBeNull()
        fireEvent.click(rowLink())
        expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()
      })

      it("opens the playback worker alert on its rule's drawer, which lists it with Acknowledge", () => {
        // The worker is no job and no drawer of the Capture page holds it.
        render(<AlertPill alerts={[jobAlert('aber-playback-worker-stale', undefined)]} />)
        fireEvent.click(pill())
        expect(rowLink()).toHaveAttribute('href', '/automations/built-in?rule=aber-playback-worker-stale&search=Capture+or+Playback+Failed')
      })

      it.each([
        ['no labels, as a row written before 0220 has', undefined],
        ['a job label of another shape', 'backup job 7d2c0000'],
        ['an empty job label', ''],
      ])("opens the rule's drawer on the Built-in tab when the row has %s", (_, job) => {
        render(<AlertPill alerts={[jobAlert('aber-job-failed', job)]} />)
        fireEvent.click(pill())
        expect(rowLink()).toHaveAttribute('href', '/automations/built-in?rule=aber-job-failed&search=Capture+or+Playback+Failed')
        expect(rowLink()).not.toHaveAttribute('target')
      })

      it('reads the job label only for the job rules', () => {
        render(<AlertPill alerts={[jobAlert('aber-ingestion-silent', 'capture job 7d2c0000')]} />)
        fireEvent.click(pill())
        expect(rowLink()).toHaveAttribute('href', '/automations/built-in?rule=aber-ingestion-silent&search=Capture+or+Playback+Failed')
      })
    })
  })

  /** Dismissal. The panel is a popover in a header, not a dialog: no backdrop, no focus trap. */
  describe('closing', () => {
    it('closes when a pointer goes down outside it', () => {
      render(
        <div>
          <button>Somewhere else</button>
          <AlertPill alerts={[alert()]} />
        </div>
      )
      fireEvent.click(pill())
      expect(screen.getByRole('dialog', { name: /Firing alerts/i })).toBeInTheDocument()

      fireEvent.mouseDown(screen.getByRole('button', { name: 'Somewhere else' }))
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()
    })

    it('stays open when the pointer goes down inside the panel', () => {
      // Selecting the text of a summary must not dismiss the thing being read -- which is also why
      // the hook judges the gesture on mousedown, where it STARTED, rather than on click.
      render(<AlertPill alerts={[alert()]} />)
      fireEvent.click(pill())
      fireEvent.mouseDown(screen.getByText('Thermal Excursion'))
      expect(screen.getByRole('dialog', { name: /Firing alerts/i })).toBeInTheDocument()
    })

    it('lets the pill itself still toggle, rather than closing and reopening on one click', () => {
      // The ref is on the WRAPPER, so the button that opens the panel counts as inside it.
      render(<AlertPill alerts={[alert()]} />)
      fireEvent.click(pill())
      expect(screen.getByRole('dialog', { name: /Firing alerts/i })).toBeInTheDocument()
      fireEvent.mouseDown(pill())
      fireEvent.click(pill())
      expect(screen.queryByRole('dialog', { name: /Firing alerts/i })).not.toBeInTheDocument()
    })

    it('binds nothing while it is closed', () => {
      // A listener on every click in the application, for a panel nobody has opened, is the cost
      // this guards against.
      const add = vi.spyOn(document, 'addEventListener')
      render(<AlertPill alerts={[alert()]} />)
      expect(add.mock.calls.some(([type]) => type === 'mousedown')).toBe(false)
      add.mockRestore()
    })
  })
})
