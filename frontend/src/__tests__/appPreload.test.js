/**
 * The built index.html preloads the App's chunk and the chunks it imports (appPreload.js), so they
 * load with the page instead of once the entry chunk has run. Only preloads: a preload fetches and
 * never runs, so the help window, which shares the index page, still runs none of the App
 * (helpWindowRoot.test.jsx).
 */
import { describe, it, expect } from 'vitest'
import { APP_ROOT, appPreload } from '../../appPreload.js'
import viteConfig from '../../vite.config.js'

const chunk = (fileName, { imports = [], modules = [], css = [] } = {}) => ({
  type: 'chunk', fileName, imports, moduleIds: modules, viteMetadata: { importedCss: new Set(css) },
})

// The shape `vite build` gives: the entry imports the App and the help window through import(),
// and the App imports the entry back, as it does for what main.jsx shares with it.
const bundle = (app = chunk('assets/App-a.js', {
  imports: ['assets/index-e.js', 'assets/format-f.js', 'assets/ActionButton-b.js'],
  modules: [APP_ROOT.replace(/\\/g, '/')],
  css: ['assets/App-s.css'],
})) => Object.fromEntries([
  chunk('assets/index-e.js', { imports: ['assets/format-f.js'], modules: ['/app/src/main.jsx'], css: ['assets/index-c.css'] }),
  chunk('assets/format-f.js'),
  app,
  chunk('assets/ActionButton-b.js', { imports: ['assets/Tooltip-t.js'] }),
  chunk('assets/Tooltip-t.js'),
  chunk('assets/HelpWindow-h.js', { imports: ['assets/Tooltip-t.js', 'assets/index-e.js'] }),
  chunk('assets/DevicesTab-d.js', { imports: ['assets/ActionButton-b.js', 'assets/deviceStatus-s.js'] }),
  chunk('assets/deviceStatus-s.js'),
  { type: 'asset', fileName: 'assets/help-x.json' },
].map((c) => [c.fileName, c]))

const run = (files, { base = '/' } = {}) => {
  const plugin = appPreload()
  plugin.configResolved({ base })
  return plugin.transformIndexHtml.handler('<html></html>', { bundle: files, chunk: files['assets/index-e.js'] })
}

describe('the App preload in the built index page', () => {
  it("names the App's chunk and each chunk it imports, and nothing the entry already names", () => {
    const tags = run(bundle())
    expect(tags.filter((t) => t.attrs.rel === 'modulepreload').map((t) => t.attrs.href))
      .toEqual(['/assets/App-a.js', '/assets/ActionButton-b.js', '/assets/Tooltip-t.js'])
    expect(tags.filter((t) => t.attrs.rel === 'preload')).toEqual([
      { tag: 'link', attrs: { rel: 'preload', as: 'style', crossorigin: true, href: '/assets/App-s.css' }, injectTo: 'head' },
    ])
  })

  it('preloads and never runs: no script tag, and no stylesheet that would apply to the help window', () => {
    const tags = run(bundle())
    expect(tags.every((t) => t.tag === 'link' && ['modulepreload', 'preload'].includes(t.attrs.rel))).toBe(true)
    expect(tags.every((t) => t.injectTo === 'head' && t.attrs.crossorigin === true)).toBe(true)
  })

  it("leaves a lazy page's chunks and the help window's own chunk to load when they are opened", () => {
    const hrefs = run(bundle()).map((t) => t.attrs.href)
    for (const file of ['DevicesTab-d.js', 'deviceStatus-s.js', 'HelpWindow-h.js', 'help-x.json']) {
      expect(hrefs).not.toContain(`/assets/${file}`)
    }
  })

  it('adds nothing where the App is in the entry chunk already', () => {
    const files = bundle()
    delete files['assets/App-a.js']
    files['assets/index-e.js'].moduleIds.push(APP_ROOT)
    expect(run(files)).toEqual([])
  })

  it('stops the build when no chunk holds App.jsx, rather than ship an index page that waits for it', () => {
    const files = bundle(chunk('assets/App-a.js', { modules: ['/app/src/Other.jsx'] }))
    expect(() => run(files)).toThrow(/no chunk of this build holds .*App\.jsx/)
  })

  it('runs in a build only, and leaves an index page with no bundle alone', () => {
    const plugin = appPreload()
    expect(plugin.apply).toBe('build')
    expect(plugin.transformIndexHtml.order).toBe('post')
    expect(plugin.transformIndexHtml.handler('<html></html>', {})).toBe('<html></html>')
  })

  it("is one of vite.config.js's plugins", async () => {
    const config = await viteConfig({ command: 'serve', mode: 'test' })
    expect(config.plugins.flat().map((p) => p?.name)).toContain('app-preload')
  })
})
