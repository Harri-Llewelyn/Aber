/**
 * axe-core over what a component test rendered: `await expectNoAxeViolations(container, 'Modal')`.
 *
 * It reads the markup, as the browser builds it in jsdom: names, roles, labels, ARIA. It cannot say
 * whether the page makes sense to someone using a screen reader, so it is not an audit.
 *
 * Rules jsdom cannot judge are off, each with its reason. A component with violations that are not
 * fixed yet names them in KNOWN_VIOLATIONS, and a known one that no longer fires fails the test, so
 * the entry goes once it is fixed.
 */
import axe from 'axe-core'

/** Off for every render. */
const OFF = {
  // jsdom computes no colours and no layout. themeContrast.test.js holds the theme's contrast instead.
  'color-contrast': { enabled: false },
  // A component is rendered alone, not as a page: the page's landmarks are the shell's.
  region: { enabled: false },
}

/**
 * Violations a render has that are not fixed yet: `{ Modal: { 'rule-id': 'what it finds' } }`, by the
 * name the test passes. Each is in an issue that fixes it, and goes once its rule stops firing. The
 * shared components have none.
 */
export const KNOWN_VIOLATIONS = Object.freeze({})

const said = (violation) => `${violation.id}: ${violation.help} (${violation.nodes.map((n) => n.target.join(' ')).join('; ')})`

/**
 * Runs axe over `container` and expects no violation but those KNOWN_VIOLATIONS names for
 * `component`, each of which must still fire.
 */
export async function expectNoAxeViolations(container, component) {
  const known = Object.keys(KNOWN_VIOLATIONS[component] || {})
  const results = await axe.run(container, { rules: OFF, resultTypes: ['violations'] })
  const found = results.violations.map((v) => v.id)
  const unknown = results.violations.filter((v) => !known.includes(v.id))
  if (unknown.length) throw new Error(`axe finds in ${component}:\n${unknown.map(said).join('\n')}`)
  const fixed = known.filter((id) => !found.includes(id))
  if (fixed.length) throw new Error(`axe no longer finds ${fixed.join(', ')} in ${component}: take them off KNOWN_VIOLATIONS`)
}
