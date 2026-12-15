import { monitorEnabled, redisUrl } from './redis-config';
import { connections, redisStats, LatencyWindow } from './redis-observation';
import { history } from './redis-history';

describe('Redis routing and safe observations', () => {
  const env = process.env;
  beforeEach(() => {
    process.env = {
      NODE_ENV: 'test',
      REDIS_URL: 'redis://:p%40ss@redis:6379/13',
      UPSTASH_REDIS_URL: 'redis://demo.upstash.io',
      BULLMQ_REDIS_URL: 'redis://other.example.org',
      REDIS_METRICS_ENABLED: 'true',
    };
  });
  afterEach(() => {
    process.env = env;
  });
  it('uses the same local instance and preserves the URL database until switched', () => {
    expect(redisUrl('queue')).toBe(process.env.REDIS_URL);
    process.env.REDIS_QUEUE_DB = '1';
    process.env.REDIS_CACHE_DB = '0';
    expect(redisUrl('queue')).toBe('redis://:p%40ss@redis:6379/1');
    expect(redisUrl('cache')).toBe('redis://:p%40ss@redis:6379/0');
    expect(redisUrl('realtime')).toBe(redisUrl('cache'));
    expect(monitorEnabled()).toBe(true);
  });
  it('never switches to an external Redis on missing local config unless explicitly enabled', () => {
    delete process.env.REDIS_URL;
    for (const role of ['cache', 'queue', 'realtime'] as const)
      expect(redisUrl(role)).toBeUndefined();
    expect(monitorEnabled()).toBe(false);
    process.env.REDIS_ALLOW_EXTERNAL = 'true';
    expect(redisUrl('queue')).toBe('rediss://demo.upstash.io/0');
    expect(monitorEnabled()).toBe(false);
  });
  it.each([
    'redis://foreign.example.org',
    'redis://redis/0?db=3',
    'redis://redis/-1',
    'https://redis/1',
  ])('rejects invalid or disallowed URL %s', (url) => {
    process.env.REDIS_URL = url;
    expect(() => redisUrl('cache')).toThrow();
  });
  it('rejects ambiguous database values', () => {
    process.env.REDIS_QUEUE_DB = '1.5';
    expect(() => redisUrl('queue')).toThrow();
  });
  it('does not disclose names, keys, addresses or other databases', () => {
    const rows = connections(
      'id=1 addr=10.0.0.1:123 name=secret db=1 tot-mem=2\nid=2 name=portal-api-cache db=0 tot-mem=4',
    );
    expect(rows).toEqual([
      { name: 'other', count: 1, db: 1, bufferBytes: 2 },
      { name: 'portal-api-cache', count: 1, db: 0, bufferBytes: 4 },
    ]);
    const info = redisStats(
      'used_memory:17\r\ndb0:keys=1368,expires=8,avg_ttl=121105,subexpiry=0\r\ndb4:keys=1000',
      [0, 1],
    );
    expect(info.stats.usedBytes).toBe(17);
    expect(info.databases).toEqual([
      { db: 0, keys: 1368, expiring: 8, avgTtlMs: 121105 },
      { db: 1, keys: 0, expiring: 0, avgTtlMs: 0 },
    ]);
  });
  it('limits percentiles and local history to real observations', async () => {
    const latency = new LatencyWindow();
    expect(latency.summary().p95).toBeNull();
    for (let i = 0; i < 300; i++) latency.observe(performance.now());
    expect(latency.summary().samples).toBe(256);
    const now = Math.floor(Date.now() / 1000);
    expect(
      await history(
        'ops',
        '5m',
        [
          [now - 3600, 100],
          [now, 10],
        ],
        0,
      ),
    ).toEqual({ source: 'process', points: [[now, 10]], covered: false });
  });
});
