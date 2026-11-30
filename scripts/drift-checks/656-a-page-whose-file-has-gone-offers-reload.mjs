import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 656. A page whose file has gone since the tab opened offers Reload, as frontend/README.md says. main.jsx
// watches for Vite's vite:preloadError before the first render, and the watcher never prevents its
// default, which would resolve the import to undefined. NewerVersionBoundary encloses the page area's
// Suspense in App.jsx, and the 3D viewer offers the same Reload. /config.js sets one Cache-Control:
// nginx's `expires` would add a second.
// -------------------------------------------------------------------------------------------------
const code = (src) => src.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');

export default function check() {
  const wrong = [];

  const main = code(read('frontend/src/main.jsx'));
  const watch = main.indexOf('watchChunkLoadErrors()');
  if (watch === -1 || watch > main.indexOf('createRoot(')) wrong.push('main.jsx does not call watchChunkLoadErrors() before createRoot()');

  const watcher = code(read('frontend/src/utils/chunkLoadErrors.js'));
  if (!watcher.includes("'vite:preloadError'")) wrong.push('utils/chunkLoadErrors.js does not listen for vite:preloadError');
  if (watcher.includes('preventDefault')) wrong.push('utils/chunkLoadErrors.js prevents the default, so a failed import resolves to undefined');

  const app = code(read('frontend/src/App.jsx'));
  const area = app.slice(app.indexOf('<main className="content">'), app.indexOf('</main>'));
  const open = area.indexOf('<NewerVersionBoundary resetKey={tab}>');
  const close = area.indexOf('</NewerVersionBoundary>');
  if (open === -1 || close === -1 || !(open < area.indexOf('<Suspense') && area.lastIndexOf('</Suspense>') < close)) {
    wrong.push("App.jsx's page area is not <NewerVersionBoundary resetKey={tab}> round its Suspense");
  }

  const viewer = code(read('frontend/src/components/common/Model3DViewer.jsx'));
  if (!viewer.includes('isChunkLoadError(') || !viewer.includes('<ReloadButton />')) wrong.push('Model3DViewer.jsx does not offer Reload when its file could not be loaded');

  if (!read('frontend/README.md').includes('### A page whose file has gone offers Reload')) wrong.push('frontend/README.md has no section "A page whose file has gone offers Reload"');

  const nginx = read('frontend/nginx.conf').replace(/\r\n/g, '\n');
  const at = nginx.indexOf('location = /config.js {');
  const block = at === -1 ? '' : nginx.slice(at, nginx.indexOf('}', at));
  if (!block) wrong.push('frontend/nginx.conf has no location = /config.js');
  else if (/^\s*expires\b/m.test(block)) wrong.push('frontend/nginx.conf sets `expires` on /config.js, which adds a second Cache-Control');

  if (wrong.length) {
    for (const w of wrong) fail(`a page whose file has gone: ${w}`);
  } else {
    pass("a page whose file has gone shows Reload in its place, as does the 3D viewer, from Vite's vite:preloadError watched before the first render; /config.js sends one Cache-Control");
  }
}
