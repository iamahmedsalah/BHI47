import type { QuizQuestion, QuizSubmission } from './api';

export type QuizAnswerLookup = (question: QuizQuestion, index: number) => NonNullable<QuizSubmission['answers']>[number] | undefined;

export function quizSubmissionSummary(questions: QuizQuestion[], isV2: boolean, getAnswer: QuizAnswerLookup) {
  const indexed = questions.map((question, index) => ({ question, index }));
  const sections = (['mcq', 'true_false'] as const).map((type) => ({
    type,
    questions: indexed.filter(({ question }) => (question.type ?? 'mcq') === type),
  })).filter((section) => section.questions.length > 0);

  return sections.map(({ type, questions: group }, sectionIndex) => ({
    type,
    answers: group.map(({ question, index }, sectionQuestionIndex) => {
      const answer = getAnswer(question, index);
      const answered = typeof answer?.selectedOptionIndex === 'number' && answer.selectedOptionIndex >= 0;
      const status: 'unanswered' | 'correct' | 'incorrect' = !answered ? 'unanswered' : answer.isCorrect ? 'correct' : 'incorrect';
      return {
        number: isV2 ? `${sectionIndex + 1}.${sectionQuestionIndex + 1}` : String(index + 1),
        status,
        pointsAwarded: answer?.pointsAwarded ?? (answer?.isCorrect ? question.points : 0),
        points: question.points,
      };
    }),
  }));
}
