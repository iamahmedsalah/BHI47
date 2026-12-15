import { EXAM_PERFORMANCE_ROUTES } from '@student-portal/shared';
import { Card } from '@/components/ui/card';
import type { MetricsSummaryResponse } from './api';

const groups = [
  {
    title: ['تسجيل الدخول', 'Sign-in'],
    rows: [
      ['studentLogin', 'دخول الطالب', 'Student sign-in'],
      ['staffLogin', 'دخول الإدارة والموظفين', 'Staff and admin sign-in'],
    ],
  },
  {
    title: ['الاختبارات', 'Quizzes'],
    rows: [
      ['quizList', 'قائمة الاختبارات', 'Quiz list'],
      ['quizStart', 'بدء المحاولة أو استئنافها', 'Start or resume'],
      ['quizDraft', 'حفظ المسودة', 'Save draft'],
      ['quizStatus', 'فحص حالة المحاولة', 'Attempt status'],
      ['quizSubmit', 'التسليم', 'Submit'],
      ['quizReceipt', 'إيصال التسليم', 'Submission receipt'],
      ['quizActivity', 'إشارات المحاولة', 'Attempt activity'],
    ],
  },
] as const;

function milliseconds(value?: number | null) {
  return value == null ? '—' : `${Math.round(value)} ms`;
}

export function ExamPerformance({ data, isAr }: { data: MetricsSummaryResponse; isAr: boolean }) {
  const traffic = data.traffic;
  if (!traffic) return null;
  const routes = new Map(traffic.routes.map((row) => [row.route, row]));
  const number = new Intl.NumberFormat(isAr ? 'ar-EG' : 'en', { maximumFractionDigits: 0 });
  const queue = data.quizQueue;

  return (
    <Card className="space-y-4 p-4">
      <div>
        <h2 className="font-semibold">{isAr ? 'أداء الدخول والاختبارات' : 'Sign-in and quiz performance'}</h2>
        <p className="text-xs text-muted-foreground">
          {traffic.source === 'prometheus'
            ? 'Prometheus'
            : isAr ? 'عملية API الحالية' : 'Current API process'}
          {' · '}<bdi>{traffic.window}</bdi>
          {' · '}{isAr ? 'الأزمنة المئوية تقديرية' : 'Percentiles are estimates'}
        </p>
      </div>
      {groups.map(({ title, rows }) => (
        <section key={title[1]} className="space-y-2">
          <h3 className="text-sm font-semibold">{title[isAr ? 0 : 1]}</h3>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map(([key, ar, en]) => {
              const stats = routes.get(EXAM_PERFORMANCE_ROUTES[key]);
              const statuses = stats?.statusCounts;
              const countGroup = (prefix: string) => Object.entries(statuses ?? {})
                .reduce((sum, [code, count]) => code.startsWith(prefix) ? sum + count : sum, 0);
              return (
                <div key={key} className="min-w-0 rounded-xl border border-border p-3">
                  <h4 className="text-sm font-medium">{isAr ? ar : en}</h4>
                  <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground">{isAr ? 'العينات' : 'Samples'}</dt>
                      <dd>{number.format(stats?.totalRequests ?? 0)}</dd>
                    </div>
                    <div><dt className="text-muted-foreground">p95</dt><dd><bdi>{milliseconds(stats?.p95LatencyMs)}</bdi></dd></div>
                    <div><dt className="text-muted-foreground">p99</dt><dd><bdi>{milliseconds(stats?.p99LatencyMs)}</bdi></dd></div>
                  </dl>
                  {statuses && (
                    <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" dir="ltr">
                      <li>2xx {number.format(countGroup('2'))}</li>
                      <li>401 {number.format(statuses['401'] ?? 0)}</li>
                      <li>429 {number.format(statuses['429'] ?? 0)}</li>
                      <li>5xx {number.format(countGroup('5'))}</li>
                    </ul>
                  )}
                  {!!stats?.stages?.length && (
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer text-primary">{isAr ? 'أزمنة المراحل' : 'Stage timings'}</summary>
                      <ul className="mt-2 space-y-1 font-mono" dir="ltr">
                        {stats.stages.map(({ name, count, p95LatencyMs }) => (
                          <li key={name} className="flex flex-wrap justify-between gap-x-2">
                            <span className="break-all">{name}</span>
                            <span>p95 {milliseconds(p95LatencyMs)} · n={number.format(count)}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
      <section className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <h3 className="font-semibold">{isAr ? 'طابور التسليم الاحتياطي' : 'Backup submission queue'}</h3>
        {queue ? (
          <>
            <span>{isAr ? 'منتظرة' : 'Waiting'} {number.format(queue.counts.wait ?? 0)}</span>
            <span>{isAr ? 'قيد التنفيذ' : 'Active'} {number.format(queue.counts.active ?? 0)}</span>
            <span>{isAr ? 'عمر أقدم مهمة جاهزة' : 'Oldest waiting job'} <bdi>{milliseconds(queue.oldestWaitingMs)}</bdi></span>
          </>
        ) : <span className="text-muted-foreground">{isAr ? 'القياس غير متاح' : 'Queue measurement unavailable'}</span>}
      </section>
    </Card>
  );
}
