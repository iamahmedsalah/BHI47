"use client";

import { RetryState } from "@/components/ui/retry-state";
import { useId, useMemo, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { isAxiosError } from "axios";
import {
  BadgeCheck,
  ClipboardCheck,
  Eye,
  Send,
  Undo2,
  History as HistoryIcon,
  BookOpen,
  ShieldCheck,
  Check,
  ChevronDown,
  ListChecks,
  RotateCw,
  SlidersHorizontal,
  Search,
  CircleCheck,
  CircleAlert,
  Clock3,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import api, { getApiErrorMessage } from "@/lib/api";
import { getGradeAccess } from "@/features/grades/access";
import { useAuth } from "@/providers/auth-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { HelpNote } from "@/components/ui/help-note";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DataTableShell,
  type ColumnDef,
} from "@/components/ui/data-table-shell";
import { TableCell } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import {
  AcademicYearSelect,
  useAcademicYearOptions,
} from "@/components/ui/academic-year-select";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { listControlCourses } from "@/features/control/api";
import { publishGradesBulk, type PublishedControlRelease } from "../api";
import {
  COURSE_LEVEL_VALUES,
  type Semester,
} from "@student-portal/shared";
import { StudentReleasePreviewDialog } from "./student-release-preview-dialog";

type ReleaseTool = "publication" | "withdraw" | "policy" | "history";
const maxSelectedCourses = 50;

interface Preview {
  sheets: Array<{
    courseId: string;
    sheetId: string;
    courseCode: string;
    component: string;
    students: number;
    publication: {
      state: "first" | "replacement" | "withdrawn" | "unchanged";
      baseline: string;
      previous: { id: string } | null;
      lastActivatedAt: string | null;
      changes: { added: number; changed: number; removed: number };
    };
  }>;
  blocked: Array<{ courseId: string; courseCode: string; reason: string }>;
  releaseDigests: Record<string, string>;
}
interface Policy {
  version: number;
  rules: {
    passPercentage: number;
    finalMinimumPercentage: number;
    retake: "latest" | "best";
  };
}
interface History {
  releases: Array<{
    _id: string;
    createdAt: string;
    digest: string;
    pendingJobs?: number;
    activatedAt: string | null;
    publishedBy: { ar: string; en: string } | null;
  }>;
  activeReleaseId: string | null;
  pendingJobs: number;
}

function formatReleaseDate(value: string, locale: string) {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Cairo",
  }).format(new Date(value));
}

