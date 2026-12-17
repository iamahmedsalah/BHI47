"use client";

import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  UsersRound,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { Semester } from "@student-portal/shared";
import { AcademicYearSelect } from "@/components/ui/academic-year-select";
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
import { RetryState } from "@/components/ui/retry-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getApiErrorMessage } from "@/lib/api";
import {
  carryIcGrades,
  getControlAttempts,
  openControlSheet,
  type AttemptPreview,
} from "../api";
import type { ControlSheetDetails } from "../types";

type Candidate = AttemptPreview["icSources"][number];
const terms: Semester[] = ["first", "second", "summer"];
const components = ["coursework", "midterm"] as const;
function writable({ sheet, capabilities }: ControlSheetDetails) {
  return (
    capabilities.canCarryIc &&
    capabilities.canEdit &&
    !sheet.locked &&
    ["DRAFT", "RETURNED"].includes(sheet.workflowState)
  );
}
function eligible(row: Candidate) {
  return (
    !row.alreadyCarried &&
    !row.hasTargetMarks &&
    [...components, "final"].every((key) =>
      row.source.marks.some((m) => m.component === key),
    )
  );
}

export function IcTransferDialog({
  detail,
  locale,
  onClose,
  onCarried,
  initialRow,
}: {
  detail: ControlSheetDetails;
  locale: string;
  onClose: () => void;
  onCarried: () => Promise<void>;
  initialRow?: Candidate;
}) {
  const t = useTranslations("controlAttempts");
  const ar = locale === "ar",
    dir = ar ? "rtl" : "ltr";
  const label = (arabic: string, english: string) => (ar ? arabic : english);
  const { sheet, course } = detail;
  const term = (scope: { semester: string; academicYear: string }) => (
    <span>
      {t("semesters." + scope.semester)} ·{" "}
      <bdi dir="ltr">{scope.academicYear}</bdi>
    </span>
  );
  const laterTerms = (year: string) =>
    terms.filter(
      (_, i) =>
        year > sheet.academicYear ||
        (year === sheet.academicYear && i > terms.indexOf(sheet.semester)),
    );
  const [outgoing, setOutgoing] = useState(!initialRow && !writable(detail));
  const [year, setYear] = useState(sheet.academicYear);
  const [semester, setSemester] = useState<Semester | undefined>(
    laterTerms(sheet.academicYear)[0],
  );
  const [destination, setDestination] = useState(detail);
  const [preview, setPreview] = useState<AttemptPreview>();
  const [selected, setSelected] = useState<Candidate[]>(
    initialRow ? [initialRow] : [],
  );
  const [step, setStep] = useState(initialRow ? 2 : 0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; page: number }>();
  const [results, setResults] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState(0);
  const available = preview?.icSources.filter(eligible) ?? [];
  const chosen = (row: Candidate) =>
    selected.some((item) => item.studentId === row.studentId);
  const toggle = (rows: Candidate[], checked: boolean) => {
    const ids = new Set(rows.map((row) => row.studentId));
    setSelected((current) => [
      ...current.filter((row) => !ids.has(row.studentId)),
      ...(checked ? rows : []),
    ]);
  };
  async function load(page = 1) {
    if (busy || (outgoing && !semester)) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const target =
        step === 1
          ? destination
          : outgoing && semester
            ? await openControlSheet({
                courseId: course.id,
                academicYear: year,
                semester,
                component: "final",
              })
            : detail;
      if (!writable(target)) {
        setFailure({
          page,
          message: label(
            "اختر كشف نهائي مفتوحًا للرصد في حالة مسودة أو مُعاد للتعديل.",
            "Choose a writable draft or returned final sheet.",
          ),
        });
        return;
      }
      const data = await getControlAttempts(
        target.sheet.id,
        page,
        outgoing ? sheet.id : undefined,
      );
      setPreview(data);
      setDestination(target);
      setStep(1);
    } catch (error) {
      setFailure({ page, message: getApiErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (
      busy ||
      !selected.length ||
      !selected.every(eligible) ||
      !writable(destination)
    )
      return;
    setBusy(true);
    const errors: Record<string, string> = {};
    try {
      for (const [index, row] of selected.entries()) {
        try {
          const final = row.source.marks.find((m) => m.component === "final")!;
          await carryIcGrades(
            destination.sheet.id,
            final.id,
            row.source.fingerprint,
          );
        } catch (error) {
          errors[row.studentId] = getApiErrorMessage(error);
        }
        setProgress(index + 1);
      }
      setResults(errors);
      setStep(3);
      await onCarried();
    } finally {
      setBusy(false);
    }
  }
  const steps = [
    { title: label("الفصل المستهدف", "Destination"), Icon: CalendarDays },
    { title: label("اختيار الطلاب", "Students"), Icon: UsersRound },
    { title: label("مراجعة وتأكيد", "Confirm"), Icon: ClipboardCheck },
  ];
  const successCount = selected.length - Object.keys(results).length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        flush
        dir={dir}
        className="max-w-3xl"
        closeButtonClassName={busy ? "hidden" : undefined}
      >
        <DialogHeader>
          <DialogTitle>{label("ترحيل درجات IC", "Carry IC marks")}</DialogTitle>
          <DialogDescription>
            <bdi>{course.code}</bdi> ·{" "}
            {(ar ? course.nameAr : course.nameEn) || course.name} ·{" "}
            {term(sheet)}
          </DialogDescription>
        </DialogHeader>
        <DialogBody key={step} className="space-y-4 text-sm">
          <ol className="grid grid-cols-3 gap-2">
            {steps.map(({ title, Icon }, i) => (
              <li
                key={title}
                aria-current={step === i ? "step" : undefined}
                className={
                  "flex flex-col items-center justify-center gap-1.5 rounded-xl border px-1 py-2 text-center text-xs font-medium sm:flex-row sm:text-sm " +
                  (i === step
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : i < step
                      ? "border-primary/20 text-primary"
                      : "text-muted-foreground")
                }
              >
                {i < step ? (
                  <CheckCircle2 className="size-4" />
                ) : (
                  <Icon className="size-4" />
                )}
                {i + 1}. {title}
              </li>
            ))}
          </ol>
          {step === 0 && (
            <>
              <div className="space-y-1 rounded-xl border bg-muted/30 p-3 leading-6">
                <p>
                  {label(
                    "تأكد أن آخر محاولة للطالب في المقرر معتمدة وحالتها غير مكتمل (IC).",
                    "Check that the last approved attempt for this course is incomplete (IC).",
                  )}
                </p>
                <p>{t("icRegister")}</p>
                <p className="text-muted-foreground">{t("icCarry")}</p>
                <p className="text-muted-foreground">
                  {label(
                    "لا تُنسخ درجة النهائي. يظل سجل الفصل الأصلي محفوظًا.",
                    "The original record stays intact. The final exam mark is never copied.",
                  )}
                </p>
              </div>
              {writable(detail) && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {[true, false].map((send) => (
                    <Button
                      key={String(send)}
                      disabled={busy}
                      variant={send === outgoing ? "default" : "outline"}
                      aria-pressed={send === outgoing}
                      onClick={() => {
                        setOutgoing(send);
                        setFailure(undefined);
                      }}
                    >
                      {send ? <ArrowUpFromLine /> : <ArrowDownToLine />}
                      {send
                        ? label("من هنا إلى فصل لاحق", "Send to a later term")
                        : label(
                            "استكمال IC في هذا الفصل",
                            "Receive in this term",
                          )}
                    </Button>
                  ))}
                </div>
              )}
              {outgoing ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <AcademicYearSelect
                    value={year}
                    disabled={busy}
                    label={label("العام الدراسي المستهدف", "Destination year")}
                    onChange={(value) => {
                      setYear(value);
                      setSemester(laterTerms(value)[0]);
                      setFailure(undefined);
                    }}
                  />
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ic-semester"
                      className="text-sm font-medium"
                    >
                      {steps[0].title}
                    </label>
                    <Select
                      disabled={busy || !laterTerms(year).length}
                      value={semester ?? ""}
                      onValueChange={(value) => {
                        setSemester(value as Semester);
                        setFailure(undefined);
                      }}
                    >
                      <SelectTrigger id="ic-semester">
                        <SelectValue
                          placeholder={label(
                            "اختر عامًا دراسيًا لاحقًا",
                            "Select a later year",
                          )}
                        />
                      </SelectTrigger>
                      <SelectContent dir={dir}>
                        {laterTerms(year).map((value) => (
                          <SelectItem key={value} value={value}>
                            {t("semesters." + value)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    {label(
                      "المعاينة تفتح كشف النهائي للفصل المختار أو تنشئه كمسودة. لن تُنقل الدرجات قبل التأكيد.",
                      "Preview opens the selected final sheet or creates a draft. Marks are copied only after confirmation.",
                    )}
                  </p>
                </div>
              ) : (
                <p>
                  {steps[0].title} · {term(sheet)}
                </p>
              )}
            </>
          )}
          {step > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 px-3 py-2 font-medium">
                <span>
                  {steps[0].title} · {term(destination.sheet)}
                </span>
                <span className="text-primary" role="status">
                  {step === 3
                    ? label("تم الترحيل", "Transferred")
                    : label("المحدد", "Selected")}{" "}
                  · {step === 3 ? successCount : selected.length} /{" "}
                  {step === 3
                    ? selected.length
                    : (preview?.icTotal ?? selected.length)}
                </span>
              </div>
              {step === 1 &&
                preview &&
                (!preview.icTotal ? (
                  <div className="space-y-2 py-5 text-center">
                    <UsersRound className="mx-auto size-7 text-muted-foreground" />
                    <p className="font-medium">
                      {label(
                        "لا يوجد طلاب مؤهلون للترحيل",
                        "No eligible students",
                      )}
                    </p>
                    <p className="text-muted-foreground">
                      {label(
                        "تحقق أن آخر محاولة سابقة للطالب في المقرر حالتها IC وأن تسجيله معتمد في الفصل المستهدف.",
                        "Check that the last previous attempt is IC and registration for this course is approved in the destination term.",
                      )}
                    </p>
                  </div>
                ) : (
                  <label className="flex items-center gap-2">
                    <Checkbox
                      disabled={busy || !available.length}
                      checked={!!available.length && available.every(chosen)}
                      onCheckedChange={(checked) =>
                        toggle(available, checked === true)
                      }
                    />
                    {label(
                      "تحديد المتاح في هذه الصفحة",
                      "Select eligible students on this page",
                    )}
                  </label>
                ))}
              {step === 2 && (
                <p>
                  {label(
                    "راجع الدرجات قبل تأكيد نسخ أعمال السنة والميدترم فقط. لن تتغير درجات الفصل الأصلي.",
                    "Check the marks before copying coursework and midterm only. Original marks stay unchanged.",
                  )}
                </p>
              )}
              {step === 3 && successCount > 0 && <p>{t("icFinish")}</p>}
              <ul className="divide-y rounded-xl border empty:hidden">
                {(step === 1 ? (preview?.icSources ?? []) : selected).map(
                  (row) => (
                    <li className="space-y-2 p-3" key={row.studentId}>
                      <div className="flex flex-wrap items-center gap-2">
                        {step === 1 && (
                          <Checkbox
                            aria-label={row.studentCode}
                            checked={chosen(row)}
                            disabled={busy || !eligible(row)}
                            onCheckedChange={(checked) =>
                              toggle([row], checked === true)
                            }
                          />
                        )}
                        <bdi className="font-mono text-xs text-primary">
                          {row.studentCode}
                        </bdi>
                        <strong>
                          {ar ? row.nameAr || row.name : row.name}
                        </strong>
                        <span className="ms-auto text-xs text-muted-foreground">
                          {term(row.source)}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2 text-xs">
                        {components.map((key) => {
                          const mark = row.source.marks.find(
                            (m) => m.component === key,
                          );
                          return (
                            <span
                              key={key}
                              className="rounded-lg bg-muted px-2 py-1"
                            >
                              {t(key)}{" "}
                              <bdi dir="ltr" className="font-semibold">
                                {!mark
                                  ? "—"
                                  : mark.status === "present"
                                    ? mark.grade + " / " + mark.maxGrade
                                    : t("states." + mark.status)}
                              </bdi>
                            </span>
                          );
                        })}
                      </div>
                      {!eligible(row) && (
                        <p className="text-xs text-muted-foreground">
                          {row.alreadyCarried
                            ? t("alreadyCarried")
                            : row.hasTargetMarks
                              ? label(
                                  "توجد درجات في الفصل المستهدف ولن تُستبدل.",
                                  "Destination marks already exist and will not be replaced.",
                                )
                              : label(
                                  "درجات المحاولة الأصلية غير مكتملة.",
                                  "Original marks are missing.",
                                )}
                        </p>
                      )}
                      {step === 3 && (
                        <p
                          className={
                            results[row.studentId]
                              ? "text-danger"
                              : "text-primary"
                          }
                        >
                          {results[row.studentId] || t("carried")}
                        </p>
                      )}
                    </li>
                  ),
                )}
              </ul>
              {step === 1 && preview && preview.icTotal > preview.limit && (
                <div className="flex items-center justify-center gap-3">
                  <Button
                    variant="outline"
                    disabled={busy || preview.page <= 1}
                    onClick={() => void load(preview.page - 1)}
                  >
                    {t("previousPage")}
                  </Button>
                  {preview.page} / {Math.ceil(preview.icTotal / preview.limit)}
                  <Button
                    variant="outline"
                    disabled={
                      busy || preview.page * preview.limit >= preview.icTotal
                    }
                    onClick={() => void load(preview.page + 1)}
                  >
                    {t("nextPage")}
                  </Button>
                </div>
              )}
            </>
          )}
          {failure && (
            <RetryState
              compact
              message={failure.message}
              retrying={busy}
              onRetry={() => void load(failure.page)}
            />
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (step === 0 || step === 3 || initialRow) onClose();
              else {
                setFailure(undefined);
                if (step === 1) setSelected([]);
                setStep(step - 1);
              }
            }}
          >
            {step === 0 || step === 3 || initialRow
              ? t("close")
              : t("previousPage")}
          </Button>
          {step < 3 && (
            <Button
              disabled={
                busy ||
                (step === 0
                  ? outgoing && !semester
                  : !selected.length || !selected.every(eligible))
              }
              onClick={() => {
                if (step === 0) void load();
                else if (step === 1) {
                  setFailure(undefined);
                  setStep(2);
                } else void confirm();
              }}
            >
              {busy && <Loader2 className="animate-spin" />}
              {step === 0
                ? label("معاينة الطلاب", "Preview students")
                : step === 1
                  ? label("مراجعة الدرجات", "Review marks")
                  : busy
                    ? progress + " / " + selected.length
                    : label("تأكيد الترحيل", "Confirm transfer")}
            </Button>
          )}
          {step === 3 && outgoing && successCount > 0 && (
            <Button asChild>
              <a
                href={
                  "/" +
                  locale +
                  "/admin/control/" +
                  (destination.sheet.slug || destination.sheet.id)
                }
              >
                {label(
                  "فتح كشف النهائي الجديد",
                  "Open destination final sheet",
                )}
              </a>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
