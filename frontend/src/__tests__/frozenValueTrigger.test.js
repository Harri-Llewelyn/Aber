import { describe, it, expect } from 'vitest'
import SCHEMA from '../../public/json-schema/automations.schema.json'
import { buildFacts, completionsAt, derivedWarnings, hoverAt } from '../utils/automationEditorHelp'
import { triggerWords } from '../utils/automations'

/**
 * The `frozen_value` trigger in the editor and the list (0380). Its definition is the schema's, so
 * completion, hover and its snippet come from it; what is its own is a metric that is a number and not
 * derived, and its words in the list.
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
const DEF = SCHEMA.$defs.frozenValueTrigger

const HEAD = '- id: a\n  alias: A\n  triggers:\n'
const bare = (text) => text.split('|').join('')
const at = (text) => completionsAt(bare(text), text.indexOf('|'), facts)
const over = (text) => hoverAt(bare(text), text.indexOf('|'), facts)
const labels = (result) => result?.options.map(o => o.label) ?? []

describe('a frozen_value trigger in the editor', () => {
  it('is offered with what it does, and written whole from its one required key', () => {
    const type = at(`${HEAD}    - trigger: |`)
    expect(labels(type)).toContain('frozen_value')
    expect(type.options.find(o => o.label === 'frozen_value').info).toBe(DEF.description)
    const whole = at(`${HEAD}    |`).options.find(o => o.label === '- trigger: frozen_value')
    expect(whole.apply).toBe('- trigger: frozen_value')
  })

  it('offers its own keys and none of a threshold', () => {
    const keys = labels(at(`${HEAD}    - trigger: frozen_value\n      |`))
    expect(keys).toEqual(expect.arrayContaining(['device', 'metric', 'intervals']))
    expect(keys).not.toContain('above')
    expect(keys).not.toContain('for')
  })

  it('offers a number that is not derived, and no text one', () => {
    expect(labels(at(`${HEAD}    - trigger: frozen_value\n      metric: |`))).toEqual(['Spindle/LOAD'])
    // stopped_reporting's metric is still any but a derived one.
    expect(labels(at(`${HEAD}    - trigger: stopped_reporting\n      metric: |`))).toEqual(['Controller/MODE', 'Spindle/LOAD'])
  })

  it('says on hover that a derived or a text metric cannot freeze, and a number is fine', () => {
    expect(over(`${HEAD}    - trigger: frozen_value\n      metric: Spindle/LOAD_RA|TE`).lines)
      .toEqual([DEF.properties.metric['x-derived-says']])
    expect(over(`${HEAD}    - trigger: frozen_value\n      metric: Controller/MO|DE`).lines)
      .toEqual([DEF.properties.metric['x-text-says']])
    expect(over(`${HEAD}    - trigger: frozen_value\n      metric: Spindle/LO|AD`).lines).toEqual(['Unit: %'])
    expect(over(`${HEAD}    - trigger: frozen_value\n      interv|als: 30`).lines).toEqual([DEF.properties.intervals.description])
  })

  it('gives a derived metric no warning of its own: the database refuses it outright', () => {
    const text = `${HEAD}    - trigger: frozen_value\n      device: ${LATHE}\n      metric: Spindle/LOAD_RATE\n`
    expect(derivedWarnings(text, facts)).toEqual([])
  })
})

describe("a frozen_value trigger's words in the list", () => {
  const devices = { [LATHE]: { name: 'Lathe 3' } }

  it('says what it watches, every device when it names none', () => {
    expect(triggerWords({ trigger: 'frozen_value' })).toBe('A declared number reads one value on any modelled device')
    expect(triggerWords({ trigger: 'frozen_value', device: LATHE, metric: 'Spindle/LOAD', intervals: 30 }, devices))
      .toBe('Spindle/LOAD reads one value for 30 intervals on Lathe 3')
    expect(triggerWords({ trigger: 'frozen_value', device: [LATHE, PRESS] }, devices))
      .toBe('A declared number reads one value on 2 devices')
  })
})
