import { Logger } from '@nestjs/common';
import { LatencyWindow } from '../redis/redis-observation';
import { CACHE_PREFIX, processName } from '../redis/redis-config';
import type { ICacheStore } from './cache.types';

export class RedisCacheStore implements ICacheStore {
  private readonly logger = new Logger(RedisCacheStore.name);
  private client: any = null;
  readonly latency = new LatencyWindow();
  private isReady = false;
  private commandCount = 0;
  private lastError: string | null = null;

  constructor(private readonly redisUrl: string) {
    void this.initClient();
  }

  private async initClient(): Promise<void> {
    try {
      const { default: IORedis } = await import('ioredis');

      const parsedUrl = new URL(this.redisUrl);
      const isTls = parsedUrl.protocol === 'rediss:';
      this.client = new (IORedis as any)(this.redisUrl, {
        connectionName: processName() + '-cache',
        family: 4, // Force IPv4 to prevent AWS Lambda / Vercel IPv6 DNS timeouts
        connectTimeout: 5000,
        commandTimeout: 2000,
        keepAlive: 10000,
        maxRetriesPerRequest: 1,
        lazyConnect: false,
        enableOfflineQueue: false,
        retryStrategy: (times: number) => {
          // On serverless containers (Vercel), Upstash closes idle sockets during freeze.
          // Reconnect with capped backoff so the warm container can re-establish connection.
          return Math.min(times * 200, 2000);
        },
        tls: isTls
          ? {
              rejectUnauthorized: true,
              servername: parsedUrl?.hostname || undefined,
            }
          : undefined,
      });

      this.client.on('connect', () => {
        this.logger.log('[RedisCacheStore] Connected to Redis TCP socket');
      });

      this.client.on('ready', () => {
        this.isReady = true;
        this.lastError = null;
        this.logger.log(
          '[RedisCacheStore] Connected to Redis successfully (ready)',
        );
      });

      this.client.on('error', (err: any) => {
        this.isReady = false;
        this.lastError = err?.message || 'Redis connection error';
        this.logger.warn(`[RedisCacheStore] Redis error: ${err.message}`);
      });

      this.client.on('close', () => {
        this.isReady = false;
      });

      this.client.on('reconnecting', () => {
        this.isReady = false;
      });
    } catch (err: any) {
      this.isReady = false;
      this.lastError = err?.message || 'Failed to initialize ioredis';
      this.logger.error(
        `[RedisCacheStore] Failed to initialize ioredis: ${err.message}`,
      );
    }
  }

  isConnected(): boolean {
    return (
      this.isReady && Boolean(this.client) && this.client.status === 'ready'
    );
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getCommandCount(): number {
    return this.commandCount;
  }

  async get<T>(key: string): Promise<T | null> {
    if (!this.isConnected()) return null;
    this.commandCount++;

    try {
      const start = performance.now();
      const data = await this.client.get(CACHE_PREFIX + key);
      this.latency.observe(start);
      if (!data) return null;
      return JSON.parse(data) as T;
    } catch (err: any) {
      this.logger.warn(
        `[RedisCacheStore] Get failed for ${key}: ${err.message}`,
      );
      return null;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds = 60): Promise<void> {
    if (!this.isConnected()) return;
    this.commandCount++;

    try {
      const serialized = JSON.stringify(value);
      const start = performance.now();
      if (ttlSeconds > 0) {
        await this.client.set(CACHE_PREFIX + key, serialized, 'EX', ttlSeconds);
      } else {
        await this.client.set(CACHE_PREFIX + key, serialized);
      }
      this.latency.observe(start);
    } catch (err: any) {
      this.logger.warn(
        `[RedisCacheStore] Set failed for ${key}: ${err.message}`,
      );
    }
  }

  async del(key: string): Promise<void> {
    if (!this.isConnected()) return;
    this.commandCount++;

    try {
      await this.client.del(CACHE_PREFIX + key);
    } catch (err: any) {
      this.logger.warn(
        `[RedisCacheStore] Del failed for ${key}: ${err.message}`,
      );
    }
  }

  async delPattern(pattern: string): Promise<void> {
    if (!this.isConnected()) return;

    try {
      let cursor = '0';
      do {
        this.commandCount++;
        const [nextCursor, keys] = await this.client.scan(
          cursor,
          'MATCH',
          CACHE_PREFIX + pattern,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        for (let i = 0; i < keys.length; i += 100) {
          this.commandCount++;
          await this.client.unlink(...keys.slice(i, i + 100));
        }
      } while (cursor !== '0');
    } catch (err: any) {
      this.logger.warn(
        `[RedisCacheStore] DelPattern failed for ${pattern}: ${err.message}`,
      );
    }
  }

  async clear(): Promise<void> {
    await this.delPattern('*');
  }

  async disconnect(): Promise<void> {
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        this.client.disconnect();
      }
      this.isReady = false;
      this.client = null;
    }
  }
}
