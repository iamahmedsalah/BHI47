import { Redis } from 'ioredis';
import { localRedis, redisUrl } from './redis-config';
import { queueNames } from '../queues/queue.service';

async function inventory(client: Redis) {
  const keys = new Set<string>();
  let cursor = '0';
  do {
    const [next, rows] = await client.scan(
      cursor,
      'MATCH',
      'bull:*',
      'COUNT',
      250,
    );
    for (const key of rows) {
      if (queueNames.some((name) => key.startsWith('bull:' + name + ':')))
        keys.add(key);
    }
    cursor = next;
  } while (cursor !== '0');
  const queues = await Promise.all(
    queueNames.map(async (name) => {
      const prefix = 'bull:' + name + ':';
      const [wait, active, paused, delayed, prioritized, completed, failed] =
        await Promise.all([
          client.llen(prefix + 'wait'),
          client.llen(prefix + 'active'),
          client.llen(prefix + 'paused'),
          client.zcard(prefix + 'delayed'),
          client.zcard(prefix + 'prioritized'),
          client.zcard(prefix + 'completed'),
          client.zcard(prefix + 'failed'),
        ]);
      return {
        name,
        wait,
        active,
        paused,
        delayed,
        prioritized,
        completed,
        failed,
      };
    }),
  );
  return {
    keys,
    summary: {
      db: client.options.db,
      total: await client.dbsize(),
      owned: keys.size,
      queues,
    },
  };
}

// Offline, bounded, standalone Redis only. MOVE retains each Redis object and
// its expiry. Validate every destination before executing the first MOVE.
const transfer = `
redis.call('SELECT',ARGV[1])
if ARGV[3]=='1' and redis.call('DBSIZE')~=0 then return -1 end
for i,k in ipairs(KEYS) do if redis.call('EXISTS',k)==1 then return -1 end end
redis.call('SELECT',ARGV[2])
for i,k in ipairs(KEYS) do if redis.call('EXISTS',k)==0 then return -2 end end
local moved=0
for i,k in ipairs(KEYS) do moved=moved+redis.call('MOVE',k,ARGV[1]) end
return moved`;

export async function migrateQueues(
  source: Redis,
  destination: Redis,
  apply = false,
  reverse = false,
) {
  const before = await inventory(source);
  const target = await inventory(destination);
  if (!apply) return [before.summary, target.summary];
  if (
    !before.keys.size ||
    before.keys.size > 10000 ||
    target.keys.size ||
    (!reverse && target.summary.total)
  )
    throw Error('Check queue ownership and destination');
  if (
    before.summary.queues.some((q) => q.active > 0) ||
    [...before.keys].some((k) => k.endsWith(':lock'))
  )
    throw Error('Jobs are active');
  const clients = String(await source.client('LIST'))
    .trim()
    .split('\n');
  if (clients.some((line) => !line.includes(' name=portal-migration ')))
    throw Error('Stop other Redis clients');
  const moved = await source.eval(
    transfer,
    before.keys.size,
    ...before.keys,
    String(destination.options.db),
    String(source.options.db),
    reverse ? '0' : '1',
  );
  if (moved !== before.keys.size) throw Error('Transfer failed');
  const after = await inventory(destination);
  const left = await inventory(source);
  if (
    left.keys.size ||
    after.keys.size !== before.keys.size ||
    [...before.keys].some((key) => !after.keys.has(key)) ||
    JSON.stringify(after.summary.queues) !==
      JSON.stringify(before.summary.queues)
  )
    throw Error('Verification failed');
  return [left.summary, after.summary];
}

async function main() {
  const [mode = 'inventory', confirm] = process.argv.slice(2);
  if (
    !['inventory', 'forward', 'reverse'].includes(mode) ||
    (mode !== 'inventory' && confirm !== '--offline-backup-verified')
  )
    throw Error('Invalid mode');
  const url = new URL(redisUrl('queue')!);
  if (!localRedis(url)) throw Error('Local Redis required');
  const open = (db: number) => {
    url.pathname = '/' + db;
    const client = new Redis(url.href, {
      connectionName: 'portal-migration',
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      commandTimeout: 15000,
    });
    client.on('error', () => {});
    return client;
  };
  const a = open(0),
    b = open(1);
  try {
    const reverse = mode === 'reverse';
    console.log(
      JSON.stringify(
        await migrateQueues(
          reverse ? b : a,
          reverse ? a : b,
          mode !== 'inventory',
          reverse,
        ),
        null,
        2,
      ),
    );
  } finally {
    a.disconnect();
    b.disconnect();
  }
}
if (typeof require !== 'undefined' && require.main === module)
  void main().catch(() => {
    console.error(
      'Queue migration stopped. Check offline clients, backup, active jobs, destination and inventory on both DBs before resuming.',
    );
    process.exitCode = 1;
  });
