import { useEffect, useSyncExternalStore } from 'react'
import { api } from '../api'

/*
 * People's pictures for the rest of the session (0365): user id -> blob URL, or null for a person
 * with none. Every id asked for while a page renders is read in one api.pictureUrls() call, a tick
 * later, and each answer is kept until the page is closed. A failed read keeps nothing, so the next
 * page to ask reads again.
 */
const held = new Map()
const listeners = new Map()
let asked = new Set()
let reading = new Set()
let flushing = false

function tell(ids) {
  for (const id of ids) for (const fn of listeners.get(id) || []) fn()
}

function flush() {
  flushing = false
  const ids = [...asked]
  asked = new Set()
  if (ids.length === 0) return
  for (const id of ids) reading.add(id)
  // A thunk, so a build or a stub without the method reads as no pictures rather than throwing.
  Promise.resolve().then(() => api.pictureUrls(ids))
    .then((urls) => {
      for (const id of ids) {
        const url = urls instanceof Map ? urls.get(id) ?? null : null
        const old = held.get(id)
        if (old && old !== url) URL.revokeObjectURL?.(old)
        held.set(id, url)
      }
    })
    .catch(() => {})
    .finally(() => {
      for (const id of ids) reading.delete(id)
      tell(ids)
    })
}

function ask(id) {
  if (held.has(id) || reading.has(id) || asked.has(id)) return
  asked.add(id)
  if (!flushing) {
    flushing = true
    setTimeout(flush, 0)
  }
}

function subscribe(id, fn) {
  if (!listeners.has(id)) listeners.set(id, new Set())
  listeners.get(id).add(fn)
  return () => {
    listeners.get(id)?.delete(fn)
    if (listeners.get(id)?.size === 0) listeners.delete(id)
  }
}

/**
 * A person's picture as a blob URL, or null while it is read and when they have none. Pass no id,
 * as for a machine identity, to ask for nothing.
 */
export function usePersonPicture(id) {
  const url = useSyncExternalStore(
    (fn) => (id ? subscribe(id, fn) : () => {}),
    () => (id ? held.get(id) ?? null : null),
  )
  useEffect(() => { if (id) ask(id) }, [id])
  return url
}

/**
 * Forget one person's picture, so the next page that shows them reads it again: after the person
 * changes their own, or an Administrator removes it. Whoever shows it now asks again at once.
 */
export function forgetPersonPicture(id) {
  if (!id) return
  const old = held.get(id)
  held.delete(id)
  if (old) URL.revokeObjectURL?.(old)
  if (listeners.has(id)) {
    ask(id)
    tell([id])
  }
}

/** For tests: forget every picture, as a new session would. */
export function forgetEveryPicture() {
  for (const url of held.values()) if (url) URL.revokeObjectURL?.(url)
  held.clear()
  asked = new Set()
  reading = new Set()
  flushing = false
}
