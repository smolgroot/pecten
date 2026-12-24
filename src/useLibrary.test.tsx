import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashRom, storeBackup } from './backupStorage'
import { fakeIndexedDB } from './fakeIndexedDB'
import { LibraryPage } from './LibraryPage'
import type { SavedGame } from './savedGames'
import { useLibrary, type Library } from './useLibrary'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const MINUTE = 60_000
const romA = new Uint8Array([1, 2, 3])
const romB = new Uint8Array([4, 5, 6])

let games: Map<string, unknown>
let backups: Map<string, unknown>
let faults: { reads?: Error; writes?: Error }
let container: HTMLDivElement
let root: Root
let library: Library
let errors: string[]

function Page() {
  const current = useLibrary()
  useEffect(() => { library = current })
  return <LibraryPage library={current} onPlay={() => undefined} onError={(message) => errors.push(message)} />
}

/** Lets hashing and the database finish; both take a few turns of the event loop. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
async function visit() {
  act(() => root.unmount())
  root = createRoot(container)
  await act(async () => root.render(<MemoryRouter><Page /></MemoryRouter>))
  await settle()
}

/** An entry as versions before one entry per ROM stored it. */
function storeOld(id: string, name: string, rom: Uint8Array, playedAt: number, more: { screenshot?: string; favorite?: boolean; tags?: string[] } = {}) {
  games.set(id, { id, name, playedAt, screenshot: '', rom: rom.slice().buffer, ...more })
}
const stored = (id: string) => games.get(id) as SavedGame
const storePlayTimes = (times: Record<string, number>) => localStorage.setItem('pecten.playTime', JSON.stringify(times))
const playTimes = () => JSON.parse(localStorage.getItem('pecten.playTime') ?? '{}') as Record<string, number>
const add = (name: string, rom: Uint8Array, screenshot = '') => act(() => library.add({ name, rom, screenshot }))
const entry = (name: string) => library.games.find((game) => game.name === name)
const names = () => library.games.map((game) => game.name).sort()
const text = () => container.textContent ?? ''

/** Runs `action` just before the merge, which is the first to write, opens the transaction that replaces the entries. */
function atMerge(action: () => void) {
  const database = fakeIndexedDB({ 'gba-wasm-library/games': games, 'gba-wasm-saves/backups': backups }, faults)
  let merging = false
  vi.stubGlobal('indexedDB', {
    open: (name: string) => {
      const request = database.open(name)
      const succeed = () => {
        const opened = request.result as { transaction: (stores: string, mode?: IDBTransactionMode) => unknown }
        const begin = opened.transaction
        opened.transaction = (stores, mode) => {
          if (mode === 'readwrite' && !merging) {
            merging = true
            action()
          }
          return begin(stores, mode)
        }
      }
      let onsuccess: (() => void) | null = null
      Object.defineProperty(request, 'onsuccess', { get: () => () => { succeed(); onsuccess?.() }, set: (value) => { onsuccess = value } })
      return request
    },
  })
}

