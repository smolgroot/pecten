// Which keyboard keys and controller buttons press each GBA button. Global: shared by every game.

import { GBA_KEYS } from './keypad'

export type GbaButton = keyof typeof GBA_KEYS
type Slots<Input> = readonly [Input | null, Input | null]
export type Bindings<Input> = Readonly<Record<GbaButton, Slots<Input>>>
/** Keyed by `KeyboardEvent.code`, so the layout is position-based (QWERTY labels). */
export type KeyboardBindings = Bindings<string>
/** Button indices of the Gamepad API's standard layout, which are positions, not printed labels. */
export type GamepadBindings = Bindings<number>
export type InputBindings = { keyboard: KeyboardBindings; gamepad: GamepadBindings }

export const GBA_BUTTONS: readonly GbaButton[] = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'B', 'L', 'R', 'START', 'SELECT']
export const SLOTS = [0, 1] as const

export const DEFAULT_KEYBOARD_BINDINGS: KeyboardBindings = {
  UP: ['ArrowUp', null],
  DOWN: ['ArrowDown', null],
  LEFT: ['ArrowLeft', null],
  RIGHT: ['ArrowRight', null],
  A: ['KeyX', null],
  B: ['KeyZ', null],
  L: ['KeyA', null],
  R: ['KeyS', null],
  START: ['Enter', null],
  SELECT: ['ShiftLeft', 'ShiftRight'],
}

// A sits right of B, as on the GBA; on a Nintendo controller this also matches the printed labels.
export const DEFAULT_GAMEPAD_BINDINGS: GamepadBindings = {
  UP: [12, null],
  DOWN: [13, null],
  LEFT: [14, null],
  RIGHT: [15, null],
  A: [1, null],
  B: [0, null],
  L: [4, 6],
  R: [5, 7],
  START: [9, null],
  SELECT: [8, null],
}

export const DEFAULT_INPUT_BINDINGS: InputBindings = { keyboard: DEFAULT_KEYBOARD_BINDINGS, gamepad: DEFAULT_GAMEPAD_BINDINGS }

// Emulator shortcuts, the key that cancels a remap, and modifiers (keys held with one are left to the browser).
const RESERVED_KEYS = new Set(['KeyP', 'F2', 'F4', 'Escape', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'])

export function isBindableKey(code: unknown): code is string {
  return typeof code === 'string' && code !== '' && code !== 'Unidentified' && !RESERVED_KEYS.has(code)
}

const GAMEPAD_BUTTON_LABELS = [
  'Face ↓', 'Face →', 'Face ←', 'Face ↑', 'L', 'R', 'ZL', 'ZR', 'Select −', 'Start +',
  'Left stick click', 'Right stick click', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →', 'Home',
]

export function isBindableGamepadButton(index: unknown): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < GAMEPAD_BUTTON_LABELS.length
}

export function gamepadButtonLabel(index: number): string {
  return GAMEPAD_BUTTON_LABELS[index] ?? `Button ${index}`
}

const KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift',
}

export function keyLabel(code: string): string {
  return KEY_LABELS[code] ?? code.replace(/^(Key|Digit)(?=.$)/, '').replace(/([a-z])(?=[A-Z0-9])/g, '$1 ')
}

/** Combined mask of the GBA buttons that `input` presses (0 when it is not bound). */
export function maskForInput<Input>(bindings: Bindings<Input>, input: Input): number {
  return GBA_BUTTONS.reduce((mask, button) => bindings[button].includes(input) ? mask | GBA_KEYS[button] : mask, 0)
}

/** Puts `input` in a slot. It leaves any slot it held before, so an input never presses two GBA buttons. */
export function assignInput<Input>(bindings: Bindings<Input>, button: GbaButton, slot: 0 | 1, input: Input): Bindings<Input> {
  return mapSlots((current, currentSlot) => {
    if (current === button && currentSlot === slot) return input
    const existing = bindings[current][currentSlot]
    return existing === input ? null : existing
  })
}

function mapSlots<Input>(slotValue: (button: GbaButton, slot: 0 | 1) => Input | null): Bindings<Input> {
  return Object.fromEntries(GBA_BUTTONS.map((button) => [button, [slotValue(button, 0), slotValue(button, 1)]])) as unknown as Bindings<Input>
}

function readBindings<Input>(value: unknown, isBindable: (input: unknown) => input is Input, defaults: Bindings<Input>): Bindings<Input> {
  if (typeof value !== 'object' || value === null) return defaults
  const stored = value as Partial<Record<GbaButton, unknown>>
  if (!GBA_BUTTONS.every((button) => Array.isArray(stored[button]))) return defaults
  const seen = new Set<Input>()
  return mapSlots((button, slot) => {
    const input: unknown = (stored[button] as unknown[])[slot]
    if (!isBindable(input) || seen.has(input)) return null
    seen.add(input)
    return input
  })
}

/** Reads stored bindings, using the defaults for a device whose bindings are missing or malformed. */
export function readInputBindings(value: unknown): InputBindings {
  const stored = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof InputBindings, unknown>>
  return {
    keyboard: readBindings(stored.keyboard, isBindableKey, DEFAULT_KEYBOARD_BINDINGS),
    gamepad: readBindings(stored.gamepad, isBindableGamepadButton, DEFAULT_GAMEPAD_BINDINGS),
  }
}
