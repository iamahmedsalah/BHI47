'use client';
import {QuizNoticeOptions,type Term} from '@/components/admin/notification-controls';
import { useHydrated } from "@/hooks/use-hydrated";

import React, { useState, useMemo, Suspense } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslations } from 'next-intl';
import type { QuizReleaseMode } from '@student-portal/shared';
import { Checkbox } from '@/components/ui/checkbox';
import { toCairoDateTimeLocal as toDateTimeLocal, cairoDateTimeToIso } from '@/lib/cairo-time';
import { replaceImportedQuestions } from '@/features/quizzes/import-utils';
import { bankImagePath, getQuizAnalytics, getQuizAttemptSummary, getQuizCourseOptions, quizContentState } from '@/features/quizzes/api';
import { useRealtime } from '@/hooks/use-realtime';
import { QuizBuilder } from '@/features/quizzes/components/builder/quiz-builder';
import { CorrectAnswerRadio } from '@/features/quizzes/components/correct-answer-radio';
import { QuizSectionAnalytics } from '@/features/quizzes/components/quiz-section-analytics';
import { QuizRandomizationControls } from '@/features/quizzes/components/quiz-randomization-controls';
import { QuizReleaseControls } from '@/features/quizzes/components/quiz-release-controls';
import { QuizResumeSetting } from '@/features/quizzes/components/quiz-resume-setting';
import { QuizRetryState } from '@/features/quizzes/components/quiz-retry-state';
import { ProtectedQuestionImage } from '@/features/quizzes/components/protected-question-image';
import { QuizSections } from '@/features/quizzes/components/quiz-sections';
import { QuizAnswerSheetSummary } from '@/features/quizzes/components/quiz-answer-sheet-summary';
import { printQuizSubmissionSheet } from '@/features/quizzes/quiz-submission-print';
import { releaseStatus } from '@/features/quizzes/release-utils';
import { localizedTrueFalse, quizOptionLetter } from '@/features/quizzes/quiz-options';
import { useQuizReleaseRefresh } from '@/features/quizzes/use-quiz-release-refresh';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
  HelpCircle,
  Plus,
  Edit2,
  Trash2,
  Loader2,
  Users,
  Clock,
  ClockAlert,
  Hourglass,
  LogOut,
  PencilLine,
  CheckCircle2,
  XCircle,
  MoreVertical,
  Eye,
  Calendar,
  ListChecks,
  Upload,
  Download,
  FileSpreadsheet,
  FileText,
  ShieldAlert,
  AlertTriangle,
  BarChart3,
  TrendingUp,
  CheckCircle,
  ImageIcon,
  Printer,
  Check,
  X,
  Award,
  AlertCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
} from 'recharts';
import { useAuth } from '@/providers/auth-provider';
import { PermissionGuard } from '@/components/ui/permission-guard';
import { PERMISSIONS } from '@student-portal/shared';
import { getApiErrorDetails, getApiErrorMessage } from '@/lib/api';

import { exportElementToPng } from '@/lib/export-utils';

// UI Primitives
import { PageTitleBanner } from '@/components/ui/page-title-banner';
import { DataTableShell, type ColumnDef } from '@/components/ui/data-table-shell';
import { FilterBar } from '@/components/ui/filter-bar';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { StatusBadge } from '@/components/ui/status-badge';
import { PageSkeletonLoader } from '@/components/ui/page-suspense-fallback';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { TableCell } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';

// Quiz API
import {
  listQuizzes,
  getQuiz,
  createQuiz,
  updateQuiz,
  deleteQuiz,
  getQuizDeletionSummary,
  getQuizSubmissions,
  exportQuizAnalysis,
  parseQuestionsExcel,
  downloadQuestionsTemplate,
  type QuizItem,
  type QuizQuestion,
  type QuizSubmission,
} from '@/features/quizzes/api';
import { QuizPreviewModal } from '@/features/quizzes/components/quiz-preview-modal';
import { QuizPaperDialog } from '@/features/quizzes/components/quiz-paper-dialog';

/* ─── Question Builder Modal Component ─────────────────── */
interface QuizFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'add' | 'edit';
  initialValues?: Partial<QuizItem>;
  courses: Array<{ _id: string; code: string; name: string; nameAr?: string }>;
  coursesLoading?: boolean;
  coursesError?: boolean;
  coursesFetching?: boolean;
  onRetryCourses?: () => void;
  isAr: boolean;
  onSuccess: (savedQuiz?: QuizItem) => void;
}

function getInitialQuizWindow() {
  const now = Date.now();
  return {
    startsAt: toDateTimeLocal(new Date(now + 15 * 60 * 1000).toISOString()),
    endsAt: toDateTimeLocal(new Date(now + 24 * 60 * 60 * 1000).toISOString()),
  };
}

const EMPTY_QUIZ_VALUES: Partial<QuizItem> = {};

function readQuizDraft(key: string): (Partial<QuizItem> & { savedAt?: string }) | null {
  try {
    const raw = localStorage.getItem(key);
    const draft = raw ? JSON.parse(raw) : null;
    return draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : null;
  } catch {
    return null;
  }
}

