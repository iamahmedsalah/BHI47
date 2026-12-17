"use client";
import { ControlReleasePanel } from "@/features/grades/components/control-release-panel";
import { HelpNote } from "@/components/ui/help-note";

import { Suspense, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { normalizeSearchText } from "@/lib/search-text";
import {
  AlertTriangle,
  Award,
  CalendarClock,
  ClipboardList,
  Download,
  FileCheck2,
  FileEdit,
  Loader2,
  MoreVertical,
  RefreshCw,
  UploadCloud,
} from "lucide-react";
import { toast } from "sonner";

import api, { getApiErrorMessage, type PaginatedResponse } from "@/lib/api";
import { downloadExcel } from "@/lib/utils";
import { useAuth } from "@/providers/auth-provider";
import { Button } from "@/components/ui/button";
import {
  DataTableShell,
  type ColumnDef,
} from "@/components/ui/data-table-shell";
import { DataUploadDialog } from "@/components/ui/data-upload-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { FilterBar } from "@/components/ui/filter-bar";
import { PageSkeletonLoader } from "@/components/ui/page-suspense-fallback";
import { AdminActionGroup } from '@/components/admin/action-group';
import { PageTitleBanner } from "@/components/ui/page-title-banner";
import { PermissionGuard } from "@/components/ui/permission-guard";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { TableCell } from "@/components/ui/table";
import { deleteGrade, listAdminGrades, listGradeExportRows, saveGrade, updateGrade, type GradeItem } from "@/features/grades/api";
import { GradeFormDialog } from "@/features/grades/components/grade-form-dialog";
import { RecalculateLevelsModal } from "@/features/grades/components/recalculate-levels-modal";
import { AuditWarningsModal } from "@/features/grades/components/audit-warnings-modal";
import { GradesPublishingModal } from "@/features/grades/components/grades-publishing-modal";
import { HistoricalPublicationModal } from "@/features/grades/components/historical-publication-modal";
import { OfficialScaleRegradeDialog } from "@/features/grades/components/official-scale-regrade-dialog";
import { getGradeAccess } from "@/features/grades/access";
import { calculateGradeScale, PERMISSIONS, STUDENT_READ_PERMISSIONS } from "@student-portal/shared";

interface CourseOption {
  _id: string;
  code: string;
  name: string;
  nameAr?: string;
  nameEn?: string;
}

const gradeImportColumns = [
  "studentCode",
  "courseCode",
  "examType",
  "grade",
  "maxGrade",
  "coursework",
  "midterm",
  "practical",
  "final",
  "total",
  "status",
  "academicYear",
  "semester",
];

function GradesPageContent() {
  const t = useTranslations("grades");
  const tCommon = useTranslations("common");
  const tControl = useTranslations("control");
  const params = useParams();
  const locale = params.locale as string;
  const isAr = locale === "ar";
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [activeTab, setActiveTab] = useState("midterm");
  const isControlComponent = [
    "midterm",
    "final",
    "coursework",
    "total",
  ].includes(activeTab);
  const access = getGradeAccess(user);
  const canUploadGrades = isAdmin;
  const canListCourses = isAdmin || Boolean(user?.permissions?.includes(PERMISSIONS.COURSES_READ));
  const canAddGrade = access.write && canListCourses;


  const [search, setSearch] = useState("");
  const settledSearch = normalizeSearchText(search);
  const [selectedCourse, setSelectedCourse] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isRecalculateOpen, setIsRecalculateOpen] = useState(false);
  const [isAuditWarningsOpen, setIsAuditWarningsOpen] = useState(false);
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const [isHistoricalPublishOpen, setIsHistoricalPublishOpen] = useState(false);
  const [isScaleRegradeOpen, setIsScaleRegradeOpen] = useState(false);
  const [gradeDraft, setGradeDraft] = useState<GradeItem | "new" | null>(null);
  const [gradeToRemove, setGradeToRemove] = useState<GradeItem | null>(null);
  const [savingGrade, setSavingGrade] = useState(false);
  const [removingGrade, setRemovingGrade] = useState(false);
  const [sortBy, setSortBy] = useState<string>("studentCode");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const limit = 10;

  const coursesQuery = useQuery({
    queryKey: ["grade-courses", user?._id],
    enabled: (access.read || access.write) && canListCourses,
    queryFn: async () => {
      const response = await api.get<PaginatedResponse<CourseOption>>(
        "/admin/courses",
        {
          params: { page: 1, limit: 100 },
        },
      );
      return response.data.items;
    },
  });

  const queryParams = {
    page,
    limit,
    examType: activeTab,
    sortBy,
    sortOrder,
    ...(settledSearch ? { studentCode: settledSearch } : {}),
    ...(selectedCourse !== "all" ? { courseCode: selectedCourse } : {}),
    ...(selectedStatus !== "all" ? { status: selectedStatus } : {}),
  };

  const gradesQuery = useQuery({
    queryKey: ["grades", user?._id, queryParams],
    enabled: access.read,
    queryFn: ({ signal }) => listAdminGrades(queryParams, signal),
  });

  const grades = gradesQuery.data?.items ?? [];
  const courseByCode = new Map(
    (coursesQuery.data ?? []).map((course) => [course.code, course]),
  );
  const localizedCourseName = (courseCode: string, fallback?: string) => {
    const course = courseByCode.get(courseCode);
    if (!course) return fallback || courseCode;
    return isAr
      ? course.nameAr || course.name || course.nameEn || courseCode
      : course.nameEn || course.name || course.nameAr || courseCode;
  };
  const total = gradesQuery.data?.total ?? 0;
  const totalPages = Math.max(1, gradesQuery.data?.totalPages ?? 1);
  const fromRow = total === 0 ? 0 : (page - 1) * limit + 1;
  const toRow = Math.min(page * limit, total);

  const refreshGrades = () =>
    queryClient.invalidateQueries({ queryKey: ["grades"] });

  const removeSelectedGrade = async (item: GradeItem) => {
    setRemovingGrade(true);
    try {
      await deleteGrade(item._id);
      await refreshGrades();
      toast.success(isAr ? "تم حذف الدرجة" : "Grade deleted");
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setRemovingGrade(false);
    }
  };

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const rows: GradeItem[] = [];
      let exportPage = 1;
      let exportTotalPages = 1;
      do {
        const result = await listGradeExportRows({
          ...queryParams,
          page: exportPage,
          limit: 100,
        });
        rows.push(...result.items);
        exportTotalPages = result.totalPages || 1;
        exportPage += 1;
      } while (exportPage <= exportTotalPages);

      downloadExcel(
        rows.map((item) => ({
          studentCode: item.studentCode,
          studentName: item.studentName ?? "",
          courseCode: item.courseCode,
          courseName: item.courseName ?? "",
          examType: item.examType,
          grade: item.grade,
          maxGrade: item.maxGrade,
          status: item.status,
          academicYear: item.academicYear,
          semester: item.semester,
          published: item.isPublished ? "Published" : "Hidden",
        })),
        [
          "Student Code",
          "Student Name",
          "Course Code",
          "Course Name",
          "Exam Type",
          "Grade",
          "Max Grade",
          "Status",
          "Academic Year",
          "Semester",
          "Published",
        ],
        `grades_export_${new Date().toISOString().slice(0, 10)}`,
      );
      toast.success(isAr ? "تم تجهيز ملف الدرجات" : "Grades export is ready");
    } catch (error) {
      toast.error(
        getApiErrorMessage(
          error,
          isAr ? "فشل تصدير الدرجات" : "Failed to export grades",
        ),
      );
    } finally {
      setIsExporting(false);
    }
  };

  const columns: ColumnDef<GradeItem>[] = [
    {
      key: "studentCode",
      header: isAr ? "كود الطالب" : "Student Code",
      sortable: true,
      render: (item) => (
        <TableCell className="p-4 font-mono">
          <bdi className="font-semibold text-foreground px-2 py-0.5 rounded-squircle bg-muted/60 border border-border/50 text-xs inline-block">
            {isAdmin || STUDENT_READ_PERMISSIONS.some((permission) => user?.permissions?.includes(permission)) ? (
              <Link
                className="text-primary underline-offset-4 hover:underline focus-visible:underline"
                href={`/${locale}/admin/students?tab=students&profile=${encodeURIComponent(item.studentCode)}&search=${encodeURIComponent(item.studentCode)}`}
              >
                {item.studentCode}
              </Link>
            ) : (
              item.studentCode
            )}
          </bdi>
        </TableCell>
      ),
    },
    {
      key: "studentName",
      header: isAr ? "اسم الطالب" : "Student Name",
      sortable: true,
      render: (item) => (
        <TableCell className="p-4 font-medium text-foreground">
          {item.studentName || "—"}
        </TableCell>
      ),
    },
    {
      key: "course",
      header: isAr ? "المقرر" : "Course",
      sortable: true,
      sortKey: "courseCode",
      render: (item) => (
        <TableCell className="p-4">
          <span className="font-semibold text-foreground block text-xs">
            {localizedCourseName(item.courseCode, item.courseName)}
          </span>
          <bdi className="font-mono text-[11px] text-muted-foreground mt-0.5 inline-block">
            {item.courseCode}
          </bdi>
        </TableCell>
      ),
    },
    {
      key: "grade",
      header: t("gradeValue"),
      sortable: true,
      render: (item) => {
        const pct =
          item.percentage ??
          (item.maxGrade > 0
            ? Math.round((item.grade / item.maxGrade) * 100)
            : 0);
        // Status takes priority over historical/stored letter grades.
        const letter =
          item.status && item.status !== "present"
            ? calculateGradeScale(pct, item.status).letter
            : item.letterGrade || calculateGradeScale(pct).letter;

        let letterBadgeClass = "border-border bg-muted/50 text-foreground";
        if (letter.startsWith("A")) {
          letterBadgeClass =
            "border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-bold";
        } else if (letter.startsWith("B")) {
          letterBadgeClass =
            "border-teal-500/30 bg-teal-500/15 text-teal-600 dark:text-teal-400 font-bold";
        } else if (letter.startsWith("C")) {
          letterBadgeClass =
            "border-amber-500/30 bg-amber-500/15 text-amber-600 dark:text-amber-400 font-bold";
        } else if (letter.startsWith("D")) {
          letterBadgeClass =
            "border-orange-500/30 bg-orange-500/15 text-orange-600 dark:text-orange-400 font-bold";
        } else if (letter === "F" || letter === "FX") {
          letterBadgeClass =
            "border-red-500/30 bg-red-500/15 text-red-600 dark:text-red-400 font-bold";
        }

        return (
          <TableCell className="p-4 font-mono">
            <div className="flex items-center gap-2 whitespace-nowrap">
              {item.examType === "final" && (
                <span
                  className={`rounded-squircle border px-2 py-0.5 text-xs font-semibold ${letterBadgeClass}`}
                >
                  {letter}
                </span>
              )}
              <span className="text-xs text-muted-foreground font-mono">
                {item.examType !== "final"
                  ? `${item.grade} / ${item.maxGrade}`
                  : `(${pct}%)`}
              </span>
            </div>
          </TableCell>
        );
      },
    },
    {
      key: "status",
      header: t("status"),
      render: (item) => (
        <TableCell className="p-4">
          <StatusBadge
            label={item.status}
            variant={
              item.status === "present"
                ? "success"
                : item.status === "absent"
                  ? "warning"
                  : "danger"
            }
          />
        </TableCell>
      ),
    },
    {
      key: "published",
      header: isAr ? "النشر" : "Published",
      render: (item) => (
        <TableCell className="p-4">
          <StatusBadge
            label={
              item.isPublished
                ? isAr
                  ? "منشور"
                  : "Published"
                : isAr
                  ? "مخفي"
                  : "Hidden"
            }
            variant={item.isPublished ? "success" : "danger"}
          />
        </TableCell>
      ),
    },
  ];

  if (access.write || access.remove) {
    columns.push({
      key: "actions",
      header: isAr ? "الإجراءات" : "Actions",
      render: (item) => (
        <TableCell className="p-4">
          {!item.controlManaged && (
            <DropdownMenu.Root dir={isAr ? "rtl" : "ltr"}>
              <DropdownMenu.Trigger asChild>
                <Button type="button" variant="ghost" size="icon"
                  aria-label={isAr ? "إجراءات الدرجة" : "Grade actions"}>
                  <MoreVertical className="size-4" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" className="z-50 min-w-40 space-y-0.5 rounded-xl border bg-popover p-1 text-popover-foreground shadow-xl">
                  {access.write && (
                    <DropdownMenu.Item onSelect={() => setGradeDraft(item)}
                      className="cursor-pointer rounded-md px-2.5 py-2 text-sm outline-none data-highlighted:bg-secondary">
                      {t("form.editTitle")}
                    </DropdownMenu.Item>
                  )}
                  {access.remove && (
                    <DropdownMenu.Item disabled={removingGrade} onSelect={() => setGradeToRemove(item)}
                      className="cursor-pointer rounded-md px-2.5 py-2 text-sm text-danger outline-none data-highlighted:bg-secondary data-disabled:opacity-50">
                      {isAr ? "حذف الدرجة" : "Delete grade"}
                    </DropdownMenu.Item>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </TableCell>
      ),
    });
  }

  return (
    <div className="animate-fade-in space-y-6 p-2 md:p-6">
      <PageTitleBanner
        title={t("title")}
        icon={<Award className="h-5 w-5" />}
        subtitle={
          isAr
            ? "إدارة درجات الاختبارات والنتائج الأكاديمية للطلاب."
            : "Manage exam grades, results, and student academic progress."
        }
      />
      {access.read && (
        <div data-admin-tab-strip="" role="group" aria-label={isAr ? "مكوّنات الدرجات" : "Grade components"}>
          {[
            {
              key: "final",
              label: isAr ? "الامتحان النهائي" : "Final Exam",
              shortLabel: isAr ? "النهائي" : "Final",
              icon: FileCheck2,
            },
            {
              key: "midterm",
              label: isAr ? "الميدتيرم" : "Midterm Exam",
              shortLabel: isAr ? "الميدتيرم" : "Midterm",
              icon: FileEdit,
            },
            {
              key: "coursework",
              label: isAr ? "أعمال السنة" : "Coursework",
              shortLabel: isAr ? "أعمال السنة" : "Coursework",
              icon: ClipboardList,
            },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={activeTab === tab.key}
              aria-label={tab.label}
              onClick={() => {
                setActiveTab(tab.key);
                setPage(1);
              }}
            >
              <tab.icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="md:hidden">{tab.shortLabel}</span>
              <span className="hidden md:inline">{tab.label}</span>
            </button>
          ))}
        </div>
      )}

      <AdminActionGroup rtl={isAr} actions={[
        canAddGrade && {
          id: "add-grade",
          label: t("form.addTitle"),
          icon: <FileEdit />,
          size: "default",
          onSelect: () => setGradeDraft("new"),
        },
        canUploadGrades && !isControlComponent && {
          id: "upload",
          label: isAr ? "رفع الدرجات" : "Upload Grades",
          icon: <UploadCloud />,
          shortcut: true,
          size: "default",
          onSelect: () => setIsUploadOpen(true),
        },
        access.exportRows && {
          id: "export",
          label: isAr ? "تصدير" : "Export",
          icon: isExporting ? <Loader2 className="animate-spin" /> : <Download />,
          size: "default",
          disabled: isExporting,
          onSelect: handleExport,
        },
        access.historical && {
          id: "publish-history",
          label: isAr ? "نشر الدرجات التاريخية" : "Publish historical grades",
          icon: <UploadCloud />,
          size: "default",
          onSelect: () => setIsHistoricalPublishOpen(true),
        },
        access.visibility && {
          id: "visibility",
          label: isAr ? "إتاحة النتائج وجدولتها" : "Results visibility and schedule",
          icon: <CalendarClock />,
          size: "default",
          onSelect: () => setIsPublishModalOpen(true),
        },
        access.academicProgress && {
          id: "recalculate",
          label: isAr ? "إعادة حساب المعدل والمستويات" : "Recalculate GPA and levels",
          icon: <RefreshCw className="text-sky-400" />,
          size: "default",
          className: "border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20",
          onSelect: () => setIsRecalculateOpen(true),
        },
        isAdmin && {
          id: "regrade-official-scale",
          label: isAr ? "إعادة حساب التقديرات الرسمية" : "Recalculate official grades",
          icon: <Award />,
          onSelect: () => setIsScaleRegradeOpen(true),
        },
        access.academicProgress && {
          id: "audit",
          label: isAr ? "تدقيق إنذارات الـ CGPA" : "Audit CGPA Warnings",
          icon: <AlertTriangle className="text-amber-400" />,
          size: "default",
          className: "border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20",
          onSelect: () => setIsAuditWarningsOpen(true),
        },
      ]} />
      {access.historical && (
        <HistoricalPublicationModal
          open={isHistoricalPublishOpen}
          onOpenChange={setIsHistoricalPublishOpen}
          isAr={isAr}
        />
      )}
      {access.publish && <ControlReleasePanel locale={locale} />}
      {isAdmin && isScaleRegradeOpen && (
        <OfficialScaleRegradeDialog
          isAr={isAr}
          onClose={() => setIsScaleRegradeOpen(false)}
          onCompleted={() => void queryClient.invalidateQueries()}
        />
      )}
      {access.read && (
        <>
          <HelpNote
            title={isAr ? "ملاحظات إتاحة النتائج" : "Result visibility notes"}
          >
            {tControl("visibilityNote")}
          </HelpNote>

          <FilterBar
            compact
            search={search}
            onSearchChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            searchPlaceholder={
              isAr ? "بحث بكود الطالب..." : "Search by student code..."
            }
          >
            <Select
              value={selectedStatus}
              onValueChange={(value) => {
                setSelectedStatus(value);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-full sm:w-45">
                <SelectValue placeholder={t("status")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {isAr ? "كل الحالات" : "All statuses"}
                </SelectItem>
                <SelectItem value="present">{isAr ? "حاضر" : "Present"}</SelectItem>
                <SelectItem value="absent">{isAr ? "غائب" : "Absent"}</SelectItem>
                <SelectItem value="banned">{isAr ? "محروم" : "Banned"}</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={selectedCourse}
              onValueChange={(value) => {
                setSelectedCourse(value);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-full sm:w-60">
                <SelectValue placeholder={isAr ? "المقرر" : "Course"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {isAr ? "كل المقررات" : "All courses"}
                </SelectItem>
                {(coursesQuery.data ?? []).map((course) => (
                  <SelectItem key={course._id} value={course.code}>
                    {course.code} -{" "}
                    {isAr
                      ? course.nameAr || course.name
                      : course.nameEn || course.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={`${sortBy}:${sortOrder}`}
              onValueChange={(val) => {
                const [f, o] = val.split(":");
                setSortBy(f);
                setSortOrder(o as "asc" | "desc");
                setPage(1);
              }}
            >
              <SelectTrigger className="w-full sm:w-56">
                <SelectValue placeholder={isAr ? "الترتيب" : "Sort by"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="studentCode:asc">
                  {isAr ? "كود الطالب (تصاعدي 1-9)" : "Student Code (Asc 1-9)"}
                </SelectItem>
                <SelectItem value="studentCode:desc">
                  {isAr ? "كود الطالب (تنازلي 9-1)" : "Student Code (Desc 9-1)"}
                </SelectItem>
                <SelectItem value="studentName:asc">
                  {isAr ? "اسم الطالب (أ - ي)" : "Student Name (A - Z)"}
                </SelectItem>
                <SelectItem value="studentName:desc">
                  {isAr ? "اسم الطالب (ي - أ)" : "Student Name (Z - A)"}
                </SelectItem>
                <SelectItem value="grade:desc">
                  {isAr ? "الدرجة (الأعلى أولاً)" : "Grade (Highest first)"}
                </SelectItem>
                <SelectItem value="grade:asc">
                  {isAr ? "الدرجة (الأقل أولاً)" : "Grade (Lowest first)"}
                </SelectItem>
                <SelectItem value="createdAt:desc">
                  {isAr ? "تاريخ الإضافة (الأحدث أولاً)" : "Date Added (Newest)"}
                </SelectItem>
                <SelectItem value="createdAt:asc">
                  {isAr ? "تاريخ الإضافة (الأقدم أولاً)" : "Date Added (Oldest)"}
                </SelectItem>
              </SelectContent>
            </Select>
          </FilterBar>

          <p className="text-sm text-muted-foreground">
            {isAr ? "عرض" : "Showing"}{" "}
            <span className="font-bold text-foreground">
              {fromRow}-{toRow}
            </span>{" "}
            {isAr ? "من" : "of"}{" "}
            <span className="font-bold text-foreground">{total}</span>
          </p>

          <DataTableShell
            mobileCards={{ identity: "studentName", summary: ["studentName","studentCode","course","grade","status"] }}
            columns={columns}
            data={grades}
            keyExtractor={(item) => item._id}
            isLoading={gradesQuery.isLoading}
            isError={gradesQuery.isError}
            error={gradesQuery.error}
            sortBy={sortBy}
            sortOrder={sortOrder}
            onSortChange={(field, order) => {
              setSortBy(field);
              setSortOrder(order);
              setPage(1);
            }}
            emptyMessage={
              isAr
                ? "لا توجد درجات مطابقة للفلاتر."
                : "No grades match the selected filters."
            }
            onRetry={() => gradesQuery.refetch()}
            retryLabel={tCommon("retry")}
          />

          <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 p-3">
            <Button
              variant="outline"
              size="sm"
              disabled={page === 1 || gradesQuery.isLoading}
              onClick={() => setPage((value) => Math.max(1, value - 1))}
            >
              {tCommon("previous")}
            </Button>
            <span className="font-mono text-sm text-muted-foreground">
              {isAr ? "صفحة" : "Page"} {page} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= totalPages || gradesQuery.isLoading}
              onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
            >
              {tCommon("next")}
            </Button>
          </div>
        </>
      )}

      {access.write && gradeDraft && (
        <GradeFormDialog
          open
          isEditing={gradeDraft !== "new"}
          onOpenChange={(open) => { if (!open && !savingGrade) setGradeDraft(null); }}
          courses={gradeDraft === "new" ? coursesQuery.data ?? [] : [{
            _id: gradeDraft.courseCode,
            code: gradeDraft.courseCode,
            name: gradeDraft.courseName ?? gradeDraft.courseCode,
          }]}
          defaultValues={gradeDraft === "new" ? undefined : gradeDraft}
          isSubmitting={savingGrade}
          onSubmit={async (values) => {
            setSavingGrade(true);
            try {
              if (gradeDraft === "new") {
                await saveGrade({
                  studentCode: values.studentCode,
                  courseCode: values.courseCode,
                  academicYear: values.academicYear,
                  semester: values.semester,
                  examType: values.examType,
                  grade: values.grade,
                  maxGrade: values.maxGrade,
                  status: values.status,
                });
              } else {
                await updateGrade(gradeDraft._id, {
                  grade: values.grade,
                  maxGrade: values.maxGrade,
                  status: values.status,
                });
              }
              await refreshGrades();
              setGradeDraft(null);
              toast.success(isAr ? "تم حفظ الدرجة" : "Grade saved");
            } catch (error) {
              toast.error(getApiErrorMessage(error));
            } finally {
              setSavingGrade(false);
            }
          }}
        />
      )}
      {access.remove && gradeToRemove && (
        <ConfirmDialog
          open
          dir={isAr ? "rtl" : "ltr"}
          onOpenChange={(open) => { if (!open) setGradeToRemove(null); }}
          title={isAr ? "حذف الدرجة" : "Delete grade"}
          description={isAr ? "هل تريد حذف الدرجة المحددة؟" : "Delete the selected grade?"}
          confirmLabel={isAr ? "حذف" : "Delete"}
          cancelLabel={tCommon("cancel")}
          disabled={removingGrade}
          onConfirm={() => void removeSelectedGrade(gradeToRemove)}
        />
      )}
      <DataUploadDialog
        open={isUploadOpen}
        onOpenChange={setIsUploadOpen}
        title={isAr ? "رفع درجات الطلاب" : "Upload Grades"}
        description={
          isAr
            ? "ارفع ملف XLSX أو CSV يحتوي على الدرجات."
            : "Upload an XLSX or CSV file containing grades."
        }
        uploadType="grades"
        expectedColumns={gradeImportColumns}
        onSuccess={() => void refreshGrades()}
      />
      <RecalculateLevelsModal
        open={isRecalculateOpen}
        onOpenChange={setIsRecalculateOpen}
        isAr={isAr}
        onSuccess={() => {
          void refreshGrades();
          void queryClient.invalidateQueries({ queryKey: ["admin-grades"] });
          void queryClient.invalidateQueries({ queryKey: ["advising"] });
          void queryClient.invalidateQueries({ queryKey: ["students"] });
        }}
      />
      <AuditWarningsModal
        open={isAuditWarningsOpen}
        onOpenChange={setIsAuditWarningsOpen}
        isAr={isAr}
        onSuccess={() => {
          void refreshGrades();
          void queryClient.invalidateQueries({ queryKey: ["admin-grades"] });
          void queryClient.invalidateQueries({ queryKey: ["students"] });
          void queryClient.invalidateQueries({ queryKey: ["advising"] });
        }}
      />
      <GradesPublishingModal
        open={isPublishModalOpen}
        onOpenChange={setIsPublishModalOpen}
        isAr={isAr}
      />
    </div>
  );
}

export default function GradesPage() {
  const { user } = useAuth();
  return (
    <Suspense fallback={<PageSkeletonLoader />}>
      {getGradeAccess(user).canOpen ? (
        <GradesPageContent />
      ) : (
        <PermissionGuard permission={PERMISSIONS.GRADES_READ}>
          <GradesPageContent />
        </PermissionGuard>
      )}
    </Suspense>
  );
}
