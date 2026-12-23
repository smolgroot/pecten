// Keyboard input as GBA KEYINPUT bits (1 = pressed in the mask sent to the core).

export const GBA_KEYS = {
  A: 1 << 0,
  B: 1 << 1,
  SELECT: 1 << 2,
  START: 1 << 3,
  RIGHT: 1 << 4,
  LEFT: 1 << 5,
  UP: 1 << 6,
  DOWN: 1 << 7,
  R: 1 << 8,
  L: 1 << 9,
} as const

/**
 * Tracks pressed keyboard keys and reports the combined button mask. Each physical key is
 * tracked separately, so releasing one Shift key keeps Select held while the other is down.
 * Detaching releases everything.
 */
export function attachKeyboard(target: Window, maskForCode: (code: string) => number, onChange: (pressed: number) => void) {
  const held = new Map<string, number>()
  const report = () => onChange([...held.values()].reduce((mask, bit) => mask | bit, 0))

  const onKeyDown = (event: KeyboardEvent) => {
    const mask = maskForCode(event.code)
    if (mask === 0 || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    event.preventDefault()
    // A repeat of an untracked key was held since before a release, so it must be let go first.
    if (!held.has(event.code) && !event.repeat) {
      held.set(event.code, mask)
      report()
    }
  }
  const onKeyUp = (event: KeyboardEvent) => {
    if (held.delete(event.code)) report()
  }
  // Key-up events are lost when focus leaves the page, so release everything.
  const releaseAll = () => {
    if (held.size === 0) return
    held.clear()
    report()
  }

  target.addEventListener('keydown', onKeyDown)
  target.addEventListener('keyup', onKeyUp)
  target.addEventListener('blur', releaseAll)
  document.addEventListener('visibilitychange', releaseAll)
  return () => {
    target.removeEventListener('keydown', onKeyDown)
    target.removeEventListener('keyup', onKeyUp)
    target.removeEventListener('blur', releaseAll)
    document.removeEventListener('visibilitychange', releaseAll)
    releaseAll()
  }
}

// tan(22.5°): each D-pad direction covers a 45° sector, so diagonals are as easy to hit as cardinals.
const DPAD_SECTOR_SLOPE = Math.tan(Math.PI / 8)

/**
 * Maps a touch offset from the D-pad centre (normalised so the pad radius is 1, y pointing down)
 * to the pressed direction bits. Touches inside the dead zone press nothing.
 */
export function dpadMaskForVector(dx: number, dy: number, deadZone = 0.2): number {
  if (Math.hypot(dx, dy) < deadZone) return 0
  let mask = 0
  if (Math.abs(dx) > DPAD_SECTOR_SLOPE * Math.abs(dy)) mask |= dx > 0 ? GBA_KEYS.RIGHT : GBA_KEYS.LEFT
  if (Math.abs(dy) > DPAD_SECTOR_SLOPE * Math.abs(dx)) mask |= dy > 0 ? GBA_KEYS.DOWN : GBA_KEYS.UP
  return mask
}
