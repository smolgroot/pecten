import { describeError } from './describeError'
import { addUnplayedGame, gameNameFromFile } from './savedGames'
import type { PectenModule } from './wasmBridge'

/** What became of one file. `problem` says why it was not added. */
export type AddRomResult = { fileName: string; problem?: string }

export type AddRomsProgress = { total: number; results: AddRomResult[]; done: boolean }

/** Adds each file to the library before reading the next, because a ROM can take 32 MB of memory. */
export async function addRomFiles(files: File[], loadCore: () => Promise<Pick<PectenModule, 'inspect_rom'>>, onProgress: (results: AddRomResult[]) => void) {
  let results: AddRomResult[] = []
  for (const file of files) {
    results = [...results, { fileName: file.name, problem: await addRomFile(file, loadCore) }]
    onProgress(results)
  }
  return results
}

async function addRomFile(file: File, loadCore: () => Promise<Pick<PectenModule, 'inspect_rom'>>) {
  try {
    const core = await loadCore()
    const rom = await file.arrayBuffer()
    try {
      core.inspect_rom(new Uint8Array(rom))
    } catch (error) {
      return `not a valid ROM (${describeError(error).message})`
    }
    const name = gameNameFromFile(file.name)
    const knownAs = await addUnplayedGame(name, rom)
    if (knownAs === undefined) return undefined
    return knownAs === name ? 'already in your library' : `already in your library as ${knownAs}`
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') return 'the browser has no storage space left for it'
    return describeError(error).message || 'unknown error'
  }
}
