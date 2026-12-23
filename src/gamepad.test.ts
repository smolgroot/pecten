import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachGamepads } from './gamepad'
import { DEFAULT_GAMEPAD_BINDINGS, assignInput, type GamepadBindings } from './inputBindings'
import { GBA_KEYS } from './keypad'

const { A, B, L, R, UP, LEFT, RIGHT, START } = GBA_KEYS

type PadOptions = { index?: number; id?: string; mapping?: string; axes?: number[] }
function pad(buttons: number[] = [], { index = 0, id = 'Pro Controller Extended Gamepad', mapping = 'standard', axes = [0, 0, 0, 0] }: PadOptions = {}) {
  return { index, id, mapping, axes, connected: true, buttons: Array.from({ length: 17 }, (_, button) => ({ pressed: buttons.includes(button), touched: false, value: 0 })) } as unknown as Gamepad
}

describe('attachGamepads', () => {
  let pads: (Gamepad | null)[] = []
  let frame: FrameRequestCallback | null = null
  let bindings: GamepadBindings | null = DEFAULT_GAMEPAD_BINDINGS
  let detach: () => void = () => {}
  const onChange = vi.fn<(pressed: number) => void>()
  const onInput = vi.fn<(kind: 'button' | 'stick') => boolean>()
  const onDisconnect = vi.fn<() => void>()
  const pressed = () => onChange.mock.lastCall?.[0] ?? 0

  /** Shows these controllers to the page for one animation frame. */
  const poll = (...next: (Gamepad | null)[]) => {
    pads = next
    frame?.(0)
  }

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => { frame = null })
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads })
    bindings = DEFAULT_GAMEPAD_BINDINGS
    onChange.mockReset()
    onInput.mockReset().mockReturnValue(false)
    onDisconnect.mockReset()
    detach = attachGamepads(window, { getBindings: () => bindings, onChange, onInput, onDisconnect })
    poll()
  })
  afterEach(() => {
    detach()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'getGamepads')
  })

  it('counts the press that makes the browser reveal a controller', () => {
    poll(null, pad([1], { index: 1 }))
    expect(pressed()).toBe(A)
    expect(onInput).toHaveBeenCalledWith('button')
  })

  it('combines held buttons and reports only changes', () => {
    poll(pad([0, 4]))
    poll(pad([0, 4]))
    expect(onChange.mock.calls).toEqual([[B | L]])
    poll(pad([7]))
    expect(pressed()).toBe(R)
  })

  it('uses the left stick as a D-pad outside its dead zone', () => {
    poll(pad([], { axes: [0.3, 0, 0, 0] }))
    expect(onInput).not.toHaveBeenCalled()
    poll(pad([], { axes: [0.7, -0.7, 0, 0] }))
    expect(pressed()).toBe(UP | RIGHT)
    expect(onInput).toHaveBeenCalledWith('stick')
    poll(pad([14], { axes: [1, 0, 0, 0] }))
    expect(pressed()).toBe(LEFT)
  })

  it('combines several controllers', () => {
    poll(pad([1]), pad([9], { index: 1 }))
    expect(pressed()).toBe(A | START)
  })

  it('ignores controllers without the standard layout', () => {
    poll(pad([1], { mapping: '' }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('follows the current bindings', () => {
    bindings = assignInput(DEFAULT_GAMEPAD_BINDINGS, 'A', 0, 2)
    poll(pad([2]))
    expect(pressed()).toBe(A)
    poll(pad([1]))
    expect(pressed()).toBe(0)
  })

  it('releases its buttons and reports a used controller that disconnects', () => {
    poll(pad([1]))
    poll(null)
    expect(pressed()).toBe(0)
    expect(onDisconnect).toHaveBeenCalledTimes(1)
  })

  it('does not report an unused controller that disconnects', () => {
    poll(pad())
    poll()
    expect(onDisconnect).not.toHaveBeenCalled()
  })

  it.each([['blur', window], ['visibilitychange', document]] as const)('releases on %s until held inputs are let go', (event, target) => {
    const held = pad([1], { axes: [1, 0, 0, 0] })
    poll(held)
    target.dispatchEvent(new Event(event))
    expect(pressed()).toBe(0)
    poll(held)
    expect(pressed()).toBe(0)
    poll(pad())
    poll(held)
    expect(pressed()).toBe(A | RIGHT)
  })

  it('reaches the game again only with new presses after being blocked', () => {
    poll(pad([1]))
    bindings = null
    poll(pad([1, 0]))
    expect(pressed()).toBe(0)
    expect(onInput).toHaveBeenCalledTimes(1)
    bindings = DEFAULT_GAMEPAD_BINDINGS
    poll(pad([1, 0]))
    expect(pressed()).toBe(0)
    poll(pad([1]))
    poll(pad([1, 0]))
    expect(pressed()).toBe(B)
  })

  it('still notices a disconnect while blocked', () => {
    poll(pad([1]))
    bindings = null
    poll()
    expect(onDisconnect).toHaveBeenCalledTimes(1)
  })

  it('keeps a press from the game when the handler takes it', () => {
    onInput.mockReturnValueOnce(true)
    poll(pad([1]))
    poll(pad([1]))
    expect(onChange).not.toHaveBeenCalled()
    poll(pad())
    poll(pad([1]))
    expect(pressed()).toBe(A)
  })

  it('ignores inputs held since before it was attached', () => {
    detach()
    detach = attachGamepads(window, { getBindings: () => bindings, onChange, onInput, onDisconnect })
    poll(pad([1]))
    expect(pressed()).toBe(0)
  })

  it('releases everything when detached', () => {
    poll(pad([1]))
    detach()
    expect(pressed()).toBe(0)
  })
})
