"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  Bell,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  FileCheck2,
  Inbox,
  MoreVertical,
  UserRound,
  XCircle,
} from "lucide-react";
import {
  PERMISSIONS,
  type ControlComponentKey,
  type Semester,
} from "@student-portal/shared";
import { cn } from "@/lib/utils";
import { getApiErrorMessage } from "@/lib/api";
import { useAuth } from "@/providers/auth-provider";
import { useTableState } from "@/hooks/use-table-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CustomDropdown,
  type CustomDropdownOption,
} from "@/components/ui/custom-dropdown";
import {
  DataTableShell,
  type ColumnDef,
} from "@/components/ui/data-table-shell";
import { FilterBar } from "@/components/ui/filter-bar";
import {
  AcademicYearSelect,
  useAcademicYearOptions,
} from "@/components/ui/academic-year-select";
import { PageSkeletonLoader } from "@/components/ui/page-suspense-fallback";
import { PageTitleBanner } from "@/components/ui/page-title-banner";
import { PermissionGuard } from "@/components/ui/permission-guard";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableCell } from "@/components/ui/table";
import {
  controlKeys,
  getControlCapabilities,
  getControlPetitionsSummary,
  getControlPetition,
  getControlPetitionGroups,
  listControlPetitions,
  markControlPetitionSeen,
} from "@/features/control/api";
import { ControlWorkspaceNav } from "@/features/control/components/control-workspace-nav";
import { ControlPetitionReviewPanel } from "@/features/control/components/control-petition-review-dialog";
import { ControlPetitionBulkDecisions } from "@/features/control/components/control-petition-bulk-decisions";
import { ControlPetitionGradeChange } from "@/features/control/components/control-petition-grade-change";
import { canDecidePetition } from "@/features/control/petition-decisions";
import type {
  ControlPetition,
  ControlPetitionGroup,
  ControlPetitionStatus,
} from "@/features/control/types";

const COMPONENT_LABELS: Record<
  ControlComponentKey,
  { ar: string; en: string }
> = {
  midterm: { ar: "الميدتيرم", en: "Midterm" },
  coursework: { ar: "أعمال السنة", en: "Coursework" },
  final: { ar: "النهائي (الفاينل)", en: "Final" },
};

const STATUS_BADGE_MAP: Record<
  ControlPetitionStatus,
  { ar: string; en: string; className: string }
> = {
  PENDING: {
    ar: "بانتظار قرار الاعتماد",
    en: "Pending Decision",
    className: "border-amber-500/35 bg-amber-500/12 text-amber-400",
  },
  APPROVED: {
    ar: "مقبول بالكامل (تم التعديل)",
    en: "Approved & Applied",
    className: "border-emerald-500/35 bg-emerald-500/12 text-emerald-400",
  },
  PARTIALLY_APPROVED: {
    ar: "مقبول جزئيًا",
    en: "Partially Approved",
    className: "border-sky-500/35 bg-sky-500/12 text-sky-400",
  },
  REJECTED: {
    ar: "مرفوض",
    en: "Rejected",
    className: "border-rose-500/35 bg-rose-500/12 text-rose-400",
  },
};

