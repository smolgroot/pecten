// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { SaveTracker, type SaveChanges } from './saveTracker'

/** A running game: writes set the dirty flags, and taking a flag clears it, as in the core. */
function fakeGame() {
  let data = [0]
  let offset = 0
  let dataDirty = false
  let offsetDirty = false
  return {
    save(value: number) {
      data = [value]
      dataDirty = true
    },
    setClock(seconds: number) {
      offset = seconds
      offsetDirty = true
    },
    backup_data: () => new Uint8Array(data),
    clock_offset: () => offset,
    take_backup_dirty() {
      const dirty = dataDirty
      dataDirty = false
      return dirty
    },
    take_clock_offset_dirty() {
      const dirty = offsetDirty
      offsetDirty = false
      return dirty
    },
  }
}

function trackedGame() {
  const game = fakeGame()
  const stored: SaveChanges[] = []
  const tracker = new SaveTracker(game, (changes) => stored.push(changes))
  return { game, stored, tracker }
}

describe('save tracker', () => {
  it('leaves the stored clock offset alone when only the save changed', () => {
    const { game, stored, tracker } = trackedGame()
    game.save(1)
    tracker.flush()
    expect(stored).toEqual([{ data: new Uint8Array([1]) }])
    expect(stored[0]).not.toHaveProperty('clockOffset')
  })

  it('leaves the stored save alone when only the clock changed', () => {
    const { game, stored, tracker } = trackedGame()
    game.setClock(60)
    tracker.flush()
    expect(stored).toEqual([{ clockOffset: 60 }])
  })

  it('stores the save and the clock together once the game has stopped writing for 30 frames', () => {
    const { game, stored, tracker } = trackedGame()
    const pollFrames = (frames: number) => {
      for (let frame = 0; frame < frames; frame++) tracker.poll()
    }
    game.save(1)
    pollFrames(20)
    game.save(2)
    game.setClock(60)
    pollFrames(30)
    expect(stored).toEqual([])
    pollFrames(1)
    expect(stored).toEqual([{ data: new Uint8Array([2]), clockOffset: 60 }])
    pollFrames(100)
    expect(stored).toHaveLength(1)
  })

  it('keeps tracking after a flush, so a game that failed to relaunch still saves', () => {
    const { game, stored, tracker } = trackedGame()
    game.save(1)
    tracker.flush()
    game.save(2)
    tracker.flush()
    expect(stored.map(({ data }) => data?.[0])).toEqual([1, 2])
  })

  it('stores nothing after an import has started, even when the replaced game is closed', () => {
    const { game, stored, tracker } = trackedGame()
    game.save(1)
    tracker.hold()
    expect(stored).toEqual([{ data: new Uint8Array([1]) }])
    game.save(2)
    for (let frame = 0; frame < 100; frame++) tracker.poll()
    tracker.flush()
    tracker.close()
    expect(stored).toHaveLength(1)
  })

  it('stores what the game saved during an import that failed', () => {
    const { game, stored, tracker } = trackedGame()
    tracker.hold()
    game.save(2)
    tracker.flush()
    tracker.resume()
    tracker.flush()
    expect(stored).toEqual([{ data: new Uint8Array([2]) }])
  })

  it('stores the last changes when closed, and never touches the game again', () => {
    const { game, stored, tracker } = trackedGame()
    game.save(1)
    tracker.close()
    game.save(2)
    tracker.close()
    tracker.resume()
    tracker.flush()
    expect(stored).toEqual([{ data: new Uint8Array([1]) }])
    expect(game.take_backup_dirty()).toBe(true)
  })
})