function QuizFormDialog({
  open,
  onOpenChange,
  mode,
  initialValues = EMPTY_QUIZ_VALUES,
  courses,
  coursesLoading = false,
  coursesFetching = false,
  coursesError = false,
  onRetryCourses,
  isAr,
  onSuccess,
}: QuizFormDialogProps) {
  const locale = isAr ? 'ar' : 'en';
  const { user } = useAuth();
  const hydrated = useHydrated();
  const draftStorageKey = `portal_quiz_creator_draft_${user?._id || 'general'}`;

  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);

  const [courseId, setCourseId] = useState(initialValues.courseId || '');
  const [title, setTitle] = useState(initialValues.title || '');
  const [description, setDescription] = useState(initialValues.description || '');
  const [durationMinutes, setDurationMinutes] = useState(initialValues.durationMinutes || 15);
  const [startsAt, setStartsAt] = useState(() => toDateTimeLocal(initialValues.startsAt) || (mode === 'add' ? getInitialQuizWindow().startsAt : ''));
  const [endsAt, setEndsAt] = useState(() => toDateTimeLocal(initialValues.endsAt) || (mode === 'add' ? getInitialQuizWindow().endsAt : ''));
  const [notice,setNotice]=useState<Term & {emailOnStart?:boolean}>({});
  const [isPublished, setIsPublished] = useState(initialValues.isPublished ?? true);
  const [publishResults, setPublishResults] = useState(initialValues.publishResults ?? false);
  const [allowReview, setAllowReview] = useState(initialValues.allowReview ?? (mode === 'edit'));
  const [resultsReleaseMode, setResultsReleaseMode] = useState<QuizReleaseMode>(
    initialValues.resultsReleaseMode ?? (mode === 'add' ? 'after_close' : 'manual'),
  );
  const [reviewReleaseMode, setReviewReleaseMode] = useState<QuizReleaseMode>(initialValues.reviewReleaseMode ?? 'manual');
  const [allowResume, setAllowResume] = useState(initialValues.allowResume ?? true);
  const [randomizeQuestions, setRandomizeQuestions] = useState(initialValues.randomizeQuestions ?? false);
  const [mcqCount, setMcqCount] = useState(initialValues.mcqCount ?? 5);
  const [trueFalseCount, setTrueFalseCount] = useState(initialValues.trueFalseCount ?? 5);
  const [uploadingExcel, setUploadingExcel] = useState(false);
  const [excelErrors, setExcelErrors] = useState<string[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [questions, setQuestions] = useState<QuizQuestion[]>(
    initialValues.questions && initialValues.questions.length > 0
      ? initialValues.questions
      : [
          {
            id: 'q1',
            text: '',
            type: 'mcq',
            options: ['', '', '', ''],
            correctOptionIndex: 0,
            points: 1,
          },
        ],
  );

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [nowTime] = useState(() => Date.now());
  const startsAtIso = useMemo(() => startsAt === toDateTimeLocal(initialValues.startsAt)
    ? initialValues.startsAt : cairoDateTimeToIso(startsAt), [startsAt, initialValues.startsAt]);
  const endsAtIso = useMemo(() => endsAt === toDateTimeLocal(initialValues.endsAt)
    ? initialValues.endsAt : cairoDateTimeToIso(endsAt), [endsAt, initialValues.endsAt]);

  const quizInputs = [open, initialValues, isAr, mode, hydrated, draftStorageKey];
  const [previousQuizInputs, setPreviousQuizInputs] = useState<typeof quizInputs | null>(null);
  if (!previousQuizInputs || previousQuizInputs.some((value, index) => !Object.is(value, quizInputs[index]))) {
    setPreviousQuizInputs(quizInputs);
    if (open) {
      const draft = hydrated && mode === 'add' ? readQuizDraft(draftStorageKey) : null;
      const values = { ...initialValues, ...draft };
      const defaultWindow = mode === 'add' ? getInitialQuizWindow() : { startsAt: '', endsAt: '' };

      setDraftSavedAt(draft?.savedAt ?? null);
      setCourseId(values.courseId ?? '');
      setTitle(values.title ?? '');
      setDescription(values.description ?? '');
      setDurationMinutes(values.durationMinutes ?? 15);
      setStartsAt(draft?.startsAt ?? (toDateTimeLocal(initialValues.startsAt) || defaultWindow.startsAt));
      setEndsAt(draft?.endsAt ?? (toDateTimeLocal(initialValues.endsAt) || defaultWindow.endsAt));
      setNotice({academicYear:values.academicYear,semester:values.semester,emailOnStart:!!values.emailOnStart});
      setIsPublished(values.isPublished ?? true);
      setPublishResults(values.publishResults ?? false);
      setAllowReview(values.allowReview ?? (mode === 'edit'));
      setResultsReleaseMode(values.resultsReleaseMode ?? (mode === 'add' ? 'after_close' : 'manual'));
      setReviewReleaseMode(values.reviewReleaseMode ?? 'manual');
      setAllowResume(values.allowResume ?? true);
      setRandomizeQuestions(values.randomizeQuestions ?? false);
      setMcqCount(values.mcqCount ?? 5);
      setTrueFalseCount(values.trueFalseCount ?? 5);
      setUploadingExcel(false);
      setExcelErrors([]);
      setError('');

      if (Array.isArray(values.questions) && values.questions.length > 0) {
        setQuestions(values.questions.map((q, idx) => ({
          id: q.id || `q_${idx + 1}_${nowTime}`,
          text: q.text || '',
          type: q.type || 'mcq',
          options: Array.isArray(q.options) && q.options.length > 0
            ? q.options
            : q.type === 'true_false'
              ? [isAr ? 'صواب' : 'True', isAr ? 'خطأ' : 'False']
              : ['', '', '', ''],
          correctOptionIndex: typeof q.correctOptionIndex === 'number' ? q.correctOptionIndex : 0,
          points: typeof q.points === 'number' ? q.points : 1,
          explanation: q.explanation || '',
        })));
      } else {
        setQuestions([{
          id: 'q1',
          text: '',
          type: 'mcq',
          options: ['', '', '', ''],
          correctOptionIndex: 0,
          points: 1,
        }]);
      }
    }
  }

  const draftValues = useMemo(() => ({
    courseId,
    title,
    description,
    durationMinutes,
    startsAt,
    endsAt,
    isPublished,
    publishResults,
    resultsReleaseMode,
    reviewReleaseMode,
    allowReview,
    allowResume,
    questions,
    randomizeQuestions,
    mcqCount,
    trueFalseCount,
  }), [
    courseId,
    title,
    description,
    durationMinutes,
    startsAt,
    endsAt,
    isPublished,
    publishResults,
    resultsReleaseMode,
    reviewReleaseMode,
    allowReview,
    allowResume,
    questions,
    randomizeQuestions,
    mcqCount,
    trueFalseCount,
  ]);

  const lastDraft = React.useRef<{ inputs: typeof previousQuizInputs; values: typeof draftValues } | null>(null);
  React.useEffect(() => {
    if (!hydrated || !open || mode !== 'add') return;
    const previous = lastDraft.current;
    lastDraft.current = { inputs: previousQuizInputs, values: draftValues };
    // Opening the form or discarding a draft only initializes its fields.
    if (!previous || previous.inputs !== previousQuizInputs || previous.values === draftValues) return;
    try {
      const savedAt = new Date().toISOString();
      localStorage.setItem(draftStorageKey, JSON.stringify({ ...draftValues, savedAt }));
      const notice = window.setTimeout(() => setDraftSavedAt(savedAt), 0);
      return () => window.clearTimeout(notice);
    } catch {
      // The current form remains usable if browser storage is unavailable.
    }
  }, [hydrated, open, mode, draftStorageKey, draftValues, previousQuizInputs]);

  const handleDiscardDraft = () => {
    try {
      localStorage.removeItem(draftStorageKey);
      setPreviousQuizInputs(null);
      toast.info(isAr ? 'تم حذف المسودة المحفوظة' : 'Draft discarded');
    } catch {
      // Ignore
    }
  };

  const handleDownloadTemplate = async (format: 'xlsx' | 'csv' = 'xlsx') => {
    try {
      await downloadQuestionsTemplate(format);
      toast.success(
        isAr
          ? `تم تحميل نموذج الأسئلة (${format === 'csv' ? 'CSV' : 'Excel'}) بنجاح`
          : `Downloaded ${format.toUpperCase()} questions template successfully`,
      );
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          isAr ? 'فشل تحميل القالب' : 'Failed to download template',
        ),
      );
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingExcel(true);
    setExcelErrors([]);
    try {
      const res = await parseQuestionsExcel(file);
      if (res.questions.length > 0 && !res.errors?.length) {
        setQuestions((prev) => replaceImportedQuestions(prev, res.questions));
        toast.success(
          isAr
            ? `تم تحديث مجموعة الأسئلة: ${res.questions.length} سؤال. احفظ الاختبار لتطبيق التغييرات.`
            : `Replaced question set with ${res.questions.length} questions. Save the quiz to apply changes.`,
        );
      }
      if (res.errors && res.errors.length > 0) {
        setExcelErrors(res.errors);
        toast.warning(
          isAr
            ? `يوجد ${res.errors.length} أخطاء في الصفوف. لم يتم تغيير الأسئلة الحالية`
            : `${res.errors.length} rows had errors. Existing questions were kept unchanged`,
        );
      }
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          isAr ? 'فشل معالجة ملف الأسئلة' : 'Failed to parse questions file',
        ),
      );
    } finally {
      setUploadingExcel(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAddQuestion = () => {
    setQuestions((prev) => [
      ...prev,
      {
        id: `q${prev.length + 1}_${Date.now()}`,
        text: '',
        type: 'mcq',
        options: ['', '', '', ''],
        correctOptionIndex: 0,
        points: 1,
      },
    ]);
  };

  const handleRemoveQuestion = (index: number) => {
    if (questions.length <= 1) {
      toast.error(isAr ? 'يجب أن يحتوي الاختبار على سؤال واحد على الأقل' : 'Quiz must have at least one question');
      return;
    }
    setQuestions((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleQuestionChange = (index: number, updates: Partial<QuizQuestion>) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== index) return q;
        const merged = { ...q, ...updates };
        if (updates.type === 'true_false' && (!merged.options || merged.options.length < 2)) {
          merged.options = [isAr ? 'صح' : 'True', isAr ? 'خطأ' : 'False'];
        } else if (updates.type === 'mcq' && (!merged.options || merged.options.length === 0)) {
          merged.options = ['', '', '', ''];
        }
        return merged;
      }),
    );
  };

  const handleOptionChange = (qIndex: number, optIndex: number, value: string) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== qIndex) return q;
        const newOptions = [...(q.options || ['', '', '', ''])];
        newOptions[optIndex] = value;
        return { ...q, options: newOptions };
      }),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (uploadingExcel) return;

    if (!courseId) {
      setError(isAr ? 'برجاء اختيار المقرر الدراسي' : 'Please select a course');
      return;
    }
    if (!title.trim()) {
      setError(isAr ? 'برجاء إدخال عنوان الاختبار' : 'Please enter quiz title');
      return;
    }

    if (randomizeQuestions) {
      const count = mcqCount + trueFalseCount;
      if (![mcqCount, trueFalseCount].every((n) => Number.isInteger(n) && n >= 0) || count < 1 || count > 50 || questions.length < count * 3) {
        setError(isAr ? 'اختر من 1 إلى 50 سؤالاً، وأضف للبنك ثلاثة أضعاف عدد الأسئلة المعروضة على الأقل.' : 'Select 1–50 questions and add at least three times that number to the bank.');
        return;
      }
      for (const [type, requested] of [['mcq', mcqCount], ['true_false', trueFalseCount]] as const) {
        const pool = questions.filter((q) => q.type === type);
        if (requested > pool.length || (requested > 0 && pool.some((q) => q.points !== pool[0].points))) {
          setError(isAr ? 'أضف أسئلة كافية لكل نوع واستخدم نفس الدرجة لأسئلة النوع الواحد.' : 'Add enough questions of each type and use equal points within each type.');
          return;
        }
      }
    }
    // Validate questions
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.text.trim()) {
        setError(isAr ? `السؤال رقم ${i + 1} لا يحتوي على نص` : `Question ${i + 1} has no text`);
        return;
      }
      if (q.type === 'mcq') {
        const opts = q.options || [];
        const filled = opts.filter((o) => o && o.trim() !== '');
        if (filled.length < 2) {
          setError(
            isAr
              ? `السؤال رقم ${i + 1} يجب أن يحتوي على خيارين على الأقل`
              : `Question ${i + 1} must have at least 2 choices`,
          );
          return;
        }
      }
    }

    if (scheduleValidationError) {
      setError(scheduleValidationError);
      toast.error(scheduleValidationError);
      return;
    }

    if(isPublished&&!initialValues.isPublished&&(!notice.academicYear||!notice.semester)){setError(isAr?'اختر السنة والفصل الدراسي لطلاب الاختبار':'Choose the year and semester for the quiz recipients');return}
    setLoading(true);
    try {
      const payload = {
        ...notice,notificationLanguage:locale as 'ar'|'en',
        courseId,
        title,
        description,
        durationMinutes: Number(durationMinutes),
        startsAt: startsAtIso,
        endsAt: endsAtIso,
        isPublished,
        publishResults,
        resultsReleaseMode,
        reviewReleaseMode,
        allowReview,
        allowResume,
        randomizeQuestions, mcqCount, trueFalseCount,
        questions,
      };

      let savedResult: QuizItem | undefined = undefined;
      if (mode === 'add') {
        savedResult = await createQuiz(payload);
        try {
          localStorage.removeItem(draftStorageKey);
        } catch {
          // Ignore
        }
        toast.success(isAr ? 'تم إنشاء الاختبار بنجاح' : 'Quiz created successfully');
      } else if (initialValues._id) {
        savedResult = await updateQuiz(initialValues._id, payload);
        toast.success(isAr ? 'تم تحديث الاختبار بنجاح' : 'Quiz updated successfully');
      }

      onSuccess(savedResult);
      onOpenChange(false);
    } catch (err) {
      setError(getApiErrorMessage(err, isAr ? 'حدث خطأ أثناء الحفظ' : 'Failed to save quiz'));
    } finally {
      setLoading(false);
    }
  };

  const scheduleValidationError = useMemo(() => {
    if (!endsAt && (resultsReleaseMode === 'after_close' || reviewReleaseMode === 'after_close')) {
      return isAr ? 'الإتاحة التلقائية تتطلب تحديد موعد إغلاق الاختبار' : 'Automatic release requires a quiz closing time';
    }
    const isNew = mode === 'add';

    // 1. Check startsAt
    if (startsAt) {
      const s = new Date(startsAtIso || NaN);
      if (isNaN(s.getTime())) {
        return isAr
          ? 'موعد القاهرة غير صالح أو مكرر بسبب التوقيت الصيفي. اختر وقتاً آخر.'
          : 'Invalid or ambiguous Cairo time (daylight-saving change). Choose another time.';
      }
      const startsChanged = isNew || startsAt !== toDateTimeLocal(initialValues.startsAt);
      if (startsChanged && s.getTime() < nowTime - 5 * 60 * 1000) {
        return isAr
          ? 'لا يمكن تحديد موعد فتح الاختبار في وقت سابق لتاريخ ولحظة الآن'
          : 'Quiz open time cannot be in the past';
      }
    }

    // 2. Check endsAt
    if (endsAt) {
      const e = new Date(endsAtIso || NaN);
      if (isNaN(e.getTime())) {
        return isAr
          ? 'موعد القاهرة غير صالح أو مكرر بسبب التوقيت الصيفي. اختر وقتاً آخر.'
          : 'Invalid or ambiguous Cairo time (daylight-saving change). Choose another time.';
      }
      const endsChanged = isNew || endsAt !== toDateTimeLocal(initialValues.endsAt);
      if (endsChanged && e.getTime() < nowTime) {
        return isAr
          ? 'لا يمكن تحديد موعد إغلاق الاختبار في وقت سابق لتاريخ ولحظة الآن'
          : 'Quiz close time cannot be in the past';
      }
    }

    // 3. Both startsAt and endsAt provided
    if (startsAt && endsAt) {
      const s = new Date(startsAtIso || NaN);
      const e = new Date(endsAtIso || NaN);
      if (e <= s) {
        return isAr
          ? 'موعد إغلاق الاختبار يجب أن يكون بعد موعد فتحه'
          : 'Quiz close time must be strictly after open time';
      }
      const windowMin = (e.getTime() - s.getTime()) / (60 * 1000);
      if (windowMin < Number(durationMinutes || 0)) {
        return isAr
          ? `نافذة إتاحة الاختبار (${Math.round(windowMin)} دقيقة) أقل من مدة الاختبار (${durationMinutes} دقيقة). يرجى توسيع نافذة الاختبار.`
          : `Quiz window (${Math.round(windowMin)}m) is shorter than quiz duration (${durationMinutes}m). Please expand window.`;
      }
    }

    // 4. Only endsAt provided without startsAt
    if (!startsAt && endsAt && (isNew || endsAt !== toDateTimeLocal(initialValues.endsAt) || Number(durationMinutes) !== initialValues.durationMinutes)) {
      const e = new Date(endsAtIso || NaN);
      const remainingMin = (e.getTime() - nowTime) / (60 * 1000);
      if (remainingMin < Number(durationMinutes || 0)) {
        return isAr
          ? `الوقت المتبقي حتى إغلاق الاختبار (${Math.max(0, Math.round(remainingMin))} دقيقة) أقل من مدة الاختبار (${durationMinutes} دقيقة).`
          : `Remaining time until deadline is shorter than quiz duration (${durationMinutes}m).`;
      }
    }

    return null;
  }, [startsAt, endsAt, startsAtIso, endsAtIso, durationMinutes, mode, initialValues.startsAt, initialValues.endsAt, initialValues.durationMinutes, isAr, resultsReleaseMode, reviewReleaseMode, nowTime]);

  const scheduleWindowSummary = useMemo(() => {
    if (!startsAt || !endsAt || scheduleValidationError) return null;
    const s = new Date(startsAtIso || NaN);
    const e = new Date(endsAtIso || NaN);
    if (isNaN(s.getTime()) || isNaN(e.getTime()) || e <= s) return null;
    const windowMin = Math.round((e.getTime() - s.getTime()) / (60 * 1000));
    const hours = Math.floor(windowMin / 60);
    const mins = windowMin % 60;
    if (hours > 0) {
      return isAr ? `${hours} ساعة و ${mins} دقيقة` : `${hours}h ${mins}m`;
    }
    return isAr ? `${mins} دقيقة` : `${mins} mins`;
  }, [startsAt, endsAt, startsAtIso, endsAtIso, scheduleValidationError, isAr]);

  const totalPoints = useMemo(
    () => randomizeQuestions
      ? mcqCount * (questions.find((q) => q.type === 'mcq')?.points ?? 0) + trueFalseCount * (questions.find((q) => q.type === 'true_false')?.points ?? 0)
      : questions.reduce((acc, q) => acc + (Number(q.points) || 1), 0),
    [questions, randomizeQuestions, mcqCount, trueFalseCount],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="glass max-h-[92vh] max-w-3xl overflow-y-auto rounded-2xl border border-white/10 p-6">
        <DialogHeader className="border-b border-border/80 pb-4 text-start">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle className="flex items-center gap-2 text-lg font-bold text-foreground">
              <HelpCircle className="h-5 w-5 text-primary" />
              <span>{mode === 'add' ? (isAr ? 'إنشاء اختبار جديد' : 'Create New Quiz') : (isAr ? 'تعديل الاختبار' : 'Edit Quiz')}</span>
            </DialogTitle>
            {mode === 'add' && draftSavedAt && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1.5 rounded-full border border-teal-500/30 bg-teal-500/10 px-2.5 py-1 text-xs font-medium text-teal-400">
                  <CheckCircle2 className="h-3.5 w-3.5 text-teal-400" />
                  {isAr ? 'مسودة محفوظة' : 'Draft saved'}
                  <bdi>{new Date(draftSavedAt).toLocaleTimeString(isAr ? 'ar-EG' : 'en-GB', {
                    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Africa/Cairo',
                  })}</bdi>
                </span>
                <Button type="button" size="sm" variant="ghost" onClick={handleDiscardDraft}>
                  {isAr ? 'حذف المسودة' : 'Discard Draft'}
                </Button>
              </div>
            )}
          </div>
        </DialogHeader>

        {error && (
          <div className="rounded-squircle border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5 pt-3">
          {coursesError && onRetryCourses && <QuizRetryState isAr={isAr} compact retrying={coursesFetching}
            message={isAr ? 'تعذر تحميل المقررات المسندة.' : 'Could not load assigned courses.'} onRetry={onRetryCourses} />}
          {/* Top Metadata */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-muted-foreground">
                {isAr ? 'المقرر الدراسي *' : 'Course *'}
              </label>
              <Select value={courseId} onValueChange={setCourseId}>
                <SelectTrigger className="bg-secondary/50 border-border rounded-squircle">
                  <SelectValue
                    placeholder={
                      coursesLoading
                        ? isAr
                          ? 'جاري تحميل المقررات...'
                          : 'Loading courses...'
                        : isAr
                          ? 'اختر المقرر...'
                          : 'Select course...'
                    }
                  />
                </SelectTrigger>
                <SelectContent dir={isAr ? 'rtl' : 'ltr'}>
                  {courses.length === 0 ? (
                    <SelectItem value="none" disabled>
                      {coursesLoading
                        ? isAr
                          ? 'جاري التحميل...'
                          : 'Loading...'
                        : isAr
                          ? 'لا توجد مقررات متاحة'
                          : 'No courses available'}
                    </SelectItem>
                  ) : (
                    courses.map((c) => (
                      <SelectItem key={c._id} value={c._id}>
                        {c.code} - {isAr ? c.nameAr || c.name : c.name}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-muted-foreground">
                {isAr ? 'مدة الاختبار (بالدقائق) *' : 'Duration (minutes) *'}
              </label>
              <Input
                type="number"
                min={1}
                max={180}
                required
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="rounded-squircle font-mono"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-muted-foreground">
              {isAr ? 'عنوان الاختبار *' : 'Quiz Title *'}
            </label>
            <Input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={isAr ? 'مثال: كويز الأسبوع الرابع - التراكيب البيانية' : 'e.g. Week 4 Quiz'}
              className="rounded-squircle"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-muted-foreground">
              {isAr ? 'وصف أو تعليمات الاختبار (اختياري)' : 'Description / Instructions (Optional)'}
            </label>
            <Textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={isAr ? 'تعليمات وإرشادات الاختبار للطلاب...' : 'Quiz instructions for students...'}
              className="rounded-squircle text-sm"
            />
          </div>

          {/* Schedule Window (Open and Close Times) with Radix DateTimePicker */}
          <p className="text-xs text-muted-foreground">{isAr ? 'جميع مواعيد الاختبار بتوقيت القاهرة (Africa/Cairo)، مع مراعاة التوقيت الصيفي تلقائياً.' : 'All quiz times use Cairo (Africa/Cairo), including daylight-saving changes.'}</p>
          <div className="space-y-2.5 rounded-xl border border-border/70 bg-background/50 p-3.5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-primary" />
                    <span>{isAr ? 'موعد فتح الاختبار (اختياري)' : 'Quiz Open Time (Optional)'}</span>
                  </span>
                  {startsAt && (
                    <button
                      type="button"
                      onClick={() => setStartsAt('')}
                      className="text-[10px] text-muted-foreground hover:text-rose-400 cursor-pointer"
                    >
                      {isAr ? 'مسح' : 'Clear'}
                    </button>
                  )}
                </label>
                <DateTimePicker
                  timeZone="Africa/Cairo"
                  value={startsAt}
                  onChange={setStartsAt}
                  locale={locale}
                  minDate={mode === 'add' ? new Date() : undefined}
                  isError={Boolean(scheduleValidationError)}
                  placeholder={isAr ? 'اختر تاريخ ووقت الفتح...' : 'Select open date & time...'}
                />
                <p className="text-[10px] text-muted-foreground">
                  {isAr ? 'الوقت الذي سيصبح فيه الاختبار متاحاً للطلاب' : 'When the quiz becomes available to students'}
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-danger" />
                    <span>{isAr ? 'موعد إغلاق الاختبار (اختياري)' : 'Quiz Close Time (Optional)'}</span>
                  </span>
                  {endsAt && (
                    <button
                      type="button"
                      onClick={() => setEndsAt('')}
                      className="text-[10px] text-muted-foreground hover:text-rose-400 cursor-pointer"
                    >
                      {isAr ? 'مسح' : 'Clear'}
                    </button>
                  )}
                </label>
                <DateTimePicker
                  timeZone="Africa/Cairo"
                  value={endsAt}
                  onChange={setEndsAt}
                  locale={locale}
                  minDate={startsAt ? new Date(startsAtIso || NaN) : new Date()}
                  isError={Boolean(scheduleValidationError)}
                  placeholder={isAr ? 'اختر تاريخ ووقت الإغلاق...' : 'Select close date & time...'}
                />
                <p className="text-[10px] text-muted-foreground">
                  {isAr ? 'الموعد النهائي الذي لن يتمكن الطلاب بعده من تقديم الاختبار' : 'Deadline after which students cannot submit the quiz'}
                </p>
              </div>
            </div>

            {/* Validation Feedback Banner */}
            {scheduleValidationError ? (
              <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs font-semibold text-rose-300">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{scheduleValidationError}</span>
              </div>
            ) : scheduleWindowSummary ? (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-2.5 text-xs text-emerald-300 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  {isAr
                    ? `نافذة إتاحة الاختبار: ${scheduleWindowSummary} (صالحة وتكفي مدة الاختبار ${durationMinutes} دقيقة)`
                    : `Availability Window: ${scheduleWindowSummary} (Valid, covers ${durationMinutes} mins duration)`}
                </span>
              </div>
            ) : null}
          </div>

          <QuizNoticeOptions value={{...notice,emailHandledAt:initialValues.emailHandledAt}} change={change=>setNotice({...notice,...change})} locked={!!initialValues.isPublished}/>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/70 p-3.5">
            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <Checkbox checked={isPublished} onCheckedChange={(value) => setIsPublished(value === true)} />
              {isAr ? 'نشر الاختبار للطلاب' : 'Publish Quiz for Students'}
            </label>
            <span className="text-xs font-bold text-primary">{isAr ? 'إجمالي الدرجات:' : 'Total marks:'} {totalPoints}</span>
          </div>
          <QuizReleaseControls
            resultsReleaseMode={resultsReleaseMode} reviewReleaseMode={reviewReleaseMode}
            publishResults={publishResults} allowReview={allowReview} endsAt={endsAtIso}
            onResultsMode={setResultsReleaseMode} onReviewMode={setReviewReleaseMode}
            onPublishResults={setPublishResults} onAllowReview={setAllowReview}
          />

          <QuizResumeSetting allowResume={allowResume} onChange={setAllowResume} isAr={isAr} />

          {/* Bulk Excel / CSV Upload Area */}
          <div className="rounded-xl border border-border/80 bg-secondary/15 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
                <span className="text-xs font-bold text-foreground">
                  {isAr ? 'الاستيراد السريع للأسئلة عبر Excel (.xlsx / .csv)' : 'Bulk Questions Import via Excel (.xlsx / .csv)'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleDownloadTemplate('xlsx')}
                  className="h-7 text-[11px] rounded-squircle gap-1.5 border-border/80 hover:bg-secondary/60 cursor-pointer"
                  title={isAr ? 'تحميل نموذج الأسئلة بصيغة Excel' : 'Download Excel template (.xlsx)'}
                >
                  <Download className="h-3.5 w-3.5 text-emerald-400" />
                  <span>{isAr ? 'نموذج Excel (.xlsx)' : 'Excel Template (.xlsx)'}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleDownloadTemplate('csv')}
                  className="h-7 text-[11px] rounded-squircle gap-1.5 border-border/80 hover:bg-secondary/60 cursor-pointer"
                  title={isAr ? 'تحميل نموذج الأسئلة بصيغة CSV' : 'Download CSV template (.csv)'}
                >
                  <Download className="h-3.5 w-3.5 text-cyan-400" />
                  <span>{isAr ? 'نموذج CSV (.csv)' : 'CSV Template (.csv)'}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={uploadingExcel}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 text-[11px] rounded-squircle gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                >
                  {uploadingExcel ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>{isAr ? 'رفع ملف الأسئلة' : 'Upload Questions File'}</span>
                </Button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={handleFileSelected}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{isAr ? 'رفع ملف صالح يستبدل جميع الأسئلة الحالية ولا يضيف إليها. احفظ الاختبار لتطبيق التحديث. اقرأ ورقة Instructions: النوع MCQ وإجابته A/B/C/D (B = الخيار الثاني)، أو النوع TF وإجابته T للصح وF للخطأ.' : 'A valid upload replaces all current questions. Save the quiz to apply changes. Read the Instructions sheet: use type MCQ with answers A/B/C/D (B = second option), or type TF with T for true and F for false.'}</p>
            {excelErrors.length > 0 && (
              <div className="rounded-lg border border-danger/30 bg-danger/10 p-2.5 text-xs text-danger space-y-1 max-h-28 overflow-y-auto">
                <p className="font-bold flex items-center gap-1">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>{isAr ? 'تنبيهات وتعارضات صفوف الملف:' : 'File Warnings / Errors:'}</span>
                </p>
                <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                  {excelErrors.map((errStr, errIdx) => (
                    <li key={errIdx}>{errStr}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <QuizRandomizationControls enabled={randomizeQuestions} mcqCount={mcqCount} trueFalseCount={trueFalseCount} bankSize={questions.length} onEnabledChange={setRandomizeQuestions} onMcqChange={setMcqCount} onTrueFalseChange={setTrueFalseCount} />
          {/* Questions Section */}
          <div className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                <ListChecks className="h-4 w-4 text-primary" />
                <span>{isAr ? `أسئلة الاختبار (${questions.length})` : `Questions (${questions.length})`}</span>
              </h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddQuestion}
                className="rounded-squircle flex items-center gap-1.5 border-primary/30 text-primary hover:bg-primary/10 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{isAr ? 'إضافة سؤال جديد' : 'Add Question'}</span>
              </Button>
            </div>

            <div className="space-y-4 max-h-[45vh] overflow-y-auto pe-1">
              {questions.map((q, qIndex) => (
                <div
                  key={q.id || qIndex}
                  className="rounded-xl border border-border/80 bg-secondary/30 p-4 space-y-3 relative group text-start"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                        {qIndex + 1}
                      </span>
                      <Select
                        value={q.type || 'mcq'}
                        onValueChange={(val: string) => {
                          const qType = val as 'mcq' | 'true_false';
                          const newOptions =
                            qType === 'true_false'
                              ? [isAr ? 'صواب' : 'True', isAr ? 'خطأ' : 'False']
                              : ['', '', '', ''];
                          handleQuestionChange(qIndex, {
                            type: qType,
                            options: newOptions,
                            correctOptionIndex: 0,
                          });
                        }}
                      >
                        <SelectTrigger className="h-7 w-32 bg-background/80 text-xs rounded-squircle">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent dir={isAr ? 'rtl' : 'ltr'}>
                          <SelectItem value="mcq">{isAr ? 'اختيار من متعدد' : 'Multiple Choice'}</SelectItem>
                          <SelectItem value="true_false">{isAr ? 'صح أو خطأ' : 'True / False'}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span>{isAr ? 'الدرجة:' : 'Points:'}</span>
                        <Input
                          type="number"
                          min={0.5}
                          step={0.5}
                          value={q.points ?? 1}
                          onChange={(e) =>
                            handleQuestionChange(qIndex, {
                              points: Number(e.target.value) || 1,
                            })
                          }
                          className="h-7 w-16 text-center font-mono rounded-squircle text-xs"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveQuestion(qIndex)}
                        className="h-7 w-7 p-0 text-danger hover:bg-danger/10 hover:text-danger rounded-squircle"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Question Text */}
                  <Input
                    type="text"
                    required
                    value={q.text || ''}
                    onChange={(e) =>
                      handleQuestionChange(qIndex, { text: e.target.value })
                    }
                    placeholder={isAr ? `نص السؤال ${qIndex + 1}...` : `Question ${qIndex + 1} text...`}
                    className="rounded-squircle bg-background/60 text-sm"
                  />

                  {/* Options */}
                  <div className="space-y-2 pt-1">
                    <p className="text-[11px] font-semibold text-muted-foreground">
                      {isAr
                        ? 'الاختيارات — حدّد الإجابة الصحيحة'
                        : 'Options — select the correct answer'}
                    </p>
                    {q.type === 'mcq' ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(q.options || ['', '', '', '']).map((opt, optIndex) => (
                          <div
                            key={optIndex}
                            className="flex items-center gap-2 rounded-squircle border border-border/60 bg-background/50 px-2.5 py-1.5"
                          >
                            <CorrectAnswerRadio
                              name={`correct_${qIndex}`}
                              label={isAr ? `الاختيار الصحيح ${optIndex + 1}` : `Correct option ${optIndex + 1}`}
                              checked={q.correctOptionIndex === optIndex}
                              onChange={() =>
                                handleQuestionChange(qIndex, {
                                   correctOptionIndex: optIndex,
                                })
                              }
                            />
                            <bdi aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-bold text-foreground">
                              {quizOptionLetter(optIndex, isAr)}
                            </bdi>
                            <Input
                              type="text"
                              value={opt || ''}
                              onChange={(e) =>
                                handleOptionChange(qIndex, optIndex, e.target.value)
                              }
                              placeholder={`${isAr ? 'اختيار' : 'Option'} ${optIndex + 1}`}
                              className="h-7 border-none bg-transparent p-0 text-xs shadow-none focus-visible:ring-0"
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="flex gap-4">
                        {(q.options && q.options.length > 0
                          ? q.options
                          : [isAr ? 'صح' : 'True', isAr ? 'خطأ' : 'False']
                        ).map((opt, optIndex) => (
                          <label
                            key={optIndex}
                            className="flex items-center gap-2 rounded-squircle border border-border/60 bg-background/50 px-3 py-1.5 cursor-pointer text-xs"
                          >
                            <CorrectAnswerRadio
                              name={`correct_${qIndex}`}
                              label={isAr ? `الإجابة الصحيحة: ${opt}` : `Correct answer: ${opt}`}
                              checked={q.correctOptionIndex === optIndex}
                              onChange={() =>
                                handleQuestionChange(qIndex, {
                                  correctOptionIndex: optIndex,
                                })
                              }
                            />
                            <span className="font-semibold">{localizedTrueFalse(opt, isAr)}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <DialogFooter className="mt-6 gap-2 border-t border-border pt-4">
            <Button
              variant="secondary"
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-squircle"
            >
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button
              type="submit"
              disabled={loading || uploadingExcel || Boolean(scheduleValidationError)}
              className="flex items-center gap-2 bg-primary font-semibold text-white hover:bg-primary-hover rounded-squircle disabled:opacity-50 cursor-pointer"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              {isAr ? 'حفظ الاختبار' : 'Save Quiz'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ─── Student Submission Detail Dialog Component ─────────── */
interface StudentSubmissionDetailDialogProps {
  submission: QuizSubmission | null;
  quiz: QuizItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isAr: boolean;
}

function StudentSubmissionDetailDialog({
  submission,
  quiz,
  open,
  onOpenChange,
  isAr,
}: StudentSubmissionDetailDialogProps) {
  const [isExportingImage, setIsExportingImage] = useState(false);
  const [isPrintingSheet, setIsPrintingSheet] = useState(false);
  const printSheetRef = React.useRef<HTMLDivElement>(null);

  if (!submission || !quiz) return null;

  const answersMap = new Map(
    (submission.answers || []).map((a) => [a.questionId, a]),
  );
  const isV2 = quiz.presentationVersion === 2;
  const questions = submission.assignedQuestions?.length ? submission.assignedQuestions
    : (quiz.questions ?? []).filter((q) => !quiz.randomizeQuestions || answersMap.has(q.id) || (q._id && answersMap.has(String(q._id))));

  const getAnswer = (question: (typeof questions)[number], index: number) =>
    answersMap.get(question.id) || (question._id && answersMap.get(String(question._id))) ||
    (!isV2 ? submission.answers?.[index] : undefined);

  const handleDownloadImage = async () => {
    if (isExportingImage) return;
    try {
      // Capture requires a mounted DOM node before the export starts.
      flushSync(() => setIsExportingImage(true));
      const studentIdentifier = submission.studentCode || 'student';
      const cleanTitle = (quiz.title || 'quiz').replace(/[/\\?%*:|"<>]/g, '_');
      const filename = `quiz-submission-${studentIdentifier}-${cleanTitle}.png`;
      await exportElementToPng(printSheetRef.current, filename, '#0d1117');
      toast.success(
        isAr
          ? 'تم تحميل ورقة إجابة الطالب كصورة بنجاح'
          : 'Student submission sheet downloaded as image successfully',
      );
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          isAr ? 'فشل تحميل الصورة' : 'Failed to download image',
        ),
      );
    } finally {
      setIsExportingImage(false);
    }
  };

  const studentDisplayName = isAr
    ? submission.studentNameAr || submission.studentName
    : submission.studentNameEn || submission.studentName || submission.studentNameAr;

  async function handlePrintSheet() {
    if (!submission || !quiz || isPrintingSheet) return;
    setIsPrintingSheet(true);
    try {
      await printQuizSubmissionSheet({ quiz, submission, studentName: studentDisplayName || submission.studentCode, questions, isAr, getAnswer });
    } catch {
      toast.error(isAr ? 'تعذّر تجهيز ورقة إجابة الطالب.' : 'The student answer sheet could not be prepared.');
    } finally {
      setIsPrintingSheet(false);
    }
  }

  const correctAnswersCount = (submission.answers || []).filter((a) => a.isCorrect).length;

  const renderOverview = (forImage = false) => (
    <>
      <div className={`flex justify-between gap-4 p-4 rounded-xl border border-white/10 bg-secondary/30 ${forImage ? "items-center" : "flex-col sm:flex-row sm:items-center"}`}>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-foreground">
              {studentDisplayName}
            </span>
            <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
              {submission.studentCode}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {quiz.courseCode} · {isAr ? quiz.courseNameAr || quiz.courseName : quiz.courseName}
          </p>
          <p className="text-xs text-primary font-medium">
            {quiz.title}
          </p>
        </div>

        <div className={`flex flex-wrap gap-1 text-xs text-muted-foreground ${forImage ? "flex-col items-end" : "sm:flex-col sm:items-end"}`}>
          <div className="flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
            <span>
              {new Date(submission.submittedAt).toLocaleDateString(
                isAr ? 'ar-EG' : 'en-GB',
                {
                  weekday: 'short',
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                  timeZone: 'Africa/Cairo',
                },
              )}
            </span>
          </div>
          {submission.durationSeconds > 0 && (
            <div className="flex items-center gap-1.5 font-mono">
              <Clock className="h-3.5 w-3.5 text-muted-foreground" />
              <span>
                {Math.floor(submission.durationSeconds / 60)} {isAr ? 'دقيقة' : 'min'}{' '}
                {submission.durationSeconds % 60} {isAr ? 'ثانية' : 'sec'}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className={`grid gap-3 ${forImage ? "grid-cols-4" : "grid-cols-2 sm:grid-cols-4"}`}>
        <div className="rounded-xl border border-white/10 bg-secondary/40 p-3 text-center">
          <span className="text-[11px] font-medium text-muted-foreground">
            {isAr ? 'الدرجة المحصلة' : 'Score'}
          </span>
          <div className="mt-1 text-xl font-bold font-mono text-primary">
            {submission.score} <span className="text-xs text-muted-foreground">/ {submission.totalMarks}</span>
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-secondary/40 p-3 text-center">
          <span className="text-[11px] font-medium text-muted-foreground">
            {isAr ? 'النسبة المئوية' : 'Percentage'}
          </span>
          <div className="mt-1 text-xl font-bold font-mono text-foreground">
            {submission.percentage}%
          </div>
        </div>

        <div
          className={`rounded-xl border p-3 text-center ${
            submission.isPassed
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
          }`}
        >
          <span className="text-[11px] font-medium">
            {isAr ? 'النتيجة النهائية' : 'Result'}
          </span>
          <div className="mt-1 text-lg font-bold">
            {submission.isPassed
              ? isAr ? 'ناجح' : 'Passed'
              : isAr ? 'راسب' : 'Failed'}
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-secondary/40 p-3 text-center">
          <span className="text-[11px] font-medium text-muted-foreground">
            {isAr ? 'الأسئلة الصحيحة' : 'Correct Answers'}
          </span>
          <div className="mt-1 text-xl font-bold font-mono text-emerald-500">
            {correctAnswersCount}{' '}
            <span className="text-xs text-muted-foreground">/ {questions.length}</span>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="glass max-h-[92vh] max-w-4xl overflow-y-auto rounded-2xl border border-white/10 p-6 shadow-2xl">
        <DialogHeader className="border-b border-border/80 pb-4 text-start">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <DialogTitle className="flex items-center gap-2 text-lg font-bold text-foreground">
                <Award className="h-5 w-5 text-primary" />
                <span className="break-words">
                  {isAr ? 'تفاصيل إجابات الطالب:' : 'Student Submission Details:'}{' '}
                  <span className="text-primary">{studentDisplayName}</span>
                </span>
              </DialogTitle>
              <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground font-mono">
                <span>{submission.studentCode}</span>
                <span>·</span>
                <span className="font-sans">
                  {isAr
                    ? quiz.courseNameAr || quiz.courseName
                    : quiz.courseNameEn || quiz.courseName || quiz.courseNameAr}
                </span>
                <span>·</span>
                <span className="font-sans">
                  {quiz.title}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handlePrintSheet()}
                disabled={isPrintingSheet}
                aria-busy={isPrintingSheet}
                aria-label={isAr ? 'طباعة ورقة الإجابة' : 'Print answer sheet'}
                title={isAr ? 'طباعة ورقة الإجابة' : 'Print answer sheet'}
              >
                {isPrintingSheet ? <Loader2 className="motion-safe:animate-spin" aria-hidden="true" /> : <Printer aria-hidden="true" />}
                {isAr ? 'ورقة الإجابة' : 'Answer sheet'}
              </Button>
              <Button
                type="button"
                onClick={handleDownloadImage}
                disabled={isExportingImage}
                aria-busy={isExportingImage}
                aria-label={isAr ? 'تحميل ورقة الإجابة كصورة' : 'Download as Image'}
                size="sm"
                className="font-semibold shadow-sm"
                data-no-export="true"
              >
                {isExportingImage
                  ? <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
                  : <ImageIcon aria-hidden="true" />}
                {isAr ? 'تحميل كصورة' : 'Download image'}
              </Button>
            </div>
          </div>
        </DialogHeader>

        <div
          className="space-y-6 pt-3 bg-card/60 p-5 rounded-2xl border border-white/10"
        >
          {renderOverview()}

          {/* Questions & Student Answers */}
          <div className="space-y-4">
            <h4 className="text-xs font-bold text-foreground border-b border-border/60 pb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <ListChecks className="h-4 w-4 text-primary" />
                <span>{isAr ? 'مراجعة إجابات الطالب سؤالاً بسؤال' : 'Question-by-Question Response Review'}</span>
              </span>
              <span className="text-muted-foreground text-[11px]">
                {questions.length} {isAr ? 'سؤال' : 'questions'}
              </span>
            </h4>

            {questions.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-4">
                {isAr
                  ? 'لم يتم العثور على نصوص الأسئلة لهذا الاختبار'
                  : 'Question details not available'}
              </p>
            ) : (
              <QuizSections questions={questions} version={quiz.presentationVersion} isAr={isAr} renderQuestion={(q, idx, displayNumber) => {
                const answer = getAnswer(q, idx);
                const isAnswered =
                  answer &&
                  typeof answer.selectedOptionIndex === 'number' &&
                  answer.selectedOptionIndex >= 0;
                const isCorrect = answer?.isCorrect ?? false;
                const pointsAwarded =
                  answer?.pointsAwarded ?? (isCorrect ? q.points : 0);

                return (
                  <div
                    key={q.id || idx}
                    className={`rounded-xl border p-4 space-y-3 transition-colors ${
                      !isAnswered
                        ? 'border-amber-500/20 bg-amber-500/5'
                        : isCorrect
                        ? 'border-emerald-500/20 bg-emerald-500/5'
                        : 'border-rose-500/20 bg-rose-500/5'
                    }`}
                  >
                    {/* Question Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <bdi className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-secondary/80 px-1 text-xs font-bold font-mono text-foreground">
                          {displayNumber}
                        </bdi>
                        <span className="text-xs font-bold text-foreground">
                          {q.text}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            !isAnswered
                              ? 'bg-amber-500/20 text-amber-400'
                              : isCorrect
                              ? 'bg-emerald-500/20 text-emerald-400'
                              : 'bg-rose-500/20 text-rose-400'
                          }`}
                        >
                          {!isAnswered ? (
                            <>
                              <AlertCircle className="h-3 w-3" />
                              <span>{isAr ? 'لم يُجب' : 'Unanswered'}</span>
                            </>
                          ) : isCorrect ? (
                            <>
                              <CheckCircle2 className="h-3 w-3" />
                              <span>{isAr ? 'إجابة صحيحة' : 'Correct'}</span>
                            </>
                          ) : (
                            <>
                              <XCircle className="h-3 w-3" />
                              <span>{isAr ? 'إجابة خاطئة' : 'Incorrect'}</span>
                            </>
                          )}
                        </span>
                        <span className="text-[11px] font-mono font-semibold text-muted-foreground">
                          ({pointsAwarded}/{q.points} {isAr ? 'درجة' : 'pts'})
                        </span>
                      </div>
                    </div>

                    {q.imageId && <ProtectedQuestionImage path={bankImagePath(quiz.courseId, q.imageId)} isAr={isAr} compact />}
                    {/* Question Choices */}
                    <div className="space-y-1.5 pt-1">
                      {q.options.map((opt, optIdx) => {
                        const isSelected =
                          answer?.selectedOptionIndex === optIdx;
                        const isCorrectOption =
                          q.correctOptionIndex === optIdx;

                        let optStyles =
                          'border-white/5 bg-secondary/20 text-muted-foreground';
                        let badge = null;

                        if (isSelected && isCorrectOption) {
                          optStyles =
                            'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 font-semibold';
                          badge = (
                            <span className="flex items-center gap-1 text-[10px] text-emerald-400 font-bold bg-emerald-500/20 px-2 py-0.5 rounded-full">
                              <Check className="h-3 w-3" />
                              {isAr ? 'إجابة الطالب (صحيحة)' : 'Student Answer (Correct)'}
                            </span>
                          );
                        } else if (isSelected && !isCorrectOption) {
                          optStyles =
                            'border-rose-500/50 bg-rose-500/15 text-rose-300 font-semibold';
                          badge = (
                            <span className="flex items-center gap-1 text-[10px] text-rose-400 font-bold bg-rose-500/20 px-2 py-0.5 rounded-full">
                              <X className="h-3 w-3" />
                              {isAr ? 'إجابة الطالب (خاطئة)' : 'Student Answer (Incorrect)'}
                            </span>
                          );
                        } else if (!isSelected && isCorrectOption) {
                          optStyles =
                            'border-emerald-500/30 bg-emerald-500/5 text-emerald-400';
                          badge = (
                            <span className="flex items-center gap-1 text-[10px] text-emerald-400 font-medium bg-emerald-500/10 px-2 py-0.5 rounded-full">
                              <Check className="h-3 w-3" />
                              {isAr ? 'الإجابة النموذجية' : 'Correct Answer'}
                            </span>
                          );
                        }

                        const imageId = q.optionImages?.find((image) => image.optionIndex === optIdx)?.imageId;
                        return (
                          <div
                            key={optIdx}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${optStyles}`}
                          >
                            <div className="flex items-center gap-2">
                              {q.type === 'mcq' && <bdi className="font-mono text-[11px] text-muted-foreground font-bold">
                                {quizOptionLetter(optIdx, isAr)}
                              </bdi>}
                              <span>{q.type === 'mcq' ? opt : localizedTrueFalse(opt, isAr)}</span>
                            </div>
                            {badge}
                            {imageId && <div className="min-w-0 basis-full">
                              <ProtectedQuestionImage path={bankImagePath(quiz.courseId, imageId)} isAr={isAr} compact
                                alt={isAr ? `صورة الاختيار ${optIdx + 1}` : `Option ${optIdx + 1} image`} />
                            </div>}
                          </div>
                        );
                      })}
                    </div>

                    {/* Explanation if available */}
                    {q.explanation && (
                      <div className="rounded-lg border border-primary/20 bg-primary/5 p-2.5 text-[11px] text-muted-foreground">
                        <span className="font-bold text-primary">
                          {isAr ? 'التوضيح / الشرح:' : 'Explanation:'}{' '}
                        </span>
                        <span>{q.explanation}</span>
                      </div>
                    )}
                  </div>
                );
              }} />
            )}
          </div>
        </div>
      </DialogContent>
      {isExportingImage && createPortal(
        <div aria-hidden="true" className="pointer-events-none fixed start-[-10000px] top-0">
          <div ref={printSheetRef} data-quiz-answer-sheet dir={isAr ? 'rtl' : 'ltr'}
            className="w-[960px] space-y-5 rounded-2xl border border-white/10 bg-card p-5 text-foreground">
            {renderOverview(true)}
            <QuizAnswerSheetSummary questions={questions} isV2={isV2} isAr={isAr} getAnswer={getAnswer} />
          </div>
        </div>,
        document.body,
      )}
    </Dialog>
  );
}

/* ─── Submissions Modal Component ──────────────────────── */
interface SubmissionsModalProps {
  quiz: QuizItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isAr: boolean;
}

function SubmissionsModal({
  quiz,
  open,
  onOpenChange,
  isAr,
}: SubmissionsModalProps) {
  const [activeTab, setActiveTab] = useState<'analytics' | 'roster'>('analytics');
  const [search, setSearch] = useState('');
  const [filterResult, setFilterResult] = useState<'all' | 'passed' | 'failed'>('all');
  const [selectedSubmission, setSelectedSubmission] = useState<QuizSubmission | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const queryClient = useQueryClient();
  const quizId = quiz?._id;
  const attemptKey = ['quiz-attempt-summary', quizId] as const;
  const connected = useRealtime(open && quizId ? `quiz:${quizId}` : null, () => {
    void queryClient.invalidateQueries({ queryKey: attemptKey, exact: true });
  }, 400);
  const attemptSummary = useQuery({
    queryKey: attemptKey,
    queryFn: ({ signal }) => getQuizAttemptSummary(quizId!, signal),
    enabled: Boolean(open && quizId),
    refetchInterval: connected ? 60_000 : 20_000,
  });
  const liveAttempts = attemptSummary.data;
  const completedAttempts = liveAttempts ? liveAttempts.submitted + liveAttempts.timedOut + liveAttempts.terminated : undefined;
  const completedSnapshot = React.useRef<{ quizId: string; count: number } | undefined>(undefined);
  React.useEffect(() => {
    if (!open || !quizId) {
      completedSnapshot.current = undefined;
      return;
    }
    if (completedAttempts === undefined) return;
    const previous = completedSnapshot.current;
    completedSnapshot.current = { quizId, count: completedAttempts };
    if (previous?.quizId === quizId && previous.count === completedAttempts) return;
    const options = { cancelRefetch: previous?.quizId === quizId };
    void queryClient.invalidateQueries({ queryKey: ['quiz-submissions', quizId], exact: true }, options);
    void queryClient.invalidateQueries({ queryKey: ['quiz-section-analytics', quizId], exact: true }, options);
  }, [open, quizId, completedAttempts, queryClient]);
  const submissionsQuery = useQuery({
    queryKey: ['quiz-submissions', quiz?._id],
    queryFn: () => getQuizSubmissions(quiz!._id),
    enabled: Boolean(quiz?._id && open),
  });

  // Fetch full quiz details including questions if compact list didn't include them
  const fullQuizQuery = useQuery({
    queryKey: ['quiz-full-details', quiz?._id],
    queryFn: () => getQuiz(quiz!._id),
    enabled: Boolean(quiz?._id && open && (!quiz.questions || quiz.questions.length === 0)),
  });

  const activeQuiz = fullQuizQuery.data || quiz;
  const submissions = useMemo(() => submissionsQuery.data || [], [submissionsQuery.data]);
  const canAnalyzeQuestions = useMemo(() => {
    if (activeQuiz?.presentationVersion === 2) return true;
    const ids = new Set(activeQuiz?.questions?.map((question) => question.id));
    return ids.size > 0 && submissions.length > 0 && submissions.every((submission) => {
      const graded = new Set(submission.answers?.map((answer) => answer.questionId));
      return graded.size > 0 && [...graded].every((id) => ids.has(id))
        && (activeQuiz?.randomizeQuestions || graded.size === ids.size);
    });
  }, [activeQuiz, submissions]);
  const analytics = useQuery({
    queryKey: ['quiz-section-analytics', quiz?._id],
    queryFn: () => getQuizAnalytics(quiz!._id),
    enabled: Boolean(open && activeTab === 'analytics' && quizId && canAnalyzeQuestions),
  });
  const attemptNumber = new Intl.NumberFormat(isAr ? 'ar-EG' : 'en-GB');

  const total = submissions.length;
  const passed = submissions.filter((s) => s.isPassed).length;
  const failed = total - passed;
  const passPercentage = total > 0 ? Math.round((passed / total) * 100) : 0;
  const failPercentage = total > 0 ? 100 - passPercentage : 0;
  const scores = submissions.map((s) => s.score);
  const avgScore =
    total > 0
      ? (analytics.data?.averageScore ?? scores.reduce((a, b) => a + b, 0) / total).toFixed(quiz?.presentationVersion === 2 ? 2 : 1)
      : '0';
  const maxScore = total > 0 ? Math.max(...scores) : 0;
  const minScore = total > 0 ? Math.min(...scores) : 0;

  const pieData = [
    { name: isAr ? 'ناجح' : 'Passed', value: passed, color: '#10B981' },
    { name: isAr ? 'راسب' : 'Failed', value: failed, color: '#F43F5E' },
  ];

  const barData = [
    {
      tier: isAr ? 'ممتاز (85%+)' : 'Excellent (85%+)',
      count: submissions.filter((s) => s.percentage >= 85).length,
      fill: '#10B981',
    },
    {
      tier: isAr ? 'جيد جداً (75-84%)' : 'Very Good (75-84%)',
      count: submissions.filter(
        (s) => s.percentage >= 75 && s.percentage < 85,
      ).length,
      fill: '#14B8A6',
    },
    {
      tier: isAr ? 'جيد (65-74%)' : 'Good (65-74%)',
      count: submissions.filter(
        (s) => s.percentage >= 65 && s.percentage < 75,
      ).length,
      fill: '#38BDF8',
    },
    {
      tier: isAr ? 'مقبول (50-64%)' : 'Pass (50-64%)',
      count: submissions.filter(
        (s) => s.percentage >= 50 && s.percentage < 65,
      ).length,
      fill: '#F59E0B',
    },
    {
      tier: isAr ? 'راسب (<50%)' : 'Fail (<50%)',
      count: submissions.filter((s) => s.percentage < 50).length,
      fill: '#F43F5E',
    },
  ];

  const handleExport = async () => {
    if (!quiz) return;
    try {
      setIsExporting(true);
      await exportQuizAnalysis(quiz._id, quiz.title);
      toast.success(
        isAr
          ? 'تم تحميل شيت التحليل بنجاح'
          : 'Analysis spreadsheet downloaded successfully',
      );
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          isAr ? 'فشل تحميل شيت التحليل' : 'Failed to export analysis sheet',
        ),
      );
    } finally {
      setIsExporting(false);
    }
  };

  const filtered = useMemo(() => {
    return submissions.filter((s) => {
      if (filterResult === 'passed' && !s.isPassed) return false;
      if (filterResult === 'failed' && s.isPassed) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        s.studentCode.toLowerCase().includes(q) ||
        (s.studentName && s.studentName.toLowerCase().includes(q)) ||
        (s.studentNameAr && s.studentNameAr.toLowerCase().includes(q)) ||
        (s.studentNameEn && s.studentNameEn.toLowerCase().includes(q))
      );
    });
  }, [submissions, search, filterResult]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="glass max-h-[90vh] max-w-4xl overflow-y-auto rounded-2xl border border-white/10 p-6 shadow-2xl">
        <DialogHeader className="border-b border-border/70 pb-4 text-start">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <DialogTitle className="flex items-center gap-2 text-lg font-bold text-foreground">
                <BarChart3 className="h-5 w-5 text-primary" />
                <span>
                  {isAr
                    ? 'تحليل نتائج وأداء الاختبار:'
                    : 'Quiz Analytics & Submissions:'}{' '}
                  <span className="text-primary">
                    {isAr ? quiz?.titleAr || quiz?.title : quiz?.title}
                  </span>
                </span>
              </DialogTitle>
              <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <span className="font-mono font-semibold text-foreground/80">
                  {quiz?.courseCode}
                </span>
                <span>·</span>
                <span>
                  {isAr
                    ? quiz?.courseNameAr || quiz?.courseName
                    : quiz?.courseNameEn || quiz?.courseName || quiz?.courseNameAr}
                </span>
                <span>·</span>
                <span>
                  {quiz?.totalMarks} {isAr ? 'درجة' : 'marks'}
                </span>
              </div>
            </div>

            <Button
              onClick={handleExport}
              disabled={
                isExporting || submissionsQuery.isLoading || total === 0
              }
              size="sm"
              className="rounded-squircle gap-2 bg-emerald-600 font-semibold text-white hover:bg-emerald-700 shadow-sm"
            >
              {isExporting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-4 w-4" />
              )}
              <span>
                {isAr
                  ? 'تصدير شيت التحليل (Excel)'
                  : 'Export Analysis (.xlsx)'}
              </span>
            </Button>
          </div>

          {/* Tab buttons */}
          <div data-admin-tab-strip="" role="group" aria-label={isAr ? 'عرض نتائج الاختبار' : 'Quiz results view'} className="mt-4">
            <button
              type="button"
              aria-pressed={activeTab === 'analytics'}
              onClick={() => setActiveTab('analytics')}
            >
              <BarChart3 aria-hidden="true" className="size-4" />
              <span className="md:hidden">{isAr ? 'الإحصائيات' : 'Analytics'}</span>
              <span className="hidden md:inline">
                {isAr
                  ? 'الرسوم البيانية والإحصائيات'
                  : 'Charts & Statistics'}
              </span>
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'roster'}
              onClick={() => setActiveTab('roster')}
            >
              <Users aria-hidden="true" className="size-4" />
              <span>
                <span className="md:hidden">{isAr ? 'التسليمات' : 'Submissions'}</span>
                <span className="hidden md:inline">{isAr ? 'قائمة تسليمات الطلاب' : 'Student Submissions'}</span>
                {total > 0 && ` (${total})`}
              </span>
            </button>
          </div>
        </DialogHeader>

        {liveAttempts && (
          <dl aria-label={isAr ? 'حالات محاولات الكويز' : 'Quiz attempt statuses'} className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: isAr ? 'إجمالي من بدأوا' : 'Total started', count: liveAttempts.started, icon: Users,
                tone: 'border-border bg-secondary/40 text-foreground' },
              { label: isAr ? 'قيد الحل' : 'In progress', count: liveAttempts.inProgress, icon: PencilLine,
                tone: 'border-sky-500/25 bg-sky-500/10 text-sky-300' },
              { label: isAr ? 'جارٍ تأكيد التسليم' : 'Finalizing', count: liveAttempts.finalizing, icon: Hourglass,
                tone: 'border-amber-500/25 bg-amber-500/10 text-amber-300' },
              { label: isAr ? 'سلّموا' : 'Submitted', count: liveAttempts.submitted, icon: CheckCircle2,
                tone: 'border-[#10b981]/25 bg-[#10b981]/10 text-[#86efac]' },
              { label: isAr ? 'انتهى الوقت' : 'Timed out', count: liveAttempts.timedOut, icon: ClockAlert,
                tone: 'border-orange-500/25 bg-orange-500/10 text-orange-300' },
              { label: isAr ? 'انتهت بالخروج' : 'Ended by exit', count: liveAttempts.terminated, icon: LogOut,
                tone: 'border-rose-500/25 bg-rose-500/10 text-rose-300' },
            ].map(({ label, count, icon: Icon, tone }) => (
              <div className={`flex min-w-0 flex-col gap-1.5 rounded-xl border px-3 py-2.5 ${tone}`} key={label}>
                <dt className="flex items-start gap-1.5 text-xs font-medium leading-snug"><Icon className="size-4 shrink-0" aria-hidden="true" />{label}</dt>
                <dd className="text-lg font-bold tabular-nums leading-none"><bdi>{attemptNumber.format(count)}</bdi></dd>
              </div>
            ))}
          </dl>
        )}
        {!liveAttempts && attemptSummary.isError && <QuizRetryState isAr={isAr} compact message={getApiErrorMessage(attemptSummary.error)}
          retrying={attemptSummary.isFetching} onRetry={() => void attemptSummary.refetch()} />}
        {submissionsQuery.isError && !submissionsQuery.data ? (
          <QuizRetryState isAr={isAr} message={getApiErrorMessage(submissionsQuery.error)}
            retrying={submissionsQuery.isFetching} onRetry={() => void submissionsQuery.refetch()} />
        ) : submissionsQuery.isLoading ? (
          <div className="flex h-64 items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : total === 0 ? (
          <div className="rounded-xl border border-white/10 bg-secondary/20 p-12 text-center text-muted-foreground text-sm">
            <Users className="mx-auto h-8 w-8 text-muted-foreground/50 mb-2" />
            <p className="font-semibold">
              {isAr
                ? 'لم يقم أي طالب بتقديم هذا الاختبار حتى الآن'
                : 'No student submissions yet'}
            </p>
            <p className="text-xs text-muted-foreground/70 mt-1">
              {isAr
                ? 'ستظهر الإحصائيات والرسوم البيانية تلقائياً بمجرد تسليم الطلاب لإجاباتهم.'
                : 'Statistics and charts will appear as soon as students submit their answers.'}
            </p>
          </div>
        ) : activeTab === 'analytics' ? (
          <div className="space-y-6 pt-3">
            {/* KPI Summary Cards */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-white/10 bg-secondary/30 p-3.5 shadow-sm">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {isAr ? 'إجمالي المشاركين' : 'Total Students'}
                </span>
                <div className="mt-1 flex items-baseline gap-1 text-2xl font-bold font-mono text-foreground">
                  {total}
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {isAr ? 'طالب خاضوا الاختبار' : 'participated'}
                </span>
              </div>

              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5 shadow-sm">
                <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  {isAr ? 'نسبة النجاح العامة' : 'Pass Rate'}
                </span>
                <div className="mt-1 flex items-baseline gap-1 text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
                  {passPercentage}%
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {passed} {isAr ? 'ناجح' : 'passed'} · {failed}{' '}
                  {isAr ? 'راسب' : 'failed'}
                </span>
              </div>

              <div className="rounded-xl border border-white/10 bg-secondary/30 p-3.5 shadow-sm">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {isAr ? 'متوسط الدرجات' : 'Average Score'}
                </span>
                <div className="mt-1 flex items-baseline gap-1 text-2xl font-bold font-mono text-primary">
                  {avgScore}
                  <span className="text-xs font-normal text-muted-foreground">
                    / {quiz?.totalMarks}
                  </span>
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {quiz?.totalMarks
                    ? Math.round((Number(avgScore) / quiz.totalMarks) * 100)
                    : 0}
                  % {isAr ? 'من الدرجة الكلية' : 'of total'}
                </span>
              </div>

              <div className="rounded-xl border border-white/10 bg-secondary/30 p-3.5 shadow-sm">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {isAr ? 'أعلى وأدنى درجة' : 'Score Range'}
                </span>
                <div className="mt-1 flex items-baseline gap-1.5 text-2xl font-bold font-mono text-foreground">
                  <span className="text-emerald-500">{maxScore}</span>
                  <span className="text-xs text-muted-foreground">/</span>
                  <span className="text-rose-500">{minScore}</span>
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {isAr ? 'أعلى درجة / أدنى درجة' : 'High / Low score'}
                </span>
              </div>
            </div>

            {fullQuizQuery.isLoading && quiz?.presentationVersion !== 2 ? (
              <p role="status" className="text-sm text-muted-foreground">{isAr ? 'جاري تحميل أسئلة الاختبار…' : 'Loading quiz questions…'}</p>
            ) : canAnalyzeQuestions ? (
              analytics.data ? <QuizSectionAnalytics analytics={analytics.data} isAr={isAr} /> :
              analytics.isError ? <QuizRetryState isAr={isAr} compact message={getApiErrorMessage(analytics.error)}
                retrying={analytics.isFetching} onRetry={() => void analytics.refetch()} /> :
              <p role="status" className="text-sm">{isAr ? 'جاري تحميل تحليل الأقسام…' : 'Loading section analysis…'}</p>
            ) : <p className="rounded-xl border border-border p-4 text-sm text-muted-foreground">
              {isAr ? 'تفاصيل الإجابات في التسليمات دي غير كافية لتحليل الأسئلة.' : 'These submissions do not have enough recorded answer details for question analysis.'}
            </p>}

            {/* Recharts Visualizations */}
            <div className="grid gap-6 sm:grid-cols-2">
              {/* Pie Chart: Pass vs Fail */}
              <div className="rounded-xl border border-white/10 bg-card/60 p-4 shadow-sm backdrop-blur-md">
                <div className="flex items-center justify-between pb-2 border-b border-border/60">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <CheckCircle className="h-4 w-4 text-emerald-500" />
                    {isAr
                      ? 'نسبة النجاح مقابل الرسوب'
                      : 'Pass vs. Fail Distribution'}
                  </span>
                  <span className="font-mono text-xs font-bold text-emerald-500">
                    {passPercentage}% {isAr ? 'نجاح' : 'Pass'}
                  </span>
                </div>
                <div className="h-56 w-full pt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={pieData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={45}
                        outerRadius={75}
                        paddingAngle={4}
                      >
                        {pieData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'rgba(15, 23, 42, 0.95)',
                          borderRadius: '8px',
                          border: '1px solid rgba(255, 255, 255, 0.1)',
                          fontSize: '12px',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="flex items-center justify-center gap-6 pt-1 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-full bg-emerald-500" />
                    <span className="font-medium">
                      {isAr ? 'ناجح' : 'Passed'}: {passed} ({passPercentage}%)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-full bg-rose-500" />
                    <span className="font-medium">
                      {isAr ? 'راسب' : 'Failed'}: {failed} ({failPercentage}%)
                    </span>
                  </div>
                </div>
              </div>

              {/* Bar Chart: Score Tiers */}
              <div className="rounded-xl border border-white/10 bg-card/60 p-4 shadow-sm backdrop-blur-md">
                <div className="flex items-center justify-between pb-2 border-b border-border/60">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <TrendingUp className="h-4 w-4 text-primary" />
                    {isAr
                      ? 'توزيع درجات الطلاب بالتقديرات'
                      : 'Grade Tiers Breakdown'}
                  </span>
                </div>
                <div className="h-56 w-full pt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={barData}
                      margin={{ top: 10, right: 10, left: -20, bottom: 25 }}
                    >
                      <XAxis
                        dataKey="tier"
                        tick={{ fontSize: 9, fill: '#94A3B8' }}
                        interval={0}
                        angle={-15}
                        textAnchor="end"
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 10, fill: '#94A3B8' }}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'rgba(15, 23, 42, 0.95)',
                          borderRadius: '8px',
                          border: '1px solid rgba(255, 255, 255, 0.1)',
                          fontSize: '12px',
                        }}
                      />
                      <Bar
                        dataKey="count"
                        name={isAr ? 'عدد الطلاب' : 'Students'}
                        radius={[4, 4, 0, 0]}
                      >
                        {barData.map((entry, index) => (
                          <Cell key={`bar-${index}`} fill={entry.fill} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Roster Tab */
          <div className="space-y-4 pt-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    isAr
                      ? 'بحث بكود أو اسم الطالب...'
                      : 'Search student code or name...'
                  }
                  className="rounded-squircle text-xs border-white/15 bg-background/60"
                />
              </div>

              {/* Pass / Fail / All Filter Pills */}
              <div className="flex items-center gap-1.5 shrink-0 bg-secondary/40 p-1 rounded-squircle border border-white/10">
                <button
                  type="button"
                  onClick={() => setFilterResult('all')}
                  className={`rounded-squircle px-3 py-1 text-xs font-semibold transition-all ${
                    filterResult === 'all'
                      ? 'bg-primary text-white shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {isAr ? 'الكل' : 'All'} ({total})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterResult('passed')}
                  className={`rounded-squircle px-3 py-1 text-xs font-semibold transition-all ${
                    filterResult === 'passed'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-emerald-500/80 hover:text-emerald-400'
                  }`}
                >
                  {isAr ? 'ناجح' : 'Passed'} ({passed})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterResult('failed')}
                  className={`rounded-squircle px-3 py-1 text-xs font-semibold transition-all ${
                    filterResult === 'failed'
                      ? 'bg-rose-600 text-white shadow-sm'
                      : 'text-rose-500/80 hover:text-rose-400'
                  }`}
                >
                  {isAr ? 'راسب' : 'Failed'} ({failed})
                </button>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-secondary/20 p-8 text-center text-muted-foreground text-sm">
                {isAr
                  ? 'لا توجد نتائج مطابقة للبحث أو التصفية'
                  : 'No matching submissions found for this filter'}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table role="table" className="admin-record-table w-full text-xs text-start">
                  <thead role="rowgroup" className="bg-secondary/40 text-muted-foreground border-b border-border">
                    <tr role="row">
                      <th role="columnheader" scope="col" className="p-3 text-start">
                        {isAr ? 'كود الطالب' : 'Student Code'}
                      </th>
                      <th role="columnheader" scope="col" className="p-3 text-start">
                        {isAr ? 'اسم الطالب' : 'Student Name'}
                      </th>
                      <th role="columnheader" scope="col" className="p-3 text-center">
                        {isAr ? 'الدرجة' : 'Score'}
                      </th>
                      <th role="columnheader" scope="col" className="p-3 text-center">
                        {isAr ? 'النسبة' : 'Percentage'}
                      </th>
                      <th role="columnheader" scope="col" className="p-3 text-center">
                        {isAr ? 'النتيجة' : 'Result'}
                      </th>
                      <th role="columnheader" scope="col" className="p-3 text-center">
                        {isAr ? 'وقت التسليم' : 'Submitted At'}
                      </th>
                      <th role="columnheader" scope="col" className="p-3 text-end">
                        {isAr ? 'ورقة الإجابة' : 'Answers'}
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup" className="divide-y divide-border/60">
                    {filtered.map((sub) => (
                      <tr role="row"
                        key={sub._id}
                        onClick={() => setSelectedSubmission(sub)}
                        className="hover:bg-secondary/20 cursor-pointer transition-colors"
                      >
                        <td role="cell" data-record-cell="field" data-record-label={isAr ? 'كود الطالب' : 'Student Code'} className="p-3 font-mono font-bold text-foreground">
                          {sub.studentCode}
                        </td>
                        <td role="cell" data-record-cell="identity" className="p-3 font-medium text-foreground">
                          <div className="flex flex-col">
                            <span className="font-semibold text-foreground">
                              {isAr
                                ? sub.studentNameAr || sub.studentName
                                : sub.studentNameEn || sub.studentName || sub.studentNameAr}
                            </span>
                            {isAr &&
                              sub.studentName &&
                              sub.studentName !== sub.studentNameAr && (
                                <span
                                  className="text-[10px] text-muted-foreground/70 font-sans"
                                  dir="ltr"
                                >
                                  {sub.studentName}
                                </span>
                              )}
                            {!isAr && sub.studentNameAr && (
                              <span
                                className="text-[10px] text-muted-foreground/70 font-sans"
                                dir="rtl"
                              >
                                {sub.studentNameAr}
                              </span>
                            )}
                          </div>
                        </td>
                        <td role="cell" data-record-cell="field" data-record-label={isAr ? 'الدرجة' : 'Score'} className="p-3 text-center font-bold">
                          <span className="text-primary">{sub.score}</span> /{' '}
                          {sub.totalMarks}
                        </td>
                        <td role="cell" data-record-cell="field" data-record-label={isAr ? 'النسبة' : 'Percentage'} className="p-3 text-center font-mono font-semibold">
                          {sub.percentage}%
                        </td>
                        <td role="cell" data-record-cell="field" data-record-label={isAr ? 'النتيجة' : 'Result'} className="p-3 text-center">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              sub.isPassed
                                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                            }`}
                          >
                            {sub.isPassed
                              ? isAr
                                ? 'ناجح'
                                : 'Passed'
                              : isAr
                                ? 'راسب'
                                : 'Failed'}
                          </span>
                        </td>
                        <td role="cell" data-record-cell="field" data-record-label={isAr ? 'وقت التسليم' : 'Submitted At'} className="p-3 text-center text-muted-foreground font-mono text-[11px]">
                          {new Date(sub.submittedAt).toLocaleTimeString(
                            isAr ? 'ar-EG' : 'en-GB',
                            {
                              hour: '2-digit',
                              minute: '2-digit',
                              timeZone: 'Africa/Cairo',
                            },
                          )}
                        </td>
                        <td role="cell" data-record-cell="actions" className="p-3 text-end" onClick={(e) => e.stopPropagation()}>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setSelectedSubmission(sub)}
                            className="h-7 px-2.5 rounded-squircle text-xs border-primary/40 text-primary hover:bg-primary/15 gap-1.5 font-medium transition-all"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>{isAr ? 'عرض الإجابات' : 'View Answers'}</span>
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Student Submission Detail Dialog */}
        <StudentSubmissionDetailDialog
          submission={selectedSubmission}
          quiz={activeQuiz}
          open={Boolean(selectedSubmission)}
          onOpenChange={(open) => {
            if (!open) setSelectedSubmission(null);
          }}
          isAr={isAr}
        />
      </DialogContent>
    </Dialog>
  );
}

/* ─── Main Admin Quizzes Page ──────────────────────────── */
function AdminQuizzesContent() {
  const tRelease = useTranslations('quizRelease');
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const locale = (params.locale as string) || 'ar';
  const isAr = locale === 'ar';
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const canWrite =
    user?.role === 'admin' ||
    Boolean(user?.permissions?.includes(PERMISSIONS.QUIZZES_WRITE));
  const canViewSubmissions =
    user?.role === 'admin' ||
    Boolean(user?.permissions?.includes(PERMISSIONS.QUIZZES_SUBMISSIONS_READ));

  const urlCourseId = searchParams?.get('courseId') || 'ALL';
  const autoCreate = searchParams?.get('create') === 'true';
  const builderPath = `/${locale}/admin/quizzes/new`;
  const initialBuilderPath = urlCourseId === 'ALL' ? builderPath : `${builderPath}?courseId=${encodeURIComponent(urlCourseId)}`;
  React.useEffect(() => {
    if (autoCreate && canWrite) router.replace(initialBuilderPath);
  }, [autoCreate, canWrite, initialBuilderPath, router]);

  const [page] = useState(1);
  const [search, setSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState(urlCourseId);
  const [activeTab, setActiveTab] = useState('list');
  const [builder, setBuilder] = useState<{ courseId: string; quizId?: string }>();
  const [builderDirty, setBuilderDirty] = useState(false);
  const [pendingBuilder, setPendingBuilder] = useState<typeof builder>();
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [selectedQuiz, setSelectedQuiz] = useState<QuizItem | null>(null);
  const [submissionsQuiz, setSubmissionsQuiz] = useState<QuizItem | null>(null);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [quizToDelete, setQuizToDelete] = useState<QuizItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [previewQuiz, setPreviewQuiz] = useState<QuizItem | null>(null);
  const [quizPaper, setQuizPaper] = useState<{ quiz: QuizItem; returnFocus?: HTMLElement }>();
  const quizViewRequest = React.useRef(0);
  const [loadingQuizId, setLoadingQuizId] = useState<string | null>(null);
  const [changingPublication, setChangingPublication] = useState(false);
  const editId = searchParams?.get('edit');
  const requestedEditor = !builder && canWrite && editId ? { courseId: '', quizId: editId } : undefined;
  const openEditor = builder ?? requestedEditor;
  const visibleTab = canWrite ? requestedEditor ? 'builder' : activeTab : 'list';
  const deletionSummary = useQuery({
    queryKey: ['quiz-deletion-summary', quizToDelete?._id],
    queryFn: () => getQuizDeletionSummary(quizToDelete!._id),
    enabled: isDeleteOpen && Boolean(quizToDelete),
    refetchOnMount: 'always',
  });

  function showList() {
    if (requestedEditor) setBuilder(requestedEditor);
    setActiveTab('list');
    if (editId) {
      const next = new URLSearchParams(searchParams.toString());
      next.delete('edit');
      router.replace(`/${locale}/admin/quizzes${next.size ? `?${next}` : ''}`);
    }
  }

  function openBuilder(next: NonNullable<typeof builder>) {
    if (builderDirty && openEditor?.quizId !== next.quizId) {
      setPendingBuilder(next);
      return;
    }
    setBuilder(next);
    setActiveTab('builder');
  }

  function refreshQuizViews(updated: QuizItem) {
    queryClient.setQueryData(['quiz-builder', user?._id, updated._id], updated);
    queryClient.setQueryData(['quiz-full-details', updated._id], updated);
    queryClient.setQueriesData<Awaited<ReturnType<typeof listQuizzes>>>(
      { queryKey: ['admin-quizzes'], predicate: ({ queryKey }) => queryKey[4] === user?._id },
      (current) => {
        if (!current) return current;
        const items = current.items.map((item) => item._id === updated._id ? { ...item, ...updated } : item);
        return { ...current, items, quizzes: items };
      },
    );
    void queryClient.invalidateQueries({ queryKey: ['admin-quizzes'] });
  }

  const handleOpenEdit = async (quiz: QuizItem) => {
    try {
      setLoadingQuizId(quiz._id);
      const full = await getQuiz(quiz._id);
      if (!(full.canEdit ?? user?.role === 'admin')) return;
      if (full.presentationVersion === 2) {
        queryClient.setQueryData(['quiz-builder', user?._id, full._id], full);
        const contentState = quizContentState(full);
        if (contentState !== 'draft') {
          toast.error(contentState === 'history_locked'
            ? (isAr ? 'تعديل المحتوى مقفول لأن طالب بدأ محاولة.' : 'Quiz content is locked because a student started an attempt.')
            : (isAr ? 'رجّع الكويز لمسودة قبل تعديل المحتوى.' : 'Return the quiz to draft before editing its content.'));
          return;
        }
        openBuilder({ courseId: full.courseId, quizId: full._id });
        return;
      }
      setSelectedQuiz(full);
      setIsEditOpen(true);
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setLoadingQuizId(null);
    }
  };

  const handleOpenPreview = async (quiz: QuizItem, view: 'preview' | 'paper' = 'preview') => {
    const request = ++quizViewRequest.current;
    try {
      setLoadingQuizId(quiz._id);
      const full = await getQuiz(quiz._id);
      if (request !== quizViewRequest.current) return;
      if (view === 'paper') {
        const active = document.activeElement;
        setQuizPaper({ quiz: full, returnFocus: active instanceof HTMLElement ? active : undefined });
      } else {
        setPreviewQuiz(full);
        setIsPreviewOpen(true);
      }
    } catch (err) {
      if (request === quizViewRequest.current) toast.error(getApiErrorMessage(err));
    } finally {
      if (request === quizViewRequest.current) setLoadingQuizId(null);
    }
  };

  // Fetch quizzes
  const quizzesQuery = useQuery({
    queryKey: ['admin-quizzes', page, search, courseFilter, user?._id, user?.role],
    queryFn: () =>
      listQuizzes({
        page,
        limit: 15,
        search: search || undefined,
        courseId: courseFilter !== 'ALL' ? courseFilter : undefined,
      }),
  });

  useQuizReleaseRefresh(quizzesQuery.data, quizzesQuery.refetch);

  // Fetch courses list for selectors
  const coursesQuery = useQuery({
    queryKey: ['quiz-course-options', user?._id, user?.role],
    queryFn: () => getQuizCourseOptions(user?.role),
    enabled: Boolean(user?._id),
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });

  const coursesList = useMemo(() => coursesQuery.data || [], [coursesQuery.data]);
  const coursesMap = useMemo(() => {
    const map = new Map<string, { code: string; name: string; nameAr?: string }>();
    for (const c of coursesList) {
      if (c._id) map.set(c._id, c);
      if (c.code) map.set(c.code, c);
    }
    return map;
  }, [coursesList]);

  const handleDelete = async () => {
    if (!quizToDelete || !deletionSummary.data || deletionSummary.data.active || deleting) return;
    setDeleting(true);
    try {
      const { attempts, submissions } = deletionSummary.data;
      await deleteQuiz(quizToDelete._id, { attempts, submissions });
      toast.success(isAr ? 'تم حذف الاختبار بنجاح' : 'Quiz deleted successfully');
      setIsDeleteOpen(false);
      setQuizToDelete(null);
    } catch (err) {
      toast.error(getApiErrorMessage(err));
      setIsDeleteOpen(true);
      await deletionSummary.refetch();
    } finally {
      setDeleting(false);
      void queryClient.invalidateQueries({ queryKey: ['admin-quizzes'] });
    }
  };

  const handleTogglePublish = async (quiz: QuizItem) => {
    if (changingPublication) return;
    if(!quiz.isPublished&&(!quiz.academicYear||!quiz.semester)){
      toast.info(isAr?'حدد السنة والفصل الدراسي قبل النشر':'Select the year and semester before publishing');
      await handleOpenEdit(quiz);return;
    }
    const v2 = quiz.presentationVersion === 2;
    const contentState = quizContentState(quiz);
    const returnToDraft = v2 && quiz.isPublished && contentState === 'published_unused';
    setChangingPublication(true);
    try {
      const updated = await updateQuiz(quiz._id, {
        isPublished: !quiz.isPublished,
        ...(v2 ? { revision: quiz.revision ?? 0 } : {}),
        ...(returnToDraft ? { returnToDraft: true } : {}),
      });
      refreshQuizViews(updated);
      toast.success(
        returnToDraft ? (isAr ? 'الكويز رجع لمسودة تقدر تعدّلها' : 'Quiz returned to an editable draft') : quiz.isPublished
          ? isAr ? 'تم إيقاف نشر الاختبار' : 'Quiz unpublished'
          : isAr ? 'تم نشر الاختبار للطلاب' : 'Quiz published',
      );
    } catch (err) {
      const details = getApiErrorDetails(err);
      if (v2 && details.statusCode === 409) {
        const current = await getQuiz(quiz._id).catch(() => undefined);
        if (current) refreshQuizViews(current);
        else void queryClient.invalidateQueries({ queryKey: ['admin-quizzes'] });
      }
      if (v2 && !quiz.isPublished && details.statusCode === 400) {
        toast.error(isAr ? 'تعذّر نشر الاختبار. راجع المسودة.' : 'Quiz could not be published. Review the draft.', {
          description: details.message,
        });
        return;
      }
      toast.error(details.code === 'QUIZ_HAS_ATTEMPT_HISTORY'
        ? (isAr ? 'طالب بدأ محاولة، ومحتوى الكويز بقى مقفول.' : 'A student started an attempt. The quiz content is locked.')
        : details.code === 'QUIZ_REVISION_CONFLICT'
          ? (isAr ? 'حالة الكويز اتغيّرت. راجع الحالة الحالية وحاول تاني.' : 'The quiz changed. Check its current status and try again.')
          : details.code === 'QUIZ_AVAILABILITY_LOCKED'
            ? (isAr ? 'تعذّر تغيير النشر أثناء فترة إتاحة الاختبار للطلاب.' : 'Publication cannot change while the quiz is open to students.')
            : details.message);
    } finally {
      setChangingPublication(false);
    }
  };

  const handleTogglePublishResults = async (quiz: QuizItem) => {
    try {
      const updated = await updateQuiz(quiz._id, { resultsReleaseMode: 'manual', publishResults: !quiz.resultsAvailable });
      toast.success(
        quiz.resultsAvailable
          ? isAr
            ? 'تم حجب نتائج ودرجات الاختبار عن الطلاب'
            : 'Quiz results hidden from students'
          : isAr
            ? 'تم إعلان ونشر نتائج ودرجات الاختبار للطلاب'
            : 'Quiz results published to students',
      );
      refreshQuizViews(updated);
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    }
  };

  const handleToggleAllowReview = async (quiz: QuizItem) => {
    try {
      const nextReview = quiz.reviewReleaseMode === 'after_close' ? false : quiz.allowReview === false;
      const updated = await updateQuiz(quiz._id, { reviewReleaseMode: 'manual', allowReview: nextReview });
      toast.success(
        nextReview
          ? isAr
            ? 'تم إتاحة مراجعة الإجابات النموذجية للطلاب'
            : 'Model answers review allowed for students'
          : isAr
            ? 'تم تعطيل وحجب مراجعة الإجابات عن الطلاب'
            : 'Model answers review disabled for students',
      );
      refreshQuizViews(updated);
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    }
  };

  const columns: ColumnDef<QuizItem>[] = [
    {
      key: 'course',
      header: isAr ? 'المقرر الدراسي' : 'Course',
      render: (quiz) => {
        const matchedCourse = coursesMap.get(quiz.courseId) || coursesMap.get(quiz.courseCode);
        const displayName = isAr
          ? (quiz.courseNameAr || matchedCourse?.nameAr || quiz.courseName)
          : (quiz.courseNameEn || matchedCourse?.name || quiz.courseName);

        return (
          <TableCell className="p-4">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-squircle">
                {quiz.courseCode}
              </span>
              <span className="font-medium text-foreground text-xs">
                {displayName}
              </span>
            </div>
          </TableCell>
        );
      },
    },
    {
      key: 'title',
      header: isAr ? 'عنوان الاختبار' : 'Quiz Title',
      render: (quiz) => (
        <TableCell className="p-4 text-start">
          <button
            type="button"
            onClick={() => handleOpenPreview(quiz)}
            className="text-start font-bold text-foreground text-sm hover:text-primary hover:underline transition-colors cursor-pointer block"
          >
            {quiz.title}
          </button>
          {quiz.description && (
            <p className="text-xs text-muted-foreground line-clamp-1">{quiz.description}</p>
          )}
        </TableCell>
      ),
    },
    {
      key: 'duration',
      header: isAr ? 'المدة' : 'Duration',
      render: (quiz) => (
        <TableCell className="p-4 text-center">
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground font-mono">
            <Clock className="h-3 w-3 text-muted-foreground" />
            <span>{quiz.durationMinutes} {isAr ? 'د' : 'm'}</span>
          </span>
        </TableCell>
      ),
    },
    {
      key: 'schedule',
      header: isAr ? 'المواعيد' : 'Schedule',
      render: (quiz) => (
        <TableCell className="p-4 text-start">
          {quiz.startsAt || quiz.endsAt ? (
            <div className="space-y-0.5 text-[11px] font-mono">
              {quiz.startsAt && (
                <div className="flex items-center gap-1 text-muted-foreground">
                  <span className="text-[10px] font-bold text-primary">{isAr ? 'فتح:' : 'Open:'}</span>
                  <span>
                    {new Date(quiz.startsAt).toLocaleDateString(isAr ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo',
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              )}
              {quiz.endsAt && (
                <div className="flex items-center gap-1 text-muted-foreground">
                  <span className="text-[10px] font-bold text-rose-400">{isAr ? 'إغلاق:' : 'Close:'}</span>
                  <span>
                    {new Date(quiz.endsAt).toLocaleDateString(isAr ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo',
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <span className="text-muted-foreground/60 text-xs italic">
              {isAr ? 'متاح دائماً' : 'Always open'}
            </span>
          )}
        </TableCell>
      ),
    },
    {
      key: 'marks',
      header: isAr ? 'الدرجة' : 'Marks',
      render: (quiz) => (
        <TableCell className="p-4 text-center">
          <span className="font-bold text-foreground font-mono text-xs">
            {quiz.totalMarks}
          </span>
        </TableCell>
      ),
    },
    {
      key: 'submissions',
      header: isAr ? 'التسليمات' : 'Submissions',
      render: (quiz) => (
        <TableCell className="p-4 text-center">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSubmissionsQuiz(quiz)}
            className="h-7 rounded-squircle text-xs font-semibold text-primary hover:bg-primary/10 gap-1"
          >
            <Users className="h-3.5 w-3.5" />
            <span>{quiz.submissionsCount || 0}</span>
          </Button>
        </TableCell>
      ),
    },
    {
      key: 'status',
      header: isAr ? 'الحالة والنتائج والمراجعة' : 'Status, Results & Review',
      render: (quiz) => (
        <TableCell className="p-4 text-center">
          <div className="flex flex-col items-center gap-1.5">
            <StatusBadge
              label={quiz.isPublished ? (isAr ? 'منشور' : 'Published')
                : quiz.presentationVersion === 2 && quizContentState(quiz) === 'history_locked'
                  ? (isAr ? 'غير منشور · المحتوى مقفول' : 'Unpublished · Content locked')
                  : (isAr ? 'مسودة' : 'Draft')}
              variant={quiz.isPublished ? 'success' : 'neutral'}
            />
            {(['results', 'review'] as const).map((kind) => {
              const status = releaseStatus(quiz, kind);
              return <StatusBadge key={kind} label={`${tRelease(kind)}: ${tRelease(status)}`} variant={status === 'available' ? 'success' : status === 'hidden' ? 'neutral' : 'warning'} />;
            })}
          </div>
        </TableCell>
      ),
    },
    {
      key: 'actions',
      header: '',
      render: (quiz) => (
        <TableCell className="p-4 text-end">
          <DropdownMenu.Root dir={isAr ? 'rtl' : 'ltr'}>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-label={isAr ? 'إجراءات الاختبار' : 'Quiz actions'}
                aria-busy={loadingQuizId === quiz._id}
                className="h-8 w-8 p-0 rounded-squircle"
              >
                <MoreVertical className="h-4 w-4" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                className="z-50 min-w-48 overflow-hidden rounded-xl border border-border/80 bg-popover/95 p-1 text-popover-foreground shadow-xl backdrop-blur-md animate-in fade-in-0 zoom-in-95"
              >
                <DropdownMenu.Item
                  onClick={() => handleOpenPreview(quiz)}
                  className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none hover:bg-primary/10 hover:text-primary transition-colors"
                >
                  <Eye className="h-3.5 w-3.5 text-primary" />
                  <span>{isAr ? 'معاينة الاختبار' : 'Preview Quiz'}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() => void handleOpenPreview(quiz, 'paper')}
                  disabled={loadingQuizId === quiz._id}
                  className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none data-[highlighted]:bg-primary/10 data-[highlighted]:text-primary data-[disabled]:opacity-50 transition-colors"
                >
                  <FileText className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>{isAr ? 'ورقة الطباعة' : 'Print sheet'}</span>
                </DropdownMenu.Item>
                {canViewSubmissions && (
                  <>
                    <DropdownMenu.Item
                      onClick={() => setSubmissionsQuiz(quiz)}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none hover:bg-primary/10 hover:text-primary transition-colors"
                    >
                      <BarChart3 className="h-3.5 w-3.5 text-primary" />
                      <span>{isAr ? 'عرض التحليل وتسليمات الطلاب' : 'View Analytics & Submissions'}</span>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onClick={async () => {
                        try {
                          await exportQuizAnalysis(quiz._id, quiz.title);
                          toast.success(isAr ? 'تم تحميل شيت التحليل بنجاح' : 'Analysis sheet downloaded');
                        } catch (err) {
                          toast.error(getApiErrorMessage(err));
                        }
                      }}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none hover:bg-emerald-500/10 hover:text-emerald-500 transition-colors"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-500" />
                      <span>{isAr ? 'تحميل شيت التحليل (Excel)' : 'Download Analysis (.xlsx)'}</span>
                    </DropdownMenu.Item>
                  </>
                )}
                {(quiz.canEdit ?? user?.role === 'admin') && (
                  <>
                    <DropdownMenu.Item
                      onClick={() => handleOpenEdit(quiz)}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none hover:bg-secondary/60 transition-colors"
                    >
                      <Edit2 className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{isAr ? 'تعديل الاختبار' : 'Edit Quiz'}</span>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onClick={() => handleTogglePublish(quiz)}
                      disabled={changingPublication}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none hover:bg-secondary/60 transition-colors"
                    >
                      {quiz.isPublished ? (
                        <>
                          <XCircle className="h-3.5 w-3.5 text-amber-400" />
                          <span>{quiz.presentationVersion !== 2 ? (isAr ? 'تحويل إلى مسودة' : 'Unpublish')
                            : quizContentState(quiz) === 'published_unused' ? (isAr ? 'إيقاف النشر والرجوع لمسودة' : 'Return to draft')
                              : (isAr ? 'إيقاف النشر' : 'Unpublish')}</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          <span>{isAr ? 'نشر للطلاب' : 'Publish'}</span>
                        </>
                      )}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onClick={() => handleTogglePublishResults(quiz)}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none hover:bg-secondary/60 transition-colors"
                    >
                      <Award className={`h-3.5 w-3.5 ${quiz.resultsAvailable ? 'text-amber-400' : 'text-teal-400'}`} />
                      <span>
                        {quiz.resultsAvailable
                          ? (isAr ? 'حجب نتائج ودرجات الاختبار' : 'Hide Results from Students')
                          : (isAr ? 'إعلان ونشر نتائج الاختبار للطلاب' : 'Publish Results to Students')}
                      </span>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onClick={() => handleToggleAllowReview(quiz)}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none hover:bg-secondary/60 transition-colors"
                    >
                      <ListChecks className={`h-3.5 w-3.5 ${(quiz.reviewReleaseMode === 'after_close' || quiz.allowReview !== false) ? 'text-rose-400' : 'text-cyan-400'}`} />
                      <span>
                        {(quiz.reviewReleaseMode === 'after_close' || quiz.allowReview !== false)
                          ? (isAr ? 'تعطيل مراجعة الإجابات النموذجية' : 'Disable Answer Review')
                          : (isAr ? 'إتاحة مراجعة الإجابات النموذجية' : 'Allow Answer Review')}
                      </span>
                    </DropdownMenu.Item>
                  </>
                )}
                {(quiz.canDelete ?? user?.role === 'admin') && (
                  <DropdownMenu.Item
                    onClick={() => {
                      setQuizToDelete(quiz);
                      setIsDeleteOpen(true);
                    }}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer outline-none text-danger hover:bg-danger/10 hover:text-danger transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{isAr ? 'حذف الاختبار' : 'Delete Quiz'}</span>
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </TableCell>
      ),
    },
  ];

  return (
    <div className="space-y-6" dir={isAr ? 'rtl' : 'ltr'}>
      {/* Page Header */}
      <PageTitleBanner
        title={isAr ? 'إدارة الاختبارات الإلكترونية (الكويزات)' : 'Course Quizzes Management'}
        subtitle={
          isAr
            ? 'إنشاء وإدارة الاختبارات القصيرة والتكليفات الإلكترونية للمقررات الدراسية ومتابعة تصحيح درجات الطلاب تلقائياً.'
            : 'Create and manage course quizzes, assignments, and inspect auto-graded student submissions.'
        }
        icon={<HelpCircle className="h-6 w-6 text-primary" />}
      />
      <Tabs dir={isAr ? 'rtl' : 'ltr'} value={visibleTab} onValueChange={(tab) => tab === 'list' ? showList() : setActiveTab(tab)} activationMode="manual" className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && <Button className="font-semibold" onClick={() => {
            openBuilder(openEditor && !openEditor.quizId ? openEditor : { courseId: courseFilter === 'ALL' ? '' : courseFilter });
          }}>
            <Plus aria-hidden="true" />{isAr ? 'إنشاء كويز جديد' : 'Create Quiz'}
          </Button>}
          <TabsList aria-label={isAr ? 'إدارة الكويزات' : 'Quiz management'} className="rounded-xl border border-border bg-card">
            <TabsTrigger value="list" className="gap-2 rounded-squircle data-[state=active]:bg-primary/10 data-[state=active]:text-primary">
              <ListChecks className="size-4" aria-hidden="true" />{isAr ? 'جدول الكويزات' : 'Quiz List'}
            </TabsTrigger>
            {canWrite && openEditor && <TabsTrigger value="builder" className="gap-2 rounded-squircle data-[state=active]:bg-primary/10 data-[state=active]:text-primary">
              <Edit2 className="size-4" aria-hidden="true" />{isAr ? 'تحرير كويز' : 'Quiz Builder'}
            </TabsTrigger>}
          </TabsList>
        </div>

      <TabsContent value="list" forceMount className="space-y-6 data-[state=inactive]:hidden">
      {/* Filter Bar */}
      <FilterBar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder={isAr ? 'بحث بعنوان الاختبار أو كود المقرر...' : 'Search by quiz title or course code...'}
      >
        <div className="flex items-center gap-2">
          <Select value={courseFilter} onValueChange={setCourseFilter}>
            <SelectTrigger className="h-9 w-44 rounded-squircle bg-secondary/50 border-border text-xs">
              <SelectValue placeholder={isAr ? 'تصفية بالمقرر...' : 'Filter by course...'} />
            </SelectTrigger>
            <SelectContent dir={isAr ? 'rtl' : 'ltr'}>
              <SelectItem value="ALL">{isAr ? 'جميع المقررات' : 'All Courses'}</SelectItem>
              {coursesList.map((c) => (
                <SelectItem key={c._id} value={c._id}>
                  {c.code} - {isAr ? c.nameAr || c.name : c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </FilterBar>

      {/* Quizzes Data Table */}
      {quizzesQuery.isError && !quizzesQuery.data ? <QuizRetryState isAr={isAr}
        message={getApiErrorMessage(quizzesQuery.error)} retrying={quizzesQuery.isFetching}
        onRetry={() => void quizzesQuery.refetch()} /> : <DataTableShell<QuizItem>
        mobileCards={{ identity: 'title', summary: ['title', 'course', 'schedule', 'status'] }}
        columns={columns}
        data={quizzesQuery.data?.items || []}
        keyExtractor={(quiz) => quiz._id}
        isLoading={quizzesQuery.isLoading}
        emptyMessage={
          isAr
            ? 'لم يتم إنشاء أي كويزات للمقررات بعد. يمكنك إنشاء كويز جديد بالضغط على الزر أعلاه.'
            : 'No course quizzes created yet. Start by clicking Create Quiz above.'
        }
      />}
      </TabsContent>

      {canWrite && openEditor && <TabsContent value="builder" forceMount className="data-[state=inactive]:hidden">
        <QuizBuilder initialCourseId={openEditor.courseId} quizId={openEditor.quizId} workspace={{
          onOpenDraft: (quizId) => setBuilder({ ...openEditor, quizId }),
          onPublish: () => { showList(); setBuilder(undefined); setBuilderDirty(false); },
          onDirtyChange: setBuilderDirty,
        }} />
      </TabsContent>}
      </Tabs>

      {/* Create / Edit Dialog */}
      <QuizFormDialog
        open={isEditOpen}
        onOpenChange={(open) => {
          if (!open) {
            setIsEditOpen(false);
            setSelectedQuiz(null);
          }
        }}
        mode="edit"
        initialValues={selectedQuiz || EMPTY_QUIZ_VALUES}
        courses={coursesList}
        coursesLoading={coursesQuery.isLoading}
        coursesFetching={coursesQuery.isFetching}
        coursesError={coursesQuery.isError}
        onRetryCourses={() => { void coursesQuery.refetch(); }}
        isAr={isAr}
        onSuccess={(savedQuiz) => {
          void queryClient.invalidateQueries({ queryKey: ['admin-quizzes'] });
          if (savedQuiz) {
            handleOpenPreview(savedQuiz);
          }
        }}
      />

      {/* Quiz Preview Modal */}
      <QuizPreviewModal
        quiz={previewQuiz}
        open={isPreviewOpen}
        onOpenChange={(open) => {
          setIsPreviewOpen(open);
          if (!open) setPreviewQuiz(null);
        }}
        isAr={isAr}
        canEdit={previewQuiz?.canEdit ?? user?.role === 'admin'}
        onEdit={(quiz) => {
          setIsPreviewOpen(false);
          handleOpenEdit(quiz);
        }}
      />

      {quizPaper && <QuizPaperDialog quiz={quizPaper.quiz} isAr={isAr}
        returnFocus={quizPaper.returnFocus} onClose={() => setQuizPaper(undefined)} />}

      {/* Submissions Modal */}
      <SubmissionsModal
        quiz={submissionsQuiz}
        open={Boolean(submissionsQuiz)}
        onOpenChange={(open) => {
          if (!open) setSubmissionsQuiz(null);
        }}
        isAr={isAr}
      />

      <ConfirmDialog dir={isAr ? 'rtl' : 'ltr'} open={Boolean(pendingBuilder)} onOpenChange={(open) => { if (!open) setPendingBuilder(undefined); }}
        title={isAr ? 'فتح كويز تاني؟' : 'Open another quiz?'}
        description={isAr ? 'عندك تعديلات في المحرر لسه ما اتحفظتش على الخادم.' : 'The current editor has changes that have yet to be saved to the server.'}
        confirmLabel={isAr ? 'فتح الكويز' : 'Open quiz'} cancelLabel={isAr ? 'متابعة التعديل' : 'Keep editing'}
        destructive={false} onConfirm={() => { setBuilder(pendingBuilder); setActiveTab('builder'); setBuilderDirty(false); }} />

      <ConfirmDialog
        dir={isAr ? 'rtl' : 'ltr'}
        open={isDeleteOpen}
        onOpenChange={setIsDeleteOpen}
        title={isAr ? 'حذف الاختبار' : 'Delete Quiz'}
        description={
          deletionSummary.isError ? getApiErrorMessage(deletionSummary.error)
            : deletionSummary.isFetching || !deletionSummary.data ? (isAr ? 'جاري التحقق من المحاولات والتسليمات…' : 'Checking attempts and submissions…')
            : deletionSummary.data.active ? (isAr ? 'استنى لحد ما تخلص المحاولات الجارية ويتأكد تسليمها.' : 'Wait for active attempts and pending submissions to finish.')
            : isAr ? `سيُحذف «${quizToDelete?.title}» نهائيًا مع ${deletionSummary.data.attempts} محاولة و${deletionSummary.data.submissions} تسليم.`
              : `Permanently delete “${quizToDelete?.title}” and its ${deletionSummary.data.attempts} attempts and ${deletionSummary.data.submissions} submissions?`
        }
        confirmLabel={isAr ? 'تأكيد الحذف' : 'Confirm Delete'}
        cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
        destructive
        disabled={deleting || deletionSummary.isFetching || deletionSummary.isError || !deletionSummary.data || deletionSummary.data.active > 0}
        onConfirm={handleDelete}
      />
    </div>
  );
}

export default function AdminQuizzesPage() {
  return (
    <PermissionGuard permission={PERMISSIONS.QUIZZES_READ}>
      <Suspense fallback={<PageSkeletonLoader />}>
        <AdminQuizzesContent />
      </Suspense>
    </PermissionGuard>
  );
}
