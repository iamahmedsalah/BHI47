'use client';
import {QuizNoticeOptions} from '@/components/admin/notification-controls';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowDown, ArrowUp, Award, BookOpen, Check, ChevronDown, ChevronUp, ClipboardList,
  Copy, Database, Eye, FileSpreadsheet, FolderOpen, ListChecks, ListOrdered, ListPlus, ListTodo, Plus,
  RotateCcw, Save, Send, Shuffle, SlidersHorizontal, Trash2, TriangleAlert, Undo2, X,
} from 'lucide-react';
import { isQuizQuestionMark, PERMISSIONS, QUIZ_MARKS_ERROR, type QuizQuestionMarkDefaults, type QuizReleaseMode } from '@student-portal/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useHydrated } from '@/hooks/use-hydrated';
import { getApiErrorDetails, getApiErrorMessage } from '@/lib/api';
import { cairoDateTimeToIso, toCairoDateTimeLocal } from '@/lib/cairo-time';
import { useAuth } from '@/providers/auth-provider';
import {
  getQuiz, getQuizCourseOptions, quizContentState, saveBuilderDraft,
  type BankQuestion, type QuizDeliveryQuota, type QuizDraftPayload, type QuizItem, type QuizQuestion,
} from '../../api';
import { AuthorQuizQuestionCard } from '../quiz-question-card';
import { QUIZ_DISMISS_CLASS } from '../quiz-action-styles';
import { QuizReleaseControls } from '../quiz-release-controls';
import { QuizResumeSetting } from '../quiz-resume-setting';
import { QuizRetryState } from '../quiz-retry-state';
import { QuizSections } from '../quiz-sections';
import { emptyQuestion, invalidQuestion, QuestionEditor, questionIssue, QUIZ_MARKS_ERROR_AR } from './question-editor';
import { QuestionMarkSettings } from './question-mark-settings';
import { ExcelImportPreview, QuestionBankPicker } from './question-sources';

const TYPES = ['mcq', 'true_false'] as const;
const DEFAULT_QUESTION_MARKS: QuizQuestionMarkDefaults = { mcq: 1, true_false: 1 };
const MAX_DELIVERED_QUESTIONS = 50;
const RELEASE_FIELDS = ['resultsReleaseMode', 'reviewReleaseMode', 'publishResults', 'allowReview','emailOnStart'] as const;

type BuilderDraft = {
  academicYear?:string;semester?:string;emailOnStart:boolean;
  courseId: string; title: string; description: string; questions: QuizQuestion[];
  startsAt: string; endsAt: string; durationMinutes: number; allowResume: boolean;
  randomizeQuestions: boolean; deliveryQuotas: QuizDeliveryQuota[];
  questionMarkDefaults: QuizQuestionMarkDefaults;
  resultsReleaseMode: QuizReleaseMode; reviewReleaseMode: QuizReleaseMode;
  publishResults: boolean; allowReview: boolean;
};

type Recovery = { draft: BuilderDraft; key: string; revision?: number; quizId?: string; sourceStorageKey?: string };
type BuilderIssue = { step: number; target: string; message: string; questionId?: string };
type ReleaseField = typeof RELEASE_FIELDS[number];
type ReleaseSettings = Pick<BuilderDraft, ReleaseField>;
type ReleaseConflict = { latest: QuizItem; fields: ReleaseField[]; changes: Partial<ReleaseSettings> };

function withDrawCount(quotas: QuizDeliveryQuota[], type: QuizQuestion['type'], points: number, count: number) {
  const nextQuotas = quotas.filter((quota) => quota.type !== type);
  if (count > 0) nextQuotas.push({ type, points, count });
  return nextQuotas;
}

function releaseSettings(draft: BuilderDraft): ReleaseSettings {
  const { resultsReleaseMode, reviewReleaseMode, publishResults, allowReview } = draft;
  return { resultsReleaseMode, reviewReleaseMode, publishResults, allowReview,emailOnStart:draft.emailOnStart };
}

function releasePatch(settings: ReleaseSettings, fields: readonly ReleaseField[]) {
  return Object.fromEntries(fields.map((field) => [field, settings[field]])) as Partial<ReleaseSettings>;
}

function questionKey(question: QuizQuestion) {
  const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const choices = question.options.map((text, index) => JSON.stringify([
    normalize(text), question.optionImages?.find(({ optionIndex }) => optionIndex === index)?.imageId ?? '',
  ]));
  return JSON.stringify([question.type, normalize(question.text), question.imageId ?? '',
    choices[question.correctOptionIndex], question.type === 'mcq' ? [...choices].sort() : choices]);
}

function makeDraft(courseId: string, quiz?: QuizItem): BuilderDraft {
  const defaultStart = new Date(Date.now() + 15 * 60_000);
  const defaultEnd = new Date(Date.now() + 24 * 60 * 60_000);
  return {
    academicYear:quiz?.academicYear,semester:quiz?.semester,emailOnStart:quiz?.emailOnStart??false,
    courseId: quiz?.courseId ?? courseId, title: quiz?.title ?? '', description: quiz?.description ?? '',
    questions: quiz?.questions ?? [],
    startsAt: toCairoDateTimeLocal(quiz ? quiz.startsAt : defaultStart),
    endsAt: toCairoDateTimeLocal(quiz ? quiz.endsAt : defaultEnd),
    durationMinutes: quiz?.durationMinutes ?? 15, allowResume: quiz?.allowResume ?? true,
    randomizeQuestions: quiz?.randomizeQuestions ?? false,
    deliveryQuotas: quiz?.deliveryQuotas ?? [],
    questionMarkDefaults: quiz?.questionMarkDefaults ?? DEFAULT_QUESTION_MARKS,
    resultsReleaseMode: quiz?.resultsReleaseMode ?? 'after_close', reviewReleaseMode: quiz?.reviewReleaseMode ?? 'manual',
    publishResults: quiz?.publishResults ?? false, allowReview: quiz?.allowReview ?? false,
  };
}

function readRecovery(key: string): Recovery | undefined {
  try {
    const value = localStorage.getItem(key);
    if (!value) return undefined;
    const saved = JSON.parse(value) as Recovery;
    return saved.draft && typeof saved.key === 'string' && Array.isArray(saved.draft.questions)
      ? { ...saved, draft: { ...saved.draft, questionMarkDefaults: saved.draft.questionMarkDefaults ?? DEFAULT_QUESTION_MARKS }, sourceStorageKey: key }
      : undefined;
  } catch {
    return undefined;
  }
}

function readLegacyDraft(userId: string, initialCourseId: string): Recovery | undefined {
  try {
    const sourceStorageKey = `portal_quiz_creator_draft_${userId}`;
    const value = localStorage.getItem(sourceStorageKey);
    if (!value) return undefined;
    const legacy = JSON.parse(value) as Partial<QuizItem>;
    if (!Array.isArray(legacy.questions)) return undefined;
    return {
      key: crypto.randomUUID(),
      sourceStorageKey,
      draft: {
        ...makeDraft(initialCourseId, { ...legacy, startsAt: undefined, endsAt: undefined } as QuizItem),
        courseId: legacy.courseId || initialCourseId,
        startsAt: legacy.startsAt ?? '', endsAt: legacy.endsAt ?? '',
        questions: legacy.questions,
      },
    };
  } catch { return undefined; }
}

type BuilderWorkspace = {
  onOpenDraft: (id: string) => void;
  onPublish: () => void;
  onDirtyChange: (dirty: boolean) => void;
};

