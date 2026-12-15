import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { LatencyWindow } from '../redis/redis-observation';
import { redisUrl } from '../redis/redis-config';
import { Subject } from 'rxjs';

export type RealtimeTopic =
  | 'presence'
  | `${'attendance' | 'quiz' | 'course-quizzes' | 'student-quiz' | 'control-sheet'}:${string}`;

@Injectable()
export class RealtimeBus implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeBus.name);
  private readonly origin = randomUUID();
  private readonly subject = new Subject<RealtimeTopic | 'resync'>();
  private readonly redisUrl?: string;
  private readonly channel: string;
  readonly latency = new LatencyWindow();
  private publisher?: Redis;
  private subscriber?: Redis;

  constructor(config: ConfigService) {
    this.redisUrl = redisUrl('realtime', config);
    this.channel = `student-portal:${config.get<string>('NODE_ENV', 'development')}:realtime:v1`;
  }

  listen() {
    if (this.redisUrl && !this.subscriber) {
      const subscriber = this.createClient(this.redisUrl, 'subscriber');
      this.subscriber = subscriber;
      subscriber.on('message', (channel, data) => {
        if (channel !== this.channel) return;
        try {
          const event = JSON.parse(data) as {
            origin?: string;
            topic?: RealtimeTopic | 'resync';
          };
          if (
            event.origin !== this.origin &&
            typeof event.topic === 'string' &&
            /^(resync|presence|(attendance|quiz|course-quizzes|student-quiz|control-sheet):[a-f\d]{24})$/.test(
              event.topic,
            )
          ) {
            this.subject.next(event.topic);
          }
        } catch {
          // A malformed message cannot affect an open stream.
        }
      });
      subscriber.on('ready', () => {
        void subscriber
          .subscribe(this.channel)
          .then(() => {
            this.subject.next('resync');
          })
          .catch(() => undefined);
      });
    }
    return this.subject.asObservable();
  }

  publish(topic: RealtimeTopic) {
    this.subject.next(topic);
    if (!this.redisUrl) return;
    if (!this.publisher) {
      this.publisher = this.createClient(this.redisUrl, 'publisher');
      this.publisher.on('ready', () => this.publishToRedis('resync'));
    }
    if (this.publisher.status === 'ready') this.publishToRedis(topic);
  }

  onModuleDestroy() {
    this.publisher?.disconnect();
    this.subscriber?.disconnect();
    this.subject.complete();
  }

  private publishToRedis(topic: RealtimeTopic | 'resync') {
    const start = performance.now();
    void this.publisher
      ?.publish(this.channel, JSON.stringify({ origin: this.origin, topic }))
      .then(() => this.latency.observe(start))
      .catch(() => undefined);
  }

  snapshot() {
    return {
      publisher: this.publisher?.status ?? 'idle',
      subscriber: this.subscriber?.status ?? 'idle',
    };
  }

  private createClient(url: string, role: string) {
    const client = new Redis(url, {
      connectionName: 'portal-realtime-' + role,
      connectTimeout: 5_000,
      commandTimeout: 2_000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: (attempts) => Math.min(attempts * 500, 5_000),
    });
    client.on('error', () =>
      this.logger.debug('Realtime Redis connection unavailable'),
    );
    return client;
  }
}
