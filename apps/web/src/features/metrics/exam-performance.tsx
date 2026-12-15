import { EXAM_PERFORMANCE_ROUTES } from '@student-portal/shared';
import { Activity, ChevronDown, ClipboardList, Download, Gauge, Layers, ListChecks, LogIn, Save, Send, Timer, UserRound, UsersRound } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { exportMetricsToCsv } from '@/lib/export-utils';
import { latencyTone, type HttpTraffic, type MetricsSummaryResponse } from './api';

const groups = [
  {
    kind: 'sign-in',
    title: ['تسجيل الدخول', 'Sign-in'],
    icon: LogIn,
    rows: [
      ['studentLogin', 'دخول الطالب', 'Student sign-in', UserRound],
      ['staffLogin', 'دخول الإدارة والموظفين', 'Staff and admin sign-in', UsersRound],
    ],
  },
  {
    kind: 'quiz',
    title: ['الاختبارات', 'Quizzes'],
    icon: ClipboardList,
    rows: [
      ['quizList', 'قائمة الاختبارات', 'Quiz list', ListChecks],
      ['quizStart', 'بدء المحاولة أو استئنافها', 'Start or resume', Timer],
      ['quizDraft', 'حفظ المسودة', 'Save draft', Save],
      ['quizStatus', 'فحص حالة المحاولة', 'Attempt status', Gauge],
      ['quizSubmit', 'التسليم', 'Submit', Send],
      ['quizReceipt', 'إيصال التسليم', 'Submission receipt', ClipboardList],
      ['quizActivity', 'إشارات المحاولة', 'Attempt activity', Activity],
    ],
  },
] as const;

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const examRoutes = new Set<string>(Object.values(EXAM_PERFORMANCE_ROUTES));
const chipClass = 'rounded-squircle px-2 py-0.5 font-mono text-[11px]';
const metaClass = 'border-border/70 bg-secondary/40 text-muted-foreground';
const windowClass = 'border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300';

function milliseconds(value?: number | null) {
  return value == null ? '—' : `${Math.round(value)} ms`;
}

function exportPerformance(data: MetricsSummaryResponse, traffic: HttpTraffic, routes: HttpTraffic['routes']) {
  const timestamp = data.timestamp;
  const end = Date.parse(timestamp);
  const start = end - traffic.observedSeconds * 1000;
  const base = { window: traffic.window, source: traffic.source };
  const rows = routes.flatMap(({ route, totalRequests, p95LatencyMs, p99LatencyMs, statusCounts, stages }) => [
    {
      ...base, timestamp, type: 'route', route, count: totalRequests, p95LatencyMs, p99LatencyMs,
      statuses: statusCounts ? JSON.stringify(statusCounts) : undefined,
    },
    ...(stages ?? []).map(({ name, count, p95LatencyMs }) => ({
      ...base, timestamp, type: 'stage', route, stage: name, count, p95LatencyMs,
    })),
  ]);
  const traces = (data.recentSlowRequests ?? []).flatMap((trace) => {
    const route = [trace.method, trace.route].join(' ');
    const time = Date.parse(trace.timestamp);
    if (!examRoutes.has(route) || !(time >= start && time <= end)) return [];
    return [{
      ...base, timestamp: trace.timestamp, source: 'process', type: 'slow-request', route,
      statuses: trace.status, durationMs: trace.durationMs,
      databaseOperations: trace.databaseOperations, databaseMs: trace.summedDatabaseMs,
    }];
  });
  const filename = ['exam-performance', traffic.window, timestamp.slice(0, 10)].join('-') + '.csv';
  const columns = [
    'window', 'source', 'timestamp', 'type', 'route', 'stage', 'count', 'p95LatencyMs',
    'p99LatencyMs', 'statuses', 'durationMs', 'databaseOperations', 'databaseMs',
  ].map((key) => ({ key, header: key }));
  exportMetricsToCsv([...rows, ...traces], filename, columns);
}