beforeEach(async () => {
  localStorage.clear()
  games = new Map()
  backups = new Map()
  faults = {}
  errors = []
  vi.stubGlobal('indexedDB', fakeIndexedDB({ 'gba-wasm-library/games': games, 'gba-wasm-saves/backups': backups }, faults))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('loading a ROM', () => {
  it('updates the entry of a ROM that is loaded again from a file with another name', async () => {
    await visit()
    await add('Golden Sun', romA, 'first.png')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Add to favorites: Golden Sun"]')!.click())
    await settle()
    await add('Golden Sun (Europe)', romA)

    expect(names()).toEqual(['Golden Sun (Europe)'])
    expect(entry('Golden Sun (Europe)')).toMatchObject({ favorite: true, screenshot: 'first.png' })
    expect(games.size).toBe(1)
  })

  it('keeps the tags of a ROM that is loaded again', async () => {
    await visit()
    await add('Golden Sun', romA)
    await act(() => library.addTag(entry('Golden Sun')!, 'RPG'))
    await add('Golden Sun (Europe)', romA)
    expect(entry('Golden Sun (Europe)')!.tags).toEqual(['RPG'])
  })

  it('keeps another ROM with the same name as its own entry', async () => {
    await visit()
    await add('Game', romA)
    await add('Game', romB)
    expect(names()).toEqual(['Game', 'Game'])
  })

  it('takes the play time along to the new name', async () => {
    await visit()
    await add('Old name', romA)
    storePlayTimes({ 'Old name': 5 * MINUTE, 'New name': MINUTE })
    await add('New name', romA)
    expect(playTimes()).toEqual({ 'New name': 6 * MINUTE })
    expect(text()).toContain('6 min')
  })

  it('leaves the play time under a name that another ROM still uses', async () => {
    await visit()
    await add('Shared', romA)
    await add('Shared', romB)
    storePlayTimes({ Shared: 5 * MINUTE })
    await add('New name', romA)
    expect(playTimes()).toEqual({ Shared: 5 * MINUTE })
  })

  it('changes neither the entry nor the play time when the browser refuses the write', async () => {
    await visit()
    await add('Old name', romA)
    storePlayTimes({ 'Old name': 5 * MINUTE })
    faults.writes = new Error('disk full')
    await expect(library.add({ name: 'New name', rom: romA, screenshot: '' })).rejects.toThrow('disk full')
    expect(playTimes()).toEqual({ 'Old name': 5 * MINUTE })
    faults.writes = undefined
    await visit()
    expect(names()).toEqual(['Old name'])
  })
})

describe('updating the picture', () => {
  it('changes only the ROM it came from, even if another has the same name', async () => {
    await visit()
    await add('Game', romA, 'a.png')
    const id = entry('Game')!.id
    await add('Game', romB, 'b.png')
    await act(() => library.updateScreenshot(id, 'new.png'))
    expect(library.games.map((game) => game.screenshot).sort()).toEqual(['b.png', 'new.png'])
  })
})

describe('merging duplicates of earlier versions', () => {
  it('keeps the newest name, the newest available picture, the latest date, and any favorite', async () => {
    storeOld('1', 'Oldest', romA, 1000, { screenshot: 'oldest.png', favorite: true })
    storeOld('2', 'Middle', romA, 2000, { screenshot: 'middle.png' })
    storeOld('3', 'Newest', romA, 3000)
    storeOld('4', 'Other', romB, 500, { screenshot: 'other.png' })
    await visit()

    expect(names()).toEqual(['Newest', 'Other'])
    expect(entry('Newest')).toMatchObject({ playedAt: 3000, screenshot: 'middle.png', favorite: true })
    expect(new Uint8Array(entry('Newest')!.rom)).toEqual(romA)
    expect(entry('Other')).toMatchObject({ playedAt: 500, screenshot: 'other.png' })
    expect(entry('Other')!.favorite).toBeFalsy()
    expect(games.size).toBe(2)
  })

  it('keeps the tags of every copy, each once', async () => {
    storeOld('1', 'Oldest', romA, 1000, { tags: ['RPG', 'To Finish'] })
    storeOld('2', 'Middle', romA, 2000)
    storeOld('3', 'Newest', romA, 3000, { tags: ['Action', 'to finish '] })
    await visit()
    expect(names()).toEqual(['Newest'])
    expect(entry('Newest')!.tags).toEqual(['Action', 'to finish', 'RPG'])
  })

  it('updates a merged entry when its ROM is loaded again', async () => {
    storeOld('1', 'Game', romA, 1000, { favorite: true })
    await visit()
    await add('Game', romA)
    expect(library.games).toHaveLength(1)
    expect(library.games[0].favorite).toBe(true)
  })

  it('adds up the play time, except under a name that another ROM still uses', async () => {
    storeOld('1', 'Old name', romA, 1000)
    storeOld('2', 'Shared', romA, 2000)
    storeOld('3', 'Kept', romA, 3000)
    storeOld('4', 'Shared', romB, 500)
    storePlayTimes({ 'Old name': 5 * MINUTE, Shared: 20 * MINUTE, Kept: MINUTE, Removed: 7 })
    await visit()
    expect(playTimes()).toEqual({ Kept: 6 * MINUTE, Shared: 20 * MINUTE, Removed: 7 })
    expect(text()).toContain('6 min')
  })

  it('loses nothing when it fails, and finishes on the next visit without counting play time twice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    storeOld('1', 'Old', romA, 1000)
    storeOld('2', 'New', romA, 2000)
    storeOld('3', 'Other', romB, 500)
    storePlayTimes({ Old: 5 * MINUTE, New: MINUTE })
    faults.writes = new Error('disk full')
    await visit()
    expect(names()).toEqual(['New', 'Old', 'Other'])
    expect([...games.keys()]).toEqual(['1', '2', '3'])
    expect(warn).toHaveBeenCalled()

    faults.writes = undefined
    await visit()
    expect(names()).toEqual(['New', 'Other'])
    expect(playTimes()).toEqual({ New: 6 * MINUTE })
  })

  it('does not merge while the play time cannot be moved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    storeOld('1', 'Old', romA, 1000)
    storeOld('2', 'New', romA, 2000)
    storePlayTimes({ Old: 5 * MINUTE })
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage full') })
    await visit()
    expect(names()).toEqual(['New', 'Old'])

    write.mockRestore()
    await visit()
    expect(names()).toEqual(['New'])
    expect(playTimes()).toEqual({ New: 5 * MINUTE })
  })

  describe('while the ROMs are still being hashed', () => {
    let release: () => void

    /** Opens the library with hashing held up until `release`. */
    async function visitHeld() {
      const digest = crypto.subtle.digest.bind(crypto.subtle)
      const held = new Promise<void>((resolve) => { release = resolve })
      vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, data) => {
        await held
        return digest(algorithm, data)
      })
      await visit()
    }
    const choose = (item: string) => act(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === item)!.click())
    const finish = async () => {
      release()
      await settle()
    }

    it('keeps a game that is added', async () => {
      storeOld('1', 'Old', romA, 1000, { favorite: true })
      await visitHeld()
      await add('Added', romB)
      await finish()
      expect(names()).toEqual(['Added', 'Old'])
    })

    it('merges a ROM that is loaded again, with its play time', async () => {
      storeOld('1', 'Old', romA, 1000, { favorite: true })
      storePlayTimes({ Old: 5 * MINUTE })
      await visitHeld()
      await add('New', romA)
      await finish()
      expect(names()).toEqual(['New'])
      expect(entry('New')!.favorite).toBe(true)
      expect(playTimes()).toEqual({ New: 5 * MINUTE })
    })

    it('does not bring back a removed game, and keeps a changed favorite', async () => {
      storeOld('1', 'Removed', romA, 1000)
      storeOld('2', 'Starred', romB, 2000)
      await visitHeld()
      const removed = library.remove(entry('Removed')!, { eraseProgress: false })
      const starred = library.setFavorite(entry('Starred')!, true)
      await finish()
      await act(() => Promise.all([removed, starred]))
      expect(names()).toEqual(['Starred'])
      expect(entry('Starred')!.favorite).toBe(true)
    })

    it('still removes a game whose confirmation was open', async () => {
      storeOld('1', 'Game', romA, 1000)
      await visitHeld()
      act(() => container.querySelector<HTMLButtonElement>('[aria-label="Options for Game"]')!.click())
      choose('Delete')
      await settle()
      await finish()
      await act(async () => document.querySelector<HTMLButtonElement>('.danger-button')!.click())
      await settle()
      expect(names()).toEqual([])
    })

    it('still tags a game whose tags were being edited', async () => {
      storeOld('1', 'Game', romA, 1000)
      await visitHeld()
      act(() => container.querySelector<HTMLButtonElement>('[aria-label="Options for Game"]')!.click())
      choose('Edit tags')
      await settle()
      await finish()
      await act(async () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'RPG')!.click())
      await settle()
      expect(entry('Game')!.tags).toEqual(['RPG'])
    })

    it('keeps a game selected whose entry is merged', async () => {
      storeOld('1', 'Game', romA, 1000)
      storeOld('2', 'Copy', romA, 500)
      storeOld('3', 'Other', romB, 2000)
      await visitHeld()
      const press = (name: string) => act(async () => [...document.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name)!.click())
      await press('Select')
      await press('Select Game')
      await press('Select Copy')
      await finish()
      expect(text()).toContain('1 selected')
      await press('Delete')
      await act(async () => document.querySelector<HTMLButtonElement>('.danger-button')!.click())
      await settle()
      expect(names()).toEqual(['Other'])
    })

    it('keeps a new picture', async () => {
      await visit()
      await add('Game', romA)
      const romHash = entry('Game')!.id
      games.clear()
      storeOld('1', 'Game', romA, 1000, { screenshot: 'old.png' })
      await visitHeld()
      const updated = library.updateScreenshot(romHash, 'new.png')
      await finish()
      await act(() => updated)
      expect(entry('Game')!.screenshot).toBe('new.png')
    })
  })

  it('starts over when a game is added just before the entries are replaced', async () => {
    storeOld('1', 'Old', romA, 1000, { favorite: true })
    storePlayTimes({ Old: 5 * MINUTE })
    let raced = false
    atMerge(() => {
      raced = true
      // As another tab would.
      storeOld('2', 'New', romA, 2000)
    })
    await visit()
    expect(raced).toBe(true)
    expect(names()).toEqual(['New'])
    expect(entry('New')!.favorite).toBe(true)
    expect(playTimes()).toEqual({ New: 5 * MINUTE })
  })
  // The browser makes such a change wait for the merge, after which the entry has another id.
  describe('while it replaces the entries', () => {
    /** Makes a change that reaches the database behind the merge. */
    async function changeDuringMerge(change: (game: SavedGame) => Promise<unknown>, more: { tags?: string[] } = {}) {
      storeOld('1', 'Game', romA, 1000, more)
      const game = stored('1')
      let changed: Promise<unknown> | undefined
      atMerge(() => { changed = change(game) })
      await visit()
      await act(() => changed!)
      expect([...games.keys()]).not.toContain('1')
    }

    it('keeps a changed favorite', async () => {
      await changeDuringMerge((game) => library.setFavorite(game, true))
      expect(entry('Game')!.favorite).toBe(true)
    })

    it('removes a game', async () => {
      await changeDuringMerge((game) => library.remove(game, { eraseProgress: false }))
      expect(names()).toEqual([])
      expect(games.size).toBe(0)
    })

    it('removes a game with its progress', async () => {
      await storeBackup(await hashRom(romA), 'SRAM', { data: new Uint8Array([5]) })
      storePlayTimes({ Game: 5 * MINUTE })
      await changeDuringMerge((game) => library.remove(game, { eraseProgress: true }))
      expect(games.size).toBe(0)
      expect(backups.size).toBe(0)
      expect(playTimes()).toEqual({})
    })

    it('removes several games', async () => {
      await changeDuringMerge((game) => library.removeSeveral([game], { eraseProgress: false }))
      expect(games.size).toBe(0)
    })

    it('adds a tag', async () => {
      await changeDuringMerge((game) => library.addTag(game, 'RPG'))
      expect(entry('Game')!.tags).toEqual(['RPG'])
    })

    it('removes a tag', async () => {
      await changeDuringMerge((game) => library.removeTag(game, 'RPG'), { tags: ['RPG', 'Action'] })
      expect(entry('Game')!.tags).toEqual(['Action'])
    })

    it('adds a tag to several games', async () => {
      await changeDuringMerge((game) => library.addTagToSeveral([game], 'RPG'))
      expect(entry('Game')!.tags).toEqual(['RPG'])
    })

    it('records that a game was started', async () => {
      const before = Date.now()
      await changeDuringMerge((game) => library.markPlayed(game))
      expect(entry('Game')!.playedAt).toBeGreaterThanOrEqual(before)
    })
  })

  describe('in another tab', () => {
    /** Shows a game that another tab gives its new id only afterwards. */
    async function visitThenMergeElsewhere() {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      storeOld('1', 'Game', romA, 1000)
      faults.writes = new Error('disk full')
      await visit()
      faults.writes = undefined
      const id = await hashRom(romA)
      games.set(id, { ...stored('1'), id })
      games.delete('1')
      return entry('Game')!
    }

    it('still changes the favorite', async () => {
      const game = await visitThenMergeElsewhere()
      await act(() => library.setFavorite(game, true))
      expect(entry('Game')!.favorite).toBe(true)
    })

    it('still removes the game', async () => {
      const game = await visitThenMergeElsewhere()
      await act(() => library.remove(game, { eraseProgress: false }))
      expect(names()).toEqual([])
    })

    it('still removes the game with its progress', async () => {
      const game = await visitThenMergeElsewhere()
      await storeBackup(await hashRom(romA), 'SRAM', { data: new Uint8Array([5]) })
      storePlayTimes({ Game: 5 * MINUTE })
      await act(() => library.remove(game, { eraseProgress: true }))
      expect(names()).toEqual([])
      expect(backups.size).toBe(0)
      expect(playTimes()).toEqual({})
    })

    it('still changes the tags', async () => {
      const game = await visitThenMergeElsewhere()
      await act(() => library.addTag(game, 'RPG'))
      await act(() => library.addTagToSeveral([game], 'Action'))
      expect(entry('Game')!.tags).toEqual(['RPG', 'Action'])
      await act(() => library.removeTag(game, 'RPG'))
      expect(entry('Game')!.tags).toEqual(['Action'])
    })

    it('still records that the game was started', async () => {
      const game = await visitThenMergeElsewhere()
      await act(() => library.markPlayed(game))
      expect(entry('Game')!.playedAt).toBeGreaterThan(1000)
    })
  })
})

