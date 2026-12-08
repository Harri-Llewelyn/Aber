import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { HELP_FILES, helpTitle, pageHelpFile } from '../help/index'
import { TABS } from '../navigation'

/**
 * Every file of help/, in every folder, has a title: the panel's, the breadcrumb's last crumb and the
 * help window's tab. It is the file's leading `# ` heading, or the page's name for a page's own help.
 * A file with neither would be titled by its key, such as `pages/built-in-alerts`.
 */

const HELP = path.resolve(__dirname, '../../../help')
const onDisk = fs.readdirSync(HELP, { recursive: true })
  .map(f => String(f).replaceAll('\\', '/'))
  .filter(f => f.endsWith('.md'))
  .map(f => f.slice(0, -'.md'.length))
  .sort()

const pageFiles = new Set(TABS.map(t => pageHelpFile(t.id)))

describe('help titles', () => {
  it('reads every Markdown file of help/, in every folder', () => {
    expect(Object.keys(HELP_FILES).sort()).toEqual(onDisk)
  })

  it.each(onDisk)('%s has a title of its own, or is the help of a page', (file) => {
    expect(Boolean(HELP_FILES[file]?.title) || pageFiles.has(file), `help/${file}.md starts with no \`# \` title`).toBe(true)
    expect(helpTitle(file)).not.toBe(file)
  })

  it('titles the Built-in tab’s help, which is no page’s', () => {
    expect(helpTitle('pages/built-in-alerts')).toBe('Built-in alerts')
  })
})
