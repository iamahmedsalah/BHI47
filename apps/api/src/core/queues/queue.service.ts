import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Job, JobsOptions } from 'bullmq';
import type { RedisOptions } from 'ioredis';
import { LatencyWindow } from '../redis/redis-observation';
import {
  heartbeatKey,
  monitorEnabled,
  processName,
  redisUrl as resolveRedisUrl,
} from '../redis/redis-config';
import { MetricsService } from '../metrics/metrics.service';

const CONCURRENCY = {
  emails: ['QUEUE_EMAIL_CONCURRENCY', 2],
  notifications: ['QUEUE_NOTIFICATION_CONCURRENCY', 1],
  'quiz-queue': ['QUEUE_QUIZ_CONCURRENCY', 2],
  'rag-ingestion': ['QUEUE_RAG_CONCURRENCY', 1],
} as const;
export type QueueName = keyof typeof CONCURRENCY;
type MailWorkerStatus = {
  provider: 'resend' | 'smtp' | null;
  from: string | null;
  healthy: boolean;
  timestamp: number;
};
export const queueNames = Object.keys(CONCURRENCY) as QueueName[];

export interface QueueBacklog {
  counts: Record<string, number>;
  oldestWaitingMs: number;
  capturedAt: string;
}

export class QueueUnavailableError extends Error {
  constructor(
    readonly outcome: 'unavailable' | 'unconfirmed',
    cause?: unknown,
  ) {
    super(`Queue enqueue ${outcome}`, { cause });
  }
}

@Injectable()
export class QueueService implements OnApplicationShutdown {
  private readonly logger = new Logger(QueueService.name);
  readonly latency = new LatencyWindow();
  private readonly connection = this.buildRedisConnection();
  private readonly queues = new Map<QueueName, Queue>();
  private readonly isolation =
    process.env.NODE_ENV === 'test' && process.env.QUEUE_TEST_PREFIX
      ? { prefix: process.env.QUEUE_TEST_PREFIX }
      : {};
  private readonly workers = new Map<QueueName, Worker>();
  private readonly events = new Map<string, number>();
  private quizBacklogCache?: {
    expiresAt: number;
    result: Promise<QueueBacklog | null>;
  };

  constructor(@Optional() private readonly metrics?: MetricsService) {}

  async checkConnection(): Promise<{ ready: boolean; message: string }> {
    if (!this.connection)
      return { ready: false, message: 'Redis is not configured' };
    try {
      const queue = this.getQueue('emails');
      await this.withDeadline(() => queue.getJobCounts('wait'));
      return { ready: true, message: 'Redis reachable' };
    } catch {
      return { ready: false, message: 'Redis unavailable' };
    }
  }

  async add<T>(
    queueName: QueueName,
    jobName: string,
    data: T,
    fallback?: (data: T) => Promise<unknown>,
    options?: JobsOptions,
  ) {
    if (!this.connection) {
      if (
        process.env.NODE_ENV === 'development' &&
        process.env.QUEUE_DEV_INLINE === 'true' &&
        fallback
      ) {
        this.count(queueName, 'development_inline');
        return {
          queued: false as const,
          processedInline: true,
          result: await fallback(data),
        };
      }
      this.count(queueName, 'unavailable');
      throw new QueueUnavailableError('unavailable');
    }

    try {
      const queue = this.getQueue(queueName);
      const start = performance.now();
      const job = await this.withDeadline(() =>
        queue.add(jobName, data, {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 1000,
          removeOnFail: 500,
          ...options,
        }),
      );
      this.latency.observe(start);
      this.count(queueName, 'queued');
      return { queued: true as const, jobId: job.id };
    } catch (cause) {
      this.count(queueName, 'unconfirmed');
      throw new QueueUnavailableError('unconfirmed', cause);
    }
  }

  // Called only by the dedicated worker entrypoint.
  registerWorker<T>(
    queueName: QueueName,
    processor: string | ((job: Job<T>) => Promise<unknown>),
  ): void {
    if (!this.connection) throw new Error('Worker requires a Redis URL');
    if (this.workers.has(queueName))
      throw new Error(`Worker already registered: ${queueName}`);
    const [key, defaultConcurrency] = CONCURRENCY[queueName];
    const concurrency = Number(process.env[key] ?? defaultConcurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
      throw new Error(`${key} must be an integer between 1 and 32`);
    }
    const worker = new Worker<T>(queueName, processor, {
      ...this.isolation,
      connection: {
        ...this.connection,
        connectionName: processName(),
        maxRetriesPerRequest: null,
      },
      concurrency,
    });
    const recordDuration = (job?: Job<T>) => {
      if (job?.processedOn !== undefined) {
        this.count(queueName, 'processed');
        this.count(
          queueName,
          'processing_ms',
          Math.max(0, Date.now() - job.processedOn),
        );
      }
    };
    worker.on('error', () => this.count(queueName, 'worker_error'));
    worker.on('completed', (job) => {
      recordDuration(job);
      this.count(queueName, 'completed');
    });
    worker.on('stalled', () => this.count(queueName, 'stalled'));
    worker.on('failed', (job) => {
      recordDuration(job);
      const retry = job && job.attemptsMade < (job.opts.attempts ?? 1);
      this.count(queueName, retry ? 'retry' : 'failed');
      if (!retry)
        this.logger.warn(
          `Job failed in ${queueName} (job ${job?.id ?? 'unknown'})`,
        );
    });
    this.workers.set(queueName, worker);
  }

  async workerSnapshot() {
    return Promise.all(
      [...this.workers].map(async ([name, worker]) => {
        const [backlog, client] = await Promise.all([
          this.readBacklog(name),
          this.withDeadline(() => worker.getBackend().client),
        ]);
        return {
          name,
          ready: worker.isRunning() && client.status === 'ready',
          counts: backlog.counts,
          oldestWaitingMs: backlog.oldestWaitingMs,
        };
      }),
    );
  }

