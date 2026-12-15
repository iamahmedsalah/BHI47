import { BadRequestException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { isQuizQuestionMark } from '@student-portal/shared';
import type { Quiz, QuizQuestion } from './schemas/quiz.schema';
import {
  questionContentHash,
  questionValidationError,
} from './quiz-question.policy';

type Settings = Pick<
  Quiz,
  | 'questions'
  | 'randomizeQuestions'
  | 'mcqCount'
  | 'trueFalseCount'
  | 'presentationVersion'
  | 'deliveryQuotas'
>;

export function validateRandomization(quiz: Settings): number {
  if (quiz.presentationVersion === 2) return validateV2Paper(quiz);
  const questions = quiz.questions ?? [];
  if (!quiz.randomizeQuestions)
    return questions.reduce((sum, q) => sum + q.points, 0);
  const counts = {
    mcq: quiz.mcqCount ?? 0,
    true_false: quiz.trueFalseCount ?? 0,
  };
  const count = counts.mcq + counts.true_false;
  if (
    !Object.values(counts).every((n) => Number.isInteger(n) && n >= 0) ||
    count < 1 ||
    count > 50
  ) {
    throw new BadRequestException(
      'Select between 1 and 50 questions / اختر من 1 إلى 50 سؤالاً',
    );
  }
  const minimum = count * 3;
  if (questions.length < minimum) {
    throw new BadRequestException(
      `Question bank requires at least ${minimum} questions / بنك الأسئلة يتطلب ${minimum} سؤالاً على الأقل`,
    );
  }
  if (new Set(questions.map((q) => q.id)).size !== questions.length) {
    throw new BadRequestException(
      'Question IDs must be unique / معرفات الأسئلة يجب أن تكون فريدة',
    );
  }
  let marks = 0;
  for (const type of ['mcq', 'true_false'] as const) {
    const pool = questions.filter((q) => q.type === type);
    if (counts[type] > pool.length) {
      throw new BadRequestException(
        'Not enough questions of the selected type / عدد الأسئلة غير كافٍ للنوع المحدد',
      );
    }
    // Equal marks within each type keep all randomized versions equally weighted.
    if (counts[type] && pool.some((q) => q.points !== pool[0].points)) {
      throw new BadRequestException(
        'Use equal points within each question type / استخدم نفس الدرجة لجميع أسئلة النوع الواحد',
      );
    }
    marks += counts[type] * (pool[0]?.points ?? 0);
  }
  return marks;
}

export function v2PaperMarks(quiz: Settings): number {
  const units = quiz.randomizeQuestions
    ? (quiz.deliveryQuotas ?? []).reduce(
        (sum, quota) => sum + quota.count * markUnits(quota.points),
        0,
      )
    : quiz.questions.reduce(
        (sum, question) => sum + markUnits(question.points),
        0,
      );
  return units / 4;
}

export function markUnits(marks: number): number {
  return Math.round(marks * 4);
}

function bucketKey(type: QuizQuestion['type'], points: number): string {
  return `${type}:${markUnits(points)}`;
}

function questionPools(questions: QuizQuestion[]) {
  const pools = new Map<string, QuizQuestion[]>();
  for (const question of questions) {
    const key = bucketKey(question.type, question.points);
    const pool = pools.get(key) ?? [];
    pool.push(question);
    pools.set(key, pool);
  }
  return pools;
}

function validateV2Paper(quiz: Settings): number {
  if (quiz.questions.length > 500)
    throw new BadRequestException(
      'At most 500 questions may be stored in a quiz pool',
    );
  const ids = new Set<string>();
  const hashes = new Set<string>();
  for (const [index, question] of quiz.questions.entries()) {
    const error = questionValidationError(question);
    if (error) throw new BadRequestException(`Question ${index + 1}: ${error}`);
    const hash = questionContentHash(question);
    if (ids.has(question.id) || hashes.has(hash))
      throw new BadRequestException(
        'Remove duplicate questions before publishing',
      );
    ids.add(question.id);
    hashes.add(hash);
  }
  const quotas = quiz.randomizeQuestions
    ? (quiz.deliveryQuotas ?? [])
    : [...questionPools(quiz.questions).values()].map((pool) => ({
        type: pool[0].type,
        points: pool[0].points,
        count: pool.length,
      }));
  const pools = questionPools(quiz.questions);
  const used = new Set<string>();
  let deliveredCount = 0;
  for (const quota of quotas) {
    const key = bucketKey(quota.type, quota.points);
    if (
      used.has(key) ||
      !Number.isInteger(quota.count) ||
      quota.count < 0 ||
      !isQuizQuestionMark(quota.points) ||
      !['mcq', 'true_false'].includes(quota.type)
    )
      throw new BadRequestException('Invalid delivery quota');
    used.add(key);
    if (quota.count > (pools.get(key)?.length ?? 0)) {
      throw new BadRequestException(
        `Not enough ${quota.type} questions worth ${quota.points} marks`,
      );
    }
    deliveredCount += quota.count;
  }
  if (deliveredCount < 1 || deliveredCount > 50) {
    throw new BadRequestException(
      'Deliver 1–50 questions from one or both types. | حدّد من سؤال واحد إلى ٥٠ سؤالًا من نوع واحد أو النوعين.',
    );
  }
  return v2PaperMarks(quiz);
}

function shuffled<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function selectAttemptQuestions(
  quiz: Settings,
): QuizQuestion[] | undefined {
  if (quiz.presentationVersion === 2) {
    // The published definition is validated at publication; preserve the chosen order here.
    const pools = quiz.randomizeQuestions
      ? questionPools(quiz.questions)
      : undefined;
    return (['mcq', 'true_false'] as const).flatMap((type) => {
      if (!pools)
        return quiz.questions.filter((question) => question.type === type);
      return shuffled(
        (quiz.deliveryQuotas ?? [])
          .filter((quota) => quota.type === type)
          .flatMap((quota) =>
            shuffled(pools.get(bucketKey(type, quota.points)) ?? []).slice(
              0,
              quota.count,
            ),
          ),
      );
    });
  }
  if (!quiz.randomizeQuestions) return undefined;
  validateRandomization(quiz);
  return shuffled([
    ...shuffled(quiz.questions.filter((q) => q.type === 'mcq')).slice(
      0,
      quiz.mcqCount ?? 0,
    ),
    ...shuffled(quiz.questions.filter((q) => q.type === 'true_false')).slice(
      0,
      quiz.trueFalseCount ?? 0,
    ),
  ]);
}

export function attemptQuestions(
  quiz: Pick<Quiz, 'questions'>,
  attempt?: { assignedQuestions?: QuizQuestion[] },
): QuizQuestion[] {
  return attempt?.assignedQuestions?.length
    ? attempt.assignedQuestions
    : (quiz.questions ?? []);
}
