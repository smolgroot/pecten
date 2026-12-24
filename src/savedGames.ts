import { eraseSaves, hashRom } from './backupStorage'
import { movePlayTimes, removePlayTime } from './playStats'
import { withoutTag, withTag } from './tags'

/** One ROM in the library. */
export type SavedGame = {
  /** The hash of the ROM (`hashRom`). Entries of earlier versions have a random id until they are merged. */
  id: string
  name: string
  /** When the game was last started. Absent until it is started for the first time. */
  playedAt?: number
  screenshot: string
  rom: ArrayBuffer
  /** Pinned to the top of the library. Absent on entries stored before favorites existed. */
  favorite?: boolean
  /** In the order they were added. Absent on entries stored before tags existed. */
  tags?: string[]
}

// Named before the rename to Pecten; kept so stored data stays readable.
const DATABASE_NAME = 'gba-wasm-library'
const STORE_NAME = 'games'

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** The name a game gets from its ROM file. */
export const gameNameFromFile = (fileName: string) => fileName.replace(/\.(gba|bin)$/i, '')

/** The last game started first, and games never started at the end. */
export const newestFirst = (a: SavedGame, b: SavedGame) => (b.playedAt ?? 0) - (a.playedAt ?? 0)

export async function getSavedGames(): Promise<SavedGame[]> {
  const database = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll()
    request.onsuccess = () => {
      database.close()
      resolve((request.result as SavedGame[]).sort(newestFirst))
    }
    request.onerror = () => { database.close(); reject(request.error) }
  })
}

export const isRomHash = (id: string) => /^[0-9a-f]{64}$/.test(id)

/** Runs one transaction that changes the library; `change` starts its requests. Resolves once it is stored. */
async function changeLibrary(change: (store: IDBObjectStore) => void) {
  const database = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    transaction.oncomplete = () => { database.close(); resolve() }
    // Every failure ends here. The error event comes earlier, when the transaction may not have its error yet.
    transaction.onabort = () => { database.close(); reject(transaction.error ?? new Error('Updating the library was aborted by the browser.')) }
    change(transaction.objectStore(STORE_NAME))
  })
}

/**
 * Stores what `update` makes of the entry of a ROM. When that renames the entry, its play time follows,
 * unless another ROM still uses the old name.
 */
async function updateEntry(id: string, update: (stored: SavedGame | undefined) => SavedGame | undefined) {
  let renamed: { from: string; to: string } | undefined
  await changeLibrary((store) => {
    const request = store.get(id)
    request.onsuccess = () => {
      const stored = request.result as SavedGame | undefined
      const game = update(stored)
      if (!game) return
      store.put(game)
      if (!stored || stored.name === game.name) return
      const others = store.getAll()
      others.onsuccess = () => {
        const shared = (others.result as SavedGame[]).some((other) => other.id !== id && other.name === stored.name)
        if (!shared) renamed = { from: stored.name, to: game.name }
      }
    }
  })
  if (!renamed) return
  try {
    movePlayTimes(new Map([[renamed.from, renamed.to]]))
  } catch (error) {
    console.warn('Could not move the play time to the new name', error)
  }
}

/** The library has no entry with the id to change, because it was deleted or has another id by now. */
export class MissingGameError extends Error {
  constructor() {
    super('The game is no longer in your library.')
    this.name = 'MissingGameError'
  }
}

/** As `updateEntry`, for an entry that must exist. Rejects with `MissingGameError` when it does not. */
async function changeEntry(id: string, change: (stored: SavedGame) => SavedGame) {
  let found = false
  await updateEntry(id, (stored) => {
    if (!stored) return
    found = true
    return change(stored)
  })
  if (!found) throw new MissingGameError()
}

/** Adds a ROM that is being started, or updates its entry when the library already has it. */
export async function saveGame({ name, rom, screenshot }: { name: string; rom: Uint8Array; screenshot: string }) {
  const id = await hashRom(rom)
  await updateEntry(id, (stored) => ({
    ...stored,
    id,
    name,
    playedAt: Date.now(),
    screenshot: screenshot || stored?.screenshot || '',
    rom: rom.slice().buffer as ArrayBuffer,
  }))
}

/**
 * Adds a ROM without starting it. When the library already has it, changes nothing and returns the name it
 * has there.
 */
export async function addUnplayedGame(name: string, rom: ArrayBuffer): Promise<string | undefined> {
  const id = await hashRom(new Uint8Array(rom))
  let knownAs: string | undefined
  await updateEntry(id, (stored) => {
    knownAs = stored?.name
    return stored ? undefined : { id, name, screenshot: '', rom }
  })
  return knownAs
}

