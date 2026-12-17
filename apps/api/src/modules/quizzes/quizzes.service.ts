import {
  courseStaffFilter,
  canReadCourseContent,
  canManageCourseContent,
} from '../courses/utils/course-staff.util';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  ServiceUnavailableException,
  Optional,
  Logger,
} from '@nestjs/common';
import { canViewAdmissionResult } from '../admissions/enrollment-policy';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, QueryFilter } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { QuizAdmissionBatcher } from './quiz-admission-batcher';
import { Quiz, QuizDocument, type QuizQuestion } from './schemas/quiz.schema';
import {
  QuizSubmission,
  QuizSubmissionDocument,
  type SubmittedAnswer,
} from './schemas/quiz-submission.schema';
import {
  QuizAttempt,
  QuizAttemptDocument,
  type FinalQuizStatus,
  type QuizAttemptDevice,
} from './schemas/quiz-attempt.schema';
import { Course, CourseDocument } from '../courses/schemas/course.schema';
import {
  CourseRegistration,
  CourseRegistrationDocument,
} from '../registrations/schemas/course-registration.schema';
import {
  StudentProfile,
  StudentProfileDocument,
} from '../students/schemas/student-profile.schema';
import {
  CreateQuizDto,
  UpdateQuizDto,
  QueryQuizDto,
  DeleteQuizDto,
  SubmitQuizDto,
  SaveQuizDraftDto,
  ExitQuizAttemptDto,
  RecordQuizActivityDto,
} from './dto/quiz.dto';
import {
  buildPaginationOptions,
  createPaginatedResult,
  PaginatedResult,
} from '../../common/utils/pagination.util';
import { normalizeSearchTerm } from '../../common/utils/search.util';
import {
  formatStaffDisplayName,
  isQuizQuestionMark,
  PERMISSIONS,
  QUIZ_ACTIVITY_MAX_EVENTS,
  QUIZ_ACTIVITY_REPLAY_MS,
  QUIZ_MARKS_ERROR,
  type QuizReleaseMode,
  type StaffDisplayLike,
} from '@student-portal/shared';
import { User } from '../users/schemas/user.schema';
import type { AuthenticatedUser } from '../auth/types/authenticated-request';
import { NotificationsService } from '../notifications/notifications.service';
import {
  QuizQuestionExcelService,
  type QuizAttemptAnalysisRow,
} from './services/quiz-question-excel.service';
import {
  getQuizReleaseState,
  type QuizReleaseSettings,
} from './quiz-release.policy';

export interface QuizListItem extends Record<string, unknown> {
  _id: any;
  title: string;
  titleAr?: string;
  description?: string;
  courseId: any;
  courseCode: string;
  courseName: string;
  creatorId: any;
  creatorName?: string;
  creatorNameAr?: string;
  creatorNameEn?: string;
  durationMinutes: number;
  totalMarks: number;
  passingMarks: number;
  startsAt?: Date;
  endsAt?: Date;
  allowResume?: boolean;
  publishResults?: boolean;
  resultsReleaseMode?: QuizReleaseMode;
  reviewReleaseMode?: QuizReleaseMode;
  resultsAvailable?: boolean;
  reviewAvailable?: boolean;
  isEnded?: boolean;
  isPublished: boolean;
  submissionsCount: number;
  createdAt?: Date;
  updatedAt?: Date;
}

function quizContentEditState(
  quiz: Pick<Quiz, 'presentationVersion' | 'isPublished'>,
  hasHistory: boolean,
) {
  if (quiz.presentationVersion !== 2) return undefined;
  if (hasHistory) return 'history_locked' as const;
  return quiz.isPublished ? ('published_unused' as const) : ('draft' as const);
}

import { MetricsService } from '../../core/metrics/metrics.service';
import { CacheService } from '../../core/cache/cache.service';
import {
  attemptQuestions,
  selectAttemptQuestions,
  validateRandomization,
  v2PaperMarks,
} from './quiz-randomization.policy';
import { gradeQuiz } from './quiz-scoring.policy';
import { QuestionBankService } from './services/question-bank.service';
import { QuizImageService } from './services/quiz-image.service';
import { analyzeQuiz } from './quiz-analytics';
import { QueueService } from '../../core/queues/queue.service';
import { RealtimeBus } from '../../core/realtime/realtime-bus.service';
import {
  measureDatabaseStage,
  reuseRequestRead,
} from '../../core/metrics/request-query-context';
import { parseSessionDevice } from '../auth/services/auth-session-metadata.service';

const QUIZ_TIMEOUT_GRACE_MS = 15_000;

function attemptDeadline(
  quiz: { endsAt?: Date },
  attempt: Pick<QuizAttempt, 'expiresAt'>,
) {
  return Math.min(
    attempt.expiresAt.getTime(),
    quiz.endsAt?.getTime() ?? Infinity,
  );
}

function quizDevice(userAgent?: string): QuizAttemptDevice {
  const { device } = parseSessionDevice(userAgent);
  return device === 'mobile' ? 'phone' : device;
}

function activeQuizClient(clientId?: string) {
  const unbound = { activeClientId: { $exists: false as const } };
  return clientId ? { $or: [unbound, { activeClientId: clientId }] } : unbound;
}

function latestQuizAnswers(
  answers: { questionId: string; selectedOptionIndex: number }[],
  revision?: number,
) {
  return {
    $cond: [
      { $gt: [revision ?? -1, { $ifNull: ['$draftRevision', -2] }] },
      { $literal: answers },
      { $ifNull: ['$draftAnswers', []] },
    ],
  };
}

function versionedQuizDraft(
  answers: { questionId: string; selectedOptionIndex: number }[],
  revision: number,
) {
  return {
    draftAnswers: latestQuizAnswers(answers, revision),
    draftRevision: { $max: [revision, { $ifNull: ['$draftRevision', -1] }] },
  };
}

@Injectable()
export class QuizzesService {
  private readonly logger = new Logger(QuizzesService.name);

  constructor(
    @InjectModel(Quiz.name) private quizModel: Model<QuizDocument>,
    @InjectModel(QuizSubmission.name)
    private submissionModel: Model<QuizSubmissionDocument>,
    @InjectModel(QuizAttempt.name)
    private attemptModel: Model<QuizAttemptDocument>,
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    @InjectModel(CourseRegistration.name)
    private registrationModel: Model<CourseRegistrationDocument>,
    @InjectModel(StudentProfile.name)
    private studentProfileModel: Model<StudentProfileDocument>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly notificationsService: NotificationsService,
    private readonly excelService: QuizQuestionExcelService,
    @Optional() private readonly metricsService?: MetricsService,
    @Optional() private readonly cacheService?: CacheService,
    @Optional() private readonly queueService?: QueueService,
    @Optional() private readonly questionBank?: QuestionBankService,
    @Optional() private readonly quizImages?: QuizImageService,
    @Optional() private readonly realtime?: RealtimeBus,
  ) {}

  private readonly admissions = new QuizAdmissionBatcher<{
    quiz: QuizDocument;
    attempt: QuizAttemptDocument;
  }>((rows) =>
    this.commitAdmissions(
      rows[0].quiz,
      rows.map((row) => row.attempt),
    ),
  );

  private async commitAdmissions(
    quiz: QuizDocument,
    attempts: QuizAttemptDocument[],
  ) {
    let runs = 0;
    await this.quizModel.db.transaction(async (session) => {
      this.metricsService?.quizAdmissionTransactions?.inc({
        kind: runs++ ? 'retry' : 'initial',
      });
      const admitted = await this.quizModel.updateOne(
        {
          _id: quiz._id,
          isPublished: true,
          ...('updatedAt' in quiz ? { updatedAt: quiz.updatedAt } : {}),
          ...(quiz.presentationVersion === 2
            ? { revision: quiz.revision ?? null }
            : {}),
          $and: [
            {
              $or: [{ startsAt: null }, { startsAt: { $lte: new Date() } }],
            },
            { $or: [{ endsAt: null }, { endsAt: { $gt: new Date() } }] },
          ],
        },
        { $inc: { attemptAdmissionVersion: attempts.length } },
        { timestamps: false, session },
      );
      if (!admitted.matchedCount) throw this.quizRevisionConflict();
      if (attempts.length === 1) {
        await attempts[0].save({ session });
      } else {
        // Fresh documents on each transaction retry, preserving IDs and assigned questions.
        await this.attemptModel.insertMany(
          attempts.map((row) => row.toObject()),
          {
            session,
            ordered: true,
          },
        );
      }
    });
  }

  registerQueueWorker(): void {
    if (this.queueService) {
      this.queueService.registerWorker<{
        attemptId: string;
        quizId: string;
        studentId: string;
      }>('quiz-queue', async (job) => {
        const { attemptId, quizId, studentId } = job.data;
        await this.handleAutoSubmitJob(attemptId, quizId, studentId);
      });
    }
  }

  async handleAutoSubmitJob(
    attemptId: string,
    quizId: string,
    studentId: string,
  ) {
    if (
      ![attemptId, quizId, studentId].every((id) => Types.ObjectId.isValid(id))
    )
      return;

    const attempt = await this.attemptModel.findOne({
      _id: new Types.ObjectId(attemptId),
      quizId: new Types.ObjectId(quizId),
      studentId: new Types.ObjectId(studentId),
      status: 'in_progress',
    });
    if (!attempt) return;
    const quiz = await this.quizModel.findById(quizId);
    if (!quiz) return;
    if (
      !attempt.finalization &&
      attemptDeadline(quiz, attempt) + QUIZ_TIMEOUT_GRACE_MS > Date.now()
    )
      return;
    await this.autoSubmitAttempt(quiz, attempt, studentId, 'timed_out');
  }

  async recoverQuizSubmissions() {
    // Repair orphaned submissions directly even when the Redis producer is down.
    // Skip failed rows within a pass so they cannot starve other students.
    const now = Date.now();
    let cursor: Types.ObjectId | undefined;
    let failures = 0;
    let oldestPendingMs = 0;
    for (let page = 0; page < 20; page++) {
      const rows = await this.attemptModel
        .find({
          ...(cursor ? { _id: { $gt: cursor } } : {}),
          status: 'in_progress',
          $or: [
            { expiresAt: { $lte: new Date(now - QUIZ_TIMEOUT_GRACE_MS) } },
            { 'finalization.receivedAt': { $lte: new Date(now - 30_000) } },
          ],
        })
        .select('_id quizId studentId expiresAt finalization.receivedAt')
        .sort({ _id: 1 })
        .limit(100)
        .maxTimeMS(2000)
        .lean();
      for (let i = 0; i < rows.length; i += 4) {
        const results = await Promise.allSettled(
          rows.slice(i, i + 4).map((row) => {
            const since = row.finalization?.receivedAt ?? row.expiresAt;
            oldestPendingMs = Math.max(oldestPendingMs, now - since.getTime());
            return this.handleAutoSubmitJob(
              String(row._id),
              String(row.quizId),
              String(row.studentId),
            );
          }),
        );
        failures += results.filter(
          (result) => result.status === 'rejected',
        ).length;
      }
      if (rows.length < 100) break;
      cursor = rows[rows.length - 1]._id;
    }
    if (oldestPendingMs)
      this.logger.log({ event: 'quiz-recovery', oldestPendingMs, failures });
    if (failures) throw new Error('Quiz recovery has unfinished attempts');
  }

  async cleanupUnattachedImages() {
    await this.quizImages?.cleanupUnattached();
  }

  async purgeArchivedQuestions() {
    await this.questionBank?.purgeArchived();
  }

