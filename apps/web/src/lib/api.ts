import axios, { AxiosHeaders, type AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { isPublicRoute } from '@/lib/public-routes';
import { retryAfterDeadline } from './query-retry-policy';
import { reportedNetworkType } from './session-presentation';

export interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  timestamp: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ApiErrorPayload {
  retryAfterAt?: number;
  success?: false;
  statusCode?: number;
  message?: string | string[];
  error?: string;
  code?: string;
  operation?: string;
  reason?: string;
  path?: string;
  timestamp?: string;
  errors?: unknown;
  details?: Record<string, unknown>;
}

export interface ApiErrorDetails {
  message: string;
  statusCode?: number;
  code?: string;
  reason?: string;
  path?: string;
  timestamp?: string;
  errors?: unknown;
  details?: Record<string, unknown>;
}

const rawApiBaseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
const trimmedApiBaseUrl = rawApiBaseUrl.replace(/\/+$/, '');
export const apiBaseUrl = trimmedApiBaseUrl.endsWith('/api')
  ? trimmedApiBaseUrl
  : `${trimmedApiBaseUrl}/api`;

const api = axios.create({
  baseURL: apiBaseUrl,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

const CSRF_STORAGE_KEY = 'student_portal_csrf_token';
let csrfTokenMemory: string | undefined;

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const prefix = `${name}=`;
  return document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

function readStoredCsrfToken(): string | undefined {
  if (csrfTokenMemory) return csrfTokenMemory;
  if (typeof window === 'undefined') return undefined;

  try {
    const token = window.localStorage.getItem(CSRF_STORAGE_KEY) ?? undefined;
    csrfTokenMemory = token;
    return token;
  } catch {
    // Storage blocked (private mode / in-app browser): fall back to memory only.
    return undefined;
  }
}

function writeStoredCsrfToken(token: string | undefined) {
  csrfTokenMemory = token;
  if (typeof window === 'undefined') return;

  try {
    if (token) {
      window.localStorage.setItem(CSRF_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(CSRF_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures; the in-memory token is still used.
  }
}

export function readCsrfToken(): string | undefined {
  const cookieToken = readCookie('csrf_token');
  if (cookieToken) {
    const decodedToken = decodeURIComponent(cookieToken);
    writeStoredCsrfToken(decodedToken);
    return decodedToken;
  }

  return readStoredCsrfToken();
}

function syncCsrfTokenFromResponse(data: unknown) {
  if (!isRecord(data)) return;
  const payload = isRecord(data.data) ? data.data : data;
  const csrfToken = readString(payload, 'csrfToken');
  if (csrfToken) {
    writeStoredCsrfToken(csrfToken);
  }
}

let csrfRefreshInFlight: Promise<string> | undefined;

function refreshCsrfToken() {
  csrfRefreshInFlight ??= axios.get<ApiEnvelope<{ csrfToken: string }>>(`${apiBaseUrl}/auth/csrf`, {
    withCredentials: true,
    timeout: 8000,
  }).then(({ data }) => {
    writeStoredCsrfToken(data.data.csrfToken);
    return data.data.csrfToken;
  }).finally(() => {
    csrfRefreshInFlight = undefined;
  });
  return csrfRefreshInFlight;
}

function isUnsafeMethod(method: string | undefined) {
  return !!method && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase());
}

type RetriableAxiosConfig = InternalAxiosRequestConfig & {
  _csrfRetry?: boolean;
  _reauthRetry?: boolean;
};

const reauthHandlers: Array<(operation: string) => Promise<void>> = [];
export function registerReauthenticationHandler(handler: (operation: string) => Promise<void>) {
  reauthHandlers.push(handler);
  return () => {
    const index = reauthHandlers.indexOf(handler);
    if (index >= 0) reauthHandlers.splice(index, 1);
  };
}

function isInvalidCsrfError(error: AxiosError<ApiErrorPayload>) {
  if (error.response?.status !== 403) return false;
  const message = normalizeErrorMessage(error.response.data?.message);
  return message === 'Invalid CSRF token';
}

api.interceptors.request.use((config) => {
  const headers = AxiosHeaders.from(config.headers);

  // If payload is FormData, remove Content-Type so browser can set multipart boundary
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    headers.delete('content-type');
  }

  if (typeof window !== 'undefined') {
    const locale = window.location.pathname.split('/')[1];
    if (locale === 'ar' || locale === 'en') {
      headers.set('accept-language', locale);
    }
    if (config.url?.startsWith('/auth/')) {
      const networkType = reportedNetworkType(
        navigator as Navigator & { connection?: { type?: string } },
      );
      if (networkType) headers.set('x-client-network-type', networkType);
    }
  }

  if (isUnsafeMethod(config.method)) {
    const csrfToken = readCsrfToken();
    if (csrfToken) {
      headers.set('x-csrf-token', csrfToken);
    }
  }
  config.headers = headers;
  return config;
});

// Response interceptor for error handling
api.interceptors.response.use(
  (response) => {
    syncCsrfTokenFromResponse(response.data);
    if (response.config.url === '/auth/logout' || response.config.url === '/auth/logout-all') {
      writeStoredCsrfToken(undefined);
    }
    return response.data;
  },
  async (error: AxiosError<ApiErrorPayload>) => {
    const originalConfig = error.config as RetriableAxiosConfig | undefined;
    const handler = reauthHandlers.at(-1);
    if (
      originalConfig &&
      handler &&
      error.response?.status === 403 &&
      error.response.data.code === 'AUTH_REAUTH_REQUIRED' &&
      typeof error.response.data.operation === 'string' &&
      !originalConfig._reauthRetry
    ) {
      originalConfig._reauthRetry = true;
      try {
        await handler(error.response.data.operation);
        return api.request(originalConfig);
      } catch (reauthError) {
        return Promise.reject(reauthError);
      }
    }
    if (
      originalConfig &&
      isUnsafeMethod(originalConfig.method) &&
      !originalConfig._csrfRetry &&
      isInvalidCsrfError(error)
    ) {
      originalConfig._csrfRetry = true;
      try {
        const headers = AxiosHeaders.from(originalConfig.headers);
        const currentToken = readCsrfToken();
        const csrfToken = currentToken && currentToken !== headers.get('x-csrf-token')
          ? currentToken
          : await refreshCsrfToken();
        headers.set('x-csrf-token', csrfToken);
        originalConfig.headers = headers;
        return api.request(originalConfig);
      } catch {
        // CSRF refresh failed: surface the original 403 rather than a masking error.
        return Promise.reject(error.response?.data || error);
      }
    }

    // AuthProvider owns bootstrap redirects. A hard reload for its /me probe
    // mounts it again on the login page and creates another anonymous 401.
    if (
      error.response?.status === 401 &&
      originalConfig?.url !== '/auth/me' &&
      originalConfig?.url !== '/auth/logout'
    ) {
      // Redirect to login on auth failure (client-side only), but check to prevent infinite loop
      if (typeof window !== 'undefined' && !isPublicRoute(window.location.pathname)) {
        const pathname = window.location.pathname;
        const locale = pathname.split('/')[1] || 'ar';
        const targetLogin = pathname.startsWith(`/${locale}/admin`)
          ? `/${locale}/login/admin`
          : `/${locale}/login/student`;
        window.location.href = targetLogin;
      }
    }
    const payload = error.response?.data;
    const deadline = retryAfterDeadline(error.response?.headers?.['retry-after']);
    if (typeof Blob !== 'undefined' && payload instanceof Blob) {
      if (payload.type.includes('application/json')) {
        try {
          const parsed = JSON.parse(await payload.text()) as ApiErrorPayload;
          return Promise.reject({
            ...parsed,
            statusCode: parsed.statusCode ?? error.response?.status,
            ...(deadline !== undefined ? { retryAfterAt: deadline } : {}),
          });
        } catch {
          // Fall through if Blob body is not valid JSON
        }
      }
      return Promise.reject(error);
    }
    // Keep the existing error payload shape, while preserving lost HTTP metadata.
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      return Promise.reject({
        ...payload,
        statusCode: payload.statusCode ?? error.response?.status,
        ...(deadline !== undefined ? { retryAfterAt: deadline } : {}),
      });
    }
    return Promise.reject(error);
  },
);

export default api;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readNumber(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function getErrorPayload(error: unknown): Record<string, unknown> | undefined {
  if (!isRecord(error)) return undefined;

  const response = error.response;
  if (isRecord(response) && isRecord(response.data)) {
    return response.data;
  }

  return error;
}

function normalizeErrorMessage(message: unknown) {
  if (Array.isArray(message)) {
    return message
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .join(', ');
  }

  return typeof message === 'string' && message.trim() ? message.trim() : undefined;
}

export function getApiErrorDetails(
  error: unknown,
  fallback = 'Something went wrong',
): ApiErrorDetails {
  const payload = getErrorPayload(error);

  if (!payload) {
    if (error instanceof Error) {
      return {
        message: error.message || fallback,
        code: error.name,
        reason: error.message || fallback,
      };
    }

    return {
      message: fallback,
      reason: fallback,
    };
  }

  const statusCode = readNumber(payload, 'statusCode') ?? readNumber(payload, 'status');
  const message =
    normalizeErrorMessage(payload.message) ?? readString(payload, 'detail') ?? fallback;
  const backendCode = readString(payload, 'code') ?? readString(payload, 'error');
  const code = backendCode ?? (statusCode ? `HTTP ${statusCode}` : undefined);
  const explicitReason =
    readString(payload, 'reason') ?? readString(payload, 'cause') ?? backendCode;
  const reason = explicitReason && explicitReason !== code ? explicitReason : message;

  return {
    message,
    statusCode,
    code,
    reason,
    path: readString(payload, 'path'),
    timestamp: readString(payload, 'timestamp'),
    errors: payload.errors,
    ...(isRecord(payload.details) ? { details: payload.details } : {}),
  };
}

const ERROR_TRANSLATIONS: Record<string, { ar: string; en: string }> = {
  'Conflicting score and active component columns': {
    ar: 'توجد درجتان مختلفتان في عمود الدرجة وعمود المكوّن النشط. أدخل الدرجة المطلوبة في عمود واحد واترك الآخر كما كان، أو اجعل القيمتين متساويتين، ثم أعد المعاينة.',
    en: 'The score and active component columns contain conflicting marks. Edit one column while leaving the other at its saved value, or make both values equal, then preview again.',
  },
  'This student has admission/code history. Cancel the approved enrollment in Admissions instead of deleting the identity. The code remains held':
    {
      ar: 'لهذا الطالب سجل قبول وملكية كود. ألغِ القيد من صفحة القبول بدلًا من حذف الهوية. يظل الكود محجوزًا لصاحبه.',
      en: 'This student has admission history. Cancel the enrollment in Admissions; the original identity and code are retained.',
    },
  'This code is managed by Admissions. Approve a new or transfer application to allocate its code safely':
    {
      ar: 'تدير منظومة القبول هذا الكود. وافق على طلب طالب جديد أو محول لتخصيص الكود بأمان.',
      en: 'This code is managed by Admissions. Approve a new or transfer application to allocate it safely.',
    },
  'Something went wrong': {
    ar: 'حدث خطأ غير متوقع، يرجى المحاولة لاحقاً',
    en: 'Something went wrong, please try again later',
  },
  'Your account has been suspended from submitting new complaints': {
    ar: 'تم إيقاف حسابك عن تقديم شكاوى أو بلاغات جديدة',
    en: 'Your account has been suspended from submitting new complaints',
  },
  'Student information could not be verified': {
    ar: 'تعذر التحقق من صحة بيانات الطالب أو الرقم القومي',
    en: 'Student information could not be verified',
  },
  'Complaints system is currently closed by the administration': {
    ar: 'منظومة الشكاوى مغلقة حالياً من قبل إدارة المعهد',
    en: 'Complaints system is currently closed by the administration',
  },
  'Student not found': {
    ar: 'الطالب غير موجود',
    en: 'Student not found',
  },
  'Invalid CSRF token': {
    ar: 'انتهت صلاحية رمز الأمان، يرجى إعادة المحاولة',
    en: 'Security token expired. Please retry',
  },
  'Account not found': {
    ar: 'الحساب غير موجود',
    en: 'Account not found',
  },
  'Verification code (OTP) expired': {
    ar: 'انتهت صلاحية رمز التحقق (OTP)',
    en: 'Verification code (OTP) expired',
  },
  'Invalid verification code (OTP)': {
    ar: 'رمز التحقق (OTP) غير صحيح',
    en: 'Invalid verification code (OTP)',
  },
  'Password recovery was not requested or verification code expired': {
    ar: 'لم يتم طلب استعادة كلمة المرور أو انتهت صلاحية الرمز',
    en: 'Password recovery was not requested or verification code expired',
  },
  'Internal server error': {
    ar: 'حدث خطأ في الخادم أثناء معالجة البيانات، يرجى التحقق من الملف والمحاولة مرة أخرى',
    en: 'Internal server error while processing request. Please check your data and try again',
  },
  'Only xlsx, xls, or csv files are allowed': {
    ar: 'يُسمح فقط برفع ملفات بصيغة XLSX أو XLS أو CSV',
    en: 'Only XLSX, XLS, or CSV files are allowed',
  },
  'Only PNG, JPG, WEBP, or PDF files are allowed': {
    ar: 'يُسمح فقط برفع ملفات الصور (PNG, JPG, WEBP) أو PDF',
    en: 'Only PNG, JPG, WEBP, or PDF files are allowed',
  },
  'Please select an image to upload': {
    ar: 'يرجى اختيار صورة أو ملف لرفعه',
    en: 'Please select a file to upload',
  },
  'File too large': {
    ar: 'حجم الملف يتجاوز الحد الأقصى المسموح به (10 ميجابايت)',
    en: 'File size exceeds the maximum allowed limit (10 MB)',
  },
  'Network Error': {
    ar: 'تعذر الاتصال بالخادم، يرجى التحقق من اتصال الإنترنت',
    en: 'Network connection error. Please check your internet connection',
  },
  'Bad Request': {
    ar: 'بيانات الطلب غير صالحة، يرجى مراجعة المدخلات',
    en: 'Invalid request data. Please check your inputs',
  },
  'Invitation expiry must fall inside the admission period': {
    ar: 'تاريخ انتهاء صلاحية الدعوة يجب أن يقع ضمن فترة القبول المحددة',
    en: 'Invitation expiry must fall inside the admission period',
  },
  'Admission encryption must be configured before accepting applications': {
    ar: 'يجب ضبط مفاتيح تشفير القبول في الخادم قبل إنشاء الدعوات',
    en: 'Admission encryption must be configured before accepting applications',
  },
  'Admission encryption must be configured before accepting applications.': {
    ar: 'يجب ضبط مفاتيح تشفير القبول في الخادم قبل إنشاء الدعوات',
    en: 'Admission encryption must be configured before accepting applications',
  },
  'Admission security keys must be configured before accepting applications': {
    ar: 'يجب ضبط مفاتيح أمان القبول في الخادم قبل قبول الطلبات',
    en: 'Admission security keys must be configured before accepting applications',
  },
  'Admission security keys must be configured before accepting applications.': {
    ar: 'يجب ضبط مفاتيح أمان القبول في الخادم قبل قبول الطلبات',
    en: 'Admission security keys must be configured before accepting applications',
  },
  'An active invitation already uses this PIN. Choose another PIN or generate one automatically': {
    ar: 'توجد دعوة نشطة تستخدم رمز الدخول (PIN) هذا بالفعل. يرجى اختيار رمز آخر أو تركه فارغاً لإنشائه تلقائياً',
    en: 'An active invitation already uses this PIN. Choose another PIN or generate one automatically',
  },
  'Admission period not found': {
    ar: 'فترة القبول المحددة غير موجودة',
    en: 'Admission period not found',
  },
  ROSTER_LIMIT_EXCEEDED: {
    ar: 'تجاوز كشف الطلاب الحد الأقصى المسموح به للرصد في الكشف الواحد',
    en: 'Student roster exceeds the maximum allowed limit for a single sheet',
  },
  COURSE_LIMIT_EXCEEDED: {
    ar: 'تجاوز عدد المقررات الحد الأقصى المسموح به للعرض (500 مقرر). يرجى التصفية بحسب المستوى أو الفصل',
    en: 'Course count exceeds the maximum limit (500). Please filter by level or semester',
  },
  'A mark is required': {
    ar: 'الدرجة مطلوبة لهذا الطالب ولا يمكن تركها فارغة في حالة الحضور',
    en: 'A mark is required for this student and cannot be empty when present',
  },
  'This state carries no mark': {
    ar: 'هذه الحالة (غياب / حرمان / معذور) لا تتطلب رصد درجة عددية',
    en: 'This state carries no numerical mark',
  },
  'Setting this state requires control.states.manage': {
    ar: 'تحديد هذه الحالة الخاصة يتطلب صلاحية إدارة الحالات الاستثنائية بالكنترول',
    en: 'Setting this special state requires control states management permission',
  },
  'A reason is required': {
    ar: 'يجب إدخال سبب معتمد مكون من 3 أحرف على الأقل لهذه الحالة',
    en: 'A valid reason of at least 3 characters is required for this state',
  },
  'Student has no approved registration for this course and term': {
    ar: 'الطالب ليس لديه تسجيل أكاديمي معتمد لهذا المقرر في هذا الفصل الدراسي',
    en: 'Student has no approved registration for this course and term',
  },
  'Hide results on the Grades page and reopen the sheet before editing published marks': {
    ar: 'يجب إخفاء النتائج من صفحة الدرجات وإعادة فتح الكشف قبل تعديل درجات منشورة',
    en: 'Hide results on the Grades page and reopen the sheet before editing published marks',
  },
  'Hide this sheet on the Grades page before reopening': {
    ar: 'يجب إلغاء نشر هذا الكشف من صفحة الدرجات أولاً قبل إعادة فتحه للتعديل',
    en: 'Hide this sheet on the Grades page before reopening',
  },
  ROSTER_OR_SCHEME_CHANGED: {
    ar: 'تم تعديل كشف الطلاب أو لائحة توزيع الدرجات أثناء المراجعة. يرجى إعادة التحميل',
    en: 'The student roster or grading scheme changed during review. Please refresh',
  },
  COURSEWORK_BREAKDOWN_REQUIRED: {
    ar: 'يجب إدخال تفصيل درجات أعمال السنة (الحضور والاختبارات) لكافة الطلاب المسجلين',
    en: 'Coursework breakdown (attendance and quizzes) is required for all registered students',
  },
  'The value was changed by someone else': {
    ar: 'تم تعديل هذه الدرجة بواسطة مستخدم آخر بالتزامن. يرجى تحديث البيانات',
    en: 'The grade was changed by someone else concurrently. Please refresh',
  },
  SCALE_PREVIEW_STALE: {
    ar: 'تغيّرت النتائج بعد المعاينة. افتح معاينة جديدة قبل الاعتماد.',
    en: 'Results changed after the preview. Run a new preview before approving.',
  },
  SCALE_JOB_BUSY: {
    ar: 'إعادة حساب التقديرات جارية. استأنف الدفعات بعد انتهاء العملية الحالية.',
    en: 'Grades are being recalculated. Resume after the current batch finishes.',
  },
  RESULT_INCOMPLETE: {
    ar: 'توجد درجات غير مرصودة. راجع الكشف قبل المتابعة.',
    en: 'Some marks are missing. Review the sheet before continuing.',
  },
  PARTIAL_RESULT_INCOMPLETE: {
    ar: 'راجع درجات الرصد الجزئي. صحّح أي درجة غير صالحة وأكّد المتابعة إذا بقيت خانات فارغة.',
    en: 'Review the partial marks. Correct invalid marks and confirm if any entries will stay blank.',
  },
  PARTIAL_TUITION_BLOCKED: {
    ar: 'فُرض حجب مصروفات بعد رصد درجة في هذه الدورة. راجع حالة المصروفات قبل المتابعة.',
    en: 'A tuition hold was placed after a mark was entered in this cycle. Review the hold before continuing.',
  },
  CONTROL_EMPTY_ROSTER: {
    ar: 'لا يوجد طلبة مسجلون في كشف المقرر لهذا الترم.',
    en: 'No students are registered on this sheet for the term.',
  },
  CONTROL_INVALID_MARKS: {
    ar: 'راجع الدرجات غير الصالحة في الكشف وصحّحها قبل المتابعة.',
    en: 'Review and correct the invalid marks in this sheet before continuing.',
  },
  STALE_REVISION: {
    ar: 'تم تحديث الكشف بواسطة مستخدم آخر. يرجى تحديث الصفحة والمحاولة مجدداً',
    en: 'The sheet was updated by another user. Please refresh and try again',
  },
  INVALID_WORKFLOW_TRANSITION: {
    ar: 'لا يمكن تنفيذ هذا الإجراء في المرحلة الحالية للكشف (تأكد من أن الكشف غير مقفل وفي الحالة المناسبة)',
    en: 'This workflow transition is not allowed in the current sheet state',
  },
  SHEET_LOCKED: {
    ar: 'هذا الكشف مقفل للقراءة فقط ولا يمكن تعديل درجاته قبل فك القفل',
    en: 'This sheet is locked (read-only) and cannot be edited until unlocked',
  },
  SHEET_NOT_EDITABLE: {
    ar: 'الكشف غير متاح للتعديل حالياً (مقفل أو قيد المراجعة/معتمد)',
    en: 'This sheet is not editable in its current state (locked, in review, or approved)',
  },
  SCHEME_CHANGED: {
    ar: 'تغيّرت لائحة توزيع الدرجات أثناء عملك. يرجى تحديث الصفحة ومراجعة المسودة',
    en: 'The grading scheme changed; please refresh and review your draft',
  },
  PREVIEW_STALE: {
    ar: 'تغيرت بيانات الكشف منذ إنشاء معاينة الاستيراد. يرجى إعادة رفع ومعاينة الملف',
    en: 'The sheet changed since the import preview was created. Please preview again',
  },
  'Preview is stale; preview again': {
    ar: 'تغيرت بيانات الكشف منذ إنشاء المعاينة. يرجى إعادة رفع ومعاينة الملف من جديد',
    en: 'Preview is stale; please upload and preview the file again',
  },
  'Preview expired or inaccessible': {
    ar: 'انتهت صلاحية معاينة الاستيراد (٣٠ دقيقة). يرجى إعادة رفع الملف للمعاينة',
    en: 'Import preview expired or is inaccessible. Please upload the file again',
  },
  'Download the template for this sheet': {
    ar: 'هذا الملف لا يخص هذا الكشف. يرجى تنزيل نموذج الإكسل الخاص بهذا الكشف أولاً',
    en: 'This workbook does not match this sheet. Please download the template for this sheet first',
  },
  'Invalid template headers': {
    ar: 'عناوين أعمدة ملف الإكسل غير مطابقة للنموذج المعتمد. يرجى استخدام النموذج الرسمي للكشف',
    en: 'Invalid template headers. Please use the official Excel template downloaded from this sheet',
  },
  'Invalid XLSX workbook': {
    ar: 'ملف الإكسل غير صالح أو تالف. يرجى التأكد من حفظه بصيغة .xlsx',
    en: 'Invalid XLSX workbook. Please ensure the file is saved as a valid .xlsx document',
  },
  'Upload an XLSX file': {
    ar: 'يرجى رفع ملف إكسل بصيغة .xlsx فقط',
    en: 'Please upload a valid .xlsx Excel file',
  },
  'Maximum 500 rows per import': {
    ar: 'الحد الأقصى للاستيراد في المرة الواحدة هو ٥٠٠ صف',
    en: 'Maximum 500 rows allowed per import',
  },
  'Import between 1 and 500 rows': {
    ar: 'يجب أن يحتوي الملف على صف واحد على الأقل وحتى ٥٠٠ صف كحد أقصى',
    en: 'Please import between 1 and 500 rows',
  },
  'No valid rows': {
    ar: 'لا توجد صفوف صالحة للتطبيق في هذا الملف',
    en: 'No valid rows found to apply in this file',
  },
  'Submitter cannot approve their own sheet': {
    ar: 'لا يمكن لمن قام بإرسال الكشف للمراجعة أن يعتمده بنفسه؛ يتطلب الاعتماد مراجعاً مختلفاً أو مسؤول الكنترول / عميد المعهد',
    en: 'The user who submitted the sheet cannot approve it themselves; an independent reviewer or Dean approval is required',
  },
  'Approve all required component sheets before releasing the final result': {
    ar: 'يجب اعتماد كافة كشوف المكونات المطلوبة (أعمال السنة، الميدتيرم، والنهائي) في الكنترول أولاً قبل إصدار النتيجة النهائية للمقرر',
    en: 'Approve all required component sheets (coursework, midterm, and final) in Control before releasing the final course result',
  },
  'Unapproved release': {
    ar: 'يحتوي الكشف على درجات غير معتمدة في الكنترول؛ يجب اعتماد الكشف أولاً قبل الإصدار',
    en: 'The sheet contains unapproved marks; approve the sheet in Control before releasing',
  },
  'Roster changed; reopen and review the sheet': {
    ar: 'تغيرت قائمة الطلاب المسجلين في المقرر بعد اعتماد الكشف؛ يرجى إعادة فتح الكشف في الكنترول ومراجعته واعتماده مجدداً',
    en: 'The course student roster changed after approval; please reopen, review, and approve the sheet again in Control',
  },
  'Classify historical totals before official final release': {
    ar: 'توجد درجات سابقة غير مصنفة ضمن الكنترول لهذا المقرر؛ يرجى مراجعتها أولاً قبل الإصدار النهائي الرسمي',
    en: 'Legacy unclassified totals exist for this course; please review them before official final release',
  },
  'Missing or deferred components block an official final result': {
    ar: 'توجد مكونات درجات ناقصة أو مؤجلة لبعض الطلاب تمنع إصدار النتيجة النهائية الرسمية',
    en: 'Missing or deferred grade components for some students block releasing the official final result',
  },
  'Release preview changed; preview again': {
    ar: 'تغيرت بيانات الإصدار منذ المعاينة؛ يرجى الضغط على «معاينة الإصدار» مرة أخرى قبل التفعيل',
    en: 'Release preview changed; please click Preview Release again before activating',
  },
  POLICY_CHANGED: {
    ar: 'تم تعديل سياسة النتيجة بواسطة مستخدم آخر؛ يرجى تحديث الصفحة والمحاولة مرة أخرى',
    en: 'Result policy was modified by another user; please refresh and try again',
  },
  'Policy is frozen after the first release; use a new term for a different policy': {
    ar: 'تم تثبيت سياسة النتيجة بعد أول إصدار رسمي لهذا المقرر في هذا الفصل ولا يمكن تغييرها',
    en: 'Result policy is frozen after the first official release for this course and term',
  },
};

Object.assign(ERROR_TRANSLATIONS, {
  'Invalid XLSX workbook': {
    ar: 'الملف تالف أو ليس ملف XLSX صالحًا. احفظه بصيغة XLSX ثم أعد المحاولة.',
    en: 'The workbook is damaged or is not a valid XLSX file. Save it as XLSX and retry.',
  },
  'Download the template for this sheet': {
    ar: 'الملف يخص كشفًا آخر أو يفتقد بيانات النطاق. نزّل قالب هذا الكشف واستخدمه.',
    en: "This file belongs to another sheet or is missing scope information. Download this sheet's template.",
  },
  'Invalid template headers': {
    ar: 'أعمدة الملف غير مطابقة للقالب. احتفظ بعناوين الأعمدة وترتيبها كما هي.',
    en: 'The column headers do not match the template. Keep their names and order unchanged.',
  },
  'Maximum 10000 rows per file': {
    ar: 'الحد الأقصى 10000 صف و20 عمودًا لكل ملف. قسّم الملف ثم أعد المعاينة.',
    en: 'A file may contain at most 10,000 rows and 20 columns. Split it and preview again.',
  },
  'Invalid import batch': {
    ar: 'رقم دفعة الاستيراد غير صالح. أعد معاينة الملف.',
    en: 'Invalid import batch. Preview the file again.',
  },
  'Student identity/registration mismatch': {
    ar: 'كود الطالب أو هويته غير مطابق، أو ليس لديه تسجيل معتمد في هذا المقرر والفصل.',
    en: 'The student code or identity does not match, or the student has no approved registration for this course and term.',
  },
  'Duplicate student': {
    ar: 'الطالب مكرر داخل الدفعة. احتفظ بصف واحد لكل طالب.',
    en: 'Duplicate student in this batch. Keep one row per student.',
  },
  'Reason must not exceed 500 characters': {
    ar: 'السبب يجب ألا يزيد عن 500 حرف.',
    en: 'The reason must not exceed 500 characters.',
  },
  'Invalid score/status': {
    ar: 'صيغة الدرجة أو الحالة غير صالحة. استخدم رقمًا وحالة معتمدة من القالب.',
    en: 'Invalid score or status. Use a numeric score and a supported template status.',
  },
  'Special status requires permission and a reason': {
    ar: 'الحالة الاستثنائية تتطلب صلاحية إدارة الحالات وسببًا من 3 أحرف على الأقل.',
    en: 'A special status requires state-management permission and a reason of at least 3 characters.',
  },
  'Grade entry is locked while the student has a tuition hold': {
    ar: 'الرصد مقفل أثناء حجب المصروفات. ارفع الحجب ثم أعد تحميل الكشف. الدرجات الموجودة محفوظة.',
    en: 'Grade entry is locked during the tuition hold. Lift the hold and reload the sheet. Existing marks are preserved.',
  },
  'This grade was approved. Submit a grade petition to change it': {
    ar: 'الدرجة معتمدة. تعديلها يتطلب طلب التماس.',
    en: 'This grade was approved. Submit a grade petition to change it.',
  },
  'This grade was previously approved. Submit a grade petition once the sheet is approved': {
    ar: 'الدرجة سبق اعتمادها. قدّم طلب التماس بعد اعتماد الكشف المفتوح للتصحيح.',
    en: 'This grade was previously approved. Submit a grade petition once the sheet is approved.',
  },
  'Student is not included in the active partial entry cycle': {
    ar: 'الطالب غير مشمول في دورة الرصد الجزئي الحالية.',
    en: 'This student is outside the active partial entry cycle.',
  },
  'Midterm accepts present, absent or banned only': {
    ar: 'الميدترم يقبل الحالات حاضر وغائب ومحروم فقط.',
    en: 'Midterm accepts present, absent or banned only.',
  },
  'Midterm accepts present, absent, banned or excused only': {
    ar: 'الميدترم يقبل حاضر أو غائب أو محروم أو بعذر فقط.',
    en: 'Midterm accepts present, absent, banned or excused only.',
  },
  'This state carries no mark': {
    ar: 'الحالة دي لا تقبل درجة رقمية. امسح الدرجة من الصف.',
    en: 'Clear the numeric mark for this exam status.',
  },
  'A mark is required': {
    ar: 'أدخل درجة رقمية للحالة المختارة. الصفر درجة صحيحة.',
    en: 'Enter a numeric mark for the selected status. Zero is valid.',
  },
  'Setting this state requires control.states.manage': {
    ar: 'تغيير الحالة دي يتطلب صلاحية إدارة الحالات الخاصة.',
    en: 'Changing this status requires the special-status permission.',
  },
  'Attendance + quizzes must equal the coursework mark, at most 20': {
    ar: 'درجة أعمال السنة لازم تساوي مجموع الحضور والاختبارات، داخل الحد المخصص لكل جزء وبحد أقصى ٢٠.',
    en: 'Attendance plus quizzes must equal the coursework mark, within each allocation and at most 20.',
  },
  rev_mismatch: {
    ar: 'اتغيّرت درجة الطالب بعد المعاينة. راجع القيمة الحالية قبل إعادة الرفع.',
    en: 'This mark changed after preview. Review the current value before re-uploading.',
  },
  'Hide published marks before importing': {
    ar: 'الدرجة منشورة. أخفِها من صفحة الدرجات واتبع إجراءات التصحيح قبل الاستيراد.',
    en: 'This mark is published. Hide it in Grades and follow the correction workflow before importing.',
  },
  'Mark does not match status, maximum or step': {
    ar: 'الدرجة لا تتوافق مع الحالة أو الحد الأقصى أو خطوة الإدخال. راجع توزيع الدرجات.',
    en: 'The mark does not match the status, maximum or entry increment. Check the grading scheme.',
  },
  'Stale mark revision': {
    ar: 'تم تعديل درجة الطالب بعد تنزيل القالب. حدّث القالب ثم راجع الدرجة مجددًا.',
    en: 'This mark changed after the template was downloaded. Refresh the template and review it again.',
  },
  'Coursework must equal attendance + quizzes, max 20': {
    ar: 'أعمال السنة يجب أن تساوي الحضور + الاختبارات، داخل مخصص كل جزء، والمجموع لا يتجاوز 20.',
    en: 'Coursework must equal attendance plus quizzes within each allocation, with a total no greater than 20.',
  },
  'Preview expired or inaccessible': {
    ar: 'انتهت صلاحية المعاينة أو لا تملك صلاحية الوصول إليها. أعد معاينة الملف.',
    en: 'The preview expired or is inaccessible. Preview the file again.',
  },
  'Preview is stale; preview again': {
    ar: 'تغير الكشف أو توزيع الدرجات منذ المعاينة. أعد المعاينة قبل الحفظ.',
    en: 'The sheet or grading scheme changed since preview. Preview again before saving.',
  },
  'No valid rows': {
    ar: 'لا توجد صفوف صالحة للحفظ. راجع الأخطاء وأعد المعاينة.',
    en: 'There are no valid rows to save. Review the errors and preview again.',
  },
  'Coursework split is frozen after entry': {
    ar: 'تقسيم الحضور والاختبارات مقفل بعد بدء رصد أعمال السنة.',
    en: 'The attendance and quiz allocation is frozen after coursework entry starts.',
  },
  'Marks exist. Create a new term scheme; in-place force changes are disabled.': {
    ar: 'توجد درجات مرصودة؛ لا يمكن تغيير حدودها أو خطواتها في نفس النطاق. استخدم توزيعًا جديدًا للفصل المناسب.',
    en: 'Marks already exist; maximums and increments cannot be changed in this scope. Use a new scheme for the appropriate term.',
  },
  'Step cannot exceed the maximum mark': {
    ar: 'خطوة الإدخال يجب ألا تتجاوز الحد الأقصى للدرجة.',
    en: 'The entry increment must not exceed the maximum mark.',
  },
  'At most two decimals are allowed': {
    ar: 'يُسمح بمنزلتين عشريتين على الأكثر.',
    en: 'At most two decimal places are allowed.',
  },
  'Coursework maximum must be 20': {
    ar: 'الحد الأقصى لأعمال السنة ثابت عند 20.',
    en: 'The coursework maximum is fixed at 20.',
  },
  SHEET_NOT_EDITABLE: {
    ar: 'الكشف مقفل أو قيد المراجعة أو معتمد. أعده للمسودة عبر الإجراء المسموح قبل الإدخال.',
    en: 'The sheet is locked, under review or approved. Return it to a draft through an authorized workflow before entry.',
  },
  SCHEME_CHANGED: {
    ar: 'تغير توزيع الدرجات. حدّث البيانات وأعد المعاينة.',
    en: 'The grading scheme changed. Refresh the data and preview again.',
  },
  'File too large': {
    ar: 'حجم الملف يتجاوز الحد المسموح. قلّل حجم الملف ثم أعد المحاولة.',
    en: 'The file exceeds the allowed size. Reduce its size and retry.',
  },
});

Object.assign(ERROR_TRANSLATIONS, {
  'Insufficient permissions': {
    ar: 'ليست لديك الصلاحية المطلوبة لهذه العملية. راجع مسؤول النظام.',
    en: 'You do not have permission for this action. Contact an administrator.',
  },
  'Course not accessible': {
    ar: 'لا يمكنك الوصول إلى هذا المقرر ضمن صلاحياتك الحالية.',
    en: 'This course is outside your current access permissions.',
  },
  'Course is outside your assigned scope': {
    ar: 'هذا المقرر خارج نطاق المقررات أو الفصول المسندة إليك.',
    en: 'This course is outside your assigned course or term scope.',
  },
  'Sheet not found': {
    ar: 'الكشف غير موجود. ارجع إلى قائمة الكشوف وحدّثها.',
    en: 'The sheet was not found. Return to the sheet list and refresh.',
  },
  'Course not found': {
    ar: 'المقرر غير موجود. حدّث قائمة المقررات.',
    en: 'The course was not found. Refresh the course list.',
  },
  'Concurrent entry; refresh the sheet and retry': {
    ar: 'تم تعديل الدرجة بالتزامن بواسطة مستخدم آخر. حدّث الكشف ثم راجع الدرجة وأعد المحاولة.',
    en: 'Another user changed the mark concurrently. Refresh, review the mark and retry.',
  },
  'Sheet is already locked': {
    ar: 'الكشف مقفل بالفعل. حدّث حالته قبل المتابعة.',
    en: 'The sheet is already locked. Refresh its status before continuing.',
  },
  'Sheet is not locked': {
    ar: 'الكشف غير مقفل. حدّث حالته قبل المتابعة.',
    en: 'The sheet is not locked. Refresh its status before continuing.',
  },
  'Component is not enabled for this course': {
    ar: 'هذا المكوّن غير مفعّل لهذا المقرر. راجع توزيع الدرجات.',
    en: 'This component is not enabled for this course. Check the grading scheme.',
  },
  'اعتماد النتيجة النهائية يتطلب صلاحية اعتماد الكنترول النهائي / عميد المعهد (control.final.approve)':
    {
      ar: 'اعتماد النتيجة النهائية يتطلب صلاحية اعتماد الكنترول النهائي أو عميد المعهد.',
      en: 'Final approval requires final Control approval or dean permissions.',
    },
  'اعتماد كشف الكنترول يتطلب صلاحية اعتماد الكنترول (control.sheets.approve)': {
    ar: 'اعتماد الكشف يتطلب صلاحية اعتماد كشوف الكنترول.',
    en: 'Approving the sheet requires Control sheet approval permission.',
  },
  'Material file is missing. Contact the administrator.': {
    ar: 'الملف المادي غير متوفر على الخادم الحالي (قد يكون مرفوعًا على بيئة أخرى أو محذوفًا من التخزين). يرجى إعادة رفع الملف.',
    en: 'The physical file is missing on this server (it may have been uploaded on another environment or removed from storage). Please re-upload the file.',
  },
  'Material file is unavailable': {
    ar: 'الملف غير متاح حالياً للمعاينة أو التحميل. يرجى إعادة رفعه أو مراجعة مسؤول النظام.',
    en: 'This file is currently unavailable for preview or download. Please re-upload it or contact the administrator.',
  },
  'Material file is unavailable for preview': {
    ar: 'الملف غير متاح حالياً للمعاينة.',
    en: 'Material file is currently unavailable for preview.',
  },
  'لم يتم رفع ملف المنهج لهذا المقرر بعد': {
    ar: 'لم يتم رفع ملف المنهج لهذا المقرر بعد.',
    en: 'No syllabus PDF has been uploaded for this course yet.',
  },
  'ملف المنهج غير متوفر حالياً': {
    ar: 'ملف المنهج غير متوفر حالياً.',
    en: 'The syllabus file is currently unavailable.',
  },
});

const LOWERCASE_ERROR_TRANSLATIONS = new Map<string, { ar: string; en: string }>(
  Object.entries(ERROR_TRANSLATIONS).map(([k, v]) => [k.toLowerCase(), v]),
);

const CONTROL_VALIDATION_MESSAGES: Record<string, { ar: string; en: string }> = {
  ADMIN_ENROLLMENT_YEAR: { ar: 'أدخل سنة دراسية متتالية صحيحة، مثل 2026-2027.', en: 'Enter a consecutive academic year, such as 2026-2027.' },
  ADMIN_ENROLLMENT_STUDENT: { ar: 'لم يتم العثور على الطالب. أعد البحث عنه.', en: 'Student not found. Search for the student again.' },
  ADMIN_ENROLLMENT_STALE: { ar: 'تغير تسجيل الطالب. تم تحديث البيانات؛ راجع المواد ثم أعد المحاولة.', en: 'The student registration changed. Review the refreshed courses and retry.' },
  ADMIN_ENROLLMENT_PENDING: { ar: 'التسجيل الحالي معلق أو مرفوض. أنهِ مراجعته من صفحة التسجيل قبل التعديل هنا.', en: 'The registration is pending or rejected. Resolve it on the Registration page before editing here.' },
  ADMIN_ENROLLMENT_COURSE: { ar: 'المادة أو تسجيل الطالب لم يعد موجودًا. حدّث البيانات.', en: 'The course or student registration no longer exists. Refresh the data.' },
  ADMIN_ENROLLMENT_INACTIVE: { ar: 'لا يمكن إضافة مادة لطالب غير نشط. راجع حالة قيده أولًا.', en: 'Courses cannot be added for an inactive student. Review enrollment status first.' },
  ADMIN_ENROLLMENT_TOO_LARGE: { ar: 'يتجاوز عدد المواد المسجلة الحد المسموح. راجع سجل الطالب.', en: 'The registration exceeds the supported course count. Review the student record.' },
  GRACE_MIDTERM_ONLY: { ar: 'درجات الرأفة متاحة للميدترم فقط.', en: 'Grace marks are available for midterm sheets only.' },
  GRACE_ALREADY_APPLIED: { ar: 'أُضيفت الرأفة لهذا الكشف بالفعل؛ لا يمكن إضافتها مرة ثانية.', en: 'Grace marks have already been applied to this sheet and cannot be added again.' },
  GRACE_NOT_APPLIED: { ar: 'لم تُطبّق درجات رأفة على هذا الكشف بعد. ابدأ بإضافة الرأفة أولًا.', en: 'No grace marks have been applied to this sheet yet. Apply initial grace marks first.' },
  GRACE_LEGACY_LOCKED: { ar: 'هذا الكشف يحتوي على رأفة مسجّلة قبل تحديث حفظ الدرجات الأصلية، ولا يمكن تعديلها أو إلغاؤها تلقائيًا. يمكنك تطبيق الرأفة للطلاب الجدد فقط.', en: 'This sheet has legacy grace marks stored before original-mark tracking, so automatic adjustment or reset is unavailable. You can still apply grace marks to newly entered students only.' },
  GRACE_PREVIEW_STALE: { ar: 'تغيرت درجات الكشف أو حالته. أعد تحميل الكشف ومعاينة الزيادة قبل التأكيد.', en: 'The sheet or its marks changed. Reload and preview the addition again before confirming.' },
  GRACE_INVALID_AMOUNT: { ar: 'أدخل زيادة موجبة تتوافق مع خطوة الإدخال ولا تتجاوز الدرجة العظمى للميدترم.', en: 'Enter a positive addition matching the entry increment and not exceeding the midterm maximum.' },
  GRACE_INVALID_MARKS: { ar: 'توجد درجات مكررة أو غير متوافقة مع توزيع الدرجات. راجع الكشف أولًا.', en: 'Some marks are duplicated or do not match the grading scheme. Review the sheet first.' },
  GRACE_NO_CHANGES: { ar: 'لا توجد درجات مرصودة مؤهلة للزيادة. لم تُسجل إضافة رأفة لهذا الكشف.', en: 'No entered marks are eligible for an increase. No grace operation was recorded.' },

  'Special status requires state-management permission': { ar: 'تغيير هذه الحالة يتطلب صلاحية إدارة الحالات الخاصة. السبب اختياري.', en: 'Changing this exam status requires state-management permission. The reason is optional.' },
  'Consolidated report is too large': { ar: 'حجم التقرير المجمع يتجاوز الحد المسموح. راجع نطاق المستوى وعدد المقررات.', en: 'The consolidated report exceeds the supported size. Check the level and course scope.' },
  'Report term must match the open workbook': { ar: 'اختر السنة والترم من قائمة الكنترول ثم افتح الكشف المطلوب قبل تنزيل التقرير.', en: 'Select the year and term in Control and open the matching workbook before downloading the report.' },
  'Select a level for the consolidated report': { ar: 'اختر المستوى الدراسي لتنزيل التقرير المجمع.', en: 'Select a level for the consolidated report.' },
  'Consolidated reports require all-course scope': { ar: 'التقرير المجمع يتطلب صلاحية الوصول لجميع المقررات. يمكنك تنزيل تقرير المادة ضمن نطاقك.', en: 'Consolidated reports require all-course scope. You can download an authorized course report instead.' },
  'Report requires between 1 and 100 level courses': { ar: 'لا توجد مواد مناسبة للمستوى والترم، أو تجاوز عدد المواد 100. راجع إعدادات المقررات.', en: 'No matching level/term courses were found, or the 100-course report limit was exceeded. Check course settings.' },
  'Maximum 10000 students per report': { ar: 'التقرير يدعم حتى 10000 طالب. راجع نطاق المستوى قبل إعادة المحاولة.', en: 'Reports support up to 10,000 students. Check the selected level scope before retrying.' },
  CONTROL_NUMERIC_TEMPLATE_REQUIRED: {
    ar: 'نزّل قالب الرصد الحالي من الكشف ثم أعد رفع الملف. القالب الجديد فيه عمود واحد للدرجة.',
    en: 'Download the current template from this sheet and upload it again. The current template has one mark column.',
  },
  'This sheet only accepts numeric grades': {
    ar: 'هذا الكشف يقبل درجات رقمية فقط',
    en: 'This sheet only accepts numeric grades',
  },
  CONTROL_IMPORT_EMPTY: {
    ar: 'الملف لا يحتوي على صفوف طلاب. قد يكون كشف الدرجات الناقصة فارغًا لأن الرصد مكتمل. نزّل الكشف الكامل، وعدّل الدرجة في ورقة الرصد ثم أعد رفعه.',
    en: 'This file has no student rows. A missing-grades export can be empty when entry is complete. Download the full workbook, edit its entry worksheet, then upload again.',
  },
  CONTROL_IMPORT_FILE_EXPIRED: {
    ar: 'انتهت صلاحية معاينة الملف. أعد رفعه للمعاينة، والدفعات التي حُفظت تظل محفوظة.',
    en: 'The file preview expired. Upload the file again to preview it. Saved batches remain saved.',
  },
  SCHEME_FROZEN: {
    ar: 'لا يمكن تغيير الدرجة العظمى أو خطوة الإدخال أو تفعيل مكوّن بعد رصد درجاته. احتفظ بالإعدادات الحالية، أو استخدم فصلًا جديدًا. لتصحيح بيانات التجربة يستطيع admin تصفير المقرر أولًا؛ لا يكفي فك قفل الكشف.',
    en: 'Maximums, increments and enabled state cannot change after marks exist for that component. Keep the current settings or use a new term. Admin can reset test data first; unlocking the sheet alone does not unfreeze its scheme.',
  },
  COURSEWORK_SPLIT_FROZEN: {
    ar: 'توزيع الحضور والاختبارات مجمّد بعد بدء رصد أعمال السنة. لا يمكن تعديل التقسيم قبل تصفير بيانات التجربة بواسطة admin أو استخدام فصل جديد.',
    en: 'The attendance/quiz allocation is frozen after coursework entry. Admin must reset test data first, or use a new term.',
  },
  CONTROL_RESET_BUSY: {
    ar: 'التصفير مؤجل لأن تحديث السجل الأكاديمي أو الإشعارات جارٍ الآن. لم تُصفّر بيانات المقرر. انتظر انتهاء المعالجة ثم أعد المحاولة؛ لا تغيّر توزيع الدرجات ولا تسحب النسخة لتجاوز هذا التعارض.',
    en: 'Reset is temporarily blocked while academic records or notifications are being processed. No course data was reset. Wait for processing to finish, then retry; changing the scheme or withdrawing a release does not bypass this conflict.',
  },
  CONTROL_RESET_CONFIRMATION_REQUIRED: {
    ar: 'اكتب كود المقرر المحدد تمامًا وأدخل سببًا واضحًا للتصفير.',
    en: 'Type the selected course code exactly and supply a clear reset reason.',
  },
};

function localizeErrorMessage(rawMsg: string): string {
  if (typeof window === 'undefined') return rawMsg;
  const isEn = window.location.pathname.startsWith('/en');
  const cleanMsg = rawMsg.replace(/^\.+|\.+$/g, '').trim();
  const guidance = CONTROL_VALIDATION_MESSAGES[cleanMsg];
  if (guidance) return isEn ? guidance.en : guidance.ar;
  const markRule = /^Mark rule: (\w+); max=([\d.]+); step=([\d.]+)$/.exec(cleanMsg);
  if (markRule) {
    const reasons: Record<string, [string, string]> = {
      negative: ['الدرجة لا تقبل القيم السالبة.', 'Negative marks are not allowed.'],
      above_max: ['الدرجة تتجاوز الحد الأقصى.', 'The mark exceeds the maximum.'],
      off_step: ['الدرجة لا تطابق خطوة الإدخال.', 'The mark does not match the entry increment.'],
      too_many_decimals: ['الدرجة تقبل منزلتين عشريتين فقط.', 'Use at most two decimal places.'],
      not_a_number: ['أدخل درجة رقمية صحيحة.', 'Enter a valid numeric mark.'],
    };
    return (reasons[markRule[1]]?.[isEn ? 1 : 0] ?? '') + (isEn ? ` Maximum: ${markRule[2]}; increment: ${markRule[3]}.` : ` الحد الأقصى: ${markRule[2]}؛ خطوة الإدخال: ${markRule[3]}.`);
  }
  if (cleanMsg === 'Score must be blank for this status') return isEn ? 'Clear the numeric mark for this exam status. Absent/banned accept blank or zero.' : 'امسح الدرجة الرقمية لهذه الحالة. الغائب والمحروم يقبلان خانة فارغة أو صفرًا.';
  if (cleanMsg === 'A present status requires a numeric score') return isEn ? 'A present student needs a numeric mark, including zero. Leave both mark and status blank to skip an unentered row.' : 'حالة حاضر تتطلب درجة رقمية، حتى لو صفرًا. لتجاهل صف لم يُرصد، اترك الدرجة والحالة فارغتين.';
  if (/^courseworkAttendanceMax\b/.test(cleanMsg))
    return isEn
      ? 'Attendance allocation must be between 0 and 20, with at most two decimal places. Quizzes receive the remainder of the coursework total.'
      : 'مخصص الحضور يجب أن يكون بين صفر و20 وبمنزلتين عشريتين على الأكثر؛ يخصص الباقي للاختبارات ضمن أعمال السنة.';
  if (/^courseworkAttendanceMax\b/.test(cleanMsg))
    return isEn
      ? 'Attendance allocation must be between 0 and 20, with at most two decimal places. Quizzes receive the remainder of the coursework total.'
      : 'مخصص الحضور يجب أن يكون بين صفر و20 وبمنزلتين عشريتين على الأكثر؛ يخصص الباقي للاختبارات ضمن أعمال السنة.';
  if (cleanMsg === 'Reconciliation is running; retry the reset shortly')
    return localizeErrorMessage('CONTROL_RESET_BUSY');
  const row = /^Row (\d+): (.+)$/.exec(cleanMsg);
  if (row) return (isEn ? 'Row ' : 'الصف ') + row[1] + ': ' + localizeErrorMessage(row[2]);
  const formula = /^Formula in row (\d+)$/.exec(cleanMsg);
  if (formula)
    return isEn
      ? 'Formula in row ' + formula[1] + '. Replace formulas with values.'
      : 'توجد معادلة في الصف ' + formula[1] + '. استبدل المعادلات بقيم ثابتة.';
  const duplicate = /^Duplicate student in file at row (\d+)$/.exec(cleanMsg);
  if (duplicate)
    return (
      (isEn ? 'Duplicate student in file at row ' : 'طالب مكرر داخل الملف في الصف ') + duplicate[1]
    );
  if (/^components\.\d+\./.test(cleanMsg))
    return isEn
      ? 'Invalid grading component settings. Check maximums, increments and enabled components, then refresh if needed.'
      : 'إعدادات توزيع الدرجات غير صالحة. راجع الحدود وخطوات الإدخال والمكوّنات المفعلة، ثم حدّث الصفحة عند الحاجة.';
  const entry =
    ERROR_TRANSLATIONS[cleanMsg] ?? LOWERCASE_ERROR_TRANSLATIONS.get(cleanMsg.toLowerCase());
  if (entry) {
    return isEn ? entry.en : entry.ar;
  }
  if (cleanMsg.toLowerCase().startsWith('uploaded file is too large')) {
    return isEn ? cleanMsg : 'حجم الملف المرفوع يتجاوز الحد الأقصى المسموح به (10 ميجابايت)';
  }
  return cleanMsg || rawMsg;
}

export function getApiErrorMessage(error: unknown, fallback = 'Something went wrong') {
  const payload = getErrorPayload(error);

  if (payload) {
    const typedPayload = payload as ApiErrorPayload;
    const message = typedPayload.message;
    const details = typedPayload.details;
    if (typedPayload.code && CONTROL_VALIDATION_MESSAGES[typedPayload.code])
      return localizeErrorMessage(typedPayload.code);
    if (
      (typedPayload.code === 'RESULT_INCOMPLETE' || message === 'RESULT_INCOMPLETE') &&
      details &&
      typeof details === 'object' &&
      typeof details.rosterSize === 'number'
    ) {
      const isEn = typeof window !== 'undefined' && window.location.pathname.startsWith('/en');
      const rosterSize = details.rosterSize;
      const enteredCount = typeof details.enteredCount === 'number' ? details.enteredCount : 0;
      const missingCount =
        typeof details.missingCount === 'number'
          ? details.missingCount
          : Math.max(0, rosterSize - enteredCount);
      const invalidCount = typeof details.invalidCount === 'number' ? details.invalidCount : 0;
      if (invalidCount > 0) return localizeErrorMessage('CONTROL_INVALID_MARKS');
      if (isEn) {
        return `${enteredCount} of ${rosterSize} registered students recorded (${missingCount} unentered). Confirm that blanks may remain to continue.`;
      }
      return `تم رصد ${enteredCount} من أصل ${rosterSize} طالبًا (${missingCount} بدون رصد). أكّد المتابعة بالخانات الفارغة.`;
    }
    if (Array.isArray(message)) {
      return message.map(localizeErrorMessage).join('، ');
    }
    if (message && typeof message === 'string') {
      const cleaned = message.replace(/^\.+|\.+$/g, '').trim();
      if (
        cleaned.toLowerCase() === 'internal server error' &&
        fallback &&
        fallback !== 'Something went wrong'
      ) {
        return localizeErrorMessage(fallback);
      }
      return localizeErrorMessage(message);
    }
  }

  return localizeErrorMessage(fallback);
}
