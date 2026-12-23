import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWakeLock } from './wakeLock'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no Screen Wake Lock API.
class FakeLock {
  released = false
  release = async () => { this.released = true }
}
let locks: FakeLock[]
let visibility: DocumentVisibilityState
const request = vi.fn<() => Promise<FakeLock>>()
const held = () => locks.filter((lock) => !lock.released).length

let container: HTMLDivElement
let root: Root

function Awake({ active }: { active: boolean }) {
  useWakeLock(active)
  return null
}
const render = (active: boolean) => act(async () => root.render(<Awake active={active} />))
const setVisibility = (next: DocumentVisibilityState) => act(async () => {
  visibility = next
  // The browser releases the lock of a hidden page.
  if (next === 'hidden') for (const lock of locks) lock.released = true
  document.dispatchEvent(new Event('visibilitychange'))
})

beforeEach(() => {
  locks = []
  visibility = 'visible'
  request.mockReset().mockImplementation(async () => {
    const lock = new FakeLock()
    locks.push(lock)
    return lock
  })
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'wakeLock')
  Reflect.deleteProperty(document, 'visibilityState')
})

describe('useWakeLock', () => {
  it('holds a lock only while active', async () => {
    await render(false)
    expect(request).not.toHaveBeenCalled()
    await render(true)
    expect(held()).toBe(1)
    await render(false)
    expect(held()).toBe(0)
  })

  it('takes the lock again when the page returns', async () => {
    await render(true)
    await setVisibility('hidden')
    expect(held()).toBe(0)
    await setVisibility('visible')
    expect(held()).toBe(1)
  })

  it('releases a lock that arrives after play stopped', async () => {
    let grant = () => {}
    request.mockImplementationOnce(() => new Promise((resolve) => {
      grant = () => { const lock = new FakeLock(); locks.push(lock); resolve(lock) }
    }))
    await render(true)
    await render(false)
    await act(async () => grant())
    expect(locks).toHaveLength(1)
    expect(held()).toBe(0)
  })

  it('plays on when the lock is refused or unsupported', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    request.mockRejectedValueOnce(new Error('battery saver'))
    await render(true)
    expect(warn).toHaveBeenCalledTimes(1)
    await render(false)
    Reflect.deleteProperty(navigator, 'wakeLock')
    await render(true)
    expect(held()).toBe(0)
  })
})
