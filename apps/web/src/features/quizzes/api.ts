import api, { apiBaseUrl, readCsrfToken } from '@/lib/api';
import type { ApiEnvelope } from '@/lib/api';
import type { QuizActivityEvent, QuizImageMimeType, QuizQuestionMarkDefaults, QuizReleaseMode } from '@student-portal/shared';
import {
  downloadFileBlob,
  EXCEL_MIME_TYPE,
  CSV_MIME_TYPE,
} from '@/lib/export-utils';

export type QuestionType = 'mcq' | 'true_false';
export type QuizDeliveryQuota = { type: QuestionType; points: number; count: number };
export type QuizOptionImage = { optionIndex: number; imageId: string };

export interface QuizQuestion {
  _id?: string;
  id: string;
  text: string;
  type: QuestionType;
  options: string[];
  correctOptionIndex: number;
  points: number;
  explanation?: string;
  bankQuestionId?: string;
  source?: 'manual' | 'excel';
  imageId?: string;
  optionImages?: QuizOptionImage[];
}

export interface QuizItem {
  presentationVersion?: 2;
  contentEditState?: 'draft' | 'published_unused' | 'history_locked';
  draftKey?: string;
  revision?: number;
  publishedAt?: string;
  deliveryQuotas?: QuizDeliveryQuota[];
  questionMarkDefaults?: QuizQuestionMarkDefaults;
  randomizeQuestions?: boolean;
  mcqCount?: number;
  trueFalseCount?: number;
  _id: string;
  title: string;
  titleAr?: string;
  description?: string;
  courseId: string;
  courseCode: string;
  courseName: string;
  courseNameAr?: string;
  courseNameEn?: string;
  creatorId?: string;
  creatorName?: string;
  creatorNameAr?: string;
  creatorNameEn?: string;
  canEdit?: boolean;
  canDelete?: boolean;
  emailOnStart?:boolean;
  emailHandledAt?:string;
  notificationLanguage?:'ar'|'en';
  academicYear?: string;
  semester?: string;
  durationMinutes: number;
  totalMarks: number;
  passingMarks: number;
  startsAt?: string;
  endsAt?: string;
  open_at?: string;
  close_at?: string;
  isPublished: boolean;
  publishResults?: boolean;
  resultsReleaseMode?: QuizReleaseMode;
  reviewReleaseMode?: QuizReleaseMode;
  resultsAvailable?: boolean;
  reviewAvailable?: boolean;
  isEnded?: boolean;
  allowReview: boolean;
  allowResume?: boolean;
  questions?: QuizQuestion[];
  submissionsCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface QuizSubmission {
  assignedQuestions?: QuizQuestion[];
  _id: string;
  quizId: string;
  courseId: string;
  studentId: string;
  studentCode: string;
  studentName: string;
  studentNameAr?: string;
  studentNameEn?: string;
  answers?: Array<{
    questionId: string;
    selectedOptionIndex: number;
    isCorrect: boolean;
    pointsAwarded: number;
  }>;
  score: number;
  totalMarks: number;
  percentage: number;
  isPassed: boolean;
  startedAt: string;
  submittedAt: string;
  durationSeconds: number;
}

export interface StudentQuizViewItem {
  _id: string;
  provisional?: boolean;
  title: string;
  titleAr?: string;
  description?: string;
  courseId: string;
  courseCode: string;
  courseName: string;
  courseNameAr?: string;
  courseNameEn?: string;
  creatorName?: string;
  durationMinutes: number;
  totalMarks: number;
  passingMarks: number;
  questionsCount: number;
  startsAt?: string;
  endsAt?: string;
  allowResume?: boolean;
  allowReview?: boolean;
  publishResults?: boolean;
  resultsReleaseMode?: QuizReleaseMode;
  reviewReleaseMode?: QuizReleaseMode;
  canReview?: boolean;
  isOpen: boolean;
  isEnded: boolean;
  isSubmitted: boolean;
  attemptExpiresAt?: string;
  canResumeAttempt?: boolean;
  isFinalizing?: boolean;
  attemptDevice?: QuizAttemptDevice;
  attemptStatus?: 'in_progress' | 'submitted' | 'terminated_by_exit' | 'timed_out';
  submission?: {
    score?: number;
    totalMarks: number;
    percentage?: number;
    isPassed?: boolean;
    submittedAt: string;
    durationSeconds: number;
  };
}

export interface TakeQuizResponse {
  presentationVersion?: 2;
  _id: string;
  title: string;
  titleAr?: string;
  description?: string;
  courseId: string;
  courseCode: string;
  courseName: string;
  courseNameAr?: string;
  courseNameEn?: string;
  durationMinutes: number;
  totalMarks: number;
  passingMarks: number;
  startsAt?: string;
  endsAt?: string;
  allowResume?: boolean;
  questions: Array<{
    id: string;
    text: string;
    type: QuestionType;
    options: string[];
    points: number;
    hasImage?: boolean;
    imageOptionIndices?: number[];
  }>;
}

export type QuizAttemptDevice = 'phone' | 'tablet' | 'computer' | 'unknown';

export interface StartQuizAttemptResponse {
  quiz: TakeQuizResponse;
  attemptId: string;
  startedAt: string;
  expiresAt: string;
  remainingSeconds: number;
  serverTime?: string;
  allowResume: boolean;
  draftAnswers: Array<{
    questionId: string;
    selectedOptionIndex: number;
  }>;
  isResumed: boolean;
  previousDevice?: QuizAttemptDevice;
  strictExitLimit?: number;
  draftRevision?: number;
}

interface QuizAttemptStatusResponse {
  state: 'active' | 'moved' | 'closed' | 'finalizing';
  attemptStatus?: StudentQuizViewItem['attemptStatus'];
  activeDevice?: QuizAttemptDevice;
  serverTime: string;
  expiresAt?: string;
}

export interface SubmitQuizPayload {
  clientId?: string;
  draftRevision?: number;
  startedAt?: string;
  answers: Array<{
    questionId: string;
    selectedOptionIndex: number;
  }>;
}

export interface SubmitQuizResult {
  state?: 'processing';
  attemptId?: string;
  message: string;
  score?: number;
  totalMarks: number;
  percentage?: number;
  isPassed?: boolean;
  publishResults?: boolean;
  canReview?: boolean;
  submittedAt: string;
  answers?: Array<{
    questionId: string;
    selectedOptionIndex: number;
    isCorrect: boolean;
    pointsAwarded: number;
  }>;
}

export interface ParseQuestionsResult {
  questions: QuizQuestion[];
  errors: string[];
  totalRows: number;
  validCount: number;
}

// ─── Admin / Staff API Calls ─────────────────────────────────────────

export async function listQuizzes(params?: {
  page?: number;
  limit?: number;
  search?: string;
  courseId?: string;
  isPublished?: boolean;
}) {
  type QuizPage = {
    items: QuizItem[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  const res = await api.get<QuizPage, ApiEnvelope<QuizPage>>('/admin/quizzes', { params });
  return { ...res.data, quizzes: res.data.items, serverTime: res.timestamp, receivedAt: performance.now() };
}

export async function getQuiz(id: string) {
  const res = await api.get<QuizItem>(`/admin/quizzes/${id}`);
  return res.data;
}

export async function createQuiz(payload: Partial<QuizItem>) {
  const res = await api.post<QuizItem>('/admin/quizzes', payload);
  return res.data;
}

export async function updateQuiz(id: string, payload: Partial<QuizItem> & { returnToDraft?: boolean }) {
  const res = await api.patch<QuizItem>(`/admin/quizzes/${id}`, payload);
  return res.data;
}

export function quizContentState(quiz: Pick<QuizItem, 'contentEditState' | 'isPublished' | 'publishedAt'> | undefined) {
  return quiz?.contentEditState ?? (quiz?.publishedAt ? 'history_locked' : quiz?.isPublished ? 'published_unused' : 'draft');
}

export async function getQuizDeletionSummary(id: string) {
  return (await api.get<{ attempts: number; submissions: number; active: number }>(
    `/admin/quizzes/${id}/deletion-summary`,
  )).data;
}

export async function deleteQuiz(id: string, confirmation?: { attempts: number; submissions: number }) {
  const res = await api.delete<{ message: string }>(`/admin/quizzes/${id}`, { params: confirmation });
  return res.data;
}

export async function getQuizSubmissions(quizId: string) {
  const res = await api.get<QuizSubmission[]>(`/admin/quizzes/${quizId}/submissions`);
  return res.data;
}

export interface QuizAttemptSummary {
  started: number;
  inProgress: number;
  finalizing: number;
  submitted: number;
  timedOut: number;
  terminated: number;
}

export async function getQuizAttemptSummary(quizId: string, signal?: AbortSignal) {
  const res = await api.get<QuizAttemptSummary>(`/admin/quizzes/${quizId}/attempt-summary`, { signal });
  return res.data;
}

export interface QuizAnalytics {
  total: number;
  eligibleStudents?: number;
  participationRate?: number;
  medianScore: number;
  failRate: number;
  averageScore: number;
  sections: Array<{ type: QuestionType; averagePercentage: number; averageScore: number; averagePossible: number }>;
  questions: Array<{ id: string; text: string; type: QuestionType; points: number; assigned: number; correct: number; incorrect: number; unanswered: number; accuracy: number }>;
}

export async function getQuizAnalytics(quizId: string) {
  const response = await api.get<QuizAnalytics>(`/admin/quizzes/${quizId}/analytics`);
  return response.data;
}

export async function parseQuestionsExcel(file: File) {
  const formData = new FormData();
  formData.append('file', file);
  const res = await api.post<ParseQuestionsResult>(
    '/admin/quizzes/parse-questions-file',
    formData,
    {
      headers: { 'Content-Type': 'multipart/form-data' },
    },
  );
  return res.data;
}

export async function downloadQuestionsTemplate(
  format: 'xlsx' | 'csv' = 'xlsx',
  version?: 2,
) {
  const isCsv = format === 'csv';
  const raw = await api.get('/admin/quizzes/questions-template', {
    params: { format, version },
    responseType: 'blob',
  });

  const mimeType = isCsv ? CSV_MIME_TYPE : EXCEL_MIME_TYPE;
  const filename = isCsv
    ? 'quiz-questions-template.csv'
    : 'quiz-questions-template.xlsx';

  downloadFileBlob(raw, filename, mimeType);
}

export async function exportQuizAnalysis(quizId: string, quizTitle: string) {
  const raw = await api.get(`/admin/quizzes/${quizId}/export-analysis`, {
    responseType: 'blob',
  });
  const safeTitle = quizTitle.replace(/[/\\?%*:|"<>]/g, '_');
  const filename = `quiz-analysis-${safeTitle}.xlsx`;
  downloadFileBlob(raw, filename, EXCEL_MIME_TYPE);
}

// ─── Student API Calls ───────────────────────────────────────────────

export async function getStudentQuizzes() {
  return (await getStudentQuizzesWithTiming()).quizzes;
}

export async function getStudentQuizzesWithTiming(signal?: AbortSignal) {
  const res = await api.get<StudentQuizViewItem[], ApiEnvelope<StudentQuizViewItem[]>>('/students/me/quizzes', { signal });
  const receivedAt = performance.now();
  const serverTime = Number.isFinite(Date.parse(res.timestamp)) ? res.timestamp : new Date().toISOString();
  return { quizzes: res.data, serverTime, receivedAt };
}

export async function getQuizForTaking(quizId: string) {
  const res = await api.get<TakeQuizResponse>(`/students/me/quizzes/${quizId}/take`);
  return res.data;
}

export async function startQuizAttempt(quizId: string, clientId: string, instructionsElapsedMs?: number) {
  const res = await api.post<StartQuizAttemptResponse>(
    `/students/me/quizzes/${quizId}/start`,
    { clientId, attemptProtocol: 2 },
    { params: { instructionsElapsedMs } },
  );
  return { ...res.data, receivedAt: performance.now() };
}

export async function sendQuizActivity(
  quizId: string,
  attemptId: string,
  events: QuizActivityEvent[],
  keepalive: boolean,
) {
  const csrfToken = readCsrfToken();
  if (!csrfToken) return false;
  const response = await fetch(`${apiBaseUrl}/students/me/quizzes/${quizId}/activity`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
    body: JSON.stringify({ attemptId, events }),
    keepalive,
    signal: keepalive ? undefined : AbortSignal.timeout(10_000),
  });
  return response.ok;
}

export async function getQuizAttemptStatus(quizId: string, clientId: string, signal?: AbortSignal) {
  const res = await api.get<QuizAttemptStatusResponse>(
    `/students/me/quizzes/${quizId}/attempt-status`,
    { params: { clientId }, signal },
  );
  return { ...res.data, receivedAt: performance.now() };
}

export async function saveQuizDraft(
  quizId: string,
  answers: Array<{ questionId: string; selectedOptionIndex: number }>,
  clientId?: string,
  draftRevision?: number,
) {
  const res = await api.post<{ success: boolean; savedAt?: string }>(
    `/students/me/quizzes/${quizId}/save-draft`,
    { answers, clientId, draftRevision },
  );
  return res.data;
}

export interface ExitQuizAttemptResult {
  status: 'in_progress' | 'terminated_by_exit' | 'warning';
  message?: string;
  exitCount?: number;
  maxAllowedExits?: number;
  allowResume?: boolean;
  submission?: SubmitQuizResult;
}

export async function recordQuizExit(
  quizId: string,
  answers?: Array<{ questionId: string; selectedOptionIndex: number }>,
  reason?: string,
  clientId?: string,
  draftRevision?: number,
  keepalive = false,
) {
  const res = await api.post<ExitQuizAttemptResult>(
    `/students/me/quizzes/${quizId}/exit`,
    { answers, reason, clientId, draftRevision },
    keepalive ? { adapter: 'fetch', fetchOptions: { keepalive: true } } : undefined,
  );
  return res.data;
}

export async function getMyQuizSubmission(quizId: string, signal: AbortSignal) {
  const response = await api.get<SubmitQuizResult | null>(`/students/me/quizzes/${quizId}/submission?receipt=1`, { signal });
  return response.data;
}

export async function submitQuiz(quizId: string, payload: SubmitQuizPayload) {
  const res = await api.post<SubmitQuizResult>(
    `/students/me/quizzes/${quizId}/submit?receipt=1`,
    payload,
  );
  return res.data;
}

export interface QuizReviewQuestion {
  hasImage?: boolean;
  imageOptionIndices?: number[];
  id: string;
  index: number;
  text: string;
  type: QuestionType;
  options: string[];
  correctOptionIndex: number;
  points: number;
  explanation?: string | null;
  studentSelectedOptionIndex: number;
  isAnswered: boolean;
  isCorrect: boolean;
  pointsAwarded: number;
}

export interface QuizReviewResponse {
  quiz: {
    presentationVersion?: 2;
    id: string;
    title: string;
    titleAr?: string;
    courseCode: string;
    courseName: string;
    courseNameAr?: string;
    courseNameEn?: string;
    totalMarks: number;
    passingMarks: number;
    endsAt?: string;
  };
  submission: {
    score: number;
    totalMarks: number;
    percentage: number;
    isPassed: boolean;
    submittedAt: string;
    durationSeconds: number;
  };
  questions: QuizReviewQuestion[];
}

export async function getQuizReview(quizId: string) {
  const res = await api.get<QuizReviewResponse>(
    `/students/me/quizzes/${quizId}/review`,
  );
  return res.data;
}

export interface QuizCourseOption { _id: string; code: string; name: string; nameAr?: string }

export async function getQuizCourseOptions(role?: string): Promise<QuizCourseOption[]> {
  if (role === 'staff') {
    const res = await api.get<QuizCourseOption[]>('/staff/me/assigned-courses');
    return res.data;
  }
  const courses: QuizCourseOption[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const res = await api.get<{ items: QuizCourseOption[]; totalPages: number }>('/admin/courses', {
      params: { page, limit: 100, isActive: true },
    });
    courses.push(...res.data.items);
    totalPages = res.data.totalPages;
    page++;
  } while (page <= totalPages);
  return courses;
}

export type QuizDraftPayload = Omit<Partial<QuizItem>, 'startsAt' | 'endsAt'> & {
  startsAt?: string | null;
  endsAt?: string | null;
};

export async function saveBuilderDraft(payload: QuizDraftPayload, id?: string) {
  const response = id
    ? await api.patch<QuizItem>(`/admin/quizzes/${id}`, payload)
    : await api.post<QuizItem>('/admin/quizzes', payload);
  return response.data;
}

export type BankQuestion = Omit<QuizQuestion, 'id'> & {
  _id: string;
  canEdit: boolean;
  creatorNameAr?: string;
  creatorNameEn?: string;
  isArchived?: boolean;
  purgeAt?: string;
};
export type BankQuestionStatus = 'active' | 'archived';
export type SpreadsheetQuestionImage = {
  optionIndex?: number;
  contentType: QuizImageMimeType;
  base64: string;
};
export type BankImportPreview = ParseQuestionsResult & {
  duplicates: number;
  rows: Array<{ rowNum: number; question: QuizQuestion; duplicate: boolean; duplicateInFile?: boolean; inBank?: boolean; archived?: boolean; images?: SpreadsheetQuestionImage[] }>;
};
export interface BankImportOutcome {
  id: string;
  bankQuestionId?: string;
  duplicate?: boolean;
  archived?: boolean;
  error?: string;
}

const bankPath = (courseId: string) => `/admin/courses/${courseId}/question-bank`;
export const bankImagePath = (courseId: string, id: string) => `${bankPath(courseId)}/images/${id}`;
export const studentImagePath = (quizId: string, stage: 'take' | 'review', questionId: string, optionIndex?: number) =>
  `/students/me/quizzes/${quizId}/${stage}/images/${encodeURIComponent(questionId)}${optionIndex === undefined ? '' : `?optionIndex=${optionIndex}`}`;

type BankFilters = { search?: string; type?: QuestionType; mine?: 1; sort?: 'newest' | 'oldest'; status?: BankQuestionStatus };

export async function listBankQuestions(courseId: string, params: BankFilters & { page: number }) {
  const response = await api.get<{ items: BankQuestion[]; total: number; totalPages: number }>(bankPath(courseId), { params });
  return response.data;
}

export async function selectBankQuestions(courseId: string, filters: BankFilters, capacity: number, excludeIds: string[]) {
  return (await api.post<{ items: BankQuestion[]; total: number; exceedsCapacity: boolean }>(
    `${bankPath(courseId)}/selection`, { ...filters, capacity, excludeIds },
  )).data;
}

export async function saveBankQuestion(courseId: string, question: QuizQuestion, id?: string) {
  const { type, text, options, correctOptionIndex, points, explanation, source, imageId, optionImages } = question;
  const body = { type, text, options, correctOptionIndex, points, explanation, source, imageId, optionImages };
  if (id) return (await api.patch<BankQuestion>(`${bankPath(courseId)}/${id}`, body)).data;
  return (await api.post<{ question: BankQuestion; duplicate: boolean }>(bankPath(courseId), body)).data;
}

export async function archiveBankQuestion(courseId: string, id: string) {
  await api.delete(`${bankPath(courseId)}/${id}`);
}

export async function restoreBankQuestion(courseId: string, id: string) {
  await api.patch(`${bankPath(courseId)}/${id}/restore`);
}

export async function deleteBankQuestion(courseId: string, id: string) {
  await api.delete(`${bankPath(courseId)}/${id}/permanent`);
}

export async function previewBankImport(courseId: string, file: File) {
  const body = new FormData();
  body.append('file', file);
  const response = await api.post<BankImportPreview>(`${bankPath(courseId)}/import/preview`, body);
  return response.data;
}

export async function commitBankImport(courseId: string, questions: QuizQuestion[]) {
  const response = await api.post<{ results: BankImportOutcome[] }>(
    `${bankPath(courseId)}/import/commit`, { questions },
  );
  return response.data.results;
}

export async function uploadQuizImage(courseId: string, file: File, onProgress: (progress: number) => void) {
  const body = new FormData();
  body.append('file', file);
  const response = await api.post<{ imageId: string }>(`${bankPath(courseId)}/images`, body, {
    onUploadProgress: (event) => { if (event.total) onProgress(Math.round(event.loaded / event.total * 100)); },
  });
  return response.data.imageId;
}