  async create(
    user: AuthenticatedUser,
    dto: CreateQuizDto,
  ): Promise<QuizDocument> {
    if (!Types.ObjectId.isValid(dto.courseId)) {
      throw new BadRequestException('معرف المقرر غير صالح');
    }

    const course = await this.courseModel.findById(dto.courseId);
    if (!course) {
      throw new NotFoundException('المقرر الدراسي غير موجود');
    }

    if (!canReadCourseContent(course, user)) {
      throw new ForbiddenException('Course is outside your assigned scope');
    }

    await this.validateNotificationOptions(dto);
    if (dto.presentationVersion === 2)
      return this.createBuilderDraft(user, dto, course);
    if (dto.questionMarkDefaults !== undefined)
      throw new BadRequestException(
        'Question mark defaults require Quiz Builder V2',
      );
    if (!dto.title.trim()) throw new BadRequestException('Enter a quiz title');
    this.validateLegacyQuestions(dto.questions);

    const totalMarks = validateRandomization({
      ...dto,
      questions: dto.questions ?? [],
      mcqCount: dto.mcqCount ?? 5,
      trueFalseCount: dto.trueFalseCount ?? 5,
    });
    const passingMarks = Math.max(1, Math.round(totalMarks * 0.5));
    const durationMinutes = Number(dto.durationMinutes) || 15;

    const startsAtVal = dto.startsAt || dto.open_at;
    const endsAtVal = dto.endsAt || dto.close_at;

    if (
      startsAtVal &&
      new Date(startsAtVal).getTime() < Date.now() - 5 * 60 * 1000
    ) {
      throw new BadRequestException(
        'موعد فتح الاختبار لا يمكن أن يكون في وقت سابق لتاريخ ولحظة الآن',
      );
    }

    if (endsAtVal && new Date(endsAtVal).getTime() < Date.now()) {
      throw new BadRequestException(
        'موعد إغلاق الاختبار لا يمكن أن يكون في الماضي',
      );
    }

    if (startsAtVal && endsAtVal) {
      const s = new Date(startsAtVal);
      const e = new Date(endsAtVal);
      if (e <= s) {
        throw new BadRequestException(
          'موعد نهاية الاختبار يجب أن يكون بعد موعد البداية',
        );
      }
      const windowMinutes = (e.getTime() - s.getTime()) / (60 * 1000);
      if (windowMinutes < durationMinutes) {
        throw new BadRequestException(
          `نافذة إتاحة الاختبار (${Math.round(windowMinutes)} دقيقة) يجب أن تكون كافية لمدة الاختبار على الأقل (${durationMinutes} دقيقة)`,
        );
      }
    } else if (!startsAtVal && endsAtVal) {
      const remainingMinutes =
        (new Date(endsAtVal).getTime() - Date.now()) / (60 * 1000);
      if (remainingMinutes < durationMinutes) {
        throw new BadRequestException(
          `الوقت المتبقي حتى إغلاق الاختبار أقل من مدة الاختبار (${durationMinutes} دقيقة)`,
        );
      }
    }

    const quiz = new this.quizModel({
      ...dto,
      courseId: new Types.ObjectId(dto.courseId),
      courseCode: course.code,
      courseName: course.nameAr || course.name,
      courseNameAr: course.nameAr || course.name,
      courseNameEn: course.name || course.nameAr,
      creatorId: new Types.ObjectId(user._id),
      creatorName: user.name,
      durationMinutes,
      totalMarks,
      passingMarks,
      startsAt: startsAtVal ? new Date(startsAtVal) : undefined,
      endsAt: endsAtVal ? new Date(endsAtVal) : undefined,
      ...(dto.isPublished ? { publishedAt: new Date() } : {}),
      allowResume:
        dto.allowResume !== undefined ? Boolean(dto.allowResume) : true,
      publishResults: Boolean(dto.publishResults ?? false),
      allowReview: dto.allowReview ?? false,
      resultsReleaseMode:
        dto.resultsReleaseMode ?? (endsAtVal ? 'after_close' : 'manual'),
      reviewReleaseMode: dto.reviewReleaseMode ?? 'manual',
    });

    this.validateReleaseSettings(quiz);

    const saved = await quiz.save();

    if (saved.isPublished) {
      this.realtime?.publish(`course-quizzes:${String(saved.courseId)}`);
      this.sendQuizNotification(saved, course, user._id).catch((err) => {
        console.error('Failed to dispatch quiz notification:', err);
      });
    }

    return saved;
  }

  private validateLegacyQuestions(questions?: QuizQuestion[]) {
    if (
      questions?.some(
        (q) =>
          !q.text.trim() ||
          q.points < 0.5 ||
          q.correctOptionIndex < 0 ||
          q.imageId ||
          q.optionImages?.length ||
          q.bankQuestionId,
      )
    ) {
      throw new BadRequestException('Invalid legacy quiz question');
    }
  }

  private requireBank() {
    if (!this.questionBank)
      throw new ServiceUnavailableException('Question bank is unavailable');
    return this.questionBank;
  }

  private checkDraftQuestions(questions: QuizQuestion[]) {
    if (questions.some((question) => !isQuizQuestionMark(question.points))) {
      throw new BadRequestException(QUIZ_MARKS_ERROR);
    }
    if (
      questions.length > 500 ||
      new Set(questions.map((question) => question.id)).size !==
        questions.length
    ) {
      throw new BadRequestException(
        'Use unique question IDs and at most 500 questions',
      );
    }
  }

