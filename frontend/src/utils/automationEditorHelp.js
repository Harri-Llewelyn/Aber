import { parseDocument, isMap, isScalar, isSeq } from 'yaml'
import SCHEMA from '../../public/json-schema/automations.schema.json'
import { deviceMetrics, validRanges } from './history'
import { SHARE_FRACTION_NOTE, derivedMetricsOfDevice } from './derivedMetric'
import { unitSticks, unitSymbol } from './units'
import { locateReasons, parseAutomationsYaml } from './automationYaml'

/*
 * What the automation editor knows: its keys, types and values from Aber's own JSON Schema (the
 * file the dashboard serves, imported here so the two cannot differ), and the devices, metrics and
 * valid ranges this site holds. Completion, hover and the lint marks are pure functions of the text,
 * the cursor and those facts, so each is unit-tested without an editor. components/common/
 * AutomationEditor.jsx lays them over CodeMirror.
 *
 * The JSON Schema is a parameter. modelOf() reads a schema into a model, the kinds of map a file of
 * it holds and which list holds which, and each function takes the model last, the automations' by
 * default. A schema that is not the automations' gets what the schema itself says: its keys and which
 * are required, the values of an `enum` or a `const`, a boolean's two, every property's description
 * on hover, and the catalogue's metrics for a property marked `"x-completes": "metric"`. What is
 * special to a threshold trigger (its devices, metrics with units, hold, valid ranges) is the
 * automations' model's alone.
 *
 * The context of a cursor is read from the lines' indentation, not from a parse: the text is being
 * typed, and a half-written key is not YAML. The files this page renders are block YAML, so that is
 * the shape it reads; flow style (`[a, b]`) is left to the database, which checks the whole file.
 */

const DEFS = SCHEMA.$defs

const refName = (ref) => String(ref).split('/').pop()

/** A schema node with its `$ref` followed. */
const deref = (schema, node) => (node?.$ref ? schema.$defs?.[refName(node.$ref)] ?? node : node)

/** A kind's name for a person: `deviceSchema` is "device schema". */
const spoken = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()

/**
 * A list's items: one kind of map, or a `oneOf` of several, each a type told apart by the key whose
 * value it fixes with a `const` (`trigger: threshold`). `{ definition, variants, tell }`: `variants`
 * holds each type's own definition by that value, and `definition` is the one type's, or for several
 * every key any of them takes, the telling key's values their consts, required where all require it.
 */
function itemsOf(schema, node) {
  if (!Array.isArray(node?.oneOf)) return { definition: deref(schema, node) }
  const types = node.oneOf.map(b => deref(schema, b))
  if (types.length === 0 || !types.every(t => t?.properties)) return { definition: undefined }
  const tell = Object.keys(types[0].properties).find(k => types.every(t => 'const' in (t.properties[k] ?? {})))
  if (!tell) return { definition: undefined }
  const variants = Object.fromEntries(types.map(t => [String(t.properties[tell].const), t]))
  if (types.length === 1) return { definition: types[0], variants, tell }
  const properties = {}
  for (const t of types) for (const [k, p] of Object.entries(t.properties)) if (!(k in properties)) properties[k] = p
  const told = { ...types[0].properties[tell], enum: Object.keys(variants) }
  delete told.const
  properties[tell] = told
  const required = types.map(t => t.required || []).reduce((all, r) => all.filter(k => r.includes(k)))
  return { definition: { type: 'object', description: node.description, properties, required }, variants, tell }
}

/**
 * A JSON Schema read into what the editor needs of it, by walking it from the list a file is: the
 * kinds of map it holds, each with its definition (`kinds`: the file's own maps first, named for the
 * definition it points at, then each list's items, named for the key in the singular), and the kind
 * each list's items are (`itemKind`: `triggers` holds `trigger`s). A list whose items are a `oneOf` of
 * types gives its kind `variants` and the key that `tell`s them apart, so a map's keys, values and
 * words are its own type's once its type key is written. `automations` is true for the automations'
 * model alone, which also has `snippets` (the item a list offers whole: by the key it sits under, and
 * by type for a list of types) and the hold `examples`; every other item is written from its required keys.
 */
export function modelOf(schema, { automations = false, snippets = {} } = {}) {
  const kinds = {}
  const itemKind = {}
  const add = (name, definition, variants, tell) => {
    kinds[name] = { definition, label: spoken(name), ...(variants ? { variants, tell } : {}) }
    return name
  }
  const walk = (name) => {
    for (const [key, p] of Object.entries(kinds[name].definition.properties || {})) {
      const { definition: items, variants, tell } = p.type === 'array' ? itemsOf(schema, p.items) : {}
      if (items?.type !== 'object' && !items?.properties) continue
      const child = key.replace(/s$/, '')
      if (!kinds[child]) {
        add(child, items, variants, tell)
        walk(child)
      }
      itemKind[key] = child
    }
  }
  const root = deref(schema, schema.items)
  const rootKind = root ? add(schema.items?.$ref ? refName(schema.items.$ref) : 'item', root) : null
  if (rootKind) walk(rootKind)
  return { schema, kinds, itemKind, rootKind, automations, snippets }
}

