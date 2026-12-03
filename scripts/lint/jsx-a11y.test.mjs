// jsx-a11y's recommended rules in lint:js (scripts/lint/eslint.config.mjs): each is on for the
// dashboard, an error unless A11Y_WARN names it, and a warn rule keeps the options the plugin gives it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { loadEslint, REPO } from './load-eslint.mjs'
import { A11Y_WARN } from './eslint.config.mjs'

const { ESLint, config } = await loadEslint()
const eslint = new ESLint({ cwd: REPO, overrideConfigFile: true, overrideConfig: config })

const FIXTURE = `import React from 'react'

export function Fixture ({ onOpen }) {
  return (
    <div>
      <img src="plan.png" />
      <div className="row" onClick={onOpen}>Open</div>
      <span role="button" aria-pressed="maybe" tabIndex={0}>Toggle</span>
    </div>
  )
}
`

/** The jsx-a11y messages on `text`, linted as a new file in `dir`. */
const findings = async (dir, text = FIXTURE) => {
  const [result] = await eslint.lintText(text, { filePath: join(REPO, dir, 'Fixture.jsx') })
  return result.messages.filter(m => m.ruleId?.startsWith('jsx-a11y/')).map(m => [m.ruleId.slice(9), m.severity, m.line])
}

test('an image with no alt text and an ARIA value its role does not take are errors', async () => {
  const found = await findings('frontend/src/components/common')
  assert.deepEqual(found.filter(([rule]) => ['alt-text', 'aria-proptypes'].includes(rule)),
    [['alt-text', 2, 6], ['aria-proptypes', 2, 8]], JSON.stringify(found))
})

test('a click handler on a div no keyboard reaches is a warning while A11Y_WARN names its rules', async () => {
  const found = await findings('frontend/src/pages')
  for (const rule of ['click-events-have-key-events', 'no-static-element-interactions']) {
    assert.ok(A11Y_WARN.includes(rule), rule)
    assert.deepEqual(found.filter(([r]) => r === rule), [[rule, 1, 7]], JSON.stringify(found))
  }
})

test('every recommended rule is on for the dashboard, an error unless it is a warn rule, with its options', async () => {
  const block = config.find(c => c.plugins?.['jsx-a11y'])
  const a11y = block.plugins['jsx-a11y']
  const recommended = Object.entries(a11y.flatConfigs.recommended.rules)
  for (const [rule, setting] of recommended) {
    const [level, ...options] = [].concat(setting)
    const [ours, ...ourOptions] = [].concat(block.rules[rule])
    if (level === 'off') { assert.equal(ours, 'off', rule); continue }
    assert.equal(ours, A11Y_WARN.includes(rule.slice(9)) ? 'warn' : 'error', rule)
    assert.deepEqual(ourOptions, options, rule)
  }
  for (const rule of A11Y_WARN) {
    assert.ok(recommended.some(([r, s]) => r === `jsx-a11y/${rule}` && [].concat(s)[0] !== 'off'), `${rule} is not one of the recommended rules`)
  }
  assert.deepEqual(block.files, ['frontend/**/*.{js,jsx}'])
})
