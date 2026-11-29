import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * A timeline track's width in pixels, which its ticks are chosen for: measured as the track mounts
 * and each time it changes (a ResizeObserver), so a rail opening narrows it as the window does.
 * `ref` is a callback ref, so a track drawn only once a read lands is measured too. 0 until then,
 * and in jsdom, which lays nothing out.
 *
 *   const [trackRef, trackPx] = useTrackWidth()
 *   <div className="trail-axis-track" ref={trackRef}>…</div>
 */
export function useTrackWidth() {
  const [px, setPx] = useState(0)
  const watcher = useRef(null)
  const ref = useCallback((node) => {
    watcher.current?.disconnect()
    watcher.current = null
    if (!node) return
    setPx(node.clientWidth)
    if (typeof ResizeObserver !== 'function') return
    watcher.current = new ResizeObserver(() => setPx(node.clientWidth))
    watcher.current.observe(node)
  }, [])
  useEffect(() => () => watcher.current?.disconnect(), [])
  return [ref, px]
}
