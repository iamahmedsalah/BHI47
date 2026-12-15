import { BadRequestException, Injectable } from '@nestjs/common';
import { isMainThread, Worker } from 'node:worker_threads';
import { join } from 'node:path';
import * as ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import {
  isQuizQuestionMark,
  MAX_QUIZ_IMAGE_BYTES,
  QUIZ_ACTIVITY_MAX_EVENTS,
  QUIZ_MARKS_ERROR,
  type QuizActivityEvent,
  type QuizImageMimeType,
} from '@student-portal/shared';
import { QuizQuestion, QuestionType } from '../schemas/quiz.schema';
import { questionValidationError } from '../quiz-question.policy';
import type { QuizAnalytics } from '../quiz-analytics';
import type { QuizAttemptStatus } from '../schemas/quiz-attempt.schema';

export interface QuizAttemptAnalysisRow {
  studentCode?: string;
  studentName?: string;
  instructionsOpenedAt?: Date;
  startedAt?: Date;
  submittedAt?: Date;
  status: QuizAttemptStatus;
  exitCount?: number;
  activityReopens?: number;
  activityEvents?: QuizActivityEvent[];
}

function addAttemptAnalysisSheet(
  workbook: ExcelJS.Workbook,
  attempts: QuizAttemptAnalysisRow[],
) {
  const sheet = workbook.addWorksheet('تحليل المحاولات', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }],
  });
  const columns = [
    ['كود الطالب', 18],
    ['اسم الطالب', 34],
    ['حالة المحاولة', 23],
    ['دخول تعليمات الاختبار (تقديري)', 31],
    ['وقت بدء المحاولة', 24],
    ['وقت التسليم', 24],
    ['إعادة فتح المحاولة', 21],
    ['مرات اختفاء التبويب', 22],
    ['العودة للتبويب', 21],
    ['مغادرة الصفحة أو إغلاقها', 28],
    ['انقطاعات الشبكة المبلّغ عنها', 33],
    ['استعادة الشبكة', 20],
    ['اختفاء التبويب أثناء الانقطاع', 32],
    ['إغلاق أو تنقّل أثناء الانقطاع', 32],
    ['ضغطات PrintScreen المرصودة', 34],
    ['الخروج المسجل بقواعد الامتحان', 34],
  ] as const;
  sheet.columns = columns.map(([, width]) => ({ width }));
  sheet.mergeCells('A1:P1');
  sheet.getCell('A1').value =
    'الأوقات بتوقيت القاهرة. الفراغ يعني غياب بيانات القياس. إشارات الشبكة والخروج لا تثبت سبب المغادرة. عمود PrintScreen يحصي ضغطات وصلت للمتصفح. علامة ≥ تعني بلوغ حد تسجيل الأحداث.';
  sheet.getRow(1).height = 24;
  const header = sheet.addRow(columns.map(([label]) => label));
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0D9488' },
  };
  for (const col of [4, 5, 6])
    sheet.getColumn(col).numFmt = 'yyyy-mm-dd hh:mm:ss';

  const cairoClock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const excelDate = (date?: Date) => {
    if (!date) return null;
    const parts = Object.fromEntries(
      cairoClock
        .formatToParts(date)
        .map(({ type, value }) => [type, Number(value)]),
    );
    return new Date(
      Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second,
      ),
    );
  };
  const statusLabels: Record<QuizAttemptStatus, string> = {
    in_progress: 'قيد المحاولة',
    submitted: 'تم التسليم',
    timed_out: 'انتهى الوقت',
    terminated_by_exit: 'أُنهيت عند الخروج',
  };
  for (const attempt of attempts) {
    const events = attempt.activityEvents;
    const counts = new Map<QuizActivityEvent['kind'], number>();
    for (const { kind } of events ?? [])
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    const count = (...kinds: QuizActivityEvent['kind'][]) => {
      if (!events) return null;
      const total = kinds.reduce(
        (sum, kind) => sum + (counts.get(kind) ?? 0),
        0,
      );
      return events.length >= QUIZ_ACTIVITY_MAX_EVENTS ? `≥ ${total}` : total;
    };
    sheet.addRow([
      attempt.studentCode,
      attempt.studentName,
      statusLabels[attempt.status],
      excelDate(attempt.instructionsOpenedAt),
      excelDate(attempt.startedAt),
      excelDate(attempt.submittedAt),
      attempt.activityReopens,
      count('hidden', 'hidden_offline'),
      count('visible'),
      count(
        'pagehide',
        'pagehide_offline',
        'dialog_close',
        'dialog_close_offline',
      ),
      count('offline'),
      count('online'),
      count('hidden_offline'),
      count('pagehide_offline', 'dialog_close_offline'),
      count('print_screen'),
      attempt.exitCount,
    ]);
  }
  sheet.autoFilter = `A2:P${sheet.rowCount}`;
}
import { quizImageFormat } from './quiz-image.service';

const IMAGE_COLUMNS = [
  'question_image',
  'option_a_image',
  'option_b_image',
  'option_c_image',
  'option_d_image',
];
const UNREADABLE_CELL =
  'Use plain text or a value in cells with Excel errors or unsaved formula results.';
export interface SpreadsheetQuestionImage {
  optionIndex?: number;
  contentType: QuizImageMimeType;
  base64: string;
}

export interface ParsedQuestionRow {
  rowNum: number;
  question: QuizQuestion;
  images?: SpreadsheetQuestionImage[];
}

export interface ParseQuestionsResult {
  questions: QuizQuestion[];
  errors: string[];
  totalRows: number;
  validCount: number;
  rows: ParsedQuestionRow[];
}

