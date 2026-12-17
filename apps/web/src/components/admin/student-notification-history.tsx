"use client";
import { RetryState } from "@/components/ui/retry-state";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations, useLocale } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  getLocalizedNotification,
  listAdminNotifications,
} from "@/lib/features/notifications";
import { queryKeys } from "@/lib/query-keys";
import { useAuth } from "@/providers/auth-provider";
import { PERMISSIONS } from "@student-portal/shared";

const initial = {
  search: "",
  target: "",
  kind: "",
  read: "",
  delivery: "",
  date: "",
};
type Filters = typeof initial;

export function useStudentNotificationHistory() {
  const { user } = useAuth();
  const [filters, setFilters] = useState(initial);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(filters.search.trim()), 250);
    return () => clearTimeout(timer);
  }, [filters.search]);
  const params = {
    ...Object.fromEntries(
      Object.entries({ ...filters, search }).filter(([, v]) => v),
    ),
    page,
    limit: 20,
  };
  const query = useQuery({
    queryKey: [...queryKeys.notifications.adminList, user?._id, params],
    queryFn: ({ signal }) => listAdminNotifications(params, signal),
    enabled:
      user?.role === "admin" ||
      Boolean(user?.permissions?.includes(PERMISSIONS.NOTIFICATIONS_READ)),
  });
  return {
    query,
    filters,
    page,
    setPage,
    change: (key: keyof Filters, value: string) => {
      setPage(1);
      setFilters((prev) => ({ ...prev, [key]: value }));
    },
  };
}

type HistoryProps = {
  history: ReturnType<typeof useStudentNotificationHistory>;
};

export function HistoryFilters({ history: { filters, change } }: HistoryProps) {
  const ar = useLocale() === "ar";
  const t = useTranslations("notifications");
  const field =
    "w-full min-w-0 rounded-lg border border-border bg-background px-2 py-2 text-xs";
  const selectors: [keyof Filters, string, Record<string, string>][] = [
    [
      "target",
      ar ? "كل المستلمين" : "All audiences",
      {
        student: t("target_student"),
        level: t("target_level"),
        all: t("target_all"),
      },
    ],
    [
      "kind",
      ar ? "كل الأنواع" : "All types",
      {
        results: ar ? "النتائج" : "Results",
        quiz: ar ? "الاختبارات" : "Quizzes",
        other: ar ? "أخرى" : "Other",
      },
    ],
    [
      "delivery",
      ar ? "حالة الإرسال" : "Delivery",
      {
        sent: t("status_sent"),
        queued: t("status_queued"),
        pending: t("status_pending"),
        failed: t("status_failed"),
        skipped: ar ? "بدون إشعار دفع" : "Push skipped",
      },
    ],
    [
      "read",
      ar ? "حالة القراءة" : "Read status",
      { read: ar ? "تمت القراءة" : "Read", unread: ar ? "لم يُقرأ" : "Unread" },
    ],
  ];
  return (
    <div className="@container">
      <div className="grid grid-cols-2 gap-2 @xl:grid-cols-4 @4xl:grid-cols-7">
        <input
          className={field + " col-span-2"}
          type="search"
          maxLength={100}
          value={filters.search}
          onChange={(e) => change("search", e.target.value)}
          placeholder={
            ar
              ? "اسم الطالب أو الكود أو نص الإشعار"
              : "Student name, code or message"
          }
        />
        {selectors.map(([key, label, options]) => (
          <select
            key={key}
            className={field}
            aria-label={label}
            value={filters[key]}
            onChange={(e) => change(key, e.target.value)}
          >
            <option value="">{label}</option>
            {Object.entries(options).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        ))}
        <input
          type="date"
          dir="ltr"
          aria-label={ar ? "تاريخ الإرسال" : "Sent date"}
          className={field + " col-span-2 text-left @4xl:col-span-1"}
          value={filters.date}
          onChange={(e) => change("date", e.target.value)}
        />
      </div>
    </div>
  );
}

export function HistoryPages({
  history: { query, page, setPage },
}: HistoryProps) {
  const ar = useLocale() === "ar";
  if (page === 1 && (!query.data || query.data.totalPages <= 1)) return null;
  return (
    <div className="flex items-center justify-center gap-3 text-xs">
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onClick={() => setPage(page - 1)}
      >
        {ar ? "السابق" : "Previous"}
      </Button>
      <bdi>
        {page} / {query.data?.totalPages ?? "—"}
      </bdi>
      <Button
        variant="outline"
        size="sm"
        disabled={!query.data || page >= query.data.totalPages}
        onClick={() => setPage(page + 1)}
      >
        {ar ? "التالي" : "Next"}
      </Button>
    </div>
  );
}

export function StudentNotificationHistory() {
  const history = useStudentNotificationHistory();
  const { query } = history;
  const ar = useLocale() === "ar";
  const t = useTranslations("notifications");
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pe-1">
      <HistoryFilters history={history} />
      {query.isLoading ? (
        <p role="status">{ar ? "جارٍ التحميل…" : "Loading…"}</p>
      ) : query.isError ? (
        <RetryState
          compact
          error={query.error}
          retrying={query.isFetching}
          message={
            ar
              ? "تعذّر تحميل سجل إشعارات الطلاب"
              : "Could not load student notifications"
          }
          onRetry={() => query.refetch()}
        />
      ) : !query.data?.items.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {ar ? "لا توجد إشعارات مطابقة" : "No matching notifications"}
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
                  {item.targetType === "student" ? (
                    <>
                      {item.targetStudentId?.name}{" "}
                      <bdi className="text-primary">
                        {item.targetStudentId?.studentCode}
                      </bdi>
                    </>
                  ) : (
                    <>
                      {t("target_" + item.targetType)} {item.targetLevel}
                    </>
                  )}
                </strong>
                <time
                  className="text-muted-foreground"
                  dateTime={item.createdAt}
                >
                  {new Date(item.createdAt).toLocaleString(
                    ar ? "ar-EG" : "en-GB",
                    {
                      dateStyle: "short",
                      timeStyle: "short",
                      timeZone: "Africa/Cairo",
                    },
                  )}
                </time>
              </div>
              <h3 className="text-sm font-semibold">{title}</h3>
              <p className="line-clamp-2 text-muted-foreground">{body}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                <span
                  className={
                    item.deliveryStatus === "failed"
                      ? "text-rose-600"
                      : item.deliveryStatus === "sent"
                        ? "text-emerald-600"
                        : "text-muted-foreground"
                  }
                >
                  {item.meta?.deliveryChannel === "in-app"
                    ? ar
                      ? "داخل النظام"
                      : "In app"
                    : t("status_" + (item.deliveryStatus ?? "pending"))}
                </span>
                <span>
                  {t("readCount")} · {item.readCount ?? 0}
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
