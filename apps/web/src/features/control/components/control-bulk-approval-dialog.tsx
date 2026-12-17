"use client";

import { RetryState } from "@/components/ui/retry-state";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { CheckCircle2, Loader2 } from "lucide-react";
import {
  CONTROL_COMPONENT_KEYS,
  COURSE_LEVEL_VALUES,
  SEMESTER_VALUES,
  type ControlComponentKey,
  type Semester,
} from "@student-portal/shared";
import { toast } from "sonner";
import { AcademicYearSelect } from "@/components/ui/academic-year-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { getApiErrorMessage } from "@/lib/api";
import {
  approveControlBulkSheets,
  controlKeys,
  listControlCourses,
  previewControlBulkApproval,
  type BulkApprovalPreviewRow,
  type BulkApprovalResultRow,
} from "../api";
import type { ControlCourseSummary } from "../types";

import { ControlReviewCounts } from "./control-review-counts";

const labels = {
  coursework: ["أعمال السنة", "Coursework"],
  midterm: ["الميدتيرم", "Midterm"],
  final: ["النهائي (الفاينل)", "Final"],
  first: ["الترم الأول", "First semester"],
  second: ["الترم الثاني", "Second semester"],
  summer: ["الترم الصيفي", "Summer semester"],
  SHEET_LOCKED: ["الكشف مقفول", "Sheet is locked"],
  INVALID_WORKFLOW_TRANSITION: [
    "الكشف ليس بانتظار الاعتماد",
    "Sheet is not pending approval",
  ],
  RESULT_INCOMPLETE: [
    "فعّل السماح بالدرجات غير المرصودة وأعد المعاينة",
    "Allow unentered marks and preview again",
  ],
  CONTROL_EMPTY_ROSTER: ["لا يوجد طلبة مسجلون", "No registered students"],
  CONTROL_INVALID_MARKS: ["درجات غير صالحة", "Invalid marks"],
  ATTEMPT_REVIEW_REQUIRED: [
    "راجع مقارنة المحاولات من داخل الكشف",
    "Review previous attempts in the sheet",
  ],
  SELF_APPROVAL_FORBIDDEN: [
    "يتطلب اعتماد موظف آخر",
    "Requires a different approver",
  ],
  ALREADY_APPROVED: ["معتمد بالفعل", "Already approved"],
  STALE_REVISION: ["تغيّر الكشف بعد المعاينة", "Sheet changed after preview"],
  ROSTER_OR_SCHEME_CHANGED: [
    "تغيّر الكشف أو نظام الدرجات",
    "Roster or grading scheme changed",
  ],
  COMPONENT_DISABLED: ["المكوّن غير مفعّل", "Component is disabled"],
  COURSEWORK_BREAKDOWN_REQUIRED: [
    "راجع توزيع درجات أعمال السنة",
    "Check the coursework breakdown",
  ],
  SHEET_UNAVAILABLE: [
    "الكشف غير متاح للاعتماد",
    "Sheet is unavailable for approval",
  ],
  UNCONFIRMED: [
    "تعذّر تأكيد التنفيذ. راجع حالة الكشف.",
    "Result could not be confirmed. Check the sheet.",
  ],
  APPROVAL_FAILED: ["تعذّر اعتماد الكشف", "Sheet could not be approved"],
} satisfies Record<string, [string, string]>;

function chunks<T>(items: T[], size: number) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

function isReady(row: BulkApprovalPreviewRow): row is BulkApprovalPreviewRow & {
  sheetId: string;
  expectedRevision: number;
} {
  return (
    Boolean(row.sheetId) && row.expectedRevision !== undefined && !row.reason
  );
}

