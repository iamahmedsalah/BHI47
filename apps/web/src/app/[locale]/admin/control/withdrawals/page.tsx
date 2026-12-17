"use client";
import { useState } from "react";
import { useLocale } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  COURSE_LEVEL_VALUES,
  PERMISSIONS,
  type Semester,
} from "@student-portal/shared";
import { Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  Inbox,
  MoreVertical,
  Shield,
  UserRound,
  UserRoundMinus,
  XCircle,
} from "lucide-react";
import { CustomDropdown } from "@/components/ui/custom-dropdown";
import {
  DataTableShell,
  type ColumnDef,
} from "@/components/ui/data-table-shell";
import { FilterBar } from "@/components/ui/filter-bar";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
  SelectItem,
} from "@/components/ui/select";
import { TableCell } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { RetryState } from "@/components/ui/retry-state";
import { PageSkeletonLoader } from "@/components/ui/page-suspense-fallback";
import { useTableState } from "@/hooks/use-table-state";
import { ControlRequestGroups } from "@/features/control/components/control-request-groups";
import type { ControlPetitionGroup } from "@/features/control/types";
import {
  AcademicYearRetry,
  useAcademicYearOptions,
} from "@/components/ui/academic-year-select";
import { toast } from "sonner";
import { AcademicYearSelect } from "@/components/ui/academic-year-select";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { PermissionGuard } from "@/components/ui/permission-guard";
import { PageTitleBanner } from "@/components/ui/page-title-banner";
import { ControlWorkspaceNav } from "@/features/control/components/control-workspace-nav";
import { controlKeys } from "@/features/control/api";
import {
  decideEnrollmentWithdrawal,
  enrollmentKeys,
} from "@/features/courses/student-enrollment-api";
import api, { getApiErrorMessage } from "@/lib/api";
import { useAuth } from "@/providers/auth-provider";

type State = "pending" | "approved" | "rejected";
type RequestRow = {
  requestId: string;
  requesterAr?: string;
  reviewerAr?: string;
  courseLevel: string;
  courseNameAr?: string;
  courseNameEn?: string;
  id: string;
  studentId: string;
  studentCode: string;
  name?: string;
  nameAr?: string;
  level?: string;
  courseName: string;
  courseCode: string;
  creditHours: number;
  semester: Semester;
  academicYear: string;
  kind?: "standard" | "military";
  reason?: string;
  state: State;
  requestedAt: string;
  requester?: string;
  reviewer?: string;
  decidedAt?: string;
  rejectionReason?: string;
  expectedVersion: string;
  markVersion: string;
};
type Queue = {
  items: RequestRow[];
  counts: Record<State | "all" | "mine", number>;
  total: number;
  groups: ControlPetitionGroup[];
  page: number;
  limit: number;
};
type Choice = { row: RequestRow; decision: "approve" | "reject" };

export default function Page() {
  return (
    <PermissionGuard
      permissions={[
        PERMISSIONS.CONTROL_ACCESS,
        PERMISSIONS.CONTROL_WITHDRAWALS_APPROVE,
      ]}
    >
      <Suspense fallback={<PageSkeletonLoader />}>
        <Withdrawals />
      </Suspense>
    </PermissionGuard>
  );
}

