import { describe, expect, it, jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import { StreamableFile, type ExecutionContext } from '@nestjs/common';
import { MAX_QUIZ_IMAGE_BYTES, QUIZ_MARKS_ERROR } from '@student-portal/shared';
import * as ExcelJS from 'exceljs';
import { firstValueFrom, of } from 'rxjs';
import { TransformInterceptor } from '../../common/interceptors/transform.interceptor';
import { analyzeQuiz } from './quiz-analytics';
import {
  questionContentHash,
  questionValidationError,
} from './quiz-question.policy';
import {
  attemptQuestions,
  selectAttemptQuestions,
  validateRandomization,
} from './quiz-randomization.policy';
import { gradeQuiz } from './quiz-scoring.policy';
import type { Quiz, QuizQuestion } from './schemas/quiz.schema';
import {
  QuizImageService,
  quizImageFormat,
} from './services/quiz-image.service';
import { QuizQuestionExcelService } from './services/quiz-question-excel.service';

const question = (
  id: string,
  points: number,
  type: QuizQuestion['type'] = 'mcq',
): QuizQuestion => ({
  id,
  text: `Example ${id}`,
  type,
  points,
  correctOptionIndex: 0,
  options: type === 'mcq' ? ['A', 'B', 'C', 'D'] : ['True', 'False'],
});

describe('Quiz Builder V2', () => {
  it('preserves protected image streams and still envelopes JSON responses', async () => {
    const interceptor = new TransformInterceptor();
    const context = {} as ExecutionContext;
    const stream = new StreamableFile(Buffer.from('image'), {
      type: 'image/png',
    });
    await expect(
      firstValueFrom(
        interceptor.intercept(context, { handle: () => of(stream) }),
      ),
    ).resolves.toBe(stream);
    await expect(
      firstValueFrom(
        interceptor.intercept(context, { handle: () => of({ imageId: 'id' }) }),
      ),
    ).resolves.toMatchObject({ success: true, data: { imageId: 'id' } });
  });

  it('accepts quarter marks through five and computes the same total for each assigned paper', () => {
    const questions = [
      question('a', 1.25),
      question('b', 1.25),
      question('c', 5, 'true_false'),
    ];
    const settings = {
      presentationVersion: 2,
      randomizeQuestions: true,
      questions,
      totalMarks: 6.25,
      passingMarks: 3.125,
      deliveryQuotas: [
        { type: 'mcq', points: 1.25, count: 1 },
        { type: 'true_false', points: 5, count: 1 },
      ],
    } satisfies Partial<Quiz>;
    expect(validateRandomization(settings)).toBe(6.25);
    const assigned = selectAttemptQuestions(settings)!;
    expect(
      gradeQuiz(
        settings,
        assigned,
        new Map(assigned.map(({ id }) => [id, 0])),
        true,
      ),
    ).toMatchObject({ score: 6.25, totalMarks: 6.25 });
    for (const points of [-0.25, 0, 0.3, 5.25]) {
      expect(questionValidationError(question('invalid', points))).toBe(
        QUIZ_MARKS_ERROR,
      );
    }
    expect(() =>
      validateRandomization({
        ...settings,
        questions: [question('moved', 1.5), questions[2]],
      }),
    ).toThrow('Not enough');
  });

  it('uses correct answer identity when MCQ answers are reordered and scopes image identity to the content', () => {
    const first = question('a', 1);
    const duplicate = {
      ...first,
      text: '  EXAMPLE   A  ',
      options: ['B', 'D', 'A', 'C'],
      correctOptionIndex: 2,
      points: 0.25,
    };
    expect(questionContentHash(duplicate)).toBe(questionContentHash(first));
    expect(
      questionContentHash({ ...duplicate, correctOptionIndex: 1 }),
    ).not.toBe(questionContentHash(first));
    expect(
      questionContentHash({ ...duplicate, imageId: 'different-image' }),
    ).not.toBe(questionContentHash(first));
  });

  it('accepts variable option counts and keeps a picture attached to the same answer identity', () => {
    const imageId = '100000000000000000000007';
    const first = {
      ...question('paired', 1),
      options: ['First', 'Second'],
      optionImages: [{ optionIndex: 1, imageId }],
    };
    const reordered = {
      ...first,
      options: ['Second', 'First'],
      correctOptionIndex: 1,
      optionImages: [{ optionIndex: 0, imageId }],
    };
    expect(questionValidationError(first)).toBeUndefined();
    expect(
      questionValidationError({
        ...first,
        options: ['First', 'Second', 'Third'],
      }),
    ).toBeUndefined();
    expect(
      questionValidationError({ ...first, options: ['First'] }),
    ).toBeDefined();
    expect(
      questionValidationError({
        ...first,
        optionImages: [{ optionIndex: 2, imageId }],
      }),
    ).toContain('existing option');
    expect(questionValidationError({ ...first, type: 'true_false' })).toContain(
      'only allowed',
    );
    expect(questionContentHash(reordered)).toBe(questionContentHash(first));
    expect(
      questionContentHash({ ...reordered, optionImages: first.optionImages }),
    ).not.toBe(questionContentHash(first));
  });

  it('draws exact mark buckets, keeps MCQ first, and preserves assigned snapshots after a bank edit', () => {
    const questions = [
      question('tf1', 0.25, 'true_false'),
      question('tf2', 0.25, 'true_false'),
      question('mcq1', 1),
      question('mcq2', 1),
      question('mcq3', 0.5),
      question('mcq4', 0.5),
    ];
    const quiz = {
      presentationVersion: 2,
      randomizeQuestions: true,
      questions,
      deliveryQuotas: [
        { type: 'mcq', points: 1, count: 1 },
        { type: 'mcq', points: 0.5, count: 1 },
        { type: 'true_false', points: 0.25, count: 1 },
      ],
    } satisfies Partial<Quiz> & { questions: QuizQuestion[] };
    expect(validateRandomization(quiz)).toBe(1.75);
    for (let sample = 0; sample < 20; sample += 1) {
      const assignment = selectAttemptQuestions(quiz) ?? [];
      expect(assignment.map((item) => item.type)).toEqual([
        'mcq',
        'mcq',
        'true_false',
      ]);
      expect(assignment.map((item) => item.points).toSorted()).toEqual([
        0.25, 0.5, 1,
      ]);
      expect(new Set(assignment.map(({ id }) => id)).size).toBe(3);
      expect(
        attemptQuestions(
          { questions: [question('edited', 1)] },
          { assignedQuestions: assignment },
        ),
      ).toEqual(assignment);
    }
    expect(() =>
      validateRandomization({
        ...quiz,
        deliveryQuotas: [
          { type: 'mcq', count: 3, points: 1 },
          { type: 'true_false', count: 1, points: 0.25 },
        ],
      }),
    ).toThrow('Not enough mcq questions');
  });

  it('keeps fixed order within sections', () => {
    const questions = [
      question('tf', 0.25, 'true_false'),
      question('b', 1),
      question('a', 0.5),
    ];
    const quiz = { presentationVersion: 2 as const, questions };
    expect(validateRandomization(quiz)).toBe(1.75);
    expect(selectAttemptQuestions(quiz)?.map(({ id }) => id)).toEqual([
      'b',
      'a',
      'tf',
    ]);
  });

  it.each(['mcq', 'true_false'] as const)(
    'publishes fixed and random papers with only %s questions delivered',
    (type) => {
      const questions = [question('assigned', 1.25, type)];
      const fixed = { presentationVersion: 2 as const, questions };
      expect(validateRandomization(fixed)).toBe(1.25);
      expect(selectAttemptQuestions(fixed)).toEqual(questions);

      const random = {
        ...fixed,
        randomizeQuestions: true,
        questions: [
          ...questions,
          question('ineligible', 0.5, type === 'mcq' ? 'true_false' : 'mcq'),
        ],
        deliveryQuotas: [{ type, count: 1, points: 1.25 }],
      };
      expect(validateRandomization(random)).toBe(1.25);
      expect(selectAttemptQuestions(random)).toEqual(questions);
      expect(() =>
        validateRandomization({ ...random, deliveryQuotas: [] }),
      ).toThrow('Deliver 1–50 questions');
    },
  );

  it('requires 1–50 delivered questions regardless of type', () => {
    const questions = Array.from({ length: 51 }, (_, index) =>
      question(String(index), 1),
    );
    const quiz = { presentationVersion: 2 as const, questions };
    expect(() => validateRandomization({ ...quiz, questions: [] })).toThrow(
      'Deliver 1–50 questions',
    );
    expect(
      validateRandomization({ ...quiz, questions: questions.slice(0, 50) }),
    ).toBe(50);
    expect(() => validateRandomization(quiz)).toThrow('Deliver 1–50 questions');
  });

  it('grades across the exact 3.625 boundary and keeps the legacy passing threshold', () => {
    const questions = [
      ...Array.from({ length: 6 }, (_item, index) =>
        question(String(index), 1),
      ),
      question('half-a', 0.5),
      question('half-b', 0.5),
      question('quarter', 0.25, 'true_false'),
    ];
    const correct = new Map([
      ['0', 0],
      ['1', 0],
      ['2', 0],
      ['half-a', 0],
    ]);
    const quiz = {
      presentationVersion: 2 as const,
      totalMarks: 7.25,
      passingMarks: 3.625,
    };
    expect(gradeQuiz(quiz, questions, correct, true)).toMatchObject({
      score: 3.5,
      totalMarks: 7.25,
      percentage: 48.28,
      isPassed: false,
    });
    correct.set('quarter', 0);
    expect(gradeQuiz(quiz, questions, correct, true)).toMatchObject({
      score: 3.75,
      percentage: 51.72,
      isPassed: true,
    });
    expect(
      gradeQuiz(
        { totalMarks: 7.25, passingMarks: 4 },
        questions,
        correct,
        false,
      ).isPassed,
    ).toBe(false);
  });

  it('reports assigned-question denominators and numeric workbook marks without evaluating question text', async () => {
    const quizQuestions = [
      question('a', 0.25),
      { ...question('b', 0.5), text: '=1+1' },
      question('tf', 1, 'true_false'),
    ];
    const quiz = {
      title: 'V2 fixture',
      courseCode: 'V201',
      totalMarks: 1.25,
      passingMarks: 0.625,
    };
    const assignments = [
      [quizQuestions[0], quizQuestions[2]],
      [quizQuestions[1], quizQuestions[2]],
    ];
    const submissions = assignments.map((assignedQuestions, index) => ({
      ...gradeQuiz(
        { ...quiz, presentationVersion: 2 },
        assignedQuestions,
        new Map([[assignedQuestions[0].id, 0]]),
        true,
      ),
      assignedQuestions,
      studentCode: `S${index}`,
      studentName: 'Student',
      submittedAt: new Date(),
    }));
    const analytics = await analyzeQuiz(quizQuestions, submissions, 4);
    expect(analytics).toMatchObject({
      medianScore: 0.375,
      averageScore: 0.375,
      participationRate: 50,
    });
    expect(analytics.questions[0]).toMatchObject({
      assigned: 1,
      correct: 1,
      accuracy: 100,
    });
    expect(analytics.questions[2]).toMatchObject({
      assigned: 2,
      unanswered: 2,
      accuracy: 0,
    });
    const { buffer } =
      await new QuizQuestionExcelService().generateQuizAnalysisExcel(
        quiz,
        submissions,
        analytics,
        [
          {
            studentCode: 'TEST01',
            status: 'in_progress',
            instructionsOpenedAt: new Date('2026-12-14T18:00:00.000Z'),
            startedAt: new Date('2026-12-14T18:01:00.000Z'),
            activityReopens: 2,
            activityEvents: [
              { id: 'hidden', kind: 'hidden_offline' },
              { id: 'return', kind: 'visible' },
              { id: 'key', kind: 'print_screen' },
            ],
          },
          {
            studentCode: 'LEGACY',
            status: 'submitted',
            submittedAt: new Date('2026-12-14T18:02:00.000Z'),
          },
        ],
      );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(
      buffer as unknown as Parameters<typeof workbook.xlsx.load>[0],
    );
    expect(workbook.worksheets).toHaveLength(6);
    expect(workbook.worksheets[1].getCell('E2').value).toBe(0.25);
    expect(workbook.worksheets[1].getCell('E2').numFmt).toBe('0.00');
    expect(workbook.worksheets[1].getCell('G2').value).toBe(0.2);
    expect(workbook.worksheets[2].getCell('A3').value).toBe('=1+1');
    const attempts = workbook.getWorksheet('تحليل المحاولات')!;
    expect(attempts.getCell('A3').value).toBe('TEST01');
    expect(attempts.getCell('D3').value).toEqual(
      new Date('2026-12-14T20:00:00.000Z'),
    );
    expect(attempts.getCell('E3').value).toEqual(
      new Date('2026-12-14T20:01:00.000Z'),
    );
    expect(attempts.getCell('F3').value).toBeNull();
    expect(attempts.getCell('G3').value).toBe(2);
    expect(attempts.getCell('H3').value).toBe(1);
    expect(attempts.getCell('M3').value).toBe(1);
    expect(attempts.getCell('O3').value).toBe(1);
    expect(attempts.getCell('O4').value).toBeNull();
  });

  it('accepts quarter marks only on the versioned import and preserves original workbook row numbers', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Questions');
    sheet.getRow(1).values = [
      'question_text',
      'type',
      'correct_answer',
      'points',
    ];
    sheet.getRow(4).values = ['A quarter-mark question', 'TF', 'True', 0.25];
    sheet.getRow(5).values = ['A five-mark question', 'TF', 'True', 5];
    sheet.getRow(6).values = ['Unsupported V2 marks', 'TF', 'True', 5.25];
    const file = Buffer.from(await workbook.xlsx.writeBuffer());
    const excel = new QuizQuestionExcelService();
    const v2 = await excel.parseQuestionsFile(file, 'quiz.xlsx', true);
    expect(v2.rows).toEqual([
      expect.objectContaining({
        rowNum: 4,
        question: expect.objectContaining({ points: 0.25 }),
      }),
      expect.objectContaining({
        rowNum: 5,
        question: expect.objectContaining({ points: 5 }),
      }),
    ]);
    expect(v2.errors[0]).toContain('6');
    const legacy = await excel.parseQuestionsFile(file, 'quiz.xlsx');
    expect(legacy.questions.map(({ points }) => points)).toEqual([5, 5.25]);
  });

  it('checks image content independently of names and extensions', () => {
    expect(quizImageFormat(Buffer.from('RIFF1234WEBPmore'))).toBe('webp');
    expect(quizImageFormat(Buffer.from('GIF89a000000'))).toBe('gif');
    const bitmap = Buffer.alloc(40);
    bitmap.write('BM');
    bitmap.writeUInt32LE(26, 10);
    expect(quizImageFormat(bitmap)).toBe('bmp');
    const avif = Buffer.alloc(20);
    avif.writeUInt32BE(avif.length);
    avif.write('ftypmif1', 4);
    avif.write('avif', 16);
    expect(quizImageFormat(avif)).toBe('avif');
    expect(quizImageFormat(avif.subarray(0, 19))).toBeUndefined();
    expect(
      quizImageFormat(Buffer.from('<svg>fake image</svg>')),
    ).toBeUndefined();
    expect(
      quizImageFormat(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]),
      ),
    ).toBe('png');
  });

  it('accepts exactly 5 MiB and rejects a larger image before contacting storage', async () => {
    const create = jest.fn();
    const service = new QuizImageService(
      { create } as unknown as ConstructorParameters<
        typeof QuizImageService
      >[0],
      new ConfigService({
        CLOUDINARY_CLOUD_NAME: 'quiz-test',
        CLOUDINARY_API_KEY: 'fixture',
        CLOUDINARY_API_SECRET: 'fixture',
      }),
    );
    const upload = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation((_url, init) => {
        const form = init?.body as FormData;
        const file = form.get('file') as File;
        expect(file.size).toBe(MAX_QUIZ_IMAGE_BYTES);
        expect(file.type).toBe('image/gif');
        return Promise.resolve(
          Response.json({
            public_id: form.get('public_id'),
            type: 'authenticated',
            resource_type: 'image',
            format: 'gif',
            width: 1,
            height: 1,
            bytes: file.size,
            version: 1,
          }),
        );
      });
    try {
      const oversized = Buffer.alloc(MAX_QUIZ_IMAGE_BYTES + 1);
      oversized.write('GIF89a');
      await expect(
        service.upload('course', 'user', oversized),
      ).rejects.toMatchObject({
        status: 413,
        message: 'Each quiz image must be 5 MB or smaller',
      });
      expect(upload).not.toHaveBeenCalled();
      await expect(
        service.upload(
          'course',
          'user',
          oversized.subarray(0, MAX_QUIZ_IMAGE_BYTES),
        ),
      ).resolves.toHaveProperty('imageId');
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'image/gif' }),
      );
    } finally {
      upload.mockRestore();
    }
  });
});
