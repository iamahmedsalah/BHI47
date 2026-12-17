import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { PERMISSIONS } from '@student-portal/shared';
import { QueueService } from '../../core/queues/queue.service';
import { AuthenticatedUser } from '../auth/types/authenticated-request';
import {
  NotificationSettings,
  NotificationAudit,
  StaffNotice,
} from './schemas/center.schema';
import { Notification } from './schemas/notification.schema';
import { EmailLog } from '../emails/schemas/email-log.schema';
import { Quiz } from '../quizzes/schemas/quiz.schema';
import { User } from '../users/schemas/user.schema';
import { AudienceService, courseRoster } from './audience.service';
import { AudienceDto, CenterSettingsDto, ComposeDto } from './dto/center.dto';
import { CourseRegistration } from '../registrations/schemas/course-registration.schema';
import { RegistrationTerm } from '../registrations/schemas/registration-term.schema';
import { renderNotificationAlertEmailTemplate } from '../emails/templates/email-template.builder';
import { getEmailPortalOrigin } from '../emails/templates/email-content';
import {
  buildPaginationOptions,
  createPaginatedResult,
} from '../../common/utils/pagination.util';

const oid = (id: string) => new Types.ObjectId(id);
export const mailAllowed = (s: CenterSettingsDto, quiz: boolean) =>
  s.enabled && (quiz ? s.quiz : s.manual);
