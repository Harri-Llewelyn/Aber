import { describe, expect, it } from 'vitest'
import {
  blueprintEntries, blueprintStartText, freeAutomationKey, inputWords, placeBlueprintReasons, selectorWords, usesABlueprint,
} from '../utils/automationBlueprints'
import { parseAutomationsYaml, renderAutomationsYaml, renderBlueprintYaml } from '../utils/automationYaml'
import { completionsAt, hoverAt } from '../utils/automationEditorHelp'

/**
 * Blueprints in the dashboard (0376): `!input` read and written both ways, so a blueprint's file applies
 * back as it was rendered; an automation made from one written as its `use_blueprint`; the text Use
 * Blueprint starts from; a backtest's refusal of the expanded document placed back on the input or the
 * blueprint, as apply_automations() places one; and the editor's help, which offers `use_blueprint` or
 * the rows, never both.
 */

const LATHE = '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13'
const MILL = '8f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b14'

const BLUEPRINT = {
  key: 'bearing-hot', name: 'Bearing too hot', description: 'A bearing over its limit for a while.',
  inputs: [
    { input: 'machines', name: 'Machines', selector: { device: { multiple: true } } },
    { input: 'temperature', selector: { metric: { type: 'number', unit: '°C' } } },
    { input: 'limit', name: 'Limit', description: 'In the metric\'s unit.', default: 80, selector: { number: { min: 0, max: 200 } } },
    { input: 'hold', default: '5m', selector: { duration: {} } },
  ],
  triggers: [{ trigger: 'threshold', device: { '!input': 'machines' }, metric: { '!input': 'temperature' }, above: { '!input': 'limit' }, for: { '!input': 'hold' } }],
  conditions: [],
  actions: [{ action: 'alert', severity: 'warning' }],
}

describe('a blueprint as YAML', () => {
  it('writes each input as `!input <name>` and reads it back as {"!input": name}, so its file applies back as it was', () => {
    const text = renderBlueprintYaml(BLUEPRINT)
    expect(text).toContain('    device: !input machines\n')
    expect(text).toContain('    above: !input limit\n')
    expect(text.startsWith('blueprint:\n  id: bearing-hot\n  name: Bearing too hot\n')).toBe(true)
    // No empty conditions, as an automation's file has none.
    expect(text).not.toContain('conditions')
    const parsed = parseAutomationsYaml(text)
    expect(parsed.errors).toEqual([])
    expect(parsed.document).toEqual({
      blueprint: {
        id: 'bearing-hot', name: 'Bearing too hot', description: 'A bearing over its limit for a while.',
        input: {
          machines: { name: 'Machines', selector: { device: { multiple: true } } },
          temperature: { selector: { metric: { type: 'number', unit: '°C' } } },
          limit: { name: 'Limit', description: 'In the metric\'s unit.', default: 80, selector: { number: { min: 0, max: 200 } } },
          hold: { default: '5m', selector: { duration: {} } },
        },
      },
      triggers: BLUEPRINT.triggers,
      actions: BLUEPRINT.actions,
    })
  })

  it('refuses `!input` on a list or a map, which it would read silently as that list or map', () => {
    const parsed = parseAutomationsYaml('triggers: !input rows\nactions:\n  - action: alert\n    device: !input [a, b]\n')
    expect(parsed.document).toBeNull()
    expect(parsed.errors).toEqual([expect.objectContaining({ line: 4, message: '`!input` takes the name of one input, as `above: !input limit`.' })])
  })
})

describe('an automation made from a blueprint', () => {
  it('is written as its use_blueprint, with no rows of its own and each device input named beside its id', () => {
    const text = renderAutomationsYaml([{
      id: 'lathes-hot', alias: 'Lathes hot', enabled: true,
      use_blueprint: { input: { machines: [LATHE, MILL], limit: 85 }, blueprint: 'bearing-hot' },
      triggers: [{ trigger: 'threshold', device: [LATHE, MILL], metric: 'Spindle/TEMP', above: 85 }],
      actions: [{ action: 'alert', severity: 'warning' }],
    }], { [LATHE]: { name: 'Lathe 3', place: 'Cell 2' }, [MILL]: { name: 'Mill 1', place: null } })
    expect(text).toBe([
      '- id: lathes-hot',
      '  alias: Lathes hot',
      '  enabled: true',
      '  use_blueprint:',
      '    blueprint: bearing-hot',
      '    input:',
      '      machines:',
      `        - ${LATHE} # Lathe 3 · Cell 2`,
      `        - ${MILL} # Mill 1`,
      '      limit: 85',
      '',
    ].join('\n'))
    expect(parseAutomationsYaml(text).document[0].use_blueprint).toEqual({ blueprint: 'bearing-hot', input: { machines: [LATHE, MILL], limit: 85 } })
  })

  it('starts, from Use Blueprint, on a free id, the blueprint\'s name and each input it needs, a default one as a comment', () => {
    const text = blueprintStartText(BLUEPRINT, ['bearing-hot-1'])
    expect(text).toBe([
      '- id: bearing-hot-2',
      '  alias: Bearing too hot',
      '  use_blueprint:',
      '    blueprint: bearing-hot',
      '    input:',
      '      # Machines: several devices.',
      '      machines: []',
      '      # temperature: a metric (a number, in °C).',
      '      temperature:',
      '      # Limit: a number from 0 to 200. Left out, it is 80.',
      '      # limit: 80',
      '      # hold: a length of time. Left out, it is 5m.',
      '      # hold: 5m',
      '',
    ].join('\n'))
    // What it says is what a person reads: the inputs left to fill, and the defaults not given.
    expect(parseAutomationsYaml(text).document).toEqual([{
      id: 'bearing-hot-2', alias: 'Bearing too hot', use_blueprint: { blueprint: 'bearing-hot', input: { machines: [], temperature: null } },
    }])
  })

  it('takes an id no automation has, kept to 64 characters', () => {
    expect(freeAutomationKey('a', [])).toBe('a-1')
    expect(freeAutomationKey('a', ['a-1', 'a-2'])).toBe('a-3')
    expect(freeAutomationKey('x'.repeat(64), [])).toBe(`${'x'.repeat(62)}-1`)
  })
})

