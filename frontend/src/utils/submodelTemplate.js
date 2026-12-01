/**
 * The one reader of an AAS submodel template: a template's JSON, read into one row per element, as
 * `idta_template_elements` and `site_template_elements` hold them. scripts/generate-idta-template.mjs
 * seeds IDTA's templates with it, and the Templates tab's Add Template reads a site's file with it, over
 * the environment utils/aasReader.js returns. So a seeded template and an added one are read by the same
 * rules, and a file this does not read is refused with the element it stops at.
 *
 * NO DICTIONARY TEXT. A template cites IEC CDD and ECLASS for most of its concepts, and its file carries
 * their definitions as ConceptDescriptions. An element's description can quote one too. Those texts are
 * the dictionaries', not the template's: `withoutDictionaryText()` takes them out, and `templateRows()`
 * refuses a file that still has one. The identifiers stay, because an identifier is only a value.
 */

// With the extension: scripts/lib/idta-template.mjs imports this file in Node.
import { inferSemanticIdType } from './standards.js'

/** The AAS V3 submodel element types a row may have. The tables' CHECKs list the same. */
export const MODEL_TYPES = [
  'AnnotatedRelationshipElement', 'BasicEventElement', 'Blob', 'Capability', 'Entity', 'File',
  'MultiLanguageProperty', 'Operation', 'Property', 'Range', 'ReferenceElement', 'RelationshipElement',
  'SubmodelElementCollection', 'SubmodelElementList'
]

/** How many of an element its parent may hold, as a template's cardinality qualifier says it. */
export const CARDINALITIES = ['One', 'ZeroToOne', 'ZeroToMany', 'OneToMany']

/** The qualifier types templates name it by: `SMT/Cardinality` now, the others in older files. */
const CARDINALITY_QUALIFIERS = ['SMT/Cardinality', 'Cardinality', 'Multiplicity']

/** A qualifier whose text is part of what the template says of the element. */
const CONSTRAINT_QUALIFIER = 'Constraint'

/** Qualifiers left out: a rule for filling in further ids, and a remark to the template's own authors. */
const UNREAD_QUALIFIERS = ['Select', 'Comment']

/** What the AASX Package Explorer writes where nobody wrote a definition. */
const EMPTY_TEXT = 'EMPTY'

/** An identifier IEC CDD (0112) or ECLASS (0173) issued: an IRDI, or a web address that ends in one. */
const isDictionaryId = (id) => id.split('/').some((part, at, parts) => part.startsWith('0173-') || (part === '0112' && at < parts.length - 1))

const ID_SHORT = /^[A-Za-z][A-Za-z0-9_-]*$/

/** Whitespace collapsed: a row is one line of SQL, which the digest and every diff rely on. */
const collapse = (value) => String(value).replace(/\s+/g, ' ').trim()

/** The English text of a list of language strings, its parts joined. Null when it has none. */
export function englishText(strings) {
  const parts = (strings ?? [])
    .filter(({ language }) => language === 'en' || String(language).startsWith('en-'))
    .map(({ text }) => collapse(text ?? ''))
    .filter(Boolean)
  return parts.length ? parts.join(' ') : null
}

/** An IRI or an IRDI, by the dashboard's rule. Anything else stops the read, so a new kind is decided on. */
export function semanticIdType(id) {
  const type = inferSemanticIdType(id)
  if (type !== 'IRI' && type !== 'IRDI') throw new Error(`${id} is neither an IRI nor an IRDI`)
  return type
}

/** The one value of a reference. Null for no reference; a reference this does not read stops the read. */
function globalReference(reference, where) {
  if (reference === undefined || reference === null) return null
  const keys = reference.keys ?? []
  if (reference.type !== 'ExternalReference' || keys.length !== 1 || keys[0].type !== 'GlobalReference') {
    throw new Error(`${where}: a reference that is not one GlobalReference: ${JSON.stringify(reference)}`)
  }
  return collapse(keys[0].value)
}

