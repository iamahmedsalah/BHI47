import { Types } from 'mongoose';
import type { Job } from 'bullmq';
import { QueueUnavailableError } from '../../core/queues/queue.service';
import { EmailsService } from './emails.service';
import { notificationRoute } from './notification-mail';

describe('Durable email dispatch', () => {
  function setup() {
    type Payload = { emailLogId: string; version: 1 };
    const log = {
      _id: new Types.ObjectId(),
      status: 'pending',
      to: ['student@example.edu'],
      subject: 'Result',
      text: 'Check the portal.',
    };
    const saved = { ...log, dispatchPending: false };
    const save = jest.fn().mockResolvedValue(undefined);
    const model = Object.assign(
      jest.fn(function (this: object, fields: object) {
        Object.assign(this, log, fields, { save });
      }),
      {
        findById: jest.fn().mockReturnValue({
          orFail: () => Promise.resolve(saved),
          select: () => ({ lean: () => Promise.resolve(saved) }),
        }),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
        findByIdAndUpdate: jest.fn(
          (_id, { $set }: { $set: { status: string } }) => {
            saved.status = $set.status;
            return Promise.resolve(saved);
          },
        ),
      },
    );
    const processors: Array<
      (job: Pick<Job<Payload>, 'data'>) => Promise<unknown>
    > = [];
    const add = jest
      .fn()
      .mockRejectedValue(new QueueUnavailableError('unconfirmed'));
    const queues = {
      add,
      registerWorker: jest.fn((_name, processor: (typeof processors)[number]) =>
        processors.push(processor),
      ),
    };
    const service = new EmailsService(model as never, queues as never);
    const send = jest.fn().mockResolvedValue({ data: { id: 'provider-123' } });
    Object.defineProperty(service, 'resend', { value: { emails: { send } } });
    Object.defineProperty(service, 'smtpUser', { value: undefined });
    Object.defineProperty(service, 'smtpPass', { value: undefined });
    return { service, log, saved, save, model, add, queues, processors, send };
  }

  it('never borrows OTP credentials or a placeholder sender for student mail', () => {
    const env = {
      SMTP_USER: 'legacy',
      SMTP_PASS: 'legacy',
      RESEND_API_KEY: 'legacy',
      NOTIFICATION_EMAIL_PROVIDER: 'resend',
      NOTIFICATION_EMAIL_FROM: 'notify@campus.edu',
    };
    expect(notificationRoute(env)).toBeNull();
    expect(
      notificationRoute({
        ...env,
        NOTIFICATION_RESEND_API_KEY: 'key',
        NOTIFICATION_EMAIL_FROM: 'your-gmail@gmail.com',
      }),
    ).toBeNull();
    expect(
      notificationRoute({
        ...env,
        NOTIFICATION_EMAIL_PROVIDER: 'smtp',
        NOTIFICATION_SMTP_USER: 'user',
        NOTIFICATION_SMTP_PASS: 'pass',
        NOTIFICATION_SMTP_HOST: 'smtp.campus.edu',
      }),
    ).toMatchObject({ provider: 'smtp', smtp: { port: 465, user: 'user' } });
  });

  it('fails closed when a queued notice has no configured route', async () => {
    const { service, saved, processors, send, model } = setup();
    Object.assign(saved, { noticeSource: new Types.ObjectId() });
    Object.defineProperty(service, 'noticeRoute', { value: null });
    service.registerQueueWorker(() => Promise.resolve(true));
    await expect(
      processors[0]({ data: { emailLogId: String(saved._id), version: 1 } }),
    ).rejects.toThrow('not configured');
    expect(send).not.toHaveBeenCalled();
    expect(model.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'failed' }),
      }),
    );
  });

  it('uses only the dedicated identity, logs it and publishes no credentials', async () => {
    const { service, saved, processors, send, model } = setup();
    const noticeSend = jest
      .fn()
      .mockResolvedValue({ data: { id: 'notice-id' } });
    Object.assign(saved, {
      noticeSource: new Types.ObjectId(),
      from: 'old@campus.edu',
    });
    const route = notificationRoute({
      NOTIFICATION_EMAIL_PROVIDER: 'resend',
      NOTIFICATION_RESEND_API_KEY: 'private-key',
      NOTIFICATION_EMAIL_FROM: 'notify@campus.edu',
      NOTIFICATION_EMAIL_NAME: 'Campus',
    });
    Object.defineProperty(service, 'noticeRoute', { value: route });
    Object.defineProperty(service, 'noticeResend', {
      value: { emails: { send: noticeSend } },
    });
    const identity = {
      provider: 'resend',
      from: '"Campus" <notify@campus.edu>',
    };
    expect(service.notificationIdentity()).toEqual(identity);
    service.registerQueueWorker(() => Promise.resolve(true));
    await processors[0]({
      data: { emailLogId: String(saved._id), version: 1 },
    });
    expect(send).not.toHaveBeenCalled();
    expect(noticeSend).toHaveBeenCalledWith(
      expect.objectContaining({ from: identity.from, to: saved.to }),
      expect.anything(),
    );
    expect(model.findByIdAndUpdate).toHaveBeenCalledWith(
      String(saved._id),
      expect.objectContaining({ $set: expect.objectContaining(identity) }),
    );
  });

  it('persists an intent before an unconfirmed enqueue and returns pending', async () => {
    const { service, log, save, model, add, queues, send } = setup();
    const response = await service.send(log);
    expect(model).toHaveBeenCalledWith(
      expect.objectContaining({ dispatchPending: true }),
    );
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(
      add.mock.invocationCallOrder[0],
    );
    expect(response.status).toBe('pending');
    expect(send).not.toHaveBeenCalled();
    expect(queues.registerWorker).not.toHaveBeenCalled();
  });

  it('uses durable completion to skip a redelivered job after BullMQ cleanup', async () => {
    const { service, log, processors, send } = setup();
    service.registerQueueWorker();
    const emailLogId = String(log._id);
    const job = { data: { emailLogId, version: 1 as const } };
    await processors[0](job);
    await processors[0](job);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.anything(), {
      idempotencyKey: `email-${emailLogId}`,
    });
  });
});