function ControlPetitionsContent() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const locale = (params?.locale as string) || "ar";
  const isAr = locale === "ar";
  const years = useAcademicYearOptions();
  const petitionsPath = `/${locale}/admin/control/petitions`;
  const requestedPetition = searchParams.get("petition");
  const petitionId = /^[a-f0-9]{24}$/i.test(requestedPetition ?? "")
    ? requestedPetition
    : null;
  const showPetition = Boolean(requestedPetition);
  const pageHeader = useRef<HTMLDivElement>(null);
  const [sheetPetition, setSheetPetition] = useState<ControlPetition | null>(null);
  useEffect(() => {
    if (requestedPetition) pageHeader.current?.focus();
  }, [requestedPetition]);
  const petitionHref = useCallback(
    (id?: string) => {
      const next = new URLSearchParams(searchParams.toString());
      if (id) next.set("petition", id);
      else next.delete("petition");
      return next.size ? `${petitionsPath}?${next}` : petitionsPath;
    },
    [petitionsPath, searchParams],
  );

  const {
    page,
    setPage,
    limit,
    search,
    setSearch,
    filters,
    setFilter,
    setFilters,
  } = useTableState({
    shallow: true,
    defaultFilters: {
      academicYear: "",
      semester: "",
      component: "all",
      status: "all",
      tab: "all",
      courseId: "",
      courseLevel: "",
    },
  });

  const academicYear = filters.academicYear || years.data?.currentYear || "";
  const semester = (filters.semester ||
    years.data?.currentSemester ||
    "first") as Semester;
  const componentFilter = filters.component || "all";
  const statusFilter = filters.status || "all";
  const activeTab = filters.tab || "all";
  const courseId = filters.courseId || "";
  const courseLevel = filters.courseLevel || "";

  const { data: caps } = useQuery({
    queryKey: controlKeys.me(),
    queryFn: getControlCapabilities,
  });

  const { data: summary } = useQuery({
    queryKey: controlKeys.petitionsSummary({ academicYear, semester }),
    queryFn: () => getControlPetitionsSummary({ academicYear, semester }),
    enabled: Boolean(academicYear),
  });

  const groupFilters = useMemo(
    () => ({
      academicYear,
      semester,
      component:
        componentFilter !== "all"
          ? (componentFilter as ControlComponentKey)
          : undefined,
      status:
        activeTab === "pending"
          ? ("PENDING" as ControlPetitionStatus)
          : statusFilter !== "all"
            ? (statusFilter as ControlPetitionStatus)
            : undefined,
      mine: activeTab === "mine" ? true : undefined,
      search: search.trim() || undefined,
    }),
    [academicYear, semester, componentFilter, statusFilter, activeTab, search],
  );

  const groupsQuery = useQuery({
    queryKey: controlKeys.petitionGroups(groupFilters),
    queryFn: () => getControlPetitionGroups(groupFilters),
    enabled: Boolean(academicYear) && !showPetition,
  });
  const queryParams = {
    ...groupFilters,
    courseId: courseId || undefined,
    courseLevel: courseLevel || undefined,
    page,
    limit,
  };
  const selectionScope = JSON.stringify([groupFilters, courseId, courseLevel, user?._id]);
  const [selection, setSelection] = useState<{ scope: string; ids: string[] }>({ scope: selectionScope, ids: [] });
  if (selection.scope !== selectionScope) setSelection({ scope: selectionScope, ids: [] });
  const selectedIds = selection.scope === selectionScope ? selection.ids : [];
  const selectIds = (ids: string[]) => setSelection({ scope: selectionScope, ids });
  const canBulkDecide = Boolean(courseId && caps?.canApprovePetitions && user?._id && (!groupFilters.status || groupFilters.status === "PENDING"));
  const isDecidable = useCallback(
    (item: ControlPetition) => Boolean(user?._id && caps?.canApprovePetitions && canDecidePetition(item, user._id, user.role === "admin")),
    [user?._id, user?.role, caps?.canApprovePetitions],
  );
  const openSheet = useCallback((sheetId: string, studentCode: string) => {
    const target = new URLSearchParams({ search: studentCode, studentCode });
    router.push(`/${locale}/admin/control/${sheetId}?${target}`);
    setSheetPetition(null);
  }, [locale, router]);
  const levels = new Map<string, ControlPetitionGroup[]>();
  for (const group of groupsQuery.data ?? []) {
    const courses = levels.get(group.courseLevel) ?? [];
    courses.push(group);
    levels.set(group.courseLevel, courses);
  }

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: controlKeys.petitions(queryParams),
    queryFn: () => listControlPetitions(queryParams),
    enabled: Boolean(academicYear) && !showPetition,
  });

  const petitionQuery = useQuery({
    queryKey: [...controlKeys.petition(petitionId ?? ""), user?._id],
    queryFn: () => getControlPetition(petitionId!),
    enabled: Boolean(petitionId),
  });
  const petition = petitionQuery.data;
  const student = petition?.items.length === 1 ? petition.items[0] : null;
  const petitionLabel = student
    ? (isAr
        ? student.studentNameAr || student.studentName
        : student.studentName || student.studentNameAr) || student.studentCode
    : petition
      ? (isAr ? petition.courseNameAr : petition.courseNameEn) ||
        petition.courseName
      : isAr
        ? "تفاصيل الالتماس"
        : "Petition details";

  const { mutate: markSeen } = useMutation({
    mutationFn: (id: string) => markControlPetitionSeen(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: controlKeys.all });
    },
  });

  const markOpenedPetitionSeen = useCallback(
    (item: ControlPetition) => {
      if (
        item.status !== "PENDING" &&
        item.requesterSeenAt === null &&
        item.requestedBy.id === user?._id
      ) {
        markSeen(item.id);
      }
    },
    [markSeen, user?._id],
  );

  const columns = useMemo<ColumnDef<ControlPetition>[]>(
    () => [
      {
        key: "course",
        header: isAr ? "المقرر والمستوى" : "Course & Level",
        className: "min-w-[210px]",
        render: (item) => {
          const title = isAr
            ? item.courseNameAr || item.courseName
            : item.courseNameEn || item.courseName;
          const levelText = item.courseLevel
            ? isAr
              ? `المستوى ${item.courseLevel}`
              : `Level ${item.courseLevel}`
            : null;
          return (
            <TableCell className="min-w-[210px] py-3">
              <div className="flex flex-col items-start gap-1">
                <div className="flex items-center gap-1.5">
                  <Badge
                    variant="outline"
                    className="rounded-squircle font-mono text-xs"
                  >
                    <bdi dir="ltr">{item.courseCode}</bdi>
                  </Badge>
                  <Link
                    href={petitionHref(item.id)}
                    prefetch={false}
                    className="text-xs font-bold text-primary hover:underline"
                    onClick={() => markOpenedPetitionSeen(item)}
                  >
                    {title}
                  </Link>
                </div>
                {levelText && (
                  <Badge
                    variant="outline"
                    className="rounded-squircle border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary"
                  >
                    {levelText}
                  </Badge>
                )}
              </div>
            </TableCell>
          );
        },
      },
      {
        key: "component",
        header: isAr ? "المكوّن" : "Component",
        className: "w-32 text-center",
        render: (item) => (
          <TableCell className="w-32 text-center">
            <Badge
              variant="outline"
              className="rounded-squircle border-primary/30 bg-primary/10 text-primary text-xs font-semibold"
            >
              {isAr
                ? COMPONENT_LABELS[item.component].ar
                : COMPONENT_LABELS[item.component].en}
            </Badge>
          </TableCell>
        ),
      },
      {
        key: "students",
        header: isAr ? "الطلاب والتعديلات" : "Students & Marks",
        className: "min-w-[240px]",
        render: (item) => (
          <TableCell className="min-w-[240px]">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                <span>
                  {isAr
                    ? `${item.counts.total} طلاب`
                    : `${item.counts.total} student(s)`}
                </span>
                {item.status !== "PENDING" && (
                  <span className="text-[11px] font-normal text-muted-foreground">
                    (
                    {isAr
                      ? `موافقة: ${item.counts.approved} · رفض: ${item.counts.rejected}`
                      : `Approved: ${item.counts.approved} · Rejected: ${item.counts.rejected}`}
                    )
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1">
                {item.items.slice(0, 3).map((st) => (
                  <span
                    key={st.studentId}
                    className="inline-flex items-center gap-1 rounded-squircle border border-border/60 bg-background/50 px-1.5 py-0.5 text-[10px] font-mono"
                  >
                    <bdi dir="ltr">{st.studentCode}</bdi>
                    <ControlPetitionGradeChange item={st} isAr={isAr} />
                  </span>
                ))}
                {item.items.length > 3 && (
                  <span className="text-[10px] text-muted-foreground">
                    +{item.items.length - 3}
                  </span>
                )}
              </div>
            </div>
          </TableCell>
        ),
      },
      {
        key: "requester",
        header: isAr ? "مقدّم الطلب والسبب" : "Requester & Reason",
        className: "min-w-[200px]",
        render: (item) => (
          <TableCell className="min-w-[200px]">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-foreground">
                {isAr
                  ? item.requestedBy.nameAr || item.requestedBy.name || "—"
                  : item.requestedBy.name || item.requestedBy.nameAr || "—"}
              </div>
              <div className="text-[11px] text-muted-foreground line-clamp-1">
                {item.reason}
              </div>
            </div>
          </TableCell>
        ),
      },
      {
        key: "status",
        header: isAr ? "حالة الطلب" : "Status",
        className: "w-48 text-center",
        render: (item) => {
          const st = STATUS_BADGE_MAP[item.status];
          const isUnreadForRequester =
            item.status !== "PENDING" &&
            item.requesterSeenAt === null &&
            user &&
            item.requestedBy.id === String(user._id);
          return (
            <TableCell className="w-48 text-center">
              <div className="inline-flex flex-col items-center gap-1">
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-squircle border px-2.5 py-1 text-xs font-bold whitespace-nowrap",
                    st.className,
                  )}
                >
                  {item.status === "PENDING" ? (
                    <Clock className="size-3.5" />
                  ) : item.status === "REJECTED" ? (
                    <XCircle className="size-3.5" />
                  ) : (
                    <CheckCircle2 className="size-3.5" />
                  )}
                  <span>{isAr ? st.ar : st.en}</span>
                </span>
                {isUnreadForRequester && (
                  <Badge
                    variant="outline"
                    className="rounded-squircle border-primary bg-primary/15 text-primary text-[10px] font-bold animate-pulse"
                  >
                    <Bell className="size-2.5 me-1" />
                    {isAr ? "قرار جديد غير مقروء" : "New unread decision"}
                  </Badge>
                )}
              </div>
            </TableCell>
          );
        },
      },
      {
        key: "actions",
        header: isAr ? "إجراءات" : "Actions",
        className: "w-14 text-center",
        render: (item) => {
          const options: CustomDropdownOption[] = [
            {
              value: "review",
              label: (
                <div className="flex items-center gap-2 text-xs py-0.5">
                  <Eye className="size-3.5 text-primary" />
                  <span>
                    {isDecidable(item)
                      ? isAr
                        ? "مراجعة والبت في الطلاب (موافقة / رفض)"
                        : "Review & Decide Students"
                      : isAr
                        ? "عرض تفاصيل الطلب والقرارات"
                        : "View Petition & Decisions"}
                  </span>
                </div>
              ),
            },
          ];
          if (caps?.canView && item.items.length > 0) {
            options.push({
              value: "open_sheet",
              label: (
                <div className="flex items-center gap-2 text-xs py-0.5">
                  <ExternalLink className="size-3.5 text-primary" />
                  <span>
                    {isAr ? "فتح كشف رصد المقرر" : "Open Course Control Sheet"}
                  </span>
                </div>
              ),
            });
          }

          return (
            <TableCell className="w-14 text-center">
              <div className="inline-flex justify-center">
                <CustomDropdown
                  value=""
                  ariaLabel={isAr ? "إجراءات الالتماس" : "Petition actions"}
                  placeholder={
                    <MoreVertical className="size-4 text-muted-foreground hover:text-primary" />
                  }
                  options={options}
                  onValueChange={(val) => {
                    if (val === "review") {
                      router.push(petitionHref(item.id));
                      markOpenedPetitionSeen(item);
                    } else if (val === "open_sheet") {
                      if (item.items.length === 1) openSheet(item.sheetId, item.items[0].studentCode);
                      else setSheetPetition(item);
                    }
                  }}
                  className="h-8 w-8 min-w-8 p-0 justify-center rounded-squircle border border-border/60 hover:bg-primary/10 [&>svg]:hidden"
                  menuClassName="w-64"
                />
              </div>
            </TableCell>
          );
        },
      },
    ],
    [
      isAr,
      caps?.canView,
      user,
      router,
      openSheet,
      isDecidable,
      petitionHref,
      markOpenedPetitionSeen,
    ],
  );
  const activeCourse = (groupsQuery.data ?? []).find((group) => group.courseId === courseId)
    ?? data?.items.find((item) => item.courseId === courseId);
  const courseLabel = activeCourse
    ? `${activeCourse.courseCode} · ${(isAr ? activeCourse.courseNameAr : activeCourse.courseNameEn) || activeCourse.courseName}`
    : isAr ? "المقرر المحدد" : "Selected course";

  return (
    <div className="space-y-6" dir={isAr ? "rtl" : "ltr"}>
      <div ref={pageHeader} tabIndex={-1}>
        <PageTitleBanner
          title={
            showPetition ? petitionLabel : isAr
              ? "طلبات التماس تعديل درجات الكنترول"
              : "Control Grade Adjustment Petitions"
          }
          subtitle={
            showPetition ? undefined : isAr
              ? "تقديم ومراجعة طلبات تعديل درجات طلاب محددين (الميدتيرم / أعمال السنة / النهائي) مع اعتماد فردي لكل طالب وتحديث تلقائي للدرجة وسجل التدقيق."
              : "Submit and review student grade adjustment petitions with per-student approval and automatic grade updates."
          }
          eyebrow={isAr ? "التماس درجات الكنترول" : "Control Grade Petitions"}
          icon={<FileCheck2 className="size-4" />}
        >
          {petition && (
            <Badge variant="outline" className={STATUS_BADGE_MAP[petition.status].className}>
              {isAr ? STATUS_BADGE_MAP[petition.status].ar : STATUS_BADGE_MAP[petition.status].en}
            </Badge>
          )}
        </PageTitleBanner>
      </div>
      <ControlWorkspaceNav
        locale={locale}
        section="petitions"
        sheetsHref={
          caps?.canView
            ? `/${locale}/admin/control?${new URLSearchParams({
                academicYear: petition?.academicYear ?? academicYear,
                semester: petition?.semester ?? semester,
              })}`
            : undefined
        }
        petitionsHref={petitionHref()}
        petitionLabel={showPetition ? petitionLabel : undefined}
        petitionCount={
          (summary?.pendingForApprovalCount ?? 0) +
          (summary?.unreadDecisionsCount ?? 0)
        }
      />

      {sheetPetition && (
        <Dialog open onOpenChange={(open) => { if (!open) setSheetPetition(null); }}>
          <DialogContent flush dir={isAr ? "rtl" : "ltr"} className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{isAr ? "فتح كشف رصد المقرر" : "Open course control sheet"}</DialogTitle>
              <DialogDescription>{isAr ? "اختر الطالب لعرض صفّه في الكشف." : "Choose a student to show their row in the sheet."}</DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-2">
              {sheetPetition.items.map((item) => (
                <Button key={item.studentId} type="button" variant="outline" className="h-auto min-h-10 w-full justify-start whitespace-normal text-start"
                  onClick={() => openSheet(sheetPetition.sheetId, item.studentCode)}>
                  <bdi dir="ltr">{item.studentCode}</bdi>
                  <span>{(isAr ? item.studentNameAr : item.studentName) || item.studentName || item.studentNameAr}</span>
                </Button>
              ))}
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}

      {showPetition ? (
        petition ? (
          <ControlPetitionReviewPanel
            key={petition.id}
            petition={petition}
            locale={locale}
            canApprove={Boolean(caps?.canApprovePetitions)}
            currentUserId={user?._id}
            isAdmin={user?.role === "admin"}
          />
        ) : petitionId && petitionQuery.isPending ? (
          <PageSkeletonLoader />
        ) : (
          <div
            role="alert"
            className="space-y-3 rounded-2xl border border-border/70 bg-card p-5"
          >
            <p className="text-sm font-medium">
              {petitionQuery.error
                ? getApiErrorMessage(
                    petitionQuery.error,
                    isAr
                      ? "تعذر فتح الالتماس."
                      : "Unable to open the petition.",
                  )
                : isAr
                  ? "رابط الالتماس غير صالح."
                  : "The petition link is invalid."}
            </p>
            {petitionQuery.error && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void petitionQuery.refetch()}
              >
                {isAr ? "إعادة المحاولة" : "Retry"}
              </Button>
            )}
          </div>
        )
      ) : (
        <div className="space-y-6">
          {/* Quick View Tabs with Live Notification Counts */}
          <div data-admin-tab-strip="" role="group" aria-label={isAr ? "طلبات الالتماس" : "Petition views"}>
            {[
              {
                key: "all",
                labelAr: "كل الطلبات",
                labelEn: "All Petitions",
                icon: Inbox,
                badge: null,
              },
              {
                key: "pending",
                labelAr: "بانتظار الاعتماد",
                labelEn: "Pending Approval",
                icon: Clock,
                badge: summary?.pendingForApprovalCount ?? 0,
              },
              {
                key: "mine",
                labelAr: "طلباتي المقدّمة",
                labelEn: "My Submitted Petitions",
                icon: UserRound,
                badge: summary?.mySubmittedCount ?? 0,
              },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                aria-pressed={activeTab === tab.key}
                onClick={() => setFilter("tab", tab.key)}
              >
                <tab.icon aria-hidden="true" className="size-4" />
                <span>{isAr ? tab.labelAr : tab.labelEn}</span>
                {tab.badge !== null && (tab.key === "mine" || tab.badge > 0) && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-squircle bg-background/30 px-1.5 text-[10px] font-bold">
                    {tab.badge}
                  </span>
                )}
              </button>
            ))}
          </div>

          <FilterBar
            compact
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={
              isAr
                ? "ابحث بكود المقرر أو كود الطالب أو اسمه أو السبب..."
                : "Search by course, student code/name, or reason..."
            }
            wrapFilters
          >
            <div className="w-full sm:w-40">
              <AcademicYearSelect
                value={academicYear}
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
                <SelectContent dir={isAr ? "rtl" : "ltr"}>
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
                value={componentFilter}
                onValueChange={(v) => setFilter("component", v)}
              >
                <SelectTrigger className="h-10 rounded-squircle text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent dir={isAr ? "rtl" : "ltr"}>
                  <SelectItem value="all">
                    {isAr ? "كل المكوّنات" : "All Components"}
                  </SelectItem>
                  <SelectItem value="midterm">
                    {isAr ? "الميدتيرم" : "Midterm"}
                  </SelectItem>
                  <SelectItem value="coursework">
                    {isAr ? "أعمال السنة" : "Coursework"}
                  </SelectItem>
                  <SelectItem value="final">
                    {isAr ? "النهائي (الفاينل)" : "Final"}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            {activeTab !== "pending" && (
              <div className="w-44">
                <Select
                  value={statusFilter}
                  onValueChange={(v) => setFilter("status", v)}
                >
                  <SelectTrigger className="h-10 rounded-squircle text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent dir={isAr ? "rtl" : "ltr"}>
                    <SelectItem value="all">
                      {isAr ? "كل الحالات" : "All Statuses"}
                    </SelectItem>
                    <SelectItem value="PENDING">
                      {isAr ? "بانتظار الاعتماد" : "Pending"}
                    </SelectItem>
                    <SelectItem value="APPROVED">
                      {isAr ? "مقبول بالكامل" : "Approved"}
                    </SelectItem>
                    <SelectItem value="PARTIALLY_APPROVED">
                      {isAr ? "مقبول جزئيًا" : "Partially Approved"}
                    </SelectItem>
                    <SelectItem value="REJECTED">
                      {isAr ? "مرفوض" : "Rejected"}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </FilterBar>

          <div className="space-y-3">
            {groupsQuery.isError && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void groupsQuery.refetch()}
              >
                {isAr
                  ? "إعادة تحميل مجموعات الالتماسات"
                  : "Reload petition groups"}
              </Button>
            )}
            {courseId && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setFilters({ courseId: "", courseLevel: "" }, undefined, { resetPage: true });
                }}
              >
                {isAr ? "عرض كل المقررات" : "Show all courses"}
              </Button>
            )}
            {Array.from(levels).map(([level, groups]) => (
              <section key={level} className="space-y-2 rounded-xl border p-3">
                <h2 className="text-sm font-semibold">
                  {level === "unassigned"
                    ? isAr
                      ? "مستوى غير محدد"
                      : "Unspecified level"
                    : isAr
                      ? `المستوى ${level}`
                      : `Level ${level}`}
                </h2>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {groups.map((group) => (
                    <Button
                      key={group.courseId}
                      type="button"
                      variant={
                        courseId === group.courseId && courseLevel === level
                          ? "secondary"
                          : "outline"
                      }
                      aria-pressed={
                        courseId === group.courseId && courseLevel === level
                      }
                      className="h-auto min-w-0 flex-wrap justify-between gap-2 whitespace-normal text-start"
                      onClick={() => {
                        setFilters(
                          { courseId: group.courseId, courseLevel: level },
                          undefined,
                          { resetPage: true },
                        );
                      }}
                    >
                      <span>
                        <bdi>{group.courseCode}</bdi> ·{" "}
                        {(isAr ? group.courseNameAr : group.courseNameEn) ||
                          group.courseName}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {isAr
                          ? `${group.total} طلب · ${group.pending} منتظر`
                          : `${group.total} total · ${group.pending} pending`}
                      </span>
                    </Button>
                  ))}
                </div>
              </section>
            ))}
          </div>

          {canBulkDecide && (
            <ControlPetitionBulkDecisions
              key={selectionScope}
              isAr={isAr}
              course={courseLabel}
              filters={{ ...groupFilters, courseId, courseLevel: courseLevel || undefined }}
              eligible={isDecidable}
              selectedIds={selectedIds}
              clearSelection={() => selectIds([])}
            />
          )}

          <DataTableShell
            mobileCards={{ identity: "course", summary: ["course","component","students","status"] }}
            columns={columns}
            data={data?.items ?? []}
            keyExtractor={(item) => item.id}
            enableSelection={canBulkDecide}
            isRowSelectable={isDecidable}
            selectedKeys={selectedIds}
            onSelectedKeysChange={selectIds}
            selectionLabels={{
              all: isAr ? "تحديد الالتماسات المتاحة في الصفحة" : "Select eligible petitions on this page",
              row: (item) => isAr ? `تحديد الالتماس ${item.items[0]?.studentCode ?? item.courseCode}` : `Select petition ${item.items[0]?.studentCode ?? item.courseCode}`,
              details: (item) => isAr ? `تفاصيل الالتماس ${item.items[0]?.studentCode ?? item.courseCode}` : `Petition details ${item.items[0]?.studentCode ?? item.courseCode}`,
            }}
            isLoading={isLoading}
            isError={isError}
            error={error}
            onRetry={() => void refetch()}
            emptyMessage={
              isAr
                ? "لا توجد طلبات التماس تعديل درجات مطابقة للفلاتر الحالية."
                : "No grade adjustment petitions match the current filters."
            }
          />

          {(data?.totalPages ?? 1) > 1 && (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {isAr
                  ? `صفحة ${page} من ${data?.totalPages ?? 1} (${data?.total ?? 0} طلب)`
                  : `Page ${page} of ${data?.totalPages ?? 1} (${data?.total ?? 0} total)`}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="rounded-squircle h-8"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  {isAr ? "السابق" : "Previous"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="rounded-squircle h-8"
                  disabled={page >= (data?.totalPages ?? 1)}
                  onClick={() => setPage(page + 1)}
                >
                  {isAr ? "التالي" : "Next"}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function ControlPetitionsPage() {
  return (
    <Suspense fallback={<PageSkeletonLoader />}>
      <PermissionGuard permission={PERMISSIONS.CONTROL_ACCESS}>
        <PermissionGuard
          anyOf
          permissions={[
            PERMISSIONS.CONTROL_PETITIONS_CREATE,
            PERMISSIONS.CONTROL_PETITIONS_APPROVE,
            PERMISSIONS.CONTROL_SHEETS_VIEW,
          ]}
        >
          <ControlPetitionsContent />
        </PermissionGuard>
      </PermissionGuard>
    </Suspense>
  );
}
