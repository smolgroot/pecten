import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addRomFiles, type AddRomsProgress } from './addRoms'
import { addSavedGameTag, deleteSavedGame, getSavedGames, markSavedGamePlayed, mergeSavedGames, removeSavedGameTag, saveGame, setSavedGameFavorite, updateSavedGameScreenshot, type SavedGame } from './savedGames'
import { loadPecten, type PectenModule } from './wasmBridge'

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
  remove: (id: string) => Promise<void>
  setFavorite: (id: string, favorite: boolean) => Promise<void>
  addTag: (id: string, tag: string) => Promise<void>
  removeTag: (id: string, tag: string) => Promise<void>
  /** Shows a gameplay frame as the picture of a ROM. */
  updateScreenshot: (romHash: string, screenshot: string) => Promise<void>
}

/** `loadCore` provides the core that checks the ROMs being added. */
export function useLibrary(loadCore: () => Promise<Pick<PectenModule, 'inspect_rom'>> = loadPecten): Library {
  const [games, setGames] = useState<SavedGame[]>([])
  const [adding, setAdding] = useState<AddRomsProgress | null>(null)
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

  const remove = useCallback(async (id: string) => {
    await deleteSavedGame(currentId(id))
    await refresh()
  }, [refresh])

  const setFavorite = useCallback(async (id: string, favorite: boolean) => {
    await setSavedGameFavorite(currentId(id), favorite)
    await refresh()
  }, [refresh])

  const addTag = useCallback(async (id: string, tag: string) => {
    await addSavedGameTag(currentId(id), tag)
    await refresh()
  }, [refresh])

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

  return useMemo(() => ({ games, find, add, addFiles, adding, dismissAdding, markPlayed, remove, setFavorite, addTag, removeTag, updateScreenshot }), [games, find, add, addFiles, adding, dismissAdding, markPlayed, remove, setFavorite, addTag, removeTag, updateScreenshot])
}
