import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { history, type HistoryField, type Point } from './redis-history';
import { Redis } from 'ioredis';
import { Gauge } from 'prom-client';
import { CacheService } from '../cache/cache.service';
import { MetricsService } from '../metrics/metrics.service';
import { QueueService, queueNames } from '../queues/queue.service';
import { RealtimeBus } from '../realtime/realtime-bus.service';
import {
  heartbeatKey,
  monitorEnabled,
  redisUrl,
  workerRoles,
} from './redis-config';
import {
  connections,
  LatencyWindow,
  redisStats,
  sampleMemory,
} from './redis-observation';

type Sample = Awaited<ReturnType<RedisMonitor['collect']>>;
type Memory = {
  at: number;
  databases: Awaited<ReturnType<typeof sampleMemory>>[];
};
const numberOrZero = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0;
function workerStatus(role: string, raw: string | null, now: number) {
  let value: {
    timestamp?: number;
    healthy?: boolean;
    events?: Record<string, number>;
  } | null = null;
  try {
    value = JSON.parse(raw ?? 'null');
  } catch {
    /* invalid heartbeat */
  }
  const timestamp = numberOrZero(value?.timestamp);
  const age = timestamp ? Math.max(0, now - timestamp) : null;
  const counters = queueNames.map((name) => ({
    name,
    completed: numberOrZero(value?.events?.[name + '.completed']),
    failed: numberOrZero(value?.events?.[name + '.failed']),
    retried: numberOrZero(value?.events?.[name + '.retry']),
  }));
  return {
    role,
    age,
    healthy: value?.healthy === true && age !== null && age < 60000,
    counters,
  };
}

