import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ControlSettings } from './ControlSettings'
import { DEFAULT_INPUT_BINDINGS, type InputBindings } from './inputBindings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function pad(buttons: number[], mapping = 'standard') {
  return { index: 0, id: 'Pro Controller', mapping, connected: true, axes: [0, 0], buttons: Array.from({ length: 17 }, (_, index) => ({ pressed: buttons.includes(index) })) } as unknown as Gamepad
}

describe('ControlSettings', () => {
  let root: Root
  let container: HTMLElement
  let pads: Gamepad[] = []
  let frames = new Map<number, FrameRequestCallback>()
  const onChange = vi.fn<(bindings: InputBindings) => void>()

  const render = () => act(() => root.render(<ControlSettings bindings={DEFAULT_INPUT_BINDINGS} onChange={onChange} />))
  const slot = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label^="${label}"]`)!
  const click = (element: HTMLElement) => act(() => element.click())
  const press = (code: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code, cancelable: true })) })
  const poll = (...next: Gamepad[]) => act(() => {
    pads = next
    const due = [...frames.values()]
    frames = new Map()
    due.forEach((callback) => callback(0))
  })

  beforeEach(() => {
    let nextFrame = 0
    pads = []
    frames = new Map()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads })
    onChange.mockReset()
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'getGamepads')
  })

  it('assigns the next key to the chosen slot', () => {
    render()
    click(slot('A, slot 2'))
    press('Space')
    expect(onChange.mock.lastCall?.[0].keyboard.A).toEqual(['KeyX', 'Space'])
  })

  it('refuses reserved keys, hides them from shortcuts, and cancels on Escape', () => {
    const shortcut = vi.fn()
    window.addEventListener('keydown', shortcut)
    render()
    click(slot('A, slot 1'))
    press('KeyP')
    expect(container.textContent).toContain('P cannot be used')
    press('Escape')
    press('Space')
    window.removeEventListener('keydown', shortcut)
    expect(onChange).not.toHaveBeenCalled()
    // Only the key pressed after the capture ended.
    expect(shortcut).toHaveBeenCalledTimes(1)
  })

  it('assigns a newly pressed controller button, not one already held', () => {
    pads = [pad([0])]
    render()
    click(slot('L, slot 2'))
    poll(pad([0]))
    expect(onChange).not.toHaveBeenCalled()
    poll(pad([0, 2]))
    expect(onChange.mock.lastCall?.[0].gamepad.L).toEqual([4, 2])
  })

  it('shows the controller and what it presses', () => {
    pads = [pad([])]
    render()
    poll(pad([1]))
    expect(container.textContent).toContain('Pro ControllerPressed: Face → (1)')
    poll(pad([1], ''))
    expect(container.textContent).toContain('Not supported')
  })
})
