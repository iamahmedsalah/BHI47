'use client';
import { Picker, Delivery, inputClass } from './notification-controls';
import { DatePicker } from '@/components/ui/date-picker';
import { SlidersHorizontal, RotateCcw, Search } from 'lucide-react';
import { useTableState } from '@/hooks/use-table-state';
import { RetryState } from '@/components/ui/retry-state';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations, useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { getLocalizedNotification, listAdminNotifications } from '@/lib/features/notifications';
import { queryKeys } from '@/lib/query-keys';
import { useAuth } from '@/providers/auth-provider';
import { PERMISSIONS } from '@student-portal/shared';

const initial = {
  channel: '',
  search: '',
  target: '',
  kind: '',
  read: '',
  delivery: '',
  date: '',
};
type Filters = typeof initial;

export function useHistoryTable() {
  return useTableState({ defaultFilters: initial, shallow: true });
}
export function useStudentNotificationHistory(table?: ReturnType<typeof useHistoryTable>) {
  const { user } = useAuth();
  const [local, setLocal] = useState(initial);
  const filters = table?.filters || local;
  const [localPage, setLocalPage] = useState(1);
  const page = table?.page || localPage;
  const setPage = table?.setPage || setLocalPage;
  const [search, setSearch] = useState(filters.search);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(filters.search.trim()), 250);
    return () => clearTimeout(timer);
  }, [filters.search]);
  const params = {
    ...Object.fromEntries(
      Object.entries({
        ...filters,
        target: filters.target === 'everyone' ? 'all' : filters.target,
        search,
      }).filter(([, v]) => v),
    ),
    page,
    limit: 20,
  };
  const query = useQuery({
    queryKey: [...queryKeys.notifications.adminList, user?._id, params],
    queryFn: ({ signal }) => listAdminNotifications(params, signal),
    enabled:
      user?.role === 'admin' ||
      Boolean(user?.permissions?.includes(PERMISSIONS.NOTIFICATIONS_READ)),
  });
  return {
    query,
    filters,
    page,
    setPage,
    reset: () => {
      if (table) table.setFilters(initial, '', { resetPage: true });
      else {
        setLocal(initial);
        setLocalPage(1);
      }
    },
    change: (key: keyof Filters, value: string) => {
      if (table) table.setFilters({ [key]: value }, undefined, { resetPage: true });
      else {
        setLocalPage(1);
        setLocal((prev) => ({ ...prev, [key]: value }));
      }
    },
  };
}

type HistoryProps = {
  history: ReturnType<typeof useStudentNotificationHistory>;
};

export function HistoryFilters({ history: { filters, change, reset } }: HistoryProps) {
  const ar = useLocale() === 'ar';
  const t = useTranslations('notifications');
  const [open, setOpen] = useState(false);
  const active = Object.values(filters).filter(Boolean).length;
  const selectors: [keyof Filters, string, Record<string, string>][] = [
    [
      'target',
      ar ? 'كل المستلمين' : 'All audiences',
      {
        student: t('target_student'),
        level: t('target_level'),
        everyone: t('target_all'),
        course: ar ? 'طلاب مقرر' : 'Course roster',
      },
    ],
    [
      'kind',
      ar ? 'كل الأنواع' : 'All types',
      {
        results: ar ? 'النتائج' : 'Results',
        quiz: ar ? 'الاختبارات' : 'Quizzes',
        other: ar ? 'أخرى' : 'Other',
      },
    ],
    [
      'channel',
      ar ? 'القناة' : 'Channel',
      {
        portal: ar ? 'داخل البوابة' : 'Portal',
        push: ar ? 'الموبايل' : 'Mobile',
        email: ar ? 'البريد الجامعي' : 'Email',
      },
    ],
    [
      'delivery',
      ar ? 'حالة الموبايل' : 'Push status',
      {
        sent: t('status_sent'),
        queued: t('status_queued'),
        pending: t('status_pending'),
        failed: t('status_failed'),
        skipped: ar ? 'بدون إشعار دفع' : 'Push skipped',
      },
    ],
    [
      'read',
      ar ? 'حالة القراءة' : 'Read status',
      { read: ar ? 'تمت القراءة' : 'Read', unread: ar ? 'لم يُقرأ' : 'Unread' },
    ],
  ];
  return (
    <div className="@container space-y-2">
      <div className="flex gap-2 items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-3 top-3.5 size-4 text-muted-foreground" />
          <input
            className={inputClass + ' ps-9'}
            type="search"
            maxLength={100}
            value={filters.search}
            aria-label={ar ? 'بحث' : 'Search'}
            placeholder={ar ? 'اسم الطالب أو الكود أو نص الإشعار' : 'Student, code or message'}
            onChange={(e) => change('search', e.target.value)}
          />
        </div>
        <Button
          variant="outline"
          className="min-h-11"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <SlidersHorizontal className="size-4" />
          {ar ? 'تصفية' : 'Filters'} {active || ''}
        </Button>
        {!!active && (
          <Button
            variant="outline"
            className="min-h-11"
            aria-label={ar ? 'مسح الفلاتر' : 'Reset filters'}
            onClick={reset}
          >
            <RotateCcw className="size-4" />
          </Button>
        )}
      </div>
      {open && (
        <div className="grid grid-cols-1 gap-2 @[260px]:grid-cols-2 @2xl:grid-cols-3 @5xl:grid-cols-6">
          {selectors.map(([key, label, options]) => (
            <Picker
              key={key}
              label={label}
              value={filters[key]}
              options={options}
              change={(v) => change(key, v)}
            />
          ))}
          <DatePicker
            popupClassName="notification-theme z-[150]"
            locale={ar ? 'ar' : 'en'}
            value={filters.date}
            onChange={(v) => change('date', v)}
          />
        </div>
      )}
    </div>
  );
}

