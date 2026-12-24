import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { hashRom, storeBackup, storeState } from './backupStorage'
import { fakeIndexedDB } from './fakeIndexedDB'
import type { PectenEmulator, PectenModule } from './wasmBridge'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** A cartridge with save memory that, like the core, must not be called once it is freed. */
function fakeEmulator() {
  let data = new Uint8Array([0])
  let dirty = false
  let freed = false
  const frame = () => new Uint8ClampedArray(240 * 160 * 4)
  const emulator: PectenEmulator = {
    step_frame: frame,
    frame,
    backup_type: () => 'SRAM',
    backup_data: () => data.slice(),
    load_backup: (stored) => { data = stored.slice() },
    take_backup_dirty: () => {
      const was = dirty
      dirty = false
      return was
    },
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
  const guarded = Object.fromEntries(Object.entries(emulator).map(([name, method]) => [name, (...args: never[]) => {
    if (freed) callsAfterFree.push(name)
    if (name === 'free') freed = true
    return (method as (...args: never[]) => unknown)(...args)
  }])) as unknown as PectenEmulator
  return { emulator: guarded, save: (byte: number) => { data = new Uint8Array([byte]); dirty = true }, isFreed: () => freed }
}

const core: Partial<PectenModule> = {
  hello: () => 'ready',
  inspect_rom: () => 'ROM',
  create_emulator: () => {
    const created = fakeEmulator()
    launched.push(created)
    return created.emulator
  },
}
vi.mock('./wasmBridge', () => ({ loadPecten: async () => core }))
vi.mock('./audio', () => ({ AudioOutput: { create: () => new Promise(() => undefined) }, resumeOnUserGesture: () => () => undefined }))

type Backup = { data: ArrayBuffer }
let launched: ReturnType<typeof fakeEmulator>[]
let callsAfterFree: string[]
let games: Map<string, unknown>
let backups: Map<string, unknown>
let states: Map<string, unknown>
let faults: { reads?: Error; writes?: Error }
/** While set, opening the save database waits for it, which keeps a read or write in progress. */
let held: Promise<void> | null
let container: HTMLDivElement
let root: Root
let hashes: { played: string; other: string }

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
const game = () => launched[launched.length - 1]
const storedSave = (romHash: string) => {
  const record = backups.get(romHash) as Backup | undefined
  return record && [...new Uint8Array(record.data)]
}
const text = () => container.textContent ?? ''

function hold() {
  let release = () => {}
  held = new Promise((resolve) => { release = resolve })
  return async () => {
    release()
    held = null
    await settle()
  }
}

async function click(find: () => HTMLElement | null | undefined) {
  await act(async () => find()!.click())
  await settle()
}
const play = (name = 'Played') => click(() => container.querySelector<HTMLElement>(`[aria-label="Play ${name}"]`))
const openLibrary = () => click(() => container.querySelector<HTMLElement>('nav a[href="/library"]'))

async function deleteGame({ erase }: { erase: boolean }) {
  await click(() => container.querySelector<HTMLElement>('[aria-label="Options for Played"]'))
  await click(() => document.querySelector<HTMLElement>('.MuiMenu-list [role="menuitem"]:last-child'))
  if (erase) await click(() => document.querySelector<HTMLElement>('[role="dialog"] input'))
  await click(() => document.querySelector<HTMLElement>('.danger-button'))
}

beforeEach(async () => {
  launched = []
  callsAfterFree = []
  held = null
  faults = {}
  localStorage.clear()
  games = new Map()
  backups = new Map()
  states = new Map()
  const rom = (byte: number) => new Uint8Array([byte])
  hashes = { played: await hashRom(rom(1)), other: await hashRom(rom(2)) }
  games.set(hashes.played, { id: hashes.played, name: 'Played', playedAt: 2, screenshot: '', rom: rom(1).buffer })
  games.set(hashes.other, { id: hashes.other, name: 'Other', playedAt: 1, screenshot: '', rom: rom(2).buffer })
  const database = fakeIndexedDB({ 'gba-wasm-library/games': games })
  const saves = fakeIndexedDB({ 'gba-wasm-saves/backups': backups, 'gba-wasm-saves/states': states }, faults)
  vi.stubGlobal('indexedDB', {
    open: (name: string) => {
      if (name !== 'gba-wasm-saves') return database.open(name)
      const request = { onsuccess: null as (() => void) | null, result: undefined as unknown }
      void Promise.resolve(held).then(() => {
        const opened = saves.open(name)
        opened.onsuccess = () => { request.result = opened.result; request.onsuccess?.() }
      })
      return request
    },
  })
  for (const romHash of Object.values(hashes)) {
    await storeBackup(romHash, 'SRAM', { data: new Uint8Array([5]) })
    await storeState(romHash, 1, new Uint8Array([1]), '')
  }
  // Cloned records hold the ArrayBuffer of Node, which jsdom hides behind its own.
  vi.stubGlobal('ArrayBuffer', structuredClone(new Uint8Array(1).buffer).constructor)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  window.history.replaceState(null, '', '/library')
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root.render(<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>))
  await settle()
})