export function ControlBulkApprovalDialog({
  locale,
  academicYear,
  semester,
  component,
  courseIds,
  fixedSelection,
  canApprove,
  canApproveFinal,
  onApproved,
  onClose,
}: {
  locale: string;
  academicYear: string;
  semester: Semester;
  component: ControlComponentKey;
  courseIds: string[];
  fixedSelection?: ControlCourseSummary[];
  canApprove: boolean;
  canApproveFinal: boolean;
  onApproved?: (courseIds: string[]) => void;
  onClose: () => void;
}) {
  const isAr = locale === "ar";
  const t = useTranslations("control");
  const dir = isAr ? "rtl" : "ltr";
  const text = (key: string) =>
    (labels[key as keyof typeof labels] ?? labels.APPROVAL_FAILED)[
      isAr ? 0 : 1
    ];
  const enabledComponents = CONTROL_COMPONENT_KEYS.filter((key) =>
    key === "final" ? canApproveFinal : canApprove,
  );
  const [term, setTerm] = useState({ academicYear, semester });
  const [selected, setSelected] = useState(courseIds);
  const [components, setComponents] = useState<ControlComponentKey[]>(() =>
    enabledComponents.includes(component)
      ? [component]
      : enabledComponents.slice(0, 1),
  );
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState("all");
  const [reason, setReason] = useState("");
  const [allowMissing, setAllowMissing] = useState(false);
  const queryClient = useQueryClient();
  const courses = useQuery({
    queryKey: controlKeys.courses(term.academicYear, term.semester),
    queryFn: () => listControlCourses(term),
    enabled: !fixedSelection && Boolean(term.academicYear),
  });
  const courseList = fixedSelection ?? courses.data?.items ?? [];
  const courseNames = new Map(
    courseList.map((course) => [
      course.courseId,
      `${course.code} · ${(isAr ? course.nameAr : course.nameEn) || course.name}`,
    ]),
  );
  const filtered = courseList.filter(
    (course) =>
      (level === "all" || course.level === level) &&
      [course.code, course.name, course.nameAr, course.nameEn].some((value) =>
        value?.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  const selectedInTerm = selected.filter((id) => courseNames.has(id));
  const preview = useMutation({
    mutationFn: async () => {
      const rows: BulkApprovalPreviewRow[] = [];
      for (const ids of chunks(
        selectedInTerm,
        Math.floor(12 / components.length),
      )) {
        rows.push(
          ...(await previewControlBulkApproval({
            ...term,
            courseIds: ids,
            components,
            allowMissing,
          })),
        );
      }
      return rows;
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });
  const ready = preview.data?.filter(isReady) ?? [];
  const apply = useMutation({
    mutationFn: async () => {
      const results: BulkApprovalResultRow[] = [];
      for (const batch of chunks(ready, 10)) {
        const sheets = batch.map(({ sheetId, expectedRevision }) => ({
          sheetId,
          expectedRevision,
        }));
        try {
          results.push(
            ...(await approveControlBulkSheets({
              sheets,
              reason: reason.trim() || undefined,
              allowMissing,
            })),
          );
        } catch {
          results.push(
            ...sheets.map(({ sheetId }) => ({
              sheetId,
              approved: false,
              reason: "UNCONFIRMED",
            })),
          );
        }
      }
      return results;
    },
    onSuccess: (results) => {
      if (!fixedSelection || !onApproved) return;
      const approvedIds = new Set(
        results.filter((row) => row.approved).map((row) => row.sheetId),
      );
      onApproved(
        ready
          .filter((row) => approvedIds.has(row.sheetId))
          .map((row) => row.courseId),
      );
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: controlKeys.all }),
  });
  const outcomes = new Map(apply.data?.map((row) => [row.sheetId, row]));
  const busy = preview.isPending || apply.isPending;
  const updateTerm = (next: typeof term) => {
    setTerm(next);
    setSelected([]);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent flush dir={dir} className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {isAr ? "اعتماد الكشوف جماعيًا" : "Bulk sheet approval"}
          </DialogTitle>
          <DialogDescription>
            {fixedSelection
              ? `${text(component)} · ${text(semester)} · ${academicYear}`
              : isAr
                ? "اختر المقررات والمكوّنات، ثم راجع الكشوف الجاهزة قبل تأكيد الاعتماد."
                : "Select courses and components, then review eligible sheets before confirming."}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {preview.data ? (
            <>
              <p role="status" className="text-sm font-semibold">
                {apply.data
                  ? isAr
                    ? `تم اعتماد ${apply.data.filter((row) => row.approved).length} كشف`
                    : `${apply.data.filter((row) => row.approved).length} sheets approved`
                  : isAr
                    ? `${ready.length} جاهز من ${preview.data.length}`
                    : `${ready.length} of ${preview.data.length} ready`}
              </p>
              <ul className="space-y-2">
                {preview.data.map((row) => {
                  const outcome = row.sheetId
                    ? outcomes.get(row.sheetId)
                    : undefined;
                  const failure = outcome?.reason ?? row.reason;
                  return (
                    <li
                      key={`${row.courseId}:${row.component}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-secondary/20 p-3 text-sm"
                    >
                      <div className="min-w-0 space-y-1 wrap-anywhere">
                        <bdi>
                          {courseNames.get(row.courseId) ?? row.courseId}
                        </bdi>
                        <span className="ms-2 text-muted-foreground">
                          {text(row.component)}
                        </span>
                        <ControlReviewCounts
                          summary={outcome?.reviewSummary ?? row.reviewSummary}
                        />
                      </div>
                      <Badge variant={failure ? "outline" : "success"}>
                        {failure
                          ? text(failure)
                          : outcome?.approved
                            ? isAr
                              ? "تم الاعتماد"
                              : "Approved"
                            : isAr
                              ? "جاهز للاعتماد"
                              : "Ready"}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <>
              {fixedSelection ? (
                <ul
                  className="max-h-52 space-y-2 overflow-y-auto"
                  aria-label={isAr ? "المقررات المحددة" : "Selected courses"}
                >
                  {selectedInTerm.map((id) => (
                    <li
                      key={id}
                      className="rounded-squircle border px-3 py-2 text-sm wrap-anywhere"
                    >
                      <bdi>{courseNames.get(id)}</bdi>
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  <div className="grid grid-cols-2 items-end gap-3">
                    <AcademicYearSelect
                      value={term.academicYear}
                      disabled={busy}
                      onChange={(value) =>
                        updateTerm({ ...term, academicYear: value })
                      }
                    />
                    <Select
                      value={term.semester}
                      disabled={busy}
                      onValueChange={(value) =>
                        updateTerm({ ...term, semester: value as Semester })
                      }
                    >
                      <SelectTrigger aria-label={isAr ? "الترم" : "Semester"}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent dir={dir}>
                        {SEMESTER_VALUES.map((value) => (
                          <SelectItem key={value} value={value}>
                            {text(value)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <fieldset
                    disabled={busy}
                    className="flex flex-wrap gap-3 rounded-xl border p-3"
                  >
                    <legend className="px-1 text-sm font-semibold">
                      {isAr ? "المكوّنات" : "Components"}
                    </legend>
                    {enabledComponents.map((key) => (
                      <label
                        key={key}
                        className="flex items-center gap-2 text-sm"
                      >
                        <Checkbox
                          checked={components.includes(key)}
                          onCheckedChange={(checked) =>
                            setComponents((current) =>
                              checked === true
                                ? [...current, key]
                                : current.filter((value) => value !== key),
                            )
                          }
                        />
                        {text(key)}
                      </label>
                    ))}
                  </fieldset>
                  <div className="space-y-3 rounded-xl border p-3">
                    <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
                      <Input
                        aria-label={isAr ? "البحث عن مقرر" : "Find a course"}
                        placeholder={
                          isAr
                            ? "ابحث بكود المقرر أو اسمه"
                            : "Search by course code or name"
                        }
                        value={search}
                        disabled={busy}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                      <Select
                        value={level}
                        onValueChange={setLevel}
                        disabled={busy}
                      >
                        <SelectTrigger aria-label={isAr ? "المستوى" : "Level"}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent dir={dir}>
                          <SelectItem value="all">
                            {isAr ? "كل المستويات" : "All levels"}
                          </SelectItem>
                          {COURSE_LEVEL_VALUES.map((value) => (
                            <SelectItem key={value} value={value}>
                              {isAr ? `المستوى ${value}` : `Level ${value}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span>
                        {isAr
                          ? `المقررات المحددة (${selectedInTerm.length})`
                          : `Selected courses (${selectedInTerm.length})`}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy || filtered.length === 0}
                        onClick={() =>
                          setSelected((current) => [
                            ...new Set([
                              ...current,
                              ...filtered.map((course) => course.courseId),
                            ]),
                          ])
                        }
                      >
                        {isAr ? "تحديد المعروض" : "Select visible"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy || selected.length === 0}
                        onClick={() => setSelected([])}
                      >
                        {isAr ? "مسح التحديد" : "Clear selection"}
                      </Button>
                    </div>
                    {courses.isError && (
                      <RetryState
                        compact
                        message={isAr ? "تعذّر تحميل المقررات" : "Could not load courses"}
                        error={courses.error}
                        retrying={courses.isFetching}
                        onRetry={() => courses.refetch()}
                      />
                    )}
                    {courses.isLoading ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <div className="max-h-56 space-y-2 overflow-y-auto">
                        {filtered.length === 0 && !courses.isError && (
                          <p className="text-sm text-muted-foreground">
                            {isAr
                              ? "لا توجد مقررات مطابقة"
                              : "No matching courses"}
                          </p>
                        )}
                        {filtered.map((course) => (
                          <label
                            key={course.courseId}
                            className="flex items-center gap-2 rounded-lg border p-2 text-sm"
                          >
                            <Checkbox
                              disabled={busy}
                              checked={selected.includes(course.courseId)}
                              onCheckedChange={(checked) =>
                                setSelected((current) =>
                                  checked === true
                                    ? [...current, course.courseId]
                                    : current.filter(
                                        (id) => id !== course.courseId,
                                      ),
                                )
                              }
                            />
                            <bdi>{courseNames.get(course.courseId)}</bdi>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-muted/20 p-3">
                <Checkbox
                  className="mt-0.5"
                  checked={allowMissing}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    setAllowMissing(checked === true)
                  }
                />
                <span className="space-y-1 text-sm">
                  <span className="block font-medium">
                    {t("bulkApproveAllowMissing")}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t("bulkMissingHint")}
                  </span>
                </span>
              </label>
              <div className="space-y-2">
                <Label htmlFor="bulk-approval-note">
                  {isAr
                    ? "ملاحظة لسجل التدقيق (اختياري)"
                    : "Audit note (optional)"}
                </Label>
                <Textarea
                  id="bulk-approval-note"
                  value={reason}
                  disabled={busy}
                  maxLength={500}
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {!preview.data && (
            <Button
              type="button"
              onClick={() => preview.mutate()}
              disabled={
                busy ||
                !term.academicYear ||
                !selectedInTerm.length ||
                !components.length
              }
            >
              {preview.isPending && <Loader2 className="animate-spin" />}
              {isAr ? "معاينة الكشوف" : "Preview sheets"}
            </Button>
          )}
          {preview.data && !apply.data && (
            <Button
              type="button"
              onClick={() => apply.mutate()}
              disabled={busy || !ready.length}
            >
              {apply.isPending ? (
                <Loader2 className="animate-spin" />
              ) : (
                <CheckCircle2 />
              )}
              {isAr
                ? `تأكيد اعتماد ${ready.length} كشف`
                : `Approve ${ready.length} sheets`}
            </Button>
          )}
          {preview.data && !apply.data && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => preview.reset()}
            >
              {fixedSelection
                ? isAr
                  ? "تعديل خيارات الاعتماد"
                  : "Edit approval options"
                : isAr
                  ? "تعديل الاختيار"
                  : "Edit selection"}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            {isAr ? "إغلاق" : "Close"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
