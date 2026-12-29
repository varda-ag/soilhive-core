import { allInBatches, inBatches } from 'utilities/inBatches';

describe('inBatches', () => {
  it('runs at most ten at a time', async () => {
    let running = 0;
    let most = 0;
    await inBatches(
      Array.from({ length: 25 }, (_, i) => i),
      async () => {
        most = Math.max(most, ++running);
        await Promise.resolve();
        running--;
      },
    );
    expect(most).toBe(10);
  });

  it('gives every result in the order of the items, failed ones included', async () => {
    const results = await inBatches([1, 2, 3], n => {
      if (n === 2) throw new Error('no');
      return n * 10;
    });
    expect(results).toEqual([
      { status: 'fulfilled', value: 10 },
      { status: 'rejected', reason: new Error('no') },
      { status: 'fulfilled', value: 30 },
    ]);
  });
});

describe('allInBatches', () => {
  const items = Array.from({ length: 25 }, (_, i) => i);

  it('gives the value of every item, in order', async () => {
    expect(await allInBatches(items, async n => n * 10)).toEqual(items.map(n => n * 10));
  });

  it('rejects with the error of the item that fails, and runs none of the next batches', async () => {
    const run = jest.fn(async (n: number) => {
      if (n === 12) throw new Error('no');
    });
    await expect(allInBatches(items, run)).rejects.toThrow('no');
    expect(run).toHaveBeenCalledTimes(20);
  });

  it('rejects only once the other items of the batch have ended', async () => {
    let hasEnded = false;
    const run = async (n: number) => {
      if (n === 0) throw new Error('no');
      await new Promise(resolve => setTimeout(resolve, 5));
      hasEnded = true;
    };
    await expect(allInBatches([0, 1], run)).rejects.toThrow('no');
    expect(hasEnded).toBe(true);
  });
});
