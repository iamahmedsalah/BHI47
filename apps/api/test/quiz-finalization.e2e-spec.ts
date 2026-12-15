import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Types, type Connection } from 'mongoose';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../src/modules/auth/types/authenticated-request';
import { QueueService } from '../src/core/queues/queue.service';
import { QuizzesService } from '../src/modules/quizzes/quizzes.service';
import { Quiz, QuizSchema } from '../src/modules/quizzes/schemas/quiz.schema';
import {
  QuizAttempt,
  QuizAttemptSchema,
} from '../src/modules/quizzes/schemas/quiz-attempt.schema';
import {
  QuizSubmission,
  QuizSubmissionSchema,
} from '../src/modules/quizzes/schemas/quiz-submission.schema';
import {
  Course,
  CourseSchema,
} from '../src/modules/courses/schemas/course.schema';
import {
  CourseRegistration,
  CourseRegistrationSchema,
} from '../src/modules/registrations/schemas/course-registration.schema';
import {
  StudentProfile,
  StudentProfileSchema,
} from '../src/modules/students/schemas/student-profile.schema';
import { User, UserSchema } from '../src/modules/users/schemas/user.schema';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { QuizQuestionExcelService } from '../src/modules/quizzes/services/quiz-question-excel.service';
import {
  QuestionBankQuestion,
  QuestionBankSchema,
} from '../src/modules/quizzes/schemas/question-bank.schema';
import { QuestionBankService } from '../src/modules/quizzes/services/question-bank.service';
import { QuizImageService } from '../src/modules/quizzes/services/quiz-image.service';
import { createFixtureIndexes } from './fixture-indexes';

