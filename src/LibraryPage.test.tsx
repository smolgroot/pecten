import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashRom } from './backupStorage'
import { fakeIndexedDB } from './fakeIndexedDB'
import { LibraryPage } from './LibraryPage'
import type { SavedGame } from './savedGames'
import { useLibrary } from './useLibrary'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SCREENSHOT = 'data:image/png;base64,AAAA'

let records: Map<string, unknown>
let backups: Map<string, unknown>
let states: Map<string, unknown>
let faults: { reads?: Error; writes?: Error; writesTo?: Record<string, Error> }
let container: HTMLDivElement
let root: Root
const onPlay = vi.fn<(game: SavedGame) => void>()
const onError = vi.fn<(message: string) => void>()

/** Accepts files that start with the letter R, for ROM. Throws a string, as the core does. */
const core = {
  inspect_rom: (rom: Uint8Array) => {
    if (rom[0] !== 'R'.charCodeAt(0)) throw 'invalid Nintendo logo field'
    return 'ROM'
  },
}
const loadCore = async () => core

/** Goes to another page and back, while the library stays as in the app. */
let showPage: (visible: boolean) => void

function Page() {
  const library = useLibrary({ loadCore })
  const [visible, setVisible] = useState(true)
  useEffect(() => { showPage = setVisible }, [])
  return visible && <LibraryPage library={library} onPlay={onPlay} onError={onError} />
}

/** A made-up ROM hash for each name, so that every game is a ROM of its own. */
const romHash = (name: string) => Array.from(name, (letter) => letter.charCodeAt(0).toString(16)).join('').padEnd(64, '0')

function store(name: string, details: Partial<SavedGame> = {}) {
  records.set(romHash(name), { id: romHash(name), name, playedAt: 1, screenshot: SCREENSHOT, rom: new ArrayBuffer(4), ...details })
}

/** Waits for the page to show the result of a database request. */
const eventually = (check: () => void) => vi.waitFor(async () => {
  await act(async () => {})
  check()
})

async function open() {
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Page /></MemoryRouter>))
  await eventually(() => expect(shown()).toHaveLength(records.size))
}

function close() {
  act(() => root.unmount())
}

