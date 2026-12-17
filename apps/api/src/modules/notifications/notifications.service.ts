import { CenterService, assertAudience, mailAllowed } from './center.service';
import { ComposeDto } from './dto/center.dto';
import { AuthenticatedUser } from '../auth/types/authenticated-request';
import type { NotificationHistoryDto } from './dto/notification.dto';
import { normalizeSearchTerm } from '../../common/utils/search.util';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import {
  Notification,
  NotificationDocument,
} from './schemas/notification.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import {
  StudentProfile,
  StudentProfileDocument,
} from '../students/schemas/student-profile.schema';
import {
  SendNotificationDto,
  RegisterFcmTokenDto,
  QueryNotificationDto,
} from './dto/notification.dto';
import {
  buildPaginationOptions,
  createPaginatedResult,
} from '../../common/utils/pagination.util';
import {
  QueueService,
  QueueUnavailableError,
} from '../../core/queues/queue.service';
import { getRequestQueryContext } from '../../core/metrics/request-query-context';

interface PushNotificationJob {
  notificationId: string;
  title: string;
  body: string;
  tokens: string[];
}

type QueuedPush = { notificationId: string; version: 1 } | PushNotificationJob;

@Injectable()
export class NotificationsService {
  private isFirebaseInitialized = false;

  get isInitialized(): boolean {
    return this.isFirebaseInitialized;
  }

  getFirebaseStatus(): { ready: boolean; message: string } {
    if (this.isFirebaseInitialized && getApps().length > 0) {
      return {
        ready: true,
        message: `Active (Project: ${process.env.FIREBASE_PROJECT_ID || 'fcm-bhi'})`,
      };
    }

    const hasConfig = Boolean(
      process.env.FIREBASE_PROJECT_ID &&
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PRIVATE_KEY,
    );

    if (!hasConfig) {
      return {
        ready: false,
        message: 'Credentials missing in .env (Push fallback to DB)',
      };
    }

    return {
      ready: false,
      message: 'Failed to initialize (Push fallback to DB)',
    };
  }

  constructor(
    @InjectModel(Notification.name)
    private notificationModel: Model<NotificationDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(StudentProfile.name)
    private studentProfileModel: Model<StudentProfileDocument>,
    private queueService: QueueService,
    readonly center: CenterService,
  ) {
    this.initializeFirebase();
  }

  registerQueueWorker() {
    this.queueService.registerWorker<QueuedPush>('notifications', (job) =>
      this.processDelivery(job.data),
    );
  }

  private initializeFirebase() {
    try {
      const projectId = process.env.FIREBASE_PROJECT_ID;
      const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
      const privateKey = process.env.FIREBASE_PRIVATE_KEY;

      if (projectId && clientEmail && privateKey) {
        if (!getApps().length) {
          initializeApp({
            credential: cert({
              projectId,
              clientEmail,
              privateKey: privateKey.includes('\\n')
                ? privateKey.split('\\n').join('\n')
                : privateKey,
            }),
          });
        }
        this.isFirebaseInitialized = true;
        console.log('Firebase Admin SDK initialized successfully.');
      } else {
        console.log(
          'Firebase credentials not set in .env. Notifications will be stored in DB but push delivery will be simulated.',
        );
      }
    } catch (err) {
      console.error('Failed to initialize Firebase Admin SDK:', err);
    }
  }

  async registerToken(
    userId: string,
    dto: RegisterFcmTokenDto,
  ): Promise<{ message: string }> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const exists = user.fcmTokens.find((t) => t.token === dto.token);
    if (exists) {
      exists.lastUsedAt = new Date();
      exists.platform = dto.platform;
    } else {
      user.fcmTokens.push({
        token: dto.token,
        platform: dto.platform,
        lastUsedAt: new Date(),
      });
    }

