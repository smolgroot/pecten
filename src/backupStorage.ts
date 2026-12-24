// Cartridge save data (SRAM/Flash/EEPROM) and save states, kept apart from the ROM library
// so neither database needs a schema migration when the other changes.

// Named before the rename to Pecten; kept so stored data stays readable.
const DATABASE_NAME = 'gba-wasm-saves'
// Version 2 added the save-state store; upgrades only create missing stores.
const DATABASE_VERSION = 2
const STORE_NAME = 'backups'
const STATE_STORE_NAME = 'states'
const RECORD_VERSION = 1
export const STATE_SLOTS = [1, 2, 3] as const
/** Written automatically when play stops; kept out of `STATE_SLOTS`, so the Saves dialog never lists it. */
export const SUSPEND_SLOT = 0

export type StoredBackup = {
  version: typeof RECORD_VERSION
  romHash: string
  backupType: string
  /** The save memory; empty when the game has set its clock but never saved. */
  data: ArrayBuffer
  /**
   * When the save memory was stored. Setting the clock alone does not change it, but sets it on a
   * new record, whose save memory is empty.
   */
  savedAt: number
  /** Seconds from the local time to the cartridge clock. Absent when zero and on older records. */
  clockOffset?: number
}

/** Saves are keyed by the ROM contents, so every library entry of a ROM shares one save. */
export async function hashRom(rom: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', rom as Uint8Array<ArrayBuffer>)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: 'romHash' })
      if (!database.objectStoreNames.contains(STATE_STORE_NAME)) database.createObjectStore(STATE_STORE_NAME, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// The writes in progress for each ROM, so that erasing its saves can wait for them.
const writes = new Map<string, Set<Promise<unknown>>>()

function trackWrite<T>(romHash: string, write: Promise<T>): Promise<T> {
  const running = writes.get(romHash) ?? new Set()
  writes.set(romHash, running)
  const tracked = write.finally(() => {
    running.delete(tracked)
    if (running.size === 0 && writes.get(romHash) === running) writes.delete(romHash)
  })
  running.add(tracked)
  return tracked
}

function isStoredBackup(value: unknown): value is StoredBackup {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<StoredBackup>
  return record.version === RECORD_VERSION
    && typeof record.romHash === 'string'
    && typeof record.backupType === 'string'
    && record.data instanceof ArrayBuffer
}

/** A stored save that was read but cannot be used: it is corrupt or does not fit the cartridge. */
export class RejectedSaveError extends Error {
  /** The save memory in the record, or null when it has none. */
  readonly data: Uint8Array | null

  constructor(data: unknown) {
    super('Stored save data is corrupt or from an incompatible version; it was not loaded.')
    this.name = 'RejectedSaveError'
    this.data = data instanceof ArrayBuffer && data.byteLength > 0 ? new Uint8Array(data) : null
  }
}

/** The record as a save of this cartridge, or null when there is none; throws when it is rejected. */
function readBackup(record: unknown, backupType: string) {
  if (record === undefined) return null
  if (!isStoredBackup(record) || record.backupType !== backupType) {
    throw new RejectedSaveError((record as Partial<StoredBackup> | null)?.data)
  }
  // A damaged clock setting must not cost the player the save.
  return { ...record, clockOffset: Number.isSafeInteger(record.clockOffset) ? record.clockOffset as number : 0 }
}

/** Returns the stored save for a ROM, or null when there is none; throws a `RejectedSaveError` when it cannot be used. */
export async function loadBackup(romHash: string, backupType: string) {
  const database = await openDatabase()
  const record = await new Promise<unknown>((resolve, reject) => {
    const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(romHash)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).finally(() => database.close())
  return readBackup(record, backupType)
}

/**
 * Stores the save memory, the clock offset, or both. What is left out keeps its stored value, so
 * importing a save keeps the clock setting. A rejected save is only replaced by new save data, and
 * only with `replaceRejected`, which the player must have agreed to. `savedAt` is when the game saved.
 */
export function storeBackup(romHash: string, backupType: string, changes: { data?: Uint8Array; clockOffset?: number }, options?: { replaceRejected?: boolean; savedAt?: number }) {
  return trackWrite(romHash, writeBackup(romHash, backupType, changes, options))
}

async function writeBackup(romHash: string, backupType: string, changes: { data?: Uint8Array; clockOffset?: number }, { replaceRejected = false, savedAt = Date.now() } = {}) {
  const data = changes.data?.slice().buffer as ArrayBuffer | undefined
  const database = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    const store = transaction.objectStore(STORE_NAME)
    const request = store.get(romHash)
    request.onsuccess = () => {
      let stored: ReturnType<typeof readBackup> = null
      try {
        stored = readBackup(request.result, backupType)
      } catch (error) {
        if (!data || !replaceRejected) return reject(error)
      }
      const clockOffset = changes.clockOffset ?? stored?.clockOffset
      const record: StoredBackup = {
        version: RECORD_VERSION,
        romHash,
        backupType,
        data: data ?? stored?.data ?? new ArrayBuffer(0),
        savedAt: data || !stored ? savedAt : stored.savedAt,
        ...(clockOffset ? { clockOffset } : {}),
      }
      store.put(record)
    }
    transaction.oncomplete = () => resolve()
    // Quota errors surface here when the browser refuses the write.
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error ?? new Error('Saving was aborted by the browser.'))
  }).finally(() => database.close())
}