type SpreadsheetRow = {
  number: number;
  fields: Record<string, unknown>;
  images?: SpreadsheetQuestionImage[];
  imageError?: string;
  cellError?: string;
};

@Injectable()
export class QuizQuestionExcelService {
  /**
   * Parse an uploaded buffer (.xlsx, .xls, .csv) into validated QuizQuestion objects.
   */
  async parseQuestionsFile(
    fileBuffer: Buffer,
    originalFilename: string,
    v2 = false,
  ): Promise<ParseQuestionsResult> {
    const ext = (originalFilename.split('.').pop() || '').toLowerCase();
    if (!['xlsx', 'xls', 'csv'].includes(ext)) {
      throw new BadRequestException(
        'صيغة الملف غير مدعومة. يجب رفع ملف Excel (.xlsx, .xls) أو CSV (.csv)',
      );
    }

    let rows: SpreadsheetRow[];
    if (ext === 'csv') {
      rows = await this.parseCsv(fileBuffer);
    } else {
      try {
        rows = await this.parseExcel(fileBuffer, v2);
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        throw new BadRequestException(
          'Use a valid XLSX workbook or CSV / استخدم ملف XLSX أو CSV صالح',
        );
      }
    }

    if (rows.length === 0) {
      throw new BadRequestException(
        'الملف المرفوع فارغ أو لا يحتوي على صفوف بيانات',
      );
    }

    const errors: string[] = [];
    if (v2 && rows.length > 500) {
      throw new BadRequestException('Import at most 500 questions per file');
    }
    const parsedRows: ParsedQuestionRow[] = [];
    const addQuestion = (
      rowNum: number,
      question: QuizQuestion,
      images?: SpreadsheetQuestionImage[],
    ) => {
      const error = v2 ? questionValidationError(question) : undefined;
      if (error) errors.push(`Row / السطر ${rowNum}: ${error}`);
      else
        parsedRows.push({
          rowNum,
          question,
          ...(images?.length ? { images } : {}),
        });
    };

    rows.forEach((entry) => {
      const {
        fields: row,
        number: rowNum,
        images,
        imageError,
        cellError,
      } = entry;
      const rowError = cellError ?? imageError;
      if (rowError) {
        errors.push(`Row / السطر ${rowNum}: ${rowError}`);
        return;
      }
      const questionText = this.cleanString(
        row.question_text || row['نص السؤال'] || row.question || row.text,
      );

      if (!questionText) {
        errors.push(`السطر ${rowNum}: نص السؤال (question_text) مطلوب.`);
        return;
      }

      const rawType = this.cleanString(
        row.type || row['نوع السؤال'] || row['النوع'] || row.question_type,
      ).toUpperCase();

      let questionType: QuestionType = 'mcq';
      if (
        rawType === 'TF' ||
        rawType === 'TRUE_FALSE' ||
        rawType === 'TRUE/FALSE' ||
        rawType === 'صح_خطأ' ||
        rawType === 'صح أو خطأ'
      ) {
        questionType = 'true_false';
      } else if (
        rawType === 'MCQ' ||
        rawType === 'MULTIPLE_CHOICE' ||
        rawType === 'اختيار من متعدد'
      ) {
        questionType = 'mcq';
      } else {
        errors.push(
          `السطر ${rowNum}: نوع السؤال "${rawType}" غير صالح. الأنواع المدعومة: MCQ أو TF.`,
        );
        return;
      }

      const optA = this.cleanString(row.option_a ?? row['الخيار أ'] ?? row.a);
      const optB = this.cleanString(row.option_b ?? row['الخيار ب'] ?? row.b);
      const optC = this.cleanString(row.option_c ?? row['الخيار ج'] ?? row.c);
      const optD = this.cleanString(row.option_d ?? row['الخيار د'] ?? row.d);
      const rawAnswer = this.cleanString(
        row.correct_answer ?? row['الإجابة الصحيحة'] ?? row.answer,
      );

      if (!rawAnswer) {
        errors.push(
          `السطر ${rowNum}: الإجابة الصحيحة (correct_answer) مطلوبة.`,
        );
        return;
      }

      const pointsRaw = this.cleanString(
        row.points ?? row['الدرجات'] ?? row['الدرجة'],
      );
      const points = pointsRaw === '' ? 1 : Number(pointsRaw);
      if (
        v2
          ? !isQuizQuestionMark(points)
          : !Number.isFinite(points) || points < 0.5
      ) {
        errors.push(
          `Row / السطر ${rowNum}: ${v2 ? QUIZ_MARKS_ERROR : 'points must be at least 0.5.'}`,
        );
        return;
      }

      if (questionType === 'true_false') {
        if (images?.length) {
          errors.push(
            `Row / السطر ${rowNum}: Images are only allowed for multiple-choice questions`,
          );
          return;
        }
        const optionA = optA || 'صح';
        const optionB = optB || 'خطأ';
        const options = [optionA, optionB];

        let correctIndex = -1;
        const normAns = rawAnswer.toLowerCase();
        if (
          normAns === 'a' ||
          normAns === 'true' ||
          normAns === 't' ||
          normAns === '1' ||
          normAns === 'صح' ||
          normAns === optionA.toLowerCase()
        ) {
          correctIndex = 0;
        } else if (
          normAns === 'b' ||
          normAns === 'false' ||
          normAns === 'f' ||
          normAns === '2' ||
          normAns === 'خطأ' ||
          normAns === optionB.toLowerCase()
        ) {
          correctIndex = 1;
        } else {
          errors.push(
            `السطر ${rowNum}: إجابة سؤال الصح والخطأ "${rawAnswer}" غير صحيحة. يجب أن تكون True أو False (أو A / B أو صح / خطأ).`,
          );
          return;
        }

        addQuestion(rowNum, {
          id: randomUUID(),
          text: questionText,
          type: 'true_false',
          options,
          correctOptionIndex: correctIndex,
          points,
          explanation:
            this.cleanString(row.explanation ?? row['الشرح']) || undefined,
          ...(v2 ? { source: 'excel' } : {}),
        });
      } else {
        if (!optA || !optB || (!v2 && (!optC || !optD))) {
          errors.push(
            v2
              ? `Row / السطر ${rowNum}: Enter the first two options (option_a and option_b)`
              : `السطر ${rowNum}: أسئلة الاختيار من متعدد (MCQ) تتطلب إدخال جميع الخيارات الأربعة (option_a, option_b, option_c, option_d).`,
          );
          return;
        }

        const options = [optA, optB, optC, optD];
        let correctIndex = -1;
        const normAns = rawAnswer.toUpperCase();

        if (normAns === 'A' || normAns === '1') correctIndex = 0;
        else if (normAns === 'B' || normAns === '2') correctIndex = 1;
        else if (normAns === 'C' || normAns === '3') correctIndex = 2;
        else if (normAns === 'D' || normAns === '4') correctIndex = 3;
        else {
          // Check if matches option text directly
          const matched = options.findIndex(
            (o) => o.trim().toLowerCase() === rawAnswer.trim().toLowerCase(),
          );
          if (matched !== -1) {
            correctIndex = matched;
          }
        }

        if (correctIndex === -1 || !options[correctIndex]) {
          errors.push(
            `السطر ${rowNum}: الإجابة الصحيحة "${rawAnswer}" لا تطابق أياً من الخيارات (A, B, C, D) ولا تطابق نص أحد الخيارات.`,
          );
          return;
        }

        const remappedImages: SpreadsheetQuestionImage[] = [];
        for (const image of images ?? []) {
          const index = image.optionIndex;
          if (index === undefined) remappedImages.push(image);
          else if (options[index])
            remappedImages.push({
              ...image,
              optionIndex: options.slice(0, index).filter(Boolean).length,
            });
          else {
            errors.push(
              `Row / السطر ${rowNum}: An option image is attached to an empty option`,
            );
            return;
          }
        }
        addQuestion(
          rowNum,
          {
            id: randomUUID(),
            text: questionText,
            type: 'mcq',
            options: options.filter(Boolean),
            correctOptionIndex: options.slice(0, correctIndex).filter(Boolean)
              .length,
            points,
            explanation:
              this.cleanString(row.explanation ?? row['الشرح']) || undefined,
            ...(v2 ? { source: 'excel' } : {}),
          },
          remappedImages,
        );
      }
    });

    return {
      questions: parsedRows.map(({ question }) => question),
      errors,
      totalRows: rows.length,
      validCount: parsedRows.length,
      rows: parsedRows,
    };
  }