describe('a game that is gone, because another tab removed it', () => {
  async function visitThenRemoveElsewhere() {
    await visit()
    await add('Game', romA)
    games.clear()
    return entry('Game')!
  }

  it('tells the player that it cannot be made a favorite', async () => {
    await visitThenRemoveElsewhere()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Add to favorites: Game"]')!.click())
    await settle()
    expect(errors).toEqual(['Could not update favorites: The game is no longer in your library.'])
    expect(games.size).toBe(0)
  })

  it('rejects the record that it was started', async () => {
    const game = await visitThenRemoveElsewhere()
    await expect(library.markPlayed(game)).rejects.toThrow('no longer in your library')
  })

  it('tells the player that its tags cannot be changed', async () => {
    const game = await visitThenRemoveElsewhere()
    await expect(library.addTag(game, 'RPG')).rejects.toThrow('no longer in your library')
    await expect(library.removeTag(game, 'RPG')).rejects.toThrow('no longer in your library')
    const results = await act(() => library.addTagToSeveral([game], 'RPG'))
    expect(results).toEqual([{ id: game.id, name: 'Game', problem: 'The game is no longer in your library.' }])
    expect(games.size).toBe(0)
  })

  it('still loses its saves when they are to be erased', async () => {
    const game = await visitThenRemoveElsewhere()
    await storeBackup(game.id, 'SRAM', { data: new Uint8Array([5]) })
    await act(() => library.remove(game, { eraseProgress: true }))
    expect(names()).toEqual([])
    expect(backups.size).toBe(0)
  })

  it('can be removed', async () => {
    const game = await visitThenRemoveElsewhere()
    await act(() => library.remove(game, { eraseProgress: false }))
    expect(names()).toEqual([])
  })
})