/** A map's definition: its type's, once the map names a type its kind has, or else its kind's. */
function definitionOf(kind, object, model = AUTOMATIONS_MODEL) {
  const k = model.kinds[kind]
  if (!k) return undefined
  const named = k.variants && typeof object?.[k.tell] === 'string' ? k.variants[object[k.tell]] : undefined
  return named ?? k.definition
}

/** Common holds to offer after `for:`. The schema's pattern says what is accepted, not what is usual. */
export const HOLD_EXAMPLES = ['0s', '30s', '5m', '1h']

/**
 * The automations' model: its three kinds, and the items of its two lists written whole. A type with
 * no snippet here is offered written from its required keys, so a new type needs none.
 */
export const AUTOMATIONS_MODEL = modelOf(SCHEMA, {
  automations: true,
  snippets: {
    triggers: {
      threshold: {
        label: '- trigger: threshold', detail: 'a new trigger', info: DEFS.thresholdTrigger.description,
        apply: (pad) => `- trigger: threshold\n${pad}  device: \n${pad}  metric: \n${pad}  above: `, caret: 'device',
      },
    },
    actions: {
      alert: {
        label: '- action: alert', detail: 'a new action', info: DEFS.alertAction.description,
        apply: (pad) => `- action: alert\n${pad}  severity: warning`,
      },
    },
  },
})

/** The three kinds of map an automation file holds, each with its schema's keys. */
export const KINDS = AUTOMATIONS_MODEL.kinds

/** A property's schema, or undefined: the map's own type's, where `object` names one. The type key is every type's. */
const propertyOf = (kind, key, model = AUTOMATIONS_MODEL, object = undefined) =>
  (key === model.kinds[kind]?.tell ? model.kinds[kind].definition : definitionOf(kind, object, model))?.properties?.[key]

/** The values a key may be given, from its schema: a `const`, an `enum`, or true and false. */
export function schemaValues(kind, key, model = AUTOMATIONS_MODEL, object = undefined) {
  const p = propertyOf(kind, key, model, object)
  if (!p) return []
  if ('const' in p) return [String(p.const)]
  if (Array.isArray(p.enum)) return p.enum.map(String)
  if (p.type === 'boolean') return ['true', 'false']
  return []
}

const MEASURED = (datatype) => datatype >= 1 && datatype <= 10

/**
 * What the editor knows about this site, from the reads the page already makes: `devices` as
 * `/api/v1/devices` gives them (with `cell_name` and `area_name`, see historyDevices()), `schemas`,
 * `catalog` and `documentDevices`, the `devices` of automations_document(): the names and places
 * the file's own comments carry, preferred where they have one.
 */
export function buildFacts({ devices = [], schemas = [], catalog = [], documentDevices = {} } = {}) {
  const metrics = new Map(catalog.map(m => [m.name, {
    name: m.name,
    // A time in state is a fraction from 0 to 1, though the dashboard shows it as a percentage.
    // The symbol, as a chart says it: a threshold is a number in the catalogue's unit.
    unit: m.derivation?.kind === 'time_in_state' ? SHARE_FRACTION_NOTE : unitSymbol(m.units || null),
    measured: MEASURED(m.datatype),
    derived: Boolean(m.derivation),
  }]))
  const byId = new Map()
  for (const d of devices) {
    const id = d.asset_id ?? d.id
    if (!id) continue
    const known = documentDevices[id]
    const place = known ? known.place : (d.location_source === 'site_wide' || d.location_source === 'followed_site')
      ? 'Site-wide'
      : [d.cell_name, d.area_name].filter(Boolean).join(' · ') || null
    byId.set(id, { id, name: known?.name ?? d.asset_name ?? d.name ?? id, place, archived: Boolean(d.is_archived), device: d })
  }
  for (const [id, known] of Object.entries(documentDevices)) {
    if (!byId.has(id)) byId.set(id, { id, name: known.name, place: known.place ?? null, archived: false, device: null })
  }
  const modelled = new Map()
  const ranges = new Map()
  const derivedOf = new Map()
  return {
    metrics,
    devices: [...byId.values()],
    deviceById: byId,
    /** The metric names a device models or declares, and the derived metrics its schemas name: what it has is offered first. */
    modelledOf(id) {
      if (!modelled.has(id)) {
        const d = byId.get(id)?.device
        let names = []
        try { names = d ? deviceMetrics(d, schemas, catalog) : [] } catch { names = [] }
        modelled.set(id, new Set(names))
      }
      return modelled.get(id)
    },
    /** Whether a metric is a derived one that a known device's schemas do not name: the rule automations_parse() holds (0336). */
    lacksDerived(id, metric) {
      const d = byId.get(id)?.device
      if (!d || !metrics.get(metric)?.derived) return false
      if (!derivedOf.has(id)) derivedOf.set(id, new Set(derivedMetricsOfDevice(d, schemas, catalog)))
      return !derivedOf.get(id).has(metric)
    },
    /** A device's valid range for a metric, `{ minimum, maximum }` from its schemas, or null. */
    rangeOf(id, metric) {
      if (!ranges.has(id)) {
        const d = byId.get(id)?.device
        ranges.set(id, d ? validRanges(d, schemas) : new Map())
      }
      return ranges.get(id).get(metric) ?? null
    },
  }
}

