import { resolve } from 'node:path'
import { normalizePath } from 'vite'

/** The root main.jsx imports for every address but `/help`. */
export const APP_ROOT = resolve(import.meta.dirname, 'src/App.jsx')

/**
 * Vite plugin, build only. main.jsx imports its root through import(), so Vite's index.html names
 * the entry chunk and its imports alone, and the browser would learn of the App's chunk only once
 * the entry had run. This adds a `<link rel="modulepreload">` for the App's chunk and each chunk it
 * imports, and a style preload for their CSS, so they load with the page. A preload fetches and
 * never runs: the help window runs none of the App, so it restores no session.
 */
export function appPreload(appRoot = APP_ROOT) {
  let base = '/'
  return {
    name: 'app-preload',
    apply: 'build',
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle, chunk: entry }) {
        if (!bundle || !entry) return html
        const root = normalizePath(appRoot)
        const app = Object.values(bundle).find((c) => c.type === 'chunk' && c.moduleIds.some((id) => normalizePath(id) === root))
        if (!app) throw new Error(`app-preload: no chunk of this build holds ${appRoot}, so index.html cannot preload it`)
        // Static imports only: a lazy page's chunk loads when the page is opened.
        const imported = (chunk, seen) => {
          for (const file of chunk.imports) {
            if (seen.has(file) || bundle[file]?.type !== 'chunk') continue
            seen.add(file)
            imported(bundle[file], seen)
          }
          return seen
        }
        const hinted = imported(entry, new Set([entry.fileName]))
        const files = [...imported(app, new Set([app.fileName]))].filter((file) => !hinted.has(file))
        const styled = new Set([...hinted].flatMap((file) => [...(bundle[file].viteMetadata?.importedCss ?? [])]))
        const css = [...new Set(files.flatMap((file) => [...(bundle[file].viteMetadata?.importedCss ?? [])]))]
          .filter((file) => !styled.has(file))
        return [
          ...files.map((file) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: base + file }, injectTo: 'head' })),
          ...css.map((file) => ({ tag: 'link', attrs: { rel: 'preload', as: 'style', crossorigin: true, href: base + file }, injectTo: 'head' })),
        ]
      },
    },
  }
}
