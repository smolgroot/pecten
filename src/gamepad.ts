// Game controllers, read through the browser's Gamepad API. It has no button events, so controllers
// are polled on every animation frame.

import { GBA_KEYS, dpadMaskForVector } from './keypad'
import { maskForInput, type GamepadBindings } from './inputBindings'

const DIRECTIONS = GBA_KEYS.UP | GBA_KEYS.DOWN | GBA_KEYS.LEFT | GBA_KEYS.RIGHT
// Wide enough that a worn stick resting off-centre presses nothing.
const STICK_DEAD_ZONE = 0.4

export function connectedGamepads(): Gamepad[] {
  try {
    return [...(navigator.getGamepads?.() ?? [])].filter((pad): pad is Gamepad => pad !== null && pad.connected)
  } catch {
    // Blocked by a permissions policy.
    return []
  }
}

/** Only the standard layout says which physical button an index is. */
export function isStandardGamepad(pad: Gamepad): boolean {
  return pad.mapping === 'standard'
}

// WebKit names controllers "<product> Extended Gamepad"; other browsers use other formats.
const WEBKIT_NINTENDO_ID = /(Pro Controller|Joy-Con|Nintendo).* Extended Gamepad$/i
// WebKit puts the button labelled A at index 0, B at 1, X at 2 and Y at 3. That is right for an Xbox
// controller, but Nintendo prints A right, B bottom, X top and Y left.
const NINTENDO_FACE_POSITIONS = [1, 0, 3, 2]

/** Pressed buttons as standard layout indices, which are positions whatever the labels say. */
export function pressedButtons(pad: Gamepad): number[] {
  const labelled = WEBKIT_NINTENDO_ID.test(pad.id)
  return pad.buttons.flatMap((button, index) => button.pressed ? [labelled ? NINTENDO_FACE_POSITIONS[index] ?? index : index] : [])
}

function stickMask(pad: Gamepad): number {
  return dpadMaskForVector(pad.axes[0] ?? 0, pad.axes[1] ?? 0, STICK_DEAD_ZONE)
}

type TrackedPad = {
  id: string
  held: Set<number>
  stick: number
  /** Held inputs that do not count until they are let go. */
  ignored: Set<number>
  stickIgnored: boolean
  used: boolean
}

export type GamepadHandlers = {
  /** The current bindings, or null while controllers must not reach the game. */
  getBindings: () => GamepadBindings | null
  /** The combined GBA button mask of every controller, on each change. */
  onChange: (pressed: number) => void
  /** A button or the left stick was newly pressed. Return true to keep what is held now from the game. */
  onInput: (kind: 'button' | 'stick') => boolean
  /** A controller that had been used is gone. */
  onDisconnect: () => void
}

/** Follows every standard-layout controller until the returned function is called. */
export function attachGamepads(target: Window, { getBindings, onChange, onInput, onDisconnect }: GamepadHandlers) {
  const tracked = new Map<number, TrackedPad>()
  let reported = 0
  // Inputs already held when tracking starts belong to whatever came before it.
  let ignoreHeld = true

  const report = (mask: number) => {
    if (mask === reported) return
    reported = mask
    onChange(mask)
  }

  const poll = () => {
    const bindings = getBindings()
    const pads = connectedGamepads().filter(isStandardGamepad)

    let lostUsedPad = false
    for (const [index, state] of tracked) {
      if (pads.some((pad) => pad.index === index && pad.id === state.id)) continue
      tracked.delete(index)
      lostUsedPad ||= state.used
    }

    let newInput: 'button' | 'stick' | null = null
    for (const pad of pads) {
      let state = tracked.get(pad.index)
      if (!state) {
        state = { id: pad.id, held: new Set(), stick: 0, ignored: new Set(), stickIgnored: false, used: false }
        tracked.set(pad.index, state)
      }
      const held = new Set(pressedButtons(pad))
      const stick = stickMask(pad)
      if (bindings && !ignoreHeld) {
        if ([...held].some((button) => !state.held.has(button))) newInput = 'button'
        else if (stick !== 0 && state.stick === 0) newInput ??= 'stick'
      }
      if (held.size > 0 || stick !== 0) state.used = true
      state.held = held
      state.stick = stick
      state.ignored = new Set([...state.ignored].filter((button) => held.has(button)))
      if (stick === 0) state.stickIgnored = false
    }

    if (lostUsedPad) onDisconnect()
    if (newInput && onInput(newInput)) ignoreHeld = true
    if (ignoreHeld || !bindings) {
      for (const state of tracked.values()) {
        state.ignored = new Set(state.held)
        state.stickIgnored = state.stick !== 0
      }
      ignoreHeld = false
    }

    let mask = 0
    if (bindings) {
      for (const state of tracked.values()) {
        let padMask = 0
        for (const button of state.held) if (!state.ignored.has(button)) padMask |= maskForInput(bindings, button)
        // The D-pad wins over the stick, so one controller cannot hold opposite directions with them.
        if ((padMask & DIRECTIONS) === 0 && !state.stickIgnored) padMask |= state.stick
        mask |= padMask
      }
    }
    report(mask)
  }

  let animationFrame = 0
  const loop = () => {
    poll()
    animationFrame = requestAnimationFrame(loop)
  }
  // Polling stops while the page is hidden, so release everything before a change can be missed.
  const releaseAll = () => {
    ignoreHeld = true
    report(0)
  }

  animationFrame = requestAnimationFrame(loop)
  target.addEventListener('blur', releaseAll)
  document.addEventListener('visibilitychange', releaseAll)
  return () => {
    cancelAnimationFrame(animationFrame)
    target.removeEventListener('blur', releaseAll)
    document.removeEventListener('visibilitychange', releaseAll)
    report(0)
  }
}