export function ExamPerformance({ data, isAr }: { data: MetricsSummaryResponse; isAr: boolean }) {
  const traffic = data.traffic;
  if (!traffic) return null;
  const examStats = traffic.routes.filter(({ route }) => examRoutes.has(route));
  const routes = new Map(examStats.map((row) => [row.route, row]));
  const queue = data.quizQueue;

  return (
    <Card
      dir={isAr ? 'rtl' : 'ltr'}
      role="region"
      aria-labelledby="exam-performance-title"
      className="@container space-y-5 rounded-2xl border-border/70 bg-card/45 p-4 shadow-lg backdrop-blur-sm sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3.5">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Activity aria-hidden="true" className="size-4 shrink-0 text-teal-500 dark:text-teal-400" />
            <h2 id="exam-performance-title" className="text-sm font-bold text-foreground">
              {isAr ? 'رصد أداء تسجيل الدخول والاختبارات' : 'Sign-in and quiz performance'}
            </h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline" className={cn(chipClass, windowClass)}>
              {isAr ? 'النافذة الزمنية' : 'Window'} <bdi dir="ltr" className="ms-1 font-bold">{traffic.window}</bdi>
            </Badge>
            <Badge variant="outline" className={cn(chipClass, metaClass)}>
              {traffic.source === 'prometheus' ? 'Prometheus' : isAr ? 'عملية API الحالية' : 'Current API process'}
            </Badge>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11 text-xs"
          disabled={!examStats.length}
          onClick={() => {
            try {
              exportPerformance(data, traffic, examStats);
            } catch {
              toast.error(isAr ? 'تعذّر تنزيل سجل الأداء' : 'Could not download the performance log');
            }
          }}
        >
          <Download aria-hidden="true" />
          {isAr ? 'تنزيل سجل الأداء CSV' : 'Download performance log CSV'}
        </Button>
      </div>
      <div className="grid items-start gap-4 @5xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] @5xl:grid-rows-[auto_1fr]">
        {groups.map(({ kind, title, rows, icon: GroupIcon }) => {
          const isQuiz = kind === 'quiz';
          return (
            <section key={kind} className={cn(
              'min-w-0 space-y-4 rounded-xl border border-border/60 bg-secondary/15 p-4',
              isQuiz ? '@5xl:col-start-2 @5xl:row-span-2 @5xl:row-start-1' : '@5xl:col-start-1 @5xl:row-start-1',
            )}>
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <GroupIcon aria-hidden="true" className="size-4 text-muted-foreground" />
                {title[isAr ? 0 : 1]}
              </h3>
              <div className={cn('grid gap-3', isQuiz
                ? '@lg:grid-cols-2 @7xl:grid-cols-3'
                : '@lg:grid-cols-2 @5xl:grid-cols-1')}>
                {rows.map(([key, ar, en, Icon]) => {
                  const stats = routes.get(EXAM_PERFORMANCE_ROUTES[key]);
                  const statuses = stats?.statusCounts;
                  const countGroup = (prefix: string) => Object.entries(statuses ?? {})
                    .reduce((sum, [code, count]) => code.startsWith(prefix) ? sum + count : sum, 0);
                  return (
                    <div key={key} className={cn(
                      'min-w-0 space-y-3 rounded-xl border border-border/60 bg-secondary/30 p-3',
                      key === 'quizActivity' && '@lg:col-span-full @lg:grid @lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] @lg:items-center @lg:gap-3 @lg:space-y-0',
                    )}>
                      <h4 className="flex items-center gap-2.5 text-sm font-bold text-foreground">
                        <span className="shrink-0 rounded-squircle bg-teal-500/15 p-2 text-teal-700 dark:text-teal-400">
                          <Icon aria-hidden="true" className="size-4" />
                        </span>
                        {isAr ? ar : en}
                      </h4>
                      <dl className={cn('grid grid-cols-3 gap-2 border-t border-border/60 pt-2.5 text-xs',
                        key === 'quizActivity' && '@lg:border-t-0 @lg:pt-0')}>
                        <div>
                          <dt className="text-muted-foreground">{isAr ? 'الطلبات' : 'Requests'}</dt>
                          <dd className="mt-0.5 font-mono text-base font-black"><bdi dir="ltr">{number.format(stats?.totalRequests ?? 0)}</bdi></dd>
                        </div>
                        {([['p95', stats?.p95LatencyMs], ['p99', stats?.p99LatencyMs]] as const).map(([label, ms]) => (
                          <div key={label}>
                            <dt className="font-mono text-muted-foreground"><bdi dir="ltr">{label}</bdi></dt>
                            <dd className="mt-1">
                              <bdi dir="ltr" className={cn('inline-block break-words', chipClass, ms == null ? ['border', metaClass] : latencyTone(ms, 100, 500))}>
                                {milliseconds(ms)}
                              </bdi>
                            </dd>
                          </div>
                        ))}
                      </dl>
                      {statuses && (
                        <ul className="flex flex-wrap gap-1.5" aria-label={isAr ? 'رموز استجابة HTTP' : 'HTTP response codes'}>
                          {([
                            ['2xx', countGroup('2'), 'border-teal-500/25 bg-teal-500/10 text-teal-700 dark:text-teal-300'],
                            ['401', statuses['401'] ?? 0, 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'],
                            ['429', statuses['429'] ?? 0, 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'],
                            ['5xx', countGroup('5'), 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'],
                          ] as const).map(([label, count, tone]) => (
                            <li key={label} dir="ltr" className={cn('border', chipClass, count > 0 ? tone : metaClass)}>
                              {label} {number.format(count)}
                            </li>
                          ))}
                        </ul>
                      )}
                      {!!stats?.stages?.length && (
                        <details className="group border-t border-border/60 pt-1 text-xs">
                          <summary className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-squircle text-primary focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                            <ChevronDown aria-hidden="true" className="size-3.5 group-open:rotate-180" />
                            {isAr ? 'أزمنة المراحل' : 'Stage timings'}
                          </summary>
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
          );
        })}
        <section className="min-w-0 space-y-3 rounded-xl border border-border/60 bg-secondary/15 p-4 text-xs @5xl:col-start-1 @5xl:row-start-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <Layers aria-hidden="true" className="size-4 text-teal-500 dark:text-teal-400" />
            {isAr ? 'طابور تسليم الاختبارات وتصحيحها' : 'Quiz submission and grading queue'}
          </h3>
          <dl className="grid grid-cols-2 gap-3">
            {([
              [isAr ? 'بانتظار التصحيح' : 'Pending grading', data.academic?.pendingQuizAttempts],
              [isAr ? 'عمر أقدم تسليم معلق' : 'Oldest pending submission', milliseconds(data.academic?.oldestPendingQuizMs)],
              [isAr ? 'مهام منتظرة' : 'Waiting jobs', queue ? (queue.counts.wait ?? 0) : null],
              [isAr ? 'مهام قيد التنفيذ' : 'Active jobs', queue ? (queue.counts.active ?? 0) : null],
              [isAr ? 'عمر أقدم مهمة جاهزة' : 'Oldest waiting job', milliseconds(queue?.oldestWaitingMs)],
            ] as const).map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-squircle border border-border/60 bg-secondary/30 p-3 last:col-span-full">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="mt-1 font-mono font-bold tabular-nums">
                  <bdi dir="ltr">{typeof value === 'number' ? number.format(value) : value ?? '—'}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          {!queue && <p className="text-muted-foreground">{isAr ? 'قياس الطابور غير متاح' : 'Queue measurement unavailable'}</p>}
        </section>
      </div>
    </Card>
  );
}
