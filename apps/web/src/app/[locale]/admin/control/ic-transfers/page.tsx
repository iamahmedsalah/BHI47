"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import {
  ArrowRightLeft,
  CheckCircle2,
  CircleAlert,
  Inbox,
  Loader2,
  RefreshCw,
  ListChecks,
} from "lucide-react";
import { type Semester } from "@student-portal/shared";
import { PermissionGuard } from "@/components/ui/permission-guard";
import { useAuth } from "@/providers/auth-provider";
import {
  AcademicYearSelect,
  useAcademicYearOptions,
  AcademicYearRetry,
} from "@/components/ui/academic-year-select";
import { PageTitleBanner } from "@/components/ui/page-title-banner";
import { Button } from "@/components/ui/button";
import { FilterBar } from "@/components/ui/filter-bar";
import {
  DataTableShell,
  type ColumnDef,
} from "@/components/ui/data-table-shell";
import { TableCell } from "@/components/ui/table";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
  SelectItem,
} from "@/components/ui/select";
import {
  ControlWorkspaceNav,
  icPermissions,
} from "@/features/control/components/control-workspace-nav";
import {
  carryIcGrades,
  controlKeys,
  listIcTransfers,
  openControlSheet,
  type IcQueueRow as Row,
} from "@/features/control/api";
import { getApiErrorMessage } from "@/lib/api";

const key = (row: Row) =>
  row.courseId + ":" + row.studentId + ":" + row.source.fingerprint;
const size = 25;
const tabs = ["all", "ready", "attention", "carried"] as const;
export default function Page() {
  return (
    <PermissionGuard permissions={icPermissions}>
      <Queue />
    </PermissionGuard>
  );
}