export function QuizBuilder({ quizId, initialCourseId = '', workspace }: {
  quizId?: string;
  initialCourseId?: string;
  workspace?: BuilderWorkspace;
}) {
  const { user } = useAuth();
  const locale = useLocale();
  const isAr = locale === 'ar';
  const hydrated = useHydrated();
  const [retry, setRetry] = useState<{ key: string; message: string }>();
  const permitted = user?.role === 'admin' || Boolean(user?.permissions?.includes(PERMISSIONS.QUIZZES_WRITE));
  const quiz = useQuery({
    queryKey: ['quiz-builder', user?._id, quizId],
    queryFn: () => getQuiz(quizId!),
    enabled: Boolean(quizId && permitted),
    refetchOnWindowFocus: false,
  });
  const courses = useQuery({
    queryKey: ['quiz-course-options', user?._id, user?.role],
    queryFn: () => getQuizCourseOptions(user?.role),
    enabled: Boolean(user?._id && permitted),
  });
  if (!hydrated) return null;
  if (!permitted || (quiz.data && (!quiz.data.canEdit || quiz.data.presentationVersion !== 2))) {
    return <p role="alert">{isAr ? 'لا يمكنك تعديل هذا الاختبار من هذا المحرر.' : 'You cannot edit this quiz in this builder.'}</p>;
  }
  const quizLoadFailed = Boolean(quizId && !quiz.data && quiz.isError);
  const coursesLoadFailed = !courses.data && courses.isError;
  const loadError = quizLoadFailed ? quiz.error : coursesLoadFailed ? courses.error : null;
  const loadKey = `${user?._id ?? ''}:${quizId ?? ''}`;
  const retrying = retry?.key === loadKey ? retry : undefined;
  if (loadError || retrying) {
    const message = retrying?.message ?? getApiErrorMessage(loadError);
    const retryLoad = async () => {
      setRetry({ key: loadKey, message });
      try {
        await Promise.all([
          quizLoadFailed && quiz.refetch(),
          coursesLoadFailed && courses.refetch(),
        ]);
      } finally {
        setRetry((current) => current?.key === loadKey ? undefined : current);
      }
    };
    return <QuizRetryState isAr={isAr} message={message} error={loadError} retrying={Boolean(retrying)} onRetry={retryLoad} />;
  }
  if ((quizId && !quiz.data) || !courses.data || !user) {
    return <p role="status">{isAr ? 'جاري تحميل المحرر…' : 'Loading builder…'}</p>;
  }
  return <BuilderForm key={quizId ?? 'new'} quiz={quiz.data} initialCourseId={initialCourseId} courses={courses.data} userId={user._id} isAdmin={user.role === 'admin'} workspace={workspace} />;
}

