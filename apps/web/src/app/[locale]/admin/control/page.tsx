"use client";

import { useTranslations } from "next-intl";
import React, { Suspense, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  FileEdit,
  FileSpreadsheet,
  GitBranch,
  History,
  Loader2,
  Lock,
  MoreVertical,
  RotateCcw,
  ShieldCheck,
  Send,
  SlidersHorizontal,
  Unlock,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import {
  PERMISSIONS,
  type Semester,
  type ControlComponentKey,
} from "@student-portal/shared";
import { getApiErrorDetails, getApiErrorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useTableState } from "@/hooks/use-table-state";
import { useAuth } from "@/providers/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CustomDropdown,
  type CustomDropdownOption,
} from "@/components/ui/custom-dropdown";
import {
  DataTableShell,
  type ColumnDef,
} from "@/components/ui/data-table-shell";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FilterBar } from "@/components/ui/filter-bar";
import { AcademicYearRetry, AcademicYearSelect, useAcademicYearOptions } from "@/components/ui/academic-year-select";
import { HelpNote } from "@/components/ui/help-note";
import { Label } from "@/components/ui/label";
import { PageSkeletonLoader } from "@/components/ui/page-suspense-fallback";
import { PageTitleBanner } from "@/components/ui/page-title-banner";
import { ControlWorkspaceNav } from "@/features/control/components/control-workspace-nav";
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
import { Textarea } from "@/components/ui/textarea";
import {
  controlCourseStatusesOptions,
  controlKeys,
  getControlCapabilities,
  getControlPetitionsSummary,
  listControlCourses,
  lockControlSheet,
  openControlSheet,
  unlockControlSheet,
} from "@/features/control/api";
import { ControlBulkLockDialog } from "@/features/control/components/control-bulk-lock-dialog";
import { ControlBulkApprovalDialog } from "@/features/control/components/control-bulk-approval-dialog";
import { ControlBulkSubmitDialog } from "@/features/control/components/control-bulk-submit-dialog";
import {
  getBulkSubmitTarget,
  type BulkSubmitAction,
} from "@/features/control/bulk-submit-eligibility";
import { ControlWorkbookLoading } from "@/features/control/components/control-workbook-loading";
import {
  ControlWorkflowHistoryDialog,
  type WorkflowHistoryTarget,
} from "@/features/control/components/control-workflow-history-dialog";
import { GradingSchemeDialog } from "@/features/control/components/grading-scheme-dialog";
import { CourseStaffAccessDialog } from "@/features/courses/components/course-staff-access-dialog";
import type { ControlCourseSummary } from "@/features/control/types";

