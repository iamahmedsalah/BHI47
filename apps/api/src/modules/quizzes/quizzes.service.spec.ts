import { Types } from 'mongoose';
import {
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { QuizzesService } from './quizzes.service';
import { PERMISSIONS } from '@student-portal/shared';
import type { AuthenticatedUser } from '../auth/types/authenticated-request';
import type { QuizImageService } from './services/quiz-image.service';

describe('QuizzesService Unit Tests', () => {
  let service: QuizzesService;

  const mockQuizModel: any = jest.fn();
  const mockSubmissionModel: any = jest.fn();
  const mockAttemptModel: any = jest.fn();
  const mockCourseModel: any = {};
  const mockRegistrationModel: any = {};
  const mockStudentProfileModel: any = {};
  const mockUserModel = { find: jest.fn() };
  const mockNotificationsService: any = {
    sendNotification: jest.fn().mockResolvedValue({}),
  };
  const mockExcelService: any = {
    parseQuestionsFile: jest.fn(),
    generateQuestionsTemplate: jest.fn(),
    generateQuizAnalysisExcel: jest.fn(),
  };
  const openQuizImage = jest.fn();

  const adminUser: AuthenticatedUser = {
    _id: new Types.ObjectId().toString(),
    name: 'Admin User',
    email: 'admin@institute.edu',
    role: 'admin',
    permissions: [PERMISSIONS.QUIZZES_READ, PERMISSIONS.QUIZZES_WRITE],
    mustChangePassword: false,
    tokenVersion: 0,
  };

  const staffUser: AuthenticatedUser = {
    _id: new Types.ObjectId().toString(),
    name: 'Doctor Staff',
    email: 'doctor@institute.edu',
    role: 'staff',
    permissions: [],
    mustChangePassword: false,
    tokenVersion: 0,
  };

  const courseId = new Types.ObjectId().toString();
  const quizId = new Types.ObjectId().toString();
  const studentUserId = new Types.ObjectId().toString();

  beforeEach(() => {
    jest.clearAllMocks();

    mockAttemptModel.findOne = jest.fn();
    mockAttemptModel.findOneAndUpdate = jest.fn(async (filter, update) => {
      const previous =
        await mockAttemptModel.findOne.getMockImplementation()?.(filter);
      const attempt = {
        _id: filter._id ?? new Types.ObjectId(),
        status: 'in_progress',
        quizId: filter.quizId,
        studentId: filter.studentId ?? new Types.ObjectId(studentUserId),
        exitCount: 0,
        expiresAt: new Date(Date.now() + 60_000),
        ...previous,
      };
      if (Array.isArray(update) && update.length === 2) {
        const exitCount = attempt.exitCount + 1;
        const [force, intent] = update[1].$set.finalization.$cond;
        const answers =
          update[0].$set.draftAnswers?.$cond?.[1]?.$literal ??
          attempt.draftAnswers ??
          [];
        return {
          ...attempt,
          exitCount,
          finalization:
            force === true || exitCount >= (force.$gte?.[1] ?? 2)
              ? { ...intent, answers }
              : undefined,
        };
      }
      if (Array.isArray(update)) {
        const intent = update[0].$set.finalization;
        return {
          ...attempt,
          finalization: { ...intent, answers: attempt.draftAnswers ?? [] },
        };
      }
      return {
        ...attempt,
        ...update?.$set,
        exitCount: (attempt.exitCount ?? 0) + (update?.$inc?.exitCount ?? 0),
      };
    });
    mockAttemptModel.updateOne = jest
      .fn()
      .mockResolvedValue({ acknowledged: true });
    mockAttemptModel.updateMany = jest
      .fn()
      .mockResolvedValue({ acknowledged: true });
    mockAttemptModel.create = jest.fn();
    mockAttemptModel.find = jest.fn();
    mockAttemptModel.exists = jest.fn().mockResolvedValue(null);
    mockCourseModel.findById = jest.fn();
    mockCourseModel.find = jest.fn().mockReturnValue({
      select: () => ({
        lean: () => Promise.resolve([{ _id: new Types.ObjectId(courseId) }]),
      }),
    });
    mockQuizModel.findById = jest.fn();
    mockQuizModel.exists = jest.fn();
    mockQuizModel.find = jest.fn();
    mockQuizModel.countDocuments = jest.fn();
    mockQuizModel.findByIdAndUpdate = jest.fn();
    mockQuizModel.findByIdAndDelete = jest.fn();
    mockQuizModel.db = {
      transaction: (work: (session: object) => Promise<unknown>) => work({}),
    };
    mockQuizModel.updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    mockSubmissionModel.findOne = jest.fn();
    mockSubmissionModel.find = jest.fn();
    mockSubmissionModel.exists = jest.fn().mockResolvedValue(null);
    mockSubmissionModel.create = jest.fn();
    mockSubmissionModel.aggregate = jest.fn();
    mockRegistrationModel.find = jest.fn().mockReturnValue({
      select: () => ({
        sort: () => ({
          limit: () => ({
            lean: () => Promise.resolve([{ courses: ['TEST1'] }]),
          }),
        }),
      }),
    });
    mockStudentProfileModel.findOne = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      }),
      lean: jest.fn().mockResolvedValue(null),
    });

    mockUserModel.find.mockReturnValue({
      select: jest
        .fn()
        .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });

    service = new QuizzesService(
      mockQuizModel,
      mockSubmissionModel,
      mockAttemptModel,
      mockCourseModel,
      mockRegistrationModel,
      mockStudentProfileModel,
      mockUserModel as never,
      mockNotificationsService,
      mockExcelService,
      undefined,
      undefined,
      undefined,
      undefined,
      { open: openQuizImage } as unknown as QuizImageService,
    );
  });

  it('serves option images from the student snapshot only during take or eligible review', async () => {
    const imageId = String(new Types.ObjectId());
    const changedImageId = String(new Types.ObjectId());
    const quiz = {
      _id: new Types.ObjectId(quizId),
      courseId: new Types.ObjectId(courseId),
      presentationVersion: 2,
      isPublished: true,
      publishResults: false,
      allowReview: true,
      questions: [
        {
          id: 'assigned',
          optionImages: [{ optionIndex: 1, imageId: changedImageId }],
        },
      ],
    };
    mockQuizModel.findById.mockResolvedValue(quiz);
    const attempt = {
      status: 'in_progress',
      expiresAt: new Date(Date.now() + 30_000),
      assignedQuestions: [
        { id: 'assigned', optionImages: [{ optionIndex: 1, imageId }] },
      ],
    };
    const lean = jest.fn().mockResolvedValue(attempt);
    mockAttemptModel.findOne.mockReturnValue({ select: () => ({ lean }) });
    openQuizImage.mockResolvedValue({ contentType: 'image/png' });

    await expect(
      service.getStudentQuestionImage(
        quizId,
        studentUserId,
        'assigned',
        false,
        1,
      ),
    ).resolves.toEqual({ contentType: 'image/png' });
    expect(mockAttemptModel.findOne).toHaveBeenCalledWith({
      quizId: quiz._id,
      studentId: new Types.ObjectId(studentUserId),
    });
    await expect(
      service.getStudentQuestionImage(
        quizId,
        studentUserId,
        'assigned',
        false,
        0,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.getStudentQuestionImage(
        quizId,
        studentUserId,
        'other-question',
        false,
        1,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.getStudentQuestionImage(
        quizId,
        studentUserId,
        'assigned',
        true,
        1,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    lean.mockResolvedValue({ ...attempt, status: 'submitted' });
    await expect(
      service.getStudentQuestionImage(
        quizId,
        studentUserId,
        'assigned',
        false,
        1,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    quiz.publishResults = true;
    mockSubmissionModel.exists = jest
      .fn()
      .mockResolvedValue({ _id: new Types.ObjectId() });
    await expect(
      service.getStudentQuestionImage(
        quizId,
        studentUserId,
        'assigned',
        true,
        1,
      ),
    ).resolves.toEqual({ contentType: 'image/png' });
    expect(openQuizImage.mock.calls).toEqual([
      [courseId, imageId],
      [courseId, imageId],
    ]);
  });

  describe('randomized attempts', () => {
    function setupRandomized() {
      const questions = Array.from({ length: 30 }, (_, index) => ({
        id: `r${index}`,
        text: `Question ${index}`,
        type: index % 2 ? 'mcq' : 'true_false',
        options: ['A', 'B'],
        correctOptionIndex: 0,
        points: 1,
      }));
      const quiz = {
        _id: new Types.ObjectId(quizId),
        courseId: new Types.ObjectId(courseId),
        title: 'Random quiz',
        isPublished: true,
        allowResume: true,
        publishResults: true,
        allowReview: true,
        durationMinutes: 15,
        totalMarks: 10,
        passingMarks: 5,
        randomizeQuestions: true,
        mcqCount: 5,
        trueFalseCount: 5,
        questions,
      };
      const assignedQuestions = questions.slice(0, 10);
      const attempt = {
        _id: new Types.ObjectId(),
        status: 'in_progress',
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 900000),
        assignedQuestions,
        draftAnswers: assignedQuestions.map((q) => ({
          questionId: q.id,
          selectedOptionIndex: 0,
        })),
        save: jest.fn().mockResolvedValue(undefined),
      };
      mockQuizModel.findById.mockResolvedValue(quiz);
      mockSubmissionModel.findOne.mockResolvedValue(null);
      mockAttemptModel.findOne.mockResolvedValue(attempt);
      return { quiz, attempt };
    }

    it('persists a selection on first start and returns the saved version on resume', async () => {
      const { quiz } = setupRandomized();
      mockAttemptModel.findOne.mockResolvedValue(null);
      let savedAttempt: Record<string, unknown> | undefined;
      mockAttemptModel.mockImplementation(function (
        this: Record<string, unknown>,
        data: Record<string, unknown>,
      ) {
        Object.assign(this, data);
        this._id = new Types.ObjectId();
        this.save = jest.fn().mockImplementation(() => {
          savedAttempt = { ...this };
          return Promise.resolve(this);
        });
      });
      const first = await service.startQuizAttempt(quizId, studentUserId);
      expect(first.quiz.questions).toHaveLength(10);
      expect(savedAttempt?.assignedQuestions).toHaveLength(10);
      expect(first.quiz.questions.filter((q) => q.type === 'mcq')).toHaveLength(
        5,
      );
      mockAttemptModel.findOne.mockResolvedValue(savedAttempt);
      quiz.questions = [];
      const resumed = await service.startQuizAttempt(quizId, studentUserId);
      expect(resumed.quiz.questions).toEqual(first.quiz.questions);
      expect(resumed.isResumed).toBe(true);
    });

    it('resumes the saved selection, hides answers, and bypasses the public bank', async () => {
      const { quiz, attempt } = setupRandomized();
      quiz.questions = [];
      const result = await service.startQuizAttempt(quizId, studentUserId);
      expect(result.quiz.questions.map((q) => q.id)).toEqual(
        attempt.assignedQuestions.map((q) => q.id),
      );
      expect(result.quiz.questions).toHaveLength(10);
      expect(result.quiz.questions[0]).not.toHaveProperty('correctOptionIndex');
      expect(result.quiz.questions[0]).not.toHaveProperty('explanation');
      expect(result.quiz.totalMarks).toBe(10);
      expect(result.isResumed).toBe(true);
    });

    it('grades only saved questions and ignores injected answers from the bank', async () => {
      const { attempt } = setupRandomized();
      mockAttemptModel.findOne.mockResolvedValue(attempt);
      mockSubmissionModel.mockImplementation(function (
        this: Record<string, unknown>,
        data: Record<string, unknown>,
      ) {
        Object.assign(this, data);
        this.save = jest.fn().mockResolvedValue(data);
      });
      const result = await service.submitQuiz(quizId, studentUserId, {
        answers: [
          ...attempt.draftAnswers,
          { questionId: 'r29', selectedOptionIndex: 0 },
        ],
      });
      expect(result.score).toBe(10);
      expect(result.totalMarks).toBe(10);
      expect(result.percentage).toBe(100);
      expect(result.answers).toHaveLength(10);
      expect(
        result.answers?.some((answer) => answer.questionId === 'r29'),
      ).toBe(false);
    });

    it('auto-submits the saved selection on timeout', async () => {
      const { attempt } = setupRandomized();
      attempt.expiresAt = new Date(Date.now() - 20_000);
      mockAttemptModel.findOne.mockResolvedValue(attempt);
      const save = jest.fn().mockResolvedValue({});
      mockSubmissionModel.mockImplementation(function (
        this: Record<string, unknown>,
        data: Record<string, unknown>,
      ) {
        Object.assign(this, data);
        this.save = save;
      });
      await service.handleAutoSubmitJob(
        String(attempt._id),
        quizId,
        studentUserId,
      );
      expect(mockSubmissionModel).toHaveBeenCalledWith(
        expect.objectContaining({
          score: 10,
          totalMarks: 10,
          percentage: 100,
          answers: expect.arrayContaining([
            expect.objectContaining({ questionId: 'r0' }),
          ]),
        }),
      );
      expect(mockAttemptModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'in_progress' }),
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'timed_out' }),
        }),
      );
      expect(save).toHaveBeenCalled();
    });

    it('reviews only the saved selection even if the bank has been edited', async () => {
      const { quiz, attempt } = setupRandomized();
      Object.assign(quiz, { endsAt: new Date(Date.now() - 1000) });
      quiz.questions = [];
      mockSubmissionModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          score: 10,
          totalMarks: 10,
          answers: attempt.assignedQuestions.map((q) => ({
            questionId: q.id,
            selectedOptionIndex: 0,
            isCorrect: true,
            pointsAwarded: 1,
          })),
        }),
      });
      const result = await service.getQuizReview(quizId, studentUserId);
      expect(result.questions).toHaveLength(10);
      expect(result.questions.map((q) => q.id)).toEqual(
        attempt.assignedQuestions.map((q) => q.id),
      );
      expect(result.questions.every((q) => q.isCorrect)).toBe(true);
    });
  });

  describe('create()', () => {
    it.each(['doctor', 'teaching_assistant', 'assistant_lecturer'] as const)(
      'defaults assigned %s quizzes to automatic marks and manual review',
      async (staffType) => {
        mockCourseModel.findById.mockResolvedValue({
          _id: new Types.ObjectId(courseId),
          code: 'CS101',
          name: 'Course',
          teachingAssistants: [{ _id: new Types.ObjectId(staffUser._id) }],
        });
        mockQuizModel.mockImplementation(function (
          this: Record<string, unknown>,
          data: Record<string, unknown>,
        ) {
          Object.assign(this, data);
          this.save = jest.fn().mockResolvedValue(data);
        });
        const quiz = await service.create(
          { ...staffUser, staffType },
          {
            courseId,
            title: 'Defaults',
            durationMinutes: 15,
            endsAt: new Date(Date.now() + 3600000).toISOString(),
            questions: [],
          },
        );
        expect(quiz).toMatchObject({
          resultsReleaseMode: 'after_close',
          reviewReleaseMode: 'manual',
          publishResults: false,
          allowReview: false,
        });
      },
    );

    it.each(['doctor', 'teaching_assistant', 'assistant_lecturer'] as const)(
      'rejects unassigned %s even with quiz write permission',
      async (staffType) => {
        mockCourseModel.findById.mockResolvedValue({
          _id: new Types.ObjectId(courseId),
          doctorIds: [new Types.ObjectId()],
        });
        await expect(
          service.create(
            {
              ...staffUser,
              staffType,
              permissions: [PERMISSIONS.QUIZZES_WRITE],
            },
            {
              courseId,
              title: 'Unassigned',
              durationMinutes: 15,
              questions: [],
            },
          ),
        ).rejects.toThrow(ForbiddenException);
      },
    );

    it('throws BadRequestException for invalid courseId', async () => {
      await expect(
        service.create(adminUser, {
          courseId: 'invalid-id',
          title: 'Quiz 1',
          durationMinutes: 15,
          questions: [],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException if course does not exist', async () => {
      mockCourseModel.findById.mockResolvedValue(null);

      await expect(
        service.create(adminUser, {
          courseId,
          title: 'Quiz 1',
          durationMinutes: 15,
          questions: [],
        } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException if staff is not assigned doctor and lacks QUIZZES_WRITE', async () => {
      mockCourseModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(courseId),
        code: 'CS101',
        name: 'Computer Science',
        doctorId: new Types.ObjectId(), // Different doctor
      });

      await expect(
        service.create(staffUser, {
          courseId,
          title: 'Quiz 1',
          durationMinutes: 15,
          questions: [],
        } as any),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows staff if they are the course doctor and calculates marks correctly', async () => {
      const staffDoctorId = new Types.ObjectId(staffUser._id);
      mockCourseModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(courseId),
        code: 'CS101',
        name: 'Computer Science',
        doctorId: staffDoctorId,
      });

      const savedQuiz = { _id: new Types.ObjectId() };
      function MockQuizInstance(this: any, data: any) {
        Object.assign(this, data);
        this.save = jest.fn().mockResolvedValue(savedQuiz);
      }
      mockQuizModel.mockImplementation(MockQuizInstance);

      const result = await service.create(staffUser, {
        courseId,
        title: 'Midterm Quiz',
        durationMinutes: 20,
        questions: [
          {
            id: 'q1',
            text: 'Question 1',
            type: 'mcq',
            options: ['A', 'B'],
            correctOptionIndex: 0,
            points: 2,
          },
          {
            id: 'q2',
            text: 'Question 2',
            type: 'true_false',
            options: ['True', 'False'],
            correctOptionIndex: 1,
            points: 3,
          },
        ],
      } as any);

      expect(result).toBe(savedQuiz);
    });

    it('throws BadRequestException if endsAt is before or equal to startsAt', async () => {
      mockCourseModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(courseId),
        code: 'CS101',
        name: 'Computer Science',
      });

      await expect(
        service.create(adminUser, {
          courseId,
          title: 'Quiz 1',
          durationMinutes: 15,
          startsAt: '2026-10-15T12:00:00Z',
          endsAt: '2026-10-15T10:00:00Z',
          questions: [],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findOne()', () => {
    it('throws BadRequestException for invalid quiz ID', async () => {
      await expect(service.findOne('bad-id')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException if quiz is not found', async () => {
      mockQuizModel.findById.mockResolvedValue(null);
      await expect(service.findOne(quizId)).rejects.toThrow(NotFoundException);
    });

    it('returns quiz document if found', async () => {
      const mockQuiz = { _id: new Types.ObjectId(quizId), title: 'Quiz 1' };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);

      const result = await service.findOne(quizId);
      expect(result).toEqual(mockQuiz);
    });
  });

  it('gives assigned colleagues read access and limits quiz mutations to the owner or course supervisor', async () => {
    const creatorId = new Types.ObjectId();
    const staff = {
      ...staffUser,
      staffType: 'doctor',
      permissions: [PERMISSIONS.QUIZZES_WRITE],
    };
    const quiz = {
      _id: quizId,
      courseId,
      creatorId,
      toObject: () => ({ creatorId }),
    };
    const course = {
      doctorIds: [creatorId, new Types.ObjectId(staff._id)],
      contentSupervisorId: undefined as Types.ObjectId | undefined,
    };
    mockQuizModel.findById.mockResolvedValue(quiz);
    mockCourseModel.findById.mockReturnValue({
      select: () => ({ lean: () => Promise.resolve(course) }),
    });
    mockUserModel.find.mockReturnValueOnce({
      select: () => ({
        lean: () =>
          Promise.resolve([
            {
              _id: creatorId,
              name: 'Sami',
              nameAr: 'سامي',
              staffType: 'doctor',
            },
          ]),
      }),
    });
    await expect(
      service.getManagementQuiz(quizId, staff),
    ).resolves.toMatchObject({
      canEdit: false,
      canDelete: false,
      creatorNameAr: 'د. سامي',
      creatorNameEn: 'Dr. Sami',
    });
    expect(mockUserModel.find).toHaveBeenCalledWith({
      _id: { $in: [String(creatorId)] },
      role: { $in: ['staff', 'admin'] },
    });
    await expect(
      service.update(quizId, staff, { publishResults: true }),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.remove(quizId, staff)).rejects.toThrow(
      ForbiddenException,
    );
    expect(mockQuizModel.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(mockQuizModel.findByIdAndDelete).not.toHaveBeenCalled();
    await expect(
      service.getManagementQuiz(quizId, { ...staff, _id: String(creatorId) }),
    ).resolves.toMatchObject({ canEdit: true });
    course.contentSupervisorId = new Types.ObjectId(staff._id);
    await expect(
      service.getManagementQuiz(quizId, staff),
    ).resolves.toMatchObject({ canDelete: true });
    course.doctorIds = [creatorId];
    await expect(service.getManagementQuiz(quizId, staff)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.exportQuizAnalysis(quizId, staff)).rejects.toThrow(
      ForbiddenException,
    );
  });

  describe('getQuizForTaking() - Security: Answer Sanitization', () => {
    it('throws ForbiddenException if quiz is not published', async () => {
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        isPublished: false,
      });

      await expect(
        service.getQuizForTaking(quizId, studentUserId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ConflictException if student already submitted quiz', async () => {
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        isPublished: true,
      });
      mockSubmissionModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        score: 5,
      });

      await expect(
        service.getQuizForTaking(quizId, studentUserId),
      ).rejects.toThrow(ConflictException);
    });

    it('strips correctOptionIndex and explanations so student cannot see answers', async () => {
      const testStartsAt = new Date(Date.now() - 3600000);
      const testEndsAt = new Date(Date.now() + 3600000);

      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        title: 'Exam Quiz',
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        durationMinutes: 15,
        totalMarks: 5,
        passingMarks: 3,
        isPublished: true,
        questions: [
          {
            id: 'q1',
            text: 'What is 2 + 2?',
            type: 'mcq',
            options: ['3', '4', '5'],
            correctOptionIndex: 1, // MUST BE STRIPPED
            explanation: 'Basic math', // MUST BE STRIPPED
            points: 5,
          },
        ],
        startsAt: testStartsAt,
        endsAt: testEndsAt,
      });
      mockSubmissionModel.findOne.mockResolvedValue(null);

      const result = await service.getQuizForTaking(quizId, studentUserId);

      expect(result.questions).toHaveLength(1);
      expect((result.questions[0] as any).correctOptionIndex).toBeUndefined();
      expect((result.questions[0] as any).explanation).toBeUndefined();
      expect(result.questions[0].options).toEqual(['3', '4', '5']);
      expect(result.questions[0].text).toBe('What is 2 + 2?');
      expect(result.startsAt).toEqual(testStartsAt);
      expect(result.endsAt).toEqual(testEndsAt);
    });
  });

  describe('submitQuiz() - Auto-Grading & Results', () => {
    it('calculates score correctly and marks passing status', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        isPublished: true,
        publishResults: true,
        totalMarks: 4,
        passingMarks: 2,
        allowReview: true,
        questions: [
          {
            id: 'q1',
            text: 'Question 1',
            type: 'mcq',
            options: ['A', 'B', 'C'],
            correctOptionIndex: 1, // B is correct
            points: 2,
          },
          {
            id: 'q2',
            text: 'Question 2',
            type: 'true_false',
            options: ['True', 'False'],
            correctOptionIndex: 0, // True is correct
            points: 2,
          },
        ],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);
      mockSubmissionModel.findOne.mockResolvedValue(null);
      mockStudentProfileModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          userId: new Types.ObjectId(studentUserId),
          studentCode: '2026001',
          fullName: 'Ahmed Ali',
        }),
      });

      const savedSubmission = {
        _id: new Types.ObjectId(),
        score: 4,
        totalMarks: 4,
        percentage: 100,
        isPassed: true,
      };

      function MockSubmissionInstance(this: any, data: any) {
        Object.assign(this, data);
        this.save = jest.fn().mockResolvedValue(savedSubmission);
      }
      mockSubmissionModel.mockImplementation(MockSubmissionInstance);

      const result = await service.submitQuiz(quizId, studentUserId, {
        answers: [
          { questionId: 'q1', selectedOptionIndex: 1 }, // Correct (+2)
          { questionId: 'q2', selectedOptionIndex: 0 }, // Correct (+2)
        ],
        durationSeconds: 120,
      });

      expect(result.score).toBe(4);
      expect(result.percentage).toBe(100);
      expect(result.isPassed).toBe(true);
      expect(result.answers?.filter((a: any) => a.isCorrect)).toHaveLength(2);
    });

    it('calculates failing score when answers are incorrect', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        isPublished: true,
        publishResults: true,
        totalMarks: 4,
        passingMarks: 2,
        allowReview: true,
        questions: [
          {
            id: 'q1',
            text: 'Question 1',
            type: 'mcq',
            options: ['A', 'B'],
            correctOptionIndex: 0,
            points: 2,
          },
          {
            id: 'q2',
            text: 'Question 2',
            type: 'mcq',
            options: ['A', 'B'],
            correctOptionIndex: 1,
            points: 2,
          },
        ],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);
      mockSubmissionModel.findOne.mockResolvedValue(null);
      mockStudentProfileModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          userId: new Types.ObjectId(studentUserId),
          studentCode: '2026002',
          fullName: 'Sara Omar',
        }),
      });

      function MockSubmissionInstance(this: any, data: any) {
        Object.assign(this, data);
        this.save = jest.fn().mockResolvedValue({ _id: new Types.ObjectId() });
      }
      mockSubmissionModel.mockImplementation(MockSubmissionInstance);

      const result = await service.submitQuiz(quizId, studentUserId, {
        answers: [
          { questionId: 'q1', selectedOptionIndex: 1 }, // Wrong
          { questionId: 'q2', selectedOptionIndex: 0 }, // Wrong
        ],
        durationSeconds: 85,
      });

      expect(result.score).toBe(0);
      expect(result.percentage).toBe(0);
      expect(result.isPassed).toBe(false);
      expect(result.answers?.filter((a: any) => a.isCorrect)).toHaveLength(0);
    });

    it('masks score and answers when publishResults is false', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        isPublished: true,
        publishResults: false,
        totalMarks: 4,
        passingMarks: 2,
        allowReview: true,
        questions: [
          {
            id: 'q1',
            text: 'Question 1',
            type: 'mcq',
            options: ['A', 'B'],
            correctOptionIndex: 0,
            points: 2,
          },
        ],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);
      mockSubmissionModel.findOne.mockResolvedValue(null);
      mockStudentProfileModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          userId: new Types.ObjectId(studentUserId),
          studentCode: '2026003',
          fullName: 'Ali Omar',
        }),
      });

      function MockSubmissionInstance(this: any, data: any) {
        Object.assign(this, data);
        this.save = jest.fn().mockResolvedValue({ _id: new Types.ObjectId() });
      }
      mockSubmissionModel.mockImplementation(MockSubmissionInstance);

      const result = await service.submitQuiz(quizId, studentUserId, {
        answers: [{ questionId: 'q1', selectedOptionIndex: 0 }],
        durationSeconds: 30,
      });

      expect(result.score).toBeUndefined();
      expect(result.percentage).toBeUndefined();
      expect(result.isPassed).toBeUndefined();
      expect(result.publishResults).toBe(false);
      expect(result.answers).toBeUndefined();
    });
  });

  describe('getQuizReview', () => {
    it('opens scheduled marks and review exactly at closing using current server time', async () => {
      const closing = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(closing - 1);
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        isPublished: true,
        title: 'Scheduled',
        endsAt: new Date(closing),
        resultsReleaseMode: 'after_close',
        reviewReleaseMode: 'after_close',
        publishResults: false,
        allowReview: false,
        questions: [],
      });
      mockSubmissionModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({ score: 4, answers: [] }),
      });
      try {
        await expect(
          service.getQuizReview(quizId, studentUserId),
        ).rejects.toThrow(ForbiddenException);
        clock.mockReturnValue(closing);
        expect(
          (await service.getQuizReview(quizId, studentUserId)).submission.score,
        ).toBe(4);
        mockSubmissionModel.findOne.mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        });
        await expect(
          service.getQuizReview(quizId, studentUserId),
        ).rejects.toThrow(ForbiddenException);
      } finally {
        clock.mockRestore();
      }
    });
    it('throws ForbiddenException if quiz allowReview is false', async () => {
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        title: 'Quiz 1',
        allowReview: false,
      });

      await expect(
        service.getQuizReview(quizId, studentUserId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException if quiz publishResults is false', async () => {
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        title: 'Quiz 1',
        allowReview: true,
        publishResults: false,
      });

      await expect(
        service.getQuizReview(quizId, studentUserId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException if endsAt is in the future', async () => {
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        title: 'Quiz 1',
        allowReview: true,
        publishResults: true,
        endsAt: new Date(Date.now() + 3600000), // 1 hour in future
      });

      await expect(
        service.getQuizReview(quizId, studentUserId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns questions with correct answers and student answers when period has ended', async () => {
      const pastDate = new Date(Date.now() - 3600000);
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        title: 'Quiz 1',
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        allowReview: true,
        publishResults: true,
        endsAt: pastDate,
        isPublished: true,
        totalMarks: 5,
        passingMarks: 3,
        questions: [
          {
            id: 'q1',
            text: 'What is 2+2?',
            type: 'mcq',
            options: ['3', '4', '5'],
            correctOptionIndex: 1,
            points: 2,
            explanation: 'Math basic',
          },
        ],
      });

      mockSubmissionModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          quizId: new Types.ObjectId(quizId),
          studentId: new Types.ObjectId(studentUserId),
          score: 2,
          totalMarks: 2,
          percentage: 100,
          isPassed: true,
          submittedAt: pastDate,
          durationSeconds: 120,
          answers: [
            {
              questionId: 'q1',
              selectedOptionIndex: 1,
              isCorrect: true,
              pointsAwarded: 2,
            },
          ],
        }),
      });

      const res = await service.getQuizReview(quizId, studentUserId);
      expect(res.quiz.title).toBe('Quiz 1');
      expect(res.submission.score).toBe(2);
      expect(res.questions).toHaveLength(1);
      expect(res.questions[0].correctOptionIndex).toBe(1);
      expect(res.questions[0].studentSelectedOptionIndex).toBe(1);
      expect(res.questions[0].isCorrect).toBe(true);
      expect(res.questions[0].explanation).toBe('Math basic');
    });
  });

  describe('automatic release validation and student response masking', () => {
    it.each(['resultsReleaseMode', 'reviewReleaseMode'] as const)(
      'requires a closing time when creating or updating %s',
      async (field) => {
        mockCourseModel.findById.mockResolvedValue({
          _id: new Types.ObjectId(courseId),
          code: 'CS101',
          name: 'Course',
        });
        mockQuizModel.mockImplementation(function (
          this: Record<string, unknown>,
          data: Record<string, unknown>,
        ) {
          Object.assign(this, data);
        });
        await expect(
          service.create(adminUser, {
            courseId,
            title: 'Scheduled',
            durationMinutes: 15,
            questions: [],
            [field]: 'after_close',
          }),
        ).rejects.toThrow(BadRequestException);
        mockQuizModel.findById.mockResolvedValue({
          _id: new Types.ObjectId(quizId),
          durationMinutes: 15,
        });
        await expect(
          service.update(quizId, adminUser, { [field]: 'after_close' }),
        ).rejects.toThrow(BadRequestException);
      },
    );

    it('creates new quizzes with manual hidden marks and disabled review', async () => {
      mockCourseModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(courseId),
        code: 'CS101',
        name: 'Course',
      });
      mockQuizModel.mockImplementation(function (
        this: Record<string, unknown>,
        data: Record<string, unknown>,
      ) {
        Object.assign(this, data);
        this.save = jest.fn().mockResolvedValue(data);
      });
      await expect(
        service.create(adminUser, {
          courseId,
          title: 'Manual',
          durationMinutes: 15,
          questions: [],
        }),
      ).resolves.toMatchObject({
        publishResults: false,
        allowReview: false,
        resultsReleaseMode: 'manual',
        reviewReleaseMode: 'manual',
      });
    });

    it.each(['submit', 'exit'] as const)(
      '%s filters hidden scores and early correctness details through the same policy',
      async (operation) => {
        const closing = Date.now() + 60000;
        const quiz = {
          _id: new Types.ObjectId(quizId),
          courseId: new Types.ObjectId(courseId),
          isPublished: true,
          allowResume: false,
          publishResults: false,
          allowReview: false,
          resultsReleaseMode: 'after_close',
          reviewReleaseMode: 'after_close',
          endsAt: new Date(closing),
          totalMarks: 2,
          questions: [{ id: 'q1', correctOptionIndex: 0, points: 2 }],
        };
        mockQuizModel.findById.mockResolvedValue(quiz);
        mockSubmissionModel.findOne.mockResolvedValue(null);
        mockSubmissionModel.mockImplementation(function (
          this: Record<string, unknown>,
          data: Record<string, unknown>,
        ) {
          Object.assign(this, data);
          this.save = jest.fn().mockResolvedValue(data);
        });
        mockAttemptModel.findOne.mockImplementation(() =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            status: 'in_progress',
            exitCount: 1,
            draftAnswers: [{ questionId: 'q1', selectedOptionIndex: 0 }],
            save: jest.fn().mockResolvedValue(undefined),
          }),
        );
        const response = async () => {
          if (operation === 'submit')
            return service.submitQuiz(quizId, studentUserId, {
              answers: [{ questionId: 'q1', selectedOptionIndex: 0 }],
            });
          const result = await service.recordExit(quizId, studentUserId, {
            reason: 'force_terminate',
          });
          if (!('submission' in result))
            throw new Error('Expected a forced submission');
          return result.submission;
        };
        const clock = jest.spyOn(Date, 'now').mockReturnValue(closing - 1);
        try {
          expect(await response()).toMatchObject({
            publishResults: false,
            canReview: false,
            score: undefined,
            answers: undefined,
          });
          quiz.resultsReleaseMode = 'manual';
          quiz.publishResults = true;
          quiz.allowReview = true;
          expect(await response()).toMatchObject({
            publishResults: true,
            score: 2,
            canReview: false,
            answers: undefined,
          });
          quiz.resultsReleaseMode = 'after_close';
          clock.mockReturnValue(closing);
          expect(await response()).toMatchObject({
            publishResults: true,
            score: 2,
            canReview: true,
            answers: [{ questionId: 'q1', isCorrect: true }],
          });
        } finally {
          clock.mockRestore();
        }
      },
    );
  });

  describe('startQuizAttempt & saveDraft - Flexible Resume Mode', () => {
    it('creates a new attempt when starting for the first time', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        title: 'Quiz 1',
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        durationMinutes: 15,
        totalMarks: 5,
        passingMarks: 3,
        isPublished: true,
        allowResume: true,
        questions: [{ id: 'q1', text: 'Q1', options: ['A', 'B'], points: 5 }],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);
      mockSubmissionModel.findOne.mockResolvedValue(null);
      mockAttemptModel.findOne.mockResolvedValue(null);

      function MockAttemptInstance(this: any, data: any) {
        Object.assign(this, data);
        this._id = new Types.ObjectId();
        this.save = jest.fn().mockResolvedValue(this);
      }
      mockAttemptModel.mockImplementation(MockAttemptInstance);

      const result = await service.startQuizAttempt(quizId, studentUserId);
      expect(result.isResumed).toBe(false);
      expect(result.allowResume).toBe(true);
      expect(result.draftAnswers).toEqual([]);
      expect(result.remainingSeconds).toBe(15 * 60);
    });

    it('resumes in-progress attempt, recalculates remaining time, and restores clean draft answers', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        title: 'Quiz 1',
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        durationMinutes: 15,
        totalMarks: 5,
        passingMarks: 3,
        isPublished: true,
        allowResume: true,
        questions: [{ id: 'q1', text: 'Q1', options: ['A', 'B'], points: 5 }],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);
      mockSubmissionModel.findOne.mockResolvedValue(null);

      const startedAt = new Date(Date.now() - 120 * 1000); // 2 minutes ago
      const existingAttempt = {
        _id: new Types.ObjectId(),
        quizId: new Types.ObjectId(quizId),
        studentId: new Types.ObjectId(studentUserId),
        status: 'in_progress',
        startedAt,
        expiresAt: new Date(startedAt.getTime() + 15 * 60 * 1000),
        allowResume: true,
        draftAnswers: [
          { questionId: 'q1', selectedOptionIndex: 1 },
          { questionId: 'q2', selectedOptionIndex: -1 }, // Should be stripped out
        ],
        save: jest.fn().mockResolvedValue(true),
      };
      mockAttemptModel.findOne.mockResolvedValue(existingAttempt);

      const result = await service.startQuizAttempt(quizId, studentUserId);
      expect(result.isResumed).toBe(true);
      expect(result.allowResume).toBe(true);
      expect(result.remainingSeconds).toBeLessThanOrEqual(13 * 60);
      expect(result.remainingSeconds).toBeGreaterThanOrEqual(12 * 60);
      expect(result.draftAnswers).toEqual([
        { questionId: 'q1', selectedOptionIndex: 1 },
      ]);
      expect(existingAttempt.save).toHaveBeenCalled();
    });

    it('saves draft answers and filters invalid negative options', async () => {
      mockQuizModel.exists.mockResolvedValue({ _id: quizId });
      mockAttemptModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(),
        draftAnswers: [{ questionId: 'q1', selectedOptionIndex: 0 }],
      });

      const res = await service.saveDraft(quizId, studentUserId, {
        answers: [
          { questionId: 'q1', selectedOptionIndex: 0 },
          { questionId: 'q2', selectedOptionIndex: -1 },
        ],
      });

      expect(res.success).toBe(true);
      expect(mockAttemptModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'in_progress',
        }),
        expect.objectContaining({
          $set: expect.objectContaining({
            draftAnswers: [{ questionId: 'q1', selectedOptionIndex: 0 }],
          }),
        }),
        { returnDocument: 'after', updatePipeline: false },
      );
    });

    it('issues warning without auto-submitting on first anti-cheat violation in strict mode', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        title: 'Strict Quiz',
        allowResume: false,
        questions: [
          {
            id: 'q1',
            text: 'Q1',
            options: ['A', 'B'],
            points: 5,
            correctOptionIndex: 0,
          },
        ],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);

      const existingAttempt = {
        _id: new Types.ObjectId(),
        quizId: new Types.ObjectId(quizId),
        studentId: new Types.ObjectId(studentUserId),
        status: 'in_progress',
        exitCount: 0,
        draftAnswers: [],
        save: jest.fn().mockResolvedValue(true),
      };
      mockAttemptModel.findOne.mockResolvedValue(existingAttempt);

      const res = await service.recordExit(quizId, studentUserId, {
        answers: [{ questionId: 'q1', selectedOptionIndex: 1 }],
        reason: 'visibilitychange',
      });

      expect(res.status).toBe('warning');
      expect((res as any).exitCount).toBe(1);
      expect(mockAttemptModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Array),
        { returnDocument: 'after', updatePipeline: true },
      );
      expect(mockSubmissionModel.create).not.toHaveBeenCalled();
    });

    it('auto-submits and terminates attempt on second anti-cheat violation in strict mode', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        title: 'Strict Quiz',
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        totalMarks: 5,
        passingMarks: 3,
        allowResume: false,
        questions: [
          {
            id: 'q1',
            text: 'Q1',
            options: ['A', 'B'],
            points: 5,
            correctOptionIndex: 0,
          },
        ],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);

      const existingAttempt = {
        _id: new Types.ObjectId(),
        quizId: new Types.ObjectId(quizId),
        courseId: new Types.ObjectId(courseId),
        studentId: new Types.ObjectId(studentUserId),
        status: 'in_progress',
        exitCount: 1, // Already had 1 violation
        draftAnswers: [{ questionId: 'q1', selectedOptionIndex: 0 }],
        save: jest.fn().mockResolvedValue(true),
      };
      mockAttemptModel.findOne.mockResolvedValue(existingAttempt);
      mockSubmissionModel.findOne.mockResolvedValue(null);
      mockSubmissionModel.create = jest.fn().mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          quizId: new Types.ObjectId(quizId),
          studentId: new Types.ObjectId(studentUserId),
          score: 5,
          totalMarks: 5,
          percentage: 100,
          isPassed: true,
          status: 'terminated_by_exit',
          submittedAt: new Date(),
        },
      ]);

      const res = await service.recordExit(quizId, studentUserId, {
        answers: [{ questionId: 'q1', selectedOptionIndex: 0 }],
        reason: 'visibilitychange',
      });

      expect(res.status).toBe('terminated_by_exit');
      expect((res as any).exitCount).toBe(2);
      expect(mockAttemptModel.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'terminated_by_exit' }),
        }),
      );
    });

    it('allows in-progress attempt to be resumed in strict mode if exitCount is below threshold', async () => {
      const mockQuiz = {
        _id: new Types.ObjectId(quizId),
        title: 'Strict Quiz',
        courseId: new Types.ObjectId(courseId),
        courseCode: 'CS101',
        courseName: 'Intro to CS',
        durationMinutes: 15,
        totalMarks: 5,
        passingMarks: 3,
        isPublished: true,
        allowResume: false,
        questions: [{ id: 'q1', text: 'Q1', options: ['A', 'B'], points: 5 }],
      };
      mockQuizModel.findById.mockResolvedValue(mockQuiz);
      mockSubmissionModel.findOne.mockResolvedValue(null);

      const startedAt = new Date(Date.now() - 60 * 1000);
      const existingAttempt = {
        _id: new Types.ObjectId(),
        quizId: new Types.ObjectId(quizId),
        studentId: new Types.ObjectId(studentUserId),
        status: 'in_progress',
        startedAt,
        expiresAt: new Date(startedAt.getTime() + 15 * 60 * 1000),
        allowResume: false,
        exitCount: 1, // Only 1 exit, below threshold of 2
        draftAnswers: [{ questionId: 'q1', selectedOptionIndex: 1 }],
        save: jest.fn().mockResolvedValue(true),
      };
      mockAttemptModel.findOne.mockResolvedValue(existingAttempt);

      const result = await service.startQuizAttempt(quizId, studentUserId);
      expect(result.isResumed).toBe(true);
      expect(result.allowResume).toBe(false);
      expect(result.remainingSeconds).toBeGreaterThan(13 * 60);
      expect(existingAttempt.status).toBe('in_progress');
    });
  });

  describe('exportQuizAnalysis()', () => {
    beforeEach(() => {
      mockAttemptModel.find.mockReturnValue({
        select: jest
          .fn()
          .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
    });

    it('successfully exports analysis report when submissions exist (including Arabic title)', async () => {
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        title: 'كويز - 1',
        titleAr: 'كويز - 1',
        courseId: new Types.ObjectId(courseId),
        creatorId: new Types.ObjectId(adminUser._id),
        totalMarks: 5,
        passingMarks: 3,
      });

      mockSubmissionModel.find = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            {
              studentCode: '272055',
              studentName: 'ياسمين احمد عبدالجواد',
              score: 0,
              totalMarks: 5,
              percentage: 0,
              isPassed: false,
              submittedAt: new Date(),
            },
          ]),
        }),
      });

      mockStudentProfileModel.find = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            {
              studentCode: '272055',
              fullName: 'Yasmin Ahmed',
              fullNameAr: 'ياسمين احمد عبدالجواد',
            },
          ]),
        }),
      });

      const mockExportResult = {
        buffer: Buffer.from('mock-excel-data'),
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: 'quiz-analysis-كويز - 1.xlsx',
      };
      mockExcelService.generateQuizAnalysisExcel.mockResolvedValue(
        mockExportResult,
      );

      const result = await service.exportQuizAnalysis(quizId, adminUser);
      expect(result).toBe(mockExportResult);
      expect(mockExcelService.generateQuizAnalysisExcel).toHaveBeenCalled();
    });

    it('includes the enrolled student’s attempt even when no submissions exist', async () => {
      const studentId = new Types.ObjectId();
      const startedAt = new Date('2026-12-14T18:00:00Z');
      mockAttemptModel.find.mockReturnValue({
        select: jest
          .fn()
          .mockReturnValue({
            lean: jest
              .fn()
              .mockResolvedValue([
                { studentId, startedAt, status: 'in_progress' },
              ]),
          }),
      });
      mockStudentProfileModel.find.mockReturnValue({
        select: jest
          .fn()
          .mockReturnValue({
            lean: jest
              .fn()
              .mockResolvedValue([
                {
                  userId: studentId,
                  studentCode: 'TEST01',
                  fullName: 'Synthetic student',
                },
              ]),
          }),
      });
      mockQuizModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(quizId),
        title: 'Empty Quiz',
        courseId: new Types.ObjectId(courseId),
        creatorId: new Types.ObjectId(adminUser._id),
        totalMarks: 10,
        passingMarks: 5,
      });

      mockSubmissionModel.find = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const mockExportResult = {
        buffer: Buffer.from('empty-excel-data'),
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: 'quiz-analysis-Empty Quiz.xlsx',
      };
      mockExcelService.generateQuizAnalysisExcel.mockResolvedValue(
        mockExportResult,
      );

      const result = await service.exportQuizAnalysis(quizId, adminUser);
      expect(result).toBe(mockExportResult);
      expect(mockExcelService.generateQuizAnalysisExcel).toHaveBeenCalledWith(
        expect.anything(),
        [],
        undefined,
        [
          expect.objectContaining({
            studentCode: 'TEST01',
            studentName: 'Synthetic student',
            startedAt,
            status: 'in_progress',
          }),
        ],
      );
    });
  });
});
