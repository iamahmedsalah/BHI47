export const EXAM_PERFORMANCE_ROUTES = {
  studentLogin: 'POST /api/auth/student/login',
  staffLogin: 'POST /api/auth/admin/login',
  quizList: 'GET /api/students/me/quizzes',
  quizStart: 'POST /api/students/me/quizzes/:id/start',
  quizDraft: 'POST /api/students/me/quizzes/:id/save-draft',
  quizStatus: 'GET /api/students/me/quizzes/:id/attempt-status',
  quizSubmit: 'POST /api/students/me/quizzes/:id/submit',
  quizReceipt: 'GET /api/students/me/quizzes/:id/submission',
  quizActivity: 'POST /api/students/me/quizzes/:id/activity',
} as const;

export const OBSERVE_EXAM_ROUTES = [
  EXAM_PERFORMANCE_ROUTES.studentLogin,
  EXAM_PERFORMANCE_ROUTES.quizList,
  EXAM_PERFORMANCE_ROUTES.quizStart,
  EXAM_PERFORMANCE_ROUTES.quizDraft,
  EXAM_PERFORMANCE_ROUTES.quizSubmit,
  EXAM_PERFORMANCE_ROUTES.quizReceipt,
] as const;

export const EXAM_STAGE_ROUTES = [
  EXAM_PERFORMANCE_ROUTES.studentLogin,
  EXAM_PERFORMANCE_ROUTES.staffLogin,
  EXAM_PERFORMANCE_ROUTES.quizStart,
  EXAM_PERFORMANCE_ROUTES.quizDraft,
  EXAM_PERFORMANCE_ROUTES.quizSubmit,
] as const;

const observeExamRoutes = new Set<string>(OBSERVE_EXAM_ROUTES);

export function observeExamRoute(method: string, path: string) {
  const template = path.split(/[?#]/, 1)[0]
    .replace(/(?<=\/quizzes\/)[a-f0-9]{24}(?=\/)/i, ':id');
  const route = `${method.toUpperCase()} ${template}`;
  return observeExamRoutes.has(route) ? route : undefined;
}

export function observeStagingOrigin(value?: string) {
  const match = /^(https?):\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([1-9]\d{0,4}))?$/.exec(value ?? '');
  if (!match) return;
  const [, scheme, host, port] = match;
  if (host === 'bhi47.app' || host === 'www.bhi47.app' || Number(port) > 65535) return;
  if (scheme === 'https' || host === '127.0.0.1') return value;
}
