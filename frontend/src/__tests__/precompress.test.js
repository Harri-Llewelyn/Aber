/**
 * The .gz files the image build writes beside the built ones, which nginx sends with gzip_static
 * (frontend/precompress.mjs, nginx.conf).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { COMPRESSED_EXTENSIONS, NEVER_COMPRESSED, precompress } from '../../precompress.mjs'

let dir = null
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null })

/** A built tree: `{ path: contents }`, written under a new directory. */
function built(files) {
  dir = mkdtempSync(join(tmpdir(), 'precompress-'))
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), contents)
  }
  return dir
}

const text = (word) => `${word} `.repeat(400)

describe('precompress', () => {
  it('writes a .gz beside each built text file, at any depth, that unzips to the file', () => {
    const root = built({
      'index.html': text('<p>'), 'assets/index-abc.js': text('let'), 'assets/index-abc.css': text('a{}'),
      'assets/help-abc.json': text('"x",'), 'favicon.svg': text('<g/>'), 'json-schema/a/b.json': text('{}'),
    })
    const written = precompress(root)
    expect(written.map((f) => f.file).sort()).toEqual([
      'assets/help-abc.json', 'assets/index-abc.css', 'assets/index-abc.js', 'favicon.svg', 'index.html', 'json-schema/a/b.json',
    ])
    for (const { file, size, gzipped } of written) {
      const source = readFileSync(join(root, file))
      expect(gunzipSync(readFileSync(join(root, `${file}.gz`))).equals(source), file).toBe(true)
      expect(gzipped).toBeLessThan(size)
    }
  })

  it('leaves config.js whole, since the chart mounts its own over it and a .gz would be sent instead', () => {
    expect(NEVER_COMPRESSED).toEqual(['config.js'])
    const root = built({ 'config.js': text('window.x=1;'), 'assets/index-abc.js': text('let') })
    precompress(root)
    expect(existsSync(join(root, 'config.js.gz'))).toBe(false)
    expect(existsSync(join(root, 'assets/index-abc.js.gz'))).toBe(true)
  })

  it('leaves binary files, and a file the .gz would not make smaller', () => {
    expect(COMPRESSED_EXTENSIONS).toEqual(['.js', '.css', '.html', '.json', '.svg'])
    const root = built({ 'assets/font.woff2': text('w'), 'decoders/d.wasm': text('w'), 'assets/tiny.js': 'a' })
    expect(precompress(root)).toEqual([])
    expect(existsSync(join(root, 'assets/tiny.js.gz'))).toBe(false)
  })

  it('writes the same files when run twice', () => {
    const root = built({ 'assets/index-abc.js': text('let') })
    const first = precompress(root)
    expect(precompress(root)).toEqual(first)
  })
})