/** The ConceptDescriptions of a template whose text an IEC CDD or ECLASS dictionary issued. */
export function dictionaryConcepts(environment) {
  return (environment.conceptDescriptions ?? []).filter((concept) =>
    isDictionaryId(concept.id ?? '') ||
    (concept.isCaseOf ?? []).some((reference) => (reference.keys ?? []).some(({ value }) => isDictionaryId(value ?? ''))))
}

/** A sentence in which an element's description quotes a dictionary's definition of its concept. */
const QUOTED_DEFINITION = /(?:Note: )?as per (?:ECLASS|IEC CDD) definition\b[^.]*\.?/gi

/** The elements' texts that quote one. */
export function quotedDefinitions(environment) {
  const found = []
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit)
    else if (value && typeof value === 'object') {
      if (typeof value.text === 'string') found.push(...(value.text.match(QUOTED_DEFINITION) ?? []))
      Object.values(value).forEach(visit)
    }
  }
  visit(environment.submodels ?? [])
  return found
}

/** `value` with those sentences taken out of its texts, and everything else as it was. */
function withoutQuotes(value) {
  if (Array.isArray(value)) return value.map(withoutQuotes)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, held]) =>
    [key, key === 'text' && typeof held === 'string' && held.match(QUOTED_DEFINITION)
      ? held.replace(QUOTED_DEFINITION, '').trim() : withoutQuotes(held)]))
}

/** The template without those ConceptDescriptions and those sentences; everything else as it was. */
export function withoutDictionaryText(environment) {
  const issued = new Set(dictionaryConcepts(environment))
  return {
    ...environment,
    ...(environment.submodels ? { submodels: withoutQuotes(environment.submodels) } : {}),
    conceptDescriptions: (environment.conceptDescriptions ?? []).filter((concept) => !issued.has(concept))
  }
}

/** The elements inside one, by its type. A type that nests in a way this does not read stops the read. */
function childrenOf(element, path) {
  switch (element.modelType) {
    case 'SubmodelElementCollection':
    case 'SubmodelElementList':
      return element.value ?? []
    case 'Entity':
      return element.statements ?? []
    case 'AnnotatedRelationshipElement':
      return element.annotations ?? []
    case 'Operation':
      for (const variables of ['inputVariables', 'outputVariables', 'inoutputVariables']) {
        if ((element[variables] ?? []).length) throw new Error(`${path}: an Operation's ${variables} are not read`)
      }
      return []
    default:
      return []
  }
}

/**
 * What the value of an element is: a Property's or a Range's XSD type, the type of a list's items
 * (with theirs, for a list of Properties or Ranges), or a File's or a Blob's content type.
 */
function valueTypeOf(element) {
  switch (element.modelType) {
    case 'Property':
    case 'Range':
      return element.valueType ?? null
    case 'SubmodelElementList':
      return [element.typeValueListElement,
        ['Property', 'Range'].includes(element.typeValueListElement) ? element.valueTypeListElement : null]
        .filter(Boolean).join(' ') || null
    case 'File':
    case 'Blob':
      return element.contentType || null
    default:
      return null
  }
}

/** A sample in quotation marks loses them: they are the template's way of writing a sample. */
const unquoted = (text) => (/^".+"$/.test(text) ? text.slice(1, -1) : text)

/**
 * The example a template gives for an element's value: a Property's or a File's value, the English of a
 * multi-language one (else its first language), or a Range's ends. A reference has none: the one in a
 * template points into the sample environment it was drawn from.
 */
function exampleOf(element) {
  const text = (value) => (value === undefined || value === null || collapse(value) === '' ? null : unquoted(collapse(value)))
  switch (element.modelType) {
    case 'Property':
    case 'File':
      return text(element.value)
    case 'MultiLanguageProperty':
      return text(englishText(element.value) ?? element.value?.[0]?.text)
    case 'Range':
      return element.min === undefined && element.max === undefined
        ? null : `${text(element.min) ?? ''}..${text(element.max) ?? ''}`
    default:
      return null
  }
}