  /**
   * Generates a sample Excel or CSV template for bulk questions import.
   */
  async generateSampleTemplate(
    format: 'xlsx' | 'csv' = 'xlsx',
    v2 = false,
  ): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
    const headers = [
      'question_text',
      'type',
      'option_a',
      'option_b',
      'option_c',
      'option_d',
      'correct_answer',
      'points',
      'instructions',
    ];
    const instructions = [
      [
        'Start / البداية',
        'Edit only Quiz Questions Template. Keep headers and delete sample questions. One question per row.',
        'عدّل ورقة Quiz Questions Template فقط. احتفظ بالعناوين واحذف الأسئلة النموذجية. سؤال واحد في كل صف.',
      ],
      [
        'MCQ',
        v2
          ? 'Set type=MCQ. Fill option_a and option_b. The next two options are optional. In correct_answer, enter the option number in the sheet or its text. B means option_b (the second option).'
          : 'Set type=MCQ. Fill all four options. correct_answer is A/B/C/D. B means option_b (the second option).',
        v2
          ? 'اكتب MCQ واملأ أول اختيارين. الثالث والرابع اختياريان. اكتب رقم عمود الاختيار من ١ إلى ٤ بالأرقام 1–4 أو نص الإجابة، وB يعني الخيار الثاني.'
          : 'اكتب MCQ في type وأدخل الخيارات الأربعة. الإجابة A/B/C/D؛ الحرف B يعني option_b أي الخيار الثاني.',
      ],
      [
        'TF: T',
        'Set type=TF, option_a=True, option_b=False; leave option_c/d blank. correct_answer=T or True means true (option_a).',
        'اكتب TF في type وTrue في option_a وFalse في option_b واترك الخيارين الآخرين فارغين. T أو True في correct_answer تعني صح (الخيار الأول).',
      ],
      [
        'TF: F',
        'For type=TF, correct_answer=F or False means false (option_b). T/F belong in correct_answer, not type.',
        'للسؤال TF اكتب F أو False في correct_answer للإجابة خطأ (الخيار الثاني). T وF للإجابة وليسا لنوع السؤال.',
      ],
      [
        'Points / الدرجات',
        v2
          ? 'Use 0.25 to 5 marks in steps of 0.25. A blank points cell defaults to 1.'
          : 'Use a positive points value (at least 0.5). A blank points cell defaults to 1.',
        v2
          ? 'أدخل من ٠٫٢٥ إلى ٥ درجة بزيادة ربع درجة. الخانة الفارغة درجتها ١.'
          : 'أدخل درجة موجبة لا تقل عن 0.5؛ الخانة الفارغة درجتها 1.',
      ],
      [
        'Upload / الرفع',
        v2
          ? 'Review the valid, duplicate and invalid rows. Choose to save to the bank, append to the quiz, or confirm replacing the current selection.'
          : 'A valid file replaces ALL questions in the editor. Re-uploading does not append. Save the quiz to apply. Files with row errors leave existing questions unchanged.',
        v2
          ? 'راجع الصفوف الصالحة والمكررة والخاطئة، ثم اختر الحفظ في البنك أو الإضافة للاختبار أو تأكيد الاستبدال.'
          : 'الملف الصالح يستبدل جميع أسئلة المحرر ولا يضيف إليها عند إعادة الرفع. احفظ الاختبار لتطبيق التحديث. عند وجود أخطاء لا تتغير الأسئلة الحالية.',
      ],
      [
        'CSV',
        'Keep the header first. The instructions column is guidance only and is ignored during import. Quoted commas and multiline text are supported.',
        'احتفظ بالعناوين في الصف الأول. عمود instructions للإرشاد ولا يتم استيراده. يمكن استخدام الفواصل والنص متعدد الأسطر داخل علامات الاقتباس.',
      ],
    ];
    if (v2) {
      instructions.push([
        'Images / الصور',
        'For an MCQ row, insert one image over cells with its top-left corner inside question_image or an option image cell. Keep answer text in the option columns. You can also open the question after import and select Add image.',
        'لسؤال اختيار من متعدد، أدرج صورة واحدة فوق الخلايا وخلّي ركنها العلوي الأيسر داخل عمود صورة السؤال أو الاختيار. اكتب نص الإجابة في عمود الاختيار. تقدر كمان تضيف الصورة من المحرر بعد الاستيراد.',
      ]);
      instructions.push([
        'File size / حجم الملف',
        'The workbook and the combined embedded images each have a 5 MB limit. The editor accepts JPG, PNG, WebP, GIF, BMP and AVIF images up to 5 MB each.',
        'الحد الأقصى ٥ ميجابايت للملف و٥ ميجابايت لإجمالي الصور المضمّنة. المحرر يقبل صور JPG وPNG وWebP وGIF وBMP وAVIF لحد ٥ ميجابايت لكل صورة.',
      ]);
    }
    const rows = [
      [
        'ما هو بروتوكول تصفح الويب الآمن؟',
        'MCQ',
        'HTTP',
        'HTTPS',
        v2 ? '' : 'FTP',
        v2 ? '' : 'SMTP',
        'B',
        v2 ? 0.5 : 2,
        instructions[1].slice(1).join(' / '),
      ],
      [
        'JavaScript can run in a browser and on a server.',
        'TF',
        'True',
        'False',
        '',
        '',
        'T',
        1,
        instructions[2].slice(1).join(' / '),
      ],
      [
        'The number 2 is greater than 5.',
        'TF',
        'True',
        'False',
        '',
        '',
        'F',
        v2 ? 0.25 : 1,
        instructions[3].slice(1).join(' / '),
      ],
    ];

