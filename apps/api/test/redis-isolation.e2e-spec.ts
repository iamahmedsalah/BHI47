import { Redis } from 'ioredis';
import { setTimeout as sleep } from 'node:timers/promises';
import { RedisCacheStore } from '../src/core/cache/redis-cache.store';
import { QueueService } from '../src/core/queues/queue.service';
import { migrateQueues } from '../src/core/redis/queue-migration';
import { RedisMonitor } from '../src/core/redis/redis-monitor.service';
import { MetricsService } from '../src/core/metrics/metrics.service';

describe('standalone Redis isolation', () => {
  const port =
    process.env.CI === 'true' &&
    process.env.REDIS_URL === 'redis://localhost:6379'
      ? 6379
      : 63791;
  const url = 'redis://127.0.0.1:' + port;
  const env = process.env;
  it('protects jobs through cache clear, transfer, rollback and monitoring', async () => {
    process.env = {
      ...env,
      REDIS_URL: url + '/11',
      REDIS_CACHE_DB: '11',
      REDIS_QUEUE_DB: '11',
      REDIS_METRICS_ENABLED: 'true',
      REDIS_SPLIT_WORKERS: 'true',
    };
    const connect = (db: number) =>
      new Redis(url + '/' + db, {
        connectionName: 'portal-migration',
        maxRetriesPerRequest: 0,
      });
    const a = connect(11),
      b = connect(12);
    const metrics = new MetricsService();
    let queues = new QueueService();
    let cache: RedisCacheStore | undefined;
    let monitor: RedisMonitor | undefined;
    let owned = false;
    try {
      expect(await a.dbsize()).toBe(0);
      expect(await b.dbsize()).toBe(0);
      owned = true;
      await a.set('foreign', 'untouched');
      cache = new RedisCacheStore(url + '/11');
      for (let i = 0; i < 100 && !cache.isConnected(); i++) await sleep(25);
      await cache.set('quiz:1', 1);
      await cache.set('auth:2', 2);
      expect(await cache.get('quiz:1')).toBe(1);
      await queues.add('quiz-queue', 'submit', { id: 7 }, undefined, {
        jobId: 'exam-7',
      });
      await queues.add('emails', 'retry', {}, undefined, {
        jobId: 'mail-7',
        delay: 600000,
      });
      await cache.delPattern('quiz:*');
      expect(await cache.get('quiz:1')).toBeNull();
      expect(await cache.get('auth:2')).toBe(2);
      await cache.clear();
      expect(await cache.get('auth:2')).toBeNull();
      expect(await a.get('foreign')).toBe('untouched');
      expect((await queues.readBacklog('quiz-queue')).counts.wait).toBe(1);
      await cache.disconnect();
      await queues.onApplicationShutdown();
      await b.set('busy', '1');
      await expect(migrateQueues(a, b, true)).rejects.toThrow('destination');
      await b.del('busy');
      await a.set('bull:emails:temporary', '1', 'EX', 90);
      await a.lpush('bull:emails:active', 'active-job');
      await expect(migrateQueues(a, b, true)).rejects.toThrow('active');
      await a.del('bull:emails:active');
      const [, after] = await migrateQueues(a, b, true);
      expect(after.queues.find((q) => q.name === 'emails')?.delayed).toBe(1);
      expect(await b.ttl('bull:emails:temporary')).toBeGreaterThan(0);
      expect(await b.hget('bull:quiz-queue:exam-7', 'data')).toBe('{"id":7}');
      expect(await a.get('foreign')).toBe('untouched');
      await migrateQueues(b, a, true, true);
      expect(await b.dbsize()).toBe(0);
      await migrateQueues(a, b, true);
      process.env.REDIS_QUEUE_DB = '12';
      queues = new QueueService();
      queues.registerWorker('notifications', () => Promise.resolve());
      await queues.heartbeat('general', true, Date.now());
      expect(await b.ttl('portal:worker:general')).toBeGreaterThan(0);
      monitor = new RedisMonitor(metrics, queues);
      monitor.onModuleInit();
      for (let i = 0; i < 160 && monitor.read().state !== 'online'; i++)
        await sleep(25);
      const { sample, state } = monitor.read();
      expect(state).toBe('online');
      expect(sample?.workers.find((w) => w.role === 'general')?.healthy).toBe(
        true,
      );
      expect(
        sample?.backlogs.find((q) => q.name === 'quiz-queue')?.backlog?.counts
          .wait,
      ).toBe(1);
      expect(sample?.stats.usedBytes).toBeGreaterThan(0);
      expect(
        sample?.connections?.some((c) => c.name === 'portal-monitoring'),
      ).toBe(true);
      expect(JSON.stringify(sample)).not.toMatch(
        /127\.0\.0\.1|exam-7|mail-7|untouched/,
      );
      expect(await metrics.getMetrics()).toContain('student_portal_redis_up 1');
    } finally {
      monitor?.onModuleDestroy();
      await cache?.disconnect();
      await queues.onApplicationShutdown();
      metrics.onModuleDestroy();
      metrics.getRegistry().clear();
      if (owned)
        for (const client of [a, b]) {
          const keys = (await client.keys('*')).filter((k) =>
            /^(bull:(emails|notifications|quiz-queue|rag-ingestion):|portal:cache:|portal:worker:general$|foreign$|busy$)/.test(
              k,
            ),
          );
          if (keys.length) await client.unlink(...keys);
        }
      a.disconnect();
      b.disconnect();
      process.env = env;
    }
  }, 25000);
});