export function quizOpen(
  q: Pick<Quiz, 'isPublished' | 'emailOnStart' | 'startsAt' | 'endsAt'>,
  now: Date,
) {
  return (
    q.isPublished &&
    q.emailOnStart &&
    (!q.startsAt || q.startsAt <= now) &&
    (!q.endsAt || q.endsAt > now)
  );
}
export function assertAudience(
  user: AuthenticatedUser,
  dto: AudienceDto,
  email = false,
) {
  if (user.role === 'admin') return;
  const needed = dto.targetType.startsWith('staff')
    ? PERMISSIONS.NOTIFICATIONS_STAFF_SEND
    : PERMISSIONS.NOTIFICATIONS_SEND;
  if (
    user.role !== 'staff' ||
    !user.permissions.includes(needed) ||
    (email && !user.permissions.includes(PERMISSIONS.NOTIFICATIONS_EMAIL_SEND))
  )
    throw new ForbiddenException();
}
@Injectable()
export class CenterService {
  constructor(
    readonly audience: AudienceService,
    @InjectModel(NotificationSettings.name)
    private settings: Model<NotificationSettings>,
    @InjectModel(NotificationAudit.name)
    private audits: Model<NotificationAudit>,
    @InjectModel(StaffNotice.name) private staff: Model<StaffNotice>,
    @InjectModel(Notification.name) private notices: Model<Notification>,
    @InjectModel(Quiz.name) private quizzes: Model<Quiz>,
    @InjectModel(User.name) private users: Model<User>,
    @InjectModel(RegistrationTerm.name) private terms: Model<RegistrationTerm>,
    @InjectModel(CourseRegistration.name)
    private registrations: Model<CourseRegistration>,
    @InjectModel(EmailLog.name) private emails: Model<EmailLog>,
    private queues: QueueService,
  ) {}
  mailStatus() {
    return this.queues.mailWorkerStatus();
  }
  async config() {
    const row = await this.settings.findOne({ key: 'global' }).lean();
    return {
      enabled: !!row?.enabled,
      manual: !!row?.manual,
      quiz: !!row?.quiz,
    };
  }
  async options() {
    const [settings, terms] = await Promise.all([
      this.config(),
      this.terms
        .find()
        .select('academicYear semester isCurrent')
        .sort({ isCurrent: -1, academicYear: -1 })
        .limit(60)
        .lean(),
    ]);
    return { ...settings, terms };
  }
  async audit(actor: string, action: string, details: Record<string, unknown>) {
    await this.audits.create({ actor: oid(actor), action, details });
  }
  async configure(dto: CenterSettingsDto, user: string) {
    if (dto.enabled) {
      const current = await this.config();
      const activating =
        !current.enabled ||
        (dto.quiz && !current.quiz) ||
        (dto.manual && !current.manual);
      if (activating && !(await this.mailStatus()).ready)
        throw new ServiceUnavailableException(
          'Notification email worker or provider is not ready',
        );
    }
    await this.settings.updateOne(
      { key: 'global' },
      { $set: { ...dto, updatedBy: oid(user) } },
      { upsert: true },
    );
    await this.audit(user, 'settings', { ...dto });
    return this.config();
  }
  async sendStaff(
    dto: ComposeDto,
    user: AuthenticatedUser,
    ids: Types.ObjectId[],
  ) {
    if (dto.email || dto.push || dto.portal === false)
      throw new BadRequestException('Staff notices are internal');
    const row = await this.staff.create({
      sender: oid(user._id),
      senderName: user.name,
      title: dto.title,
      body: dto.body,
      audience: dto.staffType || dto.targetType,
      recipients: ids,
    });
    await this.audit(user._id, 'staff.send', {
      id: row._id,
      audience: row.audience,
      total: ids.length,
    });
    return { _id: row._id };
  }
  async inbox(id: string, page: number, unreadOnly: boolean) {
    const who = oid(id),
      filter = { recipients: who },
      unread = { ...filter, readers: { $ne: who } };
    const where = unreadOnly ? unread : filter;
    const {
      skip,
      limit,
      page: current,
    } = buildPaginationOptions({ page, limit: 12 });
    const [items, total, count] = await Promise.all([
      this.staff.aggregate([
        { $match: where },
        { $sort: { createdAt: -1, _id: -1 } },
        { $skip: skip },
        { $limit: limit },
        {
          $project: {
            title: 1,
            body: 1,
            senderName: 1,
            createdAt: 1,
            isRead: { $in: [who, '$readers'] },
          },
        },
      ]),
      this.staff.countDocuments(where),
      this.staff.countDocuments(unread),
    ]);
    return {
      ...createPaginatedResult(items, total, current, limit),
      unread: count,
    };
  }
  async read(id: string, notice?: string) {
    const who = oid(id);
    const result = await this.staff.updateMany(
      { recipients: who, ...(notice ? { _id: oid(notice) } : {}) },
      { $addToSet: { readers: who } },
    );
    return { modifiedCount: result.modifiedCount };
  }
  async readers(id: string, page: number) {
    const {
      limit,
      skip,
      page: current,
    } = buildPaginationOptions({ page, limit: 20 });
    const [row] = await this.notices.aggregate<{
      total: number;
      items: { userId: Types.ObjectId; readAt: Date }[];
    }>([
      { $match: { _id: oid(id) } },
      {
        $project: {
          total: { $size: { $ifNull: ['$readBy', []] } },
          items: {
            $slice: [
              { $reverseArray: { $ifNull: ['$readBy', []] } },
              skip,
              limit,
            ],
          },
        },
      },
    ]);
    if (!row) throw new NotFoundException();
    const users = await this.users
      .find({ _id: { $in: row.items.map((r) => r.userId) } })
      .select('name nameAr studentCode')
      .lean();
    return createPaginatedResult(
      row.items.map((r) => ({
        ...r,
        user: users.find((u) => String(u._id) === String(r.userId)),
      })),
      row.total,
      current,
      limit,
    );
  }
  async stats(user: AuthenticatedUser) {
    const read =
      user.role === 'admin' ||
      user.permissions.includes(PERMISSIONS.NOTIFICATIONS_READ);
    const mail =
      user.role === 'admin' ||
      user.permissions.includes(PERMISSIONS.NOTIFICATIONS_EMAIL_READ);
    const [total, today, sent, failed] = await Promise.all([
      read ? this.notices.countDocuments() : null,
      read
        ? this.notices.countDocuments({
            $expr: {
              $gte: [
                '$createdAt',
                {
                  $dateTrunc: {
                    date: '$$NOW',
                    unit: 'day',
                    timezone: 'Africa/Cairo',
                  },
                },
              ],
            },
          })
        : null,
      mail
        ? this.emails.countDocuments({
            noticeSource: { $exists: true },
            status: 'sent',
          })
        : null,
      mail
        ? this.emails.countDocuments({
            noticeSource: { $exists: true },
            status: 'failed',
          })
        : null,
    ]);
    return { total, today, sent, failed };
  }
  async mailHistory(page: number) {
    const {
      limit,
      skip,
      page: current,
    } = buildPaginationOptions({ page, limit: 20 });
    const where = { noticeSource: { $exists: true } };
    const [items, total] = await Promise.all([
      this.emails
        .find(where)
        .select('subject status event createdAt sentAt')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.emails.countDocuments(where),
    ]);
    return createPaginatedResult(items, total, current, limit);
  }

  // The worker re-checks consent, address ownership and availability on every attempt.
  async mayDeliver(
    log: Pick<EmailLog, 'noticeSource' | 'noticeStudent' | 'event' | 'to'>,
  ) {
    const { noticeSource, noticeStudent } = log;
    if (!noticeSource || !noticeStudent) return false;
    const quiz = log.event === 'quiz_start';
    if (!mailAllowed(await this.config(), quiz)) return false;
    const address = (await this.audience.confirmed([noticeStudent])).get(
      String(noticeStudent),
    );
    if (
      !address ||
      address !== log.to[0] ||
      log.to.length !== 1 ||
      !(await this.users.exists({
        _id: noticeStudent,
        isActive: true,
        role: 'student',
      }))
    )
      return false;
    if (!quiz)
      return !!(await this.notices.exists({
        _id: noticeSource,
        channels: 'email',
        recipients: noticeStudent,
      }));
    const item = await this.quizzes
      .findById(noticeSource)
      .select(
        'courseId courseCode academicYear semester isPublished emailOnStart startsAt endsAt',
      )
      .lean();
    if (
      !item ||
      !quizOpen(item, new Date()) ||
      !item.academicYear ||
      !item.semester
    )
      return false;
    return !!(await this.registrations.exists({
      ...courseRoster(item.courseCode, {
        courseId: String(item.courseId),
        academicYear: item.academicYear,
        semester: item.semester,
      }),
      studentId: noticeStudent,
    }));
  }

