import { Document } from 'yaml'
import { INPUT_TAG, pathSegments } from './automationYaml'
import { AUTOMATION_KEY_PATTERN } from './automations'

/*
 * Blueprints (0376): one automation with named inputs where the machines differ, used for many machines.
 * What the Blueprints tab, its drawer and the editor share: a blueprint's inputs in words, the text a new
 * automation made from one starts with, and a refusal a backtest gives an expanded automation placed back
 * on the input or the blueprint it came from, as apply_automations() places one.
 */

/** The selectors this release has, as the database checks them (automation_selector_check()). */
export const SELECTOR_KINDS = ['device', 'metric', 'number', 'duration', 'severity']

/** How many automations a blueprint's drawer names before "and N more". */
export const USES_SHOWN = 5

/**
 * What the editor holds a blueprint's file to: no JSON Schema of its own, so the editor that shows one
 * offers no completion or hover, which would be the automations', and marks its syntax and the
 * database's refusals alone. apply_automation_blueprint() checks the file (0376).
 */
export const BLUEPRINT_SCHEMA = Object.freeze({ title: 'A blueprint file' })

/** What a blueprint's export is saved as: its id, so a site's files are told apart. */
export const blueprintFileName = (key) => `${key}.yaml`

/** The selector's one kind and its options: `{ kind, options }`. */
export function selectorOf(selector) {
  const kind = selector && typeof selector === 'object' ? Object.keys(selector)[0] : null
  return { kind: kind ?? null, options: (kind && selector[kind]) || {} }
}

/** What an input takes, in words: "Several devices", "A number from 0 to 200", "A metric (a number, in °C)". */
export function selectorWords(selector) {
  const { kind, options } = selectorOf(selector)
  switch (kind) {
    case 'device':
      return options.multiple ? 'Several devices' : 'One device'
    case 'metric': {
      const said = [options.type && `a ${options.type}`, options.unit && `in ${options.unit}`].filter(Boolean)
      return said.length ? `A metric (${said.join(', ')})` : 'A metric'
    }
    case 'number': {
      const has = (k) => typeof options[k] === 'number'
      if (has('min') && has('max')) return `A number from ${options.min} to ${options.max}`
      if (has('min')) return `A number of at least ${options.min}`
      if (has('max')) return `A number of at most ${options.max}`
      return 'A number'
    }
    case 'duration':
      return 'A length of time'
    case 'severity':
      return 'A severity'
    default:
      return 'An input this release does not know'
  }
}

/** A default as it is written: a list or a word as it is, a number as a number. */
const valueText = (value) => (typeof value === 'string' ? value : JSON.stringify(value))

/**
 * One input in words: "Limit (limit): a number from 0 to 200. Left out, it is 80." `withKey` false
 * leaves out the key, for a comment written above it: "Limit: a number from 0 to 200."
 */
export function inputWords(input, { withKey = true } = {}) {
  const named = input.name ? (withKey ? `${input.name} (${input.input})` : input.name) : input.input
  const fallback = 'default' in input ? ` Left out, it is ${valueText(input.default)}.` : ''
  return `${named}: ${selectorWords(input.selector).replace(/^./, c => c.toLowerCase())}.${fallback}`
}

/**
 * The blueprints as the tab lists them, from readAutomationBlueprints(): each row with `uses`, the
 * automations made from it in name order, and the text a search reads. In name order.
 */
export function blueprintEntries(rows) {
  return (rows || [])
    .map(row => {
      const uses = [...(row.automations || [])].sort((a, b) => String(a.alias).localeCompare(String(b.alias)) || a.key.localeCompare(b.key))
      const inputs = row.inputs || []
      return {
        ...row,
        uses,
        inputs,
        inputsText: inputs.map(i => i.name || i.input).join(', '),
        search: [row.key, row.name, row.description, ...inputs.flatMap(i => [i.input, i.name]), ...uses.flatMap(u => [u.key, u.alias])]
          .filter(Boolean).join(' ').toLowerCase(),
      }
    })
    .sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.key.localeCompare(b.key))
}