function cardinalityOf(element, path) {
  const known = [...CARDINALITY_QUALIFIERS, CONSTRAINT_QUALIFIER, ...UNREAD_QUALIFIERS]
  const unknown = (element.qualifiers ?? []).find(({ type }) => !known.includes(type))
  if (unknown) throw new Error(`${path}: the qualifier ${JSON.stringify(unknown.type)} is not read`)
  const stated = (element.qualifiers ?? []).filter(({ type }) => CARDINALITY_QUALIFIERS.includes(type))
  if (stated.length === 0) return null
  if (stated.length > 1) throw new Error(`${path}: ${stated.length} cardinalities`)
  if (!CARDINALITIES.includes(stated[0].value)) {
    throw new Error(`${path}: the cardinality ${JSON.stringify(stated[0].value)} is not one of ${CARDINALITIES.join(', ')}`)
  }
  return stated[0].value
}

/** One text of several sentences: each part ends as a sentence before the next. */
const joined = (parts) => parts.reduce((text, part) => (text === '' ? part : `${text}${/[.!?]$/.test(text) ? ' ' : '. '}${part}`), '') || null

/**
 * A template's rows: `{ templateId, rows }`, one row per element in document order, an element before
 * what is inside it. `path` is the AAS API's idShortPath, with a dot into a collection and `[n]` into a
 * list, so it names one element however often an idShort repeats.
 *
 * `definition` is what the template itself says of the element, in English: its concept's definition
 * where the file keeps one, the element's description, and a `Constraint` qualifier. `samples` are texts
 * the file uses as a filler where a definition would be.
 */
export function templateRows(environment, { samples = [] } = {}) {
  const submodels = environment.submodels ?? []
  if (submodels.length !== 1 || submodels[0].kind !== 'Template') {
    throw new Error(`expected one submodel of kind Template, found ${submodels.map(({ kind }) => kind ?? 'no kind').join(', ') || 'none'}`)
  }
  const issued = dictionaryConcepts(environment)
  if (issued.length) {
    throw new Error(
      `the file carries the text of ${issued.length} IEC CDD or ECLASS concept(s), such as ${issued[0].id}. Vendor it with --vendor, which leaves them out`
    )
  }
  const quoted = quotedDefinitions(environment)
  if (quoted.length) {
    throw new Error(`the file quotes ${quoted.length} IEC CDD or ECLASS definition(s) in its elements' texts. Vendor it with --vendor, which leaves them out`)
  }
  const templateId = globalReference(submodels[0].semanticId, 'the submodel')
  if (!templateId) throw new Error('the submodel has no semanticId, which is the template id')

  const fillers = [EMPTY_TEXT, ...samples]
  const said = (strings) => {
    const text = englishText(strings)
    return text === null || fillers.includes(text) ? null : text
  }
  const defined = new Map()
  for (const concept of environment.conceptDescriptions ?? []) {
    const content = (concept.embeddedDataSpecifications ?? []).map(({ dataSpecificationContent }) => dataSpecificationContent)
      .find((data) => data?.modelType === 'DataSpecificationIec61360')
    const text = said(content?.definition)
    if (text !== null) defined.set(concept.id, text)
  }

  const rows = []
  const seen = new Set()
  const visit = (element, parent, index) => {
    const inList = parent?.modelType === 'SubmodelElementList'
    const where = `${parent?.path ?? '(top)'}${inList ? `[${index}]` : `.${element.idShort}`}`
    if (!inList && !ID_SHORT.test(element.idShort ?? '')) throw new Error(`${where}: the idShort ${JSON.stringify(element.idShort)} is not one`)
    if (!MODEL_TYPES.includes(element.modelType)) throw new Error(`${where}: the model type ${JSON.stringify(element.modelType)} is not read`)
    const path = parent === null ? element.idShort : inList ? `${parent.path}[${index}]` : `${parent.path}.${element.idShort}`
    if (seen.has(path)) throw new Error(`${path}: two elements have this path`)
    seen.add(path)

    const semanticId = globalReference(element.semanticId, path)
    const description = said(element.description)
    const concept = semanticId === null ? null : defined.get(semanticId) ?? null
    const constraints = (element.qualifiers ?? []).filter(({ type }) => type === CONSTRAINT_QUALIFIER).map(({ value }) => collapse(value ?? ''))
    rows.push({
      path,
      parent_path: parent?.path ?? null,
      ordinal: rows.length + 1,
      id_short: element.idShort ?? null,
      model_type: element.modelType,
      value_type: valueTypeOf(element),
      semantic_id: semanticId,
      semantic_id_type: semanticId === null ? null : semanticIdType(semanticId),
      supplemental_semantic_ids: (element.supplementalSemanticIds ?? []).map((reference) => {
        const id = globalReference(reference, path)
        semanticIdType(id)
        return id
      }),
      cardinality: cardinalityOf(element, path),
      definition: joined([...new Set([concept, description, ...constraints].filter(Boolean))]),
      example_value: exampleOf(element)
    })
    childrenOf(element, path).forEach((child, at) => visit(child, { path, modelType: element.modelType }, at))
  }
  ;(submodels[0].submodelElements ?? []).forEach((element, at) => visit(element, null, at))
  if (rows.length === 0) throw new Error('the template has no elements')
  return { templateId, rows }
}

