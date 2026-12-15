import { AlertCircle, CheckCircle2, ListChecks, ListTodo, XCircle } from 'lucide-react';
import type { QuizQuestion, QuizSubmission } from '../api';

export function QuizAnswerSheetSummary({ questions, isV2, isAr, getAnswer }: {
  questions: QuizQuestion[];
  isV2: boolean;
  isAr: boolean;
  getAnswer: (question: QuizQuestion, index: number) => NonNullable<QuizSubmission['answers']>[number] | undefined;
}) {
  const statuses = {
    correct: { icon: CheckCircle2, label: isAr ? 'صحيحة' : 'Correct', style: 'text-emerald-400' },
    incorrect: { icon: XCircle, label: isAr ? 'خاطئة' : 'Incorrect', style: 'text-rose-400' },
    unanswered: { icon: AlertCircle, label: isAr ? 'لم يُجب' : 'Unanswered', style: 'text-amber-400' },
  };
  const sections = [
    { type: 'mcq', icon: ListChecks, title: isAr ? 'الاختيار من متعدد' : 'Multiple choice' },
    { type: 'true_false', icon: ListTodo, title: isAr ? 'صح أم خطأ' : 'True or false' },
  ];
  const indexedQuestions = questions.map((question, index) => ({ question, index }));
  const populatedSections = sections.map((section) => ({
    ...section,
    group: indexedQuestions.filter(({ question }) => question.type === section.type),
  })).filter(({ group }) => group.length > 0);

  return (
    <section className="space-y-3">
      <h2 className="border-b border-border/60 pb-2 text-sm font-bold">
        {isAr ? 'ملخص إجابات الطالب' : 'Student answer summary'}
      </h2>
      {!questions.length && <p className="text-sm text-muted-foreground">
        {isAr ? 'تفاصيل الأسئلة غير متاحة' : 'Question details not available'}
      </p>}
      {populatedSections.map(({ type, icon: Icon, title, group }, sectionIndex) => {
        return (
          <section key={type} aria-label={title} className="overflow-hidden rounded-xl border border-border bg-secondary/10">
            <h3 className="flex items-center gap-2 border-b border-border bg-secondary/35 px-3 py-2 text-sm font-semibold">
              <Icon className="size-4 text-primary" aria-hidden="true" />
              {title}
            </h3>
            <ul className="grid grid-cols-3 gap-1.5 p-2">
              {group.map(({ question, index }, sectionQuestionIndex) => {
                const answer = getAnswer(question, index);
                const answered = typeof answer?.selectedOptionIndex === 'number' && answer.selectedOptionIndex >= 0;
                const status = !answered ? statuses.unanswered : answer.isCorrect ? statuses.correct : statuses.incorrect;
                const StatusIcon = status.icon;
                const score = answer?.pointsAwarded ?? (answer?.isCorrect ? question.points : 0);
                return (
                  <li key={index} className="grid grid-cols-[2.5rem_1fr_auto] items-center gap-2 rounded-md border border-border/70 bg-background/35 px-2 py-1.5 text-xs">
                    <bdi className="text-center font-mono font-semibold">{isV2 ? `${sectionIndex + 1}.${sectionQuestionIndex + 1}` : index + 1}</bdi>
                    <span className={`flex items-center gap-1.5 font-medium ${status.style}`}>
                      <StatusIcon className="size-3.5 shrink-0" aria-hidden="true" />
                      {status.label}
                    </span>
                    <bdi className="font-mono font-semibold text-muted-foreground">{score} / {question.points}</bdi>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
