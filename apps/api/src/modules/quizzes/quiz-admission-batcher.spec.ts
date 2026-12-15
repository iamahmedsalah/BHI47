import { QuizAdmissionBatcher } from './quiz-admission-batcher';

describe('QuizAdmissionBatcher', () => {
  it('serializes batches of at most 25 and separates revisions', async () => {
    const committed: number[][] = [];
    const batcher = new QuizAdmissionBatcher<number>((rows) => {
      committed.push(rows);
      return Promise.resolve();
    });
    await Promise.all([
      ...Array.from({ length: 51 }, (_, n) => batcher.add('a', n)),
      batcher.add('b', 60),
    ]);
    expect(committed.map((rows) => rows.length)).toEqual([25, 25, 1, 1]);
    expect(committed[3]).toEqual([60]);
  });

  it('isolates duplicate attempts and propagates non-duplicate errors to the whole batch', async () => {
    const saved: number[] = [];
    const batcher = new QuizAdmissionBatcher<number>((rows) => {
      if (rows.includes(2))
        return Promise.reject(
          Object.assign(new Error('duplicate'), { code: 11000 }),
        );
      if (rows.includes(5)) return Promise.reject(new Error('unpublished'));
      saved.push(...rows);
      return Promise.resolve();
    });
    const results = await Promise.allSettled(
      [1, 2, 3].map((n) => batcher.add('a', n)),
    );
    expect(results.map((row) => row.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
    const aborted = await Promise.allSettled(
      [4, 5].map((n) => batcher.add('a', n)),
    );
    expect(aborted.every((row) => row.status === 'rejected')).toBe(true);
    expect(saved).toEqual([1, 3]);
  });
});