afterEach(() => {
  // Checked first: closing the app frees the loaded game before its page has unmounted.
  expect(callsAfterFree).toEqual([])
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The other game keeps its save and save state. */
function expectOtherGameUntouched() {
  expect([...games.keys()]).toContain(hashes.other)
  expect(storedSave(hashes.other)).toEqual([5])
  expect(states.has(`${hashes.other}:1`)).toBe(true)
}

async function expectClosed() {
  expect(game().isFreed()).toBe(true)
  await click(() => container.querySelector<HTMLElement>('.header-load'))
  expect(window.location.pathname).toBe('/play')
  expect(text()).toContain('NO CARTRIDGE INSERTED')
  expect(container.querySelector('canvas')).toBeNull()
}

it('stores what a loaded game has not stored yet when its saves are kept, and closes it', async () => {
  await play()
  await openLibrary()
  game().save(7)
  await deleteGame({ erase: false })
  expect([...games.keys()]).toEqual([hashes.other])
  expect(storedSave(hashes.played)).toEqual([7])
  expect([...states.keys()].filter((id) => id.startsWith(hashes.played)).sort()).toEqual([`${hashes.played}:0`, `${hashes.played}:1`])
  expectOtherGameUntouched()
  await expectClosed()
})

it('tries again to store a save that the browser refused, and keeps the game while it still does', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await play()
  game().save(7)
  faults.writes = new Error('disk full')
  await openLibrary()
  expect(storedSave(hashes.played)).toEqual([5])
  await deleteGame({ erase: false })
  expect(text()).toContain('Could not delete the game: disk full')
  expect(games.size).toBe(2)
  expect(game().isFreed()).toBe(false)

  faults.writes = undefined
  await deleteGame({ erase: false })
  expect(storedSave(hashes.played)).toEqual([7])
  expect(games.size).toBe(1)
  await expectClosed()
})

describe('a game that was started without its stored save', () => {
  const button = (label: string) => () => [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === label)
  async function playWithoutSave() {
    faults.reads = new Error('storage is busy')
    await play()
    await click(button('Start without the save'))
    faults.reads = undefined
    expect(window.location.pathname).toBe('/play')
  }

  it('is not deleted while the player has to decide about its new save, unless its saves go too', async () => {
    await playWithoutSave()
    game().save(7)
    await openLibrary()
    await deleteGame({ erase: false })
    expect(text()).toContain('Could not delete the game: Played has a new save that is not stored. Go back to the game and choose whether it replaces the stored save, or also delete its saves.')
    expect(games.size).toBe(2)
    expect(game().isFreed()).toBe(false)
    expect(storedSave(hashes.played)).toEqual([5])

    await deleteGame({ erase: true })
    expect([...games.keys()]).toEqual([hashes.other])
    expect(storedSave(hashes.played)).toBeUndefined()
    await expectClosed()
  })

  it('can be deleted once the player has replaced the stored save', async () => {
    await playWithoutSave()
    game().save(7)
    await openLibrary()
    await deleteGame({ erase: false })
    await click(() => container.querySelector<HTMLElement>('.header-load'))
    await click(button('Replace it with the new save'))
    await openLibrary()
    await deleteGame({ erase: false })
    expect([...games.keys()]).toEqual([hashes.other])
    expect(storedSave(hashes.played)).toEqual([7])
  })

  it('can be deleted once the player has kept the stored save', async () => {
    await playWithoutSave()
    game().save(7)
    await openLibrary()
    await deleteGame({ erase: false })
    await click(() => container.querySelector<HTMLElement>('.header-load'))
    await click(button('Keep the old save'))
    await openLibrary()
    await deleteGame({ erase: false })
    expect([...games.keys()]).toEqual([hashes.other])
    expect(storedSave(hashes.played)).toEqual([5])
  })

  it('can be deleted when it has not saved', async () => {
    await playWithoutSave()
    await openLibrary()
    await deleteGame({ erase: false })
    expect([...games.keys()]).toEqual([hashes.other])
    expect(storedSave(hashes.played)).toEqual([5])
    await expectClosed()
  })
})

it('discards what a loaded game has not stored yet when its progress is erased', async () => {
  await play()
  await openLibrary()
  game().save(7)
  await deleteGame({ erase: true })
  await expectClosed()
  await settle()
  expect([...games.keys()]).toEqual([hashes.other])
  expect(storedSave(hashes.played)).toBeUndefined()
  expect([...states.keys()].filter((id) => id.startsWith(hashes.played))).toEqual([])
  expectOtherGameUntouched()
})

it('waits for a write in progress before it erases', async () => {
  await play()
  game().save(7)
  const release = hold()
  // Leaving stores the save and the automatic snapshot.
  await openLibrary()
  held = null
  await deleteGame({ erase: true })
  expect(games.size).toBe(2)
  await release()
  expect([...games.keys()]).toEqual([hashes.other])
  expect(storedSave(hashes.played)).toBeUndefined()
  expect([...states.keys()].filter((id) => id.startsWith(hashes.played))).toEqual([])
})

it('cancels a launch that was still reading the save', async () => {
  const release = hold()
  await play()
  held = null
  await deleteGame({ erase: true })
  await release()
  expect([...games.keys()]).toEqual([hashes.other])
  expect(window.location.pathname).toBe('/library')
  await expectClosed()
})

it('leaves another loaded game alone', async () => {
  await play('Other')
  await openLibrary()
  await deleteGame({ erase: true })
  expect([...games.keys()]).toEqual([hashes.other])
  expect(game().isFreed()).toBe(false)
  expectOtherGameUntouched()
})

it('keeps the game when erasing fails, and starts it again without what was discarded', async () => {
  await play()
  await openLibrary()
  game().save(7)
  faults.writes = new Error('storage is broken')
  await deleteGame({ erase: true })
  expect(text()).toContain('Could not delete the game: storage is broken')
  expect(games.size).toBe(2)
  expect(storedSave(hashes.played)).toEqual([5])
  faults.writes = undefined
  await play()
  expect(window.location.pathname).toBe('/play')
  await openLibrary()
  expect(storedSave(hashes.played)).toEqual([5])
})

it('erases a game that the player goes back to while its ROM is still being identified', async () => {
  // An entry that could not be merged yet has to be hashed first.
  const entry = games.get(hashes.played) as object
  games.delete(hashes.played)
  await play('Other')
  await openLibrary()
  games.set('old', { ...entry, id: 'old' })
  await click(() => container.querySelector<HTMLElement>('[aria-label="Add to favorites: Other"]'))
  await play()
  await openLibrary()
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  let release = () => {}
  vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, data) => {
    await new Promise<void>((resolve) => { release = resolve })
    return digest(algorithm, data)
  })
  await deleteGame({ erase: true })
  await click(() => container.querySelector<HTMLElement>('.header-load'))
  expect(container.querySelector('canvas')).not.toBeNull()
  game().save(7)
  release()
  await settle()
  await settle()
  await expectClosed()
  expect([...games.keys()]).toEqual([hashes.other])
  expect(storedSave(hashes.played)).toBeUndefined()
  expect([...states.keys()].filter((id) => id.startsWith(hashes.played))).toEqual([])
  expect(localStorage.getItem('pecten.playTime') ?? '{}').not.toContain('Played')
})
