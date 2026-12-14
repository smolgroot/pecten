// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadBackup, RejectedSaveError, storeBackup } from './backupStorage'
import { fakeIndexedDB } from './fakeIndexedDB'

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

  it('replaces a rejected save only with new save data and only when told to', async () => {
    const rejected = { ...oldRecord(), version: 99 }
    records.set(ROM, rejected)
    const data = new Uint8Array([7])
    await expect(storeBackup(ROM, 'SRAM', { data })).rejects.toThrow('incompatible version')
    await expect(storeBackup(ROM, 'SRAM', { clockOffset: DAY }, { replaceRejected: true })).rejects.toThrow('incompatible version')
    expect(records.get(ROM)).toEqual(rejected)

    await storeBackup(ROM, 'SRAM', { data, clockOffset: DAY }, { replaceRejected: true })
    expect(await load()).toMatchObject({ data: [7], clockOffset: DAY })
  })
  it.each([
    ['an unknown version', { ...oldRecord(), version: 99 }, [1, 2, 3]],
    ['another save type', { ...oldRecord(), backupType: 'EEPROM' }, [1, 2, 3]],
    ['no save data', { ...oldRecord(), version: 99, data: new ArrayBuffer(0) }, null],
    ['damaged save data', { ...oldRecord(), data: 'text' }, null],
    ['null', null, null],
  ])('rejects a record with %s and hands over the save data it contains', async (_, record, data) => {
    records.set(ROM, record)
    const error = await loadBackup(ROM, 'SRAM').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(RejectedSaveError)
    expect((error as RejectedSaveError).data).toEqual(data && new Uint8Array(data))
  })
})
