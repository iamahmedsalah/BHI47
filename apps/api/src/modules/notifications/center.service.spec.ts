import { Types } from 'mongoose';
import { PERMISSIONS } from '@student-portal/shared';
import {
  CenterService,
  assertAudience,
  mailAllowed,
  quizOpen,
} from './center.service';
import { courseRoster, trustedAddress } from './audience.service';
import type { AuthenticatedUser } from '../auth/types/authenticated-request';

describe('Notification center', () => {
  it('requires a ready mail worker for activation but always allows shutdown', async () => {
    const updateOne = jest.fn();
    const service = Object.create(CenterService.prototype) as CenterService;
    Object.assign(service, {
      config: jest
        .fn()
        .mockResolvedValue({ enabled: false, quiz: false, manual: false }),
      mailStatus: jest.fn().mockResolvedValue({ ready: false }),
      settings: { updateOne },
      audit: jest.fn(),
    });
    const actor = String(new Types.ObjectId());
    const dto = { enabled: true, quiz: true, manual: false };
    await expect(service.configure(dto, actor)).rejects.toThrow('not ready');
    expect(updateOne).not.toHaveBeenCalled();
    await service.configure({ ...dto, enabled: false }, actor);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });
  const term = {
    courseId: 'abc',
    academicYear: '2026-2027',
    semester: 'second',
  };
  const now = new Date('2026-12-17T09:00:00Z');
  const quiz = {
    isPublished: true,
    emailOnStart: true,
    startsAt: now,
    endsAt: new Date(+now + 1000),
  };
  const confirmed = {
    status: 'active' as const,
    academicEmail: 'student@example.test',
    confirmedAddress: 'student@example.test',
    confirmedAt: now,
    confirmedSource: 'import',
  };
  it('matches approved registrations for the exact course and term only', () => {
    expect(courseRoster('CS1', term)).toMatchObject({
      academicYear: term.academicYear,
      semester: 'second',
      status: 'approved',
      courses: { $in: expect.arrayContaining(['CS1', 'cs1', 'abc']) },
    });
    expect(() => courseRoster('CS1', { courseId: 'abc' })).toThrow();
  });
  it('never trusts a generated, changed, missing or inactive mailbox', () => {
    expect(trustedAddress(confirmed)).toBe(confirmed.academicEmail);
    expect(trustedAddress({ ...confirmed, confirmedSource: 'admin' })).toBe(
      confirmed.academicEmail,
    );
    for (const row of [
      undefined,
      { ...confirmed, status: 'inactive' as const },
      { ...confirmed, confirmedAt: undefined },
      { ...confirmed, academicEmail: 'other@example.test' },
      { ...confirmed, confirmedSource: 'auto' },
    ])
      expect(trustedAddress(row)).toBeUndefined();
  });
  it('keeps internal, student and email grants separate', () => {
    const user = {
      role: 'staff',
      permissions: [PERMISSIONS.NOTIFICATIONS_SEND],
    } as AuthenticatedUser;
    expect(() => assertAudience(user, { targetType: 'all' })).not.toThrow();
    expect(() => assertAudience(user, { targetType: 'staffAll' })).toThrow();
    expect(() => assertAudience(user, { targetType: 'all' }, true)).toThrow();
    user.permissions.push(PERMISSIONS.NOTIFICATIONS_EMAIL_SEND);
    expect(() =>
      assertAudience(user, { targetType: 'course' }, true),
    ).not.toThrow();
  });
  it('requires both switches, publication and an open window', () => {
    const switches = { enabled: true, manual: false, quiz: true };
    expect(mailAllowed(switches, true)).toBe(true);
    expect(mailAllowed(switches, false)).toBe(false);
    expect(mailAllowed({ ...switches, enabled: false }, true)).toBe(false);
    expect(quizOpen(quiz, now)).toBe(true);
    expect(quizOpen({ ...quiz, startsAt: new Date(+now + 1) }, now)).toBe(
      false,
    );
    expect(quizOpen({ ...quiz, isPublished: false }, now)).toBe(false);
    expect(quizOpen({ ...quiz, emailOnStart: false }, now)).toBe(false);
    expect(quizOpen(quiz, quiz.endsAt)).toBe(false);
  });
  it('checks the live roster, enabled switches and address again before a delayed retry', async () => {
    const student = new Types.ObjectId();
    const id = new Types.ObjectId();
    const service = Object.create(CenterService.prototype) as CenterService;
    const exists = jest.fn().mockResolvedValue(true);
    const settings = { enabled: true, quiz: true, manual: true };
    const item = {
      ...term,
      courseCode: 'CS1',
      isPublished: true,
      emailOnStart: true,
    };
    Object.assign(service, {
      config: jest.fn().mockResolvedValue(settings),
      users: { exists: jest.fn().mockResolvedValue(true) },
      audience: {
        confirmed: jest
          .fn()
          .mockResolvedValue(
            new Map([[String(student), confirmed.academicEmail]]),
          ),
      },
      registrations: { exists },
      quizzes: {
        findById: () => ({
          select: () => ({ lean: jest.fn().mockResolvedValue(item) }),
        }),
      },
    });
    const log = {
      event: 'quiz_start',
      noticeSource: id,
      noticeStudent: student,
      to: [confirmed.academicEmail],
    };
    expect(await service.mayDeliver(log)).toBe(true);
    expect(exists).toHaveBeenCalledWith(
      expect.objectContaining({
        studentId: student,
        status: 'approved',
        semester: 'second',
        academicYear: term.academicYear,
      }),
    );
    exists.mockResolvedValueOnce(false);
    expect(await service.mayDeliver(log)).toBe(false);
    expect(
      await service.mayDeliver({ ...log, to: ['changed@example.test'] }),
    ).toBe(false);
    item.isPublished = false;
    expect(await service.mayDeliver(log)).toBe(false);
    item.isPublished = true;
    settings.enabled = false;
    expect(await service.mayDeliver(log)).toBe(false);
  });
  it('queues one private email per confirmed recipient with stable retry keys', async () => {
    const ids = [
      new Types.ObjectId(),
      new Types.ObjectId(),
      new Types.ObjectId(),
    ];
    const service = Object.create(CenterService.prototype) as CenterService;
    const bulkWrite = jest.fn();
    Object.assign(service, {
      emails: { bulkWrite },
      audience: {
        confirmed: jest.fn().mockResolvedValue(
          new Map([
            [String(ids[0]), 'a@example.test'],
            [String(ids[1]), 'b@example.test'],
          ]),
        ),
      },
    });
    const source = new Types.ObjectId();
    for (let i = 0; i < 2; i++)
      expect(
        await service['enqueue'](
          ids,
          source,
          source,
          'Title',
          '<script>evil()</script>',
          'en',
          true,
          quiz.endsAt,
        ),
      ).toBe(1);
    const ops = bulkWrite.mock.calls[0][0];
    expect(ops).toHaveLength(2);
    expect(ops[0].updateOne.filter).toEqual(
      bulkWrite.mock.calls[1][0][0].updateOne.filter,
    );
    expect(ops[0].updateOne.filter).not.toEqual(ops[1].updateOne.filter);
    expect(ops[0].updateOne.update.$setOnInsert.to).toEqual(['a@example.test']);
    expect(ops[0].updateOne.update.$setOnInsert.html).not.toContain('<script>');
    expect(ops[0].updateOne.upsert).toBe(true);
  });
});
