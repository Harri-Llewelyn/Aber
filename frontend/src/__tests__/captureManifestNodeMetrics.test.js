/**
 * The browser's manifest for an uploaded capture lists the names an edge node published about itself
 * (NBIRTH, NDATA, NDEATH) in `node_metric_names`, as the capture worker does for a recording. Each
 * stays in `metric_names` too, so an older reader reads that list as before.
 */
import { describe, it, expect } from 'vitest'
import { captureManifest } from '../api'

const EDGE = 'gwy120000000000400080000'
const DEVICE = 'dev270000000000400080000'
const message = (type, names, device = null) => ({
  offset_ms: 0,
  topic: `spBv1.0/Aber/${type}/${EDGE}${device ? `/${device}` : ''}`,
  encoding: 'json',
  payload: { timestamp: 1700000000000, metrics: names.map(name => ({ name, value: 1 })) }
})
const manifest = (...messages) => captureManifest({ messages })

describe("a capture's node-level metric names", () => {
  it('lists a node metric apart and a device metric only in metric_names', () => {
    const m = manifest(message('NBIRTH', ['Uptime_s']), message('DBIRTH', ['Spindle/Speed'], DEVICE))
    expect(m.node_metric_names).toEqual(['Uptime_s'])
    expect(m.metric_names).toEqual(['Uptime_s', 'Spindle/Speed'])
  })

  it('takes each node-level type, in first-seen order, once each', () => {
    const m = manifest(message('NBIRTH', ['Cpu_Temp']), message('NDATA', ['Queue_Depth', 'Cpu_Temp']),
      message('NDEATH', ['Last_Words']), message('DDATA', ['Pressure'], DEVICE))
    expect(m.node_metric_names).toEqual(['Cpu_Temp', 'Queue_Depth', 'Last_Words'])
  })

  it('lists a name both publish in both lists, once', () => {
    const m = manifest(message('DDATA', ['Temperature'], DEVICE), message('NDATA', ['Temperature']))
    expect([m.metric_names, m.node_metric_names]).toEqual([['Temperature'], ['Temperature']])
  })

  it('leaves plumbing and identity out, as metric_names does', () => {
    const m = manifest(message('NBIRTH', ['bdSeq', 'Node Control/Rebirth', 'Asset_ID', 'Gateway_Status']))
    expect(m.node_metric_names).toEqual(['Gateway_Status'])
  })

  it('is an empty list for a file with no node-level metric', () => {
    expect(manifest(message('DBIRTH', ['Spindle/Speed'], DEVICE)).node_metric_names).toEqual([])
    expect(captureManifest({}).node_metric_names).toEqual([])
  })
})
