import React, { useEffect, useRef, useState } from 'react'
import { model3dPublicUrl } from '../../api'
import { IconAlertTriangle, IconScan } from './Icons'
import { NEWER_VERSION_TEXT, ReloadButton } from './NewerVersion'
import { isChunkLoadError } from '../../utils/chunkLoadErrors'

/**
 * An interactive view of a device's attached 3D model. `<model-viewer>` is bundled rather than
 * loaded from a CDN, because deployments are often air-gapped and a third-party request would carry
 * the referring URL. Dynamically imported, and only once a view is open: it is by far the largest
 * thing in the bundle, and most sessions never open a model. The module is remembered at module
 * scope because the import defines a custom element once.
 */
let modelViewerModule = null

/** Where the viewer fetches its Draco and KTX2 decoders: served by the dashboard itself
 *  (frontend/modelViewerDecoders.js) instead of the viewer's default, www.gstatic.com. The Lottie
 *  loader is not served: the dashboard creates no Lottie texture, and a local path makes one fail
 *  here instead of fetching from cdn.jsdelivr.net. */
export const DECODER_LOCATIONS = {
  dracoDecoderLocation: `${import.meta.env.BASE_URL}decoders/draco/`,
  ktx2TranscoderLocation: `${import.meta.env.BASE_URL}decoders/basis/`,
  lottieLoaderLocation: `${import.meta.env.BASE_URL}decoders/lottie/LottieLoader.js`,
}

function loadModelViewer() {
  // A failure is forgotten here, so opening the view again imports again. Chrome and Firefox then
  // fetch the file again; WebKit keeps a failed import for the page's life, so Safari needs a reload.
  if (!modelViewerModule) {
    // The viewer reads this global config each time it constructs an element and falls back to
    // its CDN defaults, so it is set here rather than on the class after the import.
    self.ModelViewerElement = { ...self.ModelViewerElement, ...DECODER_LOCATIONS }
    modelViewerModule = import('@google/model-viewer')
  }
  return modelViewerModule
}

/** Exported for tests: forget the loaded module so each case starts from a known state. */
export function __resetModelViewerLoader() {
  modelViewerModule = null
}

/** Where the viewer's camera starts, and where Reset view takes it: the viewer's defaults. */
export const START_VIEW = { orbit: '0deg 75deg 105%', target: 'auto auto auto', fov: 'auto' }
const START_VIEW_ATTRIBUTES = {
  'camera-orbit': START_VIEW.orbit,
  'camera-target': START_VIEW.target,
  'field-of-view': START_VIEW.fov,
}

/**
 * The window-sized dialog's viewer: it fills the height it is given, keeps still until turned, and
 * has a Reset view button and a line on how to move it.
 *
 * @param {string} path  Object key in the `asset-3d-models` bucket, as stored in
 *                       `devices.model_3d_path`. The public URL is composed here rather than
 *                       stored -- see archived migration 20260101000035_asset_3d_models.sql.
 * @param {string} name  Device name, used for the accessible description.
 */
export function Model3DViewer({ path, name }) {
  // 'loading' covers fetching the viewer module; 'ready' means the element is defined;
  // 'unavailable' means it could not be loaded, and 'stale' that its file could not be fetched, as
  // after an upgrade, which a reload mends; 'broken' means the model failed. Each has its own advice.
  const [state, setState] = useState('loading')
  const elementRef = useRef(null)

  const url = path ? model3dPublicUrl(path) : null

  useEffect(() => {
    if (!url) return undefined

    let cancelled = false
    setState('loading')

    loadModelViewer().then(
      () => { if (!cancelled) setState('ready') },
      (error) => {
        modelViewerModule = null
        if (!cancelled) setState(isChunkLoadError(error) ? 'stale' : 'unavailable')
      }
    )

    return () => { cancelled = true }
  }, [url])

  // The element reports a failed load through an `error` event; without listening, a missing object
  // renders as a permanently empty box.
  useEffect(() => {
    const element = elementRef.current
    if (state !== 'ready' || !element) return undefined

    const onError = () => setState('broken')
    element.addEventListener('error', onError)
    return () => element.removeEventListener('error', onError)
  }, [state, url])

  if (!url) return null

  if (state === 'loading') {
    return (
      <div className="model-viewer-frame model-viewer-message" data-testid="model-3d-viewer-loading">
        <span className="spinner spinner-sm" /> Loading viewer…
      </div>
    )
  }

  if (state === 'stale') {
    return (
      <div className="model-viewer-frame model-viewer-message" data-testid="model-3d-viewer-error">
        <IconAlertTriangle size={14} />
        <span>The 3D viewer could not be loaded. {NEWER_VERSION_TEXT}</span>
        <ReloadButton />
      </div>
    )
  }

  if (state === 'unavailable' || state === 'broken') {
    return (
      <div className="model-viewer-frame model-viewer-message" data-testid="model-3d-viewer-error">
        <IconAlertTriangle size={14} />
        <span>
          {state === 'broken'
            ? 'This model could not be displayed. The file may be corrupt, or an unsupported variant of its format.'
            : 'The 3D viewer could not be loaded.'}
        </span>
      </div>
    )
  }

  /* A wrapper div, because React 18 passes `className` through verbatim on a custom element, and
     the three states share one box. Boolean attributes are empty strings, read by presence.
     `loading="eager"` because this renders inside an already-open dialog. */
  const viewer = (
    <div className="model-viewer-frame">
      <model-viewer
        ref={elementRef}
        src={url}
        alt={name ? `Interactive 3D model of ${name}` : 'Interactive 3D model'}
        camera-controls=""
        {...START_VIEW_ATTRIBUTES}
        shadow-intensity="1"
        loading="eager"
        data-testid="model-3d-viewer"
      />
    </div>
  )

  // Each camera property animates to whatever it is set to, even its own value again.
  const resetView = () => {
    const element = elementRef.current
    if (!element) return
    element.cameraOrbit = START_VIEW.orbit
    element.cameraTarget = START_VIEW.target
    element.fieldOfView = START_VIEW.fov
  }

  return (
    <>
      {viewer}
      <div className="expanded-view-foot">
        <p className="expanded-view-hint">Drag to turn · scroll to zoom · right-drag to pan</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={resetView}>
          <IconScan size={13} /> Reset view
        </button>
      </div>
    </>
  )
}