/** A device as the editor names it: "Lathe 3 · Cell 2 · Machining". */
export const deviceLabel = (d) => (d.place ? `${d.name} · ${d.place}` : d.name)

/**
 * The widest valid range a metric has across some devices, `{ minimum, maximum, where, bounded }`:
 * the lowest minimum and the highest maximum, null where any device has none on that side. `where`
 * names the one device, or counts several. Null when no device is known.
 */
export function widestRange(facts, ids, metric) {
  const known = ids.map(id => facts.deviceById.get(id)).filter(Boolean)
  if (known.length === 0) return null
  const ranges = known.map(d => facts.rangeOf(d.id, metric))
  const side = (pick, join) => (ranges.some(r => r === null || r[pick] === null || r[pick] === undefined)
    ? null
    : ranges.map(r => r[pick]).reduce(join))
  const minimum = side('minimum', (a, b) => Math.min(a, b))
  const maximum = side('maximum', (a, b) => Math.max(a, b))
  return {
    minimum,
    maximum,
    bounded: minimum !== null || maximum !== null,
    where: known.length === 1 ? known[0].name : `${known.length} devices`,
  }
}

const unitText = (unit) => (!unit ? '' : unitSticks(unit) ? unit : ` ${unit}`)

/** "−40 to 120 °C", "up to 120 °C", "from −40 °C". */
export function rangeWords(range, unit) {
  const { minimum, maximum } = range
  const u = unitText(unit)
  if (minimum !== null && maximum !== null) return `${minimum} to ${maximum}${u}`
  if (maximum !== null) return `up to ${maximum}${u}`
  if (minimum !== null) return `from ${minimum}${u}`
  return ''
}

// ------------------------------------------------------------------------------------------------
// Reading a line
// ------------------------------------------------------------------------------------------------

/** One line as a cursor sees it: its indent, whether it opens a list item, and the key it carries. */
function parseLine(raw) {
  // `[^\n]`, not `.`: a line that keeps a carriage return (text pasted from a file) is still a line.
  const m = /^( *)((?:- +|-$)?)([^\n]*)$/.exec(raw)
  const indent = m[1].length
  const dash = m[2] !== ''
  const rest = m[3]
  const k = /^([A-Za-z_][\w-]*):(?: +(.*?))?\s*$/.exec(rest)
  return {
    raw, indent, dash, rest,
    keyCol: indent + m[2].length,
    blank: raw.trim() === '',
    comment: !dash && rest.startsWith('#'),
    key: k ? k[1] : null,
    value: k ? (k[2] ?? '') : null,
  }
}

const isSkipped = (line) => line.blank || line.comment

/** The key a list sits under, for the list item that opens at line `D`; `''` for the file's own list; null if unknown. */
function listParentKey(lines, D) {
  const d = lines[D]
  for (let i = D - 1; i >= 0; i--) {
    const x = lines[i]
    if (isSkipped(x)) continue
    if (x.dash && x.indent === d.indent) continue
    if (x.indent > d.indent) continue
    if (x.indent === d.indent && !x.dash && x.key !== null && x.value === '') return x.key
    if (x.indent < d.indent) return x.key
    return null
  }
  return d.indent === 0 ? '' : null
}

/** The line at which the map line `L` belongs to opens (its `- `), or -1 when it is in no list item. */
function openingLine(lines, L) {
  const line = lines[L]
  if (line.dash) return L
  for (let i = L - 1; i >= 0; i--) {
    const x = lines[i]
    if (isSkipped(x)) continue
    if (x.dash && x.keyCol === line.keyCol) return i
    if (x.indent < line.keyCol) return -1
  }
  return -1
}

/** Which kind of map line `L` is in: the file's own, or the items of a list the model names; null for another or an unknown one. */
function mapKindAt(lines, L, model) {
  const D = openingLine(lines, L)
  if (D < 0) return null
  const parent = listParentKey(lines, D)
  if (parent === '') return model.rootKind
  return model.itemKind[parent] ?? null
}

/** The keys the map that opens at `D` already has, apart from the line `skip`. */
function siblingKeys(lines, D, skip) {
  const open = lines[D]
  const keys = new Set()
  for (let i = D; i < lines.length; i++) {
    const x = lines[i]
    if (i > D) {
      if (isSkipped(x)) continue
      if (x.indent < open.keyCol || (x.dash && x.indent === open.indent)) break
    }
    if (i !== skip && x.key !== null && x.keyCol === open.keyCol && (i === D || !x.dash)) keys.add(x.key)
  }
  return keys
}

