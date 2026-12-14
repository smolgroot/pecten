import type { PectenEmulator } from './wasmBridge'

/** What a game changed; a part that did not change is left out, so its stored value is kept. */
export type SaveChanges = { data?: Uint8Array; clockOffset?: number }

type SaveSource = Pick<PectenEmulator, 'backup_data' | 'take_backup_dirty' | 'clock_offset' | 'take_clock_offset_dirty'>

// Games write saves over several frames; persist once writes have stopped for this long.
const SAVE_QUIET_FRAMES = 30

/** Collects what a running game changes in its save memory and clock, and hands it on to be stored. */
export class SaveTracker {
  private savePending = false
  private clockPending = false
  private quietFrames = 0
  private held = false
  private closed = false
  private readonly game: SaveSource
  private readonly store: (changes: SaveChanges) => void

  constructor(game: SaveSource, store: (changes: SaveChanges) => void) {
    this.game = game
    this.store = store
  }

  /** Call once per frame: stores the changes once the game has stopped writing. */
  poll() {
    if (this.held || this.closed) return
    if (this.takeChanges()) this.quietFrames = 0
    else if (++this.quietFrames >= SAVE_QUIET_FRAMES) this.storePending()
  }

  /** Stores every change made so far without waiting; tracking goes on. */
  flush() {
    if (this.held || this.closed) return
    this.takeChanges()
    this.storePending()
  }

  /** Stores every change made so far, then nothing more until `resume`, so an import cannot be overwritten. */
  hold() {
    this.flush()
    this.held = true
  }

  /** Ends a `hold`. Changes made during it were left in the game and are stored as usual. */
  resume() {
    this.held = false
  }

  /** Stores the last changes unless held; afterwards nothing touches the game, so it may be freed. */
  close() {
    this.flush()
    this.closed = true
  }

  private takeChanges() {
    const saveChanged = this.game.take_backup_dirty()
    const clockChanged = this.game.take_clock_offset_dirty()
    this.savePending ||= saveChanged
    this.clockPending ||= clockChanged
    return saveChanged || clockChanged
  }

  private storePending() {
    if (!this.savePending && !this.clockPending) return
    const changes: SaveChanges = {}
    if (this.savePending) changes.data = this.game.backup_data()
    // The game's offset is zero when the stored one could not be read, so it is only stored once set.
    if (this.clockPending) changes.clockOffset = this.game.clock_offset()
    this.savePending = false
    this.clockPending = false
    this.store(changes)
  }
}
