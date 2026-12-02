/**
 * The Metrics page's Unmapped counts what pressing it shows: it is a facet of the catalog's own
 * filtering, so its number is over what the search and the Standard filter let through, as Cells'
 * Needs attention is (cellsAttentionCount.test.jsx).
 */
import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MetricsTab } from '../components/tabs/MetricsTab'
import { api } from '../api'
import { pick } from '../test/listFilters'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const metric = (n, name, standard, semanticId, extra = {}) => ({
  metric_uuid: `m${n}`, name, metric_group: name.includes('/') ? name.split('/')[0] : null, datatype: 10,
  category: 'SAMPLE', standard, semantic_id: semanticId, deprecated: false, ...extra,
})

/** Four metrics with no semantic id among six in the catalog, and a deprecated one that no count holds. */
const CATALOG = [
  metric(1, 'Line/SPEED', 'MTConnect', null),
  metric(2, 'Line/FEED', 'MTConnect', 'urn:example:line-feed'),
  metric(3, 'Line/RATE', 'ISO 22400', null),
  metric(4, 'Weld/CURRENT', 'MTConnect', ''),
  metric(5, 'Weld/VOLTAGE', 'OPC UA', 'urn:example:weld-voltage'),
  metric(6, 'spare_flag', null, null),
  metric(7, 'Line/OLD_SPEED', 'MTConnect', null, { deprecated: true }),
]

const toggle = () => screen.getByRole('button', { name: /^Unmapped \(\d+\)$/ })
const counted = () => Number(toggle().textContent.match(/\((\d+)\)/)[1])
/** The metric names the catalog table shows, in name order; the groups a filter matched are open. */
const listed = () => [...document.querySelectorAll('.card table tbody tr:not(.table-group-row) td:first-child .mono')]
  .map(el => el.textContent).sort()

async function renderMetrics() {
  window.history.replaceState({}, '', '/metrics')
  api.get.mockImplementation(async (path) => (path.startsWith('/api/v1/metric-catalog') ? CATALOG : []))
  render(<MetricsTab showToast={vi.fn()} hasPermission={() => true} />)
  await waitFor(() => expect(counted()).toBe(4))
}

/** Types `text` into the catalog search and waits until the table lists exactly `expected`. */
async function search(text, expected) {
  fireEvent.change(screen.getByLabelText('Search the metric catalog'), { target: { value: text } })
  await waitFor(() => expect(listed()).toEqual([...expected].sort()))
}

/** Presses Unmapped and waits until it is on and the table lists exactly `expected`. */
async function press(expected) {
  fireEvent.click(toggle())
  await waitFor(() => expect(toggle()).toHaveAttribute('aria-pressed', 'true'))
  await waitFor(() => expect(listed()).toEqual([...expected].sort()))
}

beforeEach(() => { vi.clearAllMocks() })

describe('Unmapped on the Metrics page counts what pressing it shows', () => {
  it('with nothing typed, counts the active catalog\'s metrics with no semantic id', async () => {
    await renderMetrics()
    await press(['Line/SPEED', 'Line/RATE', 'Weld/CURRENT', 'spare_flag'])
    expect(counted()).toBe(4)
  })

  it('with a search typed and a standard chosen, counts only the metrics both let through', async () => {
    await renderMetrics()
    await search('Line', ['Line/SPEED', 'Line/FEED', 'Line/RATE'])
    expect(counted()).toBe(2)
    pick('Standard', 'MTConnect')
    await waitFor(() => expect(listed()).toEqual(['Line/FEED', 'Line/SPEED']))
    expect(counted()).toBe(1)
    await press(['Line/SPEED'])
    expect(counted()).toBe(1)
  })
})
