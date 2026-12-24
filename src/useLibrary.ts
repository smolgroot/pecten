import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addRomFiles, type AddRomsProgress } from './addRoms'
import { hashRom } from './backupStorage'
import { describeError } from './describeError'
import { addSavedGameTag, deleteSavedGame, eraseGameProgress, getSavedGames, isRomHash, markSavedGamePlayed, mergeSavedGames, removeSavedGameTag, saveGame, setSavedGameFavorite, updateSavedGameScreenshot, type SavedGame } from './savedGames'
import { loadPecten, type PectenModule } from './wasmBridge'

/** What became of one game of several. `problem` says why it was not changed. */
export type GameResult = { id: string; name: string; problem?: string }

export type SeveralProgress = { action: 'delete' | 'tag'; total: number; results: GameResult[]; done: boolean }

/** The ROMs kept on this device, newest first, and every way to change them. Changes reject when the browser refuses them. */
export type Library = {
  games: SavedGame[]
  /** The entry with an id, which may be the one it had before duplicates were merged. */
  find: (id: string) => SavedGame | undefined
  /** Adds a ROM that is being started, or updates its entry when the library already has it. */
  add: (game: { name: string; rom: Uint8Array; screenshot: string }) => Promise<void>
  /** Adds ROMs from files without starting them, one at a time. `adding` tells how it went. */
  addFiles: (files: File[]) => Promise<void>
  /** The files being added, or added last, until dismissed. Kept here so that it survives leaving the page. */
  adding: AddRomsProgress | null
  dismissAdding: () => void
  /** Records that a game of the library was started. */
  markPlayed: (game: SavedGame) => Promise<void>
  /** Deletes a game. When that fails, it stays in the library, even if its progress has been erased. */
  remove: (game: SavedGame, options: { eraseProgress: boolean }) => Promise<void>
  /** Deletes games one at a time, going on after a failure. `changing` tells how it went. */
  removeSeveral: (games: SavedGame[], options: { eraseProgress: boolean }) => Promise<GameResult[]>
  /** Adds a tag to games one at a time, going on after a failure. `changing` tells how it went. */
  addTagToSeveral: (games: SavedGame[], tag: string) => Promise<GameResult[]>
  /** The games being changed together, or changed last, until dismissed. Kept here like `adding`. */
  changing: SeveralProgress | null
  dismissChanging: () => void
  setFavorite: (id: string, favorite: boolean) => Promise<void>
  addTag: (id: string, tag: string) => Promise<void>
  removeTag: (id: string, tag: string) => Promise<void>
  /** Shows a gameplay frame as the picture of a ROM. */
  updateScreenshot: (romHash: string, screenshot: string) => Promise<void>
}

/**
 * Closes the game with this ROM if it is loaded, and keeps it closed while `change` runs. With
 * `keepProgress`, what the game has not stored yet is stored first; otherwise it is discarded.
 */
export type WithGameClosed = (romHash: string, options: { keepProgress: boolean }, change: () => Promise<void>) => Promise<void>

const nothingLoaded: WithGameClosed = (_romHash, _options, change) => change()

type LibraryOptions = {
  /** Provides the core that checks the ROMs being added. */
  loadCore?: () => Promise<Pick<PectenModule, 'inspect_rom'>>
  withGameClosed?: WithGameClosed
}