/** A visible control by its accessible name. Menus and dialogs may sit outside the page. */
function control(name: string) {
  const found = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')]
    .find((element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === name)
  if (!found) throw new Error(`No control named "${name}"`)
  return found
}

const click = (name: string) => act(() => control(name).click())
const shown = () => [...container.querySelectorAll('article h2')].map((title) => title.textContent)
const cover = (name: string) => control(`Play ${name}`)
const coverImage = (name: string) => cover(name).querySelector('img')
const failCover = (name: string) => act(() => { coverImage(name)!.dispatchEvent(new Event('error')) })

function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  act(() => {
    // Past React's own setter, so that it sees a change.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

beforeEach(() => {
  records = new Map()
  backups = new Map()
  states = new Map()
  faults = {}
  vi.stubGlobal('indexedDB', fakeIndexedDB({ 'gba-wasm-library/games': records, 'gba-wasm-saves/backups': backups, 'gba-wasm-saves/states': states }, faults))
  localStorage.clear()
  onPlay.mockClear()
  onError.mockClear()
  container = document.body.appendChild(document.createElement('div'))
})

afterEach(() => {
  close()
  container.remove()
  vi.unstubAllGlobals()
})

describe('covers', () => {
  it('tries the bundled box art, the libretro covers, and the screenshot, then shows the title', async () => {
    store('Golden Sun (Europe)')
    await open()
    expect(coverImage('Golden Sun (Europe)')!.getAttribute('src')).toBe('/boxart/golden-sun.webp')
    failCover('Golden Sun (Europe)')
    expect(coverImage('Golden Sun (Europe)')!.getAttribute('src')).toBe('https://raw.githubusercontent.com/libretro-thumbnails/Nintendo_-_Game_Boy_Advance/master/Named_Boxarts/Golden%20Sun%20(Europe).png')
    failCover('Golden Sun (Europe)')
    expect(coverImage('Golden Sun (Europe)')!.getAttribute('src')).toBe('https://thumbnails.libretro.com/Nintendo%20-%20Game%20Boy%20Advance/Named_Boxarts/Golden%20Sun%20(Europe).png')
    failCover('Golden Sun (Europe)')
    expect(coverImage('Golden Sun (Europe)')!.getAttribute('src')).toBe(SCREENSHOT)
    failCover('Golden Sun (Europe)')
    expect(coverImage('Golden Sun (Europe)')).toBeNull()
    expect(cover('Golden Sun (Europe)').textContent).toContain('Golden Sun')
  })

  it('shows the title at once when a game without box art has no screenshot', async () => {
    store('Homebrew', { screenshot: '' })
    await open()
    failCover('Homebrew')
    failCover('Homebrew')
    expect(coverImage('Homebrew')).toBeNull()
    expect(cover('Homebrew').textContent).toContain('Homebrew')
  })

  it('starts the game when clicked', async () => {
    store('Homebrew')
    await open()
    click('Play Homebrew')
    expect(onPlay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: romHash('Homebrew') }))
  })
})

describe('layout', () => {
  const pressed = (name: string) => control(name).getAttribute('aria-pressed')

  it('is a grid until the player chooses the list, and remembers the choice', async () => {
    store('Homebrew', { playedAt: Date.UTC(2026, 0, 2) })
    await open()
    expect([pressed('Grid'), pressed('List')]).toEqual(['true', 'false'])
    expect(container.textContent).not.toContain('Last played')
    click('List')
    expect([pressed('Grid'), pressed('List')]).toEqual(['false', 'true'])
    expect(container.textContent).toContain('Last played')

    close()
    await open()
    expect(pressed('List')).toBe('true')
    click('Grid')
    close()
    await open()
    expect(pressed('Grid')).toBe('true')
  })

  it('still switches when the browser refuses to remember it', async () => {
    store('Homebrew')
    await open()
    vi.stubGlobal('localStorage', { setItem: () => { throw new Error('denied') } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    click('List')
    expect(pressed('List')).toBe('true')
    warn.mockRestore()
  })

  it.each(['Grid', 'List'])('searches, sorts, and filters favorites in the %s', async (layout) => {
    localStorage.setItem('pecten.playTime', JSON.stringify({ Beta: 120_000, Gamma: 60_000 }))
    store('Alpha', { playedAt: 1 })
    store('Beta', { playedAt: 2 })
    store('Gamma', { playedAt: 3 })
    await open()
    click(layout)
    expect(shown()).toEqual(['Gamma', 'Beta', 'Alpha'])

    const sort = container.querySelector('select')!
    change(sort, 'name')
    expect(shown()).toEqual(['Alpha', 'Beta', 'Gamma'])
    change(sort, 'playTime')
    expect(shown()).toEqual(['Beta', 'Gamma', 'Alpha'])

    click('Add to favorites: Alpha')
    await eventually(() => expect(shown()).toEqual(['Alpha', 'Beta', 'Gamma']))
    click('Favorites 1')
    expect(shown()).toEqual(['Alpha'])
    click('All 3')

    change(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'GAM')
    expect(shown()).toEqual(['Gamma'])
  })
})

describe('deleting from the menu', () => {
  beforeEach(async () => {
    store('Alpha')
    store('Beta')
    await open()
    control('Options for Alpha').focus()
    click('Options for Alpha')
    click('Delete')
    await eventually(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  })

  it('deletes only that game, after a confirmation', async () => {
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Alpha')
    expect(document.activeElement).toBe(control('Keep it'))
    expect(records.size).toBe(2)
    click('Delete')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await eventually(() => expect([...records.keys()]).toEqual([romHash('Beta')]))
    await eventually(() => expect(shown()).toEqual(['Beta']))
  })

  it('keeps the game when the player declines', async () => {
    click('Keep it')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect([...records.keys()]).toEqual([romHash('Alpha'), romHash('Beta')])
  })

  it('reports a deletion that the browser refuses, and keeps the game', async () => {
    faults.writes = new Error('disk full')
    click('Delete')
    await eventually(() => expect(onError).toHaveBeenCalledExactlyOnceWith('Could not delete the game: disk full'))
    expect(shown()).toEqual(['Alpha', 'Beta'])
  })
})

describe('the progress of a deleted game', () => {
  const erase = () => document.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!
  const playTimes = () => JSON.parse(localStorage.getItem('pecten.playTime')!) as unknown

  function storeProgress(romHash: string) {
    backups.set(romHash, { romHash })
    for (const slot of [0, 1, 2, 3]) states.set(`${romHash}:${slot}`, { id: `${romHash}:${slot}` })
  }

  async function askToDelete(name: string) {
    control(`Options for ${name}`).focus()
    click(`Options for ${name}`)
    click('Delete')
    await eventually(() => expect(erase()).not.toBeNull())
  }

  beforeEach(() => {
    for (const name of ['Alpha', 'Beta']) {
      store(name)
      storeProgress(romHash(name))
    }
    localStorage.setItem('pecten.playTime', JSON.stringify({ Alpha: 60_000, Beta: 120_000 }))
  })

  it('is kept by default', async () => {
    await open()
    await askToDelete('Alpha')
    expect(erase().checked).toBe(false)
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('cannot be undone')
    click('Delete')
    await eventually(() => expect(shown()).toEqual(['Beta']))
    expect([backups.size, states.size]).toEqual([2, 8])
    expect(playTimes()).toEqual({ Alpha: 60_000, Beta: 120_000 })
  })

  it('is erased on request, and only that of the chosen game', async () => {
    await open()
    await askToDelete('Alpha')
    act(() => erase().click())
    expect([records.size, backups.size, states.size]).toEqual([2, 2, 8])
    click('Delete')
    await eventually(() => expect(shown()).toEqual(['Beta']))
    expect([...backups.keys()]).toEqual([romHash('Beta')])
    expect([...states.keys()]).toEqual([0, 1, 2, 3].map((slot) => `${romHash('Beta')}:${slot}`))
    expect(playTimes()).toEqual({ Beta: 120_000 })
  })

  it('keeps the play time that another game of the same name shares', async () => {
    records.set('f'.repeat(64), { ...(records.get(romHash('Alpha')) as SavedGame), id: 'f'.repeat(64) })
    await open()
    await askToDelete('Alpha')
    act(() => erase().click())
    click('Delete')
    await eventually(() => expect(shown()).toHaveLength(2))
    expect(backups.size).toBe(1)
    expect(playTimes()).toEqual({ Alpha: 60_000, Beta: 120_000 })
  })

  it.each(['Keep it', 'Cancel', 'Escape'])('survives %s, which returns to the menu button and forgets the option', async (way) => {
    await open()
    await askToDelete('Alpha')
    act(() => erase().click())
    if (way === 'Escape') act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    else click(way)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(control('Options for Alpha'))
    expect([records.size, backups.size, states.size]).toEqual([2, 2, 8])
    await askToDelete('Alpha')
    expect(erase().checked).toBe(false)
  })

  it('leaves the game in the library when it cannot be erased, to try again', async () => {
    const working = indexedDB
    const refusing = fakeIndexedDB({ 'gba-wasm-saves/backups': backups, 'gba-wasm-saves/states': states }, { writes: new Error('storage is broken') })
    vi.stubGlobal('indexedDB', { open: (name: string) => (name === 'gba-wasm-saves' ? refusing : working).open(name) })
    await open()
    await askToDelete('Alpha')
    act(() => erase().click())
    click('Delete')
    await eventually(() => expect(onError).toHaveBeenCalledExactlyOnceWith('Could not delete the game: storage is broken'))
    expect(shown()).toEqual(['Alpha', 'Beta'])
    expect([records.size, backups.size, states.size]).toEqual([2, 2, 8])
    expect(playTimes()).toEqual({ Alpha: 60_000, Beta: 120_000 })

    vi.stubGlobal('indexedDB', working)
    await askToDelete('Alpha')
    act(() => erase().click())
    click('Delete')
    await eventually(() => expect(shown()).toEqual(['Beta']))
    expect(backups.size).toBe(1)
  })

  it('is found by the contents of the ROM when its entry could not be merged', async () => {
    const rom = new Uint8Array([1, 2, 3])
    const hash = await hashRom(rom)
    records.set('old', { id: 'old', name: 'Old', playedAt: 0, screenshot: '', rom: rom.buffer })
    storeProgress(hash)
    faults.writes = new Error('busy')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await open()
    await eventually(() => expect(warn).toHaveBeenCalled())
    warn.mockRestore()
    faults.writes = undefined
    await askToDelete('Old')
    act(() => erase().click())
    click('Delete')
    await eventually(() => expect(shown()).toHaveLength(2))
    expect([...backups.keys()]).toEqual([romHash('Alpha'), romHash('Beta')])
    expect(states.size).toBe(8)
  })
})

describe('adding ROMs', () => {
  const report = () => container.querySelector('[role="status"]')!.textContent
  const reported = () => [...container.querySelectorAll('[role="status"] li')].map((item) => item.textContent)
  const stored = () => [...records.values()] as SavedGame[]

  /** A file with this text; `onRead` runs when the page reads it. */
  function file(name: string, text: string, onRead = () => {}) {
    return { name, size: text.length, arrayBuffer: async () => { onRead(); return new TextEncoder().encode(text).slice().buffer } }
  }

  async function addRoms(...files: ReturnType<typeof file>[]) {
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await eventually(() => expect(control('Dismiss')).toBeDefined())
  }

  it('is offered by the empty library, and takes several files', async () => {
    await open()
    const picker = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    click('Add ROMs')
    expect(picker).toHaveBeenCalledOnce()
    expect(picker.mock.contexts[0]).toHaveProperty('multiple', true)
    picker.mockRestore()
  })

  it('adds every valid ROM without starting it, after the games already played', async () => {
    store('Played')
    await open()
    await addRoms(file('Beta (Europe).gba', 'R beta'), file('Alpha.BIN', 'R alpha'))
    expect(shown()).toEqual(['Played', 'Alpha', 'Beta (Europe)'])
    expect(report()).toContain('2 games added')
    expect(onPlay).not.toHaveBeenCalled()
    const card = [...container.querySelectorAll('article')][1]
    expect(card.textContent).toContain('Not played yet')
    click('List')
    expect(card.textContent).not.toContain('Last played')
    click('Dismiss')
    expect(report()).toBe('')
  })

  it('tells a game that was only just started from one never started', async () => {
    store('Started')
    await open()
    expect(container.textContent).toContain('< 1 min')
    expect(container.textContent).not.toContain('Not played yet')
  })

  it('shows the play time that returns with a game that was deleted', async () => {
    localStorage.setItem('pecten.playTime', JSON.stringify({ Back: 120_000 }))
    await open()
    await addRoms(file('Back.gba', 'R back'))
    expect(container.textContent).toContain('2 min')
    expect(container.textContent).not.toContain('Not played yet')
  })

  it('names the files that are not valid ROMs, with the reason, and adds the others', async () => {
    await open()
    const unreadable = file('Gone.gba', '', () => { throw new Error('file not found') })
    await addRoms(file('Notes.gba', 'text'), unreadable, file('Alpha.gba', 'R alpha'))
    expect(shown()).toEqual(['Alpha'])
    expect(report()).toContain('1 game added')
    expect(reported()).toEqual(['Notes.gba: not a valid ROM (invalid Nintendo logo field)', 'Gone.gba: file not found'])
  })

  it('leaves a ROM that is already there as it is, and says so', async () => {
    await open()
    await addRoms(file('Alpha.gba', 'R alpha'))
    click('Add to favorites: Alpha')
    await eventually(() => expect(stored()[0].favorite).toBe(true))
    const before = structuredClone(stored())

    await addRoms(file('Alpha.gba', 'R alpha'), file('Renamed.gba', 'R alpha'), file('Beta.gba', 'R beta'), file('Beta copy.gba', 'R beta'))
    expect(shown()).toEqual(['Alpha', 'Beta'])
    expect(stored()[0]).toEqual(before[0])
    expect(reported()).toEqual(['Alpha.gba: already in your library', 'Renamed.gba: already in your library as Alpha', 'Beta copy.gba: already in your library as Beta'])
  })

  it('recognizes a ROM that an earlier version stored under another id', async () => {
    records.set('old', { id: 'old', name: 'Old', playedAt: 5, screenshot: '', rom: new TextEncoder().encode('R old').slice().buffer })
    await open()
    await addRoms(file('New.gba', 'R old'))
    expect(stored()).toMatchObject([{ name: 'Old', playedAt: 5 }])
    expect(reported()).toEqual(['New.gba: already in your library as Old'])
  })

  it('stores each ROM before it reads the next, and keeps them when storage runs out', async () => {
    await open()
    const full = () => {
      expect(stored().map((game) => game.name)).toEqual(['Alpha'])
      faults.writes = new DOMException('', 'QuotaExceededError')
    }
    await addRoms(file('Alpha.gba', 'R alpha'), file('Beta.gba', 'R beta', full), file('Gamma.gba', 'R gamma'))
    expect(shown()).toEqual(['Alpha'])
    expect(report()).toContain('1 game added')
    expect(reported()).toEqual(['Beta.gba: the browser has no storage space left for it', 'Gamma.gba: the browser has no storage space left for it'])
  })
})

describe('tags', () => {
  const dialog = () => document.querySelector('[role="dialog"]')
  const card = (name: string) => [...container.querySelectorAll('article')].find((article) => article.querySelector('h2')!.textContent === name)!
  const tagsOf = (name: string) => [...card(name).querySelectorAll('[aria-label="Tags"] li')].map((tag) => tag.textContent)
  const storedTags = (name: string) => (records.get(romHash(name)) as SavedGame).tags
  const group = (name: string) => document.querySelector(`[role="group"][aria-label="${name}"]`)
  const options = (name: string) => [...group(name)?.querySelectorAll('button') ?? []].map((button) => button.textContent)
  const option = (name: string, tag: string) => [...group(name)!.querySelectorAll('button')].find((button) => button.textContent === tag)!
  const toggle = (tag: string) => act(() => option('Tags', tag).click())
  const filterBy = (tag: string) => act(() => option('Filter by tag', tag).click())
  const newTag = () => document.querySelector<HTMLInputElement>('input[aria-label="New tag"]')!
  const typeTag = (tag: string) => {
    change(newTag(), tag)
    act(() => newTag().form!.requestSubmit())
  }
  async function editTags(name: string) {
    control(`Options for ${name}`).focus()
    click(`Options for ${name}`)
    click('Edit tags')
    await eventually(() => expect(dialog()).not.toBeNull())
  }
  const SUGGESTED = ['Platformer', 'Shooter', 'RPG', 'Action', 'Adventure', 'Puzzle', 'Racing', 'Sports', 'Fighting', 'Strategy']

  it('adds and removes suggested and custom tags, and shows them in both layouts', async () => {
    store('Alpha')
    await open()
    expect(tagsOf('Alpha')).toEqual([])
    expect(group('Filter by tag')).toBeNull()
    await editTags('Alpha')
    expect(options('Tags')).toEqual(SUGGESTED)
    toggle('RPG')
    await eventually(() => expect(option('Tags', 'RPG').getAttribute('aria-pressed')).toBe('true'))
    typeTag('  To finish ')
    await eventually(() => expect(options('Tags')).toEqual([...SUGGESTED, 'To finish']))
    expect(newTag().value).toBe('')
    expect(tagsOf('Alpha')).toEqual(['RPG', 'To finish'])
    click('List')
    expect(tagsOf('Alpha')).toEqual(['RPG', 'To finish'])
    expect(options('Filter by tag')).toEqual(['RPG', 'To finish'])

    toggle('RPG')
    await eventually(() => expect(tagsOf('Alpha')).toEqual(['To finish']))
    expect(storedTags('Alpha')).toEqual(['To finish'])
    // No game uses the custom tag any more.
    toggle('To finish')
    await eventually(() => expect(options('Tags')).toEqual(SUGGESTED))
    expect(group('Filter by tag')).toBeNull()
    expect(dialog()!.contains(document.activeElement)).toBe(true)

    click('Done')
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(control('Options for Alpha'))
  })

  it('treats tags that differ in case or surrounding spaces as one, and refuses empty ones', async () => {
    store('Alpha', { tags: ['To finish'] })
    store('Beta')
    await open()
    await editTags('Beta')
    typeTag('   ')
    typeTag(' rpg')
    await eventually(() => expect(tagsOf('Beta')).toEqual(['RPG']))
    typeTag('TO FINISH ')
    await eventually(() => expect(tagsOf('Beta')).toEqual(['RPG', 'To finish']))
    typeTag('to finish')
    await eventually(() => expect(newTag().value).toBe(''))
    expect(storedTags('Beta')).toEqual(['RPG', 'To finish'])
  })

  it('reports a change that the browser refuses, and keeps what was typed', async () => {
    store('Alpha')
    await open()
    await editTags('Alpha')
    faults.writes = new Error('disk full')
    typeTag('To finish')
    await eventually(() => expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Could not update the tags: disk full'))
    expect(newTag().value).toBe('To finish')
    expect(tagsOf('Alpha')).toEqual([])
  })

  it('filters by several tags together with search and favorites, and clears them in one click', async () => {
    store('Alpha', { tags: ['RPG', 'Action'], favorite: true })
    store('Beta', { tags: ['RPG'] })
    store('Gamma')
    await open()
    filterBy('RPG')
    expect(shown()).toEqual(['Alpha', 'Beta'])
    filterBy('Action')
    expect(shown()).toEqual(['Alpha'])
    filterBy('Action')
    click('Favorites 1')
    expect(shown()).toEqual(['Alpha'])
    change(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'beta')
    expect(shown()).toEqual([])
    click('Show all games')
    expect(shown()).toHaveLength(3)
    expect(option('Filter by tag', 'RPG').getAttribute('aria-pressed')).toBe('false')
  })

  it('stops filtering by a tag that is no longer in use', async () => {
    store('Alpha', { tags: ['To finish'] })
    store('Beta')
    await open()
    filterBy('To finish')
    expect(shown()).toEqual(['Alpha'])
    await editTags('Alpha')
    toggle('To finish')
    await eventually(() => expect(shown()).toHaveLength(2))
    typeTag('To finish')
    await eventually(() => expect(tagsOf('Alpha')).toEqual(['To finish']))
    expect(shown()).toHaveLength(2)
  })
})

describe('several games at once', () => {
  const dialog = () => document.querySelector('[role="dialog"]')
  const selected = () => [...container.querySelectorAll('article button[aria-pressed="true"]')].map((button) => button.getAttribute('aria-label')!.replace('Select ', ''))
  const searchField = () => container.querySelector<HTMLInputElement>('input[type="search"]')!
  const search = (query: string) => change(searchField(), query)
  const text = () => container.textContent

  beforeEach(async () => {
    store('Alpha', { tags: ['Puzzle'] })
    store('Beta', { favorite: true })
    store('Gamma')
    await open()
  })

  it.each(['Grid', 'List'])('selects games in the %s instead of starting them, until the player leaves', async (layout) => {
    const before = structuredClone(records)
    click(layout)
    click('Select')
    expect(text()).toContain('0 selected')
    expect(control('Delete')).toHaveProperty('disabled', true)
    expect(control('Add tag')).toHaveProperty('disabled', true)
    click('Select Alpha')
    click('Select Beta')
    expect(selected()).toEqual(['Beta', 'Alpha'])
    expect(text()).toContain('2 selected')
    click('Select Alpha')
    expect(selected()).toEqual(['Beta'])

    click('Select')
    expect(text()).not.toContain('selected')
    expect(records).toEqual(before)
    expect(onPlay).not.toHaveBeenCalled()
    click('Select')
    expect(selected()).toEqual([])
    click('Select')
    click('Play Alpha')
    expect(onPlay).toHaveBeenCalledOnce()
  })

  it('selects all games shown, or none, and drops those that a search or filter hides', () => {
    click('Select')
    click('Select all')
    expect(selected()).toEqual(['Beta', 'Alpha', 'Gamma'])
    click('Select none')
    expect(selected()).toEqual([])

    click('Select all')
    search('alp')
    expect(text()).toContain('1 selected')
    search('')
    expect(selected()).toEqual(['Alpha'])
    click('Select all')
    click('Favorites 1')
    click('All 3')
    expect(selected()).toEqual(['Beta'])
    click('Select all')
    click('Puzzle')
    click('Puzzle')
    expect(selected()).toEqual(['Alpha'])
    search('nothing')
    expect(text()).toContain('0 selected')
    search('')
    search('a')
    click('Select all')
    expect(selected()).toHaveLength(3)
  })

  const problems = () => [...container.querySelectorAll('[role="alert"] li')].map((item) => item.textContent)

  it('deletes the selected games after one confirmation, and leaves Select mode', async () => {
    backups.set(romHash('Alpha'), { romHash: romHash('Alpha') })
    click('Select')
    click('Select Alpha')
    click('Select Gamma')
    click('Delete')
    expect(dialog()!.textContent).toContain('Delete 2 games?')
    expect(records.size).toBe(3)
    click('Keep them')
    expect(selected()).toEqual(['Alpha', 'Gamma'])

    click('Delete')
    act(() => dialog()!.querySelector<HTMLElement>('.danger-button')!.click())
    expect(dialog()).toBeNull()
    await eventually(() => expect(shown()).toEqual(['Beta']))
    expect([...records.keys()]).toEqual([romHash('Beta')])
    expect(backups.size).toBe(1)
    expect(text()).not.toContain('selected')
    expect(problems()).toEqual([])
  })

  it('erases the progress of the selected games on request', async () => {
    for (const name of ['Alpha', 'Beta', 'Gamma']) backups.set(romHash(name), { romHash: romHash(name) })
    localStorage.setItem('pecten.playTime', JSON.stringify({ Alpha: 1, Beta: 2, Gamma: 3 }))
    click('Select')
    click('Select Alpha')
    click('Select Gamma')
    click('Delete')
    act(() => dialog()!.querySelector<HTMLInputElement>('input')!.click())
    act(() => dialog()!.querySelector<HTMLElement>('.danger-button')!.click())
    await eventually(() => expect(shown()).toEqual(['Beta']))
    expect([...backups.keys()]).toEqual([romHash('Beta')])
    expect(JSON.parse(localStorage.getItem('pecten.playTime')!)).toEqual({ Beta: 2 })
  })

  it('names the games that could not be deleted, and keeps only those selected', async () => {
    faults.writesTo = { [romHash('Alpha')]: new Error('disk full') }
    click('Select')
    click('Select all')
    click('Delete')
    act(() => dialog()!.querySelector<HTMLElement>('.danger-button')!.click())
    // Nothing can be changed meanwhile.
    expect(text()).toContain('Deleting 1 of 3')
    for (const name of ['Select', 'Select Alpha', 'Select all', 'Select none', 'Add tag', 'Delete', 'Favorites 1', 'Puzzle']) expect(control(name)).toHaveProperty('disabled', true)
    expect(searchField().disabled).toBe(true)

    await eventually(() => expect(shown()).toEqual(['Alpha']))
    expect(problems()).toEqual(['Alpha: disk full'])
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('1 game could not be deleted')
    expect(selected()).toEqual(['Alpha'])

    faults.writesTo = undefined
    click('Delete')
    act(() => dialog()!.querySelector<HTMLElement>('.danger-button')!.click())
    await eventually(() => expect(text()).toContain('No games yet'))
    expect(problems()).toEqual([])
  })

  it('still tells which games failed after the player has left the page meanwhile', async () => {
    faults.writesTo = { [romHash('Alpha')]: new Error('disk full') }
    click('Select')
    click('Select all')
    click('Delete')
    act(() => dialog()!.querySelector<HTMLElement>('.danger-button')!.click())
    act(() => showPage(false))
    act(() => showPage(true))
    expect(control('Select')).toHaveProperty('disabled', true)
    await eventually(() => expect(problems()).toEqual(['Alpha: disk full']))
    click('Dismiss')
    expect(problems()).toEqual([])
  })

  const storedTags = () => ['Alpha', 'Beta', 'Gamma'].map((name) => (records.get(romHash(name)) as SavedGame).tags ?? [])
  const newTag = () => dialog()!.querySelector<HTMLInputElement>('input[aria-label="New tag"]')!
  function typeTag(tag: string) {
    change(newTag(), tag)
    act(() => newTag().form!.requestSubmit())
  }

  it('adds a suggested tag to the selected games, which keep their other tags', async () => {
    click('Select')
    click('Select Alpha')
    click('Select Gamma')
    click('Add tag')
    expect(dialog()!.textContent).toContain('2 games')
    click('RPG')
    expect(dialog()).toBeNull()
    expect(text()).toContain('Tagging 1 of 2')
    await eventually(() => expect(text()).not.toMatch(/Tagging|selected/))
    expect(storedTags()).toEqual([['Puzzle', 'RPG'], [], ['RPG']])
    click('RPG')
    expect(shown()).toEqual(['Alpha', 'Gamma'])
  })

  it('adds a custom tag in the spelling already in use', async () => {
    store('Gamma', { tags: ['To finish'] })
    close()
    await open()
    click('Select')
    click('Select all')
    click('Add tag')
    typeTag(' to FINISH ')
    await eventually(() => expect(text()).not.toMatch(/Tagging|selected/))
    expect(storedTags()).toEqual([['Puzzle', 'To finish'], ['To finish'], ['To finish']])
  })

  it('names the games that could not be tagged, and keeps only those selected', async () => {
    faults.writesTo = { [romHash('Alpha')]: new Error('disk full'), [romHash('Gamma')]: new Error('busy') }
    click('Select')
    click('Select all')
    click('Add tag')
    click('RPG')
    await eventually(() => expect(problems()).toEqual(['Alpha: disk full', 'Gamma: busy']))
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('2 games could not be tagged')
    expect(selected()).toEqual(['Alpha', 'Gamma'])
    expect(storedTags()).toEqual([['Puzzle'], ['RPG'], []])
  })

  it('changes nothing when the tag dialog is closed, and returns to its button', () => {
    click('Select')
    click('Select Alpha')
    control('Add tag').focus()
    click('Add tag')
    click('Cancel')
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(control('Add tag'))
    expect(selected()).toEqual(['Alpha'])
    expect(storedTags()).toEqual([['Puzzle'], [], []])
  })

  it('leaves the focus on the Select button when its games have been changed', async () => {
    click('Select')
    click('Select Gamma')
    control('Add tag').focus()
    click('Add tag')
    click('RPG')
    await eventually(() => expect(text()).not.toMatch(/Tagging|selected/))
    expect(document.activeElement).toBe(control('Select'))
  })
})