function ControlHomeContent() {
  const releaseText = useTranslations("controlRelease");
  const controlText = useTranslations("control");
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const locale = (params?.locale as string) || "ar";
  const isAr = locale === "ar";
  const years = useAcademicYearOptions();
  const { user } = useAuth();

  const {
    search,
    setSearch,
    filters,
    setFilter,
    selectedKeys,
    setSelectedKeys,
  } = useTableState({
    shallow: true,
    defaultFilters: {
      academicYear: "",
      semester: "",
      status: "all",
      component: "midterm",
      level: "all",
    },
  });

  const component = (
    ["midterm", "coursework", "final"].includes(filters.component)
      ? filters.component
      : "midterm"
  ) as ControlComponentKey;
  const academicYear = filters.academicYear || years.data?.currentYear || "";
  const semester = (filters.semester || years.data?.currentSemester || "first") as Semester;
  const level = filters.level || "all";

  const { data: caps } = useQuery({
    queryKey: controlKeys.me(),
    queryFn: getControlCapabilities,
  });

  const term = { academicYear, semester, level: level !== "all" ? level : undefined };
  const hasTerm = /^\d{4}-\d{4}$/.test(academicYear);
  const {
    data: coursesData,
    dataUpdatedAt: coursesUpdatedAt,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: controlKeys.courses(academicYear, semester, level),
    queryFn: ({ signal }) => listControlCourses(term, signal),
    enabled: hasTerm,
    refetchInterval: 30_000,
  });
  const live = useQuery({
    ...controlCourseStatusesOptions(term, user?._id),
    enabled: hasTerm && Boolean(coursesData),
  });
  const liveErrorStatus = live.error ? getApiErrorDetails(live.error).statusCode : undefined;
  const liveAccessLost = liveErrorStatus === 401 || liveErrorStatus === 403;
  const latestCourseStatus = live.dataUpdatedAt >= coursesUpdatedAt ? live.data : undefined;

  const [schemeTarget, setSchemeTarget] = useState<ControlCourseSummary | null>(
    null,
  );
  const [staffAccessTarget, setStaffAccessTarget] =
    useState<ControlCourseSummary | null>(null);
  const [bulkLockOpen, setBulkLockOpen] = useState(false);
  const [bulkApprovalScope, setBulkApprovalScope] = useState<
    { mode: "all" } | { mode: "selected"; courses: ControlCourseSummary[] } | null
  >(null);
  const [bulkSubmit, setBulkSubmit] = useState<{
    action: BulkSubmitAction;
    component: ControlComponentKey;
    courses: ControlCourseSummary[];
  } | null>(null);
  const [workflowTarget, setWorkflowTarget] =
    useState<WorkflowHistoryTarget | null>(null);

  const { data: petitionsSummary } = useQuery({
    queryKey: controlKeys.petitionsSummary({ academicYear, semester }),
    queryFn: () => getControlPetitionsSummary({ academicYear, semester }),
    enabled: Boolean(
      academicYear && (caps?.canCreatePetitions ||
        caps?.canApprovePetitions ||
        caps?.canView),
    ),
  });
  const totalPetitionNotifications =
    (petitionsSummary?.pendingForApprovalCount ?? 0) +
    (petitionsSummary?.unreadDecisionsCount ?? 0);
  const [lockTarget, setLockTarget] = useState<{
    sheetId: string;
    locked: boolean;
    courseCode: string;
    courseName: string;
  } | null>(null);
  const [lockReason, setLockReason] = useState("");

  const toggleLockMutation = useMutation({
    mutationFn: async () => {
      if (!lockTarget) return;
      return lockTarget.locked
        ? unlockControlSheet(lockTarget.sheetId, lockReason.trim())
        : lockControlSheet(lockTarget.sheetId, lockReason.trim() || undefined);
    },
    onSuccess: (updated) => {
      toast.success(
        updated?.sheet.locked
          ? isAr
            ? "تم قفل كشف الرصد بنجاح"
            : "Sheet locked successfully"
          : isAr
            ? "تم فك قفل الكشف بنجاح"
            : "Sheet unlocked successfully",
      );
      setLockTarget(null);
      setLockReason("");
      queryClient.invalidateQueries({
        queryKey: controlKeys.courses(academicYear, semester, level),
      });
      queryClient.invalidateQueries({ queryKey: controlKeys.all });
    },
    onError: (err) => {
      toast.error(getApiErrorMessage(err));
    },
  });

  const openSheetMutation = useMutation({
    mutationFn: (courseId: string) =>
      openControlSheet({
        academicYear,
        semester,
        courseId,
        component,
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(controlKeys.sheet(res.sheet.id), res);
      if (res.sheet.slug)
        queryClient.setQueryData(controlKeys.sheet(res.sheet.slug), res);
      queryClient.invalidateQueries({
        queryKey: controlKeys.courses(academicYear, semester, level),
        refetchType: "none",
      });
      router.push(`/${locale}/admin/control/${res.sheet.slug || res.sheet.id}`);
    },
    onError: (err) => {
      toast.error(getApiErrorMessage(err));
    },
  });

  const filteredItems = useMemo(() => {
    if (liveAccessLost) return [];
    const items = coursesData?.items ?? [];
    const status = latestCourseStatus;
    const visibleCourses = new Set(status?.courseIds);
    const sheets = new Map(
      status?.items?.map((sheet) => [`${sheet.courseId}:${sheet.key}`, sheet]),
    );
    const currentItems = status?.courseIds && status.items
      ? items.filter((course) => visibleCourses.has(course.courseId)).map((course) => ({
          ...course,
          components: course.components.map((entry) => {
            const current = sheets.get(`${course.courseId}:${entry.key}`);
            return current
              ? { ...entry, ...current, slug: current.slug ?? (current.sheetId === entry.sheetId ? entry.slug : null) }
              : { ...entry, sheetId: null, slug: null, locked: false, workflowState: "DRAFT" as const };
          }),
        }))
      : items;
    const needle = search.trim().toLowerCase();
    return currentItems.filter((course) => {
      if (needle) {
        const hay =
          `${course.code} ${course.name} ${course.nameAr ?? ""} ${course.nameEn ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      if (level !== "all" && course.level && course.level !== level) {
        return false;
      }
      const mid = course.components.find((c) => c.key === component);
      if (filters.status === "locked" && !mid?.locked) return false;
      if (filters.status === "open" && (!mid?.sheetId || mid.locked)) return false;
      return true;
    });
  }, [coursesData?.items, latestCourseStatus, liveAccessLost, search, filters.status, component, level]);

  const selectedCourses = filteredItems.filter((course) =>
    selectedKeys.includes(course.courseId),
  );
  const canSendSelectedForReview =
    caps?.canSubmit &&
    selectedCourses.some((course) =>
      getBulkSubmitTarget(course, component, "SUBMIT"),
    );
  const canSendSelectedForApproval =
    caps?.canSubmitApproval &&
    selectedCourses.some((course) =>
      getBulkSubmitTarget(course, component, "SUBMIT_APPROVAL"),
    );
  const approvalReadyCount = (component === "final"
    ? caps?.canApproveFinal
    : caps?.canApprove)
    ? selectedCourses.filter((course) =>
        course.components.some(
          (sheet) =>
            sheet.key === component &&
            sheet.sheetId &&
            sheet.workflowState === "PENDING_APPROVAL" &&
            !sheet.locked,
        ),
      ).length
    : 0;

  const columns = useMemo<ColumnDef<ControlCourseSummary>[]>(
    () => [
      {
        key: "code",
        header: isAr ? "كود المقرر" : "Course Code",
        className: "w-28",
        render: (item) => (
          <TableCell className="w-28 font-mono font-bold text-foreground">
            <button
              type="button"
              className="text-primary hover:underline disabled:text-muted-foreground"
              disabled={
                openSheetMutation.isPending ||
                !(
                  item.components.find((c) => c.key === component)?.sheetId ||
                  caps?.canCreateSheets ||
                  caps?.scopeAll
                )
              }
              onClick={() => {
                const sheet = item.components.find((c) => c.key === component);
                if (sheet?.sheetId)
                  router.push(
                    `/${locale}/admin/control/${sheet.slug || sheet.sheetId}`,
                  );
                else openSheetMutation.mutate(item.courseId);
              }}
            >
              <bdi dir="ltr">{item.code}</bdi>
            </button>
          </TableCell>
        ),
      },
      {
        key: "name",
        header: isAr ? "اسم المقرر" : "Course Name",
        className: "min-w-[230px]",
        render: (item) => {
          const title = isAr
            ? item.nameAr || item.name
            : item.nameEn || item.name;
          const secondaryTitle =
            item.nameAr && item.nameEn
              ? isAr
                ? item.nameEn
                : item.nameAr
              : null;
          const levelLabel = item.level
            ? isAr
              ? `المستوى ${
                  item.level === "1"
                    ? "الأول"
                    : item.level === "2"
                      ? "الثاني"
                      : item.level === "3"
                        ? "الثالث"
                        : "الرابع"
                }`
              : `Level ${item.level}`
            : null;
          return (
            <TableCell className="min-w-[230px] py-3">
              <div className="flex flex-col items-start gap-1">
                <button
                  type="button"
                  className="text-sm font-bold text-foreground hover:text-primary hover:underline text-start leading-snug disabled:text-muted-foreground cursor-pointer"
                  disabled={
                    openSheetMutation.isPending ||
                    !(
                      item.components.find((c) => c.key === component)
                        ?.sheetId ||
                      caps?.canCreateSheets ||
                      caps?.scopeAll
                    )
                  }
                  onClick={() => {
                    const sheet = item.components.find(
                      (c) => c.key === component,
                    );
                    if (sheet?.sheetId)
                      router.push(
                        `/${locale}/admin/control/${sheet.slug || sheet.sheetId}`,
                      );
                    else openSheetMutation.mutate(item.courseId);
                  }}
                >
                  {title}
                </button>
                {(levelLabel || secondaryTitle) && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {levelLabel && (
                      <Badge
                        variant="outline"
                        className="rounded-squircle border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary whitespace-nowrap"
                      >
                        {levelLabel}
                      </Badge>
                    )}
                    {secondaryTitle && (
                      <span className="text-[11px] text-muted-foreground truncate max-w-[220px]">
                        <bdi>{secondaryTitle}</bdi>
                      </span>
                    )}
                  </div>
                )}
              </div>
            </TableCell>
          );
        },
      },
      {
        key: "passRate",
        header: isAr ? "نسبة النجاح" : "Pass Rate",
        className: "w-32 text-center",
        render: (item) => {
          const comp = item.components.find((c) => c.key === component);
          const pr = comp?.passRate;
          if (component === "coursework" || !pr || pr.total === 0) {
            return (
              <TableCell
                className="w-32 text-center"
                title={
                  component === "coursework"
                    ? isAr
                      ? "لا تُحسب نسبة نجاح مستقلة لأعمال السنة"
                      : "Pass rate applies to midterm and final sheets"
                    : isAr
                      ? "لم تُرصد درجات حضور أو حرمان بعد"
                      : "No present or banned marks entered yet"
                }
              >
                <span className="text-xs font-medium text-muted-foreground/60">
                  —
                </span>
              </TableCell>
            );
          }
          const percentLabel = new Intl.NumberFormat(locale, {
            style: "percent",
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }).format(pr.ratio);
          const toneClass =
            pr.ratio >= 0.75
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
              : pr.ratio >= 0.5
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-amber-500/35 bg-amber-500/10 text-amber-400";
          const tooltip = isAr
            ? `نسبة النجاح: ${percentLabel} (${pr.passed} ناجح ÷ ${pr.total} من حاضر ${pr.presentCount} + محروم ${pr.bannedCount} · حد النجاح > ${pr.threshold})`
            : `Pass rate: ${percentLabel} (${pr.passed} passed / ${pr.total} eligible: ${pr.presentCount} present + ${pr.bannedCount} banned · threshold > ${pr.threshold})`;
          return (
            <TableCell className="w-32 text-center" title={tooltip}>
              <div className="inline-flex flex-col items-center gap-0.5">
                <span
                  className={cn(
                    "inline-flex items-center rounded-squircle border px-2.5 py-0.5 text-xs font-bold tabular-nums",
                    toneClass,
                  )}
                >
                  <bdi dir="ltr">{percentLabel}</bdi>
                </span>
                <span className="font-mono text-[10px] font-medium text-muted-foreground tabular-nums">
                  <bdi dir="ltr">
                    {pr.passed}/{pr.total}
                  </bdi>
                </span>
              </div>
            </TableCell>
          );
        },
      },
      {
        key: "component",
        header: isAr ? "المكوّن" : "Component",
        className: "w-28 text-center",
        render: () => (
          <TableCell className="w-28 text-center">
            <StatusBadge label={releaseText(component)} variant="primary" />
          </TableCell>
        ),
      },
      {
        key: "progress",
        header: isAr ? "تقدم الرصد (المرصود / المسجلين)" : "Entry Progress",
        className: "min-w-[185px]",
        render: (item) => {
          const mid = item.components.find((c) => c.key === component);
          const entered = mid?.entered ?? 0;
          const total = Math.max(item.rosterCount, entered);
          const pct =
            total > 0 ? Math.min(100, Math.round((entered / total) * 100)) : 0;

          return (
            <TableCell className="min-w-[185px]">
              <div className="space-y-1.5">
                <div
                  className="flex items-center justify-between text-xs font-mono"
                  dir="ltr"
                >
                  <span className="font-bold text-foreground">
                    {entered} / {item.rosterCount}
                  </span>
                  <span className="text-muted-foreground">{pct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-squircle bg-surface/80 border border-border/60">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            </TableCell>
          );
        },
      },
      {
        key: "workflow",
        header: isAr ? "حالة الرصد" : "Grading Status",
        className: "w-44 text-center",
        render: (item) => {
          const mid = item.components.find((c) => c.key === component);
          const hasSheet = Boolean(mid?.sheetId);
          const wfState = mid?.workflowState ?? "DRAFT";
          const displayLabel = !hasSheet
            ? isAr
              ? "لم يبدأ الرصد"
              : "Not Started"
            : wfState === "DRAFT"
              ? isAr
                ? "مسودة · قيد الرصد"
                : "Draft · Entering"
              : controlText(`workflow.${wfState}`);

          const styleClass = !hasSheet
            ? "border-border/70 bg-secondary/40 text-muted-foreground hover:border-primary/40 hover:text-foreground"
            : wfState === "APPROVED"
              ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-400 hover:bg-emerald-500/20"
              : wfState === "RETURNED"
                ? "border-rose-500/35 bg-rose-500/12 text-rose-400 hover:bg-rose-500/20"
                : wfState === "IN_REVIEW"
                  ? "border-amber-500/35 bg-amber-500/12 text-amber-400 hover:bg-amber-500/20"
                  : wfState === "PENDING_APPROVAL"
                    ? "border-indigo-500/35 bg-indigo-500/12 text-indigo-300 hover:bg-indigo-500/20"
                    : "border-sky-500/35 bg-sky-500/12 text-sky-400 hover:bg-sky-500/20";

          const StateIcon = !hasSheet
            ? Clock
            : wfState === "APPROVED"
              ? CheckCircle2
              : wfState === "RETURNED"
                ? RotateCcw
                : wfState === "IN_REVIEW" || wfState === "PENDING_APPROVAL"
                  ? GitBranch
                  : FileEdit;

          const canViewWorkflowHistory = Boolean(caps?.canViewAudit);

          return (
            <TableCell className="w-44 text-center">
              {canViewWorkflowHistory ? (
                <button
                  type="button"
                  onClick={() =>
                    setWorkflowTarget({
                      sheetId: mid?.sheetId ?? null,
                      slug: mid?.slug ?? null,
                      courseId: item.courseId,
                      courseCode: item.code,
                      courseName: isAr
                        ? item.nameAr || item.name
                        : item.nameEn || item.name,
                      component,
                      workflowState: mid?.workflowState,
                      locked: Boolean(mid?.locked),
                    })
                  }
                  title={
                    isAr
                      ? "اضغط لعرض كل مراحل الرصد والاعتماد ومن قام بها"
                      : "Click to view all grading stages and who performed them"
                  }
                  className={cn(
                    "inline-flex items-center justify-center gap-1.5 rounded-squircle border px-2.5 py-1 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap",
                    styleClass,
                  )}
                >
                  <StateIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>{displayLabel}</span>
                </button>
              ) : (
                <span
                  className={cn(
                    "inline-flex items-center justify-center gap-1.5 rounded-squircle border px-2.5 py-1 text-xs font-semibold whitespace-nowrap",
                    styleClass,
                  )}
                >
                  <StateIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>{displayLabel}</span>
                </span>
              )}
            </TableCell>
          );
        },
      },
      {
        key: "status",
        header: isAr ? "حالة الكشف" : "Sheet Lock",
        className: "w-28 text-center",
        render: (item) => {
          const mid = item.components.find((c) => c.key === component);
          const isLocked = Boolean(mid?.locked);
          const canToggle = Boolean(
            mid?.sheetId &&
            ((isLocked && caps?.canUnlock) || (!isLocked && caps?.canLock)),
          );

          return (
            <TableCell className="w-28 text-center">
              {!mid?.sheetId ? (
                <span className="text-xs text-muted-foreground">
                  {controlText("sheetNotCreated")}
                </span>
              ) : canToggle ? (
                <button
                  type="button"
                  onClick={() => {
                    if (!mid?.sheetId) return;
                    setLockReason("");
                    setLockTarget({
                      sheetId: mid.sheetId,
                      locked: isLocked,
                      courseCode: item.code,
                      courseName: isAr
                        ? item.nameAr || item.name
                        : item.nameEn || item.name,
                    });
                  }}
                  title={
                    isAr
                      ? isLocked
                        ? "الكشف مقفول - انقر لفك القفل"
                        : "الكشف مفتوح - انقر للقفل"
                      : isLocked
                        ? "Sheet is locked - click to unlock"
                        : "Sheet is open - click to lock"
                  }
                  className={cn(
                    "group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-squircle text-xs font-semibold transition-all border cursor-pointer whitespace-nowrap",
                    isLocked
                      ? "bg-amber-500/10 text-amber-400 border-amber-500/30 hover:bg-amber-500/20"
                      : "bg-emerald-500/10 text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20",
                  )}
                >
                  {isLocked ? (
                    <Lock className="h-3 w-3 text-amber-400" />
                  ) : (
                    <Unlock className="h-3 w-3 text-emerald-400" />
                  )}
                  <span>
                    {isAr
                      ? isLocked
                        ? "مغلق"
                        : "مفتوح"
                      : isLocked
                        ? "Locked"
                        : "Open"}
                  </span>
                </button>
              ) : (
                <StatusBadge
                  label={isLocked ? "locked" : "unlocked"}
                  variant={isLocked ? "warning" : "success"}
                />
              )}
            </TableCell>
          );
        },
      },
      {
        key: "visibility",
        header: isAr ? "الظهور للطالب" : "Visibility",
        className: "w-32 text-center",
        render: (item) => {
          const mid = item.components.find((c) => c.key === component);
          const pub = mid?.published ?? 0;
          return (
            <TableCell className="w-32 text-center">
              <StatusBadge
                label={
                  pub > 0
                    ? isAr
                      ? `منشور (${pub})`
                      : `Published (${pub})`
                    : "hidden"
                }
                variant={pub > 0 ? "info" : "neutral"}
              />
            </TableCell>
          );
        },
      },
      {
        key: "actions",
        header: isAr ? "إجراءات" : "Actions",
        className: "w-14 text-center",
        render: (item) => {
          const mid = item.components.find((c) => c.key === component);
          const canOpen = Boolean(
            mid?.sheetId || caps?.canCreateSheets || caps?.scopeAll,
          );
          const isLocked = Boolean(mid?.locked);
          const options: CustomDropdownOption[] = [
            ...(canOpen
              ? [
                  {
                    value: "open",
                    label: (
                      <div className="flex items-center gap-2 text-xs py-0.5">
                        <ExternalLink className="h-3.5 w-3.5 text-primary" />
                        <span>
                          {mid?.sheetId
                            ? isAr
                              ? "فتح شبكة رصد الدرجات"
                              : "Open Grade Sheet Grid"
                            : isAr
                              ? "إنشاء وفتح كشف الرصد"
                              : "Create & Open Grade Sheet"}
                        </span>
                      </div>
                    ),
                  },
                ]
              : []),
            ...(caps?.canViewAudit
              ? [
                  {
                    value: "workflow",
                    label: (
                      <div className="flex items-center gap-2 text-xs py-0.5">
                        <History className="h-3.5 w-3.5 text-primary" />
                        <span>
                          {isAr
                            ? "عرض سجل مراحل الرصد والاعتماد"
                            : "View Workflow Stage History"}
                        </span>
                      </div>
                    ),
                  },
                ]
              : []),
            ...(mid?.sheetId && !isLocked && caps?.canLock
              ? [
                  {
                    value: "lock",
                    label: (
                      <div className="flex items-center gap-2 text-xs py-0.5 text-amber-400">
                        <Lock className="h-3.5 w-3.5 text-amber-400" />
                        <span>
                          {isAr ? "قفل كشف الرصد" : "Lock Grade Sheet"}
                        </span>
                      </div>
                    ),
                  },
                ]
              : []),
            ...(mid?.sheetId && isLocked && caps?.canUnlock
              ? [
                  {
                    value: "unlock",
                    label: (
                      <div className="flex items-center gap-2 text-xs py-0.5 text-emerald-400">
                        <Unlock className="h-3.5 w-3.5 text-emerald-400" />
                        <span>
                          {isAr ? "فك قفل كشف الرصد" : "Unlock Grade Sheet"}
                        </span>
                      </div>
                    ),
                  },
                ]
              : []),
            ...(caps?.canManageSchemes
              ? [
                  {
                    value: "scheme",
                    label: (
                      <div className="flex items-center gap-2 text-xs py-0.5">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-primary" />
                        <span>
                          {isAr
                            ? "ضبط الدرجات العظمى وخطوة الرصد"
                            : "Configure Max Marks & Step"}
                        </span>
                      </div>
                    ),
                  },
                ]
              : []),
            ...(caps?.canManageStaffEntry
              ? [
                  {
                    value: "staff-access",
                    label: (
                      <div className="flex items-center gap-2 text-xs py-0.5">
                        <UserCheck className="h-3.5 w-3.5 text-primary" />
                        <span>
                          {isAr
                            ? "صلاحيات رصد المقرر (الهيئة المعاونة)"
                            : "Course Grade Entry Access (TAs)"}
                        </span>
                      </div>
                    ),
                  },
                ]
              : []),
          ];

          return (
            <TableCell className="w-14 text-center">
              {options.length > 0 && (
                <div className="inline-flex justify-center">
                  <CustomDropdown
                    value=""
                    ariaLabel={isAr ? "إجراءات المقرر" : "Course actions"}
                    placeholder={
                      <MoreVertical className="h-4 w-4 text-muted-foreground hover:text-primary" />
                    }
                    options={options}
                    onValueChange={(val) => {
                      if (val === "open") {
                        if (mid?.sheetId) {
                          router.push(
                            `/${locale}/admin/control/${mid.slug || mid.sheetId}`,
                          );
                        } else {
                          openSheetMutation.mutate(item.courseId);
                        }
                      } else if (val === "workflow") {
                        setWorkflowTarget({
                          sheetId: mid?.sheetId ?? null,
                          slug: mid?.slug ?? null,
                          courseId: item.courseId,
                          courseCode: item.code,
                          courseName: isAr
                            ? item.nameAr || item.name
                            : item.nameEn || item.name,
                          component,
                          workflowState: mid?.workflowState,
                          locked: Boolean(mid?.locked),
                        });
                      } else if (val === "lock" || val === "unlock") {
                        if (!mid?.sheetId) return;
                        setLockReason("");
                        setLockTarget({
                          sheetId: mid.sheetId,
                          locked: isLocked,
                          courseCode: item.code,
                          courseName: isAr
                            ? item.nameAr || item.name
                            : item.nameEn || item.name,
                        });
                      } else if (val === "scheme") {
                        setSchemeTarget(item);
                      } else if (val === "staff-access") {
                        setStaffAccessTarget(item);
                      }
                    }}
                    className="h-8 w-8 min-w-8 p-0 justify-center rounded-squircle border border-border/60 hover:bg-primary/10 [&>svg]:hidden"
                    menuClassName="w-60"
                  />
                </div>
              )}
            </TableCell>
          );
        },
      },
    ],
    [isAr, caps, locale, router, openSheetMutation, component, releaseText, controlText],
  );

  return (
    <PermissionGuard
      permissions={[
        PERMISSIONS.CONTROL_ACCESS,
        PERMISSIONS.CONTROL_SHEETS_VIEW,
      ]}
    >
      <div className="space-y-6" dir={isAr ? "rtl" : "ltr"}>
        <PageTitleBanner
          title={
            isAr
              ? "الكنترول — رصد ومراجعة الدرجات"
              : "Control — Grade Entry & Sheets"
          }
          subtitle={
            isAr
              ? "إدخال ومراجعة درجات الميدتيرم عبر شبكة تفاعلية سريعة مع سجل تدقيق كامل وقفل الكشوف. نشر النتائج للطلاب يظل حصرياً في موديول الدرجات."
              : "Interactive spreadsheet-style coursework, midterm and final grade entry with full audit logging and sheet locking. Publishing to students remains in the Grades module."
          }
          icon={<FileSpreadsheet className="h-6 w-6 text-primary" />}
        />
        <ControlWorkspaceNav
          locale={locale}
          section="sheets"
          sheetsHref={`/${locale}/admin/control${searchParams.size ? `?${searchParams}` : ""}`}
          petitionsHref={caps?.canCreatePetitions || caps?.canApprovePetitions || caps?.canView
            ? `/${locale}/admin/control/petitions?${new URLSearchParams({ academicYear, semester })}`
            : undefined}
          petitionCount={totalPetitionNotifications}
          onBulkLock={caps?.canLock || caps?.canUnlock ? () => setBulkLockOpen(true) : undefined}
          onBulkApprove={caps?.canApprove || caps?.canApproveFinal ? () => setBulkApprovalScope({ mode: "all" }) : undefined}
        />

        <FilterBar
          feedback={<AcademicYearRetry years={years} />} compact
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder={
            isAr
              ? "ابحث بكود المقرر أو اسمه..."
              : "Search by course code or name..."
          }
          wrapFilters
        >
          <div className="w-full sm:w-40">
            <AcademicYearSelect inlineError={false} value={academicYear}
              onChange={(year) => setFilter("academicYear", year)}
              showLabel={false}
            />
          </div>
          <div className="w-44">
            <Select
              value={semester}
              onValueChange={(v) => setFilter("semester", v)}
            >
              <SelectTrigger className="h-10 rounded-squircle text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="first">
                  {isAr ? "الفصل الدراسي الأول" : "First Semester"}
                </SelectItem>
                <SelectItem value="second">
                  {isAr ? "الفصل الدراسي الثاني" : "Second Semester"}
                </SelectItem>
                <SelectItem value="summer">
                  {isAr ? "الفصل الصيفي" : "Summer Semester"}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="w-44">
            <Select
              value={component}
              onValueChange={(v) => setFilter("component", v)}
            >
              <SelectTrigger aria-label={releaseText("component")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent dir={isAr ? "rtl" : "ltr"}>
                {["midterm", "coursework", "final"].map((v) => (
                  <SelectItem value={v} key={v}>
                    {releaseText(v)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="w-40">
            <Select
              value={filters.level || "all"}
              onValueChange={(v) => setFilter("level", v)}
            >
              <SelectTrigger className="h-10 rounded-squircle text-xs">
                <SelectValue placeholder={isAr ? "المستوى الدراسي" : "Level"} />
              </SelectTrigger>
              <SelectContent dir={isAr ? "rtl" : "ltr"}>
                <SelectItem value="all">
                  {isAr ? "كل المستويات الدراسية" : "All Levels"}
                </SelectItem>
                <SelectItem value="1">
                  {isAr ? "المستوى الأول" : "Level 1"}
                </SelectItem>
                <SelectItem value="2">
                  {isAr ? "المستوى الثاني" : "Level 2"}
                </SelectItem>
                <SelectItem value="3">
                  {isAr ? "المستوى الثالث" : "Level 3"}
                </SelectItem>
                <SelectItem value="4">
                  {isAr ? "المستوى الرابع" : "Level 4"}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="w-40">
            <Select
              value={filters.status}
              onValueChange={(v) => setFilter("status", v)}
            >
              <SelectTrigger className="h-10 rounded-squircle text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {isAr ? "كل الكشوف" : "All Sheets"}
                </SelectItem>
                <SelectItem value="open">
                  {isAr ? "مفتوحة للرصد" : "Open for Entry"}
                </SelectItem>
                <SelectItem value="locked">
                  {isAr ? "مقفولة" : "Locked"}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </FilterBar>

        {selectedCourses.length > 0 && (
            <div className="flex flex-col gap-2 rounded-squircle border border-primary/30 bg-primary/10 p-3 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <span className="font-bold text-foreground">
                {isAr
                  ? `تم تحديد ${selectedCourses.length} مقرر دراسي`
                  : `${selectedCourses.length} course(s) selected`}
              </span>
              <div className="flex min-w-0 flex-wrap items-center gap-2 self-end rtl:sm:mr-auto ltr:sm:order-first">
                {approvalReadyCount > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    className="gap-1.5 font-bold"
                    onClick={() =>
                      setBulkApprovalScope({ mode: "selected", courses: selectedCourses })
                    }
                  >
                    <ShieldCheck aria-hidden="true" />
                    {isAr
                      ? `اعتماد المحدد (${approvalReadyCount})`
                      : `Approve selected (${approvalReadyCount})`}
                  </Button>
                )}
                {canSendSelectedForReview && (
                  <Button
                    type="button"
                    size="sm"
                    className="gap-1.5 rounded-squircle font-bold"
                    onClick={() =>
                      setBulkSubmit({
                        action: "SUBMIT",
                        component,
                        courses: selectedCourses,
                      })
                    }
                  >
                    <Send aria-hidden="true" className="size-4 rtl:-scale-x-100" />
                    {controlText("bulkSubmitReview")}
                  </Button>
                )}
                {canSendSelectedForApproval && (
                  <Button
                    type="button"
                    size="sm"
                    variant={canSendSelectedForReview ? "outline" : "default"}
                    className="gap-1.5 rounded-squircle font-bold"
                    onClick={() =>
                      setBulkSubmit({
                        action: "SUBMIT_APPROVAL",
                        component,
                        courses: selectedCourses,
                      })
                    }
                  >
                    <ClipboardCheck aria-hidden="true" className="size-4" />
                    {controlText("bulkSubmitApproval")}
                  </Button>
                )}
                {(caps?.canLock || caps?.canUnlock) && (
                  <Button
                    type="button"
                    size="sm"
                    className="h-8 rounded-squircle text-xs font-bold gap-1.5"
                    onClick={() => setBulkLockOpen(true)}
                  >
                    <Lock className="size-3.5" />
                    <span>
                      {isAr
                        ? "قفل / فك قفل المحدد"
                        : "Lock / Unlock Selected Courses"}
                    </span>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8 rounded-squircle text-xs"
                  onClick={() => setSelectedKeys([])}
                >
                  {isAr ? "إلغاء التحديد" : "Clear Selection"}
                </Button>
              </div>
            </div>
          )}

        {(live.isError || live.fetchStatus === "paused") && !liveAccessLost && (
          <p className="text-sm text-warning" role="status">{controlText("statusDelayed")}</p>
        )}

        {openSheetMutation.isPending && (
          <ControlWorkbookLoading stage="openingSheet" />
        )}

        {hasTerm && coursesData && !isLoading && !isError && !coursesData.items.length && (
          <div className="rounded-xl border p-4 text-sm space-y-2">
            <p>{releaseText("emptyHelp")}</p>
            <a
              className="text-primary underline"
              href={`/${locale}/admin/courses`}
            >
              {releaseText("setupCourses")}
            </a>
          </div>
        )}
        {isLoading || (!hasTerm && years.isLoading) ? (
          <ControlWorkbookLoading stage="loadingList" />
        ) : hasTerm && (
          <DataTableShell
            columns={columns}
            mobileCourseList
            selectionLabels={{
              all: isAr ? "تحديد كل المقررات الظاهرة" : "Select all visible courses",
              row: (course) => isAr ? `تحديد المقرر ${course.code}` : `Select course ${course.code}`,
              details: (course) => isAr ? `تفاصيل المقرر ${course.code}` : `Details for course ${course.code}`,
            }}
            data={filteredItems}
            keyExtractor={(item) => item.courseId}
            isError={isError || liveAccessLost}
            error={liveAccessLost ? live.error : error}
            onRetry={() => {
              return liveAccessLost ? live.refetch() : refetch();
            }}
            enableSelection
            selectedKeys={selectedCourses.map((course) => course.courseId)}
            onSelectedKeysChange={setSelectedKeys}
            emptyMessage={
              isAr
                ? "لا توجد مقررات متاحة ضمن نطاق صلاحياتك لهذا الفصل الدراسي."
                : "No courses available within your scope for this semester."
            }
          />
        )}

        {bulkSubmit && (
          <ControlBulkSubmitDialog
            {...bulkSubmit}
            locale={locale}
            onClose={() => setBulkSubmit(null)}
          />
        )}

        {bulkApprovalScope && (caps?.canApprove || caps?.canApproveFinal) && (
          <ControlBulkApprovalDialog
            locale={locale}
            academicYear={academicYear}
            semester={semester}
            component={component}
            courseIds={bulkApprovalScope.mode === "selected"
              ? bulkApprovalScope.courses.map((course) => course.courseId)
              : selectedKeys}
            fixedSelection={bulkApprovalScope.mode === "selected" ? bulkApprovalScope.courses : undefined}
            canApprove={Boolean(caps?.canApprove)}
            canApproveFinal={Boolean(caps?.canApproveFinal)}
            onApproved={(courseIds) =>
              setSelectedKeys((current) =>
                current.filter((id) => !courseIds.includes(id)),
              )
            }
            onClose={() => setBulkApprovalScope(null)}
          />
        )}

        {bulkLockOpen && (caps?.canLock || caps?.canUnlock) && (
          <ControlBulkLockDialog
            open={bulkLockOpen}
            onOpenChange={setBulkLockOpen}
            locale={locale}
            academicYear={academicYear}
            semester={semester}
            courses={coursesData?.items ?? []}
            initialSelectedCourseIds={selectedKeys}
            initialComponent={component}
            canLock={Boolean(caps?.canLock)}
            canUnlock={Boolean(caps?.canUnlock)}
          />
        )}

        {schemeTarget && (
          <GradingSchemeDialog
            open={Boolean(schemeTarget)}
            onOpenChange={(o) => {
              if (!o) setSchemeTarget(null);
            }}
            courseId={schemeTarget.courseId}
            courseCode={schemeTarget.code}
            courseTitle={
              isAr
                ? schemeTarget.nameAr || schemeTarget.name
                : schemeTarget.nameEn || schemeTarget.name
            }
            academicYear={academicYear}
            semester={semester}
            locale={locale}
          />
        )}

        {staffAccessTarget && (
          <CourseStaffAccessDialog
            key={staffAccessTarget.courseId}
            courseId={staffAccessTarget.courseId}
            courseCode={staffAccessTarget.code}
            courseTitle={
              isAr
                ? staffAccessTarget.nameAr || staffAccessTarget.name
                : staffAccessTarget.nameEn || staffAccessTarget.name
            }
            isAr={isAr}
            onClose={() => setStaffAccessTarget(null)}
          />
        )}

        {caps?.canViewAudit && (
          <ControlWorkflowHistoryDialog
            target={workflowTarget}
            open={Boolean(workflowTarget)}
            onOpenChange={(o) => {
              if (!o) setWorkflowTarget(null);
            }}
            locale={locale}
            canOpenSheet={Boolean(
              workflowTarget?.sheetId ||
                caps?.canCreateSheets ||
                caps?.scopeAll,
            )}
            onOpenSheet={(target) => {
              if (target.sheetId) {
                router.push(
                  `/${locale}/admin/control/${target.slug || target.sheetId}`,
                );
              } else {
                openSheetMutation.mutate(target.courseId);
              }
            }}
          />
        )}

        {/* Sheet Lock / Unlock Dialog */}
        <Dialog
          open={Boolean(lockTarget)}
          onOpenChange={(open) => {
            if (!open) {
              setLockTarget(null);
              setLockReason("");
            }
          }}
        >
          <DialogContent
            dir={isAr ? "rtl" : "ltr"}
            className="sm:max-w-md rounded-2xl border-border/80 bg-card/95 backdrop-blur-xl"
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {lockTarget?.locked ? (
                  <Unlock className="h-5 w-5 text-amber-400" />
                ) : (
                  <Lock className="h-5 w-5 text-primary" />
                )}
                <span>
                  {lockTarget?.locked
                    ? isAr
                      ? "فك قفل كشف الرصد"
                      : "Unlock Grade Sheet"
                    : isAr
                      ? "قفل كشف الرصد"
                      : "Lock Grade Sheet"}
                </span>
              </DialogTitle>
              <DialogDescription>
                {lockTarget?.courseCode} — {lockTarget?.courseName}
                <br />
                {lockTarget?.locked
                  ? isAr
                    ? "فك القفل يتيح التعديل مجدداً للمصرح لهم. السبب اختياري والإجراء يُسجل في سجل التدقيق."
                    : "Unlocking allows authorized edits again. The reason is optional and the action is audited."
                  : isAr
                    ? "قفل الكشف يمنع أي تعديلات إضافية على الدرجات ويجعله للقراءة فقط حتى يتم فك قفله من مسؤول الكنترول."
                    : "Locking prevents any further edits and turns the sheet read-only."}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-2">
              <HelpNote
                title={
                  isAr ? "ضوابط صلاحيات حالة الكشف" : "Sheet status permissions"
                }
                icon={<ShieldCheck className="size-4" />}
              >
                <p>
                  {isAr
                    ? "• القفل يتطلب صلاحية (control.sheets.lock)"
                    : "• Locking requires permission (control.sheets.lock)"}
                </p>
                <p>
                  {isAr
                    ? "• فك القفل يتطلب صلاحية (control.sheets.unlock)، والسبب اختياري مع تسجيل الإجراء."
                    : "• Unlocking requires (control.sheets.unlock); the reason is optional and the action is audited."}
                </p>
              </HelpNote>

              {lockTarget?.locked && (
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">
                    {isAr
                      ? "سبب فك القفل (اختياري)"
                      : "Unlock reason (optional)"}
                  </Label>
                  <Textarea
                    value={lockReason}
                    onChange={(e) => setLockReason(e.target.value)}
                    placeholder={
                      isAr
                        ? "مثال: تصحيح درجة بناءً على تظلم معتمد رقم..."
                        : "e.g. Correcting marks based on approved student grievance #..."
                    }
                    className="min-h-[80px] rounded-squircle text-xs resize-none"
                  />
                </div>
              )}
            </div>

            <DialogFooter className="gap-2 sm:justify-start rtl:sm:justify-start">
              <Button
                type="button"
                variant={lockTarget?.locked ? "default" : "destructive"}
                className="rounded-squircle"
                disabled={toggleLockMutation.isPending}
                onClick={() => toggleLockMutation.mutate()}
              >
                {toggleLockMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin me-1.5" />
                )}
                <span>
                  {lockTarget?.locked
                    ? isAr
                      ? "تأكيد فك القفل"
                      : "Confirm Unlock"
                    : isAr
                      ? "تأكيد قفل الكشف"
                      : "Confirm Lock"}
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                className="rounded-squircle"
                onClick={() => {
                  setLockTarget(null);
                  setLockReason("");
                }}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </PermissionGuard>
  );
}

export default function ControlAdminPage() {
  return (
    <Suspense fallback={<PageSkeletonLoader />}>
      <ControlHomeContent />
    </Suspense>
  );
}