@Injectable()
export class RedisMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly interval =
    1000 * Number(process.env.REDIS_METRICS_INTERVAL_SECONDS ?? 15);
  private readonly ping = new LatencyWindow();
  private readonly clients = new Map<number, Redis>();
  private snapshot?: Sample;
  private memory?: Memory;
  private nextScan = 0;
  private timer?: NodeJS.Timeout;
  private state: 'disabled' | 'starting' | 'online' | 'unavailable' =
    'disabled';
  private running = false;
  private readonly gauge: Gauge<'scope' | 'field'>;
  private readonly online: Gauge;
  constructor(
    private readonly metrics: MetricsService,
    @Optional() private readonly queues?: QueueService,
    @Optional() private readonly cache?: CacheService,
    @Optional() private readonly realtime?: RealtimeBus,
  ) {
    const registers = [metrics.getRegistry()];
    this.gauge = new Gauge({
      registers,
      name: 'student_portal_redis_snapshot',
      help: 'Local Redis sampled observations. Units are indicated by the field.',
      labelNames: ['scope', 'field'],
    });
    this.online = new Gauge({
      registers,
      name: 'student_portal_redis_up',
      help: 'Local Redis observation succeeded',
      collect: () => {
        this.online.set(this.read().state === 'online' ? 1 : 0);
      },
    });
  }
  onModuleInit() {
    if (process.env.WORKER_ROLE || !monitorEnabled()) return;
    if (
      !Number.isInteger(this.interval) ||
      this.interval < 5000 ||
      this.interval > 60000
    )
      throw Error('REDIS_METRICS_INTERVAL_SECONDS must be 5 to 60');
    this.state = 'starting';
    for (const purpose of ['queue', 'cache'] as const) {
      const url = redisUrl(purpose)!;
      const db = Number(new URL(url).pathname.slice(1));
      if (this.clients.has(db)) continue;
      const client = new Redis(url, {
        connectionName: 'portal-monitoring',
        enableOfflineQueue: false,
        commandTimeout: 1800,
        connectTimeout: 2000,
        maxRetriesPerRequest: 0,
      });
      this.clients.set(db, client);
      client.on('error', () => {});
      client.on('ready', () => {
        if ([...this.clients.values()].every((c) => c.status === 'ready'))
          void this.poll();
      });
      client.on('close', () => {
        this.state = 'unavailable';
        this.gauge.reset();
      });
    }
    this.timer = setInterval(() => void this.poll(), this.interval);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
    for (const client of this.clients.values()) client.disconnect();
  }
  read() {
    const stale =
      !!this.snapshot &&
      Date.now() - this.snapshot.at > this.interval * 2 + 3000;
    return {
      state: stale ? 'stale' : this.state,
      intervalMs: this.interval,
      sample: this.snapshot ?? null,
    };
  }
  private async poll() {
    if (this.running) return;
    this.running = true;
    try {
      const sample = await this.collect(this.snapshot);
      this.exportSnapshot(sample);
      this.snapshot = sample;
      this.state = 'online';
    } catch {
      this.state = 'unavailable';
      this.gauge.reset();
    } finally {
      this.running = false;
    }
  }
  async collect(previous?: {
    at: number;
    stats: ReturnType<typeof redisStats>['stats'];
  }) {
    const at = Date.now();
    const queueDb = Number(new URL(redisUrl('queue')!).pathname.slice(1));
    const cacheDb = Number(new URL(redisUrl('cache')!).pathname.slice(1));
    const client = this.clients.get(queueDb)!;
    const start = performance.now();
    await client.ping();
    this.ping.observe(start);
    const [info, list, heartbeats, backlogs, attempts] = await Promise.all([
      client.info(),
      client.client('LIST').catch(() => null),
      client.mget(...workerRoles.map(heartbeatKey)),
      Promise.all(
        queueNames.map(async (name) => ({
          name,
          backlog:
            (await this.queues?.readBacklog(name).catch(() => null)) ?? null,
        })),
      ),
      this.metrics.readActiveAttempts(),
    ]);
    const redis = redisStats(info, [cacheDb, queueDb]);
    const stats = redis.stats;

    const elapsed = previous ? (at - previous.at) / 1000 : 0;
    const cpuPercent: number | null =
      previous && elapsed > 0 && stats.cpuSeconds >= previous.stats.cpuSeconds
        ? (100 * (stats.cpuSeconds - previous.stats.cpuSeconds)) / elapsed
        : null;
    const pendingMs = attempts?.oldest
      ? Math.max(0, at - attempts.oldest.getTime())
      : null;
    const all = workerRoles.map((role, i) =>
      workerStatus(role, heartbeats[i], at),
    );
    const workers =
      process.env.REDIS_SPLIT_WORKERS === 'true' || !all[2].healthy
        ? all.slice(0, 2)
        : all.slice(2);
    const latency = {
      ping: this.ping.summary(),
      cache: this.cache?.cacheLatency(),
      enqueue: this.queues?.latency.summary(),
      publish: this.realtime?.latency.summary(),
    };
    const cache = this.cache?.cacheActivity();
    const alerts: { id: string; level: 'critical' | 'warning' }[] = [];
    const check = (
      id: string,
      n: number,
      warning: number,
      critical: number,
    ) => {
      if (n >= warning)
        alerts.push({ id, level: n >= critical ? 'critical' : 'warning' });
    };
    if (stats.maxBytes)
      check('memory', (stats.usedBytes * 100) / stats.maxBytes, 70, 85);
    if (stats.maxClients)
      check('clients', (stats.clients * 100) / stats.maxClients, 70, 85);
    for (const [name, v] of Object.entries(latency))
      if (v?.p95 != null) check(name + ' P95', v.p95, 10, 50);
    check('pending grading', pendingMs ?? 0, 30000, 120000);
    const quiz = backlogs.find((q) => q.name === 'quiz-queue')?.backlog;
    check('quiz wait', quiz?.oldestWaitingMs ?? 0, 15000, 60000);
    if (backlogs.some((q) => !q.backlog)) check('queues unavailable', 1, 1, 1);
    for (const worker of workers)
      check(
        worker.role + ' worker',
        worker.healthy ? worker.age! : 60000,
        30000,
        60000,
      );
    if (previous)
      for (const name of ['evicted', 'rejected'] as const)
        if (stats[name] > previous.stats[name]) check(name, 1, 1, 1);
    if (!redis.aof || !redis.aofOk || redis.policy !== 'noeviction')
      check('persistence / policy', 1, 1, 1);
    const hits = (cache?.l1Hits ?? 0) + (cache?.l2Hits ?? 0);
    const reads =
      hits +
      (this.cache?.getHealth().effectiveDriver === 'memory'
        ? (cache?.l1Misses ?? 0)
        : (cache?.l2Misses ?? 0));
    const hitPercent = reads ? (100 * hits) / reads : null;
    if (reads >= 100 && hitPercent !== null)
      check('cache misses', 100 - hitPercent, 30, 50);
    if (
      at >= this.nextScan &&
      stats.ops < 1000 &&
      (latency.ping.p95 ?? 0) < 10 &&
      quiz &&
      !quiz.counts.wait &&
      !quiz.counts.active &&
      (!stats.maxBytes || stats.usedBytes < 0.85 * stats.maxBytes)
    ) {
      this.nextScan = at + 300000;
      try {
        const databases = await Promise.all(
          [...this.clients].map(([db, c]) =>
            sampleMemory(
              c,
              db,
              this.memory?.databases.find((d) => d.db === db)?.next ?? '0',
            ),
          ),
        );
        this.memory = { at, databases };
      } catch {
        this.memory = undefined;
      }
    }
    return {
      at,
      cacheDb,
      queueDb,
      ...redis,
      cpuPercent,
      connections: typeof list === 'string' ? connections(list) : null,
      memory: this.memory ?? null,
      backlogs,
      workers,
      latency,
      cache,
      hitPercent,
      pendingMs,
      realtime: this.realtime?.snapshot(),
      alerts,
    };
  }
  private readonly points = new Map<HistoryField, Point[]>();
  history(field: HistoryField, range: Parameters<typeof history>[1]) {
    return history(
      field,
      range,
      this.points.get(field) ?? [],
      this.snapshot?.cacheDb ?? 0,
    );
  }
  private exportSnapshot(s: Sample) {
    const quiz = s.backlogs.find((q) => q.name === 'quiz-queue')?.backlog;
    const completed = (sample: Sample) =>
      sample.workers
        .find((w) => w.role === 'quiz' || w.role === 'all')
        ?.counters.find((q) => q.name === 'quiz-queue')?.completed;
    const current = completed(s),
      last = this.snapshot && completed(this.snapshot);
    const throughput =
      this.snapshot && current != null && last != null && current >= last
        ? ((current - last) * 1000) / (s.at - this.snapshot.at)
        : null;
    const values = {
      usedBytes: s.stats.usedBytes,
      clients: s.stats.clients,
      ops: s.stats.ops,
      cpuPercent: s.cpuPercent,
      inKbps: s.stats.inKbps,
      outKbps: s.stats.outKbps,
      hitPercent: s.hitPercent,
      p50: s.latency.ping.p50,
      p95: s.latency.ping.p95,
      p99: s.latency.ping.p99,
      wait: quiz?.counts.wait,
      oldestWaitingMs: quiz?.oldestWaitingMs,
      avgTtlMs: s.databases.find((d) => d.db === s.cacheDb)?.avgTtlMs,
      completed: throughput,
    };
    for (const field of Object.keys(values) as HistoryField[]) {
      const v = values[field];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const points = this.points.get(field) ?? [];
      points.push([Math.floor(s.at / 1000), v]);
      if (points.length > 720) points.shift();
      this.points.set(field, points);
    }
    this.gauge.reset();
    const put = (scope: string, values: Record<string, unknown>) => {
      for (const [field, value] of Object.entries(values))
        if (typeof value === 'number' && Number.isFinite(value))
          this.gauge.set({ scope, field }, value);
    };
    put('server', {
      ...s.stats,
      cpuPercent: s.cpuPercent,
      pendingMs: s.pendingMs,
      hitPercent: s.hitPercent,
      aofOk: Number(s.aofOk),
      alerts: s.alerts.length,
      at: s.at,
    });
    put('cache', { ...s.cache });
    for (const alert of s.alerts)
      put('alerts', { [alert.id]: alert.level === 'critical' ? 2 : 1 });
    for (const db of s.memory?.databases ?? [])
      for (const row of db.groups)
        put('sample-db' + db.db + '-' + row.family, {
          bytes: row.bytes,
          keys: row.keys,
        });
    if (s.realtime)
      put('realtime', {
        publisherReady: Number(s.realtime.publisher === 'ready'),
        subscriberReady: Number(s.realtime.subscriber === 'ready'),
      });
    for (const [scope, value] of Object.entries(s.latency))
      put(scope, { ...value });
    for (const db of s.databases) put('db' + db.db, db);
    for (const q of s.backlogs)
      if (q.backlog)
        put(q.name, {
          ...q.backlog.counts,
          oldestWaitingMs: q.backlog.oldestWaitingMs,
        });
    for (const w of s.workers) {
      put(w.role, { healthy: Number(w.healthy), ageMs: w.age });
      for (const q of w.counters) put(w.role + '-' + q.name, q);
    }
    const clientCounts: Record<string, number> = {};
    for (const row of s.connections ?? [])
      clientCounts[row.name] = (clientCounts[row.name] ?? 0) + row.count;
    put('connections', clientCounts);
  }
}