/** Publication stays on Grades. A visible preview is bound to the activation request. */
export function ControlReleasePanel({ locale }: { locale: string }) {
  const router = useRouter();
  const id = useId();
  const searchParams = useSearchParams();
  const t = useTranslations("controlRelease");
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { publish: canPublish, read: canRead } = getGradeAccess(user);
  const isAdmin = user?.role === "admin";
  const years = useAcademicYearOptions();
  const [selectedYear, setYear] = useState(
    searchParams.get("releaseYear") ?? "",
  );
  const [selectedSemester, setSemester] = useState<Semester | undefined>(() => {
    const value = searchParams.get("releaseSemester");
    return value === "first" || value === "second" || value === "summer"
      ? value
      : undefined;
  });
  const year = selectedYear || years.data?.currentYear || "";
  const semester = selectedSemester ?? years.data?.currentSemester ?? "first";
  const initialCourse = searchParams.get("releaseCourse") || "";
  const [toolCourseId, setCourseId] = useState(initialCourse);
  const [selectedCourses, setSelectedCourses] = useState(() =>
    initialCourse && initialCourse !== "all" ? [initialCourse] : [],
  );
  const [level, setLevel] = useState("all");
  const [courseSearch, setCourseSearch] = useState("");
  const [component, setComponent] = useState(() => {
    const value = searchParams.get("releaseComponent");
    return value === "midterm" || value === "coursework" ? value : "final";
  });
  const [previewState, setPreview] = useState<{
    scopeKey: string;
    data: Preview;
  } | null>(null);
  const [studentPreviewOpen, setStudentPreviewOpen] = useState(false);
  const [publishedPreviewOpen, setPublishedPreviewOpen] = useState(false);
  const [confirmPublication, setConfirmPublication] = useState(false);
  const [publicationReceipt, setPublicationReceipt] = useState<{
    scopeKey: string;
    releases: PublishedControlRelease[];
  } | null>(null);
  const [selectedTool, setSelectedTool] = useState<ReleaseTool>("publication");
  const tool =
    (!isAdmin && selectedTool === "policy") || (!canRead && selectedTool === "history")
      ? "publication"
      : selectedTool;
  const courseId =
    tool === "publication"
      ? selectedCourses.length === 1
        ? selectedCourses[0]
        : ""
      : toolCourseId;
  const [policyDraft, setPolicyDraft] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmWithdrawal, setConfirmWithdrawal] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetCode, setResetCode] = useState("");
  const [resetReason, setResetReason] = useState("");
  const [resetError, setResetError] = useState("");
  const courses = useQuery({
    queryKey: ["release-courses", year, semester],
    queryFn: () => listControlCourses({ academicYear: year, semester }),
    enabled: canPublish && /^\d{4}-\d{4}$/.test(year),
    staleTime: 30_000,
  });
  const course = courses.data?.items.find((c) => c.courseId === courseId);
  const matchingCourses = (courses.data?.items ?? []).filter((item) => {
    if (level !== "all" && item.level !== level) return false;
    const search = courseSearch.trim().toLocaleLowerCase(locale);
    return (
      !search ||
      [item.code, item.name, item.nameAr, item.nameEn].some((value) =>
        value?.toLocaleLowerCase(locale).includes(search),
      )
    );
  });
  const matchedIds = matchingCourses.map(({ courseId }) => courseId);
  const selectedSet = new Set(selectedCourses);
  const shownSelected = matchedIds.filter((id) => selectedSet.has(id)).length;
  const allShownSelected =
    matchedIds.length > 0 && shownSelected === matchedIds.length;
  const canCheck =
    selectedCourses.length > 0 &&
    selectedCourses.every((id) =>
      courses.data?.items.some((item) => item.courseId === id),
    );
  const courseName = (courseId: string, fallback: string) => {
    const item = courses.data?.items.find((item) => item.courseId === courseId);
    return (
      (locale === "ar"
        ? item?.nameAr || item?.name
        : item?.nameEn || item?.name) || fallback
    );
  };
  const selectedComp = course?.components.find((c) => c.key === component);
  const sheetId = selectedComp?.sheetId;
  const sheetSlug = selectedComp?.slug || sheetId;
  const canUseReleaseScope = Boolean(
    sheetId || (courseId === "all" && /^\d{4}-\d{4}$/.test(year)),
  );
  const policyQuery = useQuery({
    queryKey: ["control-release-policy", sheetId],
    queryFn: async () =>
      (await api.get<Policy>(`/admin/grades/control-policy/${sheetId}`)).data,
    enabled: canPublish && isAdmin && tool === "policy" && Boolean(sheetId),
    retry: false,
  });
  const historyQuery = useQuery({
    queryKey: ["control-release-history", sheetId],
    queryFn: async () =>
      (
        await api.get<History>(
          `/admin/grades/control-release-history/${sheetId}`,
        )
      ).data,
    enabled: canPublish && canRead && tool === "history" && Boolean(sheetId),
    retry: false,
  });
  const policy = policyDraft ?? policyQuery.data;
  const history = historyQuery.data;
  const toolQuery =
    tool === "policy" ? policyQuery : tool === "history" ? historyQuery : null;
  const historyColumns = useMemo<ColumnDef<History["releases"][number]>[]>(
    () => [
      {
        key: "version",
        header: locale === "ar" ? "الإصدار" : "Release",
        render: (row) => (
          <TableCell className="p-2">
            <bdi className="font-mono text-xs">{row._id.slice(-8)}</bdi>
          </TableCell>
        ),
      },
      {
        key: "date",
        header: t("publicationDetails.activationTime"),
        render: (row) => (
          <TableCell className="p-2 text-xs">
            {row.activatedAt
              ? formatReleaseDate(row.activatedAt, locale)
              : t("publicationDetails.unavailable")}
          </TableCell>
        ),
      },
      {
        key: "publisher",
        header: t("publicationDetails.publisher"),
        render: (row) => (
          <TableCell className="p-2 text-xs">
            {row.publishedBy?.[locale === "ar" ? "ar" : "en"] ||
              t("publicationDetails.unavailable")}
          </TableCell>
        ),
      },
      {
        key: "status",
        header: locale === "ar" ? "حالة النشر" : "Publication",
        render: (row) => (
          <TableCell className="p-2 text-xs">
            <span
              className={
                history?.activeReleaseId === row._id
                  ? "text-emerald-400"
                  : "text-muted-foreground"
              }
            >
              {history?.activeReleaseId === row._id
                ? t("active")
                : t("archived")}
            </span>
          </TableCell>
        ),
      },
      {
        key: "jobs",
        header: locale === "ar" ? "مهام متبقية" : "Pending jobs",
        render: (row) => (
          <TableCell className="p-2 font-mono text-xs">
            {row.pendingJobs ?? "—"}
          </TableCell>
        ),
      },
    ],
    [locale, history?.activeReleaseId, t],
  );
  const scope = {
    academicYear: year,
    semester,
    courseCode: course?.code,
    examType: component,
  };
  const scopeKey = JSON.stringify([
    year,
    semester,
    component,
    level,
    selectedCourses,
  ]);
  const preview =
    previewState?.scopeKey === scopeKey ? previewState.data : null;
  const readySheets =
    preview?.sheets.filter(
      ({ publication }) => publication.state !== "unchanged",
    ) ?? [];
  const firstPublications = readySheets.filter(
    ({ publication }) => publication.state === "first",
  ).length;
  const replacements = readySheets.filter(
    ({ publication }) => publication.state === "replacement",
  ).length;
  const reactivations = readySheets.length - firstPublications - replacements;
  const receiptScopeKey = JSON.stringify([year, semester, component]);
  const receipts =
    publicationReceipt?.scopeKey === receiptScopeKey
      ? publicationReceipt.releases
      : [];
  const reset = () => {
    setPreview(null);
    setStudentPreviewOpen(false);
    setConfirmPublication(false);
    setPolicyDraft(null);
    setError("");
  };
  const selectCourses = (ids: string[]) => {
    setSelectedCourses(ids);
    if (ids.length === 1) setCourseId(ids[0]);
    reset();
  };
  const readyScope = {
    academicYear: year,
    semester,
    examType: component,
    courseIds: readySheets.map((sheet) => sheet.courseId),
  };
  const readyDigests = preview
    ? Object.fromEntries(
        readySheets.map(({ sheetId }) => [
          sheetId,
          preview.releaseDigests[sheetId],
        ]),
      )
    : {};
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(getApiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const invalidatePublication = () => {
    for (const queryKey of [
      ["release-courses"],
      ["control-release-history"],
      ["control", "dashboard"],
      ["control", "courses"],
      ["student-results"],
      ["admin-grades"],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
  if (!canPublish) return null;
  const tools = [
    ...(canPublish
      ? [
          {
            id: "publishedStudentPreview",
            label: t("studentPreview.publishedTitle"),
            Icon: Eye,
          } as const,
        ]
      : []),
    { id: "withdraw", label: t("withdrawTool"), Icon: Undo2 },
    ...(isAdmin
      ? [{ id: "policy", label: t("policy"), Icon: ShieldCheck } as const]
      : []),
    ...(canRead ? [{ id: "history", label: t("history"), Icon: HistoryIcon } as const] : []),
  ] as const;
  const activeTool = tools.find(({ id }) => id === tool);
  const toolPanel =
    "min-w-0 space-y-4 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150";
  return (
    <section
      dir={locale === "ar" ? "rtl" : "ltr"}
      className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5"
    >
      <h3 className="flex items-center gap-2 font-bold">
        <ClipboardCheck className="h-5 w-5 text-cyan-400" />
        {t("title")}
      </h3>
      <HelpNote
        title={
          locale === "ar"
            ? "كيف تعتمد وتنشر النتيجة؟"
            : "How approval and publication work"
        }
      >
        <p className="text-sm text-muted-foreground">{t("description")}</p>
        <ol className="grid gap-2 sm:grid-cols-3 text-xs leading-6">
          {(["reviewHelp", "publishHelp", "visibilityHelp"] as const).map(
            (key, index) => (
              <li
                key={key}
                className="rounded-xl border border-primary/20 bg-primary/5 p-3"
              >
                <span className="mb-1 flex items-center gap-2 font-bold text-primary">
                  {index === 0 ? (
                    <ClipboardCheck className="h-4 w-4" />
                  ) : index === 1 ? (
                    <Send className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                  {t(`step${index + 1}`)}
                </span>
                {t(key)}
              </li>
            ),
          )}
        </ol>
      </HelpNote>
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4 [&_input]:h-9 [&_button[aria-haspopup=listbox]]:h-9">
        <AcademicYearSelect
          label={t("year")}
          value={year}
          disabled={busy}
          onChange={(value) => {
            setYear(value);
            selectCourses([]);
          }}
        />
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${id}-term`}>{t("term")}</Label>
          <Select
            value={semester}
            disabled={busy}
            onValueChange={(v) => {
              setSemester(v as Semester);
              selectCourses([]);
            }}
          >
            <SelectTrigger id={`${id}-term`} aria-label={t("term")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent dir={locale === "ar" ? "rtl" : "ltr"}>
              {["first", "second", "summer"].map((v) => (
                <SelectItem key={v} value={v}>
                  {t(v)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {tool === "publication" ? (
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${id}-level`}>{t("batch.level")}</Label>
            <Select
              value={level}
              disabled={busy}
              onValueChange={(value) => {
                setLevel(value);
                selectCourses([]);
              }}
            >
              <SelectTrigger id={`${id}-level`} aria-label={t("batch.level")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent dir={locale === "ar" ? "rtl" : "ltr"}>
                <SelectItem value="all">{t("batch.allLevels")}</SelectItem>
                {COURSE_LEVEL_VALUES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {t("batch.levelNumber", { level: item })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${id}-course`}>{t("course")}</Label>
            <Select
              value={courseId}
              disabled={busy}
              onValueChange={(v) => {
                setCourseId(v);
                reset();
              }}
            >
              <SelectTrigger id={`${id}-course`} aria-label={t("course")}>
                <SelectValue placeholder={t("course")} />
              </SelectTrigger>
              <SelectContent dir={locale === "ar" ? "rtl" : "ltr"}>
                <SelectItem value="all">
                  {locale === "ar"
                    ? "كل المقررات في العام والفصل المحددين"
                    : "All courses in this year and term"}
                </SelectItem>
                {courses.data?.items.map((c) => (
                  <SelectItem key={c.courseId} value={c.courseId}>
                    {c.code} —{" "}
                    {locale === "ar" ? c.nameAr || c.name : c.nameEn || c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${id}-component`}>{t("component")}</Label>
          <Select
            value={component}
            disabled={busy}
            onValueChange={(v) => {
              setComponent(v);
              selectCourses([]);
            }}
          >
            <SelectTrigger id={`${id}-component`} aria-label={t("component")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent dir={locale === "ar" ? "rtl" : "ltr"}>
              {["midterm", "coursework", "final"].map((v) => (
                <SelectItem key={v} value={v}>
                  {t(v)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {(sheetSlug || (isAdmin && course)) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {sheetSlug && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                router.push(`/${locale}/admin/control/${sheetSlug}`)
              }
            >
              <BookOpen aria-hidden="true" />
              {t("openSheet")}
            </Button>
          )}
          {isAdmin && course && (
            <Button
              variant="outline"
              size="sm"
              className="ms-auto border-destructive/40 text-destructive"
              disabled={busy}
              onClick={() => {
                setResetCode("");
                setResetReason("");
                setResetError("");
                setResetOpen(true);
              }}
            >
              {locale === "ar"
                ? `تصفير كنترول المقرر ${course.code}`
                : `Reset Control for course ${course.code}`}
            </Button>
          )}
        </div>
      )}
      <Dialog
        open={resetOpen}
        onOpenChange={(value) => {
          if (!busy) setResetOpen(value);
        }}
      >
        <DialogContent
          dir={locale === "ar" ? "rtl" : "ltr"}
          className="max-w-md"
        >
          <DialogHeader>
            <DialogTitle>
              {locale === "ar"
                ? "تصفير بيانات الكنترول للمقرر"
                : "Reset course Control data"}
            </DialogTitle>
            <DialogDescription>
              <bdi>
                {course?.code} · {year}
              </bdi>{" "}
              · {t(semester)}.
              {locale === "ar"
                ? " يمسح درجات المكونات الثلاثة ويسحب نشرها ويعيد الكشوف للمسودة وتوزيع الدرجات والسياسة للوضع الافتراضي لهذا العام والفصل فقط. يبقى المقرر وتسجيل الطلاب والكويزات وسجل التدقيق والإصدارات السابقة محفوظًا. ستُعاد تسوية الآثار الأكاديمية في الخلفية."
                : " Clears all three component marks, withdraws publication, returns sheets to draft and restores default grading scheme/policy for this year and term only. The course, enrolments, instructor quizzes, audit and old snapshots remain saved. Academic effects are reconciled in the background."}
            </DialogDescription>
          </DialogHeader>
          <Label className="space-y-1">
            {locale === "ar"
              ? "اكتب كود المقرر للتأكيد"
              : "Type the course code to confirm"}
            <Input
              dir="ltr"
              value={resetCode}
              onChange={(event) => setResetCode(event.target.value)}
              disabled={busy}
            />
          </Label>
          <Label className="space-y-1">
            {locale === "ar" ? "سبب التصفير" : "Reset reason"}
            <Input
              value={resetReason}
              onChange={(event) => setResetReason(event.target.value)}
              maxLength={500}
              disabled={busy}
            />
          </Label>
          {resetError && (
            <p
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {resetError}
            </p>
          )}
          <DialogFooter className="rtl:sm:justify-start">
            <Button
              disabled={
                busy ||
                !course ||
                resetCode.trim().toUpperCase() !== course.code.toUpperCase() ||
                !resetReason.trim()
              }
              className="bg-destructive text-destructive-foreground"
              onClick={() =>
                void run(async () => {
                  setResetError("");
                  try {
                    await api.post("/admin/grades/control-course/reset", {
                      courseCode: course!.code,
                      academicYear: year,
                      semester,
                      confirmation: resetCode,
                      reason: resetReason,
                    });
                  } catch (error) {
                    setResetError(getApiErrorMessage(error));
                    throw error;
                  }
                  setResetOpen(false);
                  reset();
                  for (const key of [
                    "release-courses",
                    "control",
                    "admin-grades",
                    "student-results",
                    "student-profile",
                    "control-release-policy",
                    "control-release-history",
                  ])
                    void queryClient.invalidateQueries({ queryKey: [key] });
                  toast.success(
                    locale === "ar"
                      ? "تم تصفير الكنترول للمقرر والفصل المحددين"
                      : "Control reset for the selected course and term",
                  );
                })
              }
            >
              {locale === "ar" ? "تأكيد التصفير" : "Confirm reset"}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setResetOpen(false)}
            >
              {locale === "ar" ? "إلغاء" : "Cancel"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {course && (
        <div
          role="group"
          className="grid gap-2 sm:grid-cols-3"
          aria-label={
            locale === "ar"
              ? "حالة اعتماد ونشر المكونات"
              : "Component approval and publication"
          }
        >
          {course.components.map((item) => (
            <Button
              key={item.key}
              variant={component === item.key ? "default" : "outline"}
              className="h-auto min-h-10 justify-start whitespace-normal px-3 py-2 text-start text-xs"
              disabled={busy}
              aria-pressed={component === item.key}
              onClick={() => {
                setComponent(item.key);
                selectCourses([]);
              }}
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${item.releaseActive ? "bg-emerald-400" : item.workflowState === "APPROVED" ? "bg-sky-400" : "bg-rose-400"}`}
                aria-hidden="true"
              />
              <span>
                {t(item.key)} ·{" "}
                {item.releaseActive
                  ? locale === "ar"
                    ? "منشور"
                    : "Published"
                  : item.workflowState === "APPROVED"
                    ? locale === "ar"
                      ? "معتمد، لم يُنشر"
                      : "Approved, unpublished"
                    : locale === "ar"
                      ? "بانتظار الاعتماد"
                      : "Awaiting approval"}
              </span>
            </Button>
          ))}
        </div>
      )}
      {courses.error && <p role="alert">{getApiErrorMessage(courses.error)}</p>}
      {course && !sheetId && <p className="text-sm">{t("openFirst")}</p>}
      <nav
        data-admin-tab-strip=""
        aria-label={t("title")}
      >
        <Button
          variant={tool === "publication" ? "default" : "outline"}
          aria-current={tool === "publication" ? "page" : undefined}
          aria-controls={`${id}-tool`}
          disabled={busy}
          onClick={() => {
            setSelectedTool("publication");
            setError("");
          }}
        >
          <Send aria-hidden="true" />
          {t("publicationTool")}
        </Button>
        <Menu.Root dir={locale === "ar" ? "rtl" : "ltr"}>
          <Menu.Trigger asChild>
            <Button
              variant="outline"
              data-active={activeTool ? "" : undefined}
              className="min-w-0 max-w-full"
              disabled={busy}
            >
              <SlidersHorizontal aria-hidden="true" />
              <span>{t("tools")}</span>
              {activeTool && (
                <span className="truncate border-s ps-2">
                  {activeTool.label}
                </span>
              )}
              <ChevronDown aria-hidden="true" />
            </Button>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              align="start"
              sideOffset={6}
              className="z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-56 overflow-y-auto rounded-xl border bg-popover p-1.5 shadow-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150"
            >
              {tools.map(({ id, label, Icon }) => (
                <Menu.Item
                  key={id}
                  onSelect={() => {
                    if (id === "publishedStudentPreview") {
                      setPublishedPreviewOpen(true);
                      return;
                    }
                    setSelectedTool(id);
                    setError("");
                  }}
                  disabled={
                    id === "publishedStudentPreview" &&
                    !/^\d{4}-\d{4}$/.test(year)
                  }
                  aria-current={tool === id ? "page" : undefined}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm outline-none data-[highlighted]:bg-primary/10 data-[highlighted]:text-primary"
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  <span className="flex-1">{label}</span>
                  {tool === id && (
                    <Check aria-hidden="true" className="size-4 text-primary" />
                  )}
                </Menu.Item>
              ))}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </nav>
      <div
        id={`${id}-tool`}
        key={tool}
        role="region"
        aria-label={activeTool?.label ?? t("publicationTool")}
        className={toolPanel}
      >
        {tool === "publication" && (
          <div className="space-y-3">
            {component !== "final" && (
              <p className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-xs leading-6">
                {locale === "ar"
                  ? "لنشر النتيجة الرسمية والمجموع والتقدير، اختر «النهائي ونتيجة المقرر» ثم عاين وانشر النسخة المعتمدة."
                  : "To publish the official result, total and course grade, select Final and course result, then preview and publish the approved release."}
              </p>
            )}
            <div className="space-y-3 rounded-xl border bg-background/45 p-3 sm:p-4">
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute start-3 top-3 size-4 text-muted-foreground"
                />
                <Input
                  className="ps-9"
                  value={courseSearch}
                  maxLength={100}
                  onChange={(event) => setCourseSearch(event.target.value)}
                  aria-label={t("batch.search")}
                  placeholder={t("batch.search")}
                />
              </div>
              {courses.isFetching && !courses.data && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("loadingTool")}
                </p>
              )}
              {courses.isSuccess && !matchedIds.length && (
                <p className="text-sm text-muted-foreground">
                  {t("batch.empty")}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                {matchedIds.length > 0 && (
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={
                        allShownSelected
                          ? true
                          : shownSelected > 0
                            ? "indeterminate"
                            : false
                      }
                      disabled={
                        busy ||
                        (!allShownSelected &&
                          selectedSet.size + matchedIds.length - shownSelected >
                            maxSelectedCourses)
                      }
                      onCheckedChange={() =>
                        selectCourses(
                          allShownSelected
                            ? selectedCourses.filter(
                                (id) => !matchedIds.includes(id),
                              )
                            : [...new Set([...selectedCourses, ...matchedIds])],
                        )
                      }
                    />
                    {t("batch.selectVisible")}
                  </label>
                )}
                <p className="ms-auto text-muted-foreground" aria-live="polite">
                  {t("batch.selected", { count: selectedCourses.length })}
                </p>
                {selectedCourses.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => selectCourses([])}
                  >
                    {t("batch.clear")}
                  </Button>
                )}
              </div>
              {selectedSet.size + matchedIds.length - shownSelected >
                maxSelectedCourses && (
                <p className="text-xs text-muted-foreground">
                  {t("batch.limit", { count: maxSelectedCourses })}
                </p>
              )}
              {matchedIds.length > 0 && (
                <ul
                  data-testid="release-course-list"
                  className="flex max-h-72 flex-wrap content-start items-start gap-2 overflow-y-auto p-1"
                >
                  {matchingCourses.map((item) => {
                    const spec = item.components.find(
                      ({ key }) => key === component,
                    );
                    const checked = selectedSet.has(item.courseId);
                    const published = spec?.releaseActive;
                    const approved = spec?.workflowState === "APPROVED";
                    const StatusIcon =
                      published || approved
                        ? CircleCheck
                        : spec?.sheetId
                          ? Clock3
                          : CircleAlert;
                    const status = published
                      ? "published"
                      : approved
                        ? "approved"
                        : spec?.sheetId
                          ? "pending"
                          : "missingSheet";
                    return (
                      <li key={item.courseId} className="w-fit max-w-full">
                        <label
                          className={`flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2 transition-colors focus-within:ring-2 focus-within:ring-ring/50 ${checked ? "border-primary/45 bg-primary/10" : "border-border hover:bg-accent/30"}`}
                        >
                          <Checkbox
                            className="mt-0.5 shrink-0"
                            checked={checked}
                            disabled={
                              busy ||
                              (!checked &&
                                selectedSet.size >= maxSelectedCourses)
                            }
                            aria-label={`${t("batch.selectCourse")} ${item.code}`}
                            onCheckedChange={() =>
                              selectCourses(
                                checked
                                  ? selectedCourses.filter(
                                      (id) => id !== item.courseId,
                                    )
                                  : [...selectedCourses, item.courseId],
                              )
                            }
                          />
                          <span className="min-w-0 space-y-1">
                            <span className="flex items-start gap-1.5 text-sm font-medium">
                              <BookOpen
                                className="mt-0.5 size-3.5 shrink-0 text-primary"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 [overflow-wrap:anywhere]">
                                {courseName(item.courseId, item.code)}
                              </span>
                            </span>
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                              <bdi>{item.code}</bdi>
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 ${published || approved ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-muted"}`}
                              >
                                <StatusIcon
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                                {t(`batch.${status}`)}
                              </span>
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className="space-y-3 rounded-xl border bg-background/45 p-3 sm:p-4">
              <div
                data-testid="release-publication-actions"
                className="flex flex-wrap items-center gap-2"
              >
                <Button
                  variant={readySheets.length ? "outline" : "default"}
                  className="h-auto min-h-10 whitespace-normal"
                  disabled={!canCheck || busy}
                  onClick={() =>
                    void run(async () => {
                      setPreview(null);
                      setPublicationReceipt(null);
                      const res = await api.post<Preview>(
                        "/admin/grades/release-preview",
                        {
                          academicYear: year,
                          semester,
                          examType: component,
                          courseIds: selectedCourses,
                          isPublished: true,
                        },
                      );
                      setPreview({ scopeKey, data: res.data });
                    })
                  }
                >
                  <Eye aria-hidden="true" />
                  {t("preview")}
                </Button>
                <Button
                  className="h-auto min-h-10 whitespace-normal"
                  variant={readySheets.length ? "default" : "outline"}
                  disabled={!readySheets.length || busy}
                  onClick={() => setConfirmPublication(true)}
                >
                  <Send aria-hidden="true" />
                  {selectedCourses.length > 1 && readySheets.length
                    ? t("batch.publishReady", { count: readySheets.length })
                    : replacements === 1
                      ? t("publicationDetails.publishReplacement")
                      : reactivations === 1
                        ? t("publicationDetails.republish")
                        : t("activate")}
                </Button>
                {readySheets.length > 0 && (
                  <Button
                    variant="outline"
                    className="h-auto min-h-10 whitespace-normal"
                    disabled={busy}
                    onClick={() => setStudentPreviewOpen(true)}
                  >
                    <Eye aria-hidden="true" />
                    {t("studentPreview.title")}
                  </Button>
                )}
              </div>
              {receipts.length > 0 && (
                <section
                  role="status"
                  className="space-y-2 rounded-xl border p-3 text-sm"
                >
                  <h4 className="flex items-center gap-2 font-semibold text-emerald-600 dark:text-emerald-400">
                    <CircleCheck
                      className="size-4 shrink-0"
                      aria-hidden="true"
                    />
                    {t("publicationDetails.receipt")}
                  </h4>
                  <ul className="divide-y">
                    {receipts.map((receipt) => (
                      <li
                        key={receipt.courseId}
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                      >
                        <div className="min-w-0 space-y-1">
                          <p className="font-medium [overflow-wrap:anywhere]">
                            {courseName(receipt.courseId, receipt.courseCode)} ·{" "}
                            <bdi>{receipt.courseCode}</bdi>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t("publicationDetails.receiptLine", {
                              release: receipt.releaseId.slice(-8),
                              publisher:
                                receipt.publishedBy ||
                                t("publicationDetails.unavailable"),
                              date: formatReleaseDate(receipt.activatedAt, locale),
                            })}
                          </p>
                        </div>
                        {canRead && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setCourseId(receipt.courseId);
                              setSelectedTool("history");
                              reset();
                            }}
                          >
                            <HistoryIcon aria-hidden="true" />
                            {t("publicationDetails.viewHistory")}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted-foreground">
                    {t("windowNote")}
                  </p>
                </section>
              )}
              {preview && (
                <div
                  role="status"
                  className="space-y-2 rounded-xl border p-3 text-sm"
                >
                  {preview.sheets.length ? (
                    <>
                      <h4 className="flex items-center gap-2 font-semibold text-emerald-600 dark:text-emerald-400">
                        <CircleCheck aria-hidden="true" className="size-4" />
                        {t("batch.ready", { count: readySheets.length })}
                      </h4>
                      {readySheets.length > 0 && selectedCourses.length > 1 && (
                        <p className="text-xs text-muted-foreground">
                          {t("publicationDetails.batchSummary", {
                            first: firstPublications,
                            replacement: replacements,
                            withdrawn: reactivations,
                          })}
                        </p>
                      )}
                      <div className="overflow-hidden rounded-lg border">
                        <div
                          aria-hidden="true"
                          className="hidden grid-cols-[minmax(0,1fr)_8rem_9.5rem] gap-3 bg-muted px-3 py-2 text-xs font-semibold text-muted-foreground sm:grid"
                        >
                          <span>{t("batch.courseColumn")}</span>
                          <span>{t("batch.studentsColumn")}</span>
                          <span>{t("batch.editionColumn")}</span>
                        </div>
                        <ul className="divide-y">
                          {preview.sheets.map((sheet) => {
                            const { publication } = sheet;
                            const EditionIcon =
                              publication.state === "first" ||
                              publication.state === "unchanged"
                                ? BadgeCheck
                                : RotateCw;
                            return (
                              <li
                                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_8rem_9.5rem] sm:gap-3"
                                key={sheet.sheetId}
                              >
                                <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:col-span-1">
                                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                                    {courseName(
                                      sheet.courseId,
                                      sheet.courseCode,
                                    )}
                                  </span>
                                  <bdi className="rounded bg-muted px-1.5 text-xs text-muted-foreground">
                                    {sheet.courseCode}
                                  </bdi>
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  {t("students", { count: sheet.students })}
                                </span>
                                <span className="space-y-1">
                                  <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
                                    <EditionIcon
                                      className="size-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    {t(`publicationDetails.state.${publication.state}`)}
                                  </span>
                                  {publication.previous && (
                                    <span className="block text-xs text-muted-foreground">
                                      {t("publicationDetails.previous", {
                                        release: publication.previous.id.slice(-8),
                                        date: publication.lastActivatedAt
                                          ? formatReleaseDate(
                                              publication.lastActivatedAt,
                                              locale,
                                            )
                                          : t("publicationDetails.unavailable"),
                                      })}
                                    </span>
                                  )}
                                </span>
                                <span className="col-span-full text-xs text-muted-foreground">
                                  {t(
                                    "publicationDetails.changes",
                                    publication.changes,
                                  )}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t("windowNote")}
                      </p>
                    </>
                  ) : (
                    <p>{t("previewEmpty")}</p>
                  )}
                  {preview.blocked.length > 0 && (
                    <div className="space-y-2 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3">
                      <h4 className="flex items-center gap-2 font-semibold">
                        <CircleAlert
                          aria-hidden="true"
                          className="size-4 text-amber-500"
                        />
                        {t("batch.blocked", { count: preview.blocked.length })}
                      </h4>
                      <ul className="space-y-1">
                        {preview.blocked.map((item) => (
                          <li key={item.courseId}>
                            {courseName(item.courseId, item.courseCode)} ·{" "}
                            <bdi>{item.courseCode}</bdi> ·{" "}
                            {t(`batch.${item.reason}`)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {tool === "withdraw" && (
          <div className="space-y-3 rounded-xl border border-destructive/25 bg-destructive/5 p-3 sm:p-4">
            <h4 className="font-semibold">{t("withdrawTool")}</h4>
            <p className="text-sm leading-6 text-muted-foreground">
              {t("withdrawHelp")}
            </p>
            {!canUseReleaseScope && (
              <p className="text-sm">{t("selectScope")}</p>
            )}
            <Button
              variant="outline"
              className="h-auto min-h-10 whitespace-normal border-destructive/40 text-destructive"
              disabled={!canUseReleaseScope || busy}
              onClick={() => setConfirmWithdrawal(true)}
            >
              <Undo2 aria-hidden="true" />
              {t("withdraw")}
            </Button>
            <ConfirmDialog
              dir={locale === "ar" ? "rtl" : "ltr"}
              open={confirmWithdrawal}
              onOpenChange={setConfirmWithdrawal}
              title={t("withdraw")}
              description={t("withdrawHelp")}
              confirmLabel={t("confirmWithdraw")}
              cancelLabel={locale === "ar" ? "إلغاء" : "Cancel"}
              disabled={busy}
              onConfirm={() =>
                run(async () => {
                  await publishGradesBulk({ ...scope, isPublished: false });
                  setPreview(null);
                  setConfirmWithdrawal(false);
                  toast.success(t("withdrawn"));
                  invalidatePublication();
                })
              }
            />
          </div>
        )}
        {toolQuery &&
          (!sheetId ? (
            <p className="text-sm text-muted-foreground">{t("selectSheet")}</p>
          ) : toolQuery.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("loadingTool")}
            </p>
          ) : (
            toolQuery.error && (
              <RetryState
                compact
                message={getApiErrorMessage(toolQuery.error)}
                error={toolQuery.error}
                retrying={toolQuery.isFetching}
                onRetry={() => toolQuery.refetch()}
              />
            )
          ))}
        {tool === "history" && sheetId && history && (
          <div className="rounded-xl border p-3 text-sm space-y-2">
            <h4 className="flex items-center gap-2 font-semibold">
              <ListChecks aria-hidden="true" className="size-4 text-primary" />
              {t("history")}
            </h4>
            <HelpNote
              title={
                locale === "ar"
                  ? "كيف تقرأ سجل الإصدارات والمهام؟"
                  : "How to read releases and pending jobs"
              }
            >
              <p className="text-xs leading-6 text-muted-foreground">
                {locale === "ar"
                  ? "هذا سجل آخر 50 نسخة منشورة للمكوّن المحدد. «مفعّل» هي النسخة التي يقرأها الطالب عند السماح بعرضها. المهام المتبقية لتحديث السجل الأكاديمي وإرسال الإشعارات؛ لا يلزم سحب النسخة لتعديل الدرجات: أعد فتح كشف الكنترول، صحّح واعتمد ثم انشر نسخة بديلة، وتبقى السابقة ظاهرة حتى تفعيل البديل."
                  : "This lists the latest 50 published snapshots for the selected component. Active is the snapshot students read when viewing is allowed. Pending jobs update academic records and notifications. To correct marks, reopen Control, edit, approve and publish a replacement; the previous snapshot stays visible until replacement. Withdrawal is not required for corrections."}
              </p>
            </HelpNote>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || historyQuery.isFetching}
              onClick={() => void historyQuery.refetch()}
            >
              <RotateCw aria-hidden="true" />
              {locale === "ar"
                ? "تحديث سجل النشر والمهام"
                : "Refresh releases and jobs"}
            </Button>
            <p>{t("pendingJobs", { count: history.pendingJobs })}</p>
            {history.pendingJobs > 0 && (
              <p className="flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-400/5 p-3 text-xs leading-6 text-muted-foreground">
                <HistoryIcon className="h-4 w-4 shrink-0 text-amber-400" />
                {locale === "ar"
                  ? "هذه مهام تسوية السجل الأكاديمي والإشعارات. يمكن للطالب عرض نتيجة الميدترم قبل اكتمال النهائي إذا كان الإصدار مفعّلًا وعرضه متاحًا."
                  : "These jobs reconcile academic records and send notifications. Students can view midterm results before final marks are complete when the midterm release is active and viewing is allowed."}
              </p>
            )}
            {history.pendingJobs > 0 && isAdmin && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api.post("/admin/grades/control-jobs/retry");
                    await historyQuery.refetch();
                  })
                }
              >
                {t("retryJobs")}
              </Button>
            )}
            <DataTableShell
              mobileCards={{
                identity: "version",
                summary: ["version", "date", "publisher", "status", "jobs"],
              }}
              columns={historyColumns}
              data={history.releases}
              keyExtractor={(row) => row._id}
              emptyMessage={
                locale === "ar"
                  ? "لا توجد نسخ منشورة لهذا المكوّن بعد"
                  : "No published snapshots for this component yet"
              }
            />
          </div>
        )}
        {tool === "policy" && sheetId && policy && (
          <div className="rounded-xl border p-3 grid gap-3 sm:grid-cols-3">
            <h4 className="flex items-center gap-2 font-semibold sm:col-span-3">
              <ShieldCheck aria-hidden="true" className="size-4 text-primary" />
              {t("policy")}
            </h4>
            <Label>
              {t("pass")}
              <Input
                type="number"
                disabled={busy}
                min={0}
                max={100}
                value={policy.rules.passPercentage}
                onChange={(e) =>
                  setPolicyDraft({
                    ...policy,
                    rules: {
                      ...policy.rules,
                      passPercentage: Number(e.target.value),
                    },
                  })
                }
              />
            </Label>
            <Label>
              {t("finalMinimum")}
              <Input
                type="number"
                disabled={busy}
                min={0}
                max={100}
                value={policy.rules.finalMinimumPercentage}
                onChange={(e) =>
                  setPolicyDraft({
                    ...policy,
                    rules: {
                      ...policy.rules,
                      finalMinimumPercentage: Number(e.target.value),
                    },
                  })
                }
              />
            </Label>
            <Select
              value="best"
              disabled={busy}
              onValueChange={(v) =>
                setPolicyDraft({
                  ...policy,
                  rules: { ...policy.rules, retake: v as "latest" | "best" },
                })
              }
            >
              <SelectTrigger aria-label={t("retake")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent dir={locale === "ar" ? "rtl" : "ltr"}>
                <SelectItem value="best">{t("best")}</SelectItem>
              </SelectContent>
            </Select>
            <HelpNote
              className="sm:col-span-3"
              title={
                locale === "ar" ? "حدود سياسة النتيجة" : "Result policy rules"
              }
            >
              {t("policyNote")}
            </HelpNote>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const res = await api.patch<Policy>(
                    `/admin/grades/control-policy/${sheetId}`,
                    { ...policy.rules, version: policy.version },
                  );
                  queryClient.setQueryData(
                    ["control-release-policy", sheetId],
                    res.data,
                  );
                  setPolicyDraft(null);
                  setPreview(null);
                  toast.success(t("saved"));
                })
              }
            >
              {t("savePolicy")}
            </Button>
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}
      </div>
      {(tool === "publication" || tool === "withdraw") && (
        <HelpNote
          title={
            locale === "ar"
              ? "إرشادات التصحيح والسحب ومهلة الاتصال"
              : "Correction, withdrawal and timeout guidance"
          }
        >
          <p className="text-xs leading-6 text-muted-foreground">
            {t("actionHelp")}
          </p>
          <p className="text-xs leading-6 text-muted-foreground">
            {locale === "ar"
              ? "إذا انتهى طلب النشر بمهلة اتصال (504)، حدّث سجل الإصدارات أولًا للتحقق من النسخة المفعّلة؛ قد يكون الحفظ اكتمل رغم انقطاع الرد. لا تسحب النسخة لمجرد ظهور المهام المنتظرة."
              : "If publication times out (504), refresh release history first to check the active snapshot: the commit may have succeeded before the response was lost. Pending jobs alone do not require withdrawal."}
          </p>
        </HelpNote>
      )}
      {tool === "publication" && preview && studentPreviewOpen && (
        <StudentReleasePreviewDialog
          locale={locale === "ar" ? "ar" : "en"}
          request={{
            mode: "candidate",
            scope: readyScope,
            releaseDigests: readyDigests,
          }}
          onClose={() => setStudentPreviewOpen(false)}
        />
      )}
      {canPublish && publishedPreviewOpen && (
        <StudentReleasePreviewDialog
          locale={locale === "ar" ? "ar" : "en"}
          request={{
            mode: "published",
            scope: { academicYear: year, semester },
          }}
          onClose={() => setPublishedPreviewOpen(false)}
        />
      )}
      {tool === "publication" && preview && (
        <ConfirmDialog
          dir={locale === "ar" ? "rtl" : "ltr"}
          open={confirmPublication}
          onOpenChange={setConfirmPublication}
          title={t("batch.confirmTitle", { count: readySheets.length })}
          description={
            <span className="block space-y-2">
              <span>
                {t("batch.confirmDescription")} · <bdi>{year}</bdi> ·{" "}
                {t(semester)} · {t(component)}
              </span>
              <span role="list" className="block max-h-48 overflow-y-auto">
                {readySheets.map((sheet) => (
                  <span
                    role="listitem"
                    className="block py-1"
                    key={sheet.sheetId}
                  >
                    {courseName(sheet.courseId, sheet.courseCode)} ·{" "}
                    <bdi>{sheet.courseCode}</bdi> ·{" "}
                    {t(`publicationDetails.state.${sheet.publication.state}`)}
                    <span className="block text-xs">
                      {t(
                        "publicationDetails.changes",
                        sheet.publication.changes,
                      )}
                    </span>
                  </span>
                ))}
              </span>
            </span>
          }
          confirmLabel={t("batch.confirm")}
          cancelLabel={t("batch.cancel")}
          destructive={false}
          disabled={busy || !readySheets.length}
          onConfirm={() => {
            if (!readySheets.length || busy) return;
            void run(async () => {
              let result;
              try {
                result = await publishGradesBulk({
                  ...readyScope,
                  isPublished: true,
                  releaseDigests: readyDigests,
                  releaseBaselines: Object.fromEntries(
                    readySheets.map(({ sheetId, publication }) => [
                      sheetId,
                      publication.baseline,
                    ]),
                  ),
                });
              } catch (err) {
                if (isAxiosError(err) && err.response?.status === 409) {
                  setPreview(null);
                  setConfirmPublication(false);
                  setError(t("publicationDetails.recheck"));
                  return;
                }
                throw err;
              }
              selectCourses(
                selectedCourses.filter(
                  (id) => !readyScope.courseIds.includes(id),
                ),
              );
              setPublicationReceipt({
                scopeKey: receiptScopeKey,
                releases: result.published ?? [],
              });
              toast.success(t("activated"));
              invalidatePublication();
            });
          }}
        />
      )}
    </section>
  );
}