function Queue() {
  const locale = useLocale(),
    ar = locale === "ar",
    dir = ar ? "rtl" : "ltr";
  const text = (a: string, e: string) => (ar ? a : e);
  const t = useTranslations("controlAttempts");
  const { user } = useAuth();
  const years = useAcademicYearOptions();
  const [year, setYear] = useState("");
  const [term, setTerm] = useState<Semester>();
  const academicYear =
    year || years.data?.currentYear || years.data?.items[0] || "";
  const semester = term ?? years.data?.currentSemester ?? "summer";
  const [level, setLevel] = useState("all"),
    [course, setCourse] = useState("all");
  const [tab, setTab] = useState<(typeof tabs)[number]>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<string[]>([]);
  const [batch, setBatch] = useState<{
    academicYear: string;
    semester: Semester;
    rows: Row[];
  }>();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [outcomes, setOutcomes] = useState<Map<string, string>>();
  const client = useQueryClient();
  const q = useQuery({
    queryKey: [
      ...controlKeys.all,
      "ic-transfers",
      user?._id,
      academicYear,
      semester,
    ],
    queryFn: ({ signal }) => listIcTransfers(academicYear, semester, signal),
    enabled: !!academicYear,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const names = {
    ready: text("جاهز للترحيل", "Ready"),
    registration: text(
      "يحتاج تسجيلًا معتمدًا",
      "Approved registration required",
    ),
    locked: text("كشف مغلق أو قيد الاعتماد", "Sheet locked or under review"),
    occupied: text("توجد درجات سابقة", "Existing marks"),
    scheme: text("توزيع الدرجات مختلف", "Different grading scheme"),
    create: text("يلزم إنشاء الكشوف", "Sheets must be created"),
    missing: text("درجات ناقصة", "Missing marks"),
    carried: text("تم الترحيل", "Transferred"),
  };
  const reset = () => {
    setPage(1);
    setSelection([]);
  };
  const resetTerm = () => {
    reset();
    setCourse("all");
    setLevel("all");
    setTab("all");
    setSearch("");
  };
  const title = (row: Row) =>
    (ar ? row.courseNameAr : row.courseNameEn) || row.courseName;
  const student = (row: Row) => (ar ? row.nameAr : row.name) || row.name;
  const matches = (row: Row, view: typeof tab) =>
    view === "all" ||
    row.state === view ||
    (view === "attention" && !["ready", "carried"].includes(row.state));
  const all = q.isError ? [] : (q.data ?? []);
  const levels = Array.from(new Set(all.map((r) => r.courseLevel))).sort();
  const scoped = all.filter((r) => level === "all" || r.courseLevel === level);
  const courses = Array.from(
    new Map(scoped.map((r) => [r.courseId, r])).values(),
  ).sort((a, b) => a.courseCode.localeCompare(b.courseCode));
  const filtered = scoped.filter(
    (r) =>
      (course === "all" || r.courseId === course) &&
      [
        r.name,
        r.nameAr,
        r.studentCode,
        r.courseCode,
        r.courseName,
        r.courseNameAr,
        r.courseNameEn,
      ]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const rows = filtered.filter((r) => matches(r, tab));
  const ready = rows.filter((r) => r.state === "ready");
  const selectedKeys = new Set(selection);
  const selected = ready.filter((r) => selectedKeys.has(key(r)));
  const pages = Math.max(1, Math.ceil(rows.length / size)),
    current = Math.min(page, pages);
  const mark = (r: Row, component: string) => {
    const m = r.source.marks.find((m) => m.component === component);
    return (
      <bdi className="font-mono font-medium" dir="ltr">
        {!m
          ? "—"
          : m.status === "present"
            ? m.grade + " / " + m.maxGrade
            : t("states." + m.status)}
      </bdi>
    );
  };
  const columns: ColumnDef<Row>[] = [
    {
      key: "student",
      header: t("student"),
      render: (r) => (
        <TableCell>
          <strong>{student(r)}</strong>
          <div className="text-muted-foreground">
            <bdi>{r.studentCode}</bdi>
          </div>
        </TableCell>
      ),
    },
    {
      key: "course",
      header: text("المقرر والمستوى", "Course & level"),
      render: (r) => (
        <TableCell>
          <span className="font-medium text-primary">
            <bdi>{r.courseCode}</bdi> · {title(r)}
          </span>
          <div className="text-muted-foreground">
            {levelLabel(r.courseLevel)}
          </div>
        </TableCell>
      ),
    },
    {
      key: "source",
      header: text("فصل IC", "IC term"),
      render: (r) => (
        <TableCell>
          {t("semesters." + r.source.semester)}{" "}
          <bdi dir="ltr">{r.source.academicYear}</bdi>
        </TableCell>
      ),
    },
    ...["coursework", "midterm"].map((component) => ({
      key: component,
      header: t(component),
      render: (r: Row) => <TableCell>{mark(r, component)}</TableCell>,
    })),
    {
      key: "state",
      header: text("حالة الترحيل", "Transfer status"),
      render: (r) => (
        <TableCell>
          <span
            className={
              "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs " +
              (r.state === "ready"
                ? "border-primary/30 bg-primary/10 text-primary"
                : r.state === "carried"
                  ? "text-muted-foreground"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300")
            }
          >
            {r.state === "ready" ? (
              <ListChecks className="size-4" />
            ) : r.state === "carried" ? (
              <CheckCircle2 className="size-4" />
            ) : (
              <CircleAlert className="size-4" />
            )}
            {names[r.state]}
          </span>
        </TableCell>
      ),
    },
  ];
  function levelLabel(v: string) {
    return v === "unassigned"
      ? text("بدون مستوى", "Unassigned")
      : text("المستوى ", "Level ") + v;
  }
  function dropdown(
    value: string,
    label: string,
    options: string[],
    format: (v: string) => string,
    onChange: (v: string) => void,
  ) {
    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent dir={dir}>
          {options.map((v) => (
            <SelectItem key={v} value={v}>
              {format(v)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  async function transfer() {
    if (!batch || running || outcomes) return;
    setRunning(true);
    const results = new Map<string, string>();
    const sheets = new Map<string, Promise<string>>();
    try {
      for (const row of batch.rows) {
        try {
          if (!sheets.has(row.courseId))
            sheets.set(
              row.courseId,
              openControlSheet({
                academicYear: batch.academicYear,
                semester: batch.semester,
                courseId: row.courseId,
                component: "final",
              }).then((res) => res.sheet.id),
            );
          const sheet = await sheets.get(row.courseId)!;
          await carryIcGrades(
            sheet,
            row.source.finalId,
            row.source.fingerprint,
          );
          results.set(key(row), "");
        } catch (error) {
          results.set(key(row), getApiErrorMessage(error));
        }
        setProgress(results.size);
      }
      setOutcomes(results);
      setSelection([]);
      await client.invalidateQueries({ queryKey: controlKeys.all });
    } finally {
      setRunning(false);
    }
  }
  const success = outcomes
    ? [...outcomes.values()].filter((v) => !v).length
    : 0;
  const close = () => {
    if (!running) {
      setBatch(undefined);
      setOutcomes(undefined);
      setProgress(0);
    }
  };
  const tabNames = {
    all: text("كل الحالات", "All cases"),
    ready: text("جاهز للترحيل", "Ready"),
    attention: text("يحتاج مراجعة", "Needs review"),
    carried: names.carried,
  };
  const icons = {
    all: Inbox,
    ready: ListChecks,
    attention: CircleAlert,
    carried: CheckCircle2,
  };
  return (
    <div dir={dir} className="space-y-5">
      <PageTitleBanner
        title={text("ترحيل طلاب IC", "IC transfers")}
        subtitle={text(
          "اختر الفصل المستهدف لمراجعة حالات غير مكتمل في جميع مقرراتك. يُحسب كل طالب في كل مقرر كحالة مستقلة.",
          "Choose a destination to review incomplete attempts across your courses. Each student and course counts as one case.",
        )}
        icon={<ArrowRightLeft className="size-6 text-primary" />}
      />
      <ControlWorkspaceNav
        section="ic"
        locale={locale}
        sheetsHref={"/" + locale + "/admin/control"}
        petitionsHref={"/" + locale + "/admin/control/petitions"}
      />
      <div className="grid items-end gap-3 rounded-2xl border bg-card p-4 sm:grid-cols-[1fr_1fr_auto]">
        <AcademicYearSelect
          label={text("العام المستهدف", "Destination year")}
          inlineError={false}
          value={academicYear}
          onChange={(v) => {
            setYear(v);
            resetTerm();
          }}
        />
        <div className="min-w-0 space-y-1.5">
          <p className="text-sm font-medium">
            {text("الفصل المستهدف", "Destination term")}
          </p>
          {dropdown(
            semester,
            text("الفصل المستهدف", "Destination term"),
            ["first", "second", "summer"],
            (v) => t("semesters." + v),
            (v) => {
              setTerm(v as Semester);
              resetTerm();
            },
          )}
        </div>
        <Button
          variant="outline"
          disabled={q.isFetching || !academicYear}
          onClick={() => void q.refetch()}
        >
          <RefreshCw className={q.isFetching ? "animate-spin" : ""} />
          {text("تحديث الحالات", "Refresh")}
        </Button>
      </div>
      <AcademicYearRetry years={years} />
      <div data-admin-tab-strip="">
        {tabs.map((view) => {
          const Icon = icons[view];
          return (
            <Button
              key={view}
              variant={tab === view ? "secondary" : "outline"}
              aria-pressed={tab === view}
              onClick={() => {
                setTab(view);
                reset();
              }}
            >
              <Icon />
              {tabNames[view]}{" "}
              <span className="rounded-md bg-background/30 px-2">
                {filtered.filter((r) => matches(r, view)).length}
              </span>
            </Button>
          );
        })}
      </div>
      <FilterBar
        compact
        wrapFilters
        search={search}
        searchPlaceholder={text(
          "ابحث باسم الطالب أو المقرر أو الكود",
          "Search student, course or code",
        )}
        onSearchChange={(v) => {
          setSearch(v);
          reset();
        }}
      >
        {dropdown(
          level,
          text("المستوى", "Level"),
          ["all", ...levels],
          (v) =>
            v === "all" ? text("كل المستويات", "All levels") : levelLabel(v),
          (v) => {
            setLevel(v);
            setCourse("all");
            reset();
          },
        )}
        {dropdown(
          course,
          text("المقرر", "Course"),
          ["all", ...courses.map((c) => c.courseId)],
          (v) => {
            const row = courses.find((c) => c.courseId === v);
            return row
              ? row.courseCode + " · " + title(row)
              : text("كل المقررات", "All courses");
          },
          (v) => {
            setCourse(v);
            reset();
          },
        )}
      </FilterBar>
      {ready.length > 0 && (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 shadow-sm">
          <Button
            variant="outline"
            onClick={() =>
              setSelection(
                selected.length === ready.length ? [] : ready.map(key),
              )
            }
          >
            {selected.length === ready.length
              ? text("إلغاء التحديد", "Clear selection")
              : text("تحديد كل الجاهزين", "Select all ready")}{" "}
            ({ready.length})
          </Button>
          <span className="text-sm text-muted-foreground">
            {text("المحدد", "Selected")} {selected.length} ·{" "}
            {new Set(selected.map((r) => r.courseId)).size}{" "}
            {text("مقرر", "courses")}
          </span>
          <Button
            className="ms-auto"
            disabled={!selected.length || q.isFetching}
            onClick={() => setBatch({ academicYear, semester, rows: selected })}
          >
            <ArrowRightLeft />
            {text("مراجعة الترحيل", "Review transfer")}
          </Button>
        </div>
      )}
      <DataTableShell
        columns={columns}
        data={rows.slice((current - 1) * size, current * size)}
        keyExtractor={key}
        enableSelection
        isRowSelectable={(r) => r.state === "ready"}
        selectedKeys={selected.map(key)}
        onSelectedKeysChange={setSelection}
        mobileCards={{
          identity: "student",
          summary: [
            "student",
            "course",
            "source",
            "coursework",
            "midterm",
            "state",
          ],
        }}
        selectionLabels={{
          all: text("تحديد الجاهزين في الصفحة", "Select ready on this page"),
          row: (r) => r.studentCode + " " + r.courseCode,
          details: (r) => student(r),
        }}
        isLoading={years.isLoading || q.isLoading}
        isError={q.isError}
        error={q.error}
        errorMessage={text("تعذر تحميل حالات IC", "Could not load IC cases")}
        onRetry={() => q.refetch()}
        retrying={q.isFetching}
        emptyMessage={text(
          "لا توجد حالات مطابقة. راجع الفصل المستهدف والفلاتر.",
          "No matching cases. Check destination and filters.",
        )}
      />
      {pages > 1 && (
        <div className="flex items-center justify-center gap-3">
          <Button
            variant="outline"
            disabled={current === 1}
            onClick={() => setPage(current - 1)}
          >
            {t("previousPage")}
          </Button>
          {current} / {pages}
          <Button
            variant="outline"
            disabled={current === pages}
            onClick={() => setPage(current + 1)}
          >
            {t("nextPage")}
          </Button>
        </div>
      )}
      {batch && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <DialogContent
            flush
            dir={dir}
            className="max-w-2xl"
            closeButtonClassName={running ? "hidden" : undefined}
          >
            <DialogHeader>
              <DialogTitle>
                {outcomes
                  ? text("نتيجة الترحيل", "Transfer results")
                  : text("مراجعة الترحيل", "Review transfer")}
              </DialogTitle>
              <DialogDescription>
                {t("semesters." + batch.semester)} ·{" "}
                <bdi dir="ltr">{batch.academicYear}</bdi> ·{" "}
                {new Set(batch.rows.map((r) => r.studentId)).size}{" "}
                {text("طالب", "students")} ·{" "}
                {new Set(batch.rows.map((r) => r.courseId)).size}{" "}
                {text("مقرر", "courses")}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3 text-sm">
              <p role="status">
                {outcomes
                  ? text("نجح الترحيل", "Transferred") +
                    " " +
                    success +
                    " / " +
                    batch.rows.length
                  : running
                    ? progress + " / " + batch.rows.length
                    : text(
                        "سيتم إنشاء الكشوف الناقصة ونسخ أعمال السنة والميدترم فقط. يظل النهائي للرصد في الفصل الجديد. اترك النافذة مفتوحة حتى الانتهاء.",
                        "Missing sheets will be created. Only coursework and midterm will be copied. Enter the new final separately. Keep this window open until completion.",
                      )}
              </p>
              {batch.rows.map((r) => (
                <div key={key(r)} className="rounded-xl border p-3">
                  <strong>
                    {student(r)} · <bdi>{r.studentCode}</bdi>
                  </strong>{" "}
                  · {r.courseCode} {title(r)}
                  <p className="my-1 text-xs text-muted-foreground">
                    {t("semesters." + r.source.semester)} ·{" "}
                    <bdi dir="ltr">{r.source.academicYear}</bdi>
                  </p>
                  <div className="flex flex-wrap gap-3">
                    {t("coursework")} {mark(r, "coursework")} {t("midterm")}{" "}
                    {mark(r, "midterm")}
                  </div>
                  {outcomes && (
                    <p
                      className={
                        outcomes.get(key(r)) ? "text-danger" : "text-primary"
                      }
                    >
                      {outcomes.get(key(r)) || names.carried}
                    </p>
                  )}
                </div>
              ))}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" disabled={running} onClick={close}>
                {t("close")}
              </Button>
              {!outcomes && (
                <Button disabled={running} onClick={() => void transfer()}>
                  {running ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    <CheckCircle2 />
                  )}
                  {text("تأكيد الترحيل", "Confirm transfer")} (
                  {batch.rows.length})
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