  private async enqueue(
    ids: Types.ObjectId[],
    source: Types.ObjectId,
    actor: Types.ObjectId,
    title: string,
    body: string,
    language: string | undefined,
    quiz: boolean,
    expires?: Date,
    portal = true,
  ) {
    const lang = language === 'en' ? 'en' : 'ar';
    const origin = getEmailPortalOrigin(
      process.env.WEB_BASE_URL || process.env.CLIENT_URL,
    );
    const link =
      origin && portal
        ? origin +
          '/' +
          lang +
          '/dashboard/' +
          (quiz ? 'quizzes' : 'notifications')
        : undefined;
    const event = quiz ? 'quiz_start' : 'student_notification';
    const addresses = await this.audience.confirmed(ids);
    const html = renderNotificationAlertEmailTemplate({
      title,
      body,
      lang,
      portalActionUrl: link,
      portalActionLabel: quiz
        ? lang === 'ar'
          ? 'الانتقال إلى الاختبارات'
          : 'Open quizzes'
        : undefined,
    });
    const entries = [...addresses];
    for (let i = 0; i < entries.length; i += 200) {
      await this.emails.bulkWrite(
        entries.slice(i, i + 200).map(([student, address]) => {
          const eventKey = [event, source, student].join('-');
          return {
            updateOne: {
              filter: { eventKey },
              update: {
                $setOnInsert: {
                  eventKey,
                  noticeSource: source,
                  noticeStudent: oid(student),
                  requestedBy: actor,
                  event,
                  subject: title.replace(/[\r\n]+/g, ' '),
                  text: body + (link ? '\n' + link : ''),
                  html,
                  to: [address],
                  dispatchPending: true,
                  status: 'pending',
                  deliveryExpiresAt: expires,
                },
              },
              upsert: true,
            },
          };
        }),
        { ordered: false },
      );
    }
    return ids.length - addresses.size;
  }

  async dispatchDue() {
    const now = new Date();
    const settings = await this.config();
    await Promise.all([
      this.dispatchQuizzes(settings, now),
      this.dispatchManual(settings),
    ]);
  }

  private async dispatchQuizzes(settings: CenterSettingsDto, now: Date) {
    const due = await this.quizzes
      .find({
        isPublished: true,
        emailOnStart: true,
        emailHandledAt: null,
        $or: [{ startsAt: null }, { startsAt: { $lte: now } }],
      })
      .select(
        'title titleAr creatorId courseId academicYear semester startsAt endsAt durationMinutes isPublished emailOnStart notificationLanguage',
      )
      .sort({ startsAt: 1 })
      .limit(25)
      .lean();
    for (const item of due) {
      let excluded = 0;
      if (
        mailAllowed(settings, true) &&
        quizOpen(item, now) &&
        item.academicYear &&
        item.semester
      ) {
        const dto = {
          targetType: 'course' as const,
          courseId: String(item.courseId),
          academicYear: item.academicYear,
          semester: item.semester,
        };
        const { ids, label } = await this.audience.resolve(
          dto,
          item.notificationLanguage,
          true,
        );
        const ar = item.notificationLanguage !== 'en';
        const format = (d: Date) =>
          new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', {
            timeZone: 'Africa/Cairo',
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(d);
        const title =
          (ar ? 'بدأ الاختبار · ' : 'Quiz started · ') +
          (ar ? item.titleAr || item.title : item.title);
        const body = [
          label,
          (ar ? 'البداية بتوقيت القاهرة · ' : 'Starts (Cairo) · ') +
            format(item.startsAt || now),
          item.endsAt
            ? (ar ? 'الإغلاق · ' : 'Closes · ') + format(item.endsAt)
            : '',
          String(item.durationMinutes) + (ar ? ' دقيقة' : ' minutes'),
        ]
          .filter(Boolean)
          .join('\n');
        excluded = await this.enqueue(
          ids,
          item._id,
          item.creatorId,
          title,
          body,
          item.notificationLanguage,
          true,
          item.endsAt,
        );
      }
      await this.quizzes.updateOne(
        {
          _id: item._id,
          isPublished: true,
          emailOnStart: true,
          startsAt: item.startsAt ?? null,
          emailHandledAt: null,
        },
        { $set: { emailHandledAt: now, emailExcluded: excluded } },
      );
    }
  }

  private async dispatchManual(settings: CenterSettingsDto) {
    const manual = await this.notices
      .find({ emailPending: true })
      .select('+recipients')
      .limit(20)
      .lean();
    for (const item of manual) {
      const ids = item.recipients || [];
      const excluded = mailAllowed(settings, false)
        ? await this.enqueue(
            ids,
            item._id,
            item.sentBy,
            item.title,
            item.body,
            item.meta?.language,
            false,
            undefined,
            item.channels?.includes('portal'),
          )
        : ids.length;
      await this.notices.updateOne(
        { _id: item._id },
        { $set: { emailExcluded: excluded }, $unset: { emailPending: 1 } },
      );
    }
  }
}
