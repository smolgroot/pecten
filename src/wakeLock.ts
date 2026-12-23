import { useEffect } from 'react'

/**
 * While `active`, keeps the screen on and so the device awake, as a playing video does. Browsers
 * drop the lock whenever the page is hidden, so it is requested again when the page returns.
 */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    // Missing in older browsers and on insecure origins.
    if (!active || !('wakeLock' in navigator)) return
    let ended = false
    let lock: WakeLockSentinel | null = null
    const release = (sentinel: WakeLockSentinel) => void sentinel.release().catch(() => {})
    const request = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const sentinel = await navigator.wakeLock.request('screen')
        // Play may have stopped, or another request finished, in the meantime.
        if (ended || (lock && !lock.released)) release(sentinel)
        else lock = sentinel
      } catch (error) {
        // Refused, for example in a battery saver mode; the game plays on without it.
        console.warn('Could not keep the screen on', error)
      }
    }
    const onVisibilityChange = () => void request()
    void request()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      ended = true
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (lock) release(lock)
    }
  }, [active])
}
