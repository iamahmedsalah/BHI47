import type { ReactNode } from 'react';
import type { QuestionType } from '../api';

export function QuizSections<T extends { id: string; type?: string; points?: number }>({
  questions, version, isAr, renderQuestion,
}: {
  questions: T[]; version?: 2; isAr: boolean;
  renderQuestion: (question: T, index: number, displayNumber: string) => ReactNode;
}) {
  if (version !== 2) return questions.map((question, index) => renderQuestion(question, index, String(index + 1)));
  const sections: Array<{ type: QuestionType; title: string }> = [
    { type: 'mcq', title: isAr ? 'اختر الإجابة الصحيحة' : 'Choose the Correct Answer' },
    { type: 'true_false', title: isAr ? 'صح أم خطأ' : 'True or False' },
  ];
  const populatedSections = sections.map((section) => ({
    ...section,
    group: questions.filter((question) => question.type === section.type),
  })).filter(({ group }) => group.length > 0);
  return populatedSections.map(({ type, title, group }, sectionIndex) => {
    const heading = `${isAr ? ['السؤال الأول', 'السؤال الثاني'][sectionIndex] : `Question ${sectionIndex + 1}`} — ${title}`;
    const marks = group.reduce((sum, question) => sum + (question.points ?? 0), 0);
    return <section key={type} className="space-y-3" aria-label={heading}>
      <div className="rounded-xl border border-border bg-muted/45 px-4 py-3">
        <h3 className="font-semibold">{heading}</h3>
        <p className="text-xs text-muted-foreground">
          {group.length} {isAr ? 'أسئلة' : 'questions'} · {marks} {isAr ? 'درجة' : 'marks'}
        </p>
      </div>
      {group.map((question, index) => renderQuestion(question, index, `${sectionIndex + 1}.${index + 1}`))}
    </section>;
  });
}