export function useLibrary({ loadCore = loadPecten, withGameClosed = nothingLoaded }: LibraryOptions = {}): Library {
  const [games, setGames] = useState<SavedGame[]>([])
  const [adding, setAdding] = useState<AddRomsProgress | null>(null)
  const [changing, setChanging] = useState<SeveralProgress | null>(null)
  const refresh = useCallback(async () => setGames(await getSavedGames()), [])

  // Merging duplicates of earlier versions gives entries a new id, while the page may still hold the old one.
  const mergedIds = useRef(new Map<string, string>())
  const merging = useRef<Promise<void>>(Promise.resolve())
  const currentId = (id: string) => mergedIds.current.get(id) ?? id

  useEffect(() => {
    let mounted = true
    const show = async () => {
      const stored = await getSavedGames()
      if (mounted) setGames(stored)
    }
    void show()
    merging.current = mergeSavedGames().then(async (ids) => {
      for (const [id, romHash] of ids) mergedIds.current.set(id, romHash)
      if (ids.size > 0) await show()
    }).catch((error: unknown) => console.warn('Could not merge duplicate library entries; trying again on the next visit', error))
    return () => { mounted = false }
  }, [])

  const find = useCallback((id: string) => games.find((game) => game.id === currentId(id)), [games])

  const add = useCallback(async (game: { name: string; rom: Uint8Array; screenshot: string }) => {
    await saveGame(game)
    await refresh()
  }, [refresh])

  const addFiles = useCallback(async (files: File[]) => {
    setAdding({ total: files.length, results: [], done: false })
    // Until then, a ROM may be stored under an id that is not its hash, and would be added twice.
    await merging.current
    const results = await addRomFiles(files, loadCore, (results) => setAdding({ total: files.length, results, done: false }))
    try {
      // Only once, because it reads every ROM of the library.
      await refresh()
    } finally {
      setAdding({ total: files.length, results, done: true })
    }
  }, [loadCore, refresh])

  const dismissAdding = useCallback(() => setAdding(null), [])

  const markPlayed = useCallback(async ({ id, name }: SavedGame) => {
    await markSavedGamePlayed(currentId(id), name)
    await refresh()
  }, [refresh])

  const changeSeveral = useCallback(async (action: SeveralProgress['action'], games: SavedGame[], change: (game: SavedGame) => Promise<void>) => {
    const total = games.length
    let results: GameResult[] = []
    setChanging({ action, total, results, done: false })
    for (const game of games) {
      const result: GameResult = { id: game.id, name: game.name }
      try {
        await change(game)
      } catch (error) {
        result.problem = describeError(error).message || 'unknown error'
      }
      results = [...results, result]
      setChanging({ action, total, results, done: false })
    }
    try {
      // Only once, because it reads every ROM of the library.
      await refresh()
    } finally {
      setChanging({ action, total, results, done: true })
    }
    return results
  }, [refresh])

  const dismissChanging = useCallback(() => setChanging(null), [])

  const deleteGame = useCallback(async ({ id: shownId, name, rom }: SavedGame, { eraseProgress }: { eraseProgress: boolean }) => {
    // The names of the entries decide whether their play time goes, so they must not change meanwhile.
    if (eraseProgress) await merging.current
    const romHash = isRomHash(shownId) ? shownId : await hashRom(new Uint8Array(rom))
    await withGameClosed(romHash, { keepProgress: !eraseProgress }, async () => {
      // The entry goes last, so that a failure leaves the game to try again.
      if (eraseProgress) await eraseGameProgress(currentId(shownId), name, romHash)
      await deleteSavedGame(currentId(shownId))
    })
  }, [withGameClosed])

  const remove = useCallback(async (game: SavedGame, options: { eraseProgress: boolean }) => {
    await deleteGame(game, options)
    await refresh()
  }, [deleteGame, refresh])

  const removeSeveral = useCallback((games: SavedGame[], options: { eraseProgress: boolean }) => (
    changeSeveral('delete', games, (game) => deleteGame(game, options))
  ), [changeSeveral, deleteGame])

  const setFavorite = useCallback(async (id: string, favorite: boolean) => {
    await setSavedGameFavorite(currentId(id), favorite)
    await refresh()
  }, [refresh])

  const addTag = useCallback(async (id: string, tag: string) => {
    await addSavedGameTag(currentId(id), tag)
    await refresh()
  }, [refresh])

  const addTagToSeveral = useCallback((games: SavedGame[], tag: string) => (
    changeSeveral('tag', games, (game) => addSavedGameTag(currentId(game.id), tag))
  ), [changeSeveral])

  const removeTag = useCallback(async (id: string, tag: string) => {
    await removeSavedGameTag(currentId(id), tag)
    await refresh()
  }, [refresh])

  const updateScreenshot = useCallback(async (romHash: string, screenshot: string) => {
    // Until then, the entry may not be stored under the hash of its ROM.
    await merging.current
    await updateSavedGameScreenshot(romHash, screenshot)
    await refresh()
  }, [refresh])

  return useMemo(() => ({ games, find, add, addFiles, adding, dismissAdding, markPlayed, remove, removeSeveral, addTagToSeveral, changing, dismissChanging, setFavorite, addTag, removeTag, updateScreenshot }), [games, find, add, addFiles, adding, dismissAdding, markPlayed, remove, removeSeveral, addTagToSeveral, changing, dismissChanging, setFavorite, addTag, removeTag, updateScreenshot])
}
