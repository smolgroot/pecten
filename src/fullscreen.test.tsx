import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canUseFullscreen, exitFullscreen, toggleFullscreen, useFullscreen, usePointerIdle } from './fullscreen'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no Fullscreen API.
let element: Element | null
const change = (next: Element | null) => async () => {
  element = next
  document.dispatchEvent(new Event('fullscreenchange'))
}
const request = vi.fn(change(document.documentElement))
const exit = vi.fn(change(null))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  element = null
  exitFullscreen()
  request.mockClear()
  exit.mockClear()
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => element })
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit })
  Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: request })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  Reflect.deleteProperty(document, 'fullscreenElement')
  Reflect.deleteProperty(document, 'fullscreenEnabled')
  Reflect.deleteProperty(document, 'exitFullscreen')
  Reflect.deleteProperty(document.documentElement, 'requestFullscreen')
})

describe('fullscreen', () => {
  it('is unavailable where the browser does not offer it', () => {
    expect(canUseFullscreen()).toBe(false)
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
    expect(canUseFullscreen()).toBe(true)
  })

  it('toggles, and follows changes made by the browser', async () => {
    function State() { return <>{String(useFullscreen())}</> }
    act(() => root.render(<State />))
    expect(container.textContent).toBe('false')
    await act(toggleFullscreen)
    expect(container.textContent).toBe('true')
    await act(toggleFullscreen)
    expect(container.textContent).toBe('false')
    await act(toggleFullscreen)
    // Escape is handled by the browser, which only reports the change.
    await act(change(null))
    expect(container.textContent).toBe('false')
  })

  it('fills the window when the browser refuses fullscreen or has none', async () => {
    function State() { return <>{String(useFullscreen())}</> }
    act(() => root.render(<State />))
    request.mockRejectedValueOnce(new Error('not granted'))
    await act(toggleFullscreen)
    expect(container.textContent).toBe('true')
    await act(toggleFullscreen)
    expect(container.textContent).toBe('false')

    Reflect.deleteProperty(document.documentElement, 'requestFullscreen')
    await act(toggleFullscreen)
    expect(container.textContent).toBe('true')
    act(exitFullscreen)
    expect(container.textContent).toBe('false')
    expect(exit).not.toHaveBeenCalled()
  })

  it('exits only when fullscreen', () => {
    exitFullscreen()
    expect(exit).not.toHaveBeenCalled()
    element = document.documentElement
    exitFullscreen()
    expect(exit).toHaveBeenCalledTimes(1)
  })
})

describe('usePointerIdle', () => {
  function Idle({ active }: { active: boolean }) {
    return <><output>{String(usePointerIdle(active, 1000))}</output><div className="touch-controls" /></>
  }
  const text = () => container.querySelector('output')!.textContent
  const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  const move = (target: EventTarget) => act(() => { target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })) })

  it('turns idle after the delay and wakes on movement, but not on touch controls', () => {
    vi.useFakeTimers()
    act(() => root.render(<Idle active />))
    wait(999)
    expect(text()).toBe('false')
    wait(1)
    expect(text()).toBe('true')
    move(container.querySelector('.touch-controls')!)
    expect(text()).toBe('true')
    move(container)
    expect(text()).toBe('false')
    wait(1000)
    expect(text()).toBe('true')
  })

  it('is never idle while inactive', () => {
    vi.useFakeTimers()
    act(() => root.render(<Idle active={false} />))
    wait(5000)
    expect(text()).toBe('false')
  })
})