export function HistoryPages({ history: { query, page, setPage } }: HistoryProps) {
  const ar = useLocale() === 'ar';
  if (page === 1 && (!query.data || query.data.totalPages <= 1)) return null;
  return (
    <div className="flex items-center justify-center gap-3 text-xs">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
        {ar ? 'السابق' : 'Previous'}
      </Button>
      <bdi>
        {page} / {query.data?.totalPages ?? '—'}
      </bdi>
      <Button
        variant="outline"
        size="sm"
        disabled={!query.data || page >= query.data.totalPages}
        onClick={() => setPage(page + 1)}
      >
        {ar ? 'التالي' : 'Next'}
      </Button>
    </div>
  );
}

export function StudentNotificationHistory() {
  const history = useStudentNotificationHistory();
  const { query } = history;
  const ar = useLocale() === 'ar';
  const t = useTranslations('notifications');
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pe-1">
      <HistoryFilters history={history} />
      {query.isLoading ? (
        <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : query.isError ? (
        <RetryState
          compact
          error={query.error}
          retrying={query.isFetching}
          message={ar ? 'تعذّر تحميل سجل إشعارات الطلاب' : 'Could not load student notifications'}
          onRetry={() => query.refetch()}
        />
      ) : !query.data?.items.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {ar ? 'لا توجد إشعارات مطابقة' : 'No matching notifications'}
        </p>
      ) : (
        query.data.items.map((item) => {
          const { title, body } = getLocalizedNotification(item, ar);
          return (
            <article
              key={item._id}
              className="space-y-2 rounded-xl border bg-background/50 p-3 text-start text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong>
                  {item.targetType === 'student' ? (
                    <>
                      {item.targetStudentId?.name}{' '}
                      <bdi className="text-primary">{item.targetStudentId?.studentCode}</bdi>
                    </>
                  ) : (
                    <>
                      {item.targetType === 'course'
                        ? item.courseLabel
                        : t('target_' + item.targetType)}{' '}
                      {item.targetLevel}
                    </>
                  )}
                </strong>
                <time className="text-muted-foreground" dateTime={item.createdAt}>
                  {new Date(item.createdAt).toLocaleString(ar ? 'ar-EG' : 'en-GB', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                    timeZone: 'Africa/Cairo',
                  })}
                </time>
              </div>
              <h3 className="text-sm font-semibold">{title}</h3>
              <p className="line-clamp-2 text-muted-foreground">{body}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                {item.meta?.deliveryChannel === 'in-app' ||
                (item.channels && !item.channels.includes('push')) ? (
                  <span>
                    {item.channels?.includes('email')
                      ? ar
                        ? 'البريد'
                        : 'Email'
                      : ar
                        ? 'داخل البوابة'
                        : 'Portal'}
                  </span>
                ) : (
                  <Delivery status={item.deliveryStatus} />
                )}
                <span>
                  {t('readCount')} · {item.readCount ?? 0}
                </span>
              </div>
            </article>
          );
        })
      )}
      <HistoryPages history={history} />
    </div>
  );
}
