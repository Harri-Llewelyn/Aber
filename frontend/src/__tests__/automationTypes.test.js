import { describe, it, expect } from 'vitest'
import SCHEMA from '../../public/json-schema/automations.schema.json'
import { AUTOMATIONS_MODEL, buildFacts, completionsAt, hoverAt, modelOf } from '../utils/automationEditorHelp'
import { TRIGGER_WORDS, triggerWords } from '../utils/automations'

/**
 * A trigger, condition or action type is one definition in the JSON Schema, listed in its list's
 * `oneOf`, and the editor reads each of them: a map's keys, values and words are its own type's once
 * its type key is written. Here a second trigger type is added to a copy of the served schema, as a
 * release that adds one would, and the editor's model is read from it with no code of its own.
 */

const LATHE = '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13'
const facts = buildFacts({
  devices: [{ asset_id: LATHE, asset_name: 'Lathe 3' }],
  catalog: [{ name: 'Spindle/LOAD', datatype: 10, units: '%' }],
})

const STILL = {
  title: 'still',
  description: 'Fires when a metric has not changed for `for`.',
  type: 'object',
  additionalProperties: false,
  required: ['trigger', 'metric', 'for'],
  properties: {
    trigger: { description: "The trigger's type, which decides the other keys it takes.", const: 'still' },
    device: SCHEMA.$defs.thresholdTrigger.properties.device,
    metric: SCHEMA.$defs.thresholdTrigger.properties.metric,
    within: { description: 'How far the value may move and still be still.', type: 'number' },
    for: { description: 'How long it must stay still.', type: 'string' },
  },
}

/** The served schema with `still` beside its own types in the triggers' oneOf. */
const TWO = structuredClone(SCHEMA)
TWO.$defs.stillTrigger = STILL
TWO.$defs.automation.properties.triggers.items.oneOf.push({ $ref: '#/$defs/stillTrigger' })
const MODEL = modelOf(TWO, { automations: true })

const HEAD = '- id: a\n  alias: A\n  triggers:\n'
const bare = (text) => text.split('|').join('')
const at = (text, model = MODEL) => completionsAt(bare(text), text.indexOf('|'), facts, model)
const over = (text, model = MODEL) => hoverAt(bare(text), text.indexOf('|'), facts, model)
const labels = (result) => result?.options.map(o => o.label) ?? []

describe('the served schema lists each type in its list', () => {
  it('reads every type in a oneOf, by the key its const fixes', () => {
    for (const [list, kind] of [['triggers', 'trigger'], ['actions', 'action']]) {
      const refs = SCHEMA.$defs.automation.properties[list].items.oneOf.map(b => b.$ref.split('/').pop())
      const types = refs.map(r => SCHEMA.$defs[r].title)
      expect(Object.keys(AUTOMATIONS_MODEL.kinds[kind].variants)).toEqual(types)
      expect(AUTOMATIONS_MODEL.kinds[kind].tell).toBe(kind)
      for (const r of refs) expect(SCHEMA.$defs[r].properties[kind].const).toBe(SCHEMA.$defs[r].title)
    }
  })

  it('has words in the list for every trigger type it lists', () => {
    for (const type of Object.keys(AUTOMATIONS_MODEL.kinds.trigger.variants)) expect(TRIGGER_WORDS).toHaveProperty(type)
  })
})

describe('a list of two types', () => {
  it('offers both types, each with what it does', () => {
    const result = at(`${HEAD}    - trigger: |`)
    expect(labels(result)).toEqual(['threshold', 'stopped_reporting', 'frozen_value', 'still'])
    expect(result.options.find(o => o.label === 'still').info).toBe(STILL.description)
    expect(result.options.find(o => o.label === 'threshold').info).toBe(SCHEMA.$defs.thresholdTrigger.description)
  })

  it("offers a map the keys of its own type once its type is written", () => {
    const result = at(`${HEAD}    - trigger: still\n      |`)
    const still = labels(result)
    expect(still).toEqual(expect.arrayContaining(['metric', 'for', 'within', 'device']))
    expect(still).not.toContain('above')
    expect(result.options.filter(o => o.detail === 'required').map(o => o.label)).toEqual(['metric', 'for'])
    const threshold = labels(at(`${HEAD}    - trigger: threshold\n      |`))
    expect(threshold).toContain('above')
    expect(threshold).not.toContain('within')
  })

  it('offers every type\'s keys before a type is written, and requires only what all of them do', () => {
    const result = at(`${HEAD}    - metric: x\n      |`)
    expect(labels(result)).toEqual(expect.arrayContaining(['above', 'within', 'trigger']))
  })

  it('offers each type whole under the list', () => {
    const result = at(`${HEAD}    |`)
    expect(labels(result)).toEqual(['- trigger: threshold', '- trigger: stopped_reporting', '- trigger: frozen_value', '- trigger: still'])
    expect(result.options[3].apply).toBe('- trigger: still\n      metric: \n      for: ')
  })

  it("says what a key is in its own type's words, and that a key of another type is refused", () => {
    expect(over(`${HEAD}    - trigger: still\n      for|: 5m`).lines).toEqual(['How long it must stay still.'])
    expect(over(`${HEAD}    - trigger: still\n      for|: 5m`).title).toBe('for (required)')
    expect(over(`${HEAD}    - trigger: threshold\n      for|: 5m`).title).toBe('for')
    expect(over(`${HEAD}    - trigger: still\n      abo|ve: 5`).lines[0]).toBe('Not a key a trigger takes. The database refuses it.')
  })

  it('says what a type does over its name, and that a name is no type', () => {
    expect(over(`${HEAD}    - trigger: sti|ll`).lines).toEqual([STILL.description])
    expect(over(`${HEAD}    - trigger: nothi|ng`).lines).toEqual(['Not a trigger type. This release has `threshold`, `stopped_reporting`, `frozen_value`, `still`.'])
  })

  it('completes the device and the metric of any type that takes them', () => {
    expect(labels(at(`${HEAD}    - trigger: still\n      device: lat|`))).toEqual(['Lathe 3'])
    expect(labels(at(`${HEAD}    - trigger: still\n      metric: |`))).toEqual(['Spindle/LOAD'])
  })
})

describe("a type's words in the list", () => {
  it('words a threshold as it did, and a type with no words by its name', () => {
    expect(triggerWords({ trigger: 'threshold', metric: 'Spindle/LOAD', above: 80, for: '5m', device: LATHE }, { [LATHE]: { name: 'Lathe 3' } }))
      .toBe('Spindle/LOAD above 80 for 5 min on Lathe 3')
    expect(triggerWords({ trigger: 'still', metric: 'Spindle/LOAD' })).toBe('still')
    expect(triggerWords({ trigger: 'toString' })).toBe('toString')
  })
})