describe('Durable quiz finalization', () => {
  let connection: Connection;
  let service: QuizzesService;
  let bank: QuestionBankService;
  let attempts: mongoose.Model<QuizAttempt>;
  let submissions: mongoose.Model<QuizSubmission>;
  const quizId = new Types.ObjectId();
  const courseId = new Types.ObjectId();
  const registeredStudents: Types.ObjectId[] = [];
  const questionId = 'question-1';
  const enqueue = jest.fn().mockResolvedValue({ queued: true });
  const correct = [{ questionId, selectedOptionIndex: 1 }];
  const wrong = [{ questionId, selectedOptionIndex: 0 }];

  beforeAll(async () => {
    const uri = new URL(process.env.MONGODB_URI ?? '');
    if (
      uri.protocol !== 'mongodb:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname) ||
      !/[-_]e2e$/.test(uri.pathname) ||
      uri.username ||
      uri.password ||
      uri.search
    )
      throw new Error('A local E2E MongoDB database is required');

    connection = await mongoose
      .createConnection(uri.href, { autoIndex: false, autoCreate: false })
      .asPromise();
    const quizzes = connection.model(Quiz.name, QuizSchema);
    const bankQuestions = connection.model(
      QuestionBankQuestion.name,
      QuestionBankSchema,
    );
    attempts = connection.model<QuizAttempt>(
      QuizAttempt.name,
      QuizAttemptSchema,
    );
    submissions = connection.model<QuizSubmission>(
      QuizSubmission.name,
      QuizSubmissionSchema,
    );
    const module = await Test.createTestingModule({
      providers: [
        QuizzesService,
        { provide: QueueService, useValue: { add: enqueue } },
        QuestionBankService,
        {
          provide: getModelToken(QuestionBankQuestion.name),
          useValue: bankQuestions,
        },
        {
          provide: QuizImageService,
          useValue: {
            retain: jest.fn().mockResolvedValue(undefined),
            fingerprints: jest.fn().mockResolvedValue(new Map()),
            open: jest.fn((_courseId: string, imageId: string) =>
              Promise.resolve({ contentType: 'image/png', imageId }),
            ),
          },
        },
        { provide: getModelToken(Quiz.name), useValue: quizzes },
        { provide: getModelToken(QuizSubmission.name), useValue: submissions },
        { provide: getModelToken(QuizAttempt.name), useValue: attempts },
        {
          provide: getModelToken(Course.name),
          useValue: connection.model(Course.name, CourseSchema),
        },
        {
          provide: getModelToken(CourseRegistration.name),
          useValue: connection.model(
            CourseRegistration.name,
            CourseRegistrationSchema,
          ),
        },
        {
          provide: getModelToken(StudentProfile.name),
          useValue: connection.model(StudentProfile.name, StudentProfileSchema),
        },
        {
          provide: getModelToken(User.name),
          useValue: connection.model(User.name, UserSchema),
        },
        {
          provide: NotificationsService,
          useValue: {
            sendNotification: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: QuizQuestionExcelService, useValue: {} },
      ],
    }).compile();
    service = module.get(QuizzesService);
    bank = module.get(QuestionBankService);
    await Promise.all(
      [quizzes, attempts, submissions, bankQuestions].map((model) =>
        createFixtureIndexes(model),
      ),
    );
    await quizzes.create({
      _id: quizId,
      title: 'Synthetic quiz',
      courseId,
      courseCode: 'TEST1',
      courseName: 'Synthetic course',
      creatorId: new Types.ObjectId(),
      isPublished: true,
      endsAt: new Date(Date.now() + 120_000),
      totalMarks: 1,
      passingMarks: 1,
      questions: [
        {
          id: questionId,
          text: 'Select the second option',
          type: 'mcq',
          options: ['wrong', 'right'],
          correctOptionIndex: 1,
          points: 1,
        },
      ],
    });
    await connection.db!.collection('courses').insertOne({
      _id: courseId,
      code: 'TEST1',
      name: 'Synthetic course',
      isActive: true,
    });
  });

  afterAll(async () => {
    if (!connection?.db) return;
    await Promise.all([
      attempts.deleteMany({ quizId }),
      submissions.deleteMany({ quizId }),
      connection.db.collection('quizzes').deleteOne({ _id: quizId }),
      connection.db.collection('courses').deleteOne({ _id: courseId }),
      connection.db.collection('course_registrations').deleteMany({
        studentId: { $in: registeredStudents },
      }),
    ]);
    await connection.close();
  });

  async function enroll() {
    const studentId = new Types.ObjectId();
    registeredStudents.push(studentId);
    await connection.db!.collection('course_registrations').insertOne({
      studentId,
      courses: ['TEST1'],
      status: 'approved',
      createdAt: new Date(),
    });
    return studentId;
  }

  async function seed(expiryOffset: number) {
    const studentId = await enroll();
    const attempt = await attempts.create({
      quizId,
      studentId,
      courseId,
      startedAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + expiryOffset),
      draftAnswers: correct,
    });
    return { attempt, studentId: String(studentId) };
  }

  it('batches new starts without mixing students, and keeps the history lock', async () => {
    const original = process.env.QUIZ_BATCH_ADMISSION;
    process.env.QUIZ_BATCH_ADMISSION = 'true';
    try {
      const students = await Promise.all(
        Array.from({ length: 8 }, () => enroll()),
      );
      const starts = await Promise.all(
        students.map((id) =>
          service.startQuizAttempt(
            String(quizId),
            String(id),
            randomUUID(),
            undefined,
            2,
          ),
        ),
      );
      expect(new Set(starts.map((start) => String(start.attemptId))).size).toBe(
        8,
      );
      const rows = await attempts
        .find({ quizId, studentId: { $in: students } })
        .lean();
      expect(rows).toHaveLength(8);
      for (const [i, student] of students.entries())
        expect(
          String(
            rows.find((row) => String(row.studentId) === String(student))?._id,
          ),
        ).toBe(String(starts[i].attemptId));
      expect(
        (await service.findOne(String(quizId))).attemptAdmissionVersion,
      ).toBe(8);
    } finally {
      if (original === undefined) delete process.env.QUIZ_BATCH_ADMISSION;
      else process.env.QUIZ_BATCH_ADMISSION = original;
    }
  });

  it('delivers a receipt through a real local queue after the worker starts', async () => {
    const previous = process.env.QUIZ_ASYNC_GRADING;
    const previousUrl = process.env.REDIS_URL;
    process.env.QUIZ_ASYNC_GRADING = 'true';
    // Dedicated Redis database on the same isolated test service as docker-compose.test.yml.
    process.env.REDIS_URL =
      previousUrl === 'redis://localhost:6379' && process.env.CI === 'true'
        ? 'redis://127.0.0.1:6379/14'
        : 'redis://127.0.0.1:63791/14';
    const producer = new QueueService();
    const consumer = new QueueService();
    try {
      const { attempt, studentId } = await seed(30_000);
      const id = String(quizId);
      const queued = new Promise<void>((resolve, reject) => {
        enqueue.mockImplementationOnce(
          (...args: Parameters<QueueService['add']>) =>
            producer.add(...args).then(() => resolve(), reject),
        );
      });
      const receipt = await service.submitQuiz(
        id,
        studentId,
        { answers: wrong },
        new Date(),
        true,
      );
      expect(receipt).toMatchObject({
        state: 'processing',
        attemptId: String(attempt._id),
      });
      await queued;
      await producer.onApplicationShutdown();
      await new Promise<void>((resolve, reject) => {
        consumer.registerWorker<{
          attemptId: string;
          quizId: string;
          studentId: string;
        }>('quiz-queue', async ({ data }) => {
          if (data.attemptId !== String(attempt._id)) return;
          await service
            .handleAutoSubmitJob(data.attemptId, data.quizId, data.studentId)
            .then(resolve, reject);
        });
      });
      expect(
        await submissions
          .findOne({ quizId, studentId: attempt.studentId })
          .lean(),
      ).toMatchObject({ score: 0, submittedAt: receipt.submittedAt });
    } finally {
      await Promise.all([
        consumer.onApplicationShutdown(),
        producer.onApplicationShutdown(),
      ]);
      if (previous === undefined) delete process.env.QUIZ_ASYNC_GRADING;
      else process.env.QUIZ_ASYNC_GRADING = previous;
      if (previousUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousUrl;
    }
  });

  it('recovers a durable receipt after enqueue failure and grades only the captured answers', async () => {
    const original = process.env.QUIZ_ASYNC_GRADING;
    process.env.QUIZ_ASYNC_GRADING = 'true';
    try {
      const { attempt, studentId } = await seed(30_000);
      const id = String(quizId);
      const received = new Date(Date.now() - 31_000);
      enqueue.mockRejectedValueOnce(new Error('offline'));
      const receipt = await service.submitQuiz(
        id,
        studentId,
        { answers: correct },
        received,
        true,
      );
      expect(receipt).toMatchObject({
        state: 'processing',
        attemptId: String(attempt._id),
        submittedAt: received,
        publishResults: false,
      });
      expect(receipt.score).toBeUndefined();
      expect(await service.getMyQuizSubmission(id, studentId)).toBeNull();
      expect(await service.getMyQuizSubmission(id, studentId, true)).toEqual(
        receipt,
      );
      expect(
        await service.submitQuiz(
          id,
          studentId,
          { answers: wrong },
          new Date(),
          true,
        ),
      ).toEqual(receipt);
      expect(enqueue).toHaveBeenLastCalledWith(
        'quiz-queue',
        'grade',
        { attemptId: String(attempt._id), quizId: id, studentId },
        undefined,
        { jobId: 'quiz-grade-' + String(attempt._id) },
      );
      await service.recoverQuizSubmissions();
      expect((await attempts.findById(attempt._id).lean())?.status).toBe(
        'submitted',
      );
      await service.handleAutoSubmitJob(String(attempt._id), id, studentId);
      const saved = await submissions
        .find({ quizId, studentId: new Types.ObjectId(studentId) })
        .lean();
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ score: 1, submittedAt: received });
      expect(
        await service.getMyQuizSubmission(id, studentId, true),
      ).not.toHaveProperty('state');
      const legacy = await seed(30_000);
      expect(
        await service.submitQuiz(id, legacy.studentId, { answers: correct }),
      ).not.toHaveProperty('state');
    } finally {
      if (original === undefined) delete process.env.QUIZ_ASYNC_GRADING;
      else process.env.QUIZ_ASYNC_GRADING = original;
    }
  });

  it('keeps a separate activity record for the owner and deduplicates offline replays', async () => {
    const studentId = String(await enroll());
    const clientId = randomUUID();
    const receivedAt = new Date();
    const quiz = String(quizId);
    const started = await service.startQuizAttempt(
      quiz,
      studentId,
      clientId,
      undefined,
      2,
      3200,
      receivedAt,
    );
    const attemptId = String(started.attemptId);
    const offline = { id: randomUUID(), kind: 'offline' as const };
    const online = { id: randomUUID(), kind: 'online' as const };
    const screenshot = { id: randomUUID(), kind: 'print_screen' as const };
    await Promise.all([
      service.recordAttemptActivity(quiz, studentId, {
        attemptId,
        events: [offline, screenshot],
      }),
      service.recordAttemptActivity(quiz, studentId, {
        attemptId,
        events: [offline, online],
      }),
      service.recordAttemptActivity(quiz, String(await enroll()), {
        attemptId,
        events: [{ id: randomUUID(), kind: 'hidden' }],
      }),
    ]);
    let record = await attempts.findById(attemptId).lean();
    expect(record?.instructionsOpenedAt?.getTime()).toBe(
      receivedAt.getTime() - 3200,
    );
    expect(record?.activityEvents).toHaveLength(3);
    expect(record?.activityEvents).toEqual(
      expect.arrayContaining([offline, online, screenshot]),
    );
    expect(record).toMatchObject({
      status: 'in_progress',
      exitCount: 0,
      activityReopens: 0,
      draftAnswers: [],
    });

    await service.startQuizAttempt(quiz, studentId, clientId, undefined, 2);
    const nextClient = randomUUID();
    await service.startQuizAttempt(quiz, studentId, nextClient, undefined, 2);
    await service.submitQuiz(quiz, studentId, {
      answers: correct,
      clientId: nextClient,
    });
    const closedOffline = {
      id: randomUUID(),
      kind: 'pagehide_offline' as const,
    };
    await service.recordAttemptActivity(quiz, studentId, {
      attemptId,
      events: [offline, closedOffline],
    });
    record = await attempts.findById(attemptId).lean();
    expect(record).toMatchObject({
      status: 'submitted',
      exitCount: 0,
      activityReopens: 1,
    });
    expect(record?.activityEvents).toHaveLength(4);
    expect(record?.activityEvents).toContainEqual(closedOffline);
  });

  it('allows the owner and an administrator to publish single-type V2 drafts', async () => {
    const owner: AuthenticatedUser = {
      _id: String(new Types.ObjectId()),
      name: 'Quiz owner',
      role: 'staff',
      staffType: 'doctor',
      permissions: ['quizzes.write'],
      mustChangePassword: false,
      tokenVersion: 0,
    };
    const admin: AuthenticatedUser = {
      ...owner,
      _id: String(new Types.ObjectId()),
      name: 'Quiz admin',
      role: 'admin',
      permissions: [],
    };
    const courses = connection.model<Course>(Course.name);
    const quizzes = connection.model<Quiz>(Quiz.name);
    const assignedCourse = new Types.ObjectId();
    await courses.collection.insertOne({
      _id: assignedCourse,
      doctorId: new Types.ObjectId(owner._id),
      code: 'SINGLETYPE',
      name: 'Single-type quiz course',
      isActive: true,
    });
    try {
      for (const { actor, type, options } of [
        { actor: owner, type: 'mcq', options: ['one', 'two'] },
        { actor: admin, type: 'true_false', options: ['True', 'False'] },
      ] as const) {
        const draft = await service.create(owner, {
          courseId: String(assignedCourse),
          presentationVersion: 2,
          draftKey: randomUUID(),
          title: `Single-type ${type} quiz`,
          durationMinutes: 5,
          resultsReleaseMode: 'manual',
          questions: [
            {
              id: randomUUID(),
              text: 'Select the first option',
              type,
              options: [...options],
              correctOptionIndex: 0,
              points: 1.25,
            },
          ],
        });
        const published = await service.update(String(draft._id), actor, {
          revision: draft.revision,
          isPublished: true,
        });
        expect(published).toMatchObject({
          isPublished: true,
          totalMarks: 1.25,
          questions: [{ type }],
        });
      }
    } finally {
      await quizzes.deleteMany({ courseId: assignedCourse });
      await courses.deleteOne({ _id: assignedCourse });
    }
  });

  it('returns an open V2 quiz to draft until a student starts, with an atomic race and a durable history lock', async () => {
    const actor: AuthenticatedUser = {
      _id: String(new Types.ObjectId()),
      name: 'Quiz lifecycle admin',
      role: 'admin',
      permissions: [],
      mustChangePassword: false,
      tokenVersion: 0,
    };
    const student = String(await enroll());
    const clientId = randomUUID();
    const generatedIds: Types.ObjectId[] = [];
    const createPublished = async () => {
      const draft = await service.create(actor, {
        courseId: String(courseId),
        presentationVersion: 2,
        draftKey: randomUUID(),
        title: 'Open V2 quiz',
        durationMinutes: 5,
        resultsReleaseMode: 'manual',
        questionMarkDefaults: { mcq: 1.5, true_false: 0.5 },
        questions: [
          {
            id: randomUUID(),
            type: 'mcq',
            text: 'Select the first',
            options: ['one', 'two'],
            correctOptionIndex: 0,
            points: 1,
          },
          {
            id: randomUUID(),
            type: 'true_false',
            text: 'Confirm the value',
            options: ['True', 'False'],
            correctOptionIndex: 0,
            points: 0.5,
          },
        ],
      });
      generatedIds.push(draft._id);
      return service.update(String(draft._id), actor, {
        revision: draft.revision,
        isPublished: true,
      });
    };
    try {
      const published = await createPublished();
      const id = String(published._id);
      const request = {
        isPublished: false,
        returnToDraft: true,
        revision: published.revision,
      };
      expect(await service.getManagementQuiz(id, actor)).toMatchObject({
        contentEditState: 'published_unused',
        questionMarkDefaults: { mcq: 1.5, true_false: 0.5 },
      });
      await expect(service.getQuizForTaking(id, student)).rejects.toMatchObject(
        { response: { code: 'QUIZ_CLIENT_UPDATE_REQUIRED' } },
      );
      await expect(service.startQuizAttempt(id, student)).rejects.toMatchObject(
        { response: { code: 'QUIZ_CLIENT_UPDATE_REQUIRED' } },
      );
      expect(await attempts.countDocuments({ quizId: published._id })).toBe(0);
      await expect(
        service.update(
          id,
          { ...actor, role: 'staff', permissions: ['quizzes.write'] },
          request,
        ),
      ).rejects.toThrow('cannot access');
      const returned = await service.update(id, actor, request);
      expect(await service.getManagementQuiz(id, actor)).toMatchObject({
        contentEditState: 'draft',
        isPublished: false,
        publishedAt: published.publishedAt,
      });
      await expect(
        service.startQuizAttempt(id, student, clientId, undefined, 2),
      ).rejects.toMatchObject({ response: { code: 'QUIZ_UNAVAILABLE' } });
      await expect(
        service.update(id, actor, { ...request, revision: published.revision }),
      ).rejects.toMatchObject({ response: { code: 'QUIZ_REVISION_CONFLICT' } });
      const when = new Date(Date.now() + 60_000).toISOString();
      const originalTrueFalse = returned.questions[1];
      const updated = await service.update(id, actor, {
        revision: returned.revision,
        title: 'Renamed',
        startsAt: when,
        allowResume: false,
        questionMarkDefaults: { mcq: 1.5, true_false: 0.25 },
        randomizeQuestions: true,
        deliveryQuotas: [
          { type: 'mcq', points: 1, count: 1 },
          { type: 'true_false', points: 0.25, count: 1 },
        ],
        questions: [
          { ...returned.questions[0], text: 'Choose one' },
          { ...originalTrueFalse, points: 0.25 },
        ],
      });
      expect(updated).toMatchObject({
        title: 'Renamed',
        startsAt: new Date(when),
        allowResume: false,
        questionMarkDefaults: { mcq: 1.5, true_false: 0.25 },
        totalMarks: 1.25,
        questions: [
          expect.objectContaining({ text: 'Choose one' }),
          expect.objectContaining({
            points: 0.25,
            bankQuestionId: originalTrueFalse.bankQuestionId,
          }),
        ],
      });
      expect(await service.getManagementQuiz(id, actor)).toMatchObject({
        questionMarkDefaults: { mcq: 1.5, true_false: 0.25 },
      });
      expect(
        await connection
          .model(QuestionBankQuestion.name)
          .findById(originalTrueFalse.bankQuestionId)
          .lean(),
      ).toMatchObject({ points: 0.5 });
      const republished = await service.update(id, actor, {
        revision: updated.revision,
        isPublished: true,
      });
      expect(republished.publishedAt).toEqual(published.publishedAt);

      const inUse = await createPublished();
      await service.startQuizAttempt(
        String(inUse._id),
        student,
        clientId,
        undefined,
        2,
      );
      expect(await submissions.countDocuments({ quizId: inUse._id })).toBe(0);
      await expect(
        service.update(String(inUse._id), actor, {
          revision: inUse.revision,
          questionMarkDefaults: { mcq: 0.25, true_false: 0.25 },
        }),
      ).rejects.toMatchObject({
        response: { code: 'QUIZ_HAS_ATTEMPT_HISTORY' },
      });
      await expect(
        service.update(String(inUse._id), actor, {
          ...request,
          revision: inUse.revision,
        }),
      ).rejects.toMatchObject({
        response: { code: 'QUIZ_HAS_ATTEMPT_HISTORY' },
      });
      await attempts.deleteMany({ quizId: inUse._id });
      expect(
        await service.getManagementQuiz(String(inUse._id), actor),
      ).toMatchObject({ contentEditState: 'history_locked' });
      await expect(
        service.update(String(inUse._id), actor, {
          title: 'No edits after admission',
        }),
      ).rejects.toMatchObject({
        response: { code: 'QUIZ_HAS_ATTEMPT_HISTORY' },
      });

      const competing = await createPublished();
      const competingId = String(competing._id);
      const race = await Promise.allSettled([
        service.startQuizAttempt(competingId, student, clientId, undefined, 2),
        service.update(competingId, actor, {
          ...request,
          revision: competing.revision,
        }),
      ]);
      expect(race.filter(({ status }) => status === 'fulfilled')).toHaveLength(
        1,
      );
      const started = race[0].status === 'fulfilled';
      expect(await attempts.countDocuments({ quizId: competing._id })).toBe(
        started ? 1 : 0,
      );
      expect(await service.getManagementQuiz(competingId, actor)).toMatchObject(
        {
          isPublished: started,
          contentEditState: started ? 'history_locked' : 'draft',
        },
      );
    } finally {
      await attempts.deleteMany({ quizId: { $in: generatedIds } });
      await connection
        .model(Quiz.name)
        .deleteMany({ _id: { $in: generatedIds } });
      await connection
        .model(QuestionBankQuestion.name)
        .deleteMany({ createdBy: new Types.ObjectId(actor._id) });
    }
  });

  it('transfers the saved flexible attempt and rejects updates from the previous client', async () => {
    const { attempt, studentId } = await seed(60_000);
    const phone = randomUUID();
    const laptop = randomUUID();
    const quiz = String(quizId);
    const first = await service.startQuizAttempt(
      quiz,
      studentId,
      phone,
      'iPhone Mobile Safari',
    );
    expect(first.startedAt).toEqual(attempt.startedAt);
    expect(first.expiresAt).toEqual(attempt.expiresAt);
    expect(
      (
        await service.saveDraft(quiz, studentId, {
          clientId: phone,
          answers: wrong,
        })
      ).success,
    ).toBe(true);

    const second = await service.startQuizAttempt(
      quiz,
      studentId,
      laptop,
      'Windows Chrome/125',
    );
    expect(second.attemptId).toEqual(first.attemptId);
    expect(second.startedAt).toEqual(first.startedAt);
    expect(second.expiresAt).toEqual(first.expiresAt);
    expect(second.remainingSeconds).toBeLessThanOrEqual(first.remainingSeconds);
    expect(second.previousDevice).toBe('phone');
    expect(second.draftAnswers).toMatchObject(wrong);
    expect(
      await service.getAttemptStatus(quiz, studentId, phone),
    ).toMatchObject({
      state: 'moved',
      activeDevice: 'computer',
      expiresAt: first.expiresAt,
    });
    expect(
      await service.getAttemptStatus(quiz, studentId, laptop),
    ).toMatchObject({ state: 'active' });
    expect(
      await service.getAttemptStatus(
        quiz,
        String(new Types.ObjectId()),
        laptop,
      ),
    ).toMatchObject({ state: 'closed' });
    expect(
      (
        await service.saveDraft(quiz, studentId, {
          clientId: phone,
          answers: correct,
        })
      ).success,
    ).toBe(false);
    expect(
      await service.recordExit(quiz, studentId, {
        clientId: phone,
        answers: correct,
      }),
    ).toEqual({ handled: false });
    await expect(
      service.submitQuiz(quiz, studentId, {
        clientId: phone,
        answers: correct,
      }),
    ).rejects.toMatchObject({
      response: { code: 'QUIZ_ATTEMPT_MOVED' },
    });
    expect((await attempts.findById(attempt._id))?.draftAnswers).toMatchObject(
      wrong,
    );
    const receipt = await service.submitQuiz(quiz, studentId, {
      clientId: laptop,
      answers: correct,
    });
    expect(
      await service.getAttemptStatus(quiz, studentId, laptop),
    ).toMatchObject({ state: 'closed' });
    const saved = await submissions
      .find({ quizId, studentId: new Types.ObjectId(studentId) })
      .lean();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      submittedAt: receipt.submittedAt,
      answers: correct,
    });
  });

  it('checks registration for legacy starts and keeps the latest draft when the first strict exit is older', async () => {
    const quiz = String(quizId);
    const unregistered = String(new Types.ObjectId());
    await expect(service.startQuizAttempt(quiz, unregistered)).rejects.toThrow(
      'outside your registered courses',
    );
    await expect(service.getQuizForTaking(quiz, unregistered)).rejects.toThrow(
      'outside your registered courses',
    );

    const studentId = String(await enroll());
    const clientId = randomUUID();
    const quizzes = connection.model(Quiz.name);
    await quizzes.updateOne({ _id: quizId }, { $set: { allowResume: false } });
    try {
      await expect(
        service.startQuizAttempt(quiz, studentId, clientId),
      ).rejects.toMatchObject({
        response: { code: 'QUIZ_CLIENT_UPDATE_REQUIRED' },
      });
      const started = await service.startQuizAttempt(
        quiz,
        studentId,
        clientId,
        'Windows',
        2,
      );
      expect(started.strictExitLimit).toBe(1);
      await expect(
        service.startQuizAttempt(quiz, studentId, randomUUID(), 'iPhone', 2),
      ).rejects.toMatchObject({
        response: { code: 'QUIZ_STRICT_SESSION_LOCKED' },
      });
      await expect(
        service.saveDraft(quiz, studentId, {
          clientId,
          draftRevision: 2,
          answers: correct,
        }),
      ).resolves.toMatchObject({ success: true });
      await service.saveDraft(quiz, studentId, {
        clientId,
        draftRevision: 1,
        answers: wrong,
      });
      const exit = {
        clientId,
        draftRevision: 1,
        answers: wrong,
        reason: 'pagehide',
      };
      await expect(
        service.recordExit(quiz, studentId, exit),
      ).resolves.toMatchObject({
        status: 'terminated_by_exit',
        exitCount: 1,
      });
      await expect(service.recordExit(quiz, studentId, exit)).resolves.toEqual({
        handled: false,
      });
      const saved = await submissions
        .find({ quizId, studentId: new Types.ObjectId(studentId) })
        .lean();
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ score: 1, answers: correct });
    } finally {
      await quizzes.updateOne({ _id: quizId }, { $set: { allowResume: true } });
    }
  });

  it('persists a V2 draft and bank snapshot, then grades a stable randomized attempt with fractional marks', async () => {
    const isolatedCourseId = new Types.ObjectId();
    const studentId = new Types.ObjectId();
    const courseCode = `QV2-${String(isolatedCourseId)}`.toUpperCase();
    const actor: AuthenticatedUser = {
      _id: String(new Types.ObjectId()),
      name: 'Synthetic quiz admin',
      role: 'admin',
      permissions: [],
      mustChangePassword: false,
      tokenVersion: 0,
    };
    const db = connection.db!;
    try {
      await db.collection('courses').insertOne({
        _id: isolatedCourseId,
        code: courseCode,
        name: 'Quiz V2 fixture',
        isActive: true,
      });
      await db.collection('course_registrations').insertOne({
        studentId,
        courses: [courseCode],
        status: 'approved',
        createdAt: new Date(),
      });
      const payload = {
        presentationVersion: 2 as const,
        draftKey: randomUUID(),
        courseId: String(isolatedCourseId),
        title: '',
        durationMinutes: 15,
        resultsReleaseMode: 'manual' as const,
        questions: [],
      };
      const draft = await service.create(actor, payload);
      const draftId = String(draft._id);
      expect((await service.create(actor, payload))._id).toEqual(draft._id);
      expect(draft).toMatchObject({ isPublished: false, revision: 0 });
      await expect(
        service.update(draftId, actor, { revision: 0, isPublished: true }),
      ).rejects.toThrow();

      const multipleChoice = {
        id: 'v2-mcq',
        type: 'mcq' as const,
        text: 'Choose a value',
        options: ['one', 'two'],
        optionImages: [
          { optionIndex: 1, imageId: String(new Types.ObjectId()) },
        ],
        correctOptionIndex: 1,
        points: 0.5,
      };
      const trueFalse = {
        id: 'v2-tf',
        type: 'true_false' as const,
        text: 'Confirm the statement',
        options: ['True', 'False'],
        correctOptionIndex: 0,
        points: 0.25,
        source: 'excel' as const,
      };
      const competingDraft = await service.create(actor, {
        ...payload,
        draftKey: randomUUID(),
        title: 'Publish or delete',
        questions: [trueFalse, multipleChoice],
      });
      const competingId = String(competingDraft._id);
      const competingOperations = await Promise.allSettled([
        service.remove(competingId, actor),
        service.update(competingId, actor, {
          revision: competingDraft.revision,
          isPublished: true,
        }),
      ]);
      expect(
        competingOperations.filter(({ status }) => status === 'fulfilled'),
      ).toHaveLength(1);
      const competingRecord = await db
        .collection('quizzes')
        .findOne({ _id: competingDraft._id });
      if (competingOperations[0].status === 'fulfilled') {
        expect(competingRecord).toBeNull();
      } else {
        expect(competingRecord).toMatchObject({
          isPublished: true,
          publishedAt: expect.any(Date),
        });
      }
      const edited = await service.update(draftId, actor, {
        revision: 0,
        title: 'Fractional V2 quiz',
        randomizeQuestions: true,
        deliveryQuotas: [
          { type: 'mcq', points: 0.5, count: 1 },
          { type: 'true_false', points: 0.25, count: 1 },
        ],
        questions: [trueFalse, multipleChoice],
        allowReview: true,
      });
      expect(edited).toMatchObject({ totalMarks: 0.75, passingMarks: 0.375 });
      await expect(
        service.update(draftId, actor, { revision: 0, title: 'Stale edit' }),
      ).rejects.toMatchObject({ response: { code: 'QUIZ_REVISION_CONFLICT' } });
      const published = await service.update(draftId, actor, {
        revision: edited.revision,
        isPublished: true,
      });
      const bankQuestionId = published.questions.find(
        (question) => question.id === multipleChoice.id,
      )?.bankQuestionId;
      expect(bankQuestionId).toBeDefined();
      const entries = await db
        .collection('question_bank_questions')
        .find({ courseId: isolatedCourseId })
        .toArray();
      expect(entries).toHaveLength(2);
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            text: multipleChoice.text,
            source: 'manual',
            createdBy: new Types.ObjectId(actor._id),
            createdAt: expect.any(Date),
          }),
          expect.objectContaining({
            text: trueFalse.text,
            source: 'excel',
            createdBy: new Types.ObjectId(actor._id),
            createdAt: expect.any(Date),
          }),
        ]),
      );
      const duplicate = await bank.commitImport(
        String(isolatedCourseId),
        actor,
        [multipleChoice],
      );
      expect(duplicate.results).toEqual([
        expect.objectContaining({ bankQuestionId, duplicate: true }),
      ]);
      const mine = await bank.list(String(isolatedCourseId), actor, {
        mine: 1,
      });
      expect(mine.items.map(({ _id }) => String(_id))).toContain(
        bankQuestionId,
      );
      const allMine = await bank.selectAll(String(isolatedCourseId), actor, {
        mine: 1,
        capacity: 1,
      });
      expect(allMine).toMatchObject({ exceedsCapacity: true, items: [] });
      const reused = await db
        .collection('question_bank_questions')
        .findOne({ _id: new Types.ObjectId(bankQuestionId) });
      expect(reused).toMatchObject(
        entries.find((entry) => String(entry._id) === bankQuestionId)!,
      );
      await expect(service.remove(draftId, actor)).rejects.toThrow(
        'after confirming its records',
      );
      await bank.update(String(isolatedCourseId), bankQuestionId!, actor, {
        ...multipleChoice,
        text: 'Updated bank question',
        optionImages: [],
      });
      await bank.archive(String(isolatedCourseId), bankQuestionId!, actor);
      const archived = await bank.list(String(isolatedCourseId), actor, {
        status: 'archived',
      });
      const archivedEntry = archived.items.find(
        (item) => String(item._id) === bankQuestionId,
      );
      expect(
        archivedEntry!.purgeAt!.getTime() -
          archivedEntry!.archivedAt!.getTime(),
      ).toBe(45 * 86_400_000);
      expect(archived.items.map((item) => String(item._id))).toContain(
        bankQuestionId,
      );
      const active = await bank.list(String(isolatedCourseId), actor, {});
      expect(active.items.map((item) => String(item._id))).not.toContain(
        bankQuestionId,
      );
      await bank.restore(String(isolatedCourseId), bankQuestionId!, actor);
      const restored = await bank.list(String(isolatedCourseId), actor, {});
      expect(restored.items.map((item) => String(item._id))).toContain(
        bankQuestionId,
      );
      await bank.archive(String(isolatedCourseId), bankQuestionId!, actor);
      await bank.remove(String(isolatedCourseId), bankQuestionId!, actor);
      expect(
        await db
          .collection('question_bank_questions')
          .findOne({ _id: new Types.ObjectId(bankQuestionId) }),
      ).toBeNull();
      await expect(
        service.update(draftId, actor, { title: 'Edit after publication' }),
      ).rejects.toMatchObject({ response: { code: 'QUIZ_CONTENT_PUBLISHED' } });

      const clientId = randomUUID();
      const attemptsStarted = await Promise.all([
        service.startQuizAttempt(
          draftId,
          String(studentId),
          clientId,
          undefined,
          2,
        ),
        service.startQuizAttempt(
          draftId,
          String(studentId),
          clientId,
          undefined,
          2,
        ),
      ]);
      expect(attemptsStarted[0].attemptId).toEqual(
        attemptsStarted[1].attemptId,
      );
      await expect(
        service.remove(draftId, actor, { attempts: 1, submissions: 0 }),
      ).rejects.toThrow('Wait until all attempts');
      const assigned = attemptsStarted[0].quiz.questions;
      expect(assigned.map((question) => question.id)).toEqual([
        multipleChoice.id,
        trueFalse.id,
      ]);
      expect(assigned[0].text).toBe(multipleChoice.text);
      expect(assigned[0]).not.toHaveProperty('correctOptionIndex');
      expect(assigned[0]).not.toHaveProperty('optionImages');
      expect(assigned[0].imageOptionIndices).toEqual([1]);
      await expect(
        service.getStudentQuestionImage(
          draftId,
          String(studentId),
          multipleChoice.id,
          false,
          1,
        ),
      ).resolves.toMatchObject({
        imageId: multipleChoice.optionImages[0].imageId,
      });
      const selected = [
        { questionId: multipleChoice.id, selectedOptionIndex: 1 },
      ];
      const save = jest.spyOn(submissions.prototype, 'save');
      save.mockRejectedValueOnce(
        new Error('Transient submission write failure'),
      );
      try {
        await expect(
          service.submitQuiz(draftId, String(studentId), {
            answers: selected,
            clientId,
          }),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'QUIZ_FINALIZATION_PENDING',
          }),
          status: 503,
        });
      } finally {
        save.mockRestore();
      }
      await expect(
        service.getMyQuizSubmission(draftId, String(studentId)),
      ).resolves.toBeNull();
      const submitted = await service.submitQuiz(draftId, String(studentId), {
        clientId,
        answers: [{ questionId: multipleChoice.id, selectedOptionIndex: 0 }],
      });
      expect(submitted.score).toBeUndefined();
      const staffSubmissions = await service.getSubmissions(draftId, actor);
      expect(staffSubmissions).toHaveLength(1);
      expect(staffSubmissions[0]).toMatchObject({
        score: 0.5,
        assignedQuestions: [
          expect.objectContaining({ id: multipleChoice.id }),
          expect.objectContaining({ id: trueFalse.id }),
        ],
        answers: [
          expect.objectContaining({
            questionId: multipleChoice.id,
            selectedOptionIndex: 1,
          }),
          expect.objectContaining({
            questionId: trueFalse.id,
            selectedOptionIndex: -1,
          }),
        ],
      });
      await expect(
        service.getStudentQuestionImage(
          draftId,
          String(studentId),
          multipleChoice.id,
          true,
          1,
        ),
      ).rejects.toThrow('review is unavailable');
      await service.update(draftId, actor, { publishResults: true });
      const profileRead = jest
        .spyOn(connection.model(StudentProfile.name), 'findOne')
        .mockImplementationOnce(() => {
          throw new Error('Profile lookup unavailable');
        });
      try {
        await expect(
          service.getMyQuizSubmission(draftId, String(studentId)),
        ).resolves.toMatchObject({
          submittedAt: submitted.submittedAt,
          score: undefined,
          publishResults: false,
        });
      } finally {
        profileRead.mockRestore();
      }
      const review = await service.getQuizReview(draftId, String(studentId));
      expect(review.submission).toMatchObject({
        score: 0.5,
        totalMarks: 0.75,
        percentage: 66.67,
        isPassed: true,
      });
      expect(review.questions[0].text).toBe(multipleChoice.text);
      expect(review.questions[0].imageOptionIndices).toEqual([1]);
      await expect(
        service.getStudentQuestionImage(
          draftId,
          String(studentId),
          multipleChoice.id,
          true,
          1,
        ),
      ).resolves.toMatchObject({
        imageId: multipleChoice.optionImages[0].imageId,
      });
      await expect(service.deletionSummary(draftId, actor)).resolves.toEqual({
        attempts: 1,
        submissions: 1,
        active: 0,
      });
      await expect(
        service.remove(draftId, actor, { attempts: 1, submissions: 0 }),
      ).rejects.toThrow('Confirm the new counts');
      await service.remove(draftId, actor, { attempts: 1, submissions: 1 });
      expect(await attempts.countDocuments({ quizId: draftId })).toBe(0);
      expect(await submissions.countDocuments({ quizId: draftId })).toBe(0);
    } finally {
      await Promise.all([
        attempts.deleteMany({ courseId: isolatedCourseId }),
        submissions.deleteMany({ courseId: isolatedCourseId }),
        db.collection('courses').deleteOne({ _id: isolatedCourseId }),
        db.collection('course_registrations').deleteMany({ studentId }),
        db.collection('quizzes').deleteMany({ courseId: isolatedCourseId }),
        db.collection('question_bank_questions').deleteMany({
          courseId: isolatedCourseId,
        }),
      ]);
    }
  });

  it('retains the claimed answers when the submission write fails and retries the job', async () => {
    const { attempt, studentId } = await seed(-20_000);
    const viewer: AuthenticatedUser = {
      _id: new Types.ObjectId().toString(),
      name: 'Quiz administrator',
      role: 'admin',
      permissions: [],
      mustChangePassword: false,
      tokenVersion: 0,
    };
    const before = await service.getAttemptSummary(String(quizId), viewer);
    const save = jest.spyOn(submissions.prototype, 'save');
    save.mockRejectedValueOnce(new Error('Transient MongoDB write failure'));
    try {
      await expect(
        service.handleAutoSubmitJob(
          String(attempt._id),
          String(quizId),
          studentId,
        ),
      ).rejects.toThrow('Transient MongoDB write failure');
    } finally {
      save.mockRestore();
    }
    const pending = await attempts.findById(attempt._id).lean();
    expect(pending).toMatchObject({
      status: 'in_progress',
      finalization: { status: 'timed_out', answers: correct },
    });
    await expect(
      service.getAttemptSummary(String(quizId), viewer),
    ).resolves.toMatchObject({
      started: before.started,
      inProgress: before.inProgress - 1,
      finalizing: before.finalizing + 1,
    });
    await service.handleAutoSubmitJob(
      String(attempt._id),
      String(quizId),
      studentId,
    );
    const submitted = await service.submitQuiz(String(quizId), studentId, {
      answers: wrong,
    });
    const saved = await submissions
      .find({ quizId, studentId: new Types.ObjectId(studentId) })
      .lean();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ score: 1, answers: correct });
    expect(submitted.submittedAt).toEqual(saved[0].submittedAt);
    await expect(attempts.findById(attempt._id).lean()).resolves.toMatchObject({
      status: 'timed_out',
    });
    await expect(
      service.getAttemptSummary(String(quizId), viewer),
    ).resolves.toMatchObject({
      started: before.started,
      finalizing: before.finalizing,
      timedOut: before.timedOut + 1,
    });
  });

  it('acknowledges concurrent submissions once and ignores a different retry payload', async () => {
    const { attempt, studentId } = await seed(30_000);
    const receipt = await Promise.all(
      Array.from({ length: 8 }, () =>
        service.submitQuiz(String(quizId), studentId, { answers: correct }),
      ),
    );
    expect(
      new Set(receipt.map(({ submittedAt }) => submittedAt.getTime())).size,
    ).toBe(1);
    const duplicate = await service.submitQuiz(String(quizId), studentId, {
      answers: wrong,
    });
    expect(duplicate.submittedAt).toEqual(receipt[0].submittedAt);
    const saved = await submissions
      .find({ quizId, studentId: new Types.ObjectId(studentId) })
      .lean();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ score: 1, answers: correct });
    const finalized = await attempts.findById(attempt._id).lean();
    expect(finalized?.status).toBe('submitted');
    expect(finalized?.finalization).toBeUndefined();
  });

  it('uses the ingress time and keeps late draft answers out of the final submission', async () => {
    const beforeDeadline = await seed(-2000);
    await service.submitQuiz(
      String(quizId),
      beforeDeadline.studentId,
      { answers: wrong },
      new Date(beforeDeadline.attempt.expiresAt.getTime() - 1),
    );
    await expect(
      submissions
        .findOne({
          quizId,
          studentId: new Types.ObjectId(beforeDeadline.studentId),
        })
        .lean(),
    ).resolves.toMatchObject({ score: 0, answers: wrong });
    const afterDeadline = await seed(-20_000);
    await expect(
      service.saveDraft(String(quizId), afterDeadline.studentId, {
        answers: wrong,
      }),
    ).resolves.toMatchObject({ success: false });
    await Promise.all([
      service.submitQuiz(String(quizId), afterDeadline.studentId, {
        answers: wrong,
      }),
      service.handleAutoSubmitJob(
        String(afterDeadline.attempt._id),
        String(quizId),
        afterDeadline.studentId,
      ),
    ]);
    const saved = await submissions
      .find({ quizId, studentId: new Types.ObjectId(afterDeadline.studentId) })
      .lean();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      score: 1,
      answers: correct,
      submittedAt: afterDeadline.attempt.expiresAt,
      durationSeconds: Math.round(
        (afterDeadline.attempt.expiresAt.getTime() -
          afterDeadline.attempt.startedAt.getTime()) /
          1000,
      ),
    });
  });

  it('persists the strict-mode exit and its finalization together', async () => {
    const { attempt, studentId } = await seed(30_000);
    await connection
      .db!.collection('quizzes')
      .updateOne({ _id: quizId }, { $set: { allowResume: false } });
    const warning = await service.recordExit(String(quizId), studentId, {
      answers: wrong,
      reason: 'visibilitychange',
    });
    expect(warning).toMatchObject({ status: 'warning', exitCount: 1 });
    const save = jest.spyOn(submissions.prototype, 'save');
    save.mockRejectedValueOnce(new Error('Interrupted strict-mode submission'));
    try {
      await expect(
        service.recordExit(String(quizId), studentId, {
          answers: correct,
          reason: 'visibilitychange',
        }),
      ).rejects.toThrow('Interrupted strict-mode submission');
    } finally {
      save.mockRestore();
    }
    await expect(attempts.findById(attempt._id).lean()).resolves.toMatchObject({
      status: 'in_progress',
      exitCount: 2,
      finalization: { status: 'terminated_by_exit', answers: correct },
    });
    await service.handleAutoSubmitJob(
      String(attempt._id),
      String(quizId),
      studentId,
    );
    await expect(attempts.findById(attempt._id).lean()).resolves.toMatchObject({
      status: 'terminated_by_exit',
    });
  });
});
