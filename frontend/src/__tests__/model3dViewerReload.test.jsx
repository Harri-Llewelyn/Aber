import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Model3DViewer, __resetModelViewerLoader } from '../components/common/Model3DViewer'
import { NEWER_VERSION_TEXT } from '../components/common/NewerVersion'
import { isChunkLoadError, reloadPage } from '../utils/chunkLoadErrors'

/**
 * The viewer's import failing. A file of this build that could not be fetched (Vite reported it:
 * utils/chunkLoadErrors) says a newer version may be installed, with the same Reload as a page;
 * any other failure keeps its own line. The import is made to fail here, and the report is stubbed.
 */
vi.mock('@google/model-viewer', () => { throw new Error('Failed to fetch dynamically imported module') })
vi.mock('../utils/chunkLoadErrors', async (importOriginal) => ({
  ...await importOriginal(),
  isChunkLoadError: vi.fn(),
  reloadPage: vi.fn(),
}))
vi.mock('../api', async (importOriginal) => ({
  ...await importOriginal(),
  model3dPublicUrl: (path) => `http://localhost:54321/storage/v1/object/public/asset-3d-models/${path}`,
}))

const PATH = '22000000-0000-4000-8000-000000000001/cnc_mill.glb'

beforeEach(() => {
  __resetModelViewerLoader()
  isChunkLoadError.mockReset()
  reloadPage.mockClear()
})

describe('Model3DViewer, when its import fails', () => {
  it('offers Reload for a file that could not be fetched, and reloads only on a click', async () => {
    isChunkLoadError.mockReturnValue(true)
    render(<Model3DViewer path={PATH} name="Sim_CNC_Mill_01" />)

    const box = await screen.findByTestId('model-3d-viewer-error')
    expect(box).toHaveClass('model-viewer-frame', 'model-viewer-message')
    expect(box).toHaveTextContent(`The 3D viewer could not be loaded. ${NEWER_VERSION_TEXT}`)
    expect(reloadPage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('keeps its own line for any other failure', async () => {
    isChunkLoadError.mockReturnValue(false)
    render(<Model3DViewer path={PATH} name="Sim_CNC_Mill_01" />)

    const box = await screen.findByTestId('model-3d-viewer-error')
    expect(box).toHaveTextContent('The 3D viewer could not be loaded.')
    expect(box).not.toHaveTextContent(NEWER_VERSION_TEXT)
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
  })
})