/** The first `<blueprint>-<n>` no automation has: an id that is free, so Use Blueprint makes a new one. */
export function freeAutomationKey(blueprintKey, taken = []) {
  const used = new Set(taken)
  for (let n = 1; ; n += 1) {
    const suffix = `-${n}`
    const key = `${blueprintKey.slice(0, 64 - suffix.length)}${suffix}`
    if (!used.has(key) && AUTOMATION_KEY_PATTERN.test(key)) return key
  }
}

/**
 * The text Use Blueprint opens the editor on: a new automation made from the blueprint, its id one no
 * automation has, its name the blueprint's, and each input it needs under `input:`, empty for the person
 * to fill. An input with a default is there as a comment, so it is seen and is left to the default until
 * it is given. Each input is said in words above it.
 */
export function blueprintStartText(blueprint, taken = []) {
  const inputs = blueprint.inputs || []
  const needed = inputs.filter(i => !('default' in i))
  const given = Object.fromEntries(needed.map(i => [i.input, selectorOf(i.selector).kind === 'device' && selectorOf(i.selector).options.multiple ? [] : null]))
  const doc = new Document([{
    id: freeAutomationKey(blueprint.key, taken),
    alias: blueprint.name,
    use_blueprint: { blueprint: blueprint.key, input: needed.length ? given : null },
  }], { customTags: [INPUT_TAG] })
  const map = doc.getIn([0, 'use_blueprint', 'input'], true)
  for (const pair of map?.items || []) {
    const input = needed.find(i => i.input === String(pair.key.value))
    if (input) pair.key.commentBefore = ` ${inputWords(input, { withKey: false })}`
  }
  let text = doc.toString({ lineWidth: 0, nullStr: '' })
  const optional = inputs.filter(i => 'default' in i)
  if (optional.length) {
    const pad = '      '
    const lines = optional.flatMap(i => [`${pad}# ${inputWords(i, { withKey: false })}`, `${pad}# ${i.input}: ${valueText(i.default)}`])
    text = `${text.replace(/\n$/, '')}\n${lines.join('\n')}\n`
  }
  return text
}

/** Whether `path` is `prefix` itself or a path inside it. */
const within = (path, prefix) => path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`)

/**
 * A reason given for an expanded document, placed on the use it came from, as apply_automations() places
 * one (automation_blueprint_reason(), 0376): on the input whose value is at its path, the rest of the path
 * kept; on `use_blueprint.blueprint`, "In blueprint <id>: ...", for the blueprint's own text; or as it is,
 * for any other place. `uses` is what expandAutomationBlueprints() gave.
 */
export function placeBlueprintReasons(reasons, uses) {
  return (reasons || []).map(reason => {
    const path = typeof reason?.path === 'string' ? reason.path : ''
    const segments = pathSegments(path)
    const use = segments && typeof segments[0] === 'number' ? (uses || []).find(u => u.index === segments[0]) : null
    if (!use) return reason
    const put = [...(use.paths || [])]
      .filter(p => within(path, p.from))
      .sort((a, b) => b.from.length - a.from.length)[0]
    if (put) return { ...reason, path: `${put.to}${path.slice(put.from.length)}` }
    const at = `$[${use.index}]`
    if (/^\.(triggers|conditions|actions)([.[]|$)/.test(path.slice(at.length))) {
      return { ...reason, path: `${at}.use_blueprint.blueprint`, message: `In blueprint ${use.blueprint}: ${reason.message}` }
    }
    return reason
  })
}

/** Whether a parsed document holds an automation made from a blueprint, which is expanded before a backtest. */
export const usesABlueprint = (document) => Array.isArray(document)
  && document.some(a => a && typeof a === 'object' && !Array.isArray(a) && 'use_blueprint' in a)