export type StoredState = {
  version: typeof RECORD_VERSION
  id: string
  romHash: string
  slot: number
  /** Core snapshot; the core itself checks its format version and cartridge. */
  data: ArrayBuffer
  /** PNG data URL of the frame shown when the state was saved. */
  screenshot: string
  savedAt: number
}

function isStoredState(value: unknown): value is StoredState {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<StoredState>
  return record.version === RECORD_VERSION
    && typeof record.romHash === 'string'
    && typeof record.slot === 'number'
    && record.data instanceof ArrayBuffer
    && typeof record.screenshot === 'string'
    && typeof record.savedAt === 'number'
}

/** Save states of a ROM by slot; unreadable records are left out. */
export async function loadStates(romHash: string): Promise<Map<number, StoredState>> {
  const database = await openDatabase()
  const records = await new Promise<unknown[]>((resolve, reject) => {
    const store = database.transaction(STATE_STORE_NAME, 'readonly').objectStore(STATE_STORE_NAME)
    const results: unknown[] = []
    let remaining: number = STATE_SLOTS.length
    for (const slot of STATE_SLOTS) {
      const request = store.get(`${romHash}:${slot}`)
      request.onsuccess = () => {
        results.push(request.result)
        remaining -= 1
        if (remaining === 0) resolve(results)
      }
      request.onerror = () => reject(request.error)
    }
  }).finally(() => database.close())
  return new Map(records.filter(isStoredState).map((record) => [record.slot, record]))
}

export function storeState(romHash: string, slot: number, data: Uint8Array, screenshot: string) {
  return trackWrite(romHash, writeState(romHash, slot, data, screenshot))
}

async function writeState(romHash: string, slot: number, data: Uint8Array, screenshot: string) {
  const record: StoredState = {
    version: RECORD_VERSION,
    id: `${romHash}:${slot}`,
    romHash,
    slot,
    data: data.slice().buffer,
    screenshot,
    savedAt: Date.now(),
  }
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STATE_STORE_NAME, 'readwrite')
    transaction.objectStore(STATE_STORE_NAME).put(record)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error ?? new Error('Saving was aborted by the browser.'))
  }).finally(() => database.close())
  return record
}

/** The automatic snapshot of where play last stopped, or null when there is none or it is unreadable. */
export async function loadSuspendState(romHash: string): Promise<StoredState | null> {
  const database = await openDatabase()
  const record = await new Promise<unknown>((resolve, reject) => {
    const request = database.transaction(STATE_STORE_NAME, 'readonly').objectStore(STATE_STORE_NAME).get(`${romHash}:${SUSPEND_SLOT}`)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).finally(() => database.close())
  return isStoredState(record) && record.slot === SUSPEND_SLOT ? record : null
}

export function deleteSuspendState(romHash: string) {
  return trackWrite(romHash, deleteRecords([STATE_STORE_NAME], (transaction) => {
    transaction.objectStore(STATE_STORE_NAME).delete(`${romHash}:${SUSPEND_SLOT}`)
  }))
}

/**
 * Erases the stored save, every save state, and the automatic snapshot of a ROM: all of them, or none
 * when it fails. Writes in progress finish first, so that they cannot bring anything back.
 */
export async function eraseSaves(romHash: string) {
  for (let running = writes.get(romHash); running; running = writes.get(romHash)) await Promise.allSettled(running)
  await deleteRecords([STORE_NAME, STATE_STORE_NAME], (transaction) => {
    transaction.objectStore(STORE_NAME).delete(romHash)
    for (const slot of [SUSPEND_SLOT, ...STATE_SLOTS]) transaction.objectStore(STATE_STORE_NAME).delete(`${romHash}:${slot}`)
  })
}

async function deleteRecords(stores: string[], remove: (transaction: IDBTransaction) => void) {
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(stores, 'readwrite')
    remove(transaction)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error ?? new Error('Deleting was aborted by the browser.'))
  }).finally(() => database.close())
}

/** Accepts a `.sav` file when its size fits the cartridge's save memory. */
export function validateSaveFile(backupType: string, currentSize: number, data: Uint8Array) {
  if (backupType === 'none') return 'This cartridge has no save memory.'
  if (backupType === 'EEPROM') {
    return data.length === 512 || data.length === 8192 ? null : `EEPROM saves are 512 or 8,192 bytes; this file is ${data.length.toLocaleString()} bytes.`
  }
  return data.length === currentSize ? null : `This cartridge uses ${currentSize.toLocaleString()}-byte saves; this file is ${data.length.toLocaleString()} bytes.`
}
