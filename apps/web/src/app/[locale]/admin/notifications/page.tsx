"use client";

import { Suspense, useState } from "react";
import { useSearchParams, usePathname } from "next/navigation";
import { useLocale } from "next-intl";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Plus,
  GraduationCap,
  UsersRound,
  Mail,
  Settings2,
  LayoutDashboard,
  CalendarDays,
  MailCheck,
  TriangleAlert,
  ClipboardList,
  Send,
  Save,
} from "lucide-react";
import { toast } from "sonner";
import { PERMISSIONS } from "@student-portal/shared";
import api, { getApiErrorMessage, type PaginatedResponse } from "@/lib/api";
import { useAuth } from "@/providers/auth-provider";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { PageSkeletonLoader } from "@/components/ui/page-suspense-fallback";
import { Compose } from "@/components/admin/notification-compose";
import { StudentLog } from "@/components/admin/notification-log";
import {
  base,
  StaffInbox,
  Toggle,
  Pages,
  Delivery,
  dateText,
  panel,
  useNoticeOptions,
  type Settings,
} from "@/components/admin/notification-controls";

interface MailStatus {
  state:
    | "configured"
    | "unconfigured"
    | "offline"
    | "unhealthy"
    | "redis_unavailable";
  ready: boolean;
  provider?: "smtp" | "resend" | null;
  from?: string | null;
  timestamp?: number;
}

