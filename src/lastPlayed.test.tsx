import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { fakeIndexedDB } from './fakeIndexedDB'
import type { PectenEmulator, PectenModule } from './wasmBridge'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const frame = () => new Uint8ClampedArray(240 * 160 * 4)
const emulator: PectenEmulator = {
  step_frame: frame,
  frame,
  backup_type: () => 'none',
  backup_data: () => new Uint8Array(),
  load_backup: () => undefined,
  take_backup_dirty: () => false,
  set_pressed_keys: () => undefined,
  set_local_time: () => undefined,
  clock_offset: () => 0,
  load_clock_offset: () => undefined,
  take_clock_offset_dirty: () => false,
  take_audio_samples: () => new Int16Array(),
  audio_sample_rate: () => 32768,
  save_state: () => new Uint8Array([1]),
  load_state: () => undefined,
  free: () => undefined,
}
const core: Partial<PectenModule> = { hello: () => 'ready', inspect_rom: () => 'ROM', create_emulator: () => emulator }
vi.mock('./wasmBridge', () => ({ loadPecten: async () => core }))
vi.mock('./audio', () => ({ AudioOutput: { create: () => new Promise(() => undefined) }, resumeOnUserGesture: () => () => undefined }))

let games: Map<string, { name: string; playedAt: number }>
let container: HTMLDivElement
let root: Root
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })

beforeEach(() => {
  localStorage.clear()
  const entry = (id: string, name: string, playedAt: number, byte: number) => [id, { id, name, playedAt, screenshot: '', rom: new Uint8Array([byte]).buffer }] as const
  games = new Map([entry('1', 'Long ago', 1000, 1), entry('2', 'Recent', 2000, 2)])
  vi.stubGlobal('indexedDB', fakeIndexedDB({ 'gba-wasm-library/games': games }))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  ['the library', '/library', () => container.querySelector<HTMLElement>('[aria-label="Play Long ago"]')],
  ['the home page', '/', () => [...container.querySelectorAll('button')].find((button) => button.querySelector('strong')?.textContent === 'Long ago')],
])('starting a game from %s updates when it was last played', async (_place, path, button) => {
  window.history.replaceState(null, '', path)
  await act(async () => root.render(<BrowserRouter><App /></BrowserRouter>))
  await settle()
  const before = Date.now()
  await act(async () => button()!.click())
  await settle()

  const playedAt = Object.fromEntries([...games.values()].map((game) => [game.name, game.playedAt]))
  expect(playedAt['Long ago']).toBeGreaterThanOrEqual(before)
  expect(playedAt.Recent).toBe(2000)
})

it('does not list a game that was never started as recently played on the home page', async () => {
  games.set('3', { id: '3', name: 'Never started', screenshot: '', rom: new Uint8Array([3]).buffer } as never)
  window.history.replaceState(null, '', '/')
  await act(async () => root.render(<BrowserRouter><App /></BrowserRouter>))
  await settle()
  expect([...container.querySelectorAll('.recent-game strong')].map((name) => name.textContent)).toEqual(['Recent', 'Long ago'])

  const covers = [...container.querySelectorAll<HTMLElement>('[role="option"]')]
  expect(covers.slice(0, 3).map((cover) => cover.getAttribute('aria-label'))).toEqual(['Recent, in your library', 'Long ago, in your library', 'Never started, in your library'])
})

it('starts a game at once while duplicates are still being merged, and records it afterwards', async () => {
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  // The first ROM to be hashed is that of the merge.
  vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, data) => {
    await held
    return digest(algorithm, data)
  })
  window.history.replaceState(null, '', '/library')
  await act(async () => root.render(<BrowserRouter><App /></BrowserRouter>))
  await settle()
  await act(async () => container.querySelector<HTMLElement>('[aria-label="Play Long ago"]')!.click())
  await settle()
  expect(window.location.pathname).toBe('/play')
  expect([...games.values()].map((game) => game.playedAt)).toEqual([1000, 2000])

  release()
  await settle()
  expect([...games.values()].find((game) => game.name === 'Long ago')!.playedAt).toBeGreaterThan(2000)
})
