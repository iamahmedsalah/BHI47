import type { QuizDeliveryQuota, QuizItem, QuizQuestion, QuestionType } from './api';
import { localizedTrueFalse, quizOptionLetter } from './quiz-options';

const QUESTION_TYPES = ['mcq', 'true_false'] as const;

export function previewV2Draw(questions: QuizQuestion[], quotas: QuizDeliveryQuota[]) {
  return QUESTION_TYPES.flatMap((type) => quotas
    .filter((quota) => quota.type === type && quota.count > 0)
    .sort((a, b) => b.points - a.points)
    .flatMap(({ points, count }) => questions
      .filter((question) => question.type === type && question.points === points)
      .slice(0, count)));
}

export function quizPrintQuestions(quiz: QuizItem) {
  const pool = quiz.questions ?? [];
  if (!quiz.randomizeQuestions) return { questions: pool, complete: true };

  const quotas = quiz.deliveryQuotas ?? [];
  const legacyCounts = { mcq: quiz.mcqCount ?? 0, true_false: quiz.trueFalseCount ?? 0 };
  const v2 = quiz.presentationVersion === 2;
  const counts = v2 ? quotas.map(({ count }) => count) : Object.values(legacyCounts);
  const requested = counts.reduce((sum, count) => sum + count, 0);
  const questions = v2
    ? previewV2Draw(pool, quotas)
    : QUESTION_TYPES.flatMap((type) => pool
      .filter((question) => (question.type ?? 'mcq') === type)
      .slice(0, legacyCounts[type]));

  return {
    questions,
    complete: requested > 0 && requested <= 50
      && counts.every((count) => Number.isInteger(count) && count >= 0)
      && questions.length === requested
      && new Set(questions.map(({ id }) => id)).size === requested,
  };
}

export function quizPrintRows(quiz: QuizItem, questions: QuizQuestion[], isAr: boolean) {
  let activeSection: QuestionType | undefined;
  let section = 0;
  let sectionQuestion = 0;
  const ordered = quiz.presentationVersion === 2
    ? QUESTION_TYPES.flatMap((type) => questions.filter((question) => question.type === type))
    : questions;

  return ordered.map((question, index) => {
    const type = question.type ?? 'mcq';
    if (type !== activeSection) {
      activeSection = type;
      section++;
      sectionQuestion = 0;
    }
    sectionQuestion++;
    const options = !question.options?.length && type === 'true_false' && quiz.presentationVersion !== 2
      ? ['True', 'False']
      : question.options ?? [];
    const optionsWithImages = options.map((value, optionIndex) => ({
      text: type === 'true_false' ? localizedTrueFalse(value.trim(), isAr) : value.trim(),
      image: question.optionImages?.find((image) => image.optionIndex === optionIndex)?.imageId,
      letter: type === 'mcq' ? quizOptionLetter(optionIndex, isAr) : undefined,
    }));
    return {
      question,
      number: quiz.presentationVersion === 2 ? `${section}.${sectionQuestion}` : String(index + 1),
      options: optionsWithImages,
      answer: Number.isInteger(question.correctOptionIndex) ? optionsWithImages[question.correctOptionIndex] : undefined,
      points: question.points ?? (quiz.presentationVersion === 2 ? NaN : 1),
    };
  });
}
