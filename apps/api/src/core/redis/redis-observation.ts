import type { Redis } from 'ioredis';
import { CACHE_PREFIX, workerRoles } from './redis-config';

const clientNames = new Set([
  'portal-api-cache',
  'portal-api-queue',
  'portal-realtime-publisher',
  'portal-realtime-subscriber',
  'portal-monitoring',
  ...workerRoles.flatMap((role) =>
    ['', '-queue', '-cache'].map(
      (suffix) => 'portal-' + role + '-worker' + suffix,
    ),
  ),
]);

export function connections(list: string) {
  const groups = new Map<
    string,
    { name: string; db: number; count: number; bufferBytes: number }
  >();
  for (const line of list.trim().split('\n')) {
    if (!line) continue;
    const fields = Object.fromEntries(
      line.split(' ').map((pair) => pair.split('=')),
    );
    const name = clientNames.has(fields.name)
      ? fields.name
      : fields.name?.startsWith('bull:')
        ? 'BullMQ'
        : 'other';
    const db = Number(fields.db);
    const key = name + '-' + db;
    const group = groups.get(key) ?? { name, db, count: 0, bufferBytes: 0 };
    group.count++;
    group.bufferBytes += Number(fields['tot-mem'] || 0);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function redisStats(info: string, dbs: number[]) {
  const fields = Object.fromEntries(
    info.split(/\r?\n/).map((line) => line.split(':')),
  );
  const num = (key: string) => Number(fields[key] || 0);
  const databases = [...new Set(dbs)].map((db) => {
    const field = (key: string) =>
      Number(
        new RegExp('(?:^|,)' + key + '=(\\d+)').exec(
          fields['db' + db] ?? '',
        )?.[1] ?? 0,
      );
    return {
      db,
      keys: field('keys'),
      expiring: field('expires'),
      avgTtlMs: field('avg_ttl'),
    };
  });
  return {
    databases,
    policy: fields.maxmemory_policy,
    aof: !!num('aof_enabled'),
    aofOk: fields.aof_last_write_status === 'ok',
    stats: {
      usedBytes: num('used_memory'),
      peakBytes: num('used_memory_peak'),
      maxBytes: num('maxmemory'),
      rssBytes: num('used_memory_rss'),
      fragmentation: num('mem_fragmentation_ratio'),
      clients: num('connected_clients'),
      maxClients: num('maxclients'),
      blocked: num('blocked_clients'),
      rejected: num('rejected_connections'),
      evicted: num('evicted_keys'),
      commands: num('total_commands_processed'),
      ops: num('instantaneous_ops_per_sec'),
      inKbps: num('instantaneous_input_kbps'),
      outKbps: num('instantaneous_output_kbps'),
      hits: num('keyspace_hits'),
      misses: num('keyspace_misses'),
      cpuSeconds: num('used_cpu_sys') + num('used_cpu_user'),
      errors: num('total_error_replies'),
      channels: num('pubsub_channels'),
    },
  };
}

export async function sampleMemory(client: Redis, db: number, cursor: string) {
  const [next, keys] = await client.scan(cursor, 'COUNT', 64);
  const batch = client.pipeline();
  for (const key of keys.slice(0, 64))
    batch.call('MEMORY', 'USAGE', key, 'SAMPLES', '3');
  const replies = await batch.exec();
  const groups = new Map<
    string,
    { family: string; keys: number; bytes: number }
  >();
  replies?.forEach(([error, bytes], i) => {
    if (error) throw error;
    if (typeof bytes !== 'number') return;
    const key = keys[i];
    const family = key.startsWith(CACHE_PREFIX)
      ? 'cache'
      : (/^bull:(emails|notifications|quiz-queue|rag-ingestion):/.exec(
          key,
        )?.[1] ?? (key.startsWith('portal:worker:') ? 'heartbeat' : 'other'));
    const row = groups.get(family) ?? { family, keys: 0, bytes: 0 };
    row.keys++;
    row.bytes += bytes;
    groups.set(family, row);
  });
  return { db, next, groups: [...groups.values()] };
}

export class LatencyWindow {
  private samples: number[] = [];
  private position = 0;
  observe(start: number) {
    this.samples[this.position++ % 256] = performance.now() - start;
  }
  summary() {
    const sorted = this.samples.slice().sort((a, b) => a - b);
    const p = (q: number) => sorted[Math.ceil(sorted.length * q) - 1] ?? null;
    return { samples: sorted.length, p50: p(0.5), p95: p(0.95), p99: p(0.99) };
  }
}
