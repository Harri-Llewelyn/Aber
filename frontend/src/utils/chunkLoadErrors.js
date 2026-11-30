/**
 * The failures of a lazily loaded file: a page's chunk, the 3D viewer, or the CSS beside one. A tab
 * opened before an upgrade asks for the old build's file names, and the server answers 404 for a name
 * that has gone (nginx.conf). In a build, Vite reports each failed import or preload as a
 * `vite:preloadError` event on window, then rejects the import with the same error. The connection
 * dropping looks the same, so a view says only that a newer version may have been installed.
 */
const failed = new WeakSet()

/**
 * Remembers each error Vite reports, for isChunkLoadError. main.jsx calls it before the first render.
 * It never calls preventDefault, which would resolve the import to undefined instead of rejecting it.
 */
export function watchChunkLoadErrors(target = window) {
  const remember = (event) => {
    if (event.payload !== null && typeof event.payload === 'object') failed.add(event.payload)
  }
  target.addEventListener('vite:preloadError', remember)
  return () => target.removeEventListener('vite:preloadError', remember)
}

/** Whether `error` is one Vite reported: a file of this build that could not be loaded. */
export const isChunkLoadError = (error) => error !== null && typeof error === 'object' && failed.has(error)

/** Reloads the page, so it loads the build the server has now. Only ever on a person's click. */
export const reloadPage = () => window.location.reload()
