import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  process.env.WORKER_ROLE ??= 'all';
  process.env.RUN_STARTUP_TASKS = 'false';
  const worker = await NestFactory.createApplicationContext(WorkerModule, {
    abortOnError: false,
  });
  worker.enableShutdownHooks();
}

bootstrap().catch((error: unknown) => {
  new Logger('QueueWorker').error(
    error instanceof Error ? error.message : 'Worker startup failed',
  );
  process.exit(1);
});
