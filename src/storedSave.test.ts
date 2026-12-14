// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadBackup } from './backupStorage'
import { fakeIndexedDB } from './fakeIndexedDB'
import { SaveTracker } from './saveTracker'
import { LaunchCancelledError, loadStoredSave, type SaveProblem, type SaveProblemAnswer } from './storedSave'

const ROM = 'rom-hash'
const SAVE_SIZE = 2

/** A cartridge with two bytes of save memory, with dirty flags as in the core. */
function fakeGame() {
  let data = new Uint8Array(SAVE_SIZE)
  let offset = 0
  let dataDirty = false
  let offsetDirty = false
  return {
    save(...bytes: number[]) {
      data = new Uint8Array(bytes)
      dataDirty = true
    },
    setClock(seconds: number) {
      offset = seconds
      offsetDirty = true
    },
    load_backup(bytes: Uint8Array) {
      // wasm-bindgen throws plain strings.
      if (bytes.length !== SAVE_SIZE) throw 'size mismatch'
      data = bytes.slice()
    },
    load_clock_offset(seconds: number) {
      offset = seconds
    },
    backup_data: () => data.slice(),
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

function record(data = [1, 2]) {
  return { version: 1, romHash: ROM, backupType: 'SRAM', data: new Uint8Array(data).buffer, savedAt: 1000 }
}

describe('launching a game with a stored save', () => {
  let records: Map<string, unknown>
  let faults: { reads?: Error; writes?: Error }

  beforeEach(() => {
    records = new Map()
    faults = {}
    vi.stubGlobal('indexedDB', fakeIndexedDB(records, faults))
    return () => vi.unstubAllGlobals()
  })

  /** Launches a game whose player gives these answers, one per question. */
  async function launch(answers: SaveProblemAnswer[] = [], backupType = 'SRAM') {
    const game = fakeGame()
    const problems: SaveProblem[] = []
    const loaded = await loadStoredSave(game, ROM, backupType, async (problem) => {
      problems.push(problem)
      const answer = answers.shift()
      if (!answer) throw new Error('Unexpected question')
      return answer
    })
    const results: Promise<boolean>[] = []
    const tracker = new SaveTracker(game, (changes) => results.push(loaded.saves.store(changes)))
    /** Stores what the game has changed, as when play stops. Resolves to whether it was stored. */
    const flush = async () => {
      tracker.flush()
      return (await Promise.all(results.splice(0))).includes(true)
    }
    return { ...loaded, game, problems, flush }
  }

  async function storedBytes() {
    const stored = await loadBackup(ROM, 'SRAM')
    return stored && [...new Uint8Array(stored.data)]
  }

  const unloadable = [
    ['a failed read', () => { records.set(ROM, record()); faults.reads = new Error('disk error') }],
    ['a rejected record', () => records.set(ROM, { ...record(), version: 99 })],
    ['a record of the wrong size', () => records.set(ROM, record([1, 2, 3]))],
  ] as const

  it('starts without a question when there is no stored save, and stores the first one', async () => {
    const { game, saves, savedAt, flush } = await launch()
    expect(savedAt).toBe(0)
    game.save(7, 8)
    expect(await flush()).toBe(true)
    expect(saves.getPhase()).toBe('open')
    expect(await storedBytes()).toEqual([7, 8])
  })

  it('loads the stored save and replaces it when the game saves', async () => {
    records.set(ROM, { ...record(), clockOffset: 60 })
    const { game, savedAt, flush } = await launch()
    expect(savedAt).toBe(1000)
    expect([...game.backup_data()]).toEqual([1, 2])
    expect(game.clock_offset()).toBe(60)
    game.save(7, 8)
    expect(await flush()).toBe(true)
    expect(await storedBytes()).toEqual([7, 8])
  })

  it.each(unloadable)('keeps the stored save after %s until the player agrees', async (_, breakStorage) => {
    breakStorage()
    const before = structuredClone(records.get(ROM))
    const { game, saves, problems, flush } = await launch(['startWithoutSave'])
    // Storage works again from here on, so only the protection keeps the save.
    faults.reads = undefined
    expect(problems).toHaveLength(1)
    expect(saves.getPhase()).toBe('protected')

    game.save(7, 8)
    expect(await flush()).toBe(false)
    expect(saves.getPhase()).toBe('asking')
    saves.decline()
    game.save(9, 9)
    expect(await flush()).toBe(false)
    expect(saves.getPhase()).toBe('declined')
    expect(records.get(ROM)).toEqual(before)

    await saves.replace(game)
    expect(saves.getPhase()).toBe('open')
    expect(await storedBytes()).toEqual([9, 9])
    game.save(5, 6)
    expect(await flush()).toBe(true)
    expect(await storedBytes()).toEqual([5, 6])
  })

  it.each(unloadable)('cancels the launch after %s and changes nothing', async (_, breakStorage) => {
    breakStorage()
    const before = structuredClone(records.get(ROM))
    await expect(launch(['cancel'])).rejects.toBeInstanceOf(LaunchCancelledError)
    expect(records.get(ROM)).toEqual(before)
  })

  it('loads the save when trying again works', async () => {
    records.set(ROM, record())
    faults.reads = new Error('disk error')
    const game = fakeGame()
    const problems: SaveProblem[] = []
    const { saves } = await loadStoredSave(game, ROM, 'SRAM', async (problem) => {
      problems.push(problem)
      if (problems.length === 2) faults.reads = undefined
      return 'retry'
    })
    expect(problems).toEqual([{ kind: 'failedRead', message: 'disk error' }, { kind: 'failedRead', message: 'disk error' }])
    expect([...game.backup_data()]).toEqual([1, 2])
    expect(saves.getPhase()).toBe('open')
  })

  it('hands over the data of a save of the wrong size', async () => {
    records.set(ROM, record([1, 2, 3]))
    const { problems } = await launch(['startWithoutSave'])
    expect(problems).toEqual([{ kind: 'rejected', data: new Uint8Array([1, 2, 3]) }])
  })

  it('withholds a clock setting without asking, and stores it once the player agrees', async () => {
    records.set(ROM, { ...record(), clockOffset: 60 })
    faults.reads = new Error('disk error')
    const { game, saves, flush } = await launch(['startWithoutSave'])
    faults.reads = undefined
    game.setClock(120)
    expect(await flush()).toBe(false)
    expect(saves.getPhase()).toBe('protected')
    expect(records.get(ROM)).toMatchObject({ clockOffset: 60 })
    game.save(7, 8)
    await flush()
    await saves.replace(game)
    expect(await loadBackup(ROM, 'SRAM')).toMatchObject({ clockOffset: 120 })
  })

  it('keeps protecting the stored save when replacing it fails', async () => {
    const rejected = { ...record(), version: 99 }
    records.set(ROM, rejected)
    const { game, saves, flush } = await launch(['startWithoutSave'])
    game.save(7, 8)
    await flush()
    saves.decline()
    faults.writes = new Error('quota')
    await expect(saves.replace(game)).rejects.toThrow('quota')
    expect(saves.getPhase()).toBe('declined')
    expect(records.get(ROM)).toEqual(rejected)
  })

  it('stores what the game saves while the stored save is being replaced', async () => {
    records.set(ROM, { ...record(), version: 99 })
    const { game, saves, flush } = await launch(['startWithoutSave'])
    game.save(7, 8)
    await flush()
    const replaced = saves.replace(game)
    game.save(9, 9)
    await flush()
    await replaced
    expect(await storedBytes()).toEqual([9, 9])
  })

  it('never asks about a cartridge without save memory', async () => {
    faults.reads = new Error('disk error')
    const { saves, status } = await launch([], 'none')
    expect(saves.getPhase()).toBe('open')
    expect(status).toContain('disk error')
  })
})
