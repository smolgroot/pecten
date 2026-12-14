// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadBackup, storeBackup } from './backupStorage'

/** The part of IndexedDB that the module uses, in memory. Values are cloned as a database does. */
function fakeIndexedDB(records: Map<string, unknown>) {
  const request = <T>(run: () => T) => {
    const result = { result: undefined as T | undefined, onsuccess: null as (() => void) | null }
    queueMicrotask(() => {
      result.result = run()
      result.onsuccess?.()
    })
    return result
  }
  const store = {
    get: (key: string) => request(() => structuredClone(records.get(key))),
    put: (record: { romHash: string }) => {
      const copy = structuredClone(record)
      return request(() => records.set(copy.romHash, copy))
    },
  }
  const transaction = () => {
    const result = { objectStore: () => store, oncomplete: null as (() => void) | null }
    // Long after the last request of the transaction.
    setTimeout(() => result.oncomplete?.())
    return result
  }
  return { open: () => request(() => ({ transaction, close: () => undefined })) }
}

const ROM = 'rom-hash'
const DAY = 24 * 60 * 60

describe('stored saves', () => {
  let records: Map<string, unknown>

  beforeEach(() => {
    records = new Map()
    vi.stubGlobal('indexedDB', fakeIndexedDB(records))
    return () => vi.unstubAllGlobals()
  })

  /** A record as the versions before the clock setting wrote it. */
  function oldRecord(data = [1, 2, 3]) {
    return { version: 1, romHash: ROM, backupType: 'SRAM', data: new Uint8Array(data).buffer, savedAt: 1000 }
  }

  async function load() {
    const stored = await loadBackup(ROM, 'SRAM')
    return stored && { data: [...new Uint8Array(stored.data)], savedAt: stored.savedAt, clockOffset: stored.clockOffset }
  }

  it('keeps the clock offset with the save', async () => {
    await storeBackup(ROM, 'SRAM', { data: new Uint8Array([4, 5]), clockOffset: -DAY })
    expect(await load()).toMatchObject({ data: [4, 5], clockOffset: -DAY })
  })

  it('loads a save stored before the clock setting with an offset of zero', async () => {
    records.set(ROM, oldRecord())
    expect(await load()).toEqual({ data: [1, 2, 3], savedAt: 1000, clockOffset: 0 })
  })

  it.each([['text', '60'], ['null', null], ['NaN', NaN], ['infinity', Infinity], ['a fraction', 1.5], ['an object', {}]])(
    'treats a stored offset that is %s as zero and still loads the save',
    async (_, clockOffset) => {
      records.set(ROM, { ...oldRecord(), clockOffset })
      expect(await load()).toEqual({ data: [1, 2, 3], savedAt: 1000, clockOffset: 0 })
    },
  )

  it('keeps the stored offset when an imported file replaces the save', async () => {
    await storeBackup(ROM, 'SRAM', { data: new Uint8Array([1, 2]), clockOffset: DAY })
    await storeBackup(ROM, 'SRAM', { data: new Uint8Array([8, 9]) })
    expect(await load()).toMatchObject({ data: [8, 9], clockOffset: DAY })
  })

  it('changes only the offset when only the clock was set', async () => {
    records.set(ROM, oldRecord())
    await storeBackup(ROM, 'SRAM', { clockOffset: DAY })
    // The time of the save decides whether a snapshot is newer, so the clock must not move it.
    expect(await load()).toEqual({ data: [1, 2, 3], savedAt: 1000, clockOffset: DAY })
    await storeBackup(ROM, 'SRAM', { clockOffset: 0 })
    expect(await load()).toMatchObject({ clockOffset: 0 })
  })

  it('stores the clock of a game that has never saved, with empty save data', async () => {
    await storeBackup(ROM, 'none', { clockOffset: DAY })
    const stored = await loadBackup(ROM, 'none')
    expect(stored?.data.byteLength).toBe(0)
    expect(stored?.clockOffset).toBe(DAY)
  })

  it('never replaces a save it cannot read with a clock setting alone', async () => {
    const unreadable = { ...oldRecord(), version: 99 }
    records.set(ROM, unreadable)
    await expect(storeBackup(ROM, 'SRAM', { clockOffset: DAY })).rejects.toThrow('incompatible version')
    expect(records.get(ROM)).toEqual(unreadable)

    await storeBackup(ROM, 'SRAM', { data: new Uint8Array([7]), clockOffset: DAY })
    expect(await load()).toMatchObject({ data: [7], clockOffset: DAY })
  })
})