function BuilderForm({ quiz, userId, isAdmin, initialCourseId, courses, workspace }: {
  quiz?: QuizItem; userId: string; isAdmin: boolean; initialCourseId: string;
  courses: Awaited<ReturnType<typeof getQuizCourseOptions>>;
  workspace?: BuilderWorkspace;
}) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const label = (en: string, ar: string) => isAr ? ar : en;
  const router = useRouter();
  const client = useQueryClient();
  const returnPath = `/${locale}/admin/quizzes`;
  const Heading = workspace ? 'h2' : 'h1';
  const openDraft = workspace?.onOpenDraft ?? ((id: string) => router.replace(`${returnPath}/${id}/edit`));
  const goBack = () => router.push(returnPath);
  const onDirtyChange = workspace?.onDirtyChange;
  const contentState = quizContentState(quiz);
  const locked = contentState !== 'draft';
  const [draft, setDraft] = useState(() => makeDraft(initialCourseId, quiz));
  const storageKey = `quiz-builder-v2:${userId}:${quiz?._id ?? 'new'}`;
  const [recovery, setRecovery] = useState(() => locked ? undefined :
    readRecovery(storageKey) ?? (!quiz ? readLegacyDraft(userId, initialCourseId) : undefined));
  const recoveryQuizId = recovery?.quizId;
  const [draftKey, setDraftKey] = useState(() => quiz?.draftKey ?? recovery?.key ?? crypto.randomUUID());
  const [server, setServer] = useState(quiz);
  const [observedQuiz, setObservedQuiz] = useState(quiz);
  const [dirty, setDirty] = useState(false);
  const [step, setStep] = useState(locked ? 3 : 0);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const summaryId = useId();
  const [source, setSource] = useState<'manual' | 'excel' | 'bank'>('manual');
  const [bankSelection, setBankSelection] = useState<Record<string, BankQuestion>>({});
  const [previousDrawCounts, setPreviousDrawCounts] = useState<Partial<Record<QuizQuestion['type'], number>>>({});
  const [selectedId, setSelectedId] = useState('');
  const [removed, setRemoved] = useState<{ question: QuizQuestion; index: number }>();
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState<'unsaved' | 'saving' | 'saved' | 'error'>(quiz ? 'saved' : 'unsaved');
  const [error, setError] = useState('');
  const [releaseConflict, setReleaseConflict] = useState<ReleaseConflict>();
  const [useLatest, setUseLatest] = useState<Partial<Record<ReleaseField, boolean>>>({});
  const [publishOpen, setPublishOpen] = useState(false);
  const [questionPreview, setQuestionPreview] = useState(false);
  const [focusTarget, setFocusTarget] = useState<{ id: string }>();
  const [leave, setLeave] = useState(false);
  const [courseChange, setCourseChange] = useState('');
  const inFlight = useRef(false);
  const hasBankSelection = Object.keys(bankSelection).length > 0;
  const pendingChanges = dirty || hasBankSelection;
  const becameLocked = dirty && locked && quizContentState(server) === 'draft';
  if (quiz !== observedQuiz) {
    setObservedQuiz(quiz);
    if (quiz && status !== 'saving' && (quiz.revision ?? 0) >= (server?.revision ?? 0)
        && (quiz.revision !== server?.revision || quiz.isPublished !== server?.isPublished || contentState !== quizContentState(server))) {
      const latest = makeDraft(initialCourseId, quiz);
      if (!dirty) {
        setDraft(latest);
        setServer(quiz);
        setStatus('saved');
        setError('');
        if (contentState !== quizContentState(server)) {
          setStep(locked ? 3 : 0);
          setRecovery(locked ? undefined : readRecovery(storageKey));
        }
      } else if (server && quizContentState(server) !== 'draft' && !locked) {
        const baseline = releaseSettings(makeDraft(initialCourseId, server));
        const release = releaseSettings(draft);
        const pending = RELEASE_FIELDS.filter((field) => release[field] !== baseline[field] && release[field] !== latest[field]);
        const overlaps = pending.filter((field) => baseline[field] !== latest[field]);
        const changes = releasePatch(release, pending);
        if (overlaps.length) {
          setUseLatest({});
          setReleaseConflict({ latest: quiz, fields: overlaps, changes });
        } else {
          setServer(quiz);
          setDraft({ ...latest, ...changes });
          setStep(0);
          setDirty(Boolean(pending.length));
          setStatus(pending.length ? 'unsaved' : 'saved');
        }
      }
    }
  }
  useEffect(() => { onDirtyChange?.(pendingChanges); }, [pendingChanges, onDirtyChange]);
  useEffect(() => {
    if (!focusTarget) return;
    const target = document.getElementById(focusTarget.id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center' });
  }, [focusTarget]);

  useEffect(() => {
    if (!pendingChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pendingChanges]);
  useEffect(() => {
    if (!dirty || locked || recovery) return;
    try { localStorage.setItem(storageKey, JSON.stringify({ draft, key: draftKey, revision: server?.revision, quizId: server?._id })); }
    catch { /* The server draft can still be saved. */ }
  }, [dirty, draft, draftKey, locked, recovery, server?._id, server?.revision, storageKey]);

  function change(values: Partial<BuilderDraft>) {
    setDraft((previous) => ({ ...previous, ...values }));
    setDirty(true);
    setStatus('unsaved');
    setError('');
  }

  function applyQuestionMarks(type: QuizQuestion['type'], drawCount: number) {
    const points = draft.questionMarkDefaults[type];
    const needsNewDraw = drawCount > MAX_DELIVERED_QUESTIONS;
    if (needsNewDraw) setPreviousDrawCounts((counts) => ({ ...counts, [type]: drawCount }));
    change({
      questions: draft.questions.map((item) => item.type === type ? { ...item, points } : item),
      deliveryQuotas: withDrawCount(draft.deliveryQuotas, type, points, needsNewDraw ? 0 : drawCount),
    });
  }

  const steps = [
    { title: label('Basics', 'البيانات الأساسية'), icon: ClipboardList },
    { title: label('Questions', 'الأسئلة'), icon: Database },
    { title: label('Settings', 'الإعدادات'), icon: SlidersHorizontal },
    { title: label('Preview & publish', 'المعاينة والنشر'), icon: Eye },
  ];
  const question = draft.questions.find((item) => item.id === selectedId) ?? draft.questions[0];
  const questionIndex = draft.questions.findIndex((item) => item.id === question?.id);
  const course = courses.find((item) => item._id === draft.courseId);
  const startsAt = cairoDateTimeToIso(draft.startsAt) || null;
  const endsAt = cairoDateTimeToIso(draft.endsAt) || null;
  const formatCount = new Intl.NumberFormat(isAr ? 'ar-EG' : 'en');
  const sections = TYPES.map((type) => {
    const questions = draft.questions.filter((item) => item.type === type);
    const quotas = draft.deliveryQuotas.filter((quota) => quota.type === type && quota.count > 0).sort((a, b) => b.points - a.points);
    const count = quotas.reduce((sum, quota) => sum + quota.count, 0);
    const firstMark = questions[0]?.points;
    const uniformMark = firstMark !== undefined && isQuizQuestionMark(firstMark) &&
      questions.every((item) => item.points === firstMark) ? firstMark : undefined;
    const invalidQuota = quotas.some((quota) => quota.count > questions.filter((item) => item.points === quota.points).length);
    return {
      type, questions, quotas, count, uniformMark, invalidQuota,
      name: type === 'mcq' ? label('Multiple choice', 'اختيار من متعدد') : label('True or false', 'صح أم خطأ'),
      inputId: `builder-draw-${type}`,
    };
  });
  const delivered = draft.randomizeQuestions
    ? sections.flatMap(({ questions, quotas }) => quotas.flatMap(({ points, count }) =>
      questions.filter((item) => item.points === points).slice(0, count)))
    : draft.questions;
  const counts = sections.map(({ questions, count }) => draft.randomizeQuestions ? count : questions.length);
  const totalCount = counts[0] + counts[1];
  const marks = draft.randomizeQuestions
    ? draft.deliveryQuotas.reduce((sum, quota) => sum + quota.count * quota.points, 0)
    : draft.questions.reduce((sum, item) => sum + item.points, 0);
  const issueMessages = {
    'question-text': label('Enter the question text.', 'اكتب نص السؤال.'),
    'question-options': label('Enter distinct answers for each option.', 'اكتب إجابات مختلفة للاختيارات.'),
    'question-correct': label('Select the correct answer.', 'حدد الإجابة الصحيحة.'),
    'question-points': label(QUIZ_MARKS_ERROR, QUIZ_MARKS_ERROR_AR),
  };
  const questionCounts = { mcq: 0, true_false: 0 };
  const invalidDefaultMark = TYPES.find((type) => !isQuizQuestionMark(draft.questionMarkDefaults[type]));
  const defaultMarkIssue = invalidDefaultMark ? {
    step: 2, target: `builder-mark-default-${invalidDefaultMark}`, message: issueMessages['question-points'],
  } : undefined;
  const warnings: BuilderIssue[] = [
    ...(!draft.courseId ? [{ step: 0, target: 'builder-course', message: label('Choose a course.', 'اختر المقرر.') }] : []),
    ...(!draft.title.trim() ? [{ step: 0, target: 'builder-title', message: label('Enter the quiz title.', 'اكتب عنوان الاختبار.') }] : []),
    ...draft.questions.flatMap((item) => {
      const number = `${item.type === 'mcq' ? '1' : '2'}.${++questionCounts[item.type]}`;
      const issue = questionIssue(item);
      return issue ? [{ step: 1, questionId: item.id, target: `${issue.field}-${item.id}${issue.field === 'question-options' ? `-${issue.index}` : ''}`,
        message: `${label('Question', 'السؤال')} ${number} · ${issueMessages[issue.field]}` }] : [];
    }),
    ...(defaultMarkIssue ? [defaultMarkIssue] : []),
    ...(totalCount < 1 || totalCount > MAX_DELIVERED_QUESTIONS ? [{ step: 2, target: 'builder-delivery', message: label('Deliver 1–50 questions from one or both types.', 'حدّد من سؤال واحد إلى ٥٠ سؤالًا من نوع واحد أو النوعين.') }] : []),
    ...(draft.randomizeQuestions ? sections.flatMap(({ type, questions, count, invalidQuota, inputId, name, uniformMark }) => {
      if (count > 0 && questions.length > 0 && uniformMark === undefined) return [{
        step: 2, target: `builder-mark-default-${type}`,
        message: `${name} · ${label('Apply one mark to this type before publishing.', 'طبّق درجة موحّدة للنوع ده قبل النشر.')}`,
      }];
      return invalidQuota ? [{
        step: 2, target: uniformMark === undefined ? `${inputId}-exclude` : inputId,
        message: `${name} · ${label('Check the draw count or apply marks again.', 'راجع عدد السحب أو طبّق الدرجة من جديد.')}`,
      }] : [];
    }) : []),
    ...((draft.resultsReleaseMode === 'after_close' || draft.reviewReleaseMode === 'after_close') && !endsAt
      ? [{ step: 2, target: 'builder-close', message: label('Set a closing time for automatic release.', 'حدّد وقت الإغلاق للنشر التلقائي.') }] : []),
    ...(!draft.durationMinutes || draft.durationMinutes > 180 || (startsAt && endsAt && Date.parse(endsAt) - Date.parse(startsAt) < draft.durationMinutes * 60000)
      ? [{ step: 2, target: 'builder-duration', message: label('The availability window must fit the quiz duration.', 'نافذة الإتاحة لازم تكفي مدة الاختبار.') }] : []),
  ];

  function goToIssue(issue: BuilderIssue) {
    setStep(issue.step);
    if (issue.questionId) {
      setSource('manual');
      setSelectedId(issue.questionId);
    }
    setFocusTarget({ id: issue.target });
  }

  function append(questions: QuizQuestion[], replace = false) {
    const base = replace ? [] : draft.questions;
    const knownIds = new Set(base.flatMap((item) => [item.id, ...(item.bankQuestionId ? [item.bankQuestionId] : [])]));
    const compareContent = source !== 'manual';
    const knownContent = new Set(compareContent ? base.map(questionKey) : []);
    const newQuestions = questions.filter((item) => {
      const identity = item.bankQuestionId ?? item.id;
      if (knownIds.has(identity)) return false;
      if (compareContent) {
        const key = questionKey(item);
        if (knownContent.has(key)) return false;
        knownContent.add(key);
      }
      knownIds.add(identity);
      return true;
    });
    if (base.length + newQuestions.length > 500) {
      setError(label('A quiz can contain up to 500 questions. Reduce the selection and try again.', 'الحد الأقصى للكويز ٥٠٠ سؤال. قلّل التحديد وحاول تاني.'));
      return false;
    }
    change({ questions: [...base, ...newQuestions] });
    setSelectedId(newQuestions[0]?.id ?? base[0]?.id ?? '');
    setSource('manual');
    return true;
  }

  function moveQuestion(direction: number) {
    if (!question) return;
    const section = draft.questions.filter((item) => item.type === question.type);
    const sibling = section[section.findIndex((item) => item.id === question.id) + direction];
    if (!sibling) return;
    const destination = draft.questions.indexOf(sibling);
    const questions = [...draft.questions];
    [questions[questionIndex], questions[destination]] = [questions[destination], questions[questionIndex]];
    change({ questions });
  }

  async function save(publishRequestedAt?: number) {
    const publish = publishRequestedAt !== undefined;
    if (inFlight.current || uploading || releaseConflict || becameLocked) return;
    if (!draft.courseId) {
      setError(label('Choose a course before saving.', 'اختر المقرر قبل الحفظ.'));
      setStep(0);
      return;
    }
    if (!locked && defaultMarkIssue) {
      setError(defaultMarkIssue.message);
      goToIssue(defaultMarkIssue);
      return;
    }
    const invalidMarks = !locked && draft.questions.find((item) => !isQuizQuestionMark(item.points));
    if (invalidMarks) {
      setError(issueMessages['question-points']);
      goToIssue({ step: 1, target: `question-points-${invalidMarks.id}`, message: issueMessages['question-points'], questionId: invalidMarks.id });
      return;
    }
    if(publish&&(!draft.academicYear||!draft.semester)){
      setStep(3);setError(label('Choose the year and semester for the quiz recipients.','اختر السنة والفصل الدراسي لطلاب الاختبار.'));return;
    }
    if (publish && warnings.length) {
      setError(warnings[0].message);
      goToIssue(warnings[0]);
      return;
    }
    if (publishRequestedAt !== undefined && !startsAt && endsAt && Date.parse(endsAt) - publishRequestedAt < draft.durationMinutes * 60000) {
      setError(label('The remaining time before closing is shorter than the quiz duration.', 'الوقت المتبقي قبل الإغلاق أقصر من مدة الاختبار.'));
      setStep(2);
      return;
    }
    inFlight.current = true;
    setStatus('saving');
    setError('');
    const release = releaseSettings(draft);
    const payload: QuizDraftPayload = locked ? release : {
      ...draft, ...release, notificationLanguage:isAr?'ar':'en', startsAt, endsAt, durationMinutes: draft.durationMinutes || 15,
    };
    try {
      let saved = server;
      let savedChanges = false;
      if (!saved) {
        saved = await saveBuilderDraft({ ...payload, draftKey, presentationVersion: 2, isPublished: false });
        setServer(saved);
        if (saved.revision !== 0) {
          throw new Error(label('This draft already exists. Open its saved version before editing.', 'المسودة موجودة بالفعل. افتح النسخة المحفوظة قبل التعديل.'));
        }
      } else if (locked) {
        const baseline = releaseSettings(makeDraft(initialCourseId, saved));
        const changed = RELEASE_FIELDS.filter((field) => release[field] !== baseline[field]);
        if (changed.length) {
          const id = saved._id;
          try {
            saved = await saveBuilderDraft({ ...releasePatch(release, changed), revision: saved.revision }, id);
          } catch (cause) {
            if (getApiErrorDetails(cause).code !== 'QUIZ_REVISION_CONFLICT') throw cause;
            const latest = await getQuiz(id);
            const current = releaseSettings(makeDraft(initialCourseId, latest));
            const pending = changed.filter((field) => current[field] !== release[field]);
            const overlaps = pending.filter((field) => current[field] !== baseline[field]);
            if (overlaps.length) {
              setUseLatest({});
              setReleaseConflict({ latest, fields: overlaps, changes: releasePatch(release, pending) });
              setStatus('error');
              return;
            }
            saved = pending.length ? await saveBuilderDraft({ ...releasePatch(release, pending), revision: latest.revision }, id) : latest;
          }
          savedChanges = true;
        }
      } else {
        saved = await saveBuilderDraft({ ...payload, revision: saved.revision }, saved._id);
        savedChanges = dirty;
      }
      setServer(saved);
      if (publish) saved = await saveBuilderDraft({ revision: saved.revision, isPublished: true }, saved._id);
      setServer(saved);
      setDraft(makeDraft(initialCourseId, saved));
      setDirty(false);
      setStatus('saved');
      try {
        localStorage.removeItem(storageKey);
        if (!quiz) localStorage.removeItem(`portal_quiz_creator_draft_${userId}`);
      } catch { /* Server save already succeeded. */ }
      client.setQueryData(['quiz-builder', userId, saved._id], saved);
      void client.invalidateQueries({ queryKey: ['admin-quizzes'] });
      if (savedChanges) toast.success(label('Changes saved', 'تم حفظ التعديلات الجديدة'));
      if (publish) {
        if (workspace) workspace.onPublish();
        else router.push(returnPath);
      } else if (!quiz) openDraft(saved._id);
    } catch (cause) {
      const detail = getApiErrorDetails(cause);
      if (server && (detail.code === 'QUIZ_CONTENT_PUBLISHED' || detail.code === 'QUIZ_HAS_ATTEMPT_HISTORY')) {
        const updated = await getQuiz(server._id).catch(() => undefined);
        if (updated) client.setQueryData(['quiz-builder', userId, updated._id], updated);
      }
      setError(detail.code === 'QUIZ_HAS_ATTEMPT_HISTORY'
        ? label('A student has started an attempt. The quiz content is locked.', 'طالب بدأ محاولة، ومحتوى الكويز بقى مقفول.')
        : detail.code === 'QUIZ_CONTENT_PUBLISHED'
          ? label('The quiz is published. Return it to draft to edit its content.', 'الكويز منشور. رجّعه لمسودة عشان تعدّل المحتوى.')
        : detail.code === 'QUIZ_AVAILABILITY_LOCKED'
        ? label('Availability is locked while students can take the quiz.', 'إتاحة الاختبار مقفولة طول فترة دخول الطلاب.')
        : detail.code === 'QUIZ_REVISION_CONFLICT'
          ? label('The quiz changed elsewhere. Your edits are still here. Try saving again.', 'الكويز اتعدّل من مكان تاني. تغييراتك لسه موجودة. جرّب الحفظ تاني.')
          : detail.message);
      setStatus('error');
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <section dir={isAr ? 'rtl' : 'ltr'} className={`quiz-publish-screen mx-auto max-w-7xl space-y-5 ${summaryOpen
      ? 'pb-[calc(5rem_+_min(18rem,45dvh)_+_env(safe-area-inset-bottom))]'
      : 'pb-[calc(5rem_+_env(safe-area-inset-bottom))]'}`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          {!workspace && <Button variant="outline" className="mb-2" disabled={status === 'saving' || uploading} onClick={() => pendingChanges ? setLeave(true) : goBack()}><ListChecks aria-hidden="true" />{label('Back to quiz list', 'الرجوع لجدول الكويزات')}</Button>}
          <Heading className="text-2xl font-semibold tracking-tight">{label('Quiz Builder', 'تحرير كويز')}</Heading>
          {draft.title && <p className="mt-1 text-sm text-muted-foreground">{draft.title}</p>}
        </div>
        <p role="status" className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground">
          {locked ? (quiz?.isPublished ? label('Published assessment', 'اختبار منشور') : label('Unpublished · Content locked', 'غير منشور · المحتوى مقفول')) : status === 'saving' ? label('Saving…', 'جاري الحفظ…') :
            status === 'saved' ? label('Draft saved', 'تم حفظ المسودة') : status === 'error' ? label('Save failed', 'تعذّر الحفظ') : label('Unsaved draft', 'مسودة غير محفوظة')}
        </p>
      </header>
      {recovery && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 p-3 text-sm">
        <p className="flex-1">{recovery.revision === quiz?.revision
          ? label('An unsaved local draft is available.', 'فيه مسودة محلية غير محفوظة.')
          : label('A local copy and a newer server revision are available. The saved version is open.', 'فيه نسخة محلية ونسخة أحدث على الخادم. النسخة المحفوظة هي المفتوحة.')}</p>
        {recovery.revision === quiz?.revision && <Button size="sm" variant="outline" onClick={() => {
          setDraft(recovery.draft); setDraftKey(recovery.key); setDirty(true); setStatus('unsaved'); setRecovery(undefined);
        }}><RotateCcw className="size-4" aria-hidden="true" />{label('Recover draft', 'استرجاع المسودة')}</Button>}
        {recoveryQuizId && !quiz && <Button size="sm" variant="outline" onClick={() => {
          try { localStorage.setItem(`quiz-builder-v2:${userId}:${recoveryQuizId}`, JSON.stringify(recovery)); } catch { /* Open the server copy. */ }
          openDraft(recoveryQuizId);
        }}><FolderOpen className="size-4" aria-hidden="true" />{label('Open saved draft', 'فتح المسودة المحفوظة')}</Button>}
        <Button size="sm" variant="ghost" className={QUIZ_DISMISS_CLASS} onClick={() => {
          try {
            localStorage.removeItem(recovery.sourceStorageKey ?? storageKey);
            setRecovery(undefined);
          } catch {
            setError(label('Could not discard the local copy. Try again.', 'تعذّر تجاهل النسخة المحلية. جرّب تاني.'));
          }
        }}><X className="size-4" aria-hidden="true" />{label('Discard local copy', 'تجاهل النسخة المحلية')}</Button>
      </div>}
      <nav aria-label={label('Builder steps', 'خطوات إعداد الاختبار')} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {steps.map(({ title, icon: Icon }, index) => (
          <Button key={title} variant={step === index ? 'default' : 'outline'} aria-current={step === index ? 'step' : undefined}
            className="h-auto min-h-11 justify-start whitespace-normal text-start" disabled={(locked && index < 2) || uploading || status === 'saving'}
            onClick={() => setStep(index)}><Icon className="size-4 shrink-0" aria-hidden />{title}</Button>
        ))}
      </nav>
      {locked && <p className="rounded-xl border border-border bg-muted/35 p-3 text-sm text-muted-foreground">
        {contentState === 'history_locked'
          ? label('A student has started an attempt or submitted answers. The quiz content and schedule are locked.', 'فيه طالب بدأ محاولة أو سلّم إجاباته. محتوى الكويز ومواعيده مقفولين.')
          : label('Return this quiz to draft from the quiz list to edit its content and schedule.', 'رجّع الكويز لمسودة من جدول الكويزات عشان تعدّل المحتوى والمواعيد.')}
      </p>}
      {becameLocked && <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
        {label('Your draft edits are still available in this editor. The quiz was locked in another session.', 'تعديلات مسودتك لسه في المحرر. الكويز اتقفل من جلسة تانية.')}
      </p>}
      {error && <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {releaseConflict && <section className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4" aria-labelledby="release-conflict-title">
        <h3 id="release-conflict-title" className="font-semibold">{label('Release settings changed in another session', 'إعدادات الإعلان اتغيّرت من جلسة تانية')}</h3>
        {releaseConflict.fields.map((field) => {
          const titles = {
            emailOnStart:label('Email at quiz start','البريد عند بداية الاختبار'),
            resultsReleaseMode: label('Grade release mode', 'طريقة إعلان الدرجات'), reviewReleaseMode: label('Answer review mode', 'طريقة إتاحة مراجعة الإجابات'),
            publishResults: label('Release grades', 'إعلان الدرجات'), allowReview: label('Allow answer review', 'إتاحة مراجعة الإجابات'),
          };
          const current = makeDraft(initialCourseId, releaseConflict.latest)[field];
          const format = (value: string | boolean | undefined) => {
            if (typeof value === 'boolean') return value ? label('Enabled', 'مفعّل') : label('Disabled', 'متوقف');
            return value === 'after_close' ? label('After closing', 'بعد الإغلاق') : value === 'manual' ? label('Manual', 'يدوي') : value;
          };
          return <label key={field} className="grid max-w-md gap-1 text-sm">{titles[field]}
            <select className="rounded-lg border border-border bg-background p-2" value={useLatest[field] ? 'latest' : 'mine'} onChange={(event) => setUseLatest((previous) => ({ ...previous, [field]: event.target.value === 'latest' }))}>
              <option value="mine">{label('My edit', 'تعديلي')} · {format(releaseConflict.changes[field])}</option>
              <option value="latest">{label('Current server setting', 'الإعداد الموجود على الخادم')} · {format(current)}</option>
            </select>
          </label>;
        })}
        <Button variant="outline" onClick={() => {
          const baseline = makeDraft(initialCourseId, releaseConflict.latest);
          const changes = Object.fromEntries(Object.entries(releaseConflict.changes).filter(([field]) => !useLatest[field as ReleaseField]));
          setServer(releaseConflict.latest);
          setDraft({ ...baseline, ...changes });
          setReleaseConflict(undefined);
          setDirty(Object.keys(changes).length > 0);
        }}>{label('Apply choices', 'تطبيق الاختيارات')}</Button>
      </section>}
      <fieldset disabled={status === 'saving' || Boolean(releaseConflict)} className="min-w-0 [&_[aria-invalid=true]]:border-destructive">
        <div className="grid">
          <section className="min-w-0 space-y-5 rounded-2xl border border-border bg-card p-4 sm:p-6">
            {step === 0 && <div className="space-y-4">
              <label className="block space-y-1.5 text-sm font-medium">
                <span id="quiz-builder-course">{label('Course', 'المقرر')}</span>
                <Select value={draft.courseId} disabled={Boolean(server)} onValueChange={(courseId) => {
                  if (draft.questions.length || hasBankSelection) setCourseChange(courseId);
                  else change({ courseId });
                }}>
                  <SelectTrigger id="builder-course" aria-invalid={Boolean(focusTarget) && !draft.courseId} aria-labelledby="quiz-builder-course"><SelectValue placeholder={label('Choose a course', 'اختر مقررًا')} /></SelectTrigger>
                  <SelectContent dir={isAr ? 'rtl' : 'ltr'}>{courses.map((item) => <SelectItem key={item._id} value={item._id}>{item.code} · {isAr ? item.nameAr || item.name : item.name}</SelectItem>)}</SelectContent>
                </Select>
              </label>
              <label className="block space-y-1.5 text-sm font-medium"><span>{label('Quiz title', 'عنوان الاختبار')}</span><Input id="builder-title" aria-invalid={Boolean(focusTarget) && !draft.title.trim()} value={draft.title} maxLength={250} onChange={(event) => change({ title: event.target.value })} /></label>
              <label className="block space-y-1.5 text-sm font-medium"><span>{label('Description (optional)', 'الوصف (اختياري)')}</span><Textarea value={draft.description} onChange={(event) => change({ description: event.target.value })} /></label>
            </div>}
            {step === 1 && (!draft.courseId ? <Button variant="outline" onClick={() => setStep(0)}>{label('Choose a course first', 'اختر المقرر أولًا')}</Button> : <>
              <div className="flex flex-wrap gap-2">
                {([
                  ['manual', label('Manual entry', 'إدخال يدوي'), Plus],
                  ['excel', label('Excel / CSV', 'Excel / CSV'), FileSpreadsheet],
                  ['bank', label('Question bank', 'بنك الأسئلة'), Database],
                ] as const).map(([mode, text, Icon]) => <Button key={mode} aria-pressed={source === mode} disabled={uploading}
                  variant={source === mode ? 'default' : 'outline'} onClick={() => setSource(mode)}>
                  <Icon className="size-4" aria-hidden />{text}
                </Button>)}
              </div>
              {source === 'excel' && <ExcelImportPreview courseId={draft.courseId} isAr={isAr} onApply={append} onUploading={setUploading} />}
              {source === 'bank' && <QuestionBankPicker key={draft.courseId} courseId={draft.courseId} isAdmin={isAdmin} isAr={isAr} onAdd={append} onUploading={setUploading}
                selected={bankSelection} setSelected={setBankSelection} capacity={500 - draft.questions.length} excludeIds={draft.questions.flatMap(({ bankQuestionId }) => bankQuestionId ? [bankQuestionId] : [])} />}
              {source === 'manual' && <div className="grid gap-4 xl:grid-cols-[minmax(11rem,0.65fr)_minmax(0,1fr)]">
                <div className="space-y-3 rounded-xl border border-border p-3">
                  {TYPES.map((type, index) => (
                    <section key={type} className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold">{type === 'mcq' ? label('Multiple choice', 'اختيار من متعدد') : label('True or false', 'صح أم خطأ')}</h2>
                        <Button type="button" size="icon" variant="outline"
                          className="size-11 shrink-0 border-primary/40 bg-primary/10 text-primary hover:border-primary/60 hover:bg-primary/20 hover:text-primary [&_svg]:size-5"
                          title={type === 'mcq' ? label('Add multiple-choice question', 'إضافة سؤال اختيار من متعدد') : label('Add true or false question', 'إضافة سؤال صح أو خطأ')}
                          aria-label={type === 'mcq' ? label('Add MCQ', 'إضافة اختيار من متعدد') : label('Add true or false', 'إضافة صح أو خطأ')}
                          disabled={uploading || draft.questions.length >= 500}
                          onClick={() => {
                            const points = draft.questionMarkDefaults[type];
                            append([emptyQuestion(type, crypto.randomUUID(), isAr, isQuizQuestionMark(points) ? points : DEFAULT_QUESTION_MARKS[type])]);
                          }}>
                          {type === 'mcq' ? <ListPlus className="size-5" aria-hidden="true" /> : (
                            <span className="relative me-0.5" aria-hidden="true">
                              <ListChecks className="size-5" />
                              <Plus className="absolute -end-1 -bottom-0.5 size-3! rounded-sm bg-card" />
                            </span>
                          )}
                        </Button>
                      </div>
                      <div className="max-h-64 space-y-1 overflow-y-auto">
                        {draft.questions.filter((item) => item.type === type).map((item, i) => (
                          <Button key={item.id} variant={item.id === question?.id ? 'secondary' : 'ghost'} disabled={uploading}
                            className="w-full justify-start text-start" aria-pressed={item.id === question?.id} onClick={() => setSelectedId(item.id)}>
                            <bdi>{index + 1}.{i + 1}</bdi>
                            <span className="min-w-0 flex-1 truncate">{item.text || label('Untitled question', 'سؤال بدون عنوان')}</span>
                            <span>{item.points}</span>
                            {invalidQuestion(item)
                              ? <TriangleAlert className="size-4 text-destructive" aria-label={label('Incomplete', 'غير مكتمل')} />
                              : <Check className="size-4 text-emerald-600 dark:text-emerald-400" aria-label={label('Complete', 'مكتمل')} />}
                          </Button>
                        ))}
                      </div>
                    </section>
                  ))}
                  {removed && <Button variant="outline" onClick={() => {
                    const questions = [...draft.questions];
                    questions.splice(removed.index, 0, removed.question);
                    change({ questions }); setSelectedId(removed.question.id); setRemoved(undefined);
                  }}><Undo2 className="size-4" aria-hidden />{label('Undo removal', 'تراجع عن الحذف')}</Button>}
                </div>
                {question ? <div className="min-w-0 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={uploading} onClick={() => setQuestionPreview(true)}>
                      <Eye className="size-4" aria-hidden="true" />{label('Preview question', 'معاينة السؤال')}
                    </Button>
                    <Button size="icon" variant="outline" disabled={uploading} title={label('Move up', 'تحريك لأعلى')} aria-label={label('Move up', 'تحريك لأعلى')} onClick={() => moveQuestion(-1)}><ArrowUp className="size-4" aria-hidden /></Button>
                    <Button size="icon" variant="outline" disabled={uploading} title={label('Move down', 'تحريك لأسفل')} aria-label={label('Move down', 'تحريك لأسفل')} onClick={() => moveQuestion(1)}><ArrowDown className="size-4" aria-hidden /></Button>
                    <Button size="icon" variant="outline" disabled={uploading || draft.questions.length >= 500} title={label('Duplicate', 'نسخ سؤال')} aria-label={label('Duplicate', 'نسخ سؤال')} onClick={() => append([{ ...question, id: crypto.randomUUID(), bankQuestionId: undefined, text: `${question.text} ${label('(copy)', '(نسخة)')}`.trim() }])}><Copy className="size-4" aria-hidden /></Button>
                    <Button size="sm" variant="ghost" disabled={uploading} onClick={() => {
                      setRemoved({ index: questionIndex, question });
                      change({ questions: draft.questions.filter((item) => item.id !== question.id) });
                    }}><Trash2 className="size-4" aria-hidden />{label('Remove from quiz', 'إزالة من الكويز')}</Button>
                  </div>
                  <QuestionEditor key={question.id} question={question} courseId={draft.courseId} isAr={isAr} showErrors={Boolean(focusTarget)}
                    onUploading={setUploading} onChange={(next) => change({ questions: draft.questions.map((item) => item.id === next.id ? next : item) })} />
                </div> : <p className="text-sm text-muted-foreground">{label('Add a question to start editing.', 'أضف سؤالًا لبدء التعديل.')}</p>}
              </div>}
            </>)}
            {step === 2 && <div className="space-y-5">
              {!locked && <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="space-y-1.5 text-sm font-medium"><span>{label('Duration (minutes)', 'المدة بالدقائق')}</span><Input id="builder-duration" aria-invalid={Boolean(focusTarget) && warnings.some((issue) => issue.target === 'builder-duration')} type="number" min={1} max={180} value={draft.durationMinutes || ''} onChange={(event) => change({ durationMinutes: Number(event.target.value) })} /></label>
                  <div className="space-y-1.5 text-sm font-medium"><label htmlFor="builder-start">{label('Start (Cairo time)', 'الفتح بتوقيت القاهرة')}</label><DateTimePicker id="builder-start" locale={locale} timeZone="Africa/Cairo" value={draft.startsAt} onChange={(value) => change({ startsAt: value })} /></div>
                  <div className="space-y-1.5 text-sm font-medium"><label htmlFor="builder-close">{label('Close (Cairo time)', 'القفل بتوقيت القاهرة')}</label><DateTimePicker id="builder-close" locale={locale} timeZone="Africa/Cairo" value={draft.endsAt} onChange={(value) => change({ endsAt: value })} /></div>
                </div>
                <QuizResumeSetting isAr={isAr} allowResume={draft.allowResume} onChange={(allowResume) => change({ allowResume })} />
                <fieldset className="rounded-xl border border-border p-4">
                  <legend className="px-1 text-sm font-semibold">{label('Question marks', 'درجات الأسئلة')}</legend>
                  <div className="grid gap-3 md:grid-cols-2">
                    {sections.map(({ type, questions, quotas, count }) => (
                      <QuestionMarkSettings key={type} type={type} locale={locale}
                        points={draft.questionMarkDefaults[type]} questionCount={questions.length}
                        canApply={questions.length > 0 && (questions.some((item) => item.points !== draft.questionMarkDefaults[type])
                          || quotas.some((quota) => quota.points !== draft.questionMarkDefaults[type]))}
                        onChange={(points) => change({ questionMarkDefaults: { ...draft.questionMarkDefaults, [type]: points } })}
                        onApply={() => applyQuestionMarks(type, count)} />
                    ))}
                  </div>
                </fieldset>
                <fieldset className="space-y-3 rounded-xl border border-border p-4">
                  <legend className="px-1 text-sm font-semibold">{label('Question delivery', 'توزيع الأسئلة')}</legend>
                  <div className="flex flex-wrap gap-2">
                    <Button id="builder-delivery" aria-pressed={!draft.randomizeQuestions} variant={!draft.randomizeQuestions ? 'default' : 'outline'} onClick={() => change({ randomizeQuestions: false })}>
                      <ListOrdered aria-hidden="true" />{label('Fixed', 'ثابت')}
                    </Button>
                    <Button aria-pressed={draft.randomizeQuestions} variant={draft.randomizeQuestions ? 'default' : 'outline'} onClick={() => change({ randomizeQuestions: true })}>
                      <Shuffle aria-hidden="true" />{label('Random per student', 'عشوائي لكل طالب')}
                    </Button>
                  </div>
                  {draft.randomizeQuestions && <>
                    <p className="text-sm text-muted-foreground">
                      {label('Choose how many questions each student gets. Leave the count at 0 to skip a type.',
                        'حدّد كام سؤال يظهر لكل طالب. سيب العدد ٠ للنوع اللي مش عايز تسحب منه.')}
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {sections.map(({ type, questions, count, uniformMark, invalidQuota, name, inputId }) => {
                        const previousCount = previousDrawCounts[type];
                        const Icon = type === 'mcq' ? ListChecks : ListTodo;
                        const message = count > questions.length
                          ? label('The requested count exceeds availability.', 'العدد المطلوب أكبر من المتاح.')
                          : invalidQuota ? label('Apply the mark again or set the draw count again.', 'طبّق الدرجة أو حدّد عدد السحب من جديد.') : undefined;
                        return <div key={type} className="space-y-2 rounded-xl border border-border bg-background/40 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <label htmlFor={inputId} className="min-w-0 text-sm font-medium">
                              <span className="flex items-center gap-2"><Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />{name}</span>
                              <span id={`${inputId}-available`} className="mt-1 block text-xs font-normal text-muted-foreground">
                                {label(`${formatCount.format(questions.length)} available`, `المتاح ${formatCount.format(questions.length)}`)}
                              </span>
                            </label>
                            <Input id={inputId} type="number" min={0} max={Math.min(questions.length, MAX_DELIVERED_QUESTIONS)}
                              step={1} inputMode="numeric" dir="ltr" className="w-20 shrink-0" value={count || ''}
                              placeholder="0" disabled={uniformMark === undefined} aria-invalid={invalidQuota || count > MAX_DELIVERED_QUESTIONS}
                              aria-describedby={`${inputId}-available ${inputId}-note`}
                              onChange={(event) => {
                                if (uniformMark === undefined) return;
                                const nextCount = Math.max(0, Math.min(MAX_DELIVERED_QUESTIONS, Math.trunc(Number(event.target.value))));
                                setPreviousDrawCounts((counts) => ({ ...counts, [type]: undefined }));
                                change({ deliveryQuotas: withDrawCount(draft.deliveryQuotas, type, uniformMark, nextCount) });
                              }} />
                          </div>
                          <div id={`${inputId}-note`} className="space-y-1 text-xs">
                            {message && <p className="text-destructive">{message}</p>}
                            {previousCount !== undefined && <p className="text-destructive">
                              {label(`Previous count: ${formatCount.format(previousCount)}. Set a new draw count up to 50.`, `عدد السحب السابق ${formatCount.format(previousCount)}. حدّد عددًا جديدًا بحد أقصى ٥٠.`)}
                            </p>}
                            {uniformMark === undefined && <p className="text-muted-foreground">
                              {questions.length
                                ? label('Use Apply mark for this type to change its draw count.', 'اضغط «تطبيق الدرجة» للنوع ده علشان تغيّر عدد السحب.')
                                : label('Add questions of this type first.', 'أضف أسئلة من النوع ده الأول.')}
                            </p>}
                            {count > 0 && uniformMark === undefined && <Button id={`${inputId}-exclude`} size="sm" variant="outline" onClick={() => {
                              setPreviousDrawCounts((counts) => ({ ...counts, [type]: undefined }));
                              change({ deliveryQuotas: draft.deliveryQuotas.filter((quota) => quota.type !== type) });
                            }}>
                              {label('Exclude this type', 'استبعاد النوع من السحب')}
                            </Button>}
                          </div>
                        </div>;
                      })}
                    </div>
                  </>}
                  {!draft.randomizeQuestions && <p className="text-sm text-muted-foreground">
                    {label('Every student gets all questions in this quiz.', 'كل طالب هيجاوب على كل الأسئلة اللي ضفتها للكويز.')}
                  </p>}
                </fieldset>
              </>}
              <QuizReleaseControls resultsReleaseMode={draft.resultsReleaseMode} reviewReleaseMode={draft.reviewReleaseMode}
                publishResults={draft.publishResults} allowReview={draft.allowReview} endsAt={endsAt ?? undefined}
                onResultsMode={(resultsReleaseMode) => change({ resultsReleaseMode })}
                onReviewMode={(reviewReleaseMode) => change({ reviewReleaseMode })}
                onAllowReview={(allowReview) => change({ allowReview })}
                onPublishResults={(publishResults) => change({ publishResults })} />
            </div>}
            {step === 3 && <div className="space-y-4">
              <QuizNoticeOptions value={{...draft,emailHandledAt:server?.emailHandledAt}} change={change} locked={locked}/>
              <div><h2 className="text-xl font-semibold">{draft.title || label('Untitled quiz', 'اختبار بدون عنوان')}</h2>
                <p className="text-sm text-muted-foreground">{course?.code ?? quiz?.courseCode} · {draft.durationMinutes} {label('minutes', 'دقيقة')}</p>
                {draft.description && <p className="mt-2 text-sm">{draft.description}</p>}
              </div>
              {!locked && warnings.length > 0 && <ul className="space-y-1 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
                {warnings.map((warning) => <li key={warning.target}><Button className="h-auto whitespace-normal p-1 text-start text-destructive" variant="link" onClick={() => goToIssue(warning)}><TriangleAlert className="size-4 shrink-0" aria-hidden="true" />{warning.message}</Button></li>)}
              </ul>}
              {draft.randomizeQuestions && <p className="text-sm text-muted-foreground">{label('Sample paper with the selected quotas.', 'نموذج معاينة حسب التوزيع المحدد.')}</p>}
              <QuizSections questions={delivered} version={2} isAr={isAr} renderQuestion={(item, _index, number) =>
                <AuthorQuizQuestionCard key={item.id} question={item} courseId={draft.courseId} number={number} isAr={isAr} />} />
            </div>}
          </section>
        </div>
      </fieldset>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        <Button variant="outline" disabled={uploading || recovery !== undefined || status === 'saving' || Boolean(releaseConflict) || becameLocked} onClick={() => void save()}>
          <Save className="size-4" aria-hidden />{locked ? label('Save release settings', 'حفظ إعدادات الإعلان') : label('Save draft', 'حفظ المسودة')}
        </Button>
        {step < 3 ? <Button disabled={uploading || status === 'saving'} onClick={() => setStep(step + 1)}>{label('Next step', 'الخطوة التالية')}</Button> : !locked && <>
          <Button disabled={uploading || Boolean(recovery) || status === 'saving'} onClick={() => {
            if (warnings[0]) goToIssue(warnings[0]);
            else setPublishOpen(true);
          }}>
            <Send className="size-4" aria-hidden />{label('Publish quiz', 'نشر الاختبار')}
          </Button>
        </>}
      </footer>
      <div className="fixed end-4 bottom-[calc(1rem_+_env(safe-area-inset-bottom))] z-30 flex max-w-[calc(100vw_-_2rem)] flex-col-reverse items-end gap-2">
        <Button type="button" id={`${summaryId}-toggle`} aria-expanded={summaryOpen} aria-controls={summaryId}
          variant="outline" className="min-h-11 max-w-full border-primary/40 bg-card text-foreground shadow-lg hover:border-primary/60 hover:bg-card"
          onClick={() => setSummaryOpen((open) => !open)}>
          <ClipboardList className="size-5! text-primary" aria-hidden="true" />
          {label('Quiz summary', 'ملخص الاختبار')}
          {summaryOpen ? <ChevronDown className="size-4 text-primary" aria-hidden="true" /> : <ChevronUp className="size-4 text-primary" aria-hidden="true" />}
        </Button>
        <aside id={summaryId} aria-labelledby={`${summaryId}-toggle`} hidden={!summaryOpen} tabIndex={0}
          className="max-h-[min(18rem,45dvh)] w-[min(21rem,calc(100vw_-_2rem))] overflow-y-auto rounded-2xl border border-border bg-card p-4 shadow-lg focus-visible:outline-2 focus-visible:outline-primary">
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm [&_dt]:flex [&_dt]:items-center [&_dt]:gap-2 [&_dd]:text-end [&_dd]:tabular-nums [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-primary">
            <dt><BookOpen aria-hidden="true" />{label('Course', 'المقرر')}</dt><dd><bdi>{course?.code ?? quiz?.courseCode ?? '—'}</bdi></dd>
            <dt><ListChecks aria-hidden="true" />{label('Multiple choice', 'اختيار من متعدد')}</dt><dd>{counts[0]}</dd>
            <dt><ListTodo aria-hidden="true" />{label('True or false', 'صح أم خطأ')}</dt><dd>{counts[1]}</dd>
            <dt><ClipboardList aria-hidden="true" />{label('Total questions', 'إجمالي الأسئلة')}</dt><dd>{totalCount}</dd>
            <dt><Award aria-hidden="true" />{label('Total marks', 'إجمالي الدرجات')}</dt><dd className="font-semibold">{marks}</dd>
            <dt>{draft.randomizeQuestions ? <Shuffle aria-hidden="true" /> : <ListOrdered aria-hidden="true" />}{label('Delivery', 'التوزيع')}</dt><dd>{draft.randomizeQuestions ? label('Random', 'عشوائي') : label('Fixed', 'ثابت')}</dd>
          </dl>
        </aside>
      </div>
      <Dialog open={questionPreview} onOpenChange={setQuestionPreview}>
        <DialogContent flush dir={isAr ? 'rtl' : 'ltr'} className="max-w-xl" closeButtonClassName={QUIZ_DISMISS_CLASS}>
          <DialogHeader>
            <DialogTitle>{label('Preview question', 'معاينة السؤال')}</DialogTitle>
            <DialogDescription className="sr-only">{label('Question and answer layout', 'عرض السؤال والاختيارات')}</DialogDescription>
          </DialogHeader>
          <DialogBody>{question && <AuthorQuizQuestionCard question={question} courseId={draft.courseId} isAr={isAr} />}</DialogBody>
        </DialogContent>
      </Dialog>
      <ConfirmDialog dir={isAr ? 'rtl' : 'ltr'} open={publishOpen} onOpenChange={setPublishOpen}
        title={label('Publish this quiz?', 'نشر الاختبار؟')}
        description={label('Publishing locks the questions, delivery and timing.', 'النشر بيثبّت الأسئلة وطريقة التوزيع والمواعيد.')}
        confirmLabel={label('Publish', 'نشر')} cancelLabel={label('Cancel', 'إلغاء')} destructive={false} onConfirm={() => void save(Date.now())} />
      <ConfirmDialog dir={isAr ? 'rtl' : 'ltr'} open={leave} onOpenChange={setLeave}
        title={label('Leave the editor?', 'مغادرة المحرر؟')}
        description={label('Your latest changes have not been saved to the server.', 'آخر تغييراتك لسه ما اتحفظتش على الخادم.')}
        confirmLabel={label('Leave', 'مغادرة')} cancelLabel={label('Keep editing', 'متابعة التعديل')} onConfirm={goBack} />
      <ConfirmDialog dir={isAr ? 'rtl' : 'ltr'} open={Boolean(courseChange)} onOpenChange={(open) => { if (!open) setCourseChange(''); }}
        title={label('Change course and clear questions?', 'تغيير المقرر ومسح الأسئلة؟')}
        description={label('The current question selection belongs to the previous course.', 'الأسئلة الحالية مرتبطة بالمقرر السابق.')}
        confirmLabel={label('Change course', 'تغيير المقرر')} cancelLabel={label('Cancel', 'إلغاء')}
        onConfirm={() => { change({ courseId: courseChange, questions: [] }); setBankSelection({}); setRemoved(undefined); setSelectedId(''); }} />
    </section>
  );
}