/** The most elements a template the site adds may have. add_site_template() (0353) refuses more. */
export const MAX_SITE_TEMPLATE_ELEMENTS = 5000

/** `AssetInterfacesDescription` as words: `Asset Interfaces Description`. */
const spaced = (idShort) => String(idShort || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')

/**
 * A template a site adds, from the environments of its file (utils/aasReader.js): its one submodel of kind
 * Template read by `templateRows()`, with the IEC CDD and ECLASS texts taken out first, as the seed takes them
 * out. Answers `{ templateId, rows, name, number, version, dictionaryTexts }`: the name, IDTA number and
 * version are what the file suggests, for the person to correct, and `dictionaryTexts` how many texts were
 * taken out. A file this does not read throws, with the element it stops at.
 */
export function siteTemplateOf(environments, { fileName = '' } = {}) {
  const all = (Array.isArray(environments) ? environments : [environments]).filter(Boolean)
  const submodels = all.flatMap(environment => environment.submodels ?? [])
  const templates = submodels.filter(submodel => submodel?.kind === 'Template')
  if (templates.length === 0) {
    throw new Error(submodels.length === 0
      ? 'The file holds no submodel, so it holds no template.'
      : 'The file holds no submodel of kind Template. A submodel template is one; an instance of it is not.')
  }
  if (templates.length > 1) {
    throw new Error(`The file holds ${templates.length} submodel templates (${templates.map(t => t.idShort).join(', ')}). Add them one file at a time.`)
  }
  const environment = { submodels: templates, conceptDescriptions: all.flatMap(e => e.conceptDescriptions ?? []) }
  const dictionaryTexts = dictionaryConcepts(environment).length + quotedDefinitions(environment).length
  let read
  try {
    read = templateRows(withoutDictionaryText(environment))
  } catch (error) {
    throw new Error(`The template cannot be read: ${error.message}.`)
  }
  if (read.rows.length > MAX_SITE_TEMPLATE_ELEMENTS) {
    throw new Error(`The template has ${read.rows.length} elements, and a template the site adds may have at most ${MAX_SITE_TEMPLATE_ELEMENTS}.`)
  }
  if (inferSemanticIdType(read.templateId) !== 'IRI') {
    throw new Error(`The template's id, ${read.templateId}, is not an IRI. A submodel template is named by one.`)
  }

  const [template] = templates
  // IDTA names a release in its file's name (IDTA 02017-1-0-1) and its specification in the template's
  // administration (https://admin-shell.io/idta-02006-3-0).
  const released = /idta[\s_-]?(\d{5})[\s_-](\d+)[\s_-](\d+)(?:[\s_-](\d+))?/i.exec(fileName)
  const specified = /idta-(\d{5})/i.exec(String(template.administration?.templateId ?? ''))
  const number = released?.[1] ?? specified?.[1]
  const administered = [template.administration?.version, template.administration?.revision]
    .filter(part => part !== undefined && part !== null && String(part).trim() !== '').map(part => String(part).trim())
  return {
    ...read,
    name: englishText(template.displayName) ?? spaced(template.idShort),
    number: number ? `IDTA ${number}` : '',
    version: released ? released.slice(2).filter(Boolean).join('.') : administered.join('.'),
    dictionaryTexts
  }
}
