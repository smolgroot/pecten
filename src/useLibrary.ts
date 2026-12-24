import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { hashRom } from './backupStorage'
import { deleteSavedGame, getSavedGames, isRomHash, markSavedGamePlayed, mergeSavedGames, MissingGameError, saveGame, setSavedGameFavorite, updateSavedGameScreenshot, type SavedGame } from './savedGames'

/** The ROMs kept on this device, newest first, and every way to change them. Changes reject when the browser refuses them, or the game is gone. */
export type Library = {
  games: SavedGame[]
  /** Adds a ROM that is being started, or updates its entry when the library already has it. */
  add: (game: { name: string; rom: Uint8Array; screenshot: string }) => Promise<void>
  /** Records that a game of the library was started. */
  markPlayed: (game: SavedGame) => Promise<void>
  /** Resolves too when the game is already gone. */
  remove: (game: SavedGame) => Promise<void>
  setFavorite: (game: SavedGame, favorite: boolean) => Promise<void>
  /** Shows a gameplay frame as the picture of a ROM. */
  updateScreenshot: (romHash: string, screenshot: string) => Promise<void>
}

export function useLibrary(): Library {
  const [games, setGames] = useState<SavedGame[]>([])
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

  const markPlayed = useCallback(async (game: SavedGame) => {
    await changeEntry(game, (id) => markSavedGamePlayed(id, game.name))
    await refresh()
  }, [changeEntry, refresh])

  const remove = useCallback(async (game: SavedGame) => {
    try {
      await changeEntry(game, deleteSavedGame)
    } catch (error) {
      if (!(error instanceof MissingGameError)) throw error
    }
    await refresh()
  }, [changeEntry, refresh])

  const setFavorite = useCallback(async (game: SavedGame, favorite: boolean) => {
    await changeEntry(game, (id) => setSavedGameFavorite(id, favorite))
    await refresh()
  }, [changeEntry, refresh])

  const updateScreenshot = useCallback(async (romHash: string, screenshot: string) => {
    // Until then, the entry may not be stored under the hash of its ROM.
    await merging.current
    await updateSavedGameScreenshot(romHash, screenshot)
    await refresh()
  }, [refresh])

  return useMemo(() => ({ games, add, markPlayed, remove, setFavorite, updateScreenshot }), [games, add, markPlayed, remove, setFavorite, updateScreenshot])
}
