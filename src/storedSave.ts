// What happens to a stored save when its game is launched: loading it, and protecting it from being
// replaced when it could not be loaded. See "Failed read" and "Rejected save" in GLOSSARY.md.

import { loadBackup, RejectedSaveError, storeBackup } from './backupStorage'
import type { SaveChanges } from './saveTracker'
import type { PectenEmulator } from './wasmBridge'

export type SaveProblem =
  /** The browser could not read its storage; trying again may work. */
  | { kind: 'failedRead'; message: string }
  /** The record was read but cannot be used. `data` is the save memory it contains, if any. */
  | { kind: 'rejected'; data: Uint8Array | null }

/** What the player decided about a save that could not be loaded. */
export type SaveProblemAnswer = 'retry' | 'startWithoutSave' | 'cancel'

/** Thrown when the player cancels a launch. */
export class LaunchCancelledError extends Error {
  constructor() {
    super('Launch cancelled')
    this.name = 'LaunchCancelledError'
  }
}

/**
 * - `open`: changes are stored as the game makes them.
 * - `protected`: the stored save was not loaded, and nothing is stored.
 * - `asking`: as `protected`, and the game has saved, so the player has to decide.
 * - `declined`: as `asking`, but the player chose to keep the stored save.
 * - `discarded`: the player erased the progress of this game, and nothing is stored any more.
 */
export type SavePhase = 'open' | 'protected' | 'asking' | 'declined' | 'discarded'

/**
 * Stores what one launched game saves. It belongs to the launch rather than to the play page, so
 * leaving the page and coming back neither ends the protection nor repeats the question.
 */
export class SaveSession {
  private phase: SavePhase
  private saveWithheld = false
  private clockWithheld = false
  /** Set once the player has agreed, so later saves replace a rejected one too. */
  private replaceRejected = false
  /** Changes that are being stored, or that the browser refused to store. */
  private unstored: SaveChanges = {}
  /** When the save memory in `unstored` was saved, so that storing it late does not make it look newer. */
  private unstoredSavedAt = 0
  private readonly running = new Set<Promise<unknown>>()
  private readonly listeners = new Set<() => void>()
  private readonly romHash: string
  private readonly backupType: string

  constructor(romHash: string, backupType: string, { protect = false } = {}) {
    this.romHash = romHash
    this.backupType = backupType
    this.phase = protect ? 'protected' : 'open'
  }

  readonly getPhase = () => this.phase

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Stores the changes, or withholds them while the stored save is protected. Resolves to whether they were stored. */
  async store(changes: SaveChanges) {
    if (this.phase !== 'open') {
      if (changes.data) this.saveWithheld = true
      if (changes.clockOffset !== undefined) this.clockWithheld = true
      if (changes.data && this.phase === 'protected') this.setPhase('asking')
      return false
    }
    Object.assign(this.unstored, changes)
    if (changes.data) this.unstoredSavedAt = Date.now()
    await this.track(this.storeUnstored())
    return true
  }

  /** Waits until everything handed to `store` is stored, and tries again what the browser refused. Rejects when it still refuses. */
  async settle() {
    while (this.running.size > 0) await Promise.allSettled(this.running)
    if (this.phase === 'open' && Object.keys(this.unstored).length > 0) await this.track(this.storeUnstored())
  }

  /** Stores nothing from here on, because the player erased the progress of this game. */
  discard() {
    this.unstored = {}
    this.setPhase('discarded')
  }

  private async storeUnstored() {
    const changes = { ...this.unstored }
    await storeBackup(this.romHash, this.backupType, changes, { replaceRejected: this.replaceRejected, ...(changes.data ? { savedAt: this.unstoredSavedAt } : {}) })
    // The game may have saved again in the meantime.
    if (this.unstored.data === changes.data) delete this.unstored.data
    if (this.unstored.clockOffset === changes.clockOffset) delete this.unstored.clockOffset
  }

  private track<T>(work: Promise<T>): Promise<T> {
    const tracked = work.finally(() => this.running.delete(tracked))
    this.running.add(tracked)
    return tracked
  }

  /** The player keeps the stored save. They are not asked again, but may still `replace` it. */
  decline() {
    if (this.phase === 'asking') this.setPhase('declined')
  }

  /**
   * The player agrees to replace the stored save: stores the game's save now, and its changes from
   * here on. When that fails, the stored save is still there and stays protected.
   */
  replace(game: Pick<PectenEmulator, 'backup_data' | 'clock_offset'>) {
    return this.track(this.replaceStored(game))
  }

  private async replaceStored(game: Pick<PectenEmulator, 'backup_data' | 'clock_offset'>) {
    do {
      const changes: SaveChanges = { data: game.backup_data() }
      if (this.clockWithheld) changes.clockOffset = game.clock_offset()
      this.saveWithheld = false
      await storeBackup(this.romHash, this.backupType, changes, { replaceRejected: true })
      // The game may have been closed for good, or have saved again, in the meantime.
      if (this.getPhase() === 'discarded') return
    } while (this.saveWithheld)
    this.replaceRejected = true
    this.setPhase('open')
  }

  private setPhase(phase: SavePhase) {
    this.phase = phase
    for (const listener of this.listeners) listener()
  }
}

type SaveTarget = Pick<PectenEmulator, 'load_backup' | 'load_clock_offset'>

/**
 * Loads the stored save and clock setting into a game that has not started yet. When the save
 * cannot be loaded, `ask` lets the player decide; `LaunchCancelledError` means they cancelled.
 * `savedAt` is zero when no save was loaded, and `status` describes what happened.
 */
export async function loadStoredSave(game: SaveTarget, romHash: string, backupType: string, ask: (problem: SaveProblem) => Promise<SaveProblemAnswer>) {
  for (;;) {
    let problem: SaveProblem
    try {
      const stored = await loadBackup(romHash, backupType)
      // Cartridges without save memory can still have a clock setting.
      if (stored) game.load_clock_offset(stored.clockOffset)
      const hasSave = stored !== null && stored.data.byteLength > 0
      if (hasSave) loadSaveMemory(game, new Uint8Array(stored.data))
      return {
        saves: new SaveSession(romHash, backupType),
        savedAt: hasSave ? stored.savedAt : 0,
        status: hasSave ? `${backupType} save loaded` : '',
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      problem = error instanceof RejectedSaveError ? { kind: 'rejected', data: error.data } : { kind: 'failedRead', message }
      // There is no save to lose, and a clock setting alone never replaces a rejected record.
      if (backupType === 'none') {
        return { saves: new SaveSession(romHash, backupType), savedAt: 0, status: `clock setting not loaded: ${message}` }
      }
    }
    const answer = await ask(problem)
    if (answer === 'cancel') throw new LaunchCancelledError()
    if (answer === 'startWithoutSave') {
      return { saves: new SaveSession(romHash, backupType, { protect: true }), savedAt: 0, status: 'started without the stored save' }
    }
  }
}

/** The core refuses a save whose size does not fit the cartridge. */
function loadSaveMemory(game: SaveTarget, data: Uint8Array) {
  try {
    game.load_backup(data)
  } catch {
    throw new RejectedSaveError(data.slice().buffer)
  }
}
