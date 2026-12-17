'use client';
import { useState, useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { COURSE_LEVEL_VALUES, STAFF_TYPE_VALUES, getStaffRoleLabel } from '@student-portal/shared';
import {
  Send,
  CloudRain,
  BookOpen,
  Clock,
  GraduationCap,
  CalendarDays,
  Mail,
  Monitor,
  Smartphone,
  UsersRound,
  Check,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query-keys';
import api, { getApiErrorMessage } from '@/lib/api';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  base,
  Picker,
  TermPicker,
  Toggle,
  inputClass,
  Channels,
  type Term,
  useNoticeOptions,
} from './notification-controls';

const TEMPLATES = [
  {
    id: 'weather',
    icon: CloudRain,
    titleKey: 'tpl_weather',
    titleAr: 'تنبيه عاجل: تعليق الدراسة الحضورية وتحويل المحاضرات عن بُعد لسوء الأحوال الجوية',
    bodyAr:
      'نظراً للتقارير الجوية وحالة الطقس غير المستقرة، وحرصاً على سلامة جميع الطلاب، تقرر تعليق الحضور بمقر المعهد وتحويل كافة المحاضرات لتكون بنظام التعلم عن بُعد (Online) لهذا اليوم. يرجى متابعة منصة المقررات لحضور المحاضرات وفق الجدول المعلن.',
    titleEn: 'Urgent Alert: In-Person Classes Suspended (Switching to Online Lectures)',
    bodyEn:
      'Due to severe weather forecasts and to guarantee student safety, in-person classes at the campus are suspended today. All lectures will proceed online via the portal. Please log in according to your announced schedule.',
  },
  {
    id: 'results',
    icon: GraduationCap,
    titleKey: 'tpl_results',
    titleAr: 'إعلان رسمي: اعتماد وإعلان نتائج امتحانات الفصل الدراسي',
    bodyAr:
      'يسر إدارة المعهد أن تعلن عن اعتماد ونشر نتائج امتحانات الفصل الدراسي رسمياً عبر البوابة الطلابية. يمكن للطلاب الآن الدخول إلى صفحة النتائج للاطلاع على بيان الدرجات التفصيلي والمعدل التراكمي (GPA). مع أطيب تمنياتنا بدوام التوفيق.',
    titleEn: 'Official Announcement: Semester Exam Results Published',
    bodyEn:
      'The institute administration is pleased to announce that semester exam results are now officially approved and published on the student portal. You may now access the Results tab to view your transcript and GPA.',
  },
  {
    id: 'registration',
    icon: BookOpen,
    titleKey: 'tpl_registration',
    titleAr: 'إعلان رسمي: بدء فترة تسجيل المقررات الدراسية للفصل الحالي',
    bodyAr:
      'نحيطكم علماً ببدء فترة تسجيل المقررات الدراسية رسمياً عبر البوابة الإلكترونية. يرجى من جميع الطلاب مراجعة الخطة الدراسية وسرعة تسجيل مقرراتهم المطلوبة والتواصل مع المرشد الأكاديمي عند الحاجة قبل انتهاء الموعد المحدد.',
    titleEn: 'Official Notice: Semester Course Registration is Now Open',
    bodyEn:
      'Please be advised that course registration for the current semester is now officially open on the portal. All students are requested to review their degree audits and finalize course selections before the deadline.',
  },
  {
    id: 'deadline',
    icon: Clock,
    titleKey: 'tpl_deadline',
    titleAr: 'تذكير عاجل: اقتراب موعد إغلاق باب تسجيل وتعديل المقررات الدراسية',
    bodyAr:
      'تذكير هام لجميع الطلاب الذين لم يستكملوا تسجيل مقرراتهم بعد: تفيد إدارة شؤون الطلاب باقتراب المهلة النهائية لتسجيل المقررات للفصل الحالي. يرجى سرعة تثبيت مقرراتكم لضمان استمرار القيد وتفادي تأخير التسجيل.',
    titleEn: 'Urgent Reminder: Course Registration Deadline Approaching',
    bodyEn:
      'Important reminder for students who have not yet finalized their course enrollment: the registration period will conclude shortly. Please confirm your registered courses promptly to ensure continued enrollment.',
  },
  {
    id: 'exam_schedule',
    icon: CalendarDays,
    titleKey: 'tpl_exam_schedule',
    titleAr: 'إعلان: صدور جداول الامتحانات الرسمية وتوزيع مقار اللجان وأرقام الجلوس',
    bodyAr:
      'تم اعتماد ونشر جدول الامتحانات الرسمية وتوزيع مقار اللجان وأرقام الجلوس لجميع المستويات الدراسية. يرجى من الطلاب مراجعة صفحة جدول الامتحانات عبر البوابة لمعرفة مواعيد الاختبارات والقاعات المخصصة لكل مادة والالتزام بالتعليمات.',
    titleEn: 'Official Notice: Exam Schedules, Seating & Hall Allocations Published',
    bodyEn:
      'The official exam timetables and hall assignments have been finalized. Please check your personalized exam schedule and seating details on the portal, adhering strictly to examination rules.',
  },
];
type Choice = { _id: string; name: string; nameAr?: string; code?: string; userCode?: string };
type Counts = {
  total: number;
  confirmed?: number;
  unconfirmed?: number;
  missing?: number;
  label: string;
};
export function Compose({
  close,
  students,
  staff,
  canMail,
  defaultStaff,
}: {
  close: () => void;
  students: boolean;
  staff: boolean;
  canMail: boolean;
  defaultStaff: boolean;
}) {
  const locale = useLocale(),
    ar = locale === 'ar',
    t = useTranslations('notifications'),
    client = useQueryClient();
  const [step, setStep] = useState(0),
    [kind, setKind] = useState(defaultStaff || !students ? 'staff' : 'student');
  const [code, setCode] = useState(''),
    [term, setTerm] = useState<Term>({}),
    [search, setSearch] = useState(''),
    [lookup, setLookup] = useState('');
  const [title, setTitle] = useState(''),
    [body, setBody] = useState('');
  const [portal, setPortal] = useState(true),
    [push, setPush] = useState(true),
    [email, setEmail] = useState(false);
  const options = useNoticeOptions().data,
    internal = kind.startsWith('staff');
  const allowEmail = !!(canMail && options?.enabled && options.manual && !internal);
  const labels: Record<string, string> = {};
  if (students)
    Object.assign(labels, {
      student: ar ? 'طالب محدد' : 'One student',
      course: ar ? 'طلاب مقرر' : 'Course roster',
      level: ar ? 'مستوى دراسي' : 'Academic level',
      all: ar ? 'جميع الطلاب' : 'All students',
    });
  if (staff)
    Object.assign(labels, {
      staff: ar ? 'موظف محدد' : 'One staff member',
      staffType: ar ? 'فئة وظيفية' : 'Staff type',
      staffAll: ar ? 'جميع الموظفين' : 'All staff',
    });
  const needsChoice = kind === 'staff' || kind === 'course';
  useEffect(() => {
    const timer = setTimeout(() => setLookup(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const choices = useQuery({
    queryKey: ['notice-choices', kind, lookup],
    enabled: needsChoice,
    queryFn: async () =>
      (await api.get<Choice[]>(base + '/choices', { params: { kind, search: lookup } })).data,
  });
  const pick = Object.fromEntries(
    (choices.data || []).map((c) => [
      c._id,
      [c.code || c.userCode, ar ? c.nameAr || c.name : c.name].filter(Boolean).join(' · '),
    ]),
  );
  const levels = Object.fromEntries(
    COURSE_LEVEL_VALUES.map((v) => [v, (ar ? 'المستوى ' : 'Level ') + v]),
  );
  const types = Object.fromEntries(
    STAFF_TYPE_VALUES.map((v) => [v, getStaffRoleLabel(v, 'staff', locale)]),
  );
  const audience = {
    targetType: kind,
    ...(kind === 'student'
      ? { targetStudentCode: code.trim() }
      : kind === 'course'
        ? { courseId: code, ...term }
        : kind === 'level'
          ? { targetLevel: code }
          : kind === 'staff'
            ? { staffId: code }
            : kind === 'staffType'
              ? { staffType: code }
              : {}),
  };
  const ready =
    kind === 'all' ||
    kind === 'staffAll' ||
    !!(kind && code.trim() && (kind !== 'course' || (term.academicYear && term.semester)));
  const preview = useQuery({
    queryKey: ['notice-preview', audience, canMail],
    enabled: ready && step > 0,
    queryFn: async () => (await api.post<Counts>(base + '/preview', audience)).data,
    retry: false,
  });
  const counts = preview.data;
  const channels = internal
    ? ['portal']
    : [
        ...(portal ? ['portal'] : []),
        ...(push ? ['push'] : []),
        ...(email && allowEmail ? ['email'] : []),
      ];
  const send = useMutation({
    mutationFn: () =>
      api.post(base, {
        ...audience,
        title: title.trim(),
        body: body.trim(),
        language: ar ? 'ar' : 'en',
        portal: internal || portal,
        push: !internal && push,
        email: allowEmail && email,
      }),
    onSuccess: () => {
      for (const queryKey of [
        queryKeys.notifications.adminList,
        ['staff-inbox'],
        ['notice-stats'],
        ['notice-mails'],
      ])
        void client.invalidateQueries({ queryKey });
      toast.success(ar ? 'تم تسجيل الإشعار للإرسال' : 'Notification submitted');
      close();
    },
  });
  const steps = ar
    ? ['المستلمون', 'المحتوى والقنوات', 'المراجعة']
    : ['Recipients', 'Content & channels', 'Review'];
  const valid = !!(
    title.trim() &&
    body.trim() &&
    channels.length &&
    counts?.total &&
    !preview.isError &&
    !preview.isFetching &&
    (!channels.includes('email') || counts.confirmed)
  );
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !send.isPending) close();
      }}
    >
      <DialogContent
        flush
        dir={ar ? 'rtl' : 'ltr'}
        className="notification-theme max-w-2xl max-h-[90dvh] bg-card text-foreground"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <Send className="size-5 text-primary" />
            {ar ? 'إشعار جديد' : 'New notification'}
          </DialogTitle>
          <DialogDescription>
            {steps[step]} · {step + 1} / 3
          </DialogDescription>
          <div className="flex gap-2 pt-2">
            {steps.map((s, i) => (
              <span
                key={s}
                className={
                  'h-1.5 flex-1 rounded-squircle ' + (i <= step ? 'bg-primary' : 'bg-muted')
                }
              />
            ))}
          </div>
        </DialogHeader>
        <DialogBody className="space-y-4 min-h-0 overflow-y-auto">
          {step === 0 ? (
            <>
              <Picker
                label={ar ? 'اختر الفئة' : 'Choose audience'}
                value={kind}
                change={(v) => {
                  setKind(v);
                  setCode('');
                  setSearch('');
                  setTerm({});
                  setEmail(false);
                }}
                options={labels}
              />
              {kind === 'student' && (
                <input
                  dir="ltr"
                  className={inputClass}
                  aria-label={ar ? 'كود الطالب' : 'Student code'}
                  placeholder={ar ? 'كود الطالب' : 'Student code'}
                  maxLength={40}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              )}
              {needsChoice && (
                <>
                  <input
                    className={inputClass}
                    placeholder={ar ? 'بحث بالاسم أو الكود' : 'Search name or code'}
                    aria-label={ar ? 'بحث' : 'Search'}
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setCode('');
                    }}
                  />
                  <Picker
                    label={choices.isLoading ? '…' : ar ? 'اختر من النتائج' : 'Choose a result'}
                    value={code}
                    change={setCode}
                    options={pick}
                  />
                  {choices.isError && (
                    <Button onClick={() => void choices.refetch()}>
                      {ar ? 'إعادة المحاولة' : 'Retry'}
                    </Button>
                  )}
                </>
              )}
              {kind === 'course' && <TermPicker value={term} change={setTerm} />}
              {(kind === 'level' || kind === 'staffType') && (
                <Picker
                  label={labels[kind]}
                  value={code}
                  change={setCode}
                  options={kind === 'level' ? levels : types}
                />
              )}
            </>
          ) : (
            <>
              <section className="space-y-2 rounded-xl border border-border bg-secondary/20 p-4 text-sm">
                <strong className="flex gap-2 items-center">
                  <UsersRound className="size-4 text-primary" />
                  {labels[kind]} · <bdi>{pick[code] || types[code] || code}</bdi>
                </strong>
                {preview.isError ? (
                  <button onClick={() => void preview.refetch()}>
                    {ar
                      ? 'تعذر حساب المستلمين · إعادة المحاولة'
                      : 'Could not count recipients · Retry'}
                  </button>
                ) : !counts ? (
                  '…'
                ) : (
                  <>
                    <p>
                      {ar ? 'إجمالي المستلمين' : 'Recipients'} · {counts.total}
                    </p>
                    {allowEmail && (
                      <p className="leading-6 text-muted-foreground">
                        {ar ? 'بريد مؤكد' : 'Confirmed'} · {counts.confirmed}　
                        {ar ? 'غير مؤكد' : 'Unconfirmed'} · {counts.unconfirmed}　
                        {ar ? 'مفقود أو معطّل' : 'Missing or inactive'} · {counts.missing}
                      </p>
                    )}
                  </>
                )}
              </section>
              {step === 1 ? (
                <>
                  {!internal && (
                    <details>
                      <summary className="cursor-pointer text-sm font-semibold text-primary">
                        {ar ? 'القوالب الجاهزة' : 'Quick templates'}
                      </summary>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {TEMPLATES.map((tpl) => (
                          <Button
                            key={tpl.id}
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setTitle(ar ? tpl.titleAr : tpl.titleEn);
                              setBody(ar ? tpl.bodyAr : tpl.bodyEn);
                            }}
                          >
                            <tpl.icon className="size-4" />
                            {t(tpl.titleKey)}
                          </Button>
                        ))}
                      </div>
                    </details>
                  )}
                  <label className="block space-y-2 text-sm">
                    <span>{ar ? 'عنوان الإشعار' : 'Subject'}</span>
                    <input
                      className={inputClass}
                      maxLength={180}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>
                  <label className="block space-y-2 text-sm">
                    <span>{ar ? 'نص الإشعار' : 'Message'}</span>
                    <textarea
                      rows={4}
                      className={inputClass}
                      maxLength={4000}
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                    />
                  </label>
                  {internal ? (
                    <Channels channels={channels} />
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Toggle
                        icon={<Monitor className="size-4" />}
                        checked={portal}
                        change={setPortal}
                        label={ar ? 'داخل البوابة' : 'Portal'}
                      />
                      <Toggle
                        icon={<Smartphone className="size-4" />}
                        checked={push}
                        change={setPush}
                        label={ar ? 'الموبايل' : 'Mobile push'}
                      />
                      {canMail && (
                        <Toggle
                          icon={<Mail className="size-4" />}
                          checked={email && allowEmail}
                          change={setEmail}
                          disabled={!allowEmail || !counts?.confirmed}
                          label={ar ? 'البريد الجامعي' : 'Academic email'}
                        />
                      )}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <Channels channels={channels} />
                  {[
                    ...(portal || push || internal ? [false] : []),
                    ...(email && allowEmail ? [true] : []),
                  ].map((mail) => (
                    <article
                      key={String(mail)}
                      className="rounded-xl border border-border bg-background p-4 space-y-3 break-words"
                    >
                      <div className="text-xs text-muted-foreground">
                        {mail
                          ? ar
                            ? 'معاينة البريد الجامعي'
                            : 'Email preview'
                          : ar
                            ? 'معاينة الإشعار'
                            : 'Notification preview'}
                      </div>
                      <strong className="block">{title}</strong>
                      <p className="whitespace-pre-wrap text-sm">{body}</p>
                      {mail && portal && (
                        <span className="block text-primary text-sm">
                          {ar ? 'عرض التفاصيل بالبوابة' : 'View details on portal'}
                        </span>
                      )}
                    </article>
                  ))}
                </>
              )}
            </>
          )}
          {send.isError && (
            <p role="alert" className="text-danger">
              {getApiErrorMessage(send.error, ar ? 'تعذر الإرسال' : 'Send failed')}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            className="min-h-11"
            disabled={send.isPending || !(step ? valid : ready)}
            onClick={() => (step === 2 ? send.mutate() : setStep(step + 1))}
          >
            {send.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Check className="size-4" />
            )}
            {step === 2 ? (ar ? 'تأكيد الإرسال' : 'Confirm send') : ar ? 'التالي' : 'Next'}
          </Button>
          <Button
            variant="outline"
            disabled={send.isPending}
            onClick={() => (step ? setStep(step - 1) : close())}
          >
            {step ? (ar ? 'السابق' : 'Back') : ar ? 'إلغاء' : 'Cancel'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
