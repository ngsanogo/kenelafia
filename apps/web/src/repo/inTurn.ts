const tail = new Map<string, Promise<unknown>>()

/**
 * Runs `fn` once every earlier call with the same key has ended, whether it succeeded or failed. For
 * a read followed by a write that depends on it: the encryption in between is asynchronous, so one
 * Dexie transaction cannot hold both. Within this tab only.
 *
 * `fn` must not wait for its own key: it would wait for itself.
 */
export async function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = tail.get(key) ?? Promise.resolve()
  const run = previous.then(fn)
  const ended = run.then(
    () => undefined,
    () => undefined,
  )
  tail.set(key, ended)
  try {
    return await run
  } finally {
    if (tail.get(key) === ended) tail.delete(key)
  }
}
