import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { constants, gzipSync } from 'node:zlib'

/**
 * Writes `<file>.gz` beside every built text file under a directory, for nginx's `gzip_static`
 * (nginx.conf), so the server compresses nothing per request. The Dockerfile runs it over `dist`
 * after the build. A file whose .gz would be no smaller keeps none.
 */
export const COMPRESSED_EXTENSIONS = ['.js', '.css', '.html', '.json', '.svg']

/**
 * Paths under the web root the chart mounts its own file over (templates/apps/frontend.yaml). A
 * .gz beside one would be sent in place of the mounted file, so none is written.
 */
export const NEVER_COMPRESSED = ['config.js']

/** Compresses `dir` in place; returns `{ file, size, gzipped }` for each .gz it wrote. */
export function precompress(dir) {
  const written = []
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !COMPRESSED_EXTENSIONS.includes(extname(entry.name))) continue
    const path = join(entry.parentPath, entry.name)
    const file = relative(dir, path).split(sep).join('/')
    if (NEVER_COMPRESSED.includes(file)) continue
    const source = readFileSync(path)
    const gzipped = gzipSync(source, { level: constants.Z_BEST_COMPRESSION })
    if (gzipped.length >= source.length) continue
    writeFileSync(`${path}.gz`, gzipped)
    written.push({ file, size: source.length, gzipped: gzipped.length })
  }
  return written
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2]
  if (!dir) {
    console.error('usage: node precompress.mjs <dir>')
    process.exit(2)
  }
  const written = precompress(dir)
  const total = (key) => written.reduce((sum, f) => sum + f[key], 0)
  console.log(`precompress: ${written.length} files, ${Math.round(total('size') / 1000)} kB to ${Math.round(total('gzipped') / 1000)} kB gzipped`)
}
