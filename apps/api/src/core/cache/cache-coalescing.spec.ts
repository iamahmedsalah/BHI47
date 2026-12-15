import { ConfigService } from '@nestjs/config';
import { CacheService } from './cache.service';

it('shares concurrent manifest reads, recovers after failure and respects invalidation', async () => {
  const cache = new CacheService(new ConfigService());
  const key = 'quiz:manifest:test';
  const read = jest
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue('fresh');
  const load = () => cache.wrap(key, read, 30, { coalesce: true });
  try {
    await expect(Promise.all([load(), load()])).rejects.toThrow('offline');
    expect(await Promise.all([load(), load()])).toEqual(['fresh', 'fresh']);
    expect(read).toHaveBeenCalledTimes(2);
    await cache.del(key);
    const stale = cache.wrap(key, () => Promise.resolve('old'), 30, {
      coalesce: true,
    });
    await cache.del(key);
    await stale;
    expect(await load()).toBe('fresh');
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    await cache.onModuleDestroy();
  }
});