function Withdrawals() {
  const locale = useLocale(),
    ar = locale === "ar";
  const { user } = useAuth();
  const t = (a: string, e: string) => (ar ? a : e);
  const states = {
    pending: t("بانتظار الاعتماد", "Pending"),
    approved: t("معتمدة", "Approved"),
    rejected: t("مرفوضة", "Rejected"),
    all: t("الكل", "All"),
  };
  const terms = {
    first: t("الأول", "First"),
    second: t("الثاني", "Second"),
    summer: t("الصيفي", "Summer"),
  };
  const date = (v: string) =>
    new Date(v).toLocaleString(ar ? "ar-EG" : "en-GB", {
      timeZone: "Africa/Cairo",
      dateStyle: "short",
      timeStyle: "short",
    });
  const router = useRouter();
  const params = useSearchParams();
  const path = "/" + locale + "/admin/control/withdrawals";
  const years = useAcademicYearOptions();
  const { page, setPage, search, setSearch, filters, setFilters } =
    useTableState({
      shallow: true,
      defaultFilters: {
        tab: "all",
        state: "all",
        level: "",
        academicYear: "",
        semester: "",
        courseId: "",
        kind: "",
        courseLevel: "",
      },
    });
  const tab =
    filters.tab === "mine" || filters.tab === "pending" ? filters.tab : "all";
  const requestId = params.get("request");
  const validId = !requestId || /^[a-f\d]{24}$/i.test(requestId);
  function href(id?: string) {
    const next = new URLSearchParams(params.toString());
    if (id) next.set("request", id);
    else next.delete("request");
    return next.size ? path + "?" + next : path;
  }
  function change(values: Partial<typeof filters>) {
    setFilters(values, undefined, { resetPage: true });
  }
  const [choice, setChoice] = useState<Choice | null>(null);
  const [reason, setReason] = useState("");
  const client = useQueryClient();
  const args = requestId
    ? { requestId }
    : {
        search: search.trim() || undefined,
        academicYear: filters.academicYear || undefined,
        semester: filters.semester || undefined,
        courseId: filters.courseId || undefined,
        level: filters.level || undefined,
        kind: filters.kind || undefined,
        state:
          tab === "pending"
            ? "pending"
            : filters.state === "all"
              ? undefined
              : filters.state,
        view: tab === "mine" ? "mine" : undefined,
        page,
      };
  const q = useQuery({
    queryKey: [...controlKeys.all, "withdrawals", user?._id, args],
    enabled: validId,
    queryFn: async ({ signal }) =>
      (
        await api.get<Queue>(
          "/admin/course-student-enrollments/withdrawal-requests",
          { signal, params: args },
        )
      ).data,
  });
  const mutation = useMutation({
    mutationFn: ({ row, decision }: Choice) =>
      decideEnrollmentWithdrawal(
        row.studentId,
        { academicYear: row.academicYear, semester: row.semester },
        row,
        decision,
        row.expectedVersion,
        decision === "reject" ? reason.trim() : undefined,
      ),
    onSuccess: async () => {
      toast.success(t("تم حفظ القرار", "Decision saved"));
      setChoice(null);
      await Promise.all(
        [
          controlKeys.all,
          enrollmentKeys.all,
          ["student-results"],
          ["student-profile"],
          ["grades"],
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      );
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error));
      void q.refetch();
    },
  });
  const field =
    "w-full min-w-0 rounded-lg border bg-background px-3 py-2 text-sm";
  const name = (row: RequestRow) =>
    (ar && row.nameAr) || row.name || row.studentCode;
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / (q.data?.limit ?? 25)));
  const canViewSheets =
    user?.role === "admin" ||
    user?.permissions?.includes(PERMISSIONS.CONTROL_SHEETS_VIEW);
  const canViewPetitions =
    canViewSheets ||
    user?.permissions?.includes(PERMISSIONS.CONTROL_PETITIONS_APPROVE) ||
    user?.permissions?.includes(PERMISSIONS.CONTROL_PETITIONS_CREATE);
  const course = (row: RequestRow) =>
    (ar ? row.courseNameAr : row.courseNameEn) || row.courseName;
  const requester = (row: RequestRow) =>
    (ar && row.requesterAr) || row.requester || row.requesterAr || "—";
  const reviewer = (row: RequestRow) =>
    (ar && row.reviewerAr) || row.reviewer || row.reviewerAr || "—";
  const kind = (row: RequestRow) =>
    row.kind === "military"
      ? t("انسحاب عسكري", "Military withdrawal")
      : t("انسحاب عادي", "Standard withdrawal");
  const decisionLabel = (row: RequestRow) =>
    row.state === "approved"
      ? t("اعتمد الطلب", "Approved by")
      : t("رفض الطلب", "Rejected by");
  const courseLevel = (level: string) =>
    level === "unassigned"
      ? t("مستوى غير محدد", "Unspecified level")
      : t("المستوى ", "Level ") + level;
  const status = (row: RequestRow) => {
    const { icon: Icon, color } = {
      pending: {
        icon: Clock,
        color:
          "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
      },
      approved: {
        icon: CheckCircle2,
        color:
          "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
      },
      rejected: {
        icon: XCircle,
        color: "border-danger/30 bg-danger/10 text-danger",
      },
    }[row.state];
    return (
      <span
        className={
          "inline-flex items-center gap-1.5 rounded-squircle border px-2.5 py-1 text-xs font-bold " +
          color
        }
      >
        <Icon className="size-3.5" aria-hidden />
        {states[row.state]}
      </span>
    );
  };
  function decide(row: RequestRow, decision: Choice["decision"]) {
    setReason("");
    setChoice({ row, decision });
  }
  const columns: ColumnDef<RequestRow>[] = [
    {
      key: "course",
      header: t("المقرر والمستوى", "Course & level"),
      render: (row) => (
        <TableCell className="min-w-[195px] py-3">
          <div className="flex flex-col items-start gap-1">
            <div className="flex items-center gap-1.5">
              <Badge variant="outline">
                <bdi>{row.courseCode}</bdi>
              </Badge>
              <Link
                href={href(row.requestId)}
                prefetch={false}
                className="text-xs font-bold text-primary hover:underline"
              >
                {course(row)}
              </Link>
            </div>
            <Badge
              variant="outline"
              className="border-primary/30 bg-primary/10 text-[10px] text-primary"
            >
              {courseLevel(row.courseLevel)}
            </Badge>
            <span className="text-[11px] text-muted-foreground">
              <bdi>{row.academicYear}</bdi> · {terms[row.semester]}
            </span>
          </div>
        </TableCell>
      ),
    },
    {
      key: "kind",
      header: t("نوع الانسحاب", "Type"),
      render: (row) => (
        <TableCell>
          <Badge
            variant="outline"
            className="gap-1 border-primary/30 bg-primary/10 text-primary"
          >
            {row.kind === "military" ? (
              <Shield className="size-3.5" />
            ) : (
              <UserRoundMinus className="size-3.5" />
            )}
            {kind(row)}
          </Badge>
        </TableCell>
      ),
    },
    {
      key: "student",
      header: t("الطالب", "Student"),
      render: (row) => (
        <TableCell>
          <Link
            className="space-y-1 text-xs font-bold hover:underline"
            href={href(row.requestId)}
            prefetch={false}
          >
            {name(row)}
            <div className="text-muted-foreground">
              <bdi dir="ltr">{row.studentCode}</bdi>
              {row.level && " · " + courseLevel(row.level)}
            </div>
          </Link>
        </TableCell>
      ),
    },
    {
      key: "requester",
      header: t("مقدّم الطلب والسبب", "Requester & reason"),
      render: (row) => (
        <TableCell>
          <div className="space-y-1 text-xs">
            <strong>{requester(row)}</strong>
            <p className="line-clamp-2 max-w-60 whitespace-normal break-words text-muted-foreground">
              {row.reason || t("بدون سبب مسجّل", "No reason recorded")}
            </p>
            <time className="text-[11px] text-muted-foreground">
              {date(row.requestedAt)}
            </time>
          </div>
        </TableCell>
      ),
    },
    {
      key: "status",
      header: t("الحالة والقرار", "Status & decision"),
      render: (row) => (
        <TableCell>
          <div className="space-y-1 text-xs">
            {status(row)}
            {row.state !== "pending" && (
              <>
                <p>
                  {decisionLabel(row)} · <strong>{reviewer(row)}</strong>
                </p>
                {row.decidedAt && (
                  <time className="text-[11px] text-muted-foreground">
                    {date(row.decidedAt)}
                  </time>
                )}
              </>
            )}
          </div>
        </TableCell>
      ),
    },
    {
      key: "actions",
      header: t("إجراءات", "Actions"),
      className: "w-14 text-center",
      render: (row) => {
        return (
          <TableCell className="w-14 text-center">
            <div className="inline-flex">
              <CustomDropdown
                value=""
                ariaLabel={
                  t("إجراءات طلب الانسحاب", "Withdrawal actions") +
                  " " +
                  row.studentCode
                }
                placeholder={
                  <MoreVertical className="size-4 text-muted-foreground" />
                }
                menuClassName="w-60"
                className="h-8 w-8 min-w-8 justify-center rounded-squircle border border-border/60 p-0 hover:bg-primary/10 [&>svg]:hidden"
                options={[
                  {
                    value: "review",
                    label: (
                      <span className="flex items-center gap-2 text-xs">
                        <Eye className="size-4 text-primary" />
                        {row.state === "pending"
                          ? t("مراجعة الطلب والبت فيه", "Review & decide")
                          : t("عرض الطلب والقرار", "View request & decision")}
                      </span>
                    ),
                  },
                ]}
                onValueChange={() => router.push(href(row.requestId))}
              />
            </div>
          </TableCell>
        );
      },
    },
  ];
  const select = (
    key: "semester" | "kind" | "level" | "state",
    label: string,
    options: Record<string, string>,
  ) => (
    <Select
      value={filters[key] || "all"}
      onValueChange={(v) =>
        change({
          [key]: v,
          ...(key === "level" ? { courseId: "", courseLevel: "" } : {}),
        })
      }
    >
      <SelectTrigger aria-label={label} className="w-full rounded-squircle">
        <SelectValue />
      </SelectTrigger>
      <SelectContent dir={ar ? "rtl" : "ltr"}>
        <SelectItem value="all">{label}</SelectItem>
        {Object.entries(options)
          .filter(([v]) => v !== "all")
          .map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  );
  const detail = requestId && validId ? q.data?.items[0] : undefined;
  return (
    <div dir={ar ? "rtl" : "ltr"} className="space-y-5">
      <PageTitleBanner
        title={t("طلبات الانسحاب", "Withdrawal requests")}
        subtitle={t(
          "راجع طلبات الانسحاب من المقررات وسجل القرارات.",
          "Review course withdrawals and past decisions.",
        )}
        icon={<UserRoundMinus className="size-6 text-primary" />}
      />
      <ControlWorkspaceNav
        locale={locale}
        section="withdrawals"
        sheetsHref={canViewSheets ? `/${locale}/admin/control` : undefined}
        petitionsHref={
          canViewPetitions ? `/${locale}/admin/control/petitions` : undefined
        }
      />
      {requestId ? (
        <div className="space-y-4">
          <Button asChild variant="ghost">
            <Link href={href()}>
              <ArrowRight className="size-4 ltr:rotate-180" />
              {t("العودة إلى الطلبات", "Back to requests")}
            </Link>
          </Button>
          {q.isLoading ? (
            <PageSkeletonLoader />
          ) : q.isError ? (
            <RetryState
              error={q.error}
              message={t(
                "تعذّر فتح طلب الانسحاب",
                "Could not open withdrawal request",
              )}
              onRetry={() => q.refetch()}
              retrying={q.isFetching}
            />
          ) : !detail ? (
            <RetryState
              message={t(
                "طلب الانسحاب غير متاح",
                "This withdrawal is unavailable",
              )}
            />
          ) : (
            <article className="space-y-5 rounded-2xl border bg-card p-4 sm:p-6">
              <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
                <div>
                  <h2 className="text-lg font-bold">
                    {name(detail)} · <bdi>{detail.studentCode}</bdi>
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {kind(detail)} · <bdi>{detail.academicYear}</bdi> ·{" "}
                    {terms[detail.semester]}
                  </p>
                </div>
                {status(detail)}
              </header>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold">
                    <bdi>{detail.courseCode}</bdi> · {course(detail)}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {courseLevel(detail.courseLevel)} · {detail.creditHours}{" "}
                    {t("ساعات", "credits")}
                  </p>
                </div>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <section className="space-y-2 rounded-xl border bg-background/40 p-4">
                  <h3 className="flex items-center gap-2 text-sm font-semibold">
                    <UserRound className="size-4 text-primary" />
                    {t("مقدّم الطلب", "Submitted by")}
                  </h3>
                  <p className="font-bold">{requester(detail)}</p>
                  <time className="text-xs text-muted-foreground">
                    {date(detail.requestedAt)}
                  </time>
                  <p className="whitespace-pre-wrap break-words border-t pt-2 text-sm">
                    {detail.reason ||
                      t(
                        "لم يُسجّل سبب للانسحاب",
                        "No withdrawal reason recorded",
                      )}
                  </p>
                </section>
                <section className="space-y-2 rounded-xl border bg-background/40 p-4">
                  {detail.state === "pending" ? (
                    <>
                      <h3 className="flex items-center gap-2 text-sm font-semibold">
                        <Clock className="size-4 text-amber-500" />
                        {t("بانتظار قرار الاعتماد", "Awaiting decision")}
                      </h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        {t(
                          "الطالب ما زال مسجّلًا. عند الاعتماد تُسحب نتيجة هذا المقرر ويُعاد حساب المعدل دون ساعاته.",
                          "The student is still enrolled. Approval removes this result and recalculates GPA without these credits.",
                        )}
                      </p>
                      <div className="flex flex-wrap gap-2 pt-2">
                        <Button
                          disabled={mutation.isPending || q.isFetching}
                          onClick={() => decide(detail, "approve")}
                        >
                          <CheckCircle2 className="size-4" />
                          {t("اعتماد الانسحاب", "Approve withdrawal")}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={mutation.isPending || q.isFetching}
                          className="border-danger/30 text-danger"
                          onClick={() => decide(detail, "reject")}
                        >
                          <XCircle className="size-4" />
                          {t("رفض الطلب", "Reject request")}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <h3 className="flex items-center gap-2 text-sm font-semibold">
                        {detail.state === "approved" ? (
                          <CheckCircle2 className="size-4 text-emerald-500" />
                        ) : (
                          <XCircle className="size-4 text-danger" />
                        )}
                        {decisionLabel(detail)}
                      </h3>
                      <p className="font-bold">{reviewer(detail)}</p>
                      {detail.decidedAt && (
                        <time className="text-xs text-muted-foreground">
                          {date(detail.decidedAt)}
                        </time>
                      )}
                      {detail.rejectionReason && (
                        <p className="whitespace-pre-wrap break-words border-t pt-2 text-sm">
                          {t("سبب الرفض", "Reason for rejection")} ·{" "}
                          {detail.rejectionReason}
                        </p>
                      )}
                    </>
                  )}
                </section>
              </div>
            </article>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <div
            data-admin-tab-strip=""
            role="group"
            aria-label={t("طلبات الانسحاب", "Withdrawal views")}
          >
            {(
              [
                {
                  key: "all",
                  label: t("كل الطلبات", "All requests"),
                  icon: Inbox,
                },
                {
                  key: "pending",
                  label: t("بانتظار الاعتماد", "Pending approval"),
                  icon: Clock,
                },
                {
                  key: "mine",
                  label: t("طلباتي المقدّمة", "My submitted requests"),
                  icon: UserRound,
                },
              ] as const
            ).map(({ key, icon: Icon, label }) => (
              <button
                key={key}
                type="button"
                aria-pressed={tab === key}
                onClick={() => change({ tab: key, state: "all" })}
              >
                <Icon aria-hidden className="size-4" />
                {label}
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-squircle bg-background/30 px-1.5 text-[10px] font-bold">
                  {q.data?.counts[key] ?? "—"}
                </span>
              </button>
            ))}
          </div>
          <FilterBar
            compact
            wrapFilters
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={t(
              "ابحث بالمقرر أو الطالب أو الكود أو السبب",
              "Course, student, code or reason",
            )}
            feedback={<AcademicYearRetry years={years} />}
          >
            <AcademicYearSelect
              value={filters.academicYear}
              onChange={(v) => change({ academicYear: v })}
              showLabel={false}
              inlineError={false}
              includeAll
            />
            {select("semester", t("كل الفصول", "All semesters"), terms)}
            {select(
              "level",
              t("كل المستويات", "All levels"),
              Object.fromEntries(
                COURSE_LEVEL_VALUES.map((v) => [v, courseLevel(v)]),
              ),
            )}
            {select("kind", t("كل أنواع الانسحاب", "All withdrawal types"), {
              standard: t("انسحاب عادي", "Standard"),
              military: t("انسحاب عسكري", "Military"),
            })}
            {tab !== "pending" &&
              select("state", t("كل الحالات", "All statuses"), states)}
          </FilterBar>
          <ControlRequestGroups
            isAr={ar}
            groups={q.isError ? [] : (q.data?.groups ?? [])}
            courseId={filters.courseId}
            courseLevel={filters.courseLevel}
            onSelect={(courseId, courseLevel) =>
              change({ courseId, courseLevel })
            }
          />
          <DataTableShell
            columns={columns}
            data={q.data?.items ?? []}
            keyExtractor={(row) => row.requestId}
            mobileCards={{
              identity: "course",
              summary: ["course", "student", "status", "requester"],
            }}
            selectionLabels={{
              all: t("كل الطلبات", "All requests"),
              row: (row) => name(row),
              details: (row) =>
                t("تفاصيل انسحاب ", "Withdrawal details for ") + name(row),
            }}
            isLoading={q.isLoading}
            isError={q.isError}
            error={q.error}
            retrying={q.isFetching}
            onRetry={() => q.refetch()}
            errorMessage={t(
              "تعذّر تحميل طلبات الانسحاب",
              "Could not load withdrawal requests",
            )}
            emptyMessage={t(
              "لا توجد طلبات انسحاب مطابقة للفلاتر الحالية.",
              "No matching withdrawal requests.",
            )}
          />
          {(pages > 1 || page > 1) && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {t("صفحة", "Page")} {page} / {pages} · {total}{" "}
                {t("طلب", "requests")}
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage(Math.min(pages, page - 1))}
                >
                  {t("السابق", "Previous")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  {t("التالي", "Next")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {choice && (
        <ConfirmDialog
          open
          dir={ar ? "rtl" : "ltr"}
          onOpenChange={(open) => {
            if (!open) setChoice(null);
          }}
          title={
            choice.decision === "approve"
              ? t("اعتماد الانسحاب؟", "Approve withdrawal?")
              : t("رفض طلب الانسحاب؟", "Reject withdrawal?")
          }
          description={
            <>
              {name(choice.row)} · {choice.row.courseName} ·{" "}
              <bdi>{choice.row.academicYear}</bdi> ·{" "}
              {terms[choice.row.semester]}
              <br />
              {choice.decision === "approve" ? (
                t(
                  `سيُحذف المقرر من التسجيل والرصد وتُسحب نتيجته المنشورة ويُحدّث المعدل. عدد الساعات المستبعدة ${choice.row.creditHours}.`,
                  `Remove this course and its ${choice.row.creditHours} credits from registration and grading, withdraw its published result and recalculate GPA.`,
                )
              ) : (
                <textarea
                  className={field}
                  maxLength={500}
                  aria-label={t("سبب الرفض", "Reason for rejection")}
                  placeholder={t("سبب الرفض", "Reason for rejection")}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              )}
            </>
          }
          confirmLabel={t("تأكيد", "Confirm")}
          cancelLabel={t("إلغاء", "Cancel")}
          disabled={
            mutation.isPending ||
            (choice.decision === "reject" && !reason.trim())
          }
          onConfirm={() => mutation.mutate(choice)}
        />
      )}
    </div>
  );
}
