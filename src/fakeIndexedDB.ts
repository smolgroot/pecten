type Faults = { reads?: Error; writes?: Error; writesTo?: Record<string, Error> }
type Records = Map<string, unknown>
type Request = { result: unknown; error: Error | null; onsuccess: (() => void) | null; onerror: (() => void) | null }

/**
 * The part of IndexedDB that Pecten uses, in memory, for tests. Pass the records of the stored saves, or
 * the records of each store by `database/store`, such as `gba-wasm-library/games`. Values are cloned as a
 * database does. While `faults.reads` or `faults.writes` is set, those fail with it,
 * and `faults.writesTo` does the same for the records with those keys.
 *
 * As in a browser, writes reach the records only when their transaction completes, all together, and a
 * transaction with no request left accepts no more. A transaction that writes shares its stores with no
 * other: whichever is opened later waits for the earlier one to finish.
 */
export function fakeIndexedDB(records: Records | Record<string, Records>, faults: Faults = {}) {
  const stores: Record<string, Records> = records instanceof Map ? { 'gba-wasm-saves/backups': records } : records
  type Waiting = { stores: string[]; mode: IDBTransactionMode; started: boolean; start: () => void }
  /** The transactions that have not finished, in the order they were opened. */
  const unfinished: Waiting[] = []
  const startThoseFree = () => {
    unfinished.forEach((transaction, index) => {
      if (transaction.started) return
      const blocked = unfinished.slice(0, index).some((earlier) => (
        (earlier.mode === 'readwrite' || transaction.mode === 'readwrite') && earlier.stores.some((store) => transaction.stores.includes(store))
      ))
      if (blocked) return
      transaction.started = true
      transaction.start()
    })
  }

  const run = (action: () => unknown, fault?: Error, whenStarted: (step: () => void) => void = queueMicrotask) => {
    const request: Request = { result: undefined, error: null, onsuccess: null, onerror: null }
    whenStarted(() => {
      if (fault) {
        request.error = fault
        request.onerror?.()
        return
      }
      request.result = action()
      request.onsuccess?.()
    })
    return request
  }

  const openTransaction = (database: string, names: string[], mode: IDBTransactionMode) => {
    const transaction = {
      objectStore,
      abort: () => { finish(null) },
      error: null as Error | null,
      oncomplete: null as (() => void) | null,
      onerror: null as (() => void) | null,
      onabort: null as (() => void) | null,
    }
    let open = true
    const waitingSteps: (() => void)[] = []
    const turn: Waiting = {
      stores: names.map((name) => `${database}/${name}`),
      mode,
      started: false,
      start: () => {
        for (const step of waitingSteps) queueMicrotask(step)
        // Long after the last request of the transaction.
        setTimeout(() => finish(transaction.error, !transaction.error))
      },
    }
    const whenStarted = (step: () => void) => {
      if (turn.started) queueMicrotask(step)
      else waitingSteps.push(step)
    }
    const written = new Map<Records, Map<string, unknown>>()

    function finish(error: Error | null, complete = false) {
      if (!open) return
      open = false
      unfinished.splice(unfinished.indexOf(turn), 1)
      queueMicrotask(startThoseFree)
      if (complete) {
        for (const [store, changes] of written) {
          for (const [key, value] of changes) {
            if (value === undefined) store.delete(key)
            else store.set(key, value)
          }
        }
        transaction.oncomplete?.()
        return
      }
      transaction.error = error
      if (error) transaction.onerror?.()
      transaction.onabort?.()
    }

    function objectStore(name: string) {
      const live = stores[`${database}/${name}`] ??= new Map()
      const keyPath = name === 'backups' ? 'romHash' : 'id'
      const changes = written.get(live) ?? new Map<string, unknown>()
      written.set(live, changes)
      const request = (action: () => unknown, fault?: Error) => {
        if (!open) throw new DOMException('The transaction has finished.', 'TransactionInactiveError')
        return run(action, fault, whenStarted)
      }
      const write = (key: string, value: unknown) => {
        if (mode === 'readonly') throw new DOMException('The transaction is read-only.', 'ReadOnlyError')
        const fault = faults.writes ?? faults.writesTo?.[key]
        if (fault) transaction.error = fault
        else changes.set(key, value)
        return request(() => undefined, fault)
      }
      const readFault = () => mode === 'readonly' ? faults.reads : undefined
      return {
        get: (key: string) => request(() => structuredClone(changes.has(key) ? changes.get(key) : live.get(key)), readFault()),
        getAll: () => request(() => structuredClone([...new Map([...live, ...changes]).values()].filter((value) => value !== undefined)), readFault()),
        put: (record: Record<string, unknown>) => {
          const copy = structuredClone(record)
          return write(String(copy[keyPath]), copy)
        },
        delete: (key: string) => write(key, undefined),
      }
    }

    unfinished.push(turn)
    startThoseFree()
    return transaction
  }

  return {
    open: (database: string) => run(() => ({
      transaction: (names: string | string[], mode: IDBTransactionMode = 'readonly') => openTransaction(database, [names].flat(), mode),
      close: () => undefined,
    })),
  }
}