function SettingsPanel() {
  const ar = useLocale() === "ar",
    client = useQueryClient(),
    query = useNoticeOptions();
  const status = useQuery({
    queryKey: ["notice-mail-status"],
    queryFn: async () =>
      (await api.get<MailStatus>(base + "/mail-status")).data,
    refetchInterval: 15_000,
    retry: 1,
  });
  const worker = status.isError ? undefined : status.data;
  const statusLabel = {
    configured: ar
      ? "خدمة الإرسال متصلة وإعدادات البريد مكتملة"
      : "Worker connected and sender configured",
    unconfigured: ar
      ? "الخدمة متصلة وتحتاج إعداد مزود البريد وعنوان المرسل"
      : "Worker connected. Configure the provider and sender.",
    offline: ar
      ? "لم تتصل خدمة الإرسال خلال آخر دقيقة"
      : "No worker heartbeat in the last minute",
    unhealthy: ar
      ? "تحقّق من خدمة الجدولة وطابور البريد"
      : "Check the scheduler and email queue",
    redis_unavailable: ar
      ? "تعذر الاتصال بطابور البريد في Redis"
      : "Cannot reach the Redis email queue",
  };
  const [changes, setChanges] = useState<Partial<Settings>>({});
  const values = {
    enabled: !!query.data?.enabled,
    quiz: !!query.data?.quiz,
    manual: !!query.data?.manual,
    ...changes,
  };
  const save = useMutation({
    mutationFn: () => api.patch(base + "/settings", values),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["notice-options"] });
      setChanges({});
      toast.success(ar ? "تم حفظ الإعدادات" : "Settings saved");
    },
    onError: (e) =>
      toast.error(
        getApiErrorMessage(
          e,
          ar ? "تعذر حفظ الإعدادات" : "Could not save settings",
        ),
      ),
  });
  if (query.isError)
    return (
      <Button onClick={() => void query.refetch()}>
        {ar ? "إعادة المحاولة" : "Retry"}
      </Button>
    );
  return (
    <section className={panel + " max-w-3xl space-y-4"}>
      <h2 className="font-bold flex items-center gap-2">
        <Mail className="size-5 text-primary" />
        {ar ? "البريد الجامعي" : "Academic email"}
      </h2>
      <p className="text-sm leading-6 text-muted-foreground">
        {ar
          ? "يُرسل البريد للعناوين النشطة التي استوردتها الإدارة أو أكّدتها فقط. إيقاف الخدمة يمنع إرسال الرسائل المعلقة."
          : "Only active, imported or confirmed addresses are eligible. Disabling delivery stops pending emails."}
      </p>
      <div
        className="rounded-xl border border-border bg-muted/30 p-4 text-sm space-y-3"
        role="status"
      >
        <div className="flex items-center gap-2 font-semibold">
          {worker?.ready ? (
            <MailCheck className="size-5 shrink-0 text-primary" />
          ) : (
            <TriangleAlert className="size-5 shrink-0 text-[var(--notice-wait)]" />
          )}
          {worker
            ? statusLabel[worker.state]
            : status.isError
              ? ar
                ? "تعذر قراءة حالة البريد"
                : "Could not check mail status"
              : ar
                ? "جارٍ فحص خدمة الإرسال…"
                : "Checking mail worker…"}
        </div>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">
              {ar ? "المرسل للطلاب" : "Student-facing sender"}
            </dt>
            <dd className="break-words font-medium">
              <bdi>{worker?.from || "—"}</bdi>
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {ar ? "مزود البريد" : "Provider"}
            </dt>
            <dd>
              {worker?.provider === "smtp"
                ? "SMTP"
                : worker?.provider === "resend"
                  ? "Resend"
                  : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {ar ? "آخر اتصال للخدمة" : "Last heartbeat"}
            </dt>
            <dd>
              {worker?.timestamp
                ? new Date(worker.timestamp).toLocaleTimeString(
                    ar ? "ar-EG" : "en",
                  )
                : "—"}
            </dd>
          </div>
        </dl>
        <p className="text-muted-foreground">
          {ar
            ? "الفحص يراجع الإعدادات والاتصال بالطابور فقط. اختبر التوصيل على بريد إداري قبل التعميم."
            : "Checks configuration and queue connectivity only. Test delivery to an administrative mailbox before broadcasting."}
        </p>
      </div>
      {(["enabled", "quiz", "manual"] as const).map((key, i) => {
        const Icon = [Mail, ClipboardList, Send][i];
        return (
          <Toggle
            key={key}
            disabled={
              save.isPending ||
              !query.data ||
              (i > 0 && !values.enabled) ||
              (!values[key] && !worker?.ready)
            }
            label={
              (ar
                ? [
                    "تفعيل البريد الجامعي للإشعارات",
                    "السماح بالبريد عند بداية الاختبار",
                    "السماح بالبريد في الإرسال اليدوي",
                  ]
                : [
                    "Enable academic notification email",
                    "Allow email at quiz start",
                    "Allow manual email",
                  ])[i]
            }
            checked={values[key]}
            icon={<Icon className="size-5 text-primary" />}
            change={(v) => setChanges({ ...changes, [key]: v })}
          />
        );
      })}
      <Button
        disabled={save.isPending || !Object.keys(changes).length}
        onClick={() => save.mutate()}
      >
        <Save className="size-4" />
        {ar ? "حفظ الإعدادات" : "Save settings"}
      </Button>
    </section>
  );
}
type MailRow = {
  _id: string;
  subject: string;
  status: string;
  event: string;
  createdAt: string;
};
function Emails() {
  const ar = useLocale() === "ar",
    [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["notice-mails", page],
    queryFn: async () =>
      (
        await api.get<PaginatedResponse<MailRow>>(base + "/emails", {
          params: { page },
        })
      ).data,
    refetchInterval: 30000,
  });
  return (
    <section className={panel + " space-y-4"}>
      <p className="text-sm text-muted-foreground">
        {ar
          ? "كل صف يمثل رسالة لطالب واحد. تم الإرسال تعني قبول مزوّد البريد للرسالة."
          : "Each row represents one student. Sent means the provider accepted the email."}
      </p>
      {query.isError ? (
        <Button onClick={() => void query.refetch()}>
          {ar ? "إعادة المحاولة" : "Retry"}
        </Button>
      ) : !query.data?.items.length ? (
        <p className="text-sm">
          {query.isLoading ? "…" : ar ? "لا توجد رسائل بريد" : "No emails"}
        </p>
      ) : (
        <DataTable<MailRow>
          mobileCards
          rows={query.data.items}
          columns={[
            {
              key: "subject",
              header: ar ? "العنوان" : "Subject",
              cell: (r) => <strong>{r.subject}</strong>,
            },
            {
              key: "event",
              header: ar ? "المصدر" : "Source",
              cell: (r) =>
                r.event === "quiz_start"
                  ? ar
                    ? "بدء اختبار"
                    : "Quiz start"
                  : ar
                    ? "إرسال يدوي"
                    : "Manual",
            },
            {
              key: "status",
              header: ar ? "الحالة" : "Status",
              cell: (r) => <Delivery status={r.status} />,
            },
            {
              key: "date",
              header: ar ? "التاريخ" : "Date",
              cell: (r) => dateText(r.createdAt, ar),
            },
          ]}
        />
      )}
      <Pages page={page} set={setPage} pages={query.data?.totalPages} />
    </section>
  );
}
type Stats = Record<"total" | "today" | "sent" | "failed", number | null>;
function Overview({ admin, read }: { admin: boolean; read: boolean }) {
  const ar = useLocale() === "ar",
    { user } = useAuth();
  const query = useQuery({
    queryKey: ["notice-stats", user?._id],
    queryFn: async () => (await api.get<Stats>(base + "/stats")).data,
  });
  return (
    <div className="space-y-5">
      {query.isError ? (
        <Button onClick={() => void query.refetch()}>
          {ar ? "إعادة تحميل الإحصائيات" : "Retry statistics"}
        </Button>
      ) : (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {(["total", "today", "sent", "failed"] as const).map((key, i) => {
            const Icon = [Bell, CalendarDays, MailCheck, TriangleAlert][i];
            if (query.data?.[key] === null) return null;
            return (
              <section
                key={key}
                className={panel + " flex items-start justify-between gap-2"}
              >
                <div>
                  <div className="text-xs font-medium text-muted-foreground">
                    {
                      (ar
                        ? [
                            "إشعارات الطلاب",
                            "إشعارات اليوم",
                            "بريد تم إرساله",
                            "بريد متعثر",
                          ]
                        : [
                            "Student notices",
                            "Notices today",
                            "Emails sent",
                            "Failed emails",
                          ])[i]
                    }
                  </div>
                  <strong className="mt-2 block text-2xl tabular-nums">
                    {query.data?.[key]?.toLocaleString(
                      ar ? "ar-EG" : "en-GB",
                    ) ?? "—"}
                  </strong>
                </div>
                <span
                  className={
                    "rounded-squircle p-2 " +
                    [
                      "bg-primary/10 text-primary",
                      "bg-blue-500/10 text-[var(--notice-portal)]",
                      "bg-[var(--notice-sent)]/10 text-[var(--notice-sent)]",
                      "bg-rose-500/10 text-danger",
                    ][i]
                  }
                >
                  <Icon className="size-5" />
                </span>
              </section>
            );
          })}
        </div>
      )}
      {read ? (
        <>
          <h2 className="font-bold">
            {ar ? "أحدث إشعارات الطلاب" : "Recent student notices"}
          </h2>
          <StudentLog admin={admin} recent />
        </>
      ) : (
        <Emails />
      )}
    </div>
  );
}
function Center() {
  const ar = useLocale() === "ar",
    { user } = useAuth(),
    params = useSearchParams(),
    path = usePathname();
  const admin = user?.role === "admin",
    can = (p: string) => admin || !!user?.permissions?.includes(p);
  const read = can(PERMISSIONS.NOTIFICATIONS_READ),
    students = can(PERMISSIONS.NOTIFICATIONS_SEND),
    staff = can(PERMISSIONS.NOTIFICATIONS_STAFF_SEND),
    mail = can(PERMISSIONS.NOTIFICATIONS_EMAIL_READ);
  const tabs = [
    {
      id: "overview",
      icon: LayoutDashboard,
      label: ar ? "نظرة عامة" : "Overview",
      show: read || mail,
    },
    {
      id: "students",
      icon: GraduationCap,
      label: ar ? "إشعارات الطلاب" : "Students",
      show: read,
    },
    {
      id: "staff",
      icon: UsersRound,
      label: ar ? "صندوق الموظفين" : "Staff inbox",
      show: true,
    },
    {
      id: "email",
      icon: Mail,
      label: ar ? "البريد الإلكتروني" : "Email",
      show: mail,
    },
    {
      id: "settings",
      icon: Settings2,
      label: ar ? "الإعدادات" : "Settings",
      show: admin,
    },
  ].filter((t) => t.show);
  const tab = tabs.find((t) => t.id === params.get("tab")) || tabs[0];
  function compose(open: boolean) {
    const q = new URLSearchParams(params.toString());
    if (open) q.set("compose", "1");
    else q.delete("compose");
    window.history.replaceState(null, "", path + (q.size ? "?" + q : ""));
  }
  return (
    <section
      dir={ar ? "rtl" : "ltr"}
      className="notification-center min-w-0 space-y-5 text-foreground"
    >
      <header
        className={panel + " flex flex-wrap items-center justify-between gap-4"}
      >
        <div className="flex min-w-0 items-center gap-4">
          <span className="rounded-xl bg-primary/10 p-3 text-primary">
            <Bell className="size-6" />
          </span>
          <div>
            <h1 className="text-xl font-bold sm:text-2xl">
              {ar ? "مركز الإشعارات" : "Notification center"}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {ar
                ? "تابع التنبيهات والتعاميم ورسائل البريد الجامعي."
                : "Manage alerts, staff notices and academic email."}
            </p>
          </div>
        </div>
        {(students || staff) && (
          <Button
            className="min-h-11 w-full sm:w-auto"
            onClick={() => compose(true)}
          >
            <Plus className="size-4" />
            {ar ? "إشعار جديد" : "New notification"}
          </Button>
        )}
      </header>
      <nav
        aria-label={ar ? "أقسام الإشعارات" : "Notifications"}
        data-admin-tab-strip=""
      >
        {tabs.map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            aria-current={id === tab.id ? "page" : undefined}
            onClick={() =>
              window.history.replaceState(null, "", path + "?tab=" + id)
            }
          >
            <Icon className="size-4" />
            {label}
          </button>
        ))}
      </nav>
      {tab.id === "overview" ? (
        <Overview admin={admin} read={read} />
      ) : tab.id === "students" ? (
        <StudentLog admin={admin} />
      ) : tab.id === "staff" ? (
        <StaffInbox />
      ) : tab.id === "email" ? (
        <Emails />
      ) : (
        <SettingsPanel />
      )}
      {params.get("compose") === "1" && (students || staff) && (
        <Compose
          close={() => compose(false)}
          students={students}
          staff={staff}
          defaultStaff={tab.id === "staff" && staff}
          canMail={can(PERMISSIONS.NOTIFICATIONS_EMAIL_SEND)}
        />
      )}
    </section>
  );
}
export default function NotificationsPage() {
  return (
    <Suspense fallback={<PageSkeletonLoader />}>
      <Center />
    </Suspense>
  );
}