    if (format === 'csv') {
      const escapeCsv = (value: string | number) => {
        const text = String(value ?? '');
        return /[,"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      };
      // Instructions remain in columns, never prose rows that could be mistaken for questions.
      const csv = [headers, ...rows]
        .map((row) => row.map(escapeCsv).join(','))
        .join('\r\n');
      return {
        buffer: Buffer.from('\uFEFF' + csv, 'utf-8'),
        contentType: 'text/csv; charset=utf-8',
        filename: 'quiz-questions-template.csv',
      };
    }

    const workbook = new ExcelJS.Workbook();
    if (v2) headers.push(...IMAGE_COLUMNS);
    const sheet = workbook.addWorksheet('Quiz Questions Template', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = headers.map((header, index) => ({
      header,
      key: header,
      width: index === 0 ? 50 : index === 8 ? 85 : 22,
    }));
    rows.forEach((row) => sheet.addRow(row));
    sheet.getCell('B1').note =
      'MCQ = multiple choice / اختيار متعدد. TF = true or false / صح أو خطأ.';
    sheet.getCell('G1').note =
      'MCQ: A/B/C/D (B = option_b). TF: T=True=option_a; F=False=option_b.';
    if (v2) {
      for (const header of IMAGE_COLUMNS) {
        sheet.getRow(1).getCell(sheet.getColumn(header).number).note =
          'Optional image over cells / صورة اختيارية فوق الخلايا';
      }
    }
    const help = workbook.addWorksheet('Instructions');
    help.columns = [
      { header: 'Topic / الموضوع', width: 25 },
      { header: 'English instructions', width: 85 },
      { header: 'التعليمات بالعربية', width: 85 },
    ];
    instructions.forEach((row) => {
      const added = help.addRow(row);
      added.height = 75;
      added.alignment = { wrapText: true, vertical: 'middle' };
    });
    for (const tab of [sheet, help]) {
      const header = tab.getRow(1);
      header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      header.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0D9488' },
      };
      header.alignment = { vertical: 'middle', horizontal: 'center' };
      header.height = 28;
    }
    const buffer = await workbook.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(buffer),
      contentType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: 'quiz-questions-template.xlsx',
    };
  }

