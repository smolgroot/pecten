import { useCallback, useEffect, useMemo, useState } from 'react'
import { deleteSavedGame, getSavedGames, saveGame, setSavedGameFavorite, updateSavedGameScreenshot, type SavedGame } from './savedGames'

/** The ROMs kept on this device, newest first, and every way to change them. Changes reject when the browser refuses them. */
export type Library = {
  games: SavedGame[]
  add: (game: { name: string; rom: Uint8Array; screenshot: string }) => Promise<void>
  remove: (id: string) => Promise<void>
  setFavorite: (id: string, favorite: boolean) => Promise<void>
  /** Shows a gameplay frame as the picture of the game. */
  updateScreenshot: (name: string, screenshot: string) => Promise<void>
}

export function useLibrary(): Library {
  const [games, setGames] = useState<SavedGame[]>([])
  const refresh = useCallback(async () => setGames(await getSavedGames()), [])

  useEffect(() => {
    let mounted = true
    void getSavedGames().then((stored) => {
      if (mounted) setGames(stored)
    })
    return () => { mounted = false }
  }, [])

  const add = useCallback(async ({ name, rom, screenshot }: { name: string; rom: Uint8Array; screenshot: string }) => {
    await saveGame({
      id: crypto.randomUUID(),
      name,
      playedAt: Date.now(),
      screenshot,
      rom: rom.buffer.slice(rom.byteOffset, rom.byteOffset + rom.byteLength) as ArrayBuffer,
    })
    await refresh()
  }, [refresh])

  const remove = useCallback(async (id: string) => {
    await deleteSavedGame(id)
    await refresh()
  }, [refresh])

  const setFavorite = useCallback(async (id: string, favorite: boolean) => {
    await setSavedGameFavorite(id, favorite)
    await refresh()
  }, [refresh])

  const updateScreenshot = useCallback(async (name: string, screenshot: string) => {
    await updateSavedGameScreenshot(name, screenshot)
    await refresh()
  }, [refresh])

  return useMemo(() => ({ games, add, remove, setFavorite, updateScreenshot }), [games, add, remove, setFavorite, updateScreenshot])
}