describe('a blueprint in words', () => {
  it('says what each selector takes', () => {
    expect(selectorWords({ device: { multiple: false } })).toBe('One device')
    expect(selectorWords({ device: { multiple: true } })).toBe('Several devices')
    expect(selectorWords({ metric: {} })).toBe('A metric')
    expect(selectorWords({ metric: { unit: 'bar' } })).toBe('A metric (in bar)')
    expect(selectorWords({ number: { min: 0 } })).toBe('A number of at least 0')
    expect(selectorWords({ number: { max: 9 } })).toBe('A number of at most 9')
    expect(selectorWords({ duration: {} })).toBe('A length of time')
    expect(selectorWords({ severity: {} })).toBe('A severity')
    expect(inputWords(BLUEPRINT.inputs[2])).toBe('Limit (limit): a number from 0 to 200. Left out, it is 80.')
  })

  it('lists the blueprints in name order, each with the automations made from it in name order', () => {
    const [first, second] = blueprintEntries([
      { ...BLUEPRINT, key: 'z', name: 'Zed', automations: [{ key: 'b', alias: 'Beta' }, { key: 'a', alias: 'Alpha' }] },
      { ...BLUEPRINT, automations: [] },
    ])
    expect(first.key).toBe('bearing-hot')
    expect(second.uses.map(u => u.alias)).toEqual(['Alpha', 'Beta'])
    expect(second.inputsText).toBe('Machines, temperature, Limit, hold')
    expect(second.search).toContain('beta')
  })
})

describe('a backtest of an automation made from a blueprint', () => {
  const uses = [{
    index: 0, blueprint: 'bearing-hot', reasons: [],
    paths: [
      { from: '$[0].triggers[0].device', to: '$[0].use_blueprint.input.machines', blueprint: '$.blueprint.input.machines' },
      { from: '$[0].triggers[0].above', to: '$[0].use_blueprint.input.limit', blueprint: '$.blueprint.input.limit' },
    ],
  }]

  it('places a reason on the input whose value is at its path, a device of a list on the list', () => {
    expect(placeBlueprintReasons([{ path: '$[0].triggers[0].device[1]', message: 'No device has that id.' }], uses))
      .toEqual([{ path: '$[0].use_blueprint.input.machines[1]', message: 'No device has that id.' }])
    expect(placeBlueprintReasons([{ path: '$[0].triggers[0].above', message: 'Too high.' }], uses))
      .toEqual([{ path: '$[0].use_blueprint.input.limit', message: 'Too high.' }])
  })

  it('places one on the blueprint\'s own text on `blueprint`, saying so, and leaves any other as it is', () => {
    expect(placeBlueprintReasons([{ path: '$[0].triggers[0].metric', message: 'Not in the catalogue.' }], uses))
      .toEqual([{ path: '$[0].use_blueprint.blueprint', message: 'In blueprint bearing-hot: Not in the catalogue.' }])
    expect(placeBlueprintReasons([{ path: '$[0].alias', message: 'Too long.' }], uses)).toEqual([{ path: '$[0].alias', message: 'Too long.' }])
    expect(placeBlueprintReasons([{ path: '$', message: 'Empty.' }], uses)).toEqual([{ path: '$', message: 'Empty.' }])
  })

  it('is asked for only where the document has a use', () => {
    expect(usesABlueprint([{ id: 'a', use_blueprint: { blueprint: 'b' } }])).toBe(true)
    expect(usesABlueprint([{ id: 'a', triggers: [] }])).toBe(false)
    expect(usesABlueprint({ blueprint: {} })).toBe(false)
  })
})

describe('the editor beside use_blueprint', () => {
  const keysAt = (text) => (completionsAt(text.split('|').join(''), text.indexOf('|'), null)?.options ?? []).map(o => o.label)

  it('offers use_blueprint or the rows, never both', () => {
    const made = keysAt('- id: a\n  alias: A\n  use_blueprint:\n    blueprint: b\n  |')
    expect(made).toEqual(expect.arrayContaining(['description', 'enabled']))
    expect(made).not.toEqual(expect.arrayContaining(['triggers']))
    expect(made.some(k => ['triggers', 'conditions', 'actions'].includes(k))).toBe(false)
    const whole = keysAt('- id: a\n  alias: A\n  triggers: []\n  |')
    expect(whole).toContain('actions')
    expect(whole).not.toContain('use_blueprint')
    // A new one may be either.
    expect(keysAt('- id: a\n  |')).toEqual(expect.arrayContaining(['use_blueprint', 'triggers', 'actions']))
  })

  it('marks use_blueprint required once it is written, and the rows required until it is', () => {
    const over = (text) => hoverAt(text.split('|').join(''), text.indexOf('|'), { metrics: new Map(), devices: [], deviceById: new Map() })
    expect(over('- id: a\n  alias: A\n  use_|blueprint:\n    blueprint: b\n').title).toBe('use_blueprint (required)')
    expect(over('- id: a\n  alias: A\n  trig|gers: []\n').title).toBe('triggers (required)')
  })
})
