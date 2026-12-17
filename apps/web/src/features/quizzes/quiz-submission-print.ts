import type { QuizItem, QuizQuestion, QuizSubmission } from './api';
import { createQuizPrintDocument } from './quiz-paper';
import { quizSubmissionSummary, type QuizAnswerLookup } from './quiz-submission-summary';

const SUBMISSION_PRINT_CSS = `
@page{size:A4 portrait;margin:11mm 12mm}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#172823;font:10pt/1.45 "DM Sans",Cairo,Arial,sans-serif;print-color-adjust:exact}
html[lang=ar] body{font-family:Cairo,"DM Sans",Arial,sans-serif}
main{min-height:274mm;display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:12px;border-block-end:2px solid #245747;padding-block-end:9px;margin-block-end:10px;break-inside:avoid}
header img{width:11mm;height:11mm;flex:none;object-fit:contain}
header div{min-width:0}
h1,h2,p,dl,dd{margin:0;overflow-wrap:anywhere}
h1{font-size:15pt;line-height:1.3}
h2{font-size:10pt;color:#244338;background:#eef3f0;padding:5px 8px;break-after:avoid}
.document-name{font-size:9pt;font-weight:700;color:#245747}
.meta{display:flex;flex-wrap:wrap;gap:2px 12px;margin-block-start:4px;color:#384c45;font-size:9pt}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-block-end:12px;break-inside:avoid}
.metrics>div{border:1px solid #d7e0dc;border-radius:4px;text-align:center;padding:5px}
dt{font-size:8.5pt;color:#384c45}
dd{font-weight:700}
section{margin-block-end:10px}
.results{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;margin-block-start:5px;break-inside:avoid}
.result{display:flex;align-items:center;justify-content:space-between;gap:5px;border:1px solid #d7e0dc;border-radius:3px;padding:3px 5px;font-size:8.5pt}
.number,.marks{font-variant-numeric:tabular-nums}
.correct{color:#225c43}
.incorrect{color:#8c3037}
.unanswered{color:#72571c}
footer{display:flex;justify-content:flex-end;align-items:end;min-height:27mm;border-block-start:1px solid #d7e0dc;margin-block-start:auto;padding-block-start:6px;break-inside:avoid}
.seal{display:grid;place-items:end center;min-width:37mm;height:24mm;padding:3px;border:1px dashed #889b92;border-radius:3px;color:#384c45;font-size:9pt}
`;

export async function printQuizSubmissionSheet({ quiz, submission, studentName, questions, isAr, getAnswer }: {
  quiz: QuizItem;
  submission: QuizSubmission;
  studentName: string;
  questions: QuizQuestion[];
  isAr: boolean;
  getAnswer: QuizAnswerLookup;
}) {
  const title = isAr ? 'ورقة إجابة الطالب' : 'Student answer sheet';
  const trigger = document.activeElement;
  const frame = document.createElement('iframe');
  frame.title = title;
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0';
  const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
  frame.srcdoc = createQuizPrintDocument(isAr, SUBMISSION_PRINT_CSS);
  document.body.append(frame);

  try {
    await loaded;
    const doc = frame.contentDocument;
    const printWindow = frame.contentWindow;
    const sheet = doc?.querySelector('main');
    if (!doc || !printWindow || !sheet) throw new Error('Student answer sheet could not be opened');

    function element<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text?: string, className?: string) {
      const node = doc!.createElement(tag);
      if (text) node.textContent = text;
      if (className) node.className = className;
      parent.append(node);
      return node;
    }

    doc.title = title;
    sheet.dataset.studentAnswerPrint = '';
    const header = element(sheet, 'header');
    const logo = element(header, 'img');
    logo.src = '/logo.webp';
    logo.alt = '';
    const identity = element(header, 'div');
    element(identity, 'p', title, 'document-name');
    element(element(identity, 'h1'), 'bdi', studentName);
    const meta = element(identity, 'div', undefined, 'meta');
    const course = (isAr ? quiz.courseNameAr : quiz.courseNameEn) || quiz.courseName;
    const quizTitle = (isAr && quiz.titleAr) || quiz.title;
    const date = new Intl.DateTimeFormat(isAr ? 'ar-EG' : 'en-GB', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo',
    }).format(new Date(submission.submittedAt));
    for (const item of [submission.studentCode, `${quiz.courseCode} · ${course}`, quizTitle, date]) {
      element(meta, 'bdi', item);
    }
    if (submission.durationSeconds > 0) {
      const minutes = Math.floor(submission.durationSeconds / 60);
      const seconds = submission.durationSeconds % 60;
      element(meta, 'bdi', isAr ? `${minutes} دقيقة ${seconds} ثانية` : `${minutes} min ${seconds} sec`);
    }

    const metrics = element(sheet, 'dl', undefined, 'metrics');
    const correct = (submission.answers ?? []).filter((answer) => answer.isCorrect).length;
    for (const [label, value] of [
      [isAr ? 'الدرجة المحصلة' : 'Score', `${submission.score} / ${submission.totalMarks}`],
      [isAr ? 'النسبة المئوية' : 'Percentage', `${submission.percentage}%`],
      [isAr ? 'النتيجة النهائية' : 'Result', submission.isPassed ? (isAr ? 'ناجح' : 'Passed') : (isAr ? 'راسب' : 'Failed')],
      [isAr ? 'الأسئلة الصحيحة' : 'Correct answers', `${correct} / ${questions.length}`],
    ]) {
      const metric = element(metrics, 'div');
      element(metric, 'dt', label);
      element(element(metric, 'dd'), 'bdi', value);
    }

    const statusLabels = {
      correct: isAr ? 'صحيحة' : 'Correct',
      incorrect: isAr ? 'خاطئة' : 'Incorrect',
      unanswered: isAr ? 'لم يُجب' : 'Unanswered',
    };
    const sections = quizSubmissionSummary(questions, quiz.presentationVersion === 2, getAnswer);
    if (!sections.length) element(sheet, 'p', isAr ? 'تفاصيل الأسئلة غير متاحة' : 'Question details not available');
    for (const { type, answers } of sections) {
      const section = element(sheet, 'section');
      const heading = type === 'mcq' ? (isAr ? 'الاختيار من متعدد' : 'Multiple choice') : (isAr ? 'صح أم خطأ' : 'True or false');
      element(section, 'h2', heading);
      section.setAttribute('aria-label', heading);
      for (let index = 0; index < answers.length; index += 3) {
        const row = element(section, 'div', undefined, 'results');
        for (const answer of answers.slice(index, index + 3)) {
          const cell = element(row, 'div', undefined, 'result');
          element(cell, 'bdi', answer.number, 'number');
          element(cell, 'span', statusLabels[answer.status], answer.status);
          element(cell, 'bdi', `${answer.pointsAwarded} / ${answer.points}`, 'marks');
        }
      }
    }
    element(element(sheet, 'footer'), 'div', isAr ? 'ختم المعهد' : 'Institute seal', 'seal');

    await Promise.all([
      doc.fonts.ready,
      logo.decode().catch(() => logo.remove()),
    ]);
    printWindow.addEventListener('afterprint', () => {
      frame.remove();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    }, { once: true });
    printWindow.focus();
    printWindow.print();
  } catch (error) {
    frame.remove();
    throw error;
  }
}
