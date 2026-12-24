import { inBatches } from 'utilities/inBatches';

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
