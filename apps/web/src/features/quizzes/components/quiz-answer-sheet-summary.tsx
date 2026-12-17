import { AlertCircle, CheckCircle2, ListChecks, ListTodo, XCircle } from 'lucide-react';
import type { QuizQuestion } from '../api';
import { quizSubmissionSummary, type QuizAnswerLookup } from '../quiz-submission-summary';

export function QuizAnswerSheetSummary({ questions, isV2, isAr, getAnswer }: {
  questions: QuizQuestion[];
  isV2: boolean;
  isAr: boolean;
  getAnswer: QuizAnswerLookup;
}) {
  const statuses = {
    correct: { icon: CheckCircle2, label: isAr ? 'صحيحة' : 'Correct', style: 'text-emerald-400' },
    incorrect: { icon: XCircle, label: isAr ? 'خاطئة' : 'Incorrect', style: 'text-rose-400' },
    unanswered: { icon: AlertCircle, label: isAr ? 'لم يُجب' : 'Unanswered', style: 'text-amber-400' },
  };
  const sections = {
    mcq: { icon: ListChecks, title: isAr ? 'الاختيار من متعدد' : 'Multiple choice' },
    true_false: { icon: ListTodo, title: isAr ? 'صح أم خطأ' : 'True or false' },
  };

  return (
    <section className="space-y-3">
      <h2 className="border-b border-border/60 pb-2 text-sm font-bold">
        {isAr ? 'ملخص إجابات الطالب' : 'Student answer summary'}
      </h2>
      {!questions.length && <p className="text-sm text-muted-foreground">
        {isAr ? 'تفاصيل الأسئلة غير متاحة' : 'Question details not available'}
      </p>}
      {quizSubmissionSummary(questions, isV2, getAnswer).map(({ type, answers }) => {
        const { icon: Icon, title } = sections[type];
        return (
          <section key={type} aria-label={title} className="overflow-hidden rounded-xl border border-border bg-secondary/10">
            <h3 className="flex items-center gap-2 border-b border-border bg-secondary/35 px-3 py-2 text-sm font-semibold">
              <Icon className="size-4 text-primary" aria-hidden="true" />
              {title}
            </h3>
            <ul className="grid grid-cols-3 gap-1.5 p-2">
              {answers.map(({ number, status, pointsAwarded, points }) => {
                const { icon: StatusIcon, label, style } = statuses[status];
                return (
                  <li key={number} className="grid grid-cols-[2.5rem_1fr_auto] items-center gap-2 rounded-md border border-border/70 bg-background/35 px-2 py-1.5 text-xs">
                    <bdi className="text-center font-mono font-semibold">{number}</bdi>
                    <span className={`flex items-center gap-1.5 font-medium ${style}`}>
                      <StatusIcon className="size-3.5 shrink-0" aria-hidden="true" />
                      {label}
                    </span>
                    <bdi className="font-mono font-semibold text-muted-foreground">{pointsAwarded} / {points}</bdi>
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
