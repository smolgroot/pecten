import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GAMEPAD_BINDINGS, DEFAULT_INPUT_BINDINGS, DEFAULT_KEYBOARD_BINDINGS,
  assignInput, isBindableKey, keyLabel, maskForInput, readInputBindings,
} from './inputBindings'
import { GBA_KEYS } from './keypad'

describe('default bindings', () => {
  it('maps physical key codes and ignores unmapped keys', () => {
    const mask = (code: string) => maskForInput(DEFAULT_KEYBOARD_BINDINGS, code)
    expect(mask('KeyX')).toBe(GBA_KEYS.A)
    expect(mask('KeyZ')).toBe(GBA_KEYS.B)
    expect(mask('Enter')).toBe(GBA_KEYS.START)
    expect(mask('ShiftRight')).toBe(GBA_KEYS.SELECT)
    expect(mask('KeyA')).toBe(GBA_KEYS.L)
    expect(mask('KeyS')).toBe(GBA_KEYS.R)
    expect(mask('KeyQ')).toBe(0)
  })

  it('maps the standard controller layout by position', () => {
    const { A, B, SELECT, START, RIGHT, LEFT, UP, DOWN, R, L } = GBA_KEYS
    expect(Array.from({ length: 17 }, (_, index) => maskForInput(DEFAULT_GAMEPAD_BINDINGS, index)))
      .toEqual([B, A, 0, 0, L, R, L, R, SELECT, START, 0, 0, UP, DOWN, LEFT, RIGHT, 0])
  })
})

describe('assignInput', () => {
  it('fills the second slot and keeps the first', () => {
    expect(assignInput(DEFAULT_KEYBOARD_BINDINGS, 'A', 1, 'Space').A).toEqual(['KeyX', 'Space'])
  })

  it('moves an input that another GBA button used', () => {
    const next = assignInput(DEFAULT_KEYBOARD_BINDINGS, 'A', 0, 'KeyZ')
    expect(next.A).toEqual(['KeyZ', null])
    expect(next.B).toEqual([null, null])
  })

  it('moves an input between the slots of one button', () => {
    expect(assignInput(DEFAULT_GAMEPAD_BINDINGS, 'L', 0, 6).L).toEqual([6, null])
  })
})

describe('isBindableKey', () => {
  it('rejects shortcuts, the cancel key, modifiers and unidentified keys', () => {
    for (const code of ['KeyP', 'F2', 'F4', 'Escape', 'ControlLeft', 'MetaRight', '', 'Unidentified']) expect(isBindableKey(code)).toBe(false)
    expect(isBindableKey('Space')).toBe(true)
  })
})

describe('readInputBindings', () => {
  it('round-trips stored bindings', () => {
    const custom = {
      keyboard: assignInput(DEFAULT_KEYBOARD_BINDINGS, 'A', 0, 'Space'),
      gamepad: assignInput(DEFAULT_GAMEPAD_BINDINGS, 'B', 1, 2),
    }
    expect(readInputBindings(JSON.parse(JSON.stringify(custom)))).toEqual(custom)
  })

  it('uses the defaults for missing or malformed devices', () => {
    for (const value of [undefined, null, 'x', {}, { keyboard: { A: ['KeyX', null] }, gamepad: [] }]) {
      expect(readInputBindings(value)).toEqual(DEFAULT_INPUT_BINDINGS)
    }
  })

  it('drops reserved, invalid and duplicate inputs', () => {
    const { keyboard, gamepad } = readInputBindings({
      keyboard: { ...DEFAULT_KEYBOARD_BINDINGS, A: ['KeyP', 'KeyC'], B: ['KeyC', 3] },
      gamepad: { ...DEFAULT_GAMEPAD_BINDINGS, A: [99, 1.5], B: ['0', 0] },
    })
    expect(keyboard.A).toEqual([null, 'KeyC'])
    expect(keyboard.B).toEqual([null, null])
    expect(gamepad.A).toEqual([null, null])
    expect(gamepad.B).toEqual([null, 0])
  })
})

describe('keyLabel', () => {
  it('shortens key codes', () => {
    expect(['KeyX', 'Digit1', 'ArrowUp', 'ShiftLeft', 'Space', 'Numpad4', 'BracketLeft'].map(keyLabel))
      .toEqual(['X', '1', '↑', 'Left Shift', 'Space', 'Numpad 4', 'Bracket Left'])
  })
})
