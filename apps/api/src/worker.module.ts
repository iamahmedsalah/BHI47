import { Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QueueModule } from './core/queues/queue.module';
import { QueueService } from './core/queues/queue.service';
import { MetricsModule } from './core/metrics/metrics.module';
import { DatabaseModule } from './database/database.module';
import { RAG_INGESTION_QUEUE } from './modules/ai/services/rag-ingestion.service';
import { GradesModule } from './modules/grades/grades.module';
import { GradesService } from './modules/grades/grades.service';
import { ControlModule } from './modules/control/control.module';
import { ControlCourseworkService } from './modules/control/services/control-coursework.service';
import { EmailsModule } from './modules/emails/emails.module';
import { EmailsService } from './modules/emails/emails.service';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { CenterService } from './modules/notifications/center.service';
import { NotificationsService } from './modules/notifications/notifications.service';
import { QuizzesModule } from './modules/quizzes/quizzes.module';
import { RealtimeBusModule } from './core/realtime/realtime-bus.module';
import { QuizzesService } from './modules/quizzes/quizzes.service';

const healthPath = () => join(tmpdir(), 'student-portal-worker-health.json');

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
      ignoreEnvFile: process.env.NODE_ENV === 'test',
    }),
    MetricsModule,
    DatabaseModule,
    QueueModule,
    EmailsModule,
    NotificationsModule,
    QuizzesModule,
    RealtimeBusModule,
    GradesModule,
    ControlModule,
  ],
})
export class WorkerModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerModule.name);
  private readonly role = process.env.WORKER_ROLE ?? 'all';
  private timer?: ReturnType<typeof setInterval>;
  private tick?: Promise<void>;
  private notificationTick?: Promise<void>;
  private scheduleHealthy = false;
  private controlTick?: Promise<void>;
  private courseworkTick?: Promise<void>;
  private quizTick?: Promise<void>;
  private quizImageTick?: Promise<void>;
  private quizArchiveTick?: Promise<void>;
  private nextImageCleanup = 0;
  private reconciliation = { control: 'pending', quizzes: 'pending' };

  constructor(
    private readonly queues: QueueService,
    private readonly emails: EmailsService,
    private readonly notifications: NotificationsService,
    private readonly center: CenterService,
    private readonly quizzes: QuizzesService,
    private readonly grades: GradesService,
    private readonly coursework: ControlCourseworkService,
  ) {}

  onModuleInit() {
    if (!['all', 'general', 'quiz'].includes(this.role))
      throw new Error('Invalid WORKER_ROLE');
    if (this.role !== 'general') this.quizzes.registerQueueWorker();
    if (this.role !== 'quiz') {
      this.emails.registerQueueWorker((log) => this.center.mayDeliver(log));
      this.notifications.registerQueueWorker();
      this.queues.registerWorker(
        RAG_INGESTION_QUEUE,
        join(__dirname, 'rag-queue-processor.js'),
      );
    }

    const poll = () => {
      if (this.role !== 'general') {
        this.quizTick ??= this.runMaintenance('quizzes', () =>
          this.quizzes.recoverQuizSubmissions(),
        ).finally(() => {
          this.quizTick = undefined;
        });
      }
      if (this.role === 'quiz') {
        this.tick ??= this.reconcile().finally(() => {
          this.tick = undefined;
        });
        return;
      }
      this.notificationTick ??= this.center
        .dispatchDue()
        .then(() => {
          this.scheduleHealthy = true;
        })
        .catch(() => {
          this.scheduleHealthy = false;
          this.logger.warn('Notification email scheduling failed, will retry');
        })
        .finally(() => {
          this.notificationTick = undefined;
        });
      if (!this.quizImageTick && Date.now() >= this.nextImageCleanup) {
        this.nextImageCleanup = Date.now() + 3_600_000;
        this.quizImageTick = this.quizzes
          .cleanupUnattachedImages()
          .catch(() => this.logger.warn('Quiz image cleanup failed'))
          .finally(() => {
            this.quizImageTick = undefined;
          });
        this.quizArchiveTick ??= this.quizzes
          .purgeArchivedQuestions()
          .catch(() => this.logger.warn('Question bank archive cleanup failed'))
          .finally(() => {
            this.quizArchiveTick = undefined;
          });
      }
      this.controlTick ??= this.runMaintenance('control', () =>
        this.grades.processControlReleases(),
      ).finally(() => {
        this.controlTick = undefined;
      });
      this.courseworkTick ??= this.coursework
        .processQueued()
        .catch(() => this.logger.warn('Coursework worker tick failed'))
        .finally(() => {
          this.courseworkTick = undefined;
        });
      this.tick ??= this.reconcile().finally(() => {
        this.tick = undefined;
      });
    };
    this.timer = setInterval(poll, 15_000);
    poll();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await Promise.all([
      this.tick,
      this.controlTick,
      this.notificationTick,
      this.courseworkTick,
      this.quizTick,
      this.quizImageTick,
      this.quizArchiveTick,
    ]);
    await this.queues.stopWorkers();
    await rm(healthPath(), { force: true });
  }

  private async runMaintenance(
    name: keyof typeof this.reconciliation,
    work: () => Promise<unknown>,
  ) {
    try {
      await work();
      this.reconciliation[name] = 'fulfilled';
    } catch {
      this.reconciliation[name] = 'rejected';
      this.logger.warn(`Worker reconciliation failed: ${name}`);
    }
  }

  private async reconcile() {
    try {
      const [emails, notifications, queues] = await Promise.allSettled([
        this.role === 'quiz' ? null : this.emails.dispatchPendingDeliveries(),
        this.role === 'quiz'
          ? null
          : this.notifications.dispatchPendingDeliveries(),
        this.queues.workerSnapshot(),
      ]);
      const status = {
        role: this.role,
        pid: process.pid,
        timestamp: Date.now(),
        healthy:
          queues.status === 'fulfilled' &&
          queues.value.every((queue) => queue.ready) &&
          emails.status === 'fulfilled' &&
          notifications.status === 'fulfilled',
        queues: queues.status === 'fulfilled' ? queues.value : [],
        pendingScanned: {
          emails: emails.status === 'fulfilled' ? emails.value : null,
          notifications:
            notifications.status === 'fulfilled' ? notifications.value : null,
        },
        reconciliation: this.reconciliation,
        events: this.queues.eventCounts(),
      };
      const path = healthPath();
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(status), { mode: 0o600 });
      await rename(temporary, path);
      if (this.role !== 'quiz') {
        await this.queues
          .publishMailWorker({
            ...this.emails.notificationIdentity(),
            healthy:
              this.scheduleHealthy &&
              emails.status === 'fulfilled' &&
              queues.status === 'fulfilled' &&
              queues.value.some((q) => q.name === 'emails' && q.ready),
            timestamp: status.timestamp,
          })
          .catch(() =>
            this.logger.warn('Notification mail heartbeat unavailable'),
          );
      }
      await this.queues
        .heartbeat(this.role, status.healthy, status.timestamp)
        .catch(() => this.logger.warn('Redis heartbeat unavailable'));
      this.logger.log(status);
    } catch {
      this.logger.warn('Worker health snapshot failed');
    }
  }
}
