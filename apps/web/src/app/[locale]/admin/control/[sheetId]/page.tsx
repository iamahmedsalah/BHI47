"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Loader2,
  Lock,
  FileSpreadsheet,
  Unlock,
} from "lucide-react";
import { toast } from "sonner";
import { PERMISSIONS } from "@student-portal/shared";
import { getApiErrorDetails, getApiErrorMessage } from "@/lib/api";
import { useAuth } from "@/providers/auth-provider";
import { useTableState } from "@/hooks/use-table-state";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { PageTitleBanner } from "@/components/ui/page-title-banner";
import { PermissionGuard } from "@/components/ui/permission-guard";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import {
  controlKeys,
  controlWorkbookOptions,
  controlSheetOptions,
  lockControlSheet,
  unlockControlSheet,
} from "@/features/control/api";
import { ControlAuditDrawer } from "@/features/control/components/control-audit-drawer";
import { ControlWorkbookGrid as ControlGrid } from "@/features/control/components/control-workbook-grid";
import { ControlWorkbookLoading } from "@/features/control/components/control-workbook-loading";
import { GradingSchemeDialog } from "@/features/control/components/grading-scheme-dialog";
import type { ControlRosterRow } from "@/features/control/types";

function ControlSheetEditorContent() {
  const { user } = useAuth();
  const params = useParams();
  const router = useRouter();
  const urlQuery = useSearchParams().toString();
  const queryClient = useQueryClient();
  const locale = (params?.locale as string) || "ar";
  const sheetId = (params?.sheetId as string) || "";
  const isAr = locale === "ar";
  const canViewSheet =
    user?.role === "admin" ||
    Boolean(
      user?.permissions?.includes(PERMISSIONS.CONTROL_ACCESS) &&
      user.permissions.includes(PERMISSIONS.CONTROL_SHEETS_VIEW),
    );
  // Start the roster request alongside sheet metadata. The grid reuses it.
  useQuery({
    ...controlWorkbookOptions(sheetId, user?._id),
    enabled: Boolean(sheetId && user?._id && canViewSheet),
    notifyOnChangeProps: [],
  });

  const { search, setSearch, setFilters, filters } = useTableState({
    shallow: true,
    defaultFilters: {
      filter: "all",
      studentCode: "",
    },
  });
  const focusedStudentCode = filters.studentCode;
  const changeSearch = useCallback((value: string) => {
    if (focusedStudentCode) setFilters({ studentCode: "" }, value, { resetPage: true });
    else setSearch(value);
  }, [focusedStudentCode, setFilters, setSearch]);

  const {
    data: sheetDetails,
    isLoading: sheetLoading,
    error: sheetErrObj,
    refetch: refetchSheet,
  } = useQuery({
    ...controlSheetOptions(sheetId, user?._id, queryClient),
    enabled: Boolean(sheetId && canViewSheet),
  });

  const [hasPending, setHasPending] = useState(false);
  const [schemeOpen, setSchemeOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditStudent, setAuditStudent] = useState<ControlRosterRow | null>(
    null,
  );
  const [lockDialogOpen, setLockDialogOpen] = useState(false);
  const [lockReason, setLockReason] = useState("");
  const locked = Boolean(sheetDetails?.sheet.locked);
  const [wasLocked, setWasLocked] = useState(locked);
  if (locked !== wasLocked) {
    setWasLocked(locked);
    setLockDialogOpen(false);
    if (locked) {
      setSchemeOpen(false);
      setAuditOpen(false);
    }
  }

  useEffect(() => {
    const targetSlug = sheetDetails?.sheet.slug;
    if (targetSlug && sheetId && sheetId !== targetSlug) {
      router.replace(
        `/${locale}/admin/control/${targetSlug}${urlQuery ? `?${urlQuery}` : ""}`,
      );
    }
  }, [sheetDetails?.sheet.slug, sheetId, locale, router, urlQuery]);

  const lockMutation = useMutation({
    mutationFn: () => {
      if (!sheetDetails) throw new Error("Sheet not loaded");
      return sheetDetails.sheet.locked
        ? unlockControlSheet(sheetId, lockReason.trim())
        : lockControlSheet(sheetId, lockReason.trim() || undefined);
    },
    onSuccess: async (updated) => {
      toast.success(
        updated.sheet.locked
          ? isAr
            ? "تم قفل كشف الرصد بنجاح"
            : "Sheet locked successfully"
          : isAr
            ? "تم فك قفل الكشف بنجاح"
            : "Sheet unlocked successfully",
      );
      setLockDialogOpen(false);
      setLockReason("");
      await queryClient.cancelQueries({
        queryKey: controlKeys.sheet(sheetId),
        exact: true,
      });
      if (updated.sheet.locked) {
        queryClient.setQueryData(controlKeys.sheet(sheetId), updated);
      } else {
        await refetchSheet();
      }
      void queryClient.invalidateQueries({
        queryKey: [...controlKeys.all, "courses"],
      });
      void queryClient.invalidateQueries({
        queryKey: [...controlKeys.all, "dashboard"],
      });
    },
    onError: (err) => {
      toast.error(getApiErrorMessage(err));
    },
  });

  if (sheetLoading || !user) {
    return <ControlWorkbookLoading />;
  }

  const errorStatus = getApiErrorDetails(sheetErrObj).statusCode;
  if (
    !canViewSheet ||
    !sheetDetails ||
    errorStatus === 401 ||
    errorStatus === 403 ||
    errorStatus === 404
  ) {
    return (
      <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 text-center space-y-3">
        <div className="text-sm font-bold text-rose-300">
          {getApiErrorMessage(sheetErrObj)}
        </div>
        <Button
          type="button"
          variant="outline"
          className="rounded-squircle"
          onClick={() => void refetchSheet()}
        >
          {isAr ? "إعادة المحاولة" : "Retry"}
        </Button>
      </div>
    );
  }

  const courseTitle = isAr
    ? sheetDetails.course.nameAr || sheetDetails.course.name
    : sheetDetails.course.nameEn || sheetDetails.course.name;

  return (
    <PermissionGuard
      permissions={[
        PERMISSIONS.CONTROL_ACCESS,
        PERMISSIONS.CONTROL_SHEETS_VIEW,
      ]}
    >
      <div className="space-y-5" dir={isAr ? "rtl" : "ltr"}>
        <PageTitleBanner
          title={`${sheetDetails.course.code} — ${courseTitle}`}
          subtitle={
            isAr
              ? `كشف رصد ${sheetDetails.rules.nameAr} · العام الدراسي ${sheetDetails.sheet.academicYear} · الدرجة العظمى ${sheetDetails.rules.max}`
              : `${sheetDetails.rules.nameEn} Sheet · Academic Year ${sheetDetails.sheet.academicYear} · Max ${sheetDetails.rules.max}`
          }
          eyebrow={isAr ? "شبكة رصد الكنترول" : "Control Grade Sheet"}
          icon={<FileSpreadsheet className="size-4" />}
        >
          <StatusBadge
            label={sheetDetails.sheet.locked ? "locked" : "unlocked"}
            variant={sheetDetails.sheet.locked ? "warning" : "success"}
          />

        </PageTitleBanner>

        <ControlGrid
          backAction={{
            id: "back",
            label: isAr ? "العودة لقائمة الكشوف" : "Back to Sheets",
            icon: isAr ? <ArrowRight /> : <ArrowLeft />,
            shortcut: true,
            disabled: hasPending,
            onSelect: () => router.push(`/${locale}/admin/control`),
          }}
          canPublish={
            user?.role === "admin" ||
            Boolean(user?.permissions?.includes("grades.publish"))
          }
          key={`${user?._id ?? ""}:${sheetId}`}
          principalId={user?._id}
          requestSheetId={sheetId}
          sheetDetails={sheetDetails}
          locale={locale}
          onPendingChange={setHasPending}
          search={search}
          exactStudentCode={focusedStudentCode}
          onSearchChange={changeSearch}
          onOpenScheme={() => setSchemeOpen(true)}
          onOpenSheetAudit={() => {
            setAuditStudent(null);
            setAuditOpen(true);
          }}
          onOpenRowAudit={(row) => {
            setAuditStudent(row);
            setAuditOpen(true);
          }}
          onLockToggleRequest={() => {
            setLockReason("");
            setLockDialogOpen(true);
          }}
        />

        <GradingSchemeDialog
          open={schemeOpen && !sheetDetails.sheet.locked}
          onOpenChange={setSchemeOpen}
          courseId={sheetDetails.course.id}
          courseCode={sheetDetails.course.code}
          courseTitle={courseTitle}
          academicYear={sheetDetails.sheet.academicYear}
          semester={sheetDetails.sheet.semester}
          locale={locale}
          onSaved={() => {
            void refetchSheet();
          }}
        />

        <ControlAuditDrawer
          open={auditOpen && !sheetDetails.sheet.locked}
          onOpenChange={setAuditOpen}
          sheetId={sheetId}
          studentId={auditStudent?.studentId}
          studentLabel={
            auditStudent
              ? `${isAr ? auditStudent.nameAr || auditStudent.name : auditStudent.name} (${auditStudent.studentCode})`
              : null
          }
          locale={locale}
        />

        {/* Lock / Unlock Confirmation Dialog */}
        <Dialog open={lockDialogOpen} onOpenChange={setLockDialogOpen}>
          <DialogContent
            dir={isAr ? "rtl" : "ltr"}
            className="sm:max-w-md rounded-2xl border-border/80 bg-card/95 backdrop-blur-xl"
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {sheetDetails.sheet.locked ? (
                  <Unlock className="h-5 w-5 text-amber-400" />
                ) : (
                  <Lock className="h-5 w-5 text-primary" />
                )}
                <span>
                  {sheetDetails.sheet.locked
                    ? isAr
                      ? "فك قفل كشف الرصد"
                      : "Unlock Grade Sheet"
                    : isAr
                      ? "قفل كشف الرصد"
                      : "Lock Grade Sheet"}
                </span>
              </DialogTitle>
              <DialogDescription>
                {sheetDetails.sheet.locked
                  ? isAr
                    ? "فك القفل يتيح التعديل مرة أخرى لمن يملك الصلاحية. السبب اختياري، ويُسجل الإجراء في التدقيق."
                    : "Unlocking allows edits again for authorized users. The reason is optional; the action is audited."
                  : isAr
                    ? "قفل الكشف يمنع أي تعديل من الشبكة أو من استيراد الإكسيل حتى يتم فك القفل."
                    : "Locking prevents any edits from both the grid and Excel imports until unlocked."}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-1.5 py-2">
              <Label className="text-xs font-semibold">
                {sheetDetails.sheet.locked
                  ? isAr
                    ? "سبب فك القفل (اختياري)"
                    : "Reason for unlocking (optional)"
                  : isAr
                    ? "ملاحظة أو سبب القفل (اختياري)"
                    : "Lock note / reason (optional)"}
              </Label>
              <Textarea
                value={lockReason}
                onChange={(e) => setLockReason(e.target.value)}
                rows={3}
                className="rounded-squircle text-sm"
                placeholder={
                  sheetDetails.sheet.locked
                    ? isAr
                      ? "مثال: تصحيح خطأ مادي في رصد درجة طالب..."
                      : "e.g. Correcting a data entry typo..."
                    : isAr
                      ? "مثال: تم الانتهاء من رصد ومراجعة درجات الميدتيرم..."
                      : "e.g. Midterm marks reviewed and finalized..."
                }
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="rounded-squircle"
                onClick={() => setLockDialogOpen(false)}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="button"
                className="rounded-squircle"
                disabled={
                  lockMutation.isPending ||
                  !(sheetDetails.sheet.locked
                    ? sheetDetails.capabilities.canUnlock
                    : sheetDetails.capabilities.canLock)
                }
                onClick={() => lockMutation.mutate()}
              >
                {lockMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin me-1.5" />
                )}
                <span>
                  {sheetDetails.sheet.locked
                    ? isAr
                      ? "تأكيد فك القفل"
                      : "Confirm Unlock"
                    : isAr
                      ? "تأكيد قفل الكشف"
                      : "Confirm Lock"}
                </span>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </PermissionGuard>
  );
}

export default function ControlSheetEditorPage() {
  return (
    <Suspense fallback={<ControlWorkbookLoading />}>
      <ControlSheetEditorContent />
    </Suspense>
  );
}