/**
 * The map that opens at `D` as an object, parsed on its own: what the trigger names, for its type's
 * keys, the hover and the order of metrics. The line `skip` is being typed, so it is left out.
 */
function mapObject(lines, D, skip = -1) {
  const open = lines[D]
  const block = []
  for (let i = D; i < lines.length; i++) {
    const x = lines[i]
    if (i > D && !isSkipped(x) && (x.indent < open.keyCol || (x.dash && x.indent === open.indent))) break
    if (i === skip) { block.push(''); continue }
    block.push(i === D ? x.raw.replace(/^( *)(- +|-$)/, (_, sp, d) => sp + ' '.repeat(d.length)) : x.raw)
  }
  try {
    const doc = parseDocument(block.join('\n'), { prettyErrors: false })
    const value = doc.toJS()
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

const devicesOf = (object) => {
  const d = object?.device
  return (Array.isArray(d) ? d : [d]).filter(id => typeof id === 'string')
}

/** Where the cursor is, line by line: its line's text, and the lines of the text. */
function cursorLine(text, pos) {
  const lines = text.split('\n').map(parseLine)
  const L = text.slice(0, pos).split('\n').length - 1
  const start = pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1
  return { lines, L, start, col: pos - start }
}

// ------------------------------------------------------------------------------------------------
// Completion
// ------------------------------------------------------------------------------------------------

const describe = (kind, key, model, object) => propertyOf(kind, key, model, object)?.description

/** Whether a `oneOf` branch's `not` holds for these keys: every key it requires is there, or any of its `anyOf`'s. */
const forbids = (not, keys) => Boolean(not) && (
  ((not.required || []).length > 0 && not.required.every(k => keys.has(k)))
  || (not.anyOf || []).some(n => forbids(n, keys)))

/**
 * The branches of a definition's `oneOf` that a map with these keys still fits: an automation written
 * whole, with `triggers` and `actions`, or one made from a blueprint, with `use_blueprint` (0376).
 */
const branchesOf = (definition, keys) => (definition?.oneOf || []).filter(b => b && typeof b === 'object' && !forbids(b.not, keys))

/**
 * The keys a map must have: its definition's, and, where its `oneOf` is of shapes that rule each other
 * out (each with a `not`), those of the first shape its keys still fit, the schema listing the usual
 * one first: an automation is written whole until it says `use_blueprint`. A `oneOf` of alternatives,
 * as a threshold's `above` or `below`, makes neither required.
 */
const requiredOf = (kind, model, object, keys = new Set(Object.keys(object || {}))) => {
  const definition = definitionOf(kind, object, model)
  const required = new Set(definition?.required || [])
  const shape = branchesOf(definition, keys).find(b => b.not)
  for (const k of shape?.required || []) required.add(k)
  return required
}

/** A key the map cannot take beside the keys it has: every `oneOf` branch it still fits forbids it. */
const barredBy = (definition, keys) => {
  const live = branchesOf(definition, keys)
  return (key) => live.length > 0 && live.every(b => forbids(b.not, new Set([...keys, key])))
}

/** How well typed text matches a candidate: every word of it must be in the candidate. */
const matches = (typed, haystack) => {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  const lower = haystack.toLowerCase()
  return words.every(w => lower.includes(w))
}

const byStart = (typed) => (a, b) => {
  const sa = a.label.toLowerCase().startsWith(typed.toLowerCase()) ? 0 : 1
  const sb = b.label.toLowerCase().startsWith(typed.toLowerCase()) ? 0 : 1
  return sa - sb || (b.boost ?? 0) - (a.boost ?? 0) || a.label.localeCompare(b.label)
}

/** The most options one list offers. A site has many devices and metrics, and the person is typing to narrow them. */
export const MOST_OPTIONS = 50

function keyOptions(kind, siblings, typed, model, object) {
  const definition = definitionOf(kind, object, model)
  const props = definition.properties
  const present = new Set(siblings)
  const required = requiredOf(kind, model, object, present)
  // `use_blueprint` stands in place of `triggers`, `conditions` and `actions`: one or the others.
  const barred = barredBy(definition, present)
  return Object.keys(props)
    .filter(key => !present.has(key) && !barred(key))
    // One of `above` and `below`, never both.
    .filter(key => !(key === 'above' && present.has('below')) && !(key === 'below' && present.has('above')))
    .filter(key => key.startsWith(typed))
    .map((key, i) => ({
      label: key,
      type: 'property',
      detail: required.has(key) ? 'required' : key === 'above' || key === 'below' ? 'one of above, below' : undefined,
      info: describe(kind, key, model, object),
      apply: `${key}: `,
      boost: required.has(key) ? 10 - i * 0.01 : 0 - i * 0.01,
    }))
}

/** What a type of the kind does, by the value its type key is given: its definition's description. */
const typeWords = (kind, value, model) => model.kinds[kind]?.variants?.[value]?.description

function valueOptions(kind, key, typed, facts, object, model) {
  if (model.automations && kind === 'trigger' && key === 'device') {
    const taken = new Set(devicesOf(object))
    return facts.devices
      .filter(d => !d.archived && !taken.has(d.id) && matches(typed, `${d.name} ${d.place ?? ''} ${d.id}`))
      .map(d => ({ label: d.name, type: 'variable', detail: d.place ?? undefined, info: d.id, device: d }))
  }
  // A property the schema marks as naming a catalogue metric: any the site holds but a derived one,
  // which nothing publishes, and a number only where it says what a text one is. A trigger's `metric`
  // without the mark is a threshold's: a number.
  const marked = propertyOf(kind, key, model, object)
  if (marked?.['x-completes'] === 'metric') {
    return [...facts.metrics.values()]
      .filter(m => !m.derived && (m.measured || !marked['x-text-says']) && matches(typed, m.name))
      .map(m => ({ label: m.name, type: 'constant', detail: m.unit ?? undefined }))
  }
  if (model.automations && kind === 'trigger' && key === 'metric') {
    const reported = devicesOf(object).reduce((all, id) => new Set([...all, ...facts.modelledOf(id)]), new Set())
    return [...facts.metrics.values()]
      .filter(m => m.measured && matches(typed, m.name))
      .map(m => ({ label: m.name, type: 'constant', detail: m.unit ?? undefined, boost: reported.has(m.name) ? 99 : 0 }))
  }
  if (model.automations && kind === 'trigger' && key === 'for') {
    return HOLD_EXAMPLES.filter(h => h.startsWith(typed)).map(h => ({ label: h, type: 'text', detail: h === '0s' ? 'the default' : undefined }))
  }
  const own = schemaValues(kind, key, model, object)
  // A type says what it does; any other value, what its key is.
  const told = key === model.kinds[kind]?.tell
  // In the schema's order: severities run from the most serious down, and true comes before false.
  return own
    .map((v, i) => ({ label: v, type: 'enum', info: (told && typeWords(kind, v, model)) || describe(kind, key, model, object), boost: -i }))
    .filter(o => o.label.startsWith(typed))
}

/** A new item written from a definition's required keys, the first with its `const` value, which a type's label says too. */
function itemFromRequired(definition, kindName, pad, typed = false) {
  const keys = (definition.required || []).filter(k => k in (definition.properties || {}))
  if (keys.length === 0) return null
  const first = definition.properties[keys[0]]
  const value = 'const' in (first || {}) ? first.const : ''
  const lines = keys.map((k, i) => `${i === 0 ? '- ' : `${pad}  `}${k}: ${i === 0 ? value : ''}`)
  return {
    label: `- ${keys[0]}:${typed ? ` ${value}` : ''}`, type: 'keyword', detail: `a new ${kindName}`, info: definition.description,
    apply: lines.join('\n'), caret: keys.length > 1 ? keys[0] : undefined,
  }
}

/**
 * A whole new list item, offered under a key that holds a list of maps, written at the item's indent:
 * for a list of types, one for each type, the model's own snippet for it or one written from its
 * required keys; for any other list, the model's snippet for the key or the item's required keys.
 */
function itemOptions(parentKey, indent, model) {
  const pad = ' '.repeat(indent)
  const fromSnippet = (s) => ({ label: s.label, type: 'keyword', detail: s.detail, info: s.info, apply: s.apply(pad), caret: s.caret })
  const kindName = model.itemKind[parentKey]
  const kind = model.kinds[kindName]
  if (kind?.variants) {
    return Object.entries(kind.variants)
      .map(([name, definition]) => (model.snippets[parentKey]?.[name] ? fromSnippet(model.snippets[parentKey][name]) : itemFromRequired(definition, kindName, pad, true)))
      .filter(Boolean)
  }
  if (model.snippets[parentKey]?.apply) return [fromSnippet(model.snippets[parentKey])]
  const item = kind?.definition ? itemFromRequired(kind.definition, kindName, pad) : null
  return item ? [item] : []
}

/**
 * The completions at `pos`: `{ from, to, options }`, or null when there is nothing to offer. An option
 * is `{ label, type, detail?, info?, apply?, boost?, device? }`; `apply` is the text to put from
 * `from` to `to` (the label when it has none), and a device's option puts its id, with the comment
 * the page writes beside an id. The list is already narrowed to what was typed and capped.
 */
export function completionsAt(text, pos, facts, model = AUTOMATIONS_MODEL) {
  const { lines, L, start, col } = cursorLine(text, pos)
  const raw = lines[L].raw
  const before = raw.slice(0, col)
  const after = raw.slice(col)
  const b = parseLine(before)
  if (b.comment || /(^|\s)#/.test(b.rest)) return null

  // A value: `metric: Spin|`.
  const colon = b.key !== null ? before.indexOf(':', b.keyCol) : -1
  if (b.key !== null && colon >= 0) {
    if (before.length === colon + 1) return null
    const spaces = /^ */.exec(before.slice(colon + 1))[0].length
    const from = start + colon + 1 + spaces
    const kind = mapKindAt(lines, L, model)
    if (!kind) return null
    const typed = text.slice(from, pos)
    const restOfValue = after.replace(/\s+#.*$/, '').trimEnd()
    const D = openingLine(lines, L)
    const options = valueOptions(kind, b.key, typed, facts, mapObject(lines, D), model)
    return finish(options, from, pos + restOfValue.length, typed, /\s#/.test(after))
  }

  // A list item that is a device: `- 3f1c|` under `device:`.
  if (b.dash && b.key === null && /^[\w-]*$/.test(b.rest) && listParentKey(lines, L) === 'device') {
    const from = pos - b.rest.length
    const options = valueOptions('trigger', 'device', b.rest, facts, ownerOfDeviceList(lines, L), model)
    return finish(options, from, pos + after.replace(/\s+#.*$/, '').trimEnd().length, b.rest, /\s#/.test(after))
  }

  // A key, or a new list item.
  if (/^[\w-]*$/.test(b.rest)) {
    const word = /^[\w-]*/.exec(after)[0]
    const from = pos - b.rest.length
    const to = pos + word.length
    const previous = (() => { for (let i = L - 1; i >= 0; i--) if (!isSkipped(lines[i])) return lines[i]; return null })()
    // Under a key that holds a list of maps (`triggers:`) with nothing written yet: a whole new item.
    if (!b.dash && previous && previous.key !== null && previous.value === '' && model.itemKind[previous.key] && b.indent >= previous.indent) {
      const items = itemOptions(previous.key, b.indent, model).filter(o => o.label.startsWith(`- ${b.rest}`) || b.rest === '')
      if (items.length) return { from, to, options: items }
    }
    const kind = mapKindAt(lines, L, model)
    if (!kind) return null
    const D = openingLine(lines, L)
    const siblings = siblingKeys(lines, D, L)
    const options = keyOptions(kind, siblings, b.rest, model, mapObject(lines, D, L)).map(o => (after.startsWith(':') ? { ...o, apply: o.label } : o))
    return options.length ? { from, to, options } : null
  }
  return null
}

/** The line's list `device:` belongs to: the map object its key sits in. */
function ownerOfDeviceList(lines, L) {
  // The `device:` line above this item, and the map it is in.
  for (let i = L - 1; i >= 0; i--) {
    const x = lines[i]
    if (isSkipped(x)) continue
    if (x.dash && x.key === null) continue
    if (x.key === 'device') {
      const D = openingLine(lines, i)
      return D >= 0 ? mapObject(lines, D) : {}
    }
    break
  }
  return {}
}

/** Narrows, orders and caps the options, and gives a device's the comment the page writes beside an id. */
function finish(options, from, to, typed, commentAfter) {
  const narrowed = options
    .sort(byStart(typed))
    .slice(0, MOST_OPTIONS)
    .map(o => {
      if (!o.device) return o
      const label = deviceLabel(o.device)
      return { ...o, apply: commentAfter ? o.device.id : `${o.device.id} # ${label}` }
    })
  return narrowed.length ? { from, to, options: narrowed } : null
}

// ------------------------------------------------------------------------------------------------
// Hover
// ------------------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * What to say about the word under `pos`: `{ from, to, title, lines }`, or null. A key says what it
 * is; a type says what it does; a device's id says which device; a metric says its unit and valid
 * range on the trigger's devices; a threshold says the unit it is in and the same range.
 */
export function hoverAt(text, pos, facts, model = AUTOMATIONS_MODEL) {
  const { lines, L, start, col } = cursorLine(text, pos)
  const line = lines[L]
  if (line.comment || line.blank) return null
  const raw = line.raw
  const hash = /(^|\s)#/.exec(raw.slice(line.keyCol))
  const codeEnd = hash ? line.keyCol + hash.index + hash[1].length : raw.length

  // A device id on a list item of a `device:` list.
  if (line.dash && line.key === null && listParentKey(lines, L) === 'device') {
    const from = line.keyCol
    const to = from + raw.slice(from, codeEnd).trimEnd().length
    if (col < from || col > to) return null
    return deviceHover(raw.slice(from, to), facts, start + from, start + to)
  }
  if (line.key === null) return null

  const kind = mapKindAt(lines, L, model)
  if (!kind) return null
  const D = openingLine(lines, L)
  const object = mapObject(lines, D)
  const keyFrom = line.keyCol
  const keyTo = keyFrom + line.key.length
  if (col >= keyFrom && col <= keyTo) {
    const p = propertyOf(kind, line.key, model, object)
    if (!p) {
      const label = model.kinds[kind].label
      const article = /^[aeiou]/.test(label) ? 'an' : 'a'
      return { from: start + keyFrom, to: start + keyTo, title: line.key, lines: [`Not a key ${article} ${label} takes. The database refuses it.`] }
    }
    const required = requiredOf(kind, model, object).has(line.key)
    return { from: start + keyFrom, to: start + keyTo, title: `${line.key}${required ? ' (required)' : ''}`, lines: [p.description] }
  }

  const colon = raw.indexOf(':', keyTo)
  const valueFrom = colon + 1 + (/^ */.exec(raw.slice(colon + 1))[0].length)
  const valueTo = valueFrom + raw.slice(valueFrom, codeEnd).trimEnd().length
  if (valueTo <= valueFrom || col < valueFrom || col > valueTo) return null
  const value = raw.slice(valueFrom, valueTo)
  const span = { from: start + valueFrom, to: start + valueTo }
  const property = propertyOf(kind, line.key, model, object)

  // A type: what it does, or that the release has no such type.
  if (line.key === model.kinds[kind].tell) {
    const types = Object.keys(model.kinds[kind].variants).map(t => `\`${t}\``)
    const words = typeWords(kind, value, model) ?? `Not a ${model.kinds[kind].label} type. This release has ${types.join(', ')}.`
    return { ...span, title: value, lines: [words] }
  }
  if (model.automations && kind === 'trigger' && line.key === 'device') return deviceHover(value, facts, span.from, span.to)
  if (property?.['x-completes'] === 'metric') return { ...span, ...catalogueMetricHover(value, facts, property) }
  if (model.automations && kind === 'trigger' && line.key === 'metric') return { ...span, ...metricHover(value, facts, devicesOf(object)) }
  if (model.automations && kind === 'trigger' && (line.key === 'above' || line.key === 'below') && property) {
    const ids = devicesOf(object)
    const metric = typeof object.metric === 'string' ? object.metric : null
    const info = metric ? facts.metrics.get(metric) : null
    const out = [property.description]
    if (info) out.push(`Compared in ${info.unit ?? 'the metric\'s catalogue unit'}.`)
    const range = metric && ids.length ? widestRange(facts, ids, metric) : null
    if (range?.bounded) out.push(`Valid range on ${range.where}: ${rangeWords(range, info?.unit)}.`)
    return { ...span, title: `${line.key} ${value}`, lines: out }
  }
  if (model.automations && kind === 'trigger' && line.key === 'for' && property) return { ...span, title: `for ${value}`, lines: [property.description] }
  if (model.automations && kind === 'action' && line.key === 'severity' && property) return { ...span, title: value, lines: [property.description] }
  // In another schema a value says what its key is, from the schema; the automations' have said all they have to.
  const description = model.automations ? null : property?.description
  return description ? { ...span, title: `${line.key} ${value}`, lines: [description] } : null
}

/**
 * A catalogue metric a schema names: its unit, and what the file cannot do with it. A derived metric
 * says what its property's `x-derived-says` says, or what a device schema says when it has none; a
 * metric that is not a number, what its `x-text-says` says, where it has one.
 */
function catalogueMetricHover(name, facts, property) {
  const info = facts.metrics.get(name)
  if (!info) return { title: name, lines: ['Not in the metric catalogue. Register it on the Metrics page first.'] }
  if (info.derived) return { title: name, lines: [property?.['x-derived-says'] ?? 'A derived metric. Nothing publishes it, so a schema names it under derived_metrics.'] }
  if (!info.measured && property?.['x-text-says']) return { title: name, lines: [property['x-text-says']] }
  return { title: name, lines: [info.unit ? `Unit: ${info.unit}` : 'No unit in the catalogue.'] }
}

function deviceHover(token, facts, from, to) {
  const id = token.trim()
  if (!UUID.test(id)) return { from, to, title: id, lines: ['Not a device id. A device is named by its id: type its name and choose it from the list.'] }
  const d = facts.deviceById.get(id)
  if (!d) return { from, to, title: id, lines: ['No device has this id.'] }
  return { from, to, title: deviceLabel(d), lines: [d.archived ? 'This device is archived, so an automation cannot name it.' : id] }
}

function metricHover(name, facts, ids) {
  const info = facts.metrics.get(name)
  if (!info) return { title: name, lines: ['Not in the metric catalogue. Register it on the Metrics page first.'] }
  if (!info.measured) return { title: name, lines: ['Not a number, so it has no threshold to compare with.'] }
  const lines = [info.unit ? `Unit: ${info.unit}` : 'No unit in the catalogue.']
  const lacking = lacksWords(facts, ids, name)
  if (lacking) lines.push(lacking)
  const range = ids.length ? widestRange(facts, ids, name) : null
  if (range?.bounded) lines.push(`Valid range on ${range.where}: ${rangeWords(range, info.unit)}.`)
  else if (range) lines.push(`No valid range is set on ${range.where}'s schema.`)
  else lines.push('Name the device to see its valid range.')
  return { title: name, lines }
}

// ------------------------------------------------------------------------------------------------
// Marks
// ------------------------------------------------------------------------------------------------

/**
 * A warning for each threshold outside its metric's valid range on the devices the trigger names:
 * the range is a guide, so it is never an error. `{ from, to, severity: 'warning', message }`.
 */
export function rangeWarnings(text, facts) {
  const doc = parseDocument(text, { prettyErrors: false })
  if (doc.errors.length || !isSeq(doc.contents)) return []
  const out = []
  for (const automation of doc.contents.items) {
    const triggers = isMap(automation) ? automation.get('triggers', true) : null
    if (!isSeq(triggers)) continue
    for (const trigger of triggers.items) {
      if (!isMap(trigger)) continue
      const metric = trigger.get('metric')
      const ids = devicesOf(trigger.toJS(doc))
      for (const direction of ['above', 'below']) {
        const node = trigger.get(direction, true)
        if (!isScalar(node) || typeof node.value !== 'number' || typeof metric !== 'string' || ids.length === 0) continue
        const range = widestRange(facts, ids, metric)
        if (!range?.bounded) continue
        const unit = facts.metrics.get(metric)?.unit ?? null
        const value = node.value
        const words = rangeWords(range, unit)
        let message = null
        if (range.maximum !== null && value > range.maximum) {
          message = direction === 'above'
            ? `${value} is above the valid range on ${range.where} (${words}), so this trigger can never fire.`
            : `${value} is above the valid range on ${range.where} (${words}), so this trigger is always breached.`
        } else if (range.minimum !== null && value < range.minimum) {
          message = direction === 'below'
            ? `${value} is below the valid range on ${range.where} (${words}), so this trigger can never fire.`
            : `${value} is below the valid range on ${range.where} (${words}), so this trigger is always breached.`
        }
        if (message) out.push({ from: node.range[0], to: node.range[1], severity: 'warning', message })
      }
    }
  }
  return out
}

/** Which of a trigger's devices do not have a derived metric, in words, or null: "Lathe 3 does not have X: none of its schemas names it." */
function lacksWords(facts, ids, metric) {
  const names = ids.filter(id => facts.lacksDerived(id, metric)).map(id => facts.deviceById.get(id).name)
  if (names.length === 0) return null
  return names.length === 1
    ? `${names[0]} does not have ${metric}: none of its schemas names it.`
    : `${names.length} of its devices do not have ${metric}: none of their schemas names it (${names.slice(0, 3).join(', ')}${names.length > 3 ? ' and more' : ''}).`
}

/**
 * A warning for each threshold on a derived metric that a device of its trigger does not have. A new one
 * is refused by the database, and one saved already goes on, so here it is never an error.
 */
export function derivedWarnings(text, facts) {
  const doc = parseDocument(text, { prettyErrors: false })
  if (doc.errors.length || !isSeq(doc.contents)) return []
  const out = []
  for (const automation of doc.contents.items) {
    const triggers = isMap(automation) ? automation.get('triggers', true) : null
    if (!isSeq(triggers)) continue
    for (const trigger of triggers.items) {
      const node = isMap(trigger) ? trigger.get('metric', true) : null
      if (!isScalar(node) || typeof node.value !== 'string') continue
      // A metric marked as any but a derived one is refused on save when derived, and its hover says so.
      if (propertyOf('trigger', 'metric', AUTOMATIONS_MODEL, trigger.toJS(doc))?.['x-completes'] === 'metric') continue
      const lacking = lacksWords(facts, devicesOf(trigger.toJS(doc)), node.value)
      if (lacking) {
        out.push({ from: node.range[0], to: node.range[1], severity: 'warning',
          message: `${lacking} A trigger saved already goes on, and a new one is refused.` })
      }
    }
  }
  return out
}

/**
 * The refusals the database gave, as marks on the lines they name: `{ from, to, severity: 'error',
 * message }`, and its warnings (`warning: true`, checkMarks()) as `severity: 'warning'`.
 */
export function refusalMarks(text, reasons) {
  if (!reasons?.length) return []
  return locateReasons(parseAutomationsYaml(text), reasons)
    .map(r => ({ from: r.from, to: Math.max(r.to, r.from + 1), severity: r.warning ? 'warning' : 'error', message: r.message }))
}

/** The syntax errors of the text as marks. */
export function syntaxMarks(text) {
  const parsed = parseAutomationsYaml(text)
  return parsed.errors.map(e => ({
    from: Math.min(e.from, text.length),
    to: Math.min(Math.max(e.to, e.from + 1), text.length),
    severity: 'error',
    message: e.message,
  }))
}

/** Every mark for the text: a syntax error stands alone (nothing else can be read), else the refusals and the warnings. */
export function marksFor(text, facts, reasons, model = AUTOMATIONS_MODEL) {
  const syntax = syntaxMarks(text)
  if (syntax.length) return syntax
  // A threshold's warnings are the automations' alone: no other file has a trigger to compare with.
  return [...refusalMarks(text, reasons), ...(facts && model.automations ? [...rangeWarnings(text, facts), ...derivedWarnings(text, facts)] : [])]
}
