// A ZIP can bring hundreds of files: too many requests at once would wait for the backend's database connections and fail
const BATCH_SIZE = 10;

/** Runs `run` on every item, a few at a time. Resolves to the results in the order of the items, as Promise.allSettled does. */
export async function inBatches<T, R>(items: T[], run: (item: T) => R | Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    const batch = items.slice(start, start + BATCH_SIZE);
    results.push(...(await Promise.allSettled(batch.map(async item => run(item)))));
  }
  return results;
}

/** Runs `run` on every item, a few at a time, and stops when one fails: it rejects as Promise.all does, once those running have ended. */
export async function allInBatches<T, R>(items: T[], run: (item: T) => R | Promise<R>): Promise<R[]> {
  const values: R[] = [];
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    for (const result of await inBatches(items.slice(start, start + BATCH_SIZE), run)) {
      if (result.status === 'rejected') throw result.reason;
      values.push(result.value);
    }
  }
  return values;
}
