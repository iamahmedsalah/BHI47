import { QueueService, QueueUnavailableError } from './queue.service';

describe('BullMQ producer', () => {
  const environment = process.env;

  beforeEach(() => {
    process.env = {
      ...environment,
      NODE_ENV: 'production',
      REDIS_URL: 'redis://127.0.0.1:6379',
      QUEUE_WORKERS_ENABLED: 'false',
    };
  });

  afterEach(() => {
    process.env = environment;
    jest.useRealTimers();
  });

  it('only accepts recent healthy email worker signals with a sender', async () => {
    const queues = new QueueService();
    const client = { get: jest.fn(), set: jest.fn() };
    jest.spyOn(queues as never, 'getQueue').mockReturnValue({
      getBackend: () => ({ client }),
    } as never);
    const signal = {
      provider: 'resend' as const,
      from: 'notify@campus.edu',
      healthy: true,
      timestamp: Date.now(),
    };
    await queues.publishMailWorker({ ...signal });
    expect(client.set).toHaveBeenCalledWith(
      expect.any(String),
      JSON.stringify(signal),
      { PX: 60_000 },
    );
    for (const [patch, state] of [
      [{}, 'configured'],
      [{ from: null }, 'unconfigured'],
      [{ healthy: false }, 'unhealthy'],
      [{ timestamp: Date.now() - 65_000 }, 'offline'],
    ] as const) {
      client.get.mockResolvedValueOnce(JSON.stringify({ ...signal, ...patch }));
      await expect(queues.mailWorkerStatus()).resolves.toMatchObject({
        state,
        ready: state === 'configured',
      });
    }
    client.get.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(queues.mailWorkerStatus()).resolves.toMatchObject({
      state: 'redis_unavailable',
      ready: false,
    });
  });

  it('enqueues through BullMQ with API-side workers disabled', async () => {
    const queues = new QueueService();
    const add = jest.fn().mockResolvedValue({ id: 'email-1' });
    jest.spyOn(queues as never, 'getQueue').mockReturnValue({ add } as never);

    await expect(
      queues.add('emails', 'send-email', { emailLogId: '1' }, undefined, {
        jobId: 'email-1',
      }),
    ).resolves.toEqual({ queued: true, jobId: 'email-1' });
    expect(add).toHaveBeenCalledWith(
      'send-email',
      { emailLogId: '1' },
      expect.objectContaining({ jobId: 'email-1', attempts: 3 }),
    );
    expect(queues.eventCounts()).toEqual({ 'emails.queued': 1 });
  });

  it('reports rejected and ambiguous enqueue without running the fallback', async () => {
    const fallback = jest.fn();
    const queues = new QueueService();
    jest.spyOn(queues as never, 'getQueue').mockReturnValue({
      add: jest.fn().mockRejectedValue(new Error('connection closed')),
    } as never);
    await expect(
      queues.add('emails', 'send-email', {}, fallback),
    ).rejects.toMatchObject({ outcome: 'unconfirmed' });
    delete process.env.REDIS_URL;
    delete process.env.BULLMQ_REDIS_URL;
    delete process.env.UPSTASH_REDIS_URL;
    delete process.env.QUEUE_REQUIRED;
    await expect(
      new QueueService().add('emails', 'send-email', {}, fallback),
    ).rejects.toMatchObject({ outcome: 'unavailable' });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('bounds an ambiguous Redis write and preserves the error type', async () => {
    jest.useFakeTimers();
    const queues = new QueueService();
    jest.spyOn(queues as never, 'getQueue').mockReturnValue({
      add: jest.fn(() => new Promise(() => {})),
    } as never);
    const pending = queues.add('notifications', 'send-fcm', {});
    const rejection = expect(pending).rejects.toBeInstanceOf(
      QueueUnavailableError,
    );
    await jest.advanceTimersByTimeAsync(2500);
    await rejection;
  });
});