  private cleanString(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value instanceof Date
    ) {
      return String(value);
    }
    return '';
  }

  private excelCellText(value: ExcelJS.CellValue): string | undefined {
    if (value == null) return '';
    if (typeof value !== 'object' || value instanceof Date)
      return this.cleanString(value);
    if ('richText' in value)
      return value.richText
        .map(({ text }) => text)
        .join('')
        .trim();
    if ('hyperlink' in value) return this.cleanString(value.text);
    if ('formula' in value || 'sharedFormula' in value) {
      const result = value.result;
      // Only import a saved scalar result. ExcelJS does not calculate the formula.
      if (
        typeof result === 'string' ||
        typeof result === 'number' ||
        typeof result === 'boolean' ||
        result instanceof Date
      )
        return this.cleanString(result);
    }
    return undefined;
  }

  private async parseExcel(
    buffer: Buffer,
    includeImages: boolean,
  ): Promise<SpreadsheetRow[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);
    const sheet =
      workbook.getWorksheet('Quiz Questions Template') ||
      workbook.worksheets.find((tab) => tab.name !== 'Instructions');
    if (!sheet) return [];

    const rows: SpreadsheetRow[] = [];
    let headers: string[] = [];

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) {
        const values = row.values as ExcelJS.CellValue[];
        headers = values
          .slice(1)
          .map((value) => (this.excelCellText(value) ?? '').toLowerCase());
        return;
      }

      const record: SpreadsheetRow = {
        number: rowNumber,
        fields: Object.create(null),
      };
      headers.forEach((h, idx) => {
        if (!h) return;
        const text = this.excelCellText(row.getCell(idx + 1).value);
        if (text === undefined) record.cellError = UNREADABLE_CELL;
        else if (text !== '') record.fields[h] = text;
      });

      if (record.cellError || Object.keys(record.fields).length) {
        rows.push(record);
      }
    });

    if (!includeImages) return rows;

    const rowsByNumber = new Map(rows.map((row) => [row.number, row]));
    let mediaBytes = 0;
    for (const image of sheet.getImages()) {
      const { nativeRow, nativeCol } = image.range.tl;
      const number = nativeRow + 1;
      const row = rowsByNumber.get(number) ?? { number, fields: {} };
      rowsByNumber.set(number, row);
      const column = IMAGE_COLUMNS.indexOf(headers[nativeCol]);
      if (number < 2 || column < 0) {
        row.imageError ??=
          'Place each image in a question_image or option image column';
        continue;
      }
      const media = workbook.getImage(Number(image.imageId))?.buffer;
      const bytes = media ? Buffer.from(media) : undefined;
      const format = bytes && quizImageFormat(bytes);
      const optionIndex = column === 0 ? undefined : column - 1;
      if (!bytes || !format) {
        row.imageError ??= 'Use JPG, PNG, WebP, GIF, BMP or AVIF images';
        continue;
      }
      if (row.images?.some((entry) => entry.optionIndex === optionIndex)) {
        row.imageError ??= 'Use one image per question or option cell';
        continue;
      }
      mediaBytes += bytes.length;
      if (mediaBytes > MAX_QUIZ_IMAGE_BYTES) {
        throw new BadRequestException(
          'Embedded question images exceed 5 MB in total',
        );
      }
      (row.images ??= []).push({
        optionIndex,
        contentType: `image/${format}`,
        base64: bytes.toString('base64'),
      });
    }
    return [...rowsByNumber.values()].sort(
      (left, right) => left.number - right.number,
    );
  }

  private async parseCsv(buffer: Buffer): Promise<SpreadsheetRow[]> {
    const text = buffer.toString('utf-8').replace(/^\uFEFF/, '');
    const header = text.split(/\r?\n/, 1)[0];
    const delimiter = header.includes('\t')
      ? '\t'
      : header.includes(';')
        ? ';'
        : ',';
    const workbook = new ExcelJS.Workbook();
    let sheet: ExcelJS.Worksheet;
    try {
      sheet = await workbook.csv.read(Readable.from([text]), {
        map: (value: string) => value,
        parserOptions: { delimiter, ignoreEmpty: true, trim: true },
      });
    } catch {
      throw new BadRequestException(
        'Invalid CSV quoting or columns / تنسيق CSV غير صالح',
      );
    }
    const headers = (sheet.getRow(1).values as ExcelJS.CellValue[])
      .slice(1)
      .map((value) => this.cleanString(value).toLowerCase());
    const rows: SpreadsheetRow[] = [];
    sheet.eachRow((row, index) => {
      if (index === 1) return;
      const record: Record<string, unknown> = {};
      headers.forEach((key, column) => {
        if (key) record[key] = row.getCell(column + 1).value ?? '';
      });
      rows.push({ number: index, fields: record });
    });
    return rows;
  }

  // Keep CPU-heavy XLSX generation off the API event loop, one report at a time.
  private exportReady: Promise<void> = Promise.resolve();

  private async generateInWorker(
    args: Parameters<QuizQuestionExcelService['generateQuizAnalysisExcel']>,
  ) {
    const previous = this.exportReady;
    let release!: () => void;
    this.exportReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      type Result = Awaited<
        ReturnType<QuizQuestionExcelService['generateQuizAnalysisExcel']>
      >;
      return await new Promise<Result>((resolve, reject) => {
        const worker = new Worker(join(__dirname, 'quiz-analysis.worker.js'), {
          workerData: args,
        });
        worker.once('message', (result: Result) =>
          resolve({ ...result, buffer: Buffer.from(result.buffer) }),
        );
        worker.once('error', reject);
        worker.once('exit', () =>
          reject(new Error('Quiz export worker exited without a workbook')),
        );
      });
    } finally {
      release();
    }
  }

  async generateQuizAnalysisExcel(
    quiz: {
      title: string;
      titleAr?: string;
      courseCode: string;
      courseName?: string;
      courseNameAr?: string;
      totalMarks: number;
      passingMarks: number;
      durationMinutes?: number;
      creatorName?: string;
    },
    submissions: Array<{
      studentCode: string;
      studentName: string;
      studentNameAr?: string;
      studentNameEn?: string;
      score: number;
      totalMarks: number;
      percentage: number;
      isPassed: boolean;
      submittedAt: Date;
    }>,
    analytics?: QuizAnalytics,
    attempts?: QuizAttemptAnalysisRow[],
  ): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
    if (
      isMainThread &&
      typeof __filename === 'string' &&
      __filename.endsWith('.js') &&
      process.env.QUIZ_EXPORT_WORKER === 'true'
    ) {
      const {
        title,
        titleAr,
        courseCode,
        courseName,
        courseNameAr,
        totalMarks,
        passingMarks,
        durationMinutes,
      } = quiz;
      return this.generateInWorker([
        {
          title,
          titleAr,
          courseCode,
          courseName,
          courseNameAr,
          totalMarks,
          passingMarks,
          durationMinutes,
        },
        submissions.map(
          ({
            studentCode,
            studentName,
            studentNameAr,
            studentNameEn,
            score,
            totalMarks,
            percentage,
            isPassed,
            submittedAt,
          }) => ({
            studentCode,
            studentName,
            studentNameAr,
            studentNameEn,
            score,
            totalMarks,
            percentage,
            isPassed,
            submittedAt,
          }),
        ),
        analytics,
        attempts,
      ]);
    }
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'BH47A Student Portal';
    workbook.created = new Date();

    const list = Array.isArray(submissions) ? submissions : [];
    const totalStudents = list.length;
    const passedCount = list.filter((s) => Boolean(s.isPassed)).length;
    const failedCount = totalStudents - passedCount;
    const passRate =
      totalStudents > 0 ? Math.round((passedCount / totalStudents) * 100) : 0;
    const scores = list.map((s) => (typeof s.score === 'number' ? s.score : 0));
    const avgScore = analytics
      ? analytics.averageScore.toFixed(2)
      : totalStudents > 0
        ? (scores.reduce((a, b) => a + b, 0) / totalStudents).toFixed(1)
        : '0';
    const maxScore =
      totalStudents > 0 && scores.length > 0 ? Math.max(...scores) : 0;

    // Distribution
    const excellentCount = list.filter((s) => (s.percentage ?? 0) >= 85).length;
    const veryGoodCount = list.filter(
      (s) => (s.percentage ?? 0) >= 75 && (s.percentage ?? 0) < 85,
    ).length;
    const goodCount = list.filter(
      (s) => (s.percentage ?? 0) >= 65 && (s.percentage ?? 0) < 75,
    ).length;
    const passCount = list.filter(
      (s) => (s.percentage ?? 0) >= 50 && (s.percentage ?? 0) < 65,
    ).length;
    const failBracketCount = list.filter(
      (s) => (s.percentage ?? 0) < 50,
    ).length;

    // ── Sheet 1: Summary & Performance Analytics ──────────────────────
    const summarySheet = workbook.addWorksheet('تحليل الأداء والإحصائيات', {
      views: [{ rightToLeft: true }],
    });

    summarySheet.columns = [
      { width: 28 },
      { width: 32 },
      { width: 22 },
      { width: 22 },
      { width: 20 },
      { width: 20 },
    ];

    // Banner Title
    summarySheet.mergeCells('A1:F1');
    const titleCell = summarySheet.getCell('A1');
    titleCell.value =
      ' المعهد العالي للعلوم الإدارية المتقدمة والحاسبات - تقرير التحليل الشامل لأداء الاختبار';
    titleCell.font = {
      name: 'Calibri',
      size: 14,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    titleCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0D9488' },
    };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    summarySheet.getRow(1).height = 36;

    // Info card block
    const addInfoRow = (
      rowNum: number,
      label1: string,
      val1: any,
      label2: string,
      val2: any,
    ) => {
      summarySheet.getCell(`A${rowNum}`).value = label1;
      summarySheet.getCell(`A${rowNum}`).font = {
        bold: true,
        color: { argb: 'FF334155' },
      };
      summarySheet.getCell(`A${rowNum}`).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF1F5F9' },
      };
      summarySheet.getCell(`B${rowNum}`).value = val1;
      summarySheet.getCell(`B${rowNum}`).font = { bold: true };

      summarySheet.getCell(`D${rowNum}`).value = label2;
      summarySheet.getCell(`D${rowNum}`).font = {
        bold: true,
        color: { argb: 'FF334155' },
      };
      summarySheet.getCell(`D${rowNum}`).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF1F5F9' },
      };
      summarySheet.getCell(`E${rowNum}`).value = val2;
      summarySheet.getCell(`E${rowNum}`).font = { bold: true };
      summarySheet.getRow(rowNum).height = 22;
    };

    addInfoRow(
      3,
      'عنوان الاختبار:',
      quiz.titleAr || quiz.title,
      'المقرر الدراسي:',
      `${quiz.courseCode} - ${quiz.courseNameAr || quiz.courseName || ''}`,
    );
    addInfoRow(
      4,
      'الدرجة الكلية:',
      quiz.totalMarks,
      'درجة النجاح:',
      analytics ? quiz.passingMarks : `${quiz.passingMarks} (50%)`,
    );
    addInfoRow(
      5,
      'مدة الاختبار:',
      `${quiz.durationMinutes || 15} دقيقة`,
      'تاريخ إعداد التقرير:',
      new Date().toLocaleDateString('ar-EG'),
    );

    // Section 1 Header: KPIs
    summarySheet.mergeCells('A7:F7');
    const kpiHeader = summarySheet.getCell('A7');
    kpiHeader.value =
      'مؤشرات الأداء العامة لنتائج الطلاب (Key Performance Indicators)';
    kpiHeader.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    kpiHeader.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F766E' },
    };
    kpiHeader.alignment = { vertical: 'middle', horizontal: 'center' };
    summarySheet.getRow(7).height = 28;

    // KPI Table Header
    const kpiTableHeaders = [
      'عدد الطلاب المشاركين',
      'عدد الطلاب الناجحين',
      'عدد الطلاب الراسبين',
      'نسبة النجاح',
      'متوسط الدرجات',
      'أعلى درجة',
    ];
    const kpiRow = summarySheet.getRow(8);
    kpiTableHeaders.forEach((th, i) => {
      const cell = kpiRow.getCell(i + 1);
      cell.value = th;
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF14B8A6' },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = {
        top: { style: 'thin' },
        bottom: { style: 'thin' },
        left: { style: 'thin' },
        right: { style: 'thin' },
      };
    });
    kpiRow.height = 24;

    // KPI Values Row
    const kpiDataRow = summarySheet.getRow(9);
    const kpiValues = [
      totalStudents,
      analytics ? passedCount : `${passedCount} طالب`,
      analytics ? failedCount : `${failedCount} طالب`,
      analytics ? analytics.passRate / 100 : `${passRate}%`,
      analytics ? analytics.averageScore : `${avgScore} / ${quiz.totalMarks}`,
      analytics ? analytics.maxScore : `${maxScore} / ${quiz.totalMarks}`,
    ];
    kpiValues.forEach((val, i) => {
      const cell = kpiDataRow.getCell(i + 1);
      cell.value = val;
      if (analytics && i === 3) cell.numFmt = '0.00%';
      if (analytics && i >= 4) cell.numFmt = '0.00';
      cell.font = { bold: true, size: 11 };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = {
        top: { style: 'thin' },
        bottom: { style: 'thin' },
        left: { style: 'thin' },
        right: { style: 'thin' },
      };
      if (i === 1) cell.font = { bold: true, color: { argb: 'FF16A34A' } };
      if (i === 2 && failedCount > 0)
        cell.font = { bold: true, color: { argb: 'FFDC2626' } };
      if (i === 3)
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFE6FFFA' },
        };
    });
    kpiDataRow.height = 26;

    // Section 2 Header: Distribution
    summarySheet.mergeCells('A11:D11');
    const distHeader = summarySheet.getCell('A11');
    distHeader.value =
      'توزيع الدرجات والتقديرات الإحصائية (Score Distribution & Grade Tiers)';
    distHeader.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    distHeader.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F766E' },
    };
    distHeader.alignment = { vertical: 'middle', horizontal: 'center' };
    summarySheet.getRow(11).height = 28;

    // Dist table header
    const distHeaders = [
      'التقدير والمستوى',
      'النطاق المئوي',
      'عدد الطلاب',
      'النسبة من الإجمالي',
    ];
    const distHeadRow = summarySheet.getRow(12);
    distHeaders.forEach((th, i) => {
      const cell = distHeadRow.getCell(i + 1);
      cell.value = th;
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF14B8A6' },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = {
        top: { style: 'thin' },
        bottom: { style: 'thin' },
        left: { style: 'thin' },
        right: { style: 'thin' },
      };
    });
    distHeadRow.height = 24;

    const distRows = [
      [
        'ممتاز (Excellent)',
        '85% فأكثر',
        excellentCount,
        totalStudents > 0
          ? `${Math.round((excellentCount / totalStudents) * 100)}%`
          : '0%',
      ],
      [
        'جيد جداً (Very Good)',
        '75% إلى 84%',
        veryGoodCount,
        totalStudents > 0
          ? `${Math.round((veryGoodCount / totalStudents) * 100)}%`
          : '0%',
      ],
      [
        'جيد (Good)',
        '65% إلى 74%',
        goodCount,
        totalStudents > 0
          ? `${Math.round((goodCount / totalStudents) * 100)}%`
          : '0%',
      ],
      [
        'مقبول (Pass)',
        '50% إلى 64%',
        passCount,
        totalStudents > 0
          ? `${Math.round((passCount / totalStudents) * 100)}%`
          : '0%',
      ],
      [
        'راسب (Fail)',
        'أقل من 50%',
        failBracketCount,
        totalStudents > 0
          ? `${Math.round((failBracketCount / totalStudents) * 100)}%`
          : '0%',
      ],
    ];

    distRows.forEach((r, idx) => {
      const row = summarySheet.getRow(13 + idx);
      r.forEach((val, cIdx) => {
        const cell = row.getCell(cIdx + 1);
        cell.value = val;
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = {
          top: { style: 'thin' },
          bottom: { style: 'thin' },
          left: { style: 'thin' },
          right: { style: 'thin' },
        };
        if (idx === 4 && failBracketCount > 0) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFFEE2E2' },
          };
          cell.font = { color: { argb: 'FFDC2626' }, bold: true };
        } else if (idx === 0 && excellentCount > 0) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFDCFCE7' },
          };
          cell.font = { color: { argb: 'FF15803D' }, bold: true };
        }
      });
      row.height = 22;
    });

    // ── Sheet 2: Submissions Roster ──────────────────────────────────
    const rosterSheet = workbook.addWorksheet('قائمة تسليمات الطلاب', {
      views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
    });

    rosterSheet.columns = [
      { header: 'م', key: 'seq', width: 6 },
      { header: 'كود الطالب', key: 'studentCode', width: 16 },
      { header: 'اسم الطالب (بالعربية)', key: 'studentNameAr', width: 34 },
      { header: 'اسم الطالب (بالإنجليزية)', key: 'studentNameEn', width: 34 },
      { header: 'الدرجة المحققة', key: 'score', width: 16 },
      { header: 'الدرجة الكلية', key: 'totalMarks', width: 16 },
      { header: 'النسبة المئوية', key: 'percentage', width: 16 },
      { header: 'النتيجة', key: 'result', width: 14 },
      { header: 'تاريخ ووقت التسليم', key: 'submittedAt', width: 24 },
    ];

    const rosterHeaderRow = rosterSheet.getRow(1);
    rosterHeaderRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    rosterHeaderRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0D9488' },
    };
    rosterHeaderRow.alignment = { vertical: 'middle', horizontal: 'center' };
    rosterHeaderRow.height = 26;

    list.forEach((sub, i) => {
      const studentNameAr = sub.studentNameAr || sub.studentName || '—';
      const studentNameEn = sub.studentNameEn || sub.studentName || '—';
      const row = rosterSheet.addRow({
        seq: i + 1,
        studentCode: sub.studentCode,
        studentNameAr,
        studentNameEn,
        score: sub.score,
        totalMarks: sub.totalMarks,
        percentage: analytics ? sub.percentage / 100 : `${sub.percentage}%`,
        result: sub.isPassed ? 'ناجح' : 'راسب',
        submittedAt: sub.submittedAt
          ? new Date(sub.submittedAt).toLocaleString('ar-EG', {
              dateStyle: 'short',
              timeStyle: 'short',
              timeZone: 'Africa/Cairo',
            })
          : '—',
      });
      row.height = 22;
      row.alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell('studentNameAr').alignment = {
        vertical: 'middle',
        horizontal: 'right',
      };
      row.getCell('studentNameEn').alignment = {
        vertical: 'middle',
        horizontal: 'left',
      };

      const resultCell = row.getCell('result');
      if (sub.isPassed) {
        resultCell.font = { color: { argb: 'FF16A34A' }, bold: true };
        resultCell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFDCFCE7' },
        };
      } else {
        resultCell.font = { color: { argb: 'FFDC2626' }, bold: true };
        resultCell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFEE2E2' },
        };
      }

      row.eachCell((cell) => {
        cell.border = {
          top: { style: 'thin' },
          bottom: { style: 'thin' },
          left: { style: 'thin' },
          right: { style: 'thin' },
        };
      });
    });

    if (analytics) {
      rosterSheet.autoFilter = 'A1:I1';
      rosterSheet.getColumn('score').numFmt = '0.00';
      rosterSheet.getColumn('totalMarks').numFmt = '0.00';
      rosterSheet.getColumn('percentage').numFmt = '0.00%';
      const sections = analytics.sections;
      summarySheet.addRow([]);
      for (const [title, value, format] of [
        ['أقل درجة', analytics.minScore, '0.00'],
        ['وسيط الدرجات', analytics.medianScore, '0.00'],
        ['نسبة الرسوب', analytics.failRate / 100, '0.00%'],
        ['الطلاب المؤهلون', analytics.eligibleStudents, '0'],
        [
          'نسبة المشاركة',
          analytics.participationRate === undefined
            ? undefined
            : analytics.participationRate / 100,
          '0.00%',
        ],
      ] as const) {
        const row = summarySheet.addRow([title, value ?? '—']);
        row.getCell(2).numFmt = format;
      }
      const analysisSheets = [
        { name: 'تحليل الأسئلة', questions: analytics.questions },
        {
          name: 'الاختيار من متعدد',
          questions: analytics.questions.filter(
            (question) => question.type === 'mcq',
          ),
          section: sections[0],
        },
        {
          name: 'صح أم خطأ',
          questions: analytics.questions.filter(
            (question) => question.type === 'true_false',
          ),
          section: sections[1],
        },
      ];
      for (const { name, questions, section } of analysisSheets) {
        const sheet = workbook.addWorksheet(name, {
          views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
        });
        sheet.columns = [
          { header: 'السؤال', width: 54 },
          { header: 'النوع', width: 18 },
          { header: 'الدرجة', width: 12 },
          { header: 'عدد الطلاب', width: 16 },
          { header: 'صحيح', width: 12 },
          { header: 'خطأ', width: 12 },
          { header: 'بلا إجابة', width: 14 },
          { header: 'الدقة', width: 14 },
        ];
        sheet.autoFilter = 'A1:H1';
        for (const question of questions)
          sheet.addRow([
            question.text,
            question.type === 'mcq' ? 'اختيار من متعدد' : 'صح أم خطأ',
            question.points,
            question.assigned,
            question.correct,
            question.incorrect,
            question.unanswered,
            question.accuracy / 100,
          ]);
        sheet.getColumn(3).numFmt = '0.00';
        sheet.getColumn(8).numFmt = '0.00%';
        sheet.eachRow((row, index) => {
          row.alignment = { vertical: 'middle', wrapText: true };
          if (index === 1)
            row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
          row.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: {
              argb:
                index === 1 ? 'FF0D9488' : index % 2 ? 'FFF0FDFA' : 'FFFFFFFF',
            },
          };
        });
        if (section)
          sheet.addRow([
            'متوسط الدرجة',
            section.averageScore,
            section.averagePossible,
            undefined,
            undefined,
            undefined,
            undefined,
            section.averagePercentage / 100,
          ]);
      }
    }
    if (attempts) addAttemptAnalysisSheet(workbook, attempts);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const safeTitle = (quiz.title || 'quiz').replace(/[/\\?%*:|"<>]/g, '_');
    return {
      buffer,
      contentType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: `quiz-analysis-${safeTitle}.xlsx`,
    };
  }
}
