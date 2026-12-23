import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

// Phones already have a layout without site chrome while touch controls are on (see `.touch-play` in App.css).
const PHONE_LAYOUT_QUERY = '(pointer: coarse) and (orientation: portrait), (pointer: coarse) and (max-height: 540px)'

/** False on iPhones, where only videos can be fullscreen. */
export function canUseFullscreen() {
  return document.fullscreenEnabled === true
}

/**
 * Enters or leaves fullscreen. The whole document is used, not the game alone, so dialogs and
 * messages stay visible and replacing the game does not end it.
 */
export async function toggleFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen()
  else await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
}

export function exitFullscreen() {
  // Rejects only when the browser has already left fullscreen by itself.
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
}

function subscribeFullscreen(onChange: () => void) {
  document.addEventListener('fullscreenchange', onChange)
  return () => document.removeEventListener('fullscreenchange', onChange)
}

export function useFullscreen() {
  return useSyncExternalStore(subscribeFullscreen, () => document.fullscreenElement != null)
}

export function usePhoneLayout() {
  const subscribe = useCallback((onChange: () => void) => {
    const query = window.matchMedia(PHONE_LAYOUT_QUERY)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  return useSyncExternalStore(subscribe, () => window.matchMedia(PHONE_LAYOUT_QUERY).matches)
}

/** While `active`, whether the pointer has rested for `delayMs`. The on-screen GBA buttons do not count. */
export function usePointerIdle(active: boolean, delayMs = 2500) {
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    if (!active) return
    let timer = 0
    const wake = () => {
      setIdle(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setIdle(true), delayMs)
    }
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.touch-controls')) return
      wake()
    }
    timer = window.setTimeout(() => setIdle(true), delayMs)
    window.addEventListener('pointermove', onPointer)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointermove', onPointer)
      window.removeEventListener('pointerdown', onPointer)
      setIdle(false)
    }
  }, [active, delayMs])
  return active && idle
}