  async heartbeat(role: string, healthy: boolean, timestamp: number) {
    if (!monitorEnabled() || !this.workers.size) return;
    const queue = this.getQueue(this.workers.keys().next().value!);
    await this.withDeadline(async () => {
      const client = await queue.getBackend().client;
      await client.set(
        heartbeatKey(role),
        JSON.stringify({ healthy, timestamp, events: this.eventCounts() }),
        { PX: 90000 },
      );
    });
  }

  // This short-lived readiness signal is independent of optional Redis metrics.
  private get mailWorkerKey() {
    return heartbeatKey('notification-mail') + (this.isolation.prefix ?? '');
  }

  async publishMailWorker({
    provider,
    from,
    healthy,
    timestamp,
  }: MailWorkerStatus) {
    const queue = this.getQueue('emails');
    await this.withDeadline(async () => {
      const client = await queue.getBackend().client;
      await client.set(
        this.mailWorkerKey,
        JSON.stringify({ provider, from, healthy, timestamp }),
        { PX: 60_000 },
      );
    });
  }

  async mailWorkerStatus() {
    const unavailable = { state: 'redis_unavailable', ready: false } as const;
    if (!this.connection) return unavailable;
    try {
      const queue = this.getQueue('emails');
      const raw = await this.withDeadline(async () => {
        const client = await queue.getBackend().client;
        return client.get(this.mailWorkerKey);
      });
      if (!raw) return { state: 'offline', ready: false } as const;
      const { provider, from, healthy, timestamp } = JSON.parse(
        raw,
      ) as MailWorkerStatus;
      if (!Number.isFinite(timestamp) || Date.now() - timestamp >= 60_000)
        return { state: 'offline', ready: false } as const;
      const configured =
        (provider === 'smtp' || provider === 'resend') && !!from;
      const state = !healthy
        ? 'unhealthy'
        : configured
          ? 'configured'
          : 'unconfigured';
      return {
        state,
        ready: state === 'configured',
        provider,
        from,
        timestamp,
      };
    } catch {
      return unavailable;
    }
  }

  getQuizBacklog() {
    if (!this.connection) return Promise.resolve(null);
    const now = Date.now();
    if (!this.quizBacklogCache || this.quizBacklogCache.expiresAt <= now) {
      this.quizBacklogCache = {
        expiresAt: now + 30_000,
        result: this.readBacklog('quiz-queue').catch(() => null),
      };
    }
    return this.quizBacklogCache.result;
  }

  async readBacklog(name: QueueName): Promise<QueueBacklog> {
    const queue = this.getQueue(name);
    const [counts, oldest] = await this.withDeadline(() =>
      Promise.all([
        queue.getJobCounts('wait', 'active', 'delayed', 'failed'),
        queue.getJobs('wait', 0, 0, true),
      ]),
    );
    const now = Date.now();
    return {
      counts,
      oldestWaitingMs: oldest[0]
        ? Math.max(0, now - oldest[0].timestamp - (oldest[0].delay ?? 0))
        : 0,
      capturedAt: new Date(now).toISOString(),
    };
  }

  eventCounts() {
    return Object.fromEntries(this.events);
  }

  async onApplicationShutdown() {
    await this.stopWorkers();
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
  }

  async stopWorkers() {
    await Promise.all(
      [...this.workers.values()].map((worker) => worker.close()),
    );
  }

  private count(queue: QueueName, event: string, value = 1) {
    const key = `${queue}.${event}`;
    this.events.set(key, (this.events.get(key) ?? 0) + value);
    if (event !== 'processing_ms')
      this.metrics?.queueEventsTotal.inc({ queue, event }, value);
  }

  private async withDeadline<T>(action: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        action(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Redis deadline exceeded')),
            2500,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private getQueue(name: QueueName): Queue {
    const existing = this.queues.get(name);
    if (existing) return existing;
    if (!this.connection) throw new QueueUnavailableError('unavailable');
    const queue = new Queue(name, {
      ...this.isolation,
      connection: {
        ...this.connection,
        connectionName: processName() + '-queue',
        connectTimeout: 2000,
        commandTimeout: 2000,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        retryStrategy: (attempt) => (attempt <= 2 ? attempt * 250 : null),
      },
    });
    queue.on('error', () => this.count(name, 'producer_error'));
    this.queues.set(name, queue);
    const retire = () => {
      if (this.queues.get(name) === queue) this.queues.delete(name);
      void queue.close().catch(() => this.count(name, 'producer_error'));
    };
    void queue
      .getBackend()
      .client.then((client) => client.once('end', retire), retire);
    return queue;
  }

  private buildRedisConnection(): RedisOptions | undefined {
    const redisUrl = resolveRedisUrl('queue');
    if (!redisUrl) {
      if (process.env.QUEUE_REQUIRED === 'true')
        throw new Error('Queue requires REDIS_URL');
      return undefined;
    }

    const parsed = new URL(redisUrl);
    const db = Number(parsed.pathname.slice(1) || 0);
    if (
      !['redis:', 'rediss:'].includes(parsed.protocol) ||
      !Number.isSafeInteger(db) ||
      db < 0
    ) {
      throw new Error('Queue requires a valid redis:// or rediss:// URL');
    }

    return {
      host: parsed.hostname,
      port: Number(parsed.port || 6379),
      username: decodeURIComponent(parsed.username) || undefined,
      password: decodeURIComponent(parsed.password) || undefined,
      db,
      tls:
        parsed.protocol === 'rediss:' || parsed.hostname.includes('upstash.io')
          ? {}
          : undefined,
    };
  }
}
