import { describe, it, expect } from 'vitest'
import SCHEMA from '../../public/json-schema/automations.schema.json'
import { buildFacts, completionsAt, derivedWarnings, hoverAt } from '../utils/automationEditorHelp'
import { triggerWords } from '../utils/automations'

/**
 * The `stopped_reporting` trigger in the editor and the list (0372). Its definition is the schema's,
 * so completion, hover and its snippet come from it; what is its own is a metric of any datatype but a
 * derived one, and its words in the list.
 */

const LATHE = '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13'
const PRESS = '9b2d7e41-5c3a-4f60-8e19-2a7d4c6b8f05'
const facts = buildFacts({
  devices: [{ asset_id: LATHE, asset_name: 'Lathe 3' }, { asset_id: PRESS, asset_name: 'Press 1' }],
  catalog: [
    { name: 'Spindle/LOAD', datatype: 10, units: '%' },
    { name: 'Controller/MODE', datatype: 12 },
    { name: 'Spindle/LOAD_RATE', datatype: 10, derivation: { kind: 'counter_rate', input: 'Spindle/LOAD' } },
  ],
})
const DEF = SCHEMA.$defs.stoppedReportingTrigger

const HEAD = '- id: a\n  alias: A\n  triggers:\n'
const bare = (text) => text.split('|').join('')
const at = (text) => completionsAt(bare(text), text.indexOf('|'), facts)
const over = (text) => hoverAt(bare(text), text.indexOf('|'), facts)
const labels = (result) => result?.options.map(o => o.label) ?? []

describe('a stopped_reporting trigger in the editor', () => {
  it('is offered with what it does, and written whole from its one required key', () => {
    const type = at(`${HEAD}    - trigger: |`)
    expect(labels(type)).toContain('stopped_reporting')
    expect(type.options.find(o => o.label === 'stopped_reporting').info).toBe(DEF.description)
    const whole = at(`${HEAD}    |`).options.find(o => o.label === '- trigger: stopped_reporting')
    expect(whole.apply).toBe('- trigger: stopped_reporting')
  })

  it('offers its own keys and none of a threshold', () => {
    const keys = labels(at(`${HEAD}    - trigger: stopped_reporting\n      |`))
    expect(keys).toEqual(expect.arrayContaining(['device', 'metric', 'intervals']))
    expect(keys).not.toContain('above')
    expect(keys).not.toContain('for')
  })

  it('offers any metric but a derived one, a text one too', () => {
    expect(labels(at(`${HEAD}    - trigger: stopped_reporting\n      metric: |`))).toEqual(['Controller/MODE', 'Spindle/LOAD'])
    // A threshold's metric is still a number, derived or not.
    expect(labels(at(`${HEAD}    - trigger: threshold\n      metric: |`))).toEqual(['Spindle/LOAD', 'Spindle/LOAD_RATE'])
  })

  it('says on hover that a derived metric cannot stop reporting, and a text one is fine', () => {
    expect(over(`${HEAD}    - trigger: stopped_reporting\n      metric: Spindle/LOAD_RA|TE`).lines)
      .toEqual([DEF.properties.metric['x-derived-says']])
    expect(over(`${HEAD}    - trigger: stopped_reporting\n      metric: Controller/MO|DE`).lines).toEqual(['No unit in the catalogue.'])
    expect(over(`${HEAD}    - trigger: stopped_reporting\n      interv|als: 5`).lines).toEqual([DEF.properties.intervals.description])
  })

  it('gives a derived metric no warning of its own: the database refuses it outright', () => {
    const text = `${HEAD}    - trigger: stopped_reporting\n      device: ${LATHE}\n      metric: Spindle/LOAD_RATE\n`
    expect(derivedWarnings(text, facts)).toEqual([])
  })
})

describe("a stopped_reporting trigger's words in the list", () => {
  const devices = { [LATHE]: { name: 'Lathe 3' } }

  it('says what it watches, every device when it names none', () => {
    expect(triggerWords({ trigger: 'stopped_reporting' })).toBe('A declared metric stops reporting on any modelled device')
    expect(triggerWords({ trigger: 'stopped_reporting', device: LATHE, metric: 'Spindle/LOAD', intervals: 5 }, devices))
      .toBe('Spindle/LOAD stops reporting for 5 intervals on Lathe 3')
    expect(triggerWords({ trigger: 'stopped_reporting', device: [LATHE, PRESS] }, devices))
      .toBe('A declared metric stops reporting on 2 devices')
  })
})
