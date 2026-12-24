import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addRomFiles } from './addRoms'
import { hashRom } from './backupStorage'
import type { BulkProgress, BulkResult } from './bulkProgress'
import { describeError } from './describeError'
import { addSavedGameTag, deleteSavedGame, eraseGameProgress, getSavedGames, isRomHash, markSavedGamePlayed, mergeSavedGames, MissingGameError, removeSavedGameTag, saveGame, setSavedGameFavorite, updateSavedGameScreenshot, type SavedGame } from './savedGames'
import { loadPecten, type PectenModule } from './wasmBridge'

/** What became of one game of several. */
export type GameResult = BulkResult & { id: string }

/** The progress of deleting or tagging several games. */
export type BulkChangeProgress = BulkProgress<GameResult> & { action: 'delete' | 'tag' }

/** The ROMs kept on this device, newest first, and every way to change them. Changes reject when the browser refuses them, or the game is gone. */
export type Library = {
  games: SavedGame[]
  /** The entry with an id, which may be the one it had before duplicates were merged. */
  find: (id: string) => SavedGame | undefined
  /** Adds a ROM that is being started, or updates its entry when the library already has it. */
  add: (game: { name: string; rom: Uint8Array; screenshot: string }) => Promise<void>
  /** Adds ROMs from files without starting them, one at a time. `adding` tells how it went. */
  addFiles: (files: File[]) => Promise<void>
  /** The files being added, or added last, until dismissed. Kept here so that it survives leaving the page. */
  adding: BulkProgress | null
  dismissAdding: () => void
  /** Records that a game of the library was started. */
  markPlayed: (game: SavedGame) => Promise<void>
  /** Deletes a game. When that fails, it stays in the library, even if its progress has been erased. Resolves too when it is already gone. */
  remove: (game: SavedGame, options: { eraseProgress: boolean }) => Promise<void>
  /** Deletes games one at a time, going on after a failure. `bulkChange` tells how it went. */
  removeSeveral: (games: SavedGame[], options: { eraseProgress: boolean }) => Promise<GameResult[]>
  /** Adds a tag to games one at a time, going on after a failure. `bulkChange` tells how it went. */
  addTagToSeveral: (games: SavedGame[], tag: string) => Promise<GameResult[]>
  /** The games being changed together, or changed last, until dismissed. Kept here like `adding`. */
  bulkChange: BulkChangeProgress | null
  dismissBulkChange: () => void
  setFavorite: (game: SavedGame, favorite: boolean) => Promise<void>
  addTag: (game: SavedGame, tag: string) => Promise<void>
  removeTag: (game: SavedGame, tag: string) => Promise<void>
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
  const [adding, setAdding] = useState<BulkProgress | null>(null)
  const [bulkChange, setBulkChange] = useState<BulkChangeProgress | null>(null)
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

  /**
   * Runs `change` with the id that the entry of a game has now. It waits for the merge, because a change
   * that the browser makes wait for it instead would look for the old id afterwards.
   */
  const changeEntry = useCallback(async ({ id: shownId, rom }: SavedGame, change: (id: string) => Promise<void>) => {
    await merging.current
    const id = currentId(shownId)
    try {
      await change(id)
    } catch (error) {
      if (!(error instanceof MissingGameError) || isRomHash(id)) throw error
      // Another tab may have merged it.
      const romHash = await hashRom(new Uint8Array(rom))
      await change(romHash)
      mergedIds.current.set(shownId, romHash)
    }
  }, [])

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

  const markPlayed = useCallback(async (game: SavedGame) => {
    await changeEntry(game, (id) => markSavedGamePlayed(id, game.name))
    await refresh()
  }, [changeEntry, refresh])

  const changeInBulk = useCallback(async (action: BulkChangeProgress['action'], games: SavedGame[], change: (game: SavedGame) => Promise<void>) => {
    const total = games.length
    let results: GameResult[] = []
    setBulkChange({ action, total, results, done: false })
    for (const game of games) {
      const result: GameResult = { id: game.id, name: game.name }
      try {
        await change(game)
      } catch (error) {
        result.problem = describeError(error).message || 'unknown error'
      }
      results = [...results, result]
      setBulkChange({ action, total, results, done: false })
    }
    try {
      // Only once, because it reads every ROM of the library.
      await refresh()
    } finally {
      setBulkChange({ action, total, results, done: true })
    }
    return results
  }, [refresh])

  const dismissBulkChange = useCallback(() => setBulkChange(null), [])

  const deleteGame = useCallback(async (game: SavedGame, { eraseProgress }: { eraseProgress: boolean }) => {
    // Waited for here, so that the game is not kept closed for as long.
    await merging.current
    const romHash = isRomHash(game.id) ? game.id : await hashRom(new Uint8Array(game.rom))
    await withGameClosed(romHash, { keepProgress: !eraseProgress }, async () => {
      try {
        await changeEntry(game, async (id) => {
          // The entry goes last, so that a failure leaves the game to try again.
          if (eraseProgress) await eraseGameProgress(id, game.name, romHash)
          await deleteSavedGame(id)
        })
      } catch (error) {
        if (!(error instanceof MissingGameError)) throw error
      }
    })
  }, [changeEntry, withGameClosed])

  const remove = useCallback(async (game: SavedGame, options: { eraseProgress: boolean }) => {
    await deleteGame(game, options)
    await refresh()
  }, [deleteGame, refresh])

  const removeSeveral = useCallback((games: SavedGame[], options: { eraseProgress: boolean }) => (
    changeInBulk('delete', games, (game) => deleteGame(game, options))
  ), [changeInBulk, deleteGame])

  const setFavorite = useCallback(async (game: SavedGame, favorite: boolean) => {
    await changeEntry(game, (id) => setSavedGameFavorite(id, favorite))
    await refresh()
  }, [changeEntry, refresh])

  const addTag = useCallback(async (game: SavedGame, tag: string) => {
    await changeEntry(game, (id) => addSavedGameTag(id, tag))
    await refresh()
  }, [changeEntry, refresh])

  const addTagToSeveral = useCallback((games: SavedGame[], tag: string) => (
    changeInBulk('tag', games, (game) => changeEntry(game, (id) => addSavedGameTag(id, tag)))
  ), [changeEntry, changeInBulk])

  const removeTag = useCallback(async (game: SavedGame, tag: string) => {
    await changeEntry(game, (id) => removeSavedGameTag(id, tag))
    await refresh()
  }, [changeEntry, refresh])

  const updateScreenshot = useCallback(async (romHash: string, screenshot: string) => {
    // Until then, the entry may not be stored under the hash of its ROM.
    await merging.current
    await updateSavedGameScreenshot(romHash, screenshot)
    await refresh()
  }, [refresh])

  return useMemo(() => ({ games, find, add, addFiles, adding, dismissAdding, markPlayed, remove, removeSeveral, addTagToSeveral, bulkChange, dismissBulkChange, setFavorite, addTag, removeTag, updateScreenshot }), [games, find, add, addFiles, adding, dismissAdding, markPlayed, remove, removeSeveral, addTagToSeveral, bulkChange, dismissBulkChange, setFavorite, addTag, removeTag, updateScreenshot])
}