    await user.save();
    return { message: 'Device token registered successfully' };
  }

  async getStudentFeed(userId: string, query: QueryNotificationDto = {}) {
    const { page, limit, skip } = buildPaginationOptions(query);
    const filter = await this.buildStudentNotificationFilter(userId);

    // Always exclude notifications hidden by the user
    filter.$and = [
      ...(filter.$and || []),
      { 'hiddenBy.userId': { $ne: new Types.ObjectId(userId) } },
    ];

    if (query.unreadOnly) {
      filter.$and.push({
        'readBy.userId': { $ne: new Types.ObjectId(userId) },
      });
    }

    const userObjectId = new Types.ObjectId(userId);

    const [items, total] = await Promise.all([
      this.notificationModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .select({
          title: 1,
          body: 1,
          targetType: 1,
          targetLevel: 1,
          deliveryStatus: 1,
          createdAt: 1,
          meta: 1,
          // High scale projection: only fetch current student's read entry, not entire cohort
          readBy: { $elemMatch: { userId: userObjectId } },
        })
        .lean(),
      this.notificationModel.countDocuments(filter),
    ]);

    const formatted = items.map((item) => this.withReadState(item, userId));
    return createPaginatedResult(formatted, total, page, limit);
  }

  async markAsRead(userId: string, notificationId: string) {
    await this.ensureStudentCanAccessNotification(userId, notificationId);

    const userObjectId = new Types.ObjectId(userId);

    // Atomic update to prevent multi-roundtrip lock contention on concurrent reads
    const updated = await this.notificationModel
      .findOneAndUpdate(
        {
          _id: notificationId,
          'readBy.userId': { $ne: userObjectId },
        },
        {
          $push: {
            readBy: {
              userId: userObjectId,
              readAt: new Date(),
            },
          },
        },
        {
          new: true,
          select: {
            title: 1,
            body: 1,
            targetType: 1,
            createdAt: 1,
            meta: 1,
            readBy: { $elemMatch: { userId: userObjectId } },
          },
        },
      )
      .lean();

    if (!updated) {
      const existing = await this.notificationModel
        .findById(notificationId)
        .select({
          title: 1,
          body: 1,
          targetType: 1,
          createdAt: 1,
          meta: 1,
          readBy: { $elemMatch: { userId: userObjectId } },
        })
        .lean();
      return this.withReadState(existing, userId);
    }

    return this.withReadState(updated, userId);
  }

  async markAsUnread(userId: string, notificationId: string) {
    await this.ensureStudentCanAccessNotification(userId, notificationId);

    const updated = await this.notificationModel.findByIdAndUpdate(
      notificationId,
      {
        $pull: { readBy: { userId: new Types.ObjectId(userId) } },
      },
      { new: true },
    );

    return this.withReadState(updated?.toObject(), userId);
  }

  async markAllAsRead(userId: string) {
    const filter = await this.buildStudentNotificationFilter(userId);
    const userObjectId = new Types.ObjectId(userId);
    const result = await this.notificationModel.updateMany(
      { ...filter, 'readBy.userId': { $ne: userObjectId } },
      {
        $push: {
          readBy: {
            userId: userObjectId,
            readAt: new Date(),
          },
        },
      },
    );

    return { modifiedCount: result.modifiedCount };
  }

  async hideNotification(userId: string, notificationId: string) {
    await this.ensureStudentCanAccessNotification(userId, notificationId);

    const updated = await this.notificationModel.findByIdAndUpdate(
      notificationId,
      {
        $addToSet: {
          hiddenBy: {
            userId: new Types.ObjectId(userId),
            hiddenAt: new Date(),
          },
        },
      },
      { new: true },
    );

    return this.withReadState(updated?.toObject(), userId);
  }

  async hideAllReadNotifications(userId: string) {
    const filter = await this.buildStudentNotificationFilter(userId);
    const userObjectId = new Types.ObjectId(userId);
    const result = await this.notificationModel.updateMany(
      {
        ...filter,
        'readBy.userId': userObjectId,
        'hiddenBy.userId': { $ne: userObjectId },
      },
      {
        $push: {
          hiddenBy: {
            userId: userObjectId,
            hiddenAt: new Date(),
          },
        },
      },
    );

    return { modifiedCount: result.modifiedCount };
  }

  async compose(dto: ComposeDto, user: AuthenticatedUser) {
    assertAudience(user, dto, !!dto.email);
    if (dto.email && !mailAllowed(await this.center.config(), false))
      throw new BadRequestException('Manual email disabled');
    const { ids, staff, label } = await this.center.audience.resolve(
      dto,
      dto.language,
    );
    if (!ids.length) throw new BadRequestException('No eligible recipients');
    if (staff) return this.center.sendStaff(dto, user, ids);
    const portal = dto.portal !== false,
      push = dto.push !== false;
    if (!portal && !push && !dto.email)
      throw new BadRequestException('Choose a delivery channel');
    if (
      dto.email &&
      !portal &&
      !push &&
      !(await this.center.audience.confirmed(ids)).size
    )
      throw new BadRequestException('No confirmed addresses');
    return this.publish(dto, user._id, ids, label, {
      language: dto.language || 'ar',
      courseId: dto.courseId,
      academicYear: dto.academicYear,
      semester: dto.semester,
    });
  }

  async publishQuiz(
    dto: ComposeDto,
    sender: string,
    quizId: string,
    meta: Record<string, unknown>,
  ) {
    const { ids, label } = await this.center.audience.resolve(dto);
    if (ids.length)
      await this.publish(
        dto,
        sender,
        ids,
        label,
        meta,
        'quiz-published-' + quizId,
      );
  }

  private async publish(
    dto: ComposeDto,
    sender: string,
    ids: Types.ObjectId[],
    label: string,
    meta: Record<string, unknown>,
    eventKey?: string,
  ) {
    const channels = [
      ...(dto.portal !== false ? ['portal'] : []),
      ...(dto.push !== false ? ['push'] : []),
      ...(dto.email ? ['email'] : []),
    ];
    const push = channels.includes('push');
    if (
      dto.targetType === 'staff' ||
      dto.targetType === 'staffAll' ||
      dto.targetType === 'staffType'
    )
      throw new BadRequestException();
    const data = {
      title: dto.title.trim(),
      body: dto.body.trim(),
      targetType: dto.targetType,
      targetLevel: dto.targetType === 'level' ? dto.targetLevel : undefined,
      targetStudentId: dto.targetType === 'student' ? ids[0] : undefined,
      recipients: ids,
      audienceCount: ids.length,
      courseLabel: label,
      channels,
      meta,
      sentBy: new Types.ObjectId(sender),
      deliveryStatus: push ? ('pending' as const) : ('skipped' as const),
      dispatchPending: push,
      emailPending: dto.email || undefined,
    };
    const row = eventKey
      ? await this.notificationModel
          .findOneAndUpdate(
            { eventKey },
            { $setOnInsert: { ...data, eventKey } },
            { upsert: true, new: true },
          )
          .orFail()
      : await this.notificationModel.create(data);
    await this.center.audit(sender, 'student.send', {
      id: row._id,
      channels,
      total: ids.length,
      target: dto.targetType,
    });
    if (push && row.deliveryStatus === 'pending') {
      try {
        await this.enqueueDelivery(String(row._id));
      } catch (error) {
        if (!(error instanceof QueueUnavailableError)) throw error;
      }
    }
    return { _id: row._id };
  }

  async sendNotification(
    dto: SendNotificationDto,
    senderId: string,
  ): Promise<NotificationDocument> {
    let targetStudentId: Types.ObjectId | undefined;

    if (dto.targetType === 'student') {
      if (!dto.targetStudentCode) {
        throw new BadRequestException(
          'Student code is required for student-targeted notifications',
        );
      }
      const student = await this.userModel.findOne({
        studentCode: dto.targetStudentCode,
      });
      if (!student) {
        throw new NotFoundException('Target student not found');
      }
      targetStudentId = student._id;
    }

    if (dto.targetType === 'level' && !dto.targetLevel) {
      throw new BadRequestException(
        'Target level is required for level-targeted notifications',
      );
    }

    const notification = new this.notificationModel({
      title: dto.title,
      body: dto.body,
      targetType: dto.targetType,
      targetLevel: dto.targetLevel,
      targetStudentId,
      sentBy: Types.ObjectId.isValid(String(senderId))
        ? new Types.ObjectId(String(senderId))
        : new Types.ObjectId(),
      deliveryStatus: 'pending',
      dispatchPending: true,
      meta: {
        ...((dto as any).meta || {}),
        sendWhatsApp: Boolean(dto.sendWhatsApp),
      },
    });

    if (dto.sendWhatsApp) {
      console.log(
        `[WhatsApp Automation] Notification queued for student phone number WhatsApp delivery. Target: ${dto.targetType}`,
      );
    }

    await notification.save();

    try {
      await this.enqueueDelivery(String(notification._id));
    } catch (error) {
      if (!(error instanceof QueueUnavailableError)) throw error;
    }

    return this.notificationModel.findById(notification._id).orFail();
  }

  async dispatchPendingDeliveries() {
    const pending = await this.notificationModel
      .find({ deliveryStatus: 'pending', dispatchPending: true })
      .select('_id')
      .sort({ createdAt: 1 })
      .maxTimeMS(2000)
      .limit(20)
      .lean();
    for (const notification of pending)
      await this.enqueueDelivery(String(notification._id));
    return pending.length;
  }

  private async enqueueDelivery(notificationId: string) {
    const delivery = await this.queueService.add<QueuedPush>(
      'notifications',
      'send-fcm',
      { notificationId, version: 1 },
      undefined,
      { jobId: `notification-${notificationId}` },
    );
    if (delivery.queued) {
      await this.notificationModel.updateOne(
        {
          _id: notificationId,
          deliveryStatus: 'pending',
          dispatchPending: true,
        },
        {
          $set: { deliveryStatus: 'queued', queuedAt: new Date() },
          $unset: { dispatchPending: 1 },
        },
      );
    }
  }

  private async processDelivery(data: QueuedPush) {
    const notification = await this.notificationModel
      .findById(data.notificationId)
      .select(
        'title body targetType targetLevel targetStudentId deliveryStatus +recipients',
      )
      .lean();
    if (
      !notification ||
      ['sent', 'skipped'].includes(notification.deliveryStatus)
    )
      return;
    const tokens =
      'tokens' in data
        ? data.tokens
        : this.isFirebaseInitialized
          ? await this.collectTargetTokens(
              notification,
              notification.targetStudentId,
            )
          : [];
    await this.deliverPush({
      notificationId: data.notificationId,
      title: notification.title,
      body: notification.body,
      tokens,
    });
  }

  async listSentHistory(query: NotificationHistoryDto) {
    const { page, limit, skip } = buildPaginationOptions(query);
    const filter: Record<string, unknown> = {};
    if (query.channel)
      filter.$and = [
        {
          $or: [
            { channels: query.channel },
            ...(query.channel === 'email'
              ? []
              : [
                  {
                    channels: { $exists: false },
                    ...(query.channel === 'push'
                      ? { 'meta.deliveryChannel': { $ne: 'in-app' } }
                      : {}),
                  },
                ]),
          ],
        },
      ];
    if (query.target) filter.targetType = query.target;
    if (query.delivery) filter.deliveryStatus = query.delivery;
    if (query.read) filter['readBy.0'] = { $exists: query.read === 'read' };
    if (query.kind === 'results')
      filter['meta.controlReleaseId'] = { $exists: true };
    if (query.kind === 'quiz') filter['meta.type'] = 'quiz';
    if (query.kind === 'other') {
      filter['meta.controlReleaseId'] = { $exists: false };
      filter['meta.type'] = { $ne: 'quiz' };
    }
    if (query.date) {
      filter.$expr = {
        $eq: [
          {
            $dateToString: {
              date: '$createdAt',
              format: '%Y-%m-%d',
              timezone: 'Africa/Cairo',
            },
          },
          query.date,
        ],
      };
    }
    if (query.search?.trim()) {
      const re = new RegExp(normalizeSearchTerm(query.search.trim()), 'i');
      const matches = await this.userModel
        .find({
          role: 'student',
          $or: [{ name: re }, { nameAr: re }, { studentCode: re }],
        })
        .distinct('_id');
      filter.$or = [
        { targetStudentId: { $in: matches } },
        { recipients: { $in: matches } },
        { courseLabel: re },
        { title: re },
        { body: re },
      ];
    }

    const [items, total] = await Promise.all([
      this.notificationModel.aggregate<
        Notification & { _id: Types.ObjectId; readCount: number }
      >([
        { $match: filter },
        { $sort: { createdAt: -1, _id: -1 } },
        { $skip: skip },
        { $limit: limit },
        {
          $addFields: {
            readCount: { $size: { $ifNull: ['$readBy', []] } },
            readBy: { $slice: [{ $ifNull: ['$readBy', []] }, -5] },
          },
        },
        {
          $project: {
            hiddenBy: 0,
            dispatchPending: 0,
            recipients: 0,
            pushError: 0,
          },
        },
      ]),
      this.notificationModel.countDocuments(filter),
    ]);
    const ids = [
      ...new Set(
        items
          .flatMap((item) => [
            item.sentBy,
            item.targetStudentId,
            ...item.readBy.map((read) => read.userId),
          ])
          .filter((id): id is Types.ObjectId => Boolean(id))
          .map(String),
      ),
    ];
    const users = ids.length
      ? await this.userModel
          .find({ _id: { $in: ids } })
          .select('_id name email studentCode')
          .lean()
      : [];
    const byId = new Map(users.map((user) => [String(user._id), user]));
    const reference = (id: Types.ObjectId | undefined, sender = false) => {
      const user = id ? byId.get(String(id)) : undefined;
      if (!user) return null;
      return sender
        ? { _id: user._id, name: user.name, email: user.email }
        : { _id: user._id, name: user.name, studentCode: user.studentCode };
    };
    const enrichedItems = items.map((item) => ({
      ...item,
      sentBy: reference(item.sentBy, true),
      targetStudentId: item.targetStudentId
        ? reference(item.targetStudentId)
        : undefined,
      readBy: item.readBy.map((read) => ({
        ...read,
        userId: reference(read.userId),
      })),
    }));
    return createPaginatedResult(enrichedItems, total, page, limit);
  }

  async deleteNotification(id: string) {
    const deleted = await this.notificationModel.findByIdAndDelete(id);
    if (!deleted) {
      throw new NotFoundException('الإشعار غير موجود');
    }
    return { message: 'تم حذف الإشعار بنجاح', id };
  }

  async clearAllHistory() {
    const result = await this.notificationModel.deleteMany({});
    return {
      message: 'تم مسح سجل الإشعارات بالكامل بنجاح',
      count: result.deletedCount,
    };
  }

  async bulkDelete(ids: string[]) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return { message: 'لا توجد عناصر للحذف', count: 0 };
    }
    const validObjectIds = ids
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));
    const result = await this.notificationModel.deleteMany({
      _id: { $in: validObjectIds },
    });
    return { message: 'تم حذف الإشعارات بنجاح', count: result.deletedCount };
  }

  private async deliverPush(data: PushNotificationJob) {
    try {
      if (!this.isFirebaseInitialized || data.tokens.length === 0) {
        await this.notificationModel.findByIdAndUpdate(data.notificationId, {
          $set: {
            deliveryStatus: 'skipped',
            pushSuccessCount: 0,
            pushFailureCount: data.tokens.length,
            ...(!this.isFirebaseInitialized && {
              pushError: 'Firebase credentials are not configured',
            }),
            sentAt: new Date(),
          },
          $unset: { dispatchPending: 1 },
        });
        return;
      }

      // Firebase multicast has a hard ceiling of 500 tokens per call.
      // Batch tokens in chunks of 500 to guarantee zero crashes under high volume.
      const BATCH_SIZE = 500;
      let totalSuccess = 0;
      let totalFailure = 0;
      const invalidTokens: string[] = [];

      for (let i = 0; i < data.tokens.length; i += BATCH_SIZE) {
        const batchTokens = data.tokens.slice(i, i + BATCH_SIZE);
        const batchResponse = await getMessaging().sendEachForMulticast({
          tokens: batchTokens,
          notification: {
            title: data.title,
            body: data.body,
          },
        });

        totalSuccess += batchResponse.successCount;
        totalFailure += batchResponse.failureCount;

        // Collect expired/unregistered tokens for self-healing pruning
        batchResponse.responses.forEach((resp, idx) => {
          if (!resp.success && resp.error) {
            const errCode = resp.error.code;
            if (
              errCode === 'messaging/registration-token-not-registered' ||
              errCode === 'messaging/invalid-registration-token'
            ) {
              invalidTokens.push(batchTokens[idx]);
            }
          }
        });
      }

      // Prune dead tokens in background to prevent permanent token bloat
      if (invalidTokens.length > 0) {
        this.userModel
          .updateMany(
            { 'fcmTokens.token': { $in: invalidTokens } },
            { $pull: { fcmTokens: { token: { $in: invalidTokens } } } },
          )
          .catch((err) =>
            console.warn('Failed to prune stale FCM tokens:', err),
          );
      }

      await this.notificationModel.findByIdAndUpdate(data.notificationId, {
        $set: {
          deliveryStatus:
            totalFailure > 0 && totalSuccess === 0 ? 'failed' : 'sent',
          pushSuccessCount: totalSuccess,
          pushFailureCount: totalFailure,
          pushError:
            totalFailure > 0
              ? `${totalFailure} FCM deliveries failed`
              : undefined,
          sentAt: new Date(),
        },
        $unset: { dispatchPending: 1 },
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await this.notificationModel.updateOne(
        {
          _id: data.notificationId,
          deliveryStatus: { $nin: ['sent', 'skipped'] },
        },
        {
          $set: {
            deliveryStatus: 'failed',
            pushSuccessCount: 0,
            pushFailureCount: data.tokens.length,
            pushError: errorMessage,
            sentAt: new Date(),
          },
          $unset: { dispatchPending: 1 },
        },
      );
      throw err;
    }
  }

  private async collectTargetTokens(
    dto: Pick<Notification, 'targetType' | 'targetLevel' | 'recipients'>,
    targetStudentId?: Types.ObjectId,
  ): Promise<string[]> {
    const tokens: string[] = [];
    const collectTokens = (
      users: Array<{ fcmTokens?: Array<{ token: string }> }>,
    ) => {
      users.forEach((u) => {
        u.fcmTokens?.forEach((t) => tokens.push(t.token));
      });
    };

    if (dto.recipients) {
      collectTokens(
        await this.userModel
          .find({
            _id: { $in: dto.recipients },
            role: 'student',
            isActive: true,
            'fcmTokens.0': { $exists: true },
          })
          .select('fcmTokens.token')
          .lean(),
      );
    } else if (dto.targetType === 'all') {
      const users = await this.userModel
        .find({
          role: 'student',
          isActive: true,
          'fcmTokens.0': { $exists: true },
        })
        .select('fcmTokens.token')
        .lean();
      collectTokens(users);
    } else if (dto.targetType === 'student' && targetStudentId) {
      const student = await this.userModel
        .findById(targetStudentId)
        .select('fcmTokens.token')
        .lean();
      if (student) {
        collectTokens([student]);
      }
    } else if (dto.targetType === 'level') {
      // High-performance optimization: Query token-holding active students first
      // instead of fetching 2,000+ student profiles and sending a massive $in array.
      const candidateUsers = await this.userModel
        .find({
          role: 'student',
          isActive: true,
          'fcmTokens.0': { $exists: true },
        })
        .select('_id fcmTokens.token')
        .lean();

      if (candidateUsers.length > 0) {
        const candidateUserIds = candidateUsers.map((u) => u._id);
        const matchingProfiles = await this.studentProfileModel
          .find({
            userId: { $in: candidateUserIds },
            level: dto.targetLevel,
          })
          .select('userId')
          .lean();

        const matchingUserIdSet = new Set(
          matchingProfiles.map((p) => p.userId?.toString()),
        );

        const filteredUsers = candidateUsers.filter((u) =>
          matchingUserIdSet.has(u._id.toString()),
        );
        collectTokens(filteredUsers);
      }
    }

    return [...new Set(tokens)];
  }

  private async buildStudentNotificationFilter(userId: string) {
    // Reuse only the authenticated identity loaded for this same HTTP request.
    const authenticated = getRequestQueryContext()?.request.reads.get(
      `auth-user:${userId}`,
    ) as Promise<{ _id: Types.ObjectId } | null> | undefined;
    // Do not populate the auth-owned cache with an incomplete _id-only record.
    const student = await (authenticated ??
      this.userModel.findById(userId).select('_id').lean());
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const profile = await this.studentProfileModel
      .findOne({ userId: student._id })
      .select('level')
      .lean();

    const filter: {
      $or: Array<Record<string, unknown>>;
      $and?: Array<Record<string, unknown>>;
    } = {
      $or: [{ targetType: 'all' }, { targetStudentId: student._id }],
    };

    if (profile?.level) {
      filter.$or.push({ targetType: 'level', targetLevel: profile.level });
    }

    // Only legacy messages without a snapshot use the dynamic audience.
    filter.$or = [
      { recipients: student._id, channels: 'portal' },
      { recipients: { $exists: false }, $or: filter.$or },
    ];
    return filter;
  }

  private async ensureStudentCanAccessNotification(
    userId: string,
    notificationId: string,
  ) {
    const filter = await this.buildStudentNotificationFilter(userId);
    const notification = await this.notificationModel.findOne({
      _id: notificationId,
      ...filter,
    });

    if (!notification) {
      throw new NotFoundException('Notification not found');
    }

    return notification;
  }

  private withReadState(item: any, userId: string | Types.ObjectId) {
    if (!item) {
      return item;
    }

    const userIdStr = String(userId);

    const readEntry = item.readBy?.find(
      (entry: { userId: Types.ObjectId | string; readAt: Date }) =>
        entry.userId.toString() === userIdStr,
    );

    return {
      ...item,
      readBy: undefined,
      hiddenBy: undefined,
      recipients: undefined,
      isRead: Boolean(readEntry),
      readAt: readEntry?.readAt,
    };
  }
}