/** Records that a game was started. The name it was started under is kept, because its play time is counted under it. */
export async function markSavedGamePlayed(id: string, name: string) {
  await changeEntry(id, (stored) => ({ ...stored, name, playedAt: Date.now() }))
}

/** Replaces the library picture of a ROM, for example with a save-state frame. */
export async function updateSavedGameScreenshot(id: string, screenshot: string) {
  await changeEntry(id, (stored) => ({ ...stored, screenshot }))
}

/**
 * Merges the entries that earlier versions stored for the same ROM, and identifies each by its ROM hash.
 * Returns the new id of every entry that had another one.
 *
 * Hashing would end a transaction left open for it, so it comes first. The entries are then replaced in
 * one transaction, and only if nothing has changed them since they were read; otherwise this starts over.
 * Play time moves just before, in one write, so repeating an interrupted merge does not count it twice.
 */
export async function mergeSavedGames(): Promise<Map<string, string>> {
  const hashes = new Map<string, string>()
  for (;;) {
    const stored = await getSavedGames()
    const unhashed = stored.filter((game) => !isRomHash(game.id) && !hashes.has(game.id))
    if (unhashed.length > 0) {
      for (const game of unhashed) hashes.set(game.id, await hashRom(new Uint8Array(game.rom)))
      // Hashing takes a while: read again, so that the play time is moved for the entries as they are now.
      continue
    }
    if (stored.every((game) => isRomHash(game.id))) return hashes

    const copies = new Map<string, SavedGame[]>()
    for (const game of stored) {
      const id = hashes.get(game.id) ?? game.id
      copies.set(id, [...(copies.get(id) ?? []), game])
    }
    const merged = [...copies].map(([id, games]) => mergeCopies(id, games))
    const keptNames = new Set(merged.map((game) => game.name))
    const renames = new Map<string, string>()
    for (const { id, name } of merged) {
      for (const copy of copies.get(id)!) {
        if (!keptNames.has(copy.name) && !renames.has(copy.name)) renames.set(copy.name, name)
      }
    }
    movePlayTimes(renames)
    if (await replaceSavedGames(stored, merged)) return hashes
  }
}

/** One entry for the copies of a ROM, which are given newest first. */
function mergeCopies(id: string, copies: SavedGame[]): SavedGame {
  return {
    ...copies[0],
    id,
    screenshot: copies.find((game) => game.screenshot)?.screenshot ?? '',
    favorite: copies.some((game) => game.favorite),
    tags: copies.flatMap((game) => game.tags ?? []).reduce(withTag, []),
  }
}

/** Replaces the whole library in one transaction. Returns false, changing nothing, when it is no longer as `expected`. */
async function replaceSavedGames(expected: SavedGame[], games: SavedGame[]) {
  // The ROM bytes come out as `{}`, which is fine: an entry never changes to another ROM.
  const summary = (entries: SavedGame[]) => JSON.stringify(entries)
  let replaced = false
  await changeLibrary((store) => {
    const request = store.getAll()
    request.onsuccess = () => {
      if (summary((request.result as SavedGame[]).sort(newestFirst)) !== summary(expected)) return
      const kept = new Set(games.map((game) => game.id))
      for (const { id } of expected) if (!kept.has(id)) store.delete(id)
      for (const game of games) store.put(game)
      replaced = true
    }
  })
  return replaced
}

/** Erases the stored save, save states, and automatic snapshot of a game, and its play time unless another entry has its name. */
export async function eraseGameProgress(id: string, name: string, romHash: string) {
  // Read first, so that nothing is erased when the browser cannot read the library.
  const games = await getSavedGames()
  // The page may show a name that has changed since.
  const currentName = games.find((game) => game.id === id)?.name ?? name
  await eraseSaves(romHash)
  if (!games.some((game) => game.id !== id && game.name === currentName)) removePlayTime(currentName)
}

/** Rejects with `MissingGameError` when there is no such entry. */
export async function deleteSavedGame(id: string) {
  let found = false
  await changeLibrary((store) => {
    const request = store.get(id)
    request.onsuccess = () => {
      if (request.result === undefined) return
      found = true
      store.delete(id)
    }
  })
  if (!found) throw new MissingGameError()
}

export async function setSavedGameFavorite(id: string, favorite: boolean) {
  await changeEntry(id, (stored) => ({ ...stored, favorite }))
}

export async function addSavedGameTag(id: string, tag: string) {
  await updateEntry(id, (stored) => stored && { ...stored, tags: withTag(stored.tags ?? [], tag) })
}

export async function removeSavedGameTag(id: string, tag: string) {
  await updateEntry(id, (stored) => stored && { ...stored, tags: withoutTag(stored.tags ?? [], tag) })
}