  private async createBuilderDraft(
    user: AuthenticatedUser,
    dto: CreateQuizDto,
    course: CourseDocument,
  ) {
    if (dto.isPublished || !dto.draftKey)
      throw new BadRequestException('Save a draft before publishing');
    await this.requireBank().authorize(dto.courseId, user, true);
    const filter = {
      creatorId: new Types.ObjectId(user._id),
      draftKey: dto.draftKey,
    };
    const existing = await this.quizModel.findOne(filter);
    if (existing) return existing;
    this.checkDraftQuestions(dto.questions);
    const totalMarks = v2PaperMarks(dto);
    try {
      return await this.quizModel.db.transaction(async (session) => {
        const questions = await this.requireBank().snapshot(
          course._id,
          user,
          dto.questions,
          session,
        );
        const draft = new this.quizModel({
          ...dto,
          ...filter,
          questions,
          revision: 0,
          isPublished: false,
          courseId: course._id,
          courseCode: course.code,
          courseName: course.nameAr || course.name,
          courseNameAr: course.nameAr || course.name,
          courseNameEn: course.name || course.nameAr,
          creatorName: user.name,
          startsAt: dto.startsAt || dto.open_at || undefined,
          endsAt: dto.endsAt || dto.close_at || undefined,
          totalMarks,
          passingMarks: totalMarks / 2,
        });
        return draft.save({ session });
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        const alreadySaved = await this.quizModel.findOne(filter);
        if (alreadySaved) return alreadySaved;
        throw new ConflictException(
          'A matching question was saved concurrently. Retry the draft save.',
        );
      }
      throw error;
    }
  }

  private async hasQuizAttemptHistory(
    quiz: Pick<QuizDocument, '_id' | 'attemptAdmissionVersion'>,
    session: ClientSession | null = null,
  ) {
    if ((quiz.attemptAdmissionVersion ?? 0) > 0) return true;
    const filter = { quizId: quiz._id };
    const attempt = this.attemptModel.exists(filter);
    if (await (session ? attempt.session(session) : attempt)) return true;
    const submission = this.submissionModel.exists(filter);
    return Boolean(await (session ? submission.session(session) : submission));
  }

  private quizRevisionConflict() {
    return new ConflictException({
      code: 'QUIZ_REVISION_CONFLICT',
      message: 'The quiz changed. Reload and try again.',
    });
  }

  private quizHistoryConflict() {
    return new ConflictException({
      code: 'QUIZ_HAS_ATTEMPT_HISTORY',
      message:
        'Quiz content is locked because a student has started an attempt',
    });
  }

  private async returnBuilderToDraft(quiz: QuizDocument, dto: UpdateQuizDto) {
    const expectedRevision = dto.revision;
    if (
      dto.isPublished !== false ||
      typeof expectedRevision !== 'number' ||
      Object.keys(dto).some(
        (field) =>
          !['returnToDraft', 'isPublished', 'revision'].includes(field) &&
          dto[field as keyof UpdateQuizDto] !== undefined,
      )
    ) {
      throw new BadRequestException(
        'Return the current revision to draft before editing its content',
      );
    }
    return this.quizModel.db.transaction(async (session) => {
      const current = await this.quizModel.findById(quiz._id).session(session);
      if (!current || current.presentationVersion !== 2)
        throw this.quizRevisionConflict();
      if (await this.hasQuizAttemptHistory(current, session))
        throw this.quizHistoryConflict();
      if (!current.isPublished || (current.revision ?? 0) !== expectedRevision)
        throw this.quizRevisionConflict();
      const updated = await this.quizModel.findOneAndUpdate(
        {
          _id: current._id,
          isPublished: true,
          revision: current.revision ?? null,
        },
        {
          $set: {
            isPublished: false,
            revision: expectedRevision + 1,
            ...(current.publishedAt ? {} : { publishedAt: new Date() }),
          },
        },
        { new: true, session },
      );
      if (!updated) throw this.quizRevisionConflict();
      return updated;
    });
  }

  private async updateBuilderDraft(
    quiz: QuizDocument,
    user: AuthenticatedUser,
    dto: UpdateQuizDto,
  ) {
    const {
      revision,
      returnToDraft,
      courseId,
      open_at,
      close_at,
      startsAt,
      endsAt,
      questions,
      randomizeQuestions,
      deliveryQuotas,
      questionMarkDefaults,
      title,
      titleAr,
      description,
      durationMinutes,
      allowResume,
      ...release
    } = dto;
    if (returnToDraft) return this.returnBuilderToDraft(quiz, dto);
    if (courseId !== undefined && courseId !== String(quiz.courseId)) {
      throw new BadRequestException(
        'The course cannot change after the draft is saved',
      );
    }
    const hasHistory = await this.hasQuizAttemptHistory(quiz);
    if (revision !== undefined && revision !== (quiz.revision ?? 0)) {
      throw this.quizRevisionConflict();
    }
    if (quiz.isPublished || hasHistory) {
      if (
        [
          open_at,
          close_at,
          startsAt,
          endsAt,
          questions,
          randomizeQuestions,
          deliveryQuotas,
          questionMarkDefaults,
          title,
          titleAr,
          description,
          durationMinutes,
          allowResume,
        ].some((value) => value !== undefined)
      ) {
        if (hasHistory) throw this.quizHistoryConflict();
        throw new ConflictException({
          code: 'QUIZ_CONTENT_PUBLISHED',
          message: 'Return the published quiz to draft to edit its content',
        });
      }
      if (
        release.isPublished !== undefined &&
        release.isPublished !== quiz.isPublished
      ) {
        const now = Date.now();
        const isOpen =
          (!quiz.startsAt || quiz.startsAt.getTime() <= now) &&
          (!quiz.endsAt || quiz.endsAt.getTime() > now);
        if (isOpen)
          throw new ConflictException({
            code: 'QUIZ_AVAILABILITY_LOCKED',
            message:
              'Availability cannot change while students can take the quiz',
          });
      }
      this.validateReleaseSettings({ ...quiz.toObject(), ...release });
      const updated = await this.quizModel.findOneAndUpdate(
        {
          _id: quiz._id,
          isPublished: quiz.isPublished,
          revision: quiz.revision ?? null,
        },
        {
          $set: {
            ...release,
            revision: (quiz.revision ?? 0) + 1,
            ...(!quiz.publishedAt && (quiz.isPublished || release.isPublished)
              ? { publishedAt: new Date() }
              : {}),
          },
        },
        { new: true },
      );
      if (!updated) throw this.quizRevisionConflict();
      return updated;
    }
    if (release.isPublished && revision === undefined)
      throw new BadRequestException(
        'Publish the current saved revision from the quiz builder',
      );
    const effective = {
      ...quiz.toObject(),
      ...release,
      title: title ?? quiz.title,
      durationMinutes: durationMinutes ?? quiz.durationMinutes,
      questions: questions ?? quiz.questions,
      randomizeQuestions: randomizeQuestions ?? quiz.randomizeQuestions,
      deliveryQuotas: deliveryQuotas ?? quiz.deliveryQuotas,
      startsAt:
        startsAt === null ? null : (startsAt ?? open_at ?? quiz.startsAt),
      endsAt: endsAt === null ? null : (endsAt ?? close_at ?? quiz.endsAt),
    };
    this.checkDraftQuestions(effective.questions);
    const totalMarks = release.isPublished
      ? validateRandomization(effective)
      : v2PaperMarks(effective);
    if (release.isPublished) {
      if (!effective.title.trim())
        throw new BadRequestException('Enter a quiz title');
      const start = effective.startsAt
        ? new Date(effective.startsAt).getTime()
        : Date.now();
      const end = effective.endsAt
        ? new Date(effective.endsAt).getTime()
        : undefined;
      if (
        end !== undefined &&
        (end <= Date.now() || end - start < effective.durationMinutes * 60000)
      ) {
        throw new BadRequestException(
          'The available time window must fit the quiz duration',
        );
      }
      this.validateReleaseSettings({
        endsAt: effective.endsAt ? new Date(effective.endsAt) : undefined,
        resultsReleaseMode: effective.resultsReleaseMode,
        reviewReleaseMode: effective.reviewReleaseMode,
      });
    }

    return this.quizModel.db.transaction(async (session) => {
      const snapshots = await this.requireBank().snapshot(
        quiz.courseId,
        user,
        effective.questions,
        session,
      );
      const updated = await this.quizModel.findOneAndUpdate(
        {
          _id: quiz._id,
          revision: quiz.revision ?? null,
          isPublished: false,
          attemptAdmissionVersion: { $in: [null, 0] },
        },
        {
          $set: {
            ...release,
            title: effective.title,
            titleAr,
            description,
            allowResume,
            durationMinutes: effective.durationMinutes,
            startsAt: effective.startsAt,
            endsAt: effective.endsAt,
            questions: snapshots,
            randomizeQuestions: effective.randomizeQuestions,
            deliveryQuotas: effective.deliveryQuotas,
            ...(questionMarkDefaults === undefined
              ? {}
              : { questionMarkDefaults }),
            totalMarks,
            passingMarks: totalMarks / 2,
            revision: (quiz.revision ?? 0) + 1,
            ...(release.isPublished && !quiz.publishedAt
              ? { publishedAt: new Date() }
              : {}),
          },
        },
        { new: true, session, runValidators: release.isPublished === true },
      );
      if (!updated) throw this.quizRevisionConflict();
      return updated;
    });
  }

  async findAll(
    user: AuthenticatedUser,
    query: QueryQuizDto,
  ): Promise<PaginatedResult<QuizListItem>> {
    const { page, limit, skip } = buildPaginationOptions(query);
    const filter: QueryFilter<QuizDocument> = {};

    if (user.role === 'staff') {
      const assignedCourses = await this.courseModel
        .find(courseStaffFilter(String(user._id)))
        .select('_id')
        .lean();
      filter.$and = [
        { courseId: { $in: assignedCourses.map((course) => course._id) } },
      ];
    }

    if (query.courseId && Types.ObjectId.isValid(query.courseId)) {
      filter.courseId = new Types.ObjectId(query.courseId);
    }

    if (query.isPublished !== undefined) {
      filter.isPublished = query.isPublished;
    }

    if (query.search) {
      const search = normalizeSearchTerm(query.search);
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { title: { $regex: search, $options: 'i' } },
          { titleAr: { $regex: search, $options: 'i' } },
          { courseCode: { $regex: search, $options: 'i' } },
          { courseName: { $regex: search, $options: 'i' } },
        ],
      });
    }

    const [items, total] = await Promise.all([
      this.quizModel
        .find(filter)
        .select(
          '_id title titleAr description courseId courseCode courseName courseNameAr courseNameEn creatorId creatorName isPublished emailOnStart emailHandledAt notificationLanguage academicYear semester durationMinutes totalMarks passingMarks startsAt endsAt allowReview allowResume publishResults resultsReleaseMode reviewReleaseMode randomizeQuestions mcqCount trueFalseCount presentationVersion publishedAt revision attemptAdmissionVersion deliveryQuotas questions createdAt updatedAt',
        )
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.quizModel.countDocuments(filter),
    ]);

    const quizIds = items.map((q) => q._id);
    const courseIds = Array.from(
      new Set(items.map((q) => q.courseId?.toString()).filter(Boolean)),
    );
    const creatorIds = [
      ...new Set(
        items.flatMap((quiz) =>
          quiz.creatorId ? [String(quiz.creatorId)] : [],
        ),
      ),
    ];
    const [counts, courses, creators, attemptedQuizzes] = await Promise.all([
      this.submissionModel.aggregate([
        { $match: { quizId: { $in: quizIds } } },
        { $group: { _id: '$quizId', count: { $sum: 1 } } },
      ]),
      courseIds.length > 0
        ? this.courseModel
            .find({ _id: { $in: courseIds } })
            .select(
              '_id name nameAr nameEn code doctorId doctorIds doctors teachingAssistantId teachingAssistant teachingAssistantIds teachingAssistants +contentSupervisorId',
            )
            .lean()
        : Promise.resolve([]),
      this.loadQuizCreators(creatorIds),
      this.attemptModel.distinct('quizId', { quizId: { $in: quizIds } }),
    ]);
    const attemptedIds = new Set(attemptedQuizzes.map(String));
    const countsMap = new Map(counts.map((c) => [c._id.toString(), c.count]));
    const coursesMap = new Map(courses.map((c) => [c._id.toString(), c]));

    const decorated = items.map((q) => {
      const course = q.courseId
        ? coursesMap.get(q.courseId.toString())
        : undefined;
      const canEdit = this.canManageQuiz(course, user, q.creatorId);
      const { attemptAdmissionVersion, ...details } = q;
      const hasHistory =
        (attemptAdmissionVersion ?? 0) > 0 ||
        attemptedIds.has(String(q._id)) ||
        countsMap.has(String(q._id));
      return {
        ...details,
        ...(q.presentationVersion === 2
          ? {
              revision: q.revision ?? 0,
              contentEditState: quizContentEditState(q, hasHistory),
            }
          : {}),
        ...this.creatorDisplayNames(
          q.creatorId && creators.get(String(q.creatorId)),
        ),
        ...getQuizReleaseState(q),
        canEdit,
        canDelete:
          canEdit &&
          (user.role === 'admin' ||
            (!q.isPublished && !q.publishedAt && !hasHistory)),
        resultsReleaseMode: q.resultsReleaseMode ?? 'manual',
        reviewReleaseMode: q.reviewReleaseMode ?? 'manual',
        courseNameAr: q.courseNameAr || course?.nameAr || q.courseName,
        courseNameEn:
          q.courseNameEn ||
          course?.name ||
          (course as any)?.nameEn ||
          q.courseName,
        submissionsCount: countsMap.get(q._id.toString()) || 0,
      };
    });

    return createPaginatedResult(decorated, total, page, limit);
  }

  async findOne(id: string): Promise<QuizDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('معرف الاختبار غير صالح');
    }
    const quiz = await this.quizModel.findById(id);
    if (!quiz) {
      throw new NotFoundException('الاختبار غير موجود');
    }
    return quiz;
  }

  private canManageQuiz(
    course: { contentSupervisorId?: Types.ObjectId } | null | undefined,
    user: AuthenticatedUser,
    creatorId?: Types.ObjectId,
  ) {
    return (
      user.role === 'admin' ||
      Boolean(
        course &&
        canManageCourseContent(
          course,
          user,
          creatorId,
          PERMISSIONS.QUIZZES_WRITE,
        ),
      )
    );
  }

  private async managementCourse(
    quiz: Pick<QuizDocument, 'courseId' | 'creatorId'>,
    user: AuthenticatedUser,
    write = false,
  ) {
    if (user.role === 'admin') return null;
    const course = await this.courseModel
      .findById(quiz.courseId)
      .select('+contentSupervisorId')
      .lean();
    if (
      !canReadCourseContent(course, user) ||
      (write && !this.canManageQuiz(course, user, quiz.creatorId))
    ) {
      throw new ForbiddenException(
        'You cannot access this quiz for the requested operation',
      );
    }
    return course;
  }

  private logQuizChange(
    quiz: QuizDocument,
    user: AuthenticatedUser,
    action: string,
  ) {
    if (String(quiz.creatorId) === String(user._id)) return;
    this.logger.log(
      JSON.stringify({
        action,
        quizId: String(quiz._id),
        courseId: String(quiz.courseId),
        actorId: user._id,
        ownerId: quiz.creatorId,
      }),
    );
  }

  async getManagementQuiz(id: string, user: AuthenticatedUser) {
    return this.managementView(await this.findOne(id), user);
  }

  async assertSubmissionAccess(id: string, user: AuthenticatedUser) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('معرف الاختبار غير صالح');
    }
    const quiz = await this.quizModel
      .findById(id)
      .select('courseId creatorId')
      .lean();
    if (!quiz) throw new NotFoundException('الاختبار غير موجود');
    await this.managementCourse(quiz, user);
  }

  async getAttemptSummary(id: string, user: AuthenticatedUser) {
    await this.assertSubmissionAccess(id, user);
    const rows = await this.attemptModel.aggregate<{
      _id: string;
      count: number;
    }>([
      { $match: { quizId: new Types.ObjectId(id) } },
      {
        $group: {
          _id: {
            $cond: [
              {
                $and: [
                  { $eq: ['$status', 'in_progress'] },
                  { $ne: [{ $ifNull: ['$finalization', null] }, null] },
                ],
              },
              'finalizing',
              '$status',
            ],
          },
          count: { $sum: 1 },
        },
      },
    ]);
    const counts = new Map(rows.map((row) => [row._id, row.count]));
    return {
      started: rows.reduce((total, row) => total + row.count, 0),
      inProgress: counts.get('in_progress') ?? 0,
      finalizing: counts.get('finalizing') ?? 0,
      submitted: counts.get('submitted') ?? 0,
      timedOut: counts.get('timed_out') ?? 0,
      terminated: counts.get('terminated_by_exit') ?? 0,
    };
  }

  async managementView(quiz: QuizDocument, user: AuthenticatedUser) {
    const course = await this.managementCourse(quiz, user);
    const canEdit = this.canManageQuiz(course, user, quiz.creatorId);
    const creators = await this.loadQuizCreators(
      quiz.creatorId ? [String(quiz.creatorId)] : [],
    );
    const hasHistory =
      quiz.presentationVersion === 2
        ? await this.hasQuizAttemptHistory(quiz)
        : false;
    const canDelete =
      canEdit &&
      (user.role === 'admin' ||
        (!quiz.isPublished &&
          !quiz.publishedAt &&
          (quiz.presentationVersion === 2
            ? !hasHistory
            : !(await this.hasQuizAttemptHistory(quiz)))));
    const { attemptAdmissionVersion: _admissionVersion, ...details } =
      quiz.toObject();
    return {
      ...details,
      ...(quiz.presentationVersion === 2
        ? {
            revision: quiz.revision ?? 0,
            contentEditState: quizContentEditState(quiz, hasHistory),
          }
        : {}),
      ...this.creatorDisplayNames(
        quiz.creatorId && creators.get(String(quiz.creatorId)),
      ),
      canEdit,
      canDelete,
      ...getQuizReleaseState(quiz),
      resultsReleaseMode: quiz.resultsReleaseMode ?? 'manual',
      reviewReleaseMode: quiz.reviewReleaseMode ?? 'manual',
    };
  }

  private async loadQuizCreators(ids: string[]) {
    const validIds = ids.filter((id) => Types.ObjectId.isValid(id));
    if (!validIds.length) return new Map<string, StaffDisplayLike>();
    const users = await this.userModel
      .find({ _id: { $in: validIds }, role: { $in: ['staff', 'admin'] } })
      .select('name nameAr role staffType titlePrefix')
      .lean();
    return new Map(users.map((user) => [String(user._id), user]));
  }

  private creatorDisplayNames(creator?: StaffDisplayLike) {
    if (!creator) return {};
    return {
      creatorNameAr: formatStaffDisplayName(creator, 'ar'),
      creatorNameEn: formatStaffDisplayName(creator, 'en'),
    };
  }

  private validateReleaseSettings(
    quiz: Pick<
      QuizReleaseSettings,
      'endsAt' | 'resultsReleaseMode' | 'reviewReleaseMode'
    >,
  ): void {
    if (
      (quiz.resultsReleaseMode === 'after_close' ||
        quiz.reviewReleaseMode === 'after_close') &&
      (!quiz.endsAt || !Number.isFinite(new Date(quiz.endsAt).getTime()))
    ) {
      throw new BadRequestException(
        'Automatic release requires a valid quiz closing time / الإتاحة التلقائية تتطلب موعد إغلاق صالحاً للاختبار',
      );
    }
  }

  async update(
    id: string,
    user: AuthenticatedUser,
    dto: UpdateQuizDto,
  ): Promise<QuizDocument> {
    const quiz = await this.findOne(id);

    await this.managementCourse(quiz, user, true);

    await this.validateNotificationOptions(dto, quiz);
    if (quiz.presentationVersion === 2) {
      const updated = await this.updateBuilderDraft(quiz, user, dto);
      return this.afterQuizUpdate(quiz, updated, user);
    }
    if (dto.returnToDraft)
      throw new BadRequestException(
        'This action is available for Quiz Builder V2',
      );
    if (dto.questionMarkDefaults !== undefined)
      throw new BadRequestException(
        'Question mark defaults require Quiz Builder V2',
      );
    const comparableQuestions = (questions: QuizQuestion[]) =>
      JSON.stringify(
        questions.map(
          ({
            id,
            type,
            text,
            options,
            points,
            correctOptionIndex,
            explanation,
          }) => [
            id,
            type,
            text,
            options,
            points,
            correctOptionIndex,
            explanation || '',
          ],
        ),
      );
    const questionsChanged =
      dto.questions !== undefined &&
      comparableQuestions(dto.questions) !==
        comparableQuestions(quiz.questions ?? []);
    if (
      questionsChanged ||
      dto.questions?.some((q) => q.optionImages?.length)
    ) {
      this.validateLegacyQuestions(dto.questions);
    }
    const updatePayload: Record<string, any> = { ...dto };
    delete updatePayload.courseId;
    delete updatePayload.revision;
    delete updatePayload.returnToDraft;
    delete updatePayload.deliveryQuotas;
    if (!questionsChanged) delete updatePayload.questions;
    if (
      questionsChanged ||
      dto.randomizeQuestions !== undefined ||
      dto.mcqCount !== undefined ||
      dto.trueFalseCount !== undefined
    ) {
      const randomizeQuestions =
        dto.randomizeQuestions ?? quiz.randomizeQuestions;
      if (
        (questionsChanged ||
          Boolean(randomizeQuestions) !== Boolean(quiz.randomizeQuestions) ||
          (dto.mcqCount !== undefined && dto.mcqCount !== quiz.mcqCount) ||
          (dto.trueFalseCount !== undefined &&
            dto.trueFalseCount !== quiz.trueFalseCount)) &&
        (await this.attemptModel.exists({ quizId: quiz._id }))
      ) {
        throw new BadRequestException(
          'Questions and delivery mode cannot be changed after students start / لا يمكن تغيير الأسئلة بعد بدء الطلاب',
        );
      }
      updatePayload.totalMarks = validateRandomization({
        questions: dto.questions ?? quiz.questions,
        randomizeQuestions,
        mcqCount: dto.mcqCount ?? quiz.mcqCount ?? 5,
        trueFalseCount: dto.trueFalseCount ?? quiz.trueFalseCount ?? 5,
      });
      updatePayload.passingMarks = Math.max(
        1,
        Math.round(updatePayload.totalMarks * 0.5),
      );
    }

    const startsAtVal = dto.startsAt !== undefined ? dto.startsAt : dto.open_at;
    const endsAtVal = dto.endsAt !== undefined ? dto.endsAt : dto.close_at;

    if (
      startsAtVal &&
      new Date(startsAtVal).getTime() !==
        new Date(quiz.startsAt || 0).getTime() &&
      new Date(startsAtVal).getTime() < Date.now() - 5 * 60 * 1000
    ) {
      throw new BadRequestException(
        'لا يمكن تحديد موعد فتح الاختبار في وقت سابق لتاريخ ولحظة الآن',
      );
    }

    if (
      endsAtVal &&
      new Date(endsAtVal).getTime() !== new Date(quiz.endsAt || 0).getTime() &&
      new Date(endsAtVal).getTime() < Date.now()
    ) {
      throw new BadRequestException(
        'لا يمكن تحديد موعد إغلاق الاختبار في وقت سابق لتاريخ ولحظة الآن',
      );
    }

    if (startsAtVal !== undefined) {
      updatePayload.startsAt = startsAtVal ? new Date(startsAtVal) : undefined;
    }
    if (endsAtVal !== undefined) {
      updatePayload.endsAt = endsAtVal ? new Date(endsAtVal) : undefined;
    }
    if (dto.allowResume !== undefined) {
      updatePayload.allowResume = Boolean(dto.allowResume);
    }
    if (dto.allowReview !== undefined) {
      updatePayload.allowReview = Boolean(dto.allowReview);
    }
    if (dto.publishResults !== undefined) {
      updatePayload.publishResults = Boolean(dto.publishResults);
    }

    const effectiveStartsAt =
      updatePayload.startsAt !== undefined
        ? updatePayload.startsAt
        : quiz.startsAt;
    const effectiveEndsAt =
      endsAtVal !== undefined
        ? endsAtVal
          ? new Date(endsAtVal)
          : undefined
        : quiz.endsAt;
    const effectiveDuration =
      updatePayload.durationMinutes !== undefined
        ? Number(updatePayload.durationMinutes)
        : quiz.durationMinutes;

    this.validateReleaseSettings({
      endsAt: effectiveEndsAt,
      resultsReleaseMode: dto.resultsReleaseMode ?? quiz.resultsReleaseMode,
      reviewReleaseMode: dto.reviewReleaseMode ?? quiz.reviewReleaseMode,
    });

    if (effectiveStartsAt && effectiveEndsAt) {
      const s = new Date(effectiveStartsAt);
      const e = new Date(effectiveEndsAt);
      if (e <= s) {
        throw new BadRequestException(
          'موعد نهاية الاختبار يجب أن يكون بعد موعد البداية',
        );
      }
      const windowMinutes = (e.getTime() - s.getTime()) / (60 * 1000);
      if (windowMinutes < effectiveDuration) {
        throw new BadRequestException(
          `نافذة إتاحة الاختبار (${Math.round(windowMinutes)} دقيقة) يجب أن تكون كافية لمدة الاختبار على الأقل (${effectiveDuration} دقيقة)`,
        );
      }
    }

    const updated = await this.quizModel.findByIdAndUpdate(
      id,
      {
        $set: updatePayload,
        ...((dto.isPublished || quiz.isPublished) && !quiz.publishedAt
          ? { $min: { publishedAt: new Date() } }
          : {}),
      },
      { new: true },
    );
    if (!updated) {
      throw new ConflictException('The quiz changed. Reload and try again.');
    }
    if (endsAtVal && effectiveEndsAt) {
      await this.attemptModel.updateMany(
        {
          quizId: quiz._id,
          status: 'in_progress',
          finalization: { $exists: false },
          expiresAt: { $gt: effectiveEndsAt },
        },
        { $min: { expiresAt: effectiveEndsAt } },
      );
    }
    return this.afterQuizUpdate(quiz, updated, user);
  }

  private async afterQuizUpdate(
    quiz: QuizDocument,
    updated: QuizDocument,
    user: AuthenticatedUser,
  ) {
    if (this.cacheService) {
      await this.cacheService.del(`quiz:manifest:${String(quiz._id)}`);
    }

    if (!quiz.isPublished && updated.isPublished) {
      this.courseModel
        .findById(updated.courseId)
        .then((course) => {
          if (course) {
            this.sendQuizNotification(updated, course, user._id).catch((err) =>
              console.error('Failed to notify quiz publication:', err),
            );
          }
        })
        .catch((err) =>
          console.error('Error fetching course for quiz notification:', err),
        );
    }

    this.logQuizChange(quiz, user, 'quiz.update');
    if (quiz.isPublished || updated.isPublished) {
      this.realtime?.publish(`course-quizzes:${String(updated.courseId)}`);
      if (String(quiz.courseId) !== String(updated.courseId)) {
        this.realtime?.publish(`course-quizzes:${String(quiz.courseId)}`);
      }
    }
    return updated;
  }

  private async countDeletionRecords(
    quizId: QuizDocument['_id'],
    session: ClientSession | null = null,
  ) {
    const identity = { quizId };
    const attempts = await this.attemptModel
      .countDocuments(identity)
      .session(session);
    const submissions = await this.submissionModel
      .countDocuments(identity)
      .session(session);
    const active = await this.attemptModel
      .countDocuments({ ...identity, status: 'in_progress' })
      .session(session);
    return { attempts, submissions, active };
  }

  async deletionSummary(id: string, user: AuthenticatedUser) {
    const quiz = await this.findOne(id);
    await this.managementCourse(quiz, user, true);
    return this.countDeletionRecords(quiz._id);
  }

  async remove(
    id: string,
    user: AuthenticatedUser,
    confirmation: DeleteQuizDto = {},
  ): Promise<{ message: string }> {
    const quiz = await this.findOne(id);
    await this.managementCourse(quiz, user, true);
    await this.quizModel.db.transaction(async (session) => {
      const identity = { quizId: quiz._id };
      const records = await this.countDeletionRecords(quiz._id, session);
      const hasHistory =
        quiz.isPublished ||
        quiz.publishedAt ||
        (quiz.attemptAdmissionVersion ?? 0) > 0 ||
        records.attempts ||
        records.submissions;
      const confirmed =
        confirmation.attempts !== undefined &&
        confirmation.submissions !== undefined;
      if (records.active)
        throw new ConflictException({
          code: 'QUIZ_ACTIVE_ATTEMPTS',
          message: 'Wait until all attempts and submissions are complete',
        });
      if (hasHistory && (user.role !== 'admin' || !confirmed))
        throw new ConflictException(
          'Only administrators can permanently delete a quiz with history after confirming its records',
        );
      if (
        confirmed &&
        (confirmation.attempts !== records.attempts ||
          confirmation.submissions !== records.submissions)
      )
        throw new ConflictException({
          code: 'QUIZ_DELETE_COUNTS_CHANGED',
          message: 'The quiz records changed. Confirm the new counts.',
        });
      const deleted = await this.quizModel
        .findOneAndDelete({
          _id: quiz._id,
          ...(!hasHistory
            ? { isPublished: { $ne: true }, publishedAt: null }
            : {}),
          ...('updatedAt' in quiz ? { updatedAt: quiz.updatedAt } : {}),
          ...(quiz.revision !== undefined ? { revision: quiz.revision } : {}),
        })
        .session(session);
      if (!deleted)
        throw new ConflictException('The quiz changed. Reload and try again.');
      if (records.attempts)
        await this.attemptModel.deleteMany(identity).session(session);
      if (records.submissions)
        await this.submissionModel.deleteMany(identity).session(session);
    });
    this.logQuizChange(quiz, user, 'quiz.delete');
    if (quiz.isPublished)
      this.realtime?.publish(`course-quizzes:${String(quiz.courseId)}`);

    if (this.cacheService) {
      await this.cacheService.del(`quiz:manifest:${id}`);
    }

    return { message: 'تم حذف الاختبار بنجاح' };
  }

  async getSubmissions(
    quizId: string,
    user?: AuthenticatedUser,
  ): Promise<
    Array<{
      _id: unknown;
      quizId: unknown;
      courseId: unknown;
      studentId: unknown;
      studentCode: string;
      studentName: string;
      studentNameAr?: string;
      studentNameEn?: string;
      score: number;
      totalMarks: number;
      percentage: number;
      isPassed: boolean;
      submittedAt: Date;
      startedAt?: Date;
      durationSeconds?: number;
      answers?: SubmittedAnswer[];
      assignedQuestions?: Quiz['questions'];
    }>
  > {
    const quiz = await this.findOne(quizId);
    if (user) await this.managementCourse(quiz, user);
    const submissions = await this.submissionModel
      .find({ quizId: new Types.ObjectId(quizId) })
      .sort({ submittedAt: -1 })
      .lean();

    if (submissions.length === 0) return [];

    const studentCodes = Array.from(
      new Set(submissions.map((s) => s.studentCode).filter(Boolean)),
    );
    const profiles = await this.studentProfileModel
      .find({ studentCode: { $in: studentCodes } })
      .select('studentCode fullName fullNameAr fullNameEn')
      .lean();
    const profileMap = new Map(profiles.map((p) => [p.studentCode, p]));

    const attempts = quiz.randomizeQuestions
      ? await this.attemptModel
          .find({
            quizId: quiz._id,
            studentId: {
              $in: submissions.map((submission) => submission.studentId),
            },
          })
          .select('studentId assignedQuestions')
          .lean()
      : [];
    const questionsByStudent = new Map(
      attempts.map((attempt) => [
        String(attempt.studentId),
        attempt.assignedQuestions,
      ]),
    );
    return submissions.map((sub) => {
      const profile = profileMap.get(sub.studentCode);
      const studentNameAr =
        sub.studentNameAr ||
        profile?.fullNameAr ||
        profile?.fullName ||
        sub.studentName;
      const studentNameEn =
        profile?.fullNameEn || profile?.fullName || sub.studentName;
      return {
        ...sub,
        ...(quiz.randomizeQuestions
          ? { assignedQuestions: questionsByStudent.get(String(sub.studentId)) }
          : {}),
        studentNameAr,
        studentNameEn,
      };
    });
  }

  async exportQuizAnalysis(quizId: string, user: AuthenticatedUser) {
    const quiz = await this.findOne(quizId);
    const submissions = await this.getSubmissions(quizId, user);
    const attempts = await this.attemptModel
      .find({ quizId: quiz._id })
      .select(
        'studentId startedAt instructionsOpenedAt submittedAt status exitCount activityReopens activityEvents',
      )
      .lean();
    const submittedByStudent = new Map(
      submissions.map((submission) => [
        String(submission.studentId),
        submission,
      ]),
    );
    const unfinishedStudentIds = attempts
      .map(({ studentId }) => studentId)
      .filter((studentId) => !submittedByStudent.has(String(studentId)));
    const profiles = unfinishedStudentIds.length
      ? await this.studentProfileModel
          .find({ userId: { $in: unfinishedStudentIds } })
          .select('userId studentCode fullNameAr fullNameEn fullName')
          .lean()
      : [];
    const profilesByStudent = new Map(
      profiles.map((profile) => [String(profile.userId), profile]),
    );
    const attemptRows: QuizAttemptAnalysisRow[] = attempts.map((attempt) => {
      const studentId = String(attempt.studentId);
      const submission = submittedByStudent.get(studentId);
      submittedByStudent.delete(studentId);
      const profile = profilesByStudent.get(studentId);
      return {
        ...attempt,
        studentCode: submission?.studentCode ?? profile?.studentCode,
        studentName:
          submission?.studentNameAr ??
          profile?.fullNameAr ??
          submission?.studentNameEn ??
          profile?.fullNameEn ??
          profile?.fullName,
        submittedAt: submission?.submittedAt ?? attempt.submittedAt,
      };
    });
    for (const submission of submittedByStudent.values()) {
      attemptRows.push({
        studentCode: submission.studentCode,
        studentName: submission.studentNameAr || submission.studentName,
        startedAt: submission.startedAt,
        submittedAt: submission.submittedAt,
        status: 'submitted',
      });
    }

    return this.excelService.generateQuizAnalysisExcel(
      quiz,
      submissions,
      quiz.presentationVersion === 2
        ? await analyzeQuiz(
            quiz.questions,
            submissions,
            await this.countEligibleStudents(quiz),
            true,
          )
        : undefined,
      attemptRows,
    );
  }

  async getQuizAnalytics(quizId: string, user: AuthenticatedUser) {
    const quiz = await this.findOne(quizId);
    await this.managementCourse(quiz, user);
    const eligibleStudents = await this.countEligibleStudents(quiz);
    const submissions = this.submissionModel
      .find({ quizId: quiz._id })
      .select('score percentage isPassed answers')
      .lean()
      .cursor({ batchSize: 200 });
    return analyzeQuiz(
      quiz.questions,
      submissions,
      eligibleStudents,
      quiz.randomizeQuestions || quiz.presentationVersion === 2,
    );
  }

  private async countEligibleStudents(
    quiz: QuizDocument,
  ): Promise<number | undefined> {
    if (!quiz.academicYear || !quiz.semester) return undefined;
    const result = await this.registrationModel
      .aggregate<{ count: number }>([
        {
          $match: {
            academicYear: quiz.academicYear,
            semester: quiz.semester,
            status: { $in: ['approved', 'registered', 'confirmed'] },
            courses: { $in: [quiz.courseCode, String(quiz.courseId)] },
          },
        },
        { $group: { _id: '$studentId' } },
        {
          $lookup: {
            from: this.studentProfileModel.collection.name,
            localField: '_id',
            foreignField: 'userId',
            pipeline: [
              { $match: { isBlocked: true } },
              { $project: { _id: 1 } },
            ],
            as: 'blocked',
          },
        },
        { $match: { 'blocked.0': { $exists: false } } },
        { $count: 'count' },
      ])
      .option({ maxTimeMS: 4000 });
    return result[0]?.count ?? 0;
  }

  // ─── Question Import & Template ───────────────────────────────────

  async parseQuestionsFile(buffer: Buffer, originalFilename: string) {
    return this.excelService.parseQuestionsFile(buffer, originalFilename);
  }

  async generateQuestionsTemplate(format: 'xlsx' | 'csv' = 'xlsx', v2 = false) {
    return this.excelService.generateSampleTemplate(format, v2);
  }

  // ─── Student Operations ───────────────────────────────────────────

  private async registeredQuizCourses(studentUserObjectId: Types.ObjectId) {
    // 1. Find registered courses for current term (project only courses field)
    const registrations = await this.registrationModel
      .find({
        studentId: studentUserObjectId,
        status: {
          $in: ['approved', 'registered', 'confirmed'],
        } as QueryFilter<CourseRegistrationDocument>['status'],
      })
      .select('courses')
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();

    const registeredCodes = new Set<string>();
    for (const reg of registrations) {
      for (const c of reg.courses || []) {
        if (typeof c === 'string') {
          registeredCodes.add(c.toUpperCase());
        }
      }
    }

    if (registeredCodes.size === 0) {
      return [];
    }

    const rawCodes = Array.from(registeredCodes);
    const validObjectIds = rawCodes
      .filter((code) => Types.ObjectId.isValid(code))
      .map((id) => new Types.ObjectId(id));

    const courseFilter =
      validObjectIds.length > 0
        ? {
            $or: [
              { code: { $in: rawCodes } },
              { _id: { $in: validObjectIds } },
            ],
            isActive: true,
          }
        : {
            code: { $in: rawCodes },
            isActive: true,
          };

    return this.courseModel.find(courseFilter).select('_id').lean();
  }

  private async assertQuizEnrollment(
    courseId: Types.ObjectId,
    studentId: Types.ObjectId,
  ) {
    const courses = await this.registeredQuizCourses(studentId);
    if (!courses.some((course) => String(course._id) === String(courseId))) {
      throw new ForbiddenException(
        'The quiz is outside your registered courses',
      );
    }
  }

  async getRealtimeCourseIds(studentId: string) {
    const courses = await this.registeredQuizCourses(
      new Types.ObjectId(studentId),
    );
    return courses.map(({ _id }) => String(_id));
  }

  async getStudentQuizzes(studentUserId: string) {
    if (!Types.ObjectId.isValid(studentUserId)) return [];
    const studentUserObjectId = new Types.ObjectId(studentUserId);
    const registeredCourses =
      await this.registeredQuizCourses(studentUserObjectId);
    if (registeredCourses.length === 0) {
      return [];
    }

    const courseObjectIds = registeredCourses.map((c) => c._id);

    // 2. Find published quizzes for these courses
    const quizzes = await this.quizModel
      .find({
        courseId: { $in: courseObjectIds },
        isPublished: true,
      })
      .select(
        '_id title titleAr description courseId courseCode courseName courseNameAr courseNameEn creatorName academicYear semester isPublished durationMinutes totalMarks passingMarks startsAt endsAt allowResume allowReview publishResults resultsReleaseMode reviewReleaseMode randomizeQuestions mcqCount trueFalseCount presentationVersion deliveryQuotas questions.id',
      )
      .sort({ createdAt: -1 })
      .lean();

    if (quizzes.length === 0) return [];

    // 3. Find student's submissions and active attempts in parallel with narrow projections
    const quizIds = quizzes.map((q) => q._id);
    const [submissions, attempts] = await Promise.all([
      measureDatabaseStage('quiz.list.submissions', () =>
        this.submissionModel
          .find({
            quizId: { $in: quizIds },
            studentId: studentUserObjectId,
          })
          .select(
            'quizId score totalMarks percentage isPassed submittedAt durationSeconds',
          )
          .lean(),
      ),
      this.attemptModel
        .find({
          quizId: { $in: quizIds },
          studentId: studentUserObjectId,
        })
        .select(
          'quizId status expiresAt activeDevice finalization.status strictExitLimit',
        )
        .lean(),
    ]);

    const submissionsMap = new Map(
      submissions.map((s) => [s.quizId.toString(), s]),
    );
    const attemptsMap = new Map(attempts.map((a) => [a.quizId.toString(), a]));

    const profile = await this.submissionProfile(studentUserId);
    const nowMs = Date.now();
    const policyByTerm = new Map<string, Promise<boolean>>();
    return Promise.all(
      quizzes.map(async (quiz) => {
        const qIdStr = quiz._id.toString();
        const submission = submissionsMap.get(qIdStr);
        const attempt = attemptsMap.get(qIdStr);
        const startsAtMs = quiz.startsAt
          ? new Date(quiz.startsAt).getTime()
          : 0;
        const isStarted = !startsAtMs || startsAtMs <= nowMs;
        const release = getQuizReleaseState(quiz, nowMs);
        const { isEnded } = release;
        const term = `${quiz.academicYear ?? ''}:${quiz.semester ?? ''}`;
        if (!policyByTerm.has(term))
          policyByTerm.set(
            term,
            canViewAdmissionResult(
              this.quizModel.db,
              profile,
              'quiz',
              quiz.academicYear,
              quiz.semester,
            ),
          );
        const allowed = await policyByTerm.get(term)!;
        const resultsAvailable = release.resultsAvailable && allowed;
        const reviewAvailable = release.reviewAvailable && allowed;
        const isOpen = isStarted && !isEnded;

        return {
          _id: quiz._id,
          title: quiz.title,
          titleAr: quiz.titleAr,
          description: quiz.description,
          courseId: quiz.courseId,
          courseCode: quiz.courseCode,
          courseName: quiz.courseName,
          courseNameAr: quiz.courseNameAr,
          courseNameEn: quiz.courseNameEn,
          creatorName: quiz.creatorName,
          durationMinutes: quiz.durationMinutes,
          totalMarks: quiz.totalMarks,
          passingMarks: quiz.passingMarks,
          presentationVersion: quiz.presentationVersion,
          questionsCount: quiz.randomizeQuestions
            ? quiz.presentationVersion === 2
              ? (quiz.deliveryQuotas ?? []).reduce(
                  (count, quota) => count + quota.count,
                  0,
                )
              : (quiz.mcqCount ?? 5) + (quiz.trueFalseCount ?? 5)
            : quiz.questions?.length || 0,
          startsAt: quiz.startsAt,
          endsAt: quiz.endsAt,
          allowResume: quiz.allowResume !== false,
          canResumeAttempt:
            attempt?.status === 'in_progress' &&
            !attempt.finalization &&
            attemptDeadline(quiz, attempt) > nowMs &&
            attempt.strictExitLimit !== 1,
          isFinalizing: Boolean(attempt?.finalization && !submission),
          allowReview: Boolean(quiz.allowReview ?? true),
          resultsReleaseMode: quiz.resultsReleaseMode ?? 'manual',
          reviewReleaseMode: quiz.reviewReleaseMode ?? 'manual',
          publishResults: resultsAvailable,
          provisional: profile?.officialEnrollmentStatus === 'PROVISIONAL',
          canReview: reviewAvailable && Boolean(submission),
          isOpen,
          isEnded,
          isSubmitted: Boolean(submission),
          attemptExpiresAt:
            attempt?.status === 'in_progress' && !attempt.finalization
              ? new Date(attemptDeadline(quiz, attempt))
              : undefined,
          attemptDevice:
            quiz.allowResume !== false &&
            attempt?.status === 'in_progress' &&
            !attempt.finalization &&
            attemptDeadline(quiz, attempt) > nowMs
              ? attempt.activeDevice
              : undefined,
          attemptStatus:
            attempt?.finalization?.status ??
            (attempt?.status === 'in_progress' &&
            attemptDeadline(quiz, attempt) <= nowMs
              ? 'timed_out'
              : attempt?.status),
          submission: submission
            ? {
                score: resultsAvailable ? submission.score : undefined,
                totalMarks: submission.totalMarks,
                percentage: resultsAvailable
                  ? submission.percentage
                  : undefined,
                isPassed: resultsAvailable ? submission.isPassed : undefined,
                submittedAt: submission.submittedAt,
                durationSeconds: submission.durationSeconds,
              }
            : undefined,
        };
      }),
    );
  }

  async getQuizForTaking(quizId: string, studentUserId: string) {
    const studentUserObjectId = new Types.ObjectId(studentUserId);

    const [quiz, existing, profile] = await Promise.all([
      this.findOne(quizId),
      this.submissionModel.findOne({
        quizId: new Types.ObjectId(quizId),
        studentId: studentUserObjectId,
      }),
      this.studentProfileModel
        .findOne({ userId: studentUserObjectId })
        .select('isBlocked')
        .lean(),
    ]);

    if (profile?.isBlocked) {
      throw new ForbiddenException(
        'عفواً، لا يمكنك الوصول للاختبار نظراً لحجب الحساب لعدم سداد المصروفات الدراسية. يرجى مراجعة شؤون الطلاب وإدارة المعهد.',
      );
    }

    if (!quiz.isPublished) {
      throw new ForbiddenException('هذا الاختبار غير متاح حالياً');
    }

    const now = new Date();
    if (quiz.startsAt && new Date(quiz.startsAt) > now) {
      throw new ForbiddenException('لم يبدأ موعد الاختبار بعد');
    }
    if (quiz.endsAt && new Date(quiz.endsAt) <= now) {
      throw new ForbiddenException('انتهى موعد تقديم الاختبار');
    }

    // Check if already submitted
    if (existing) {
      throw new ConflictException('لقد قمت بتقديم هذا الاختبار بالفعل');
    }

    if (quiz.presentationVersion === 2) {
      await this.assertQuizEnrollment(quiz.courseId, studentUserObjectId);
      throw new ConflictException({
        code: 'QUIZ_CLIENT_UPDATE_REQUIRED',
        message: 'Reload the quiz page to start your attempt',
      });
    }
    if (quiz.randomizeQuestions || quiz.allowResume === false) {
      return (await this.startQuizAttempt(quizId, studentUserId)).quiz;
    }
    await this.assertQuizEnrollment(quiz.courseId, studentUserObjectId);
    const quizDurationSeconds = Math.max(60, (quiz.durationMinutes || 30) * 60);
    if (this.cacheService) {
      return this.cacheService.wrap(
        `quiz:manifest:${quizId}`,
        () => Promise.resolve(this.sanitizeQuiz(quiz)),
        quizDurationSeconds,
        { coalesce: true },
      );
    }

    return this.sanitizeQuiz(quiz);
  }

  /**
   * Start / resume quiz attempt with server-enforced countdown timer and anti-cheat session security.
   */
  async startQuizAttempt(
    quizId: string,
    studentUserId: string,
    clientId?: string,
    userAgent?: string,
    attemptProtocol?: 2,
    instructionsElapsedMs?: number,
    receivedAt?: Date,
  ): Promise<{
    quiz: ReturnType<QuizzesService['sanitizeQuiz']>;
    attemptId: QuizAttemptDocument['_id'];
    startedAt: Date;
    expiresAt: Date;
    serverTime: Date;
    remainingSeconds: number;
    allowResume: boolean;
    draftAnswers: { questionId: string; selectedOptionIndex: number }[];
    isResumed: boolean;
    previousDevice?: QuizAttemptDevice;
    strictExitLimit?: number;
    draftRevision?: number;
  }> {
    if (attemptProtocol === 2 && !clientId)
      throw new BadRequestException('A quiz browser identifier is required');
    const studentUserObjectId = new Types.ObjectId(studentUserId);

    const [quiz, profile] = await Promise.all([
      this.findOne(quizId),
      this.studentProfileModel
        .findOne({ userId: studentUserObjectId })
        .select('isBlocked')
        .lean(),
    ]);

    if (profile?.isBlocked) {
      throw new ForbiddenException(
        'عفواً، لا يمكنك خوض الاختبار نظراً لحجب الحساب لعدم سداد المصروفات الدراسية. يرجى مراجعة شؤون الطلاب وإدارة المعهد.',
      );
    }

    if (
      quiz.presentationVersion === 2 &&
      (!quiz.isPublished ||
        (quiz.startsAt && quiz.startsAt.getTime() > Date.now()) ||
        (quiz.endsAt && quiz.endsAt.getTime() <= Date.now()))
    ) {
      throw new ForbiddenException({
        code: 'QUIZ_UNAVAILABLE',
        message: 'This quiz is unavailable right now',
      });
    }

    if (!quiz.isPublished) {
      throw new ForbiddenException('هذا الاختبار غير متاح حالياً');
    }

    const now = Date.now();
    if (quiz.startsAt && new Date(quiz.startsAt).getTime() > now) {
      throw new ForbiddenException('لم يبدأ موعد الاختبار بعد');
    }
    if (quiz.endsAt && new Date(quiz.endsAt).getTime() <= now) {
      throw new ForbiddenException('انتهى موعد تقديم الاختبار');
    }
    const identity = { quizId: quiz._id, studentId: studentUserObjectId };
    const [, existingSubmission, existingAttempt] = await Promise.all([
      measureDatabaseStage('quiz.start.enrollment', () =>
        this.assertQuizEnrollment(quiz.courseId, studentUserObjectId),
      ),
      this.submissionModel.exists(identity),
      this.attemptModel.findOne(identity),
    ]);
    if (existingSubmission) {
      throw new ConflictException('لقد قمت بتقديم هذا الاختبار بالفعل');
    }

    let attempt = existingAttempt;

    if (attempt) {
      if (attempt.finalization && attempt.status === 'in_progress') {
        await this.autoSubmitAttempt(
          quiz,
          attempt,
          studentUserId,
          attempt.finalization.status,
        );
        throw new ConflictException('Quiz attempt already submitted');
      }
      if (
        attempt.status === 'submitted' ||
        attempt.status === 'terminated_by_exit'
      ) {
        throw new ForbiddenException(
          'تم إنهاء جلسة هذا الاختبار مسبقاً ولا يمكن الدخول مجدداً',
        );
      }

      if (attempt.status === 'timed_out') {
        throw new ForbiddenException('انتهى الوقت المخصص للاختبار مسبقاً');
      }

      if (attempt.status === 'in_progress') {
        if (
          attempt.strictExitLimit === 1 &&
          attempt.activeClientId !== clientId
        ) {
          throw new ConflictException({
            code: 'QUIZ_STRICT_SESSION_LOCKED',
            message: 'This quiz is active in the browser that started it',
          });
        }
        if (quiz.allowResume === false && (attempt.exitCount || 0) >= 2) {
          // Strict anti-cheat: terminated only when max allowed violations (>= 2) exceeded
          await this.autoSubmitAttempt(
            quiz,
            attempt,
            studentUserId,
            'terminated_by_exit',
          );
          throw new ForbiddenException(
            'تم إنهاء محاولة هذا الاختبار بسبب تكرار مغادرة الصفحة ولا يمكن استئنافه (وضع الاختبار المشدد)',
          );
        }

        // Calculate server-side remaining time
        const expiry = attemptDeadline(quiz, attempt);
        const resumedAt = Date.now();

        if (resumedAt >= expiry) {
          if (resumedAt >= expiry + QUIZ_TIMEOUT_GRACE_MS)
            await this.autoSubmitAttempt(
              quiz,
              attempt,
              studentUserId,
              'timed_out',
            );
          throw new ForbiddenException(
            'انتهى الوقت المخصص للاختبار وتم حفظ إجاباتك تلقائياً',
          );
        }

        let previousDevice: QuizAttemptDevice | undefined;
        const resumable =
          attempt.strictExitLimit !== 1 && quiz.allowResume !== false;
        const handoff =
          resumable && Boolean(clientId) && attempt.activeClientId !== clientId;
        if (resumable && clientId) {
          // The pre-update snapshot contains exactly the draft that won the race
          // with the handoff and identifies the previous owner.
          const previous = await this.attemptModel.findOneAndUpdate(
            {
              _id: attempt._id,
              status: 'in_progress',
              finalization: { $exists: false },
              expiresAt: { $gt: new Date(resumedAt) },
              ...activeQuizClient(attempt.activeClientId),
            },
            {
              $set: {
                activeClientId: clientId,
                activeDevice: quizDevice(userAgent),
                lastActiveAt: new Date(resumedAt),
              },
              ...(handoff
                ? {
                    $unset: { draftRevision: 1 },
                    $inc: { activityReopens: 1 },
                  }
                : {}),
            },
            { new: false },
          );
          if (!previous) throw new ConflictException('Quiz attempt is closed');
          if (previous.activeClientId && previous.activeClientId !== clientId)
            previousDevice = previous.activeDevice ?? 'unknown';
          attempt = previous;
        } else {
          attempt.lastActiveAt = new Date(resumedAt);
          await attempt.save();
        }

        const cleanDraftAnswers = (attempt.draftAnswers || []).filter(
          (a) =>
            a &&
            typeof a.questionId === 'string' &&
            a.questionId.trim().length > 0 &&
            typeof a.selectedOptionIndex === 'number' &&
            a.selectedOptionIndex >= 0,
        );

        const resumeDelayMs = Math.max(
          0,
          expiry + QUIZ_TIMEOUT_GRACE_MS - Date.now(),
        );
        if (this.queueService) {
          this.queueService
            .add(
              'quiz-queue',
              'auto-submit',
              {
                attemptId: attempt._id.toString(),
                quizId: quiz._id.toString(),
                studentId: studentUserId,
              },
              undefined,
              {
                delay: resumeDelayMs,
                jobId: `quiz-autosubmit-${attempt._id.toString()}`,
              },
            )
            .catch((err) =>
              console.error(
                'Failed to schedule quiz auto-submit delayed job on resume:',
                err,
              ),
            );
        }

        const serverTime = new Date();
        return {
          quiz: this.sanitizeQuiz(quiz, attempt),
          attemptId: attempt._id,
          startedAt: attempt.startedAt,
          expiresAt: new Date(expiry),
          serverTime,
          remainingSeconds: Math.max(
            0,
            Math.ceil((expiry - serverTime.getTime()) / 1000),
          ),
          allowResume: resumable,
          draftAnswers: cleanDraftAnswers,
          isResumed: true,
          previousDevice,
          strictExitLimit: attempt.strictExitLimit,
          draftRevision: handoff ? undefined : attempt.draftRevision,
        };
      }
    }

    // New attempt creation
    const strictExitLimit = quiz.allowResume === false ? 1 : undefined;
    if (
      (quiz.presentationVersion === 2 || strictExitLimit === 1) &&
      (attemptProtocol !== 2 || !clientId)
    ) {
      throw new ConflictException({
        code: 'QUIZ_CLIENT_UPDATE_REQUIRED',
        message: 'Reload the quiz page before starting this attempt',
      });
    }
    const durationMs = (quiz.durationMinutes || 15) * 60 * 1000;
    const startedAt = Date.now();
    const targetExpireMs = startedAt + durationMs;
    const effectiveExpireMs = quiz.endsAt
      ? Math.min(targetExpireMs, new Date(quiz.endsAt).getTime())
      : targetExpireMs;
    const expiresAt = new Date(effectiveExpireMs);
    if (effectiveExpireMs <= startedAt)
      throw new ForbiddenException('Quiz attempt is closed');

    attempt = new this.attemptModel({
      assignedQuestions: selectAttemptQuestions(quiz),
      quizId: quiz._id,
      courseId: quiz.courseId,
      studentId: studentUserObjectId,
      startedAt: new Date(startedAt),
      ...(instructionsElapsedMs !== undefined
        ? {
            instructionsOpenedAt: new Date(
              Math.min(receivedAt?.getTime() ?? startedAt, startedAt) -
                instructionsElapsedMs,
            ),
            activityEvents: [],
            activityReopens: 0,
          }
        : {}),
      expiresAt,
      status: 'in_progress',
      allowResume: quiz.allowResume !== false,
      draftAnswers: [],
      exitCount: 0,
      lastActiveAt: new Date(startedAt),
      strictExitLimit,
      ...((quiz.allowResume !== false || strictExitLimit === 1) && clientId
        ? {
            activeClientId: clientId,
            activeDevice: quizDevice(userAgent),
          }
        : {}),
    });

    try {
      const newAttempt = attempt;
      const key = [
        quiz._id,
        quiz.revision,
        'updatedAt' in quiz ? Number(quiz.updatedAt) : 0,
      ].join(':');
      await measureDatabaseStage('quiz.start.admission', () =>
        process.env.QUIZ_BATCH_ADMISSION === 'true'
          ? this.admissions.add(key, { quiz, attempt: newAttempt })
          : this.commitAdmissions(quiz, [newAttempt]),
      );
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        return this.startQuizAttempt(
          quizId,
          studentUserId,
          clientId,
          userAgent,
          attemptProtocol,
          instructionsElapsedMs,
          receivedAt,
        );
      }
      throw error;
    }
    this.metricsService?.updateActiveQuizAttempts(1);
    this.realtime?.publish(`quiz:${String(quiz._id)}`);

    const initialDelayMs = Math.max(
      0,
      expiresAt.getTime() + QUIZ_TIMEOUT_GRACE_MS - Date.now(),
    );
    if (this.queueService) {
      this.queueService
        .add(
          'quiz-queue',
          'auto-submit',
          {
            attemptId: attempt._id.toString(),
            quizId: quiz._id.toString(),
            studentId: studentUserId,
          },
          undefined,
          {
            delay: initialDelayMs,
            jobId: `quiz-autosubmit-${attempt._id.toString()}`,
          },
        )
        .catch((err) =>
          console.error(
            'Failed to schedule quiz auto-submit delayed job on create:',
            err,
          ),
        );
    }

    const serverTime = new Date();
    return {
      quiz: this.sanitizeQuiz(quiz, attempt),
      attemptId: attempt._id,
      startedAt: attempt.startedAt,
      expiresAt: attempt.expiresAt,
      serverTime,
      remainingSeconds: Math.max(
        0,
        Math.ceil((effectiveExpireMs - serverTime.getTime()) / 1000),
      ),
      allowResume: quiz.allowResume !== false,
      draftAnswers: [],
      isResumed: false,
      strictExitLimit,
    };
  }

  async getAttemptStatus(
    quizId: string,
    studentUserId: string,
    clientId?: string,
  ) {
    if (!Types.ObjectId.isValid(quizId))
      throw new BadRequestException('Invalid quiz ID');
    const [quiz, attempt] = await Promise.all([
      this.quizModel.findById(quizId).select('isPublished endsAt').lean(),
      this.attemptModel
        .findOne({
          quizId: new Types.ObjectId(quizId),
          studentId: new Types.ObjectId(studentUserId),
        })
        .select(
          'status expiresAt activeClientId activeDevice finalization.status',
        )
        .lean(),
    ]);
    const serverTime = new Date();
    const expiresAt =
      attempt && quiz ? new Date(attemptDeadline(quiz, attempt)) : undefined;
    if (attempt?.activeClientId && attempt.activeClientId !== clientId)
      return {
        state: 'moved',
        activeDevice: attempt.activeDevice,
        serverTime,
        expiresAt,
      };
    if (attempt?.finalization)
      return { state: 'finalizing', serverTime, expiresAt };
    const state =
      quiz?.isPublished &&
      attempt?.status === 'in_progress' &&
      !attempt.finalization &&
      expiresAt &&
      expiresAt > serverTime
        ? 'active'
        : 'closed';
    return { state, serverTime, expiresAt, attemptStatus: attempt?.status };
  }

  /**
   * Save student's answer draft to the server attempt document.
   */
  async saveDraft(
    quizId: string,
    studentUserId: string,
    dto: SaveQuizDraftDto,
    now = new Date(),
  ) {
    const quizObjectId = new Types.ObjectId(quizId);
    const acceptsDraft = await measureDatabaseStage(
      'quiz.draft.availability',
      () =>
        this.quizModel.exists({
          _id: quizObjectId,
          isPublished: true,
          $or: [{ endsAt: null }, { endsAt: { $gte: now } }],
        }),
    );
    if (!acceptsDraft) return { success: false };
    const cleanAnswers = (dto.answers || []).filter(
      (a) =>
        a &&
        typeof a.questionId === 'string' &&
        a.questionId.trim().length > 0 &&
        typeof a.selectedOptionIndex === 'number' &&
        a.selectedOptionIndex >= 0,
    );

    const updated = await measureDatabaseStage('quiz.draft.persist', () =>
      this.attemptModel.findOneAndUpdate(
        {
          quizId: quizObjectId,
          studentId: new Types.ObjectId(studentUserId),
          status: 'in_progress',
          finalization: { $exists: false },
          expiresAt: { $gte: now },
          ...activeQuizClient(dto.clientId),
          ...(dto.draftRevision === undefined
            ? { draftRevision: { $exists: false } }
            : {}),
        },
        dto.draftRevision === undefined
          ? { $set: { draftAnswers: cleanAnswers, lastActiveAt: now } }
          : [
              {
                $set: {
                  ...versionedQuizDraft(cleanAnswers, dto.draftRevision),
                  lastActiveAt: now,
                },
              },
            ],
        {
          returnDocument: 'after',
          updatePipeline: dto.draftRevision !== undefined,
          projection: { _id: 1 },
        },
      ),
    );

    if (!updated) {
      return { success: false, message: 'لا توجد جلسة اختبار نشطة' };
    }

    return { success: true, savedAt: now };
  }

  async recordAttemptActivity(
    quizId: string,
    studentId: string,
    dto: RecordQuizActivityDto,
  ) {
    if (!Types.ObjectId.isValid(quizId)) return;
    const recent = new Date(Date.now() - QUIZ_ACTIVITY_REPLAY_MS);
    const incoming = [
      ...new Map(
        dto.events.map((event) => [
          event.id.toLowerCase(),
          { id: event.id.toLowerCase(), kind: event.kind },
        ]),
      ).values(),
    ];
    // Keep the earliest accepted entries. Retries and overlapping batches
    // preserve the existing events and cannot add a duplicate ID.
    await this.attemptModel.updateOne(
      {
        _id: new Types.ObjectId(dto.attemptId),
        quizId: new Types.ObjectId(quizId),
        studentId: new Types.ObjectId(studentId),
        expiresAt: { $gte: recent },
        $or: [
          { submittedAt: { $exists: false } },
          { submittedAt: { $gte: recent } },
        ],
      },
      [
        {
          $set: {
            activityEvents: {
              $let: {
                vars: { previous: { $ifNull: ['$activityEvents', []] } },
                in: {
                  $slice: [
                    {
                      $concatArrays: [
                        '$$previous',
                        {
                          $filter: {
                            input: { $literal: incoming },
                            as: 'event',
                            cond: {
                              $not: [{ $in: ['$$event.id', '$$previous.id'] }],
                            },
                          },
                        },
                      ],
                    },
                    QUIZ_ACTIVITY_MAX_EVENTS,
                  ],
                },
              },
            },
          },
        },
      ],
      { updatePipeline: true, timestamps: false },
    );
  }

  /** Record window exit, blur, or tab switch during a quiz attempt. */
  async recordExit(
    quizId: string,
    studentUserId: string,
    dto: ExitQuizAttemptDto,
    receivedAt = new Date(),
  ) {
    const quiz = await this.findOne(quizId);
    if (quiz.isPublished === false || (quiz.endsAt && receivedAt > quiz.endsAt))
      return { handled: false };
    const attempt = await this.attemptModel.findOne({
      quizId: new Types.ObjectId(quizId),
      studentId: new Types.ObjectId(studentUserId),
      status: 'in_progress',
      expiresAt: { $gte: receivedAt },
      ...activeQuizClient(dto.clientId),
    });

    if (!attempt || attempt.finalization) {
      return { handled: false };
    }

    const cleanAnswers = (dto.answers || []).filter(
      (a) =>
        a &&
        typeof a.questionId === 'string' &&
        a.questionId.trim().length > 0 &&
        typeof a.selectedOptionIndex === 'number' &&
        a.selectedOptionIndex >= 0,
    );

    const attemptFilter = {
      _id: attempt._id,
      status: 'in_progress' as const,
      finalization: { $exists: false },
      expiresAt: { $gte: receivedAt },
      ...activeQuizClient(dto.clientId),
    };
    const strictExitLimit = attempt.strictExitLimit ?? 2;
    const draftUpdate =
      dto.answers && dto.draftRevision !== undefined
        ? versionedQuizDraft(cleanAnswers, dto.draftRevision)
        : cleanAnswers.length > 0
          ? { draftAnswers: latestQuizAnswers(cleanAnswers) }
          : {};
    if (strictExitLimit === 1 || quiz.allowResume === false) {
      const updated = await this.attemptModel.findOneAndUpdate(
        attemptFilter,
        [
          {
            $set: {
              exitCount: { $add: [{ $ifNull: ['$exitCount', 0] }, 1] },
              lastActiveAt: receivedAt,
              ...draftUpdate,
            },
          },
          {
            $set: {
              finalization: {
                $cond: [
                  dto.reason === 'force_terminate' ||
                  (strictExitLimit === 1 && dto.reason === 'confirmed_exit')
                    ? true
                    : { $gte: ['$exitCount', strictExitLimit] },
                  {
                    status: 'terminated_by_exit',
                    receivedAt,
                    answers: { $ifNull: ['$draftAnswers', []] },
                  },
                  '$$REMOVE',
                ],
              },
            },
          },
        ],
        { returnDocument: 'after', updatePipeline: true },
      );
      if (!updated) return { handled: false };
      const exitCount = updated.exitCount;

      if (updated.finalization) {
        this.metricsService?.recordAntiCheatViolation(dto.reason || 'exit');
        const submission = await this.finishQuizAttempt(quiz, updated);

        return {
          status: 'terminated_by_exit',
          exitCount,
          maxAllowedExits: strictExitLimit - 1,
          message:
            'تم إنهاء الاختبار وتسليمه تلقائياً بسبب مغادرة صفحة الاختبار',
          submission: await this.studentSubmissionView(
            quiz,
            submission,
            studentUserId,
          ),
        };
      }

      this.metricsService?.recordAntiCheatViolation('warning_exit_1');
      return {
        status: 'warning',
        exitCount,
        maxAllowedExits: 1,
        message:
          'تحذير: تم رصد مغادرة شاشة الاختبار للمرة الأولى. تكرار المغادرة سيؤدي لإنهاء الاختبار وتسليمه فوراً.',
      };
    }

    const updated = await this.attemptModel.findOneAndUpdate(
      attemptFilter,
      [
        {
          $set: {
            ...draftUpdate,
            exitCount: { $add: [{ $ifNull: ['$exitCount', 0] }, 1] },
            lastActiveAt: receivedAt,
          },
        },
      ],
      { returnDocument: 'after', updatePipeline: true },
    );
    if (!updated) return { handled: false };
    return {
      status: 'in_progress',
      exitCount: updated.exitCount,
      allowResume: true,
    };
  }

  /**
   * Submit quiz with automated grading and atomic state locking.
   */
  async submitQuiz(
    quizId: string,
    studentUserId: string,
    dto: SubmitQuizDto,
    receivedAt = new Date(),
    preferReceipt = false,
  ) {
    const deferred =
      preferReceipt &&
      process.env.QUIZ_ASYNC_GRADING === 'true' &&
      !!this.queueService;
    const quiz = await this.findOne(quizId);
    const captureOptions = deferred
      ? {
          writeConcern: { w: 'majority' as const },
          projection: {
            _id: 1,
            quizId: 1,
            studentId: 1,
            activeClientId: 1,
            status: 1,
            'finalization.status': 1,
            'finalization.receivedAt': 1,
          },
        }
      : {};
    const identity = {
      quizId: quiz._id,
      studentId: new Types.ObjectId(studentUserId),
    };
    let attempt: QuizAttemptDocument | null = null;
    if (
      quiz.isPublished &&
      (!quiz.endsAt || receivedAt <= new Date(quiz.endsAt))
    ) {
      const filter = {
        ...identity,
        status: 'in_progress' as const,
        finalization: { $exists: false },
        expiresAt: { $gte: receivedAt },
        ...activeQuizClient(dto.clientId),
      };
      const finalization = { status: 'submitted' as const, receivedAt };
      if (dto.draftRevision === undefined) {
        attempt = await measureDatabaseStage('quiz.submit.claim', () =>
          this.attemptModel.findOneAndUpdate(
            { ...filter, draftRevision: { $exists: false } },
            {
              $set: {
                finalization: { ...finalization, answers: dto.answers },
              },
            },
            { new: true, ...captureOptions },
          ),
        );
      }
      if (!attempt && (dto.draftRevision !== undefined || dto.clientId)) {
        attempt = await measureDatabaseStage('quiz.submit.claim', () =>
          this.attemptModel.findOneAndUpdate(
            filter,
            [
              {
                $set: {
                  finalization: {
                    ...finalization,
                    answers: latestQuizAnswers(dto.answers, dto.draftRevision),
                  },
                },
              },
            ],
            {
              returnDocument: 'after',
              updatePipeline: true,
              ...captureOptions,
            },
          ),
        );
      }
    }

    if (!attempt) {
      const query = this.attemptModel.findOne(identity);
      attempt = await (deferred ? query.readConcern('majority') : query);
    }
    if (attempt?.activeClientId && attempt.activeClientId !== dto.clientId)
      throw new ConflictException({
        code: 'QUIZ_ATTEMPT_MOVED',
        message: 'Quiz attempt moved to another device or browser',
      });
    if (attempt?.status === 'in_progress' && attempt.finalization) {
      if (deferred && attempt.finalization.status === 'submitted') {
        const attemptId = String(attempt._id);
        // The durable finalization is the outbox. Recovery also runs without Redis.
        void this.queueService
          .add(
            'quiz-queue',
            'grade',
            { attemptId, quizId, studentId: studentUserId },
            undefined,
            { jobId: `quiz-grade-${attemptId}` },
          )
          .catch(() =>
            this.logger.warn(
              'Quiz grading enqueue failed, recovery will retry',
            ),
          );
        return this.pendingReceipt(
          attemptId,
          attempt.finalization.receivedAt,
          quiz.totalMarks,
        );
      }
      const submission = await this.finishQuizAttempt(quiz, attempt).catch(
        (error: unknown) => {
          this.logger.error(
            `Quiz finalization pending for attempt ${String(attempt._id)}`,
            error instanceof Error ? error.stack : undefined,
          );
          // The captured answers remain authoritative for retries and the recovery worker.
          throw new ServiceUnavailableException({
            code: 'QUIZ_FINALIZATION_PENDING',
            message: 'Quiz answers are being finalized',
          });
        },
      );
      return this.studentSubmissionView(quiz, submission, studentUserId);
    }

    const existing = await this.submissionModel.findOne(identity);
    if (existing)
      return this.studentSubmissionView(quiz, existing, studentUserId);
    if (!quiz.isPublished) throw new ForbiddenException('Quiz is unavailable');

    // A late timer click may check for the final result, but only the confirmed
    // server draft can be used after the deadline.
    if (
      attempt?.status === 'in_progress' &&
      attemptDeadline(quiz, attempt) + QUIZ_TIMEOUT_GRACE_MS <= Date.now()
    ) {
      const submission = await this.autoSubmitAttempt(
        quiz,
        attempt,
        studentUserId,
        'timed_out',
      );
      return this.studentSubmissionView(quiz, submission, studentUserId);
    }

    if (
      attempt?.status === 'in_progress' &&
      receivedAt.getTime() > attemptDeadline(quiz, attempt)
    ) {
      throw new ConflictException({
        code: 'QUIZ_FINALIZATION_PENDING',
        message: 'Quiz answers are being finalized',
      });
    }
    throw new ForbiddenException('Quiz attempt is closed');
  }

  private pendingReceipt(
    attemptId: string,
    submittedAt: Date,
    totalMarks: number,
  ) {
    return {
      state: 'processing' as const,
      attemptId,
      submittedAt,
      totalMarks,
      publishResults: false,
      canReview: false,
      score: undefined,
      message: 'Quiz answers received. Grading is in progress.',
    };
  }

  async getMyQuizSubmission(
    quizId: string,
    studentId: string,
    includePending = false,
  ) {
    const quiz = await this.findOne(quizId);
    const identity = {
      quizId: quiz._id,
      studentId: new Types.ObjectId(studentId),
    };
    if (includePending) {
      const pending = await this.attemptModel
        .findOne({
          ...identity,
          status: 'in_progress',
          'finalization.status': 'submitted',
        })
        .select('_id finalization.receivedAt')
        .readConcern('majority')
        .lean();
      if (pending?.finalization)
        return this.pendingReceipt(
          String(pending._id),
          pending.finalization.receivedAt,
          quiz.totalMarks,
        );
    }
    const submission = await this.submissionModel.findOne(identity);
    return submission
      ? this.studentSubmissionView(quiz, submission, studentId)
      : null;
  }

  private async finishQuizAttempt(
    quiz: QuizDocument,
    attempt: QuizAttemptDocument,
  ) {
    const intent = attempt.finalization;
    if (!intent)
      throw new ConflictException('Quiz submission was not recorded');
    const studentUserObjectId = attempt.studentId;
    const studentProfile = await this.submissionProfile(
      String(studentUserObjectId),
    );

    const studentCode = studentProfile?.studentCode || 'N/A';
    const studentName =
      studentProfile?.fullName ||
      studentProfile?.fullNameEn ||
      studentProfile?.fullNameAr ||
      'Student';
    const studentNameAr =
      studentProfile?.fullNameAr || studentProfile?.fullName || 'طالب';

    const submittedMap = new Map(
      (intent.answers || []).map((a) => [a.questionId, a.selectedOptionIndex]),
    );

    const selectedQuestions = attemptQuestions(quiz, attempt);
    const grading = gradeQuiz(
      quiz,
      selectedQuestions,
      submittedMap,
      Boolean(attempt.assignedQuestions?.length),
    );

    const startedAt = attempt.startedAt ?? intent.receivedAt;
    const submittedAt = intent.receivedAt;
    const durationSeconds = Math.max(
      0,
      Math.round((submittedAt.getTime() - startedAt.getTime()) / 1000),
    );

    const submission = new this.submissionModel({
      quizId: quiz._id,
      courseId: quiz.courseId,
      studentId: studentUserObjectId,
      studentCode,
      studentName,
      studentNameAr,
      ...grading,
      startedAt,
      submittedAt,
      durationSeconds,
    });

    let saved: QuizSubmissionDocument = submission;
    try {
      await measureDatabaseStage('quiz.submit.persist', () =>
        submission.save(),
      );
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const existing = await this.submissionModel.findOne({
        quizId: quiz._id,
        studentId: studentUserObjectId,
      });
      if (!existing) throw error;
      saved = existing;
    }

    const finalized = await measureDatabaseStage('quiz.submit.confirm', () =>
      this.attemptModel.updateOne(
        {
          _id: attempt._id,
          status: 'in_progress',
          'finalization.receivedAt': intent.receivedAt,
        },
        {
          $set: { status: intent.status, submittedAt: saved.submittedAt },
          $unset: { finalization: 1 },
        },
      ),
    );
    if (finalized.modifiedCount === 1) {
      this.metricsService?.updateActiveQuizAttempts(-1);
      this.metricsService?.recordQuizSubmission(saved.isPassed);
      this.realtime?.publish(`quiz:${String(quiz._id)}`);
      this.realtime?.publish(`student-quiz:${String(studentUserObjectId)}`);
    }
    return saved;
  }

  private submissionProfile(studentId: string) {
    return reuseRequestRead(`quiz.submissionProfile:${studentId}`, () =>
      this.studentProfileModel
        .findOne(
          { userId: new Types.ObjectId(studentId) },
          'studentCode fullName fullNameEn fullNameAr officialEnrollmentStatus academicYear semester isBlocked',
        )
        .lean(),
    );
  }

  private async studentSubmissionView(
    quiz: QuizDocument,
    submission: Pick<
      QuizSubmission,
      | 'score'
      | 'totalMarks'
      | 'percentage'
      | 'isPassed'
      | 'submittedAt'
      | 'answers'
    >,
    studentId: string,
  ) {
    const release = getQuizReleaseState(quiz);
    let allowed = false;
    let provisional = false;
    try {
      const profile = await this.submissionProfile(studentId);
      provisional = profile?.officialEnrollmentStatus === 'PROVISIONAL';
      if (release.resultsAvailable || release.reviewAvailable) {
        allowed = await canViewAdmissionResult(
          this.quizModel.db,
          profile,
          'quiz',
          quiz.academicYear,
          quiz.semester,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Quiz ${String(quiz._id)} receipt issued while result access was unavailable (${error instanceof Error ? error.name : 'unknown error'})`,
      );
    }
    const showScore = release.resultsAvailable && allowed;
    const reviewAvailable = release.reviewAvailable && allowed;
    return {
      message: showScore
        ? 'تم تسليم الاختبار وتصحيحه بنجاح'
        : 'تم تسليم إجابات الاختبار بنجاح، وستظهر النتيجة فور إعلانها من أستاذ المقرر',
      score: showScore ? submission.score : undefined,
      totalMarks: submission.totalMarks,
      percentage: showScore ? submission.percentage : undefined,
      isPassed: showScore ? submission.isPassed : undefined,
      publishResults: showScore,
      provisional,
      canReview: reviewAvailable,
      submittedAt: submission.submittedAt,
      answers: reviewAvailable ? submission.answers : undefined,
    };
  }

  private sanitizeQuiz(
    quiz: Quiz | QuizDocument,
    attempt?: QuizAttemptDocument,
  ) {
    const selectedQuestions = attemptQuestions(quiz, attempt);
    const totalMarks = selectedQuestions.reduce((sum, q) => sum + q.points, 0);
    const sanitizedQuestions = selectedQuestions.map((q) => ({
      id: q.id,
      text: q.text,
      type: q.type,
      options: q.options,
      points: q.points,
      ...(q.imageId ? { hasImage: true } : {}),
      ...(q.optionImages?.length
        ? {
            imageOptionIndices: q.optionImages.map(
              ({ optionIndex }) => optionIndex,
            ),
          }
        : {}),
    }));

    return {
      _id: (quiz as any)._id,
      presentationVersion: quiz.presentationVersion,
      title: quiz.title,
      titleAr: quiz.titleAr,
      description: quiz.description,
      courseId: quiz.courseId,
      courseCode: quiz.courseCode,
      courseName: quiz.courseName,
      courseNameAr: quiz.courseNameAr,
      courseNameEn: quiz.courseNameEn,
      durationMinutes: quiz.durationMinutes,
      totalMarks: attempt?.assignedQuestions?.length
        ? totalMarks
        : quiz.totalMarks,
      passingMarks:
        quiz.presentationVersion === 2
          ? quiz.passingMarks
          : attempt?.assignedQuestions?.length
            ? Math.max(1, Math.round(totalMarks * 0.5))
            : quiz.passingMarks,
      startsAt: quiz.startsAt,
      endsAt: quiz.endsAt,
      allowResume: Boolean(quiz.allowResume),
      questions: sanitizedQuestions,
    };
  }

  private async autoSubmitAttempt(
    quiz: QuizDocument,
    attempt: QuizAttemptDocument,
    studentUserId: string,
    forcedStatus: FinalQuizStatus,
  ) {
    if (attempt.finalization) return this.finishQuizAttempt(quiz, attempt);
    const identity = {
      quizId: quiz._id,
      studentId: new Types.ObjectId(studentUserId),
    };
    const receivedAt =
      forcedStatus === 'timed_out'
        ? new Date(attemptDeadline(quiz, attempt))
        : new Date();
    const claimed = await this.attemptModel.findOneAndUpdate(
      {
        ...identity,
        _id: attempt._id,
        status: 'in_progress',
        finalization: { $exists: false },
      },
      [
        {
          $set: {
            finalization: {
              status: forcedStatus,
              receivedAt,
              answers: { $ifNull: ['$draftAnswers', []] },
            },
          },
        },
      ],
      { returnDocument: 'after', updatePipeline: true },
    );
    if (claimed) return this.finishQuizAttempt(quiz, claimed);
    const winner = await this.attemptModel.findOne({
      ...identity,
      _id: attempt._id,
    });
    if (winner?.status === 'in_progress' && winner.finalization)
      return this.finishQuizAttempt(quiz, winner);
    const existing = await this.submissionModel.findOne(identity);
    if (existing) return existing;
    throw new ConflictException('Quiz submission was not recorded');
  }

  /**
   * Get quiz questions, student selected answers, and correct answers for review.
   * Only accessible if:
   * 1. allowReview !== false
   * 2. The quiz end window has passed (if endsAt is set)
   * 3. Student has submitted or completed an attempt
   */
  async getQuizReview(quizId: string, studentUserId: string) {
    const quiz = await this.findOne(quizId);
    if (!quiz) {
      throw new NotFoundException('الاختبار غير موجود');
    }

    const { reviewAvailable } = getQuizReleaseState(quiz);
    const profile = await this.submissionProfile(studentUserId);
    if (
      !reviewAvailable ||
      !(await canViewAdmissionResult(
        this.quizModel.db,
        profile,
        'quiz',
        quiz.academicYear,
        quiz.semester,
      ))
    ) {
      throw new ForbiddenException(
        'مراجعة أسئلة وإجابات هذا الاختبار غير مفعلة من قِبل المدرس',
      );
    }

    const studentUserObjectId = new Types.ObjectId(studentUserId);
    const submission = await this.submissionModel
      .findOne({
        quizId: quiz._id,
        studentId: studentUserObjectId,
      })
      .lean();

    if (!submission) {
      throw new ForbiddenException(
        'لم يتم العثور على تسليم مسجل لهذا الاختبار لمراجعته',
      );
    }

    const studentAnswersMap = new Map(
      (submission.answers || []).map((a) => [a.questionId, a]),
    );

    const reviewAttempt =
      quiz.randomizeQuestions || quiz.presentationVersion === 2
        ? await this.attemptModel.findOne({
            quizId: quiz._id,
            studentId: studentUserObjectId,
          })
        : undefined;
    const questionsWithReview = attemptQuestions(
      quiz,
      reviewAttempt ?? undefined,
    )
      .filter((q) => !quiz.randomizeQuestions || studentAnswersMap.has(q.id))
      .map((q, idx) => {
        const studentAnswer = studentAnswersMap.get(q.id);
        const isSelected =
          studentAnswer !== undefined &&
          studentAnswer.selectedOptionIndex !== -1;
        return {
          id: q.id,
          index: idx + 1,
          text: q.text,
          type: q.type,
          options: q.options || [],
          correctOptionIndex: q.correctOptionIndex,
          points: q.points,
          explanation: q.explanation || null,
          ...(q.imageId ? { hasImage: true } : {}),
          ...(q.optionImages?.length
            ? {
                imageOptionIndices: q.optionImages.map(
                  ({ optionIndex }) => optionIndex,
                ),
              }
            : {}),
          studentSelectedOptionIndex:
            studentAnswer !== undefined
              ? studentAnswer.selectedOptionIndex
              : -1,
          isAnswered: isSelected,
          isCorrect: studentAnswer ? studentAnswer.isCorrect : false,
          pointsAwarded: studentAnswer ? studentAnswer.pointsAwarded : 0,
        };
      });

    return {
      quiz: {
        id: String(quiz._id || quizId),
        presentationVersion: quiz.presentationVersion,
        title: quiz.title,
        titleAr: quiz.titleAr,
        courseCode: quiz.courseCode,
        courseName: quiz.courseName,
        courseNameAr: quiz.courseNameAr,
        courseNameEn: quiz.courseNameEn,
        totalMarks: quiz.totalMarks,
        passingMarks: quiz.passingMarks,
        endsAt: quiz.endsAt,
      },
      submission: {
        score: submission.score,
        totalMarks: submission.totalMarks,
        percentage: submission.percentage,
        isPassed: submission.isPassed,
        submittedAt: submission.submittedAt,
        durationSeconds: submission.durationSeconds,
      },
      questions: questionsWithReview,
    };
  }

  async getStudentQuestionImage(
    quizId: string,
    studentId: string,
    questionId: string,
    review: boolean,
    optionIndex?: number,
  ) {
    const quiz = await this.findOne(quizId);
    if (!quiz.isPublished || !this.quizImages) {
      throw new NotFoundException('Image not found');
    }
    const identity = {
      quizId: quiz._id,
      studentId: new Types.ObjectId(studentId),
    };
    const attempt = await this.attemptModel
      .findOne(identity)
      .select(
        'status expiresAt finalization.status assignedQuestions.id assignedQuestions.imageId assignedQuestions.optionImages',
      )
      .lean();
    const questions =
      attempt?.assignedQuestions ??
      (quiz.presentationVersion === 2 ? [] : quiz.questions);
    const question = questions?.find((question) => question.id === questionId);
    const imageId =
      optionIndex === undefined
        ? question?.imageId
        : question?.optionImages?.find(
            (image) => image.optionIndex === optionIndex,
          )?.imageId;
    if (!attempt || !imageId) throw new NotFoundException('Image not found');
    const profile = await this.submissionProfile(studentId);
    const now = Date.now();
    if (profile?.isBlocked && !review)
      throw new ForbiddenException('Quiz access is restricted');
    if (review) {
      if (
        !getQuizReleaseState(quiz, now).reviewAvailable ||
        !(await canViewAdmissionResult(
          this.quizModel.db,
          profile,
          'quiz',
          quiz.academicYear,
          quiz.semester,
        )) ||
        !(await this.submissionModel.exists(identity))
      )
        throw new ForbiddenException('Quiz review is unavailable');
    } else {
      await this.assertQuizEnrollment(quiz.courseId, identity.studentId);
      if (
        attempt.status !== 'in_progress' ||
        attempt.finalization ||
        attempt.expiresAt.getTime() <= now ||
        (quiz.startsAt && new Date(quiz.startsAt).getTime() > now) ||
        (quiz.endsAt && new Date(quiz.endsAt).getTime() <= now)
      )
        throw new ForbiddenException('Quiz attempt is closed');
    }
    return this.quizImages.open(String(quiz.courseId), imageId);
  }

  private async validateNotificationOptions(
    input: CreateQuizDto | UpdateQuizDto,
    existing?: QuizDocument,
  ) {
    const year = input.academicYear ?? existing?.academicYear;
    const semester = input.semester ?? existing?.semester;
    if (input.emailOnStart === true && !existing?.emailOnStart) {
      const settings = await this.notificationsService.center.config();
      if (!settings.enabled || !settings.quiz)
        throw new BadRequestException('Quiz email is disabled');
      if (
        existing?.isPublished &&
        (!existing.startsAt || existing.startsAt <= new Date())
      )
        throw new BadRequestException('Quiz already started');
    }
    if (
      input.emailOnStart ||
      (input.isPublished &&
        existing?.emailOnStart &&
        input.emailOnStart !== false)
    ) {
      if (
        !year ||
        !/^\d{4}-\d{4}$/.test(year) ||
        !semester ||
        !['first', 'second', 'summer'].includes(semester)
      )
        throw new BadRequestException('Choose an academic year and semester');
    }
    if (
      existing?.isPublished &&
      ((input.academicYear !== undefined &&
        input.academicYear !== existing.academicYear) ||
        (input.semester !== undefined && input.semester !== existing.semester))
    )
      throw new BadRequestException('Cannot change a published term');
  }

  private async sendQuizNotification(
    quiz: QuizDocument,
    course: CourseDocument,
    senderId: string,
  ) {
    try {
      const courseNameAr = course.nameAr || course.name;
      const courseNameEn = course.nameEn || course.name;
      // Older clients omitted the term. Never infer recipients from the level.
      if (!quiz.academicYear || !quiz.semester) return;
      const titleAr = 'تم نشر اختبار جديد';
      const titleEn = 'New quiz published';
      const format = (locale: string) =>
        quiz.startsAt
          ? ' · ' +
            quiz.startsAt.toLocaleString(locale, { timeZone: 'Africa/Cairo' })
          : '';
      const bodyAr =
        courseNameAr +
        ' (' +
        course.code +
        ') · ' +
        (quiz.titleAr || quiz.title) +
        format('ar-EG');
      const bodyEn =
        courseNameEn +
        ' (' +
        course.code +
        ') · ' +
        quiz.title +
        format('en-GB');
      const quizId = String(quiz._id),
        courseId = String(course._id);
      await this.notificationsService.publishQuiz(
        {
          targetType: 'course',
          academicYear: quiz.academicYear,
          semester: quiz.semester,
          courseId,
          title: titleAr + ' | ' + titleEn,
          body: bodyAr + '\n' + bodyEn,
        },
        String(senderId),
        quizId,
        { type: 'quiz', quizId, courseId, titleAr, titleEn, bodyAr, bodyEn },
      );
    } catch (err) {
      console.error('Failed to send quiz notification:', err);
    }
  }
}
