'use client';
import { useLocale } from 'next-intl';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCheck,
  Mail,
  MailOpen,
  ChevronLeft,
  ChevronRight,
  Monitor,
  Smartphone,
  Clock3,
  CircleCheck,
  CircleX,
  MinusCircle,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import api, { type PaginatedResponse, getApiErrorMessage } from '@/lib/api';
import { useAuth } from '@/providers/auth-provider';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from '@/components/ui/select';
export const base = '/admin/notifications';
export const inputClass =
  'min-h-11 w-full min-w-0 rounded-squircle border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary';
export const panel = 'min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5';
export const dateText = (s: string, ar: boolean) =>
  new Date(s).toLocaleString(ar ? 'ar-EG' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  });
export function Picker({
  label,
  value,
  options,
  change,
  disabled = false,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  change: (v: string) => void;
  disabled?: boolean;
}) {
  const ar = useLocale() === 'ar';
  return (
    <Select
      value={value || '__empty'}
      onValueChange={(v) => change(v === '__empty' ? '' : v)}
      disabled={disabled}
    >
      <SelectTrigger
        className="min-h-11 min-w-0 w-full rounded-squircle border-border bg-background text-foreground"
        aria-label={label}
      >
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent className="notification-theme" dir={ar ? 'rtl' : 'ltr'}>
        <SelectItem value="__empty">{label}</SelectItem>
        {Object.entries(options).map(([k, v]) => (
          <SelectItem key={k} value={k}>
            {v}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
export function Toggle({
  checked,
  change,
  label,
  disabled = false,
  icon,
}: {
  checked: boolean;
  change: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  icon?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => change(!checked)}
      className="flex w-full min-h-12 items-center gap-3 rounded-xl border border-border px-3 py-2 text-start text-sm transition hover:bg-secondary/60 aria-checked:border-primary/50 aria-checked:bg-primary/5 disabled:opacity-60"
    >
      {icon}
      <span className="flex-1">{label}</span>
      <span
        dir="ltr"
        className={
          'flex w-10 shrink-0 rounded-squircle p-1 ' +
          (checked ? 'bg-primary justify-end' : 'bg-muted-foreground/50')
        }
      >
        <span className="size-4 rounded-full bg-white shadow" />
      </span>
    </button>
  );
}
export type Settings = { enabled: boolean; manual: boolean; quiz: boolean };
type Options = Settings & { terms: { academicYear: string; semester: string }[] };
export function useNoticeOptions() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['notice-options', user?._id],
    enabled: !!user,
    queryFn: async () => (await api.get<Options>(base + '/options')).data,
    staleTime: 15000,
  });
}
export type Term = { academicYear?: string; semester?: string };
export function TermPicker({
  value,
  change,
  disabled,
}: {
  value: Term;
  change: (value: Term) => void;
  disabled?: boolean;
}) {
  const ar = useLocale() === 'ar',
    options = useNoticeOptions();
  const current =
    value.academicYear && value.semester ? value.academicYear + ':' + value.semester : '';
  const choices = Object.fromEntries(
    [...(options.data?.terms || []), ...(current ? [value] : [])].map((t) => [
      t.academicYear + ':' + t.semester,
      t.academicYear +
        ' · ' +
        (t.semester === 'first'
          ? ar
            ? 'الأول'
            : 'First'
          : t.semester === 'second'
            ? ar
              ? 'الثاني'
              : 'Second'
            : ar
              ? 'الصيفي'
              : 'Summer'),
    ]),
  );
  return (
    <div className="space-y-1">
      <Picker
        disabled={disabled}
        value={current}
        options={choices}
        change={(v) => {
          const [academicYear, semester] = v.split(':');
          change({ academicYear: academicYear || undefined, semester });
        }}
        label={ar ? 'السنة والفصل الدراسي' : 'Academic year and semester'}
      />
      {options.isError ? (
        <button type="button" onClick={() => void options.refetch()}>
          {ar ? 'تعذّر تحميل الفصول · إعادة المحاولة' : 'Could not load terms · Retry'}
        </button>
      ) : options.data && !Object.keys(choices).length ? (
        <p className="text-sm text-muted-foreground">
          {ar
            ? 'أضف فصلًا دراسيًا من إعدادات التسجيل أولًا'
            : 'Add an academic term in registration settings first'}
        </p>
      ) : null}
    </div>
  );
}
export function QuizNoticeOptions({
  value,
  change,
  locked = false,
}: {
  value: Term & { emailOnStart?: boolean; emailHandledAt?: string };
  change: (values: Term & { emailOnStart?: boolean }) => void;
  locked?: boolean;
}) {
  const ar = useLocale() === 'ar',
    settings = useNoticeOptions().data;
  const active = settings?.enabled && settings.quiz;
  return (
    <section className="quiz-notice-options space-y-3 rounded-xl border border-border bg-card p-4 text-foreground">
      <h3 className="flex items-center gap-2 font-semibold">
        <Mail className="size-5 text-primary" />
        {ar ? 'تنبيه طلاب المادة' : 'Notify enrolled students'}
      </h3>
      <TermPicker value={value} change={change} disabled={locked} />
      <p className="text-sm text-muted-foreground">
        {ar
          ? 'يصل إشعار البوابة والموبايل عند النشر لطلاب الفصل المحدد.'
          : 'Portal and mobile alerts go to this term’s enrolled students on publication.'}
      </p>
      <Toggle
        label={ar ? 'إرسال بريد جامعي عند بداية الاختبار' : 'Email students when the quiz opens'}
        checked={!!value.emailOnStart}
        disabled={!!value.emailHandledAt || (!active && !value.emailOnStart)}
        change={(emailOnStart) => change({ emailOnStart })}
      />
      {(!active || value.emailHandledAt) && (
        <p className="text-xs text-muted-foreground">
          {value.emailHandledAt
            ? ar
              ? 'تمت معالجة موعد الإرسال'
              : 'Email schedule processed'
            : ar
              ? 'البريد التلقائي غير مفعّل من الإدارة'
              : 'Automatic email is disabled by the administrator'}
        </p>
      )}
    </section>
  );
}
export function Pages({
  page,
  pages,
  set,
}: {
  page: number;
  pages?: number;
  set: (p: number) => void;
}) {
  const ar = useLocale() === 'ar';
  return page <= 1 && (!pages || pages <= 1) ? null : (
    <div className="flex justify-center items-center gap-3 py-2 text-xs">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => set(page - 1)}>
        <ChevronLeft className="size-4 rtl:rotate-180" />
        {ar ? 'السابق' : 'Previous'}
      </Button>
      <bdi>
        {page} / {pages || 1}
      </bdi>
      <Button
        variant="outline"
        size="sm"
        disabled={!pages || page >= pages}
        onClick={() => set(page + 1)}
      >
        {ar ? 'التالي' : 'Next'}
        <ChevronRight className="size-4 rtl:rotate-180" />
      </Button>
    </div>
  );
}
export function Delivery({ status }: { status?: string }) {
  const ar = useLocale() === 'ar';
  const [Icon, text, tone] =
    status === 'failed'
      ? [CircleX, ar ? 'فشل الإرسال' : 'Failed', 'text-danger']
      : status === 'sent'
        ? [CircleCheck, ar ? 'تم الإرسال' : 'Sent', 'text-[var(--notice-sent)]']
        : status === 'skipped'
          ? [MinusCircle, ar ? 'تم التخطي' : 'Skipped', 'text-muted-foreground']
          : [
              Clock3,
              status === 'queued'
                ? ar
                  ? 'في الطابور'
                  : 'Queued'
                : ar
                  ? 'قيد الانتظار'
                  : 'Pending',
              'text-[var(--notice-wait)]',
            ];
  return (
    <span className={'inline-flex gap-1.5 items-center text-xs font-semibold ' + tone}>
      <Icon className="size-4" />
      {text}
    </span>
  );
}
export function Channels({ channels }: { channels: string[] }) {
  const ar = useLocale() === 'ar';
  return (
    <div className="flex flex-wrap gap-1">
      {channels.map((c) => {
        const Icon = c === 'email' ? Mail : c === 'portal' ? Monitor : Smartphone;
        return (
          <span
            key={c}
            className={
              'inline-flex items-center gap-1 rounded-squircle px-2 py-1 text-xs ' +
              (c === 'email'
                ? 'bg-violet-500/10 text-[var(--notice-email)]'
                : c === 'portal'
                  ? 'bg-blue-500/10 text-[var(--notice-portal)]'
                  : 'bg-primary/10 text-primary')
            }
          >
            <Icon className="size-3.5" />
            {c === 'email'
              ? ar
                ? 'البريد'
                : 'Email'
              : c === 'push'
                ? ar
                  ? 'الموبايل'
                  : 'Push'
                : ar
                  ? 'البوابة'
                  : 'Portal'}
          </span>
        );
      })}
    </div>
  );
}
type StaffNotice = {
  _id: string;
  title: string;
  body: string;
  senderName: string;
  isRead: boolean;
  createdAt: string;
};
export function useInbox(unread: boolean, page = 1) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['staff-inbox', user?._id, unread, page],
    enabled: !!user && user.role !== 'student',
    refetchInterval: 60000,
    queryFn: async () =>
      (
        await api.get<PaginatedResponse<StaffNotice> & { unread: number }>(base + '/inbox', {
          params: { page, read: unread ? 'unread' : 'all' },
        })
      ).data,
  });
}
export function StaffInbox({ compact = false }: { compact?: boolean }) {
  const ar = useLocale() === 'ar',
    client = useQueryClient();
  const [only, setOnly] = useState(false),
    [page, setPage] = useState(1);
  const query = useInbox(only, page);
  const read = useMutation({
    mutationFn: (id: string) => api.patch(base + '/inbox/' + (id ? id + '/read' : 'read-all')),
    onSuccess: () => {
      setPage(1);
      void client.invalidateQueries({ queryKey: ['staff-inbox'] });
    },
    onError: (e) =>
      toast.error(getApiErrorMessage(e, ar ? 'تعذر تسجيل القراءة' : 'Could not mark as read')),
  });
  return (
    <section className={compact ? 'space-y-2' : 'space-y-4 ' + panel}>
      <div className="flex flex-wrap justify-between items-center gap-2 text-xs">
        <button
          type="button"
          aria-pressed={only}
          className="inline-flex min-h-10 items-center gap-2 rounded-squircle border border-border px-3 aria-pressed:bg-primary/10 aria-pressed:text-primary"
          onClick={() => {
            setPage(1);
            setOnly(!only);
          }}
        >
          <Mail className="size-4" />
          {ar ? 'غير مقروءة' : 'Unread'} ({query.data?.unread || 0})
        </button>
        <button
          disabled={!query.data?.unread || read.isPending}
          className="flex items-center gap-2 text-primary disabled:opacity-50"
          onClick={() => read.mutate('')}
        >
          <CheckCheck className="size-4" />
          {ar ? 'قراءة الكل' : 'Mark all read'}
        </button>
      </div>
      {query.isError ? (
        <Button onClick={() => void query.refetch()}>{ar ? 'إعادة المحاولة' : 'Retry'}</Button>
      ) : !query.data?.items.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {query.isLoading ? '…' : ar ? 'لا توجد تعاميم' : 'No staff notices'}
        </p>
      ) : (
        query.data.items.map((n) => (
          <article
            key={n._id}
            className={
              'rounded-xl border p-4 space-y-2 text-sm ' +
              (n.isRead ? 'border-border' : 'border-primary/30 bg-primary/5')
            }
          >
            <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
              <span>{n.senderName}</span>
              <time>{dateText(n.createdAt, ar)}</time>
            </div>
            <strong className="block break-words">{n.title}</strong>
            <p className="whitespace-pre-wrap break-words">{n.body}</p>
            {!n.isRead && (
              <button
                disabled={read.isPending}
                className="flex items-center gap-2 text-xs text-primary"
                onClick={() => read.mutate(n._id)}
              >
                <MailOpen className="size-4" />
                {ar ? 'تحديد كمقروء' : 'Mark as read'}
              </button>
            )}
          </article>
        ))
      )}
      <Pages page={page} pages={query.data?.totalPages} set={setPage} />
    </section>
  );
}
