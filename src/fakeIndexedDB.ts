/**
 * The part of IndexedDB that `backupStorage.ts` uses, in memory, for tests. Values are cloned as a
 * database does. While `faults.reads` or `faults.writes` is set, those fail with it.
 */
export function fakeIndexedDB(records: Map<string, unknown>, faults: { reads?: Error; writes?: Error } = {}) {
  const request = <T>(run: () => T, fault?: Error) => {
    const result = { result: undefined as T | undefined, error: null as Error | null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null }
    queueMicrotask(() => {
      if (fault) {
        result.error = fault
        result.onerror?.()
        return
      }
      result.result = run()
      result.onsuccess?.()
    })
    return result
  }
  const transaction = (_store: string, mode: IDBTransactionMode) => {
    const result = { objectStore: () => store, error: null as Error | null, oncomplete: null as (() => void) | null, onerror: null as (() => void) | null }
    const store = {
      get: (key: string) => request(() => structuredClone(records.get(key)), mode === 'readonly' ? faults.reads : undefined),
      put: (record: { romHash: string }) => {
        const copy = structuredClone(record)
        if (faults.writes) result.error = faults.writes
        else records.set(copy.romHash, copy)
      },
    }
    // Long after the last request of the transaction.
    setTimeout(() => result.error ? result.onerror?.() : result.oncomplete?.())
    return result
  }
  return { open: () => request(() => ({ transaction, close: () => undefined })) }
}
