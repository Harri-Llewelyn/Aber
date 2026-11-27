// The ESLint rule that refuses `using` as a name (scripts/lint/eslint.config.mjs). Semgrep's
// JavaScript parser can read the name as the start of a using declaration and skip the whole file,
// so no rule of `npm run scan:source` reads it. The rule holds in every folder lint:js reads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { loadEslint, REPO } from './load-eslint.mjs'

const { ESLint, config } = await loadEslint()
const eslint = new ESLint({ cwd: REPO, overrideConfigFile: true, overrideConfig: config })

/** The lines the rule refuses in `text`, linted as a new file `name` in `dir`: each an error. */
const refused = async (dir, name, text) => {
  const [result] = await eslint.lintText(text, { filePath: join(REPO, dir, name) })
  const found = result.messages.filter(m => m.ruleId === 'id-denylist')
  assert.ok(found.every(m => m.severity === 2), `${dir}: ${JSON.stringify(found)}`)
  return [...new Set(found.map(m => m.line))]
}

const NAMED = `import { using } from './metrics'
export const count = (using) => using.length
export function inUse (rows) {
  const using = rows.filter(r => r.on)
  return using
}
`

test('a variable, a parameter and an import named using are errors, and so is each use, wherever lint:js reads', async () => {
  for (const [dir, name] of [
    ['frontend/src/components/common', 'Fixture.jsx'], ['frontend/src/__tests__', 'fixture.test.jsx'],
    ['scripts', 'fixture.mjs'], ['scripts/lib', 'fixture.mjs'], ['forge/gateway-platform/appliance', 'fixture.mjs'],
    ['test-harness', 'fixture.mjs'],
  ]) {
    assert.deepEqual(await refused(dir, name, NAMED), [1, 2, 4, 5], dir)
  }
})

test('a property read by that name, and the word in a string or a comment, are not', async () => {
  const text = "// using the rows\nexport const label = (row) => `${row.using} using`\n"
  assert.deepEqual(await refused('frontend/src/components/common', 'Fixture.jsx', text), [])
})

test('one block holds the rule, for every file, and none turns it off', () => {
  const blocks = config.filter(block => block.rules && 'id-denylist' in block.rules)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].files, undefined)
  assert.deepEqual(blocks[0].rules['id-denylist'], ['error', 'using'])
})
