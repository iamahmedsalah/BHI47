import { useState } from "react";

import { useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import {
  Award,
  FileSpreadsheet,
  Printer,
  Download,
  GraduationCap,
  BookOpen,
} from "lucide-react";
import { toast } from "sonner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  downloadResultCertificatePdf,
  openResultCertificate,
  type ResultCertificateData,
} from "@/lib/result-certificate";
import {
  calculateGradeScale,
  GRADE_SCALE,
  getGpaScale,
  type GradeStatus,
} from "@student-portal/shared";
import type { StudentResultsStatusData } from "@/features/grades/api";
import { cn } from "@/lib/utils";

export interface StudentResultGrade {
  courseCode: string;
  courseName: string;
  examType: "midterm" | "final" | "coursework";
  officialResult?: {
    official: boolean;
    total: number | null;
    totalMax: number;
    percentage: number | null;
    passed: boolean;
    gradePoints: number | null;
    letterGrade: string;
  };
  grade?: number | null;
  letterGrade?: string;
  maxGrade: number;
  status: GradeStatus;
  academicYear: string;
  semester: string;
  creditHours?: number;
  academicLevel: "1" | "2" | "3" | "4";
  courseNameAr?: string;
  courseNameEn?: string;
}

interface CourseGradesGroup {
  courseCode: string;
  courseName: string;
  academicYear: string;
  semester: string;
  creditHours?: number;
  academicLevel: "1" | "2" | "3" | "4";
  officialResult?: StudentResultGrade["officialResult"];
  midterm?: Pick<StudentResultGrade, "grade" | "maxGrade" | "status">;
  coursework?: Pick<StudentResultGrade, "grade" | "maxGrade" | "status">;
  final?: Pick<
    StudentResultGrade,
    "grade" | "maxGrade" | "status" | "letterGrade"
  >;
}

export interface StudentAcademicSummary {
  academicWarnings?: number;
  level: string;
  gpa?: number;
  completedCreditHours?: number;
}

const resultDash = "—";

function formatRecordedMark(
  grade: Pick<StudentResultGrade, "grade" | "maxGrade">,
) {
  return typeof grade.grade === "number" && Number.isFinite(grade.grade)
    ? `${grade.grade} / ${grade.maxGrade}`
    : resultDash;
}

function officialCourseOutcome({ officialResult }: CourseGradesGroup) {
  if (
    !officialResult?.official ||
    typeof officialResult.total !== "number" ||
    !Number.isFinite(officialResult.total) ||
    !Number.isFinite(officialResult.totalMax) ||
    officialResult.totalMax <= 0
  )
    return undefined;
  return {
    ...officialResult,
    total: officialResult.total,
    percentage: (officialResult.total / officialResult.totalMax) * 100,
  };
}

function calculateGroupStats(groups: CourseGradesGroup[]) {
  let acquired = 0;
  let maximum = 0;
  let passed = 0;
  let finalized = 0;

  for (const group of groups) {
    const outcome = officialCourseOutcome(group);
    if (!outcome) continue;
    acquired += outcome.total;
    maximum += outcome.totalMax;
    finalized += 1;
    if (outcome.passed) passed += 1;
  }

  return {
    acquired,
    maximum,
    passed,
    finalized,
    percentage: maximum > 0 ? Math.round((acquired / maximum) * 100) : null,
  };
}

export function StudentResultView({
  locale,
  statusData,
  results,
  academic,
  studentName,
  studentCode,
  preview = false,
  showAcademicSummary = true,
}: {
  locale: "ar" | "en";
  statusData: StudentResultsStatusData | undefined;
  results: StudentResultGrade[];
  academic?: StudentAcademicSummary;
  studentName?: string;
  studentCode?: string;
  preview?: boolean;
  showAcademicSummary?: boolean;
}) {
  const t = useTranslations("studentPortal");
  const tRelease = useTranslations("controlRelease");
  const tControl = useTranslations("control");
  const isEnglish = locale === "en";
  const [isDownloading, setIsDownloading] = useState(false);
  const [levelSelection, setSelectedLevel] = useState("");
  const resultLevels = [
    ...new Set(results.map((grade) => grade.academicLevel)),
  ].sort();
  const availableLevels = [
    ...new Set([...resultLevels, ...(academic?.level ? [academic.level] : [])]),
  ].sort();
  const selectedLevel = availableLevels.includes(levelSelection)
    ? levelSelection
    : academic?.level && resultLevels.some((level) => level === academic.level)
      ? academic.level
      : (resultLevels.at(-1) ?? academic?.level ?? "1");

  const grades = statusData?.isOpen
    ? results.filter(
        (grade) =>
          grade.examType === "midterm" ||
          grade.examType === "final" ||
          (statusData.provisional && grade.examType === "coursework"),
      )
    : [];

  if (!statusData?.isOpen) {
    let emptyTitle = isEnglish ? "No published results" : "النتائج لم تعلن بعد";
    let emptyDesc = isEnglish
      ? "Your semester results have not been published by the administration yet."
      : "لم يتم نشر نتائج الفصل الدراسي الخاصة بك من قبل الإدارة بعد.";

    if (statusData?.reason === "not_started" && statusData.openAt) {
      const openDate = new Date(statusData.openAt).toLocaleString(
        isEnglish ? "en-US" : "ar-EG",
      );
      emptyTitle = isEnglish
        ? "Results Schedule: Opening Soon"
        : "إعلان النتائج: سيبدأ قريباً";
      emptyDesc = isEnglish
        ? `Results portal is scheduled to open on: ${openDate}`
        : `من المقرر فتح بوابة استعلام النتائج في: ${openDate}`;
    } else if (statusData?.reason === "ended" && statusData.closeAt) {
      const closeDate = new Date(statusData.closeAt).toLocaleString(
        isEnglish ? "en-US" : "ar-EG",
      );
      emptyTitle = isEnglish
        ? "Results Inquiry Window Closed"
        : "انتهت فترة استعلام النتائج";
      emptyDesc = isEnglish
        ? `The official viewing period concluded on: ${closeDate}`
        : `انتهت الفترة الرسمية المحددة لعرض النتائج في: ${closeDate}`;
    } else if (statusData?.reason === "tuition_blocked") {
      emptyTitle = isEnglish
        ? "Results withheld due to unpaid tuition fees"
        : "النتيجة محجوبة بسبب عدم سداد المصروفات الدراسية";
      emptyDesc = isEnglish
        ? "Please contact Student Affairs about payment and removal of the hold. Once the hold is removed, published results will be available during the viewing window."
        : "يرجى مراجعة شؤون الطلاب لسداد المصروفات ورفع الحجب. بعد رفع الحجب، تظهر النتائج المنشورة خلال فترة إتاحتها.";
    } else if (statusData?.reason === "student_blocked") {
      emptyTitle = isEnglish ? "Results withheld" : "النتيجة محجوبة";
      emptyDesc = isEnglish
        ? "Please contact Student Affairs to review and remove the hold on your account."
        : "يرجى مراجعة شؤون الطلاب لمعرفة سبب الحجب ورفعه عن حسابك.";
    } else if (statusData?.reason === "level_not_published") {
      emptyTitle = isEnglish
        ? "Results hidden for your current level"
        : "عرض النتائج غير متاح لمستواك الحالي";
      emptyDesc = isEnglish
        ? `The administration has not enabled viewing for your current level (${statusData.studentLevel}). This setting is separate from course approval.`
        : `إعدادات الإتاحة لا تسمح بعرض النتائج لمستواك الحالي (${statusData.studentLevel}). هذا الإعداد منفصل عن اعتماد درجات المقرر.`;
    } else if (statusData?.reason === "system_closed") {
      emptyTitle = isEnglish
        ? "Results Portal Offline"
        : "نظام النتائج مغلق حالياً";
      emptyDesc = isEnglish
        ? "The academic administration has temporarily closed results inquiry."
        : "تم إيقاف عرض نتائج الطلاب مؤقتاً بقرار من الشؤون الأكاديمية.";
    }

    return (
      <div
        className="mx-auto max-w-4xl space-y-6"
        dir={isEnglish ? "ltr" : "rtl"}
      >
        <div>
          <h2 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <Award className="h-6 w-6 text-primary" />
            <span>{t("results")}</span>
          </h2>
        </div>
        <Card className="p-6 bg-card/45 backdrop-blur-sm border-border/70 shadow-[var(--shadow-glow)] hover:border-primary/30 transition-all duration-300">
          <EmptyState title={emptyTitle} description={emptyDesc} />
        </Card>
      </div>
    );
  }

  // Group grades by course code
  const groups: Record<string, CourseGradesGroup> = {};
  grades.forEach((g) => {
    const groupKey = `${g.academicLevel}:${g.academicYear}:${g.semester}:${g.courseCode}`;
    if (!groups[groupKey]) {
      groups[groupKey] = {
        courseCode: g.courseCode,
        courseName:
          (isEnglish ? g.courseNameEn : g.courseNameAr) || g.courseName,
        academicYear: g.academicYear,
        semester: g.semester,
        creditHours: g.creditHours,
        academicLevel: g.academicLevel,
      };
    }
    if (g.examType === "midterm") {
      groups[groupKey].midterm = {
        grade: g.grade,
        maxGrade: g.maxGrade,
        status: g.status,
      };
    } else if (g.examType === "coursework") {
      groups[groupKey].coursework = g;
    } else if (g.examType === "final") {
      groups[groupKey].officialResult = g.officialResult;
      groups[groupKey].final = {
        grade: g.grade,
        maxGrade: g.maxGrade,
        status: g.status,
        letterGrade: g.officialResult?.letterGrade ?? g.letterGrade,
      };
    }
  });

  const groupedList = Object.values(groups);

  const selectedLevelGroups = groupedList.filter(
    (group) => group.academicLevel === selectedLevel,
  );
  const termOrder = ["first", "second", "summer"];
  const terms = new Map<string, CourseGradesGroup[]>();
  for (const group of selectedLevelGroups) {
    const key = `${group.academicYear}:${group.semester}`;
    const rows = terms.get(key) ?? [];
    rows.push(group);
    terms.set(key, rows);
  }
  const sections = [...terms]
    .map(([key, groups]) => ({
      key,
      academicYear: groups[0].academicYear,
      semester: groups[0].semester,
      groups: groups.sort((a, b) => a.courseCode.localeCompare(b.courseCode)),
      stats: calculateGroupStats(groups),
      hasOfficialFinal:
        !statusData.provisional &&
        groups.some((group) => officialCourseOutcome(group)),
      showMidterm: groups.some((group) => Boolean(group.midterm)),
      showFinal: groups.some((group) => Boolean(group.final)),
      showCoursework: groups.some((group) => Boolean(group.coursework)),
    }))
    .sort(
      (a, b) =>
        a.academicYear.localeCompare(b.academicYear) ||
        termOrder.indexOf(a.semester) - termOrder.indexOf(b.semester),
    );
  const latestFinal = sections.findLast(
    (section) => section.hasOfficialFinal,
  )?.key;
  const officialGpa = latestFinal ? (academic?.gpa ?? null) : null;
  const officialGpaScale =
    officialGpa === null ? undefined : getGpaScale(officialGpa);
  const showMidterm = selectedLevelGroups.some((course) =>
    Boolean(course.midterm),
  );
  const showFinal = selectedLevelGroups.some((course) => Boolean(course.final));

  const semesterName = (semester: string) => {
    if (isEnglish) {
      if (semester === "first") return "First Semester";
      if (semester === "second") return "Second Semester";
      return "Summer Semester";
    }
    if (semester === "first") return "الفصل الدراسي الأول";
    if (semester === "second") return "الفصل الدراسي الثاني";
    return "الفصل الدراسي الصيفي";
  };

  const certificateData = (
    section: (typeof sections)[number],
  ): ResultCertificateData => ({
    locale,
    studentName: studentName || (isEnglish ? "Student" : "الطالب"),
    studentCode: studentCode ?? resultDash,
    academicYear: section.academicYear,
    semester: semesterName(section.semester),
    totalAcquired: section.stats.acquired,
    totalMax: section.stats.maximum,
    percentage: section.stats.percentage,
    gpa: section.key === latestFinal ? officialGpa : null,
    overallGradeLetter:
      section.key === latestFinal ? officialGpaScale?.letter : undefined,
    overallGradeName:
      section.key === latestFinal
        ? isEnglish
          ? officialGpaScale?.nameEn
          : officialGpaScale?.nameAr
        : undefined,
    passedCourses: section.stats.passed,
    finalizedCourses: section.stats.finalized,
    showCumulativeSummary: section.key === latestFinal,
    issuedAt: new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-GB", {
      dateStyle: "long",
      timeZone: "Africa/Cairo",
    }).format(new Date()),
    visibleComponents: {
      midterm: section.showMidterm,
      final: section.showFinal,
      total: false,
    },
    courses: section.groups.map((course) => {
      const outcome = officialCourseOutcome(course);
      const isBanned =
        (course.final?.status ?? course.midterm?.status) === "banned";
      const isAbsent =
        (course.final?.status ?? course.midterm?.status) === "absent";
      const courseScale = calculateGradeScale(
        outcome?.percentage ?? 0,
        course.final?.status === "banned"
          ? "banned"
          : outcome && !outcome.passed
            ? "absent"
            : (course.final?.status ?? course.midterm?.status),
      );
      const status =
        course.final?.status === "incomplete" ||
        course.final?.status === "withdrawn" ||
        course.final?.status === "excused"
          ? tControl(
              course.final.status === "withdrawn" &&
                course.final.letterGrade === "MW"
                ? "states.military_withdrawal"
                : `states.${course.final.status}`,
            )
          : !course.final && course.midterm && !isAbsent && !isBanned
            ? tControl("midterm")
            : !outcome && !isAbsent && !isBanned
              ? tRelease("pendingResult")
              : isBanned
                ? isEnglish
                  ? "Banned"
                  : "محروم"
                : isAbsent
                  ? isEnglish
                    ? "Absent"
                    : "غائب"
                  : outcome?.passed
                    ? isEnglish
                      ? "Pass"
                      : "ناجح"
                    : isEnglish
                      ? "Fail"
                      : "راسب";

      return {
        code: course.courseCode,
        name: course.courseName,
        midterm:
          course.midterm?.status === "present"
            ? formatRecordedMark(course.midterm)
            : course.midterm
              ? tControl(`states.${course.midterm.status}`)
              : "—",
        final:
          course.final?.status === "present"
            ? formatRecordedMark(course.final)
            : course.final
              ? tControl(`states.${course.final.status}`)
              : "—",

        total: outcome ? `${outcome.total} / ${outcome.totalMax}` : resultDash,
        status,
        creditHours: outcome ? course.creditHours : undefined,
        letterGrade:
          course.final?.status === "withdrawn"
            ? course.final.letterGrade === "MW"
              ? "MW"
              : "W"
            : outcome ||
                course.final?.status === "incomplete" ||
                course.final?.status === "banned"
              ? course.final?.status === "incomplete"
                ? "IC"
                : (outcome?.letterGrade ?? courseScale.letter)
              : undefined,
      };
    }),
  });

  const handlePrint = (data: ResultCertificateData) => {
    if (statusData.provisional) return;
    if (!openResultCertificate(data)) {
      toast.error(
        isEnglish
          ? "Allow pop-ups to open the certificate."
          : "يرجى السماح بالنوافذ المنبثقة لفتح الشهادة.",
      );
    }
  };

  const handleDownload = async (data: ResultCertificateData) => {
    if (statusData.provisional) return;
    setIsDownloading(true);
    try {
      const downloaded = await downloadResultCertificatePdf(data);
      if (!downloaded) throw new Error("Certificate generation failed");
    } catch {
      toast.error(
        isEnglish
          ? "The certificate PDF could not be generated."
          : "تعذر إنشاء ملف PDF للشهادة.",
      );
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div
      className="@container/results mx-auto min-w-0 max-w-5xl space-y-4 print:m-0 print:p-0 @min-[640px]/results:space-y-6"
      dir={isEnglish ? "ltr" : "rtl"}
    >
      {/* Title */}
      <div className="flex items-center justify-between gap-4 print:hidden">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <Award className="h-6 w-6 text-primary" />
            <span>{t("results")}</span>
          </h2>
          {!preview && (showMidterm || showFinal) && (
            <p className="text-sm text-muted-foreground">
              {isEnglish
                ? showMidterm && showFinal
                  ? "Published midterm and final results"
                  : showMidterm
                    ? "Published midterm results"
                    : "Published final results"
                : showMidterm && showFinal
                  ? "نتائج الميدترم والنهائي المنشورة"
                  : showMidterm
                    ? "نتائج الميدترم المنشورة"
                    : "نتائج النهائي المنشورة"}
            </p>
          )}
        </div>
      </div>
      {statusData.provisional && (
        <p
          role="status"
          className="rounded-xl border border-warning/30 p-3 text-sm"
        >
          {isEnglish
            ? "Any marks shown are provisional. An official certificate is available after enrollment is confirmed."
            : "الدرجات المعروضة استرشادية. الشهادة الرسمية متاحة بعد تأكيد القيد."}
        </p>
      )}
      <Tabs
        value={selectedLevel}
        onValueChange={setSelectedLevel}
        dir={isEnglish ? "ltr" : "rtl"}
        className="print:hidden"
      >
        <TabsList
          dir={isEnglish ? "ltr" : "rtl"}
          className="h-auto w-full flex-wrap justify-start gap-1.5  rounded-squircle border border-border bg-card/45 p-2"
        >
          {availableLevels.map((level) => {
            const currentLevel = academic?.level ?? selectedLevel;
            const isPast = Number(level) < Number(currentLevel);
            const isCurrent = level === currentLevel;
            return (
              <TabsTrigger
                key={level}
                value={level}
                className="max-w-full gap-1.5 whitespace-normal rounded-squircle border border-transparent px-2.5 py-2 text-xs data-[state=active]:border-primary/40 data-[state=active]:bg-primary/10 @min-[640px]/results:px-4 @min-[640px]/results:text-sm"
              >
                <span>{isEnglish ? `Level ${level}` : `المستوى ${level}`}</span>
                <span className="rounded-full bg-secondary px-2 py-0.5 text-[9px] font-bold text-muted-foreground">
                  {isCurrent
                    ? isEnglish
                      ? "Current"
                      : "الحالي"
                    : isPast
                      ? isEnglish
                        ? "Past"
                        : "سابق"
                      : isEnglish
                        ? "Upcoming"
                        : "قادم"}
                </span>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      {sections.length === 0 && (
        <Card className="p-6">
          <EmptyState
            title={
              isEnglish
                ? "No published results for this level"
                : "لا توجد نتائج منشورة لهذا المستوى"
            }
          />
        </Card>
      )}
      {sections.map((section) => {
        const { showMidterm, showFinal } = section;
        const showCoursework = section.showCoursework && !showFinal;
        const showTotal = section.stats.finalized > 0;
        const showCumulative =
          showAcademicSummary && latestFinal === section.key;
        const midtermOnly = showMidterm && !showFinal && !showCoursework;
        const rows = section.groups.map((course) => {
          const outcome = officialCourseOutcome(course);
          const isPass = outcome?.passed;
          const isAbsent =
            (course.final?.status ?? course.midterm?.status) === "absent";
          const isBanned =
            (course.final?.status ?? course.midterm?.status) === "banned";

          let statusText = "—";
          let statusBadgeClass =
            "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30";

          if (!course.final && course.midterm && !isAbsent && !isBanned) {
            statusText = isEnglish ? "Midterm result" : "نتيجة الميدترم";
            statusBadgeClass = "bg-muted text-muted-foreground border-border";
          } else if (isBanned) {
            statusText = isEnglish ? "Banned" : "محروم";
            statusBadgeClass =
              "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30";
          } else if (isAbsent) {
            statusText = isEnglish ? "Absent" : "غائب";
            statusBadgeClass =
              "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30";
          } else if (
            course.final?.status === "incomplete" ||
            course.final?.status === "withdrawn" ||
            course.final?.status === "excused"
          ) {
            statusText = tControl(
              course.final.status === "withdrawn" &&
                course.final.letterGrade === "MW"
                ? "states.military_withdrawal"
                : `states.${course.final.status}`,
            );
            statusBadgeClass =
              "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30";
          } else if (!outcome) {
            statusText = tRelease("pendingResult");
            statusBadgeClass = "bg-muted text-muted-foreground border-border";
          } else if (isPass) {
            statusText = isEnglish ? "Pass" : "ناجح";
            statusBadgeClass =
              "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30";
          } else {
            statusText = isEnglish ? "Fail" : "راسب";
            statusBadgeClass =
              "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30";
          }

          const scale = calculateGradeScale(
            outcome?.percentage ?? 0,
            course.final?.status === "banned"
              ? "banned"
              : outcome && !outcome.passed
                ? "absent"
                : (course.final?.status ?? course.midterm?.status),
          );

          const letter =
            course.final?.status === "withdrawn"
              ? course.final.letterGrade === "MW"
                ? "MW"
                : "W"
              : course.final?.status === "incomplete"
                ? "IC"
                : outcome || course.final?.status === "banned"
                  ? (outcome?.letterGrade ?? scale.letter)
                  : undefined;
          const gradeBand = GRADE_SCALE.find((band) => band.letter === letter);
          const letterLabel = gradeBand
            ? isEnglish
              ? gradeBand.nameEn
              : gradeBand.nameAr
            : undefined;

          let letterColor = "bg-secondary text-foreground border-border";
          if (letter?.startsWith("A")) {
            letterColor =
              "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 font-black";
          } else if (letter?.startsWith("B")) {
            letterColor =
              "bg-teal-500/15 text-teal-600 dark:text-teal-400 border-teal-500/30 font-bold";
          } else if (letter?.startsWith("C")) {
            letterColor =
              "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30 font-bold";
          } else if (letter?.startsWith("D")) {
            letterColor =
              "bg-orange-500/15 text-orange-600 dark:text-orange-400 border-orange-500/30 font-bold";
          } else if (letter === "F" || letter === "FX") {
            letterColor =
              "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30 font-black";
          }

          return {
            course,
            outcome,
            isPass,
            statusText,
            statusBadgeClass,
            letter,
            letterLabel,
            letterColor,
          };
        });
        return (
          <Card
            key={section.key}
            role="region"
            aria-label={`${semesterName(section.semester)} ${section.academicYear}`}
            className="overflow-hidden bg-card/45 p-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3 @min-[640px]/results:gap-3 @min-[640px]/results:p-4">
              <div className="min-w-0 space-y-1">
                <h3 className="flex flex-wrap items-baseline gap-x-2 gap-y-1 font-bold">
                  {semesterName(section.semester)}
                  <bdi className="text-sm text-muted-foreground">
                    {section.academicYear}
                  </bdi>
                </h3>
              </div>
              {!preview && !statusData.provisional && (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <button
                    onClick={() => handlePrint(certificateData(section))}
                    className="flex min-h-10 cursor-pointer items-center gap-1.5 rounded-squircle border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-secondary"
                  >
                    <Printer className="h-4 w-4" />
                    <span>
                      {isEnglish ? "Print certificate" : "طباعة الشهادة"}
                    </span>
                  </button>
                  <button
                    onClick={() =>
                      void handleDownload(certificateData(section))
                    }
                    disabled={isDownloading}
                    className="flex min-h-10 cursor-pointer items-center gap-1.5 rounded-squircle bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/85 disabled:opacity-60"
                  >
                    <Download className="h-4 w-4" />
                    <span>
                      {isDownloading
                        ? isEnglish
                          ? "Preparing PDF..."
                          : "جارٍ تجهيز PDF..."
                        : isEnglish
                          ? "Download PDF"
                          : "تنزيل PDF"}
                    </span>
                  </button>
                </div>
              )}
            </div>
            {(showCumulative || showTotal) && (
              <dl className="grid gap-2 p-3 @min-[300px]/results:grid-cols-2 @min-[640px]/results:gap-3 @min-[640px]/results:p-4 @min-[880px]/results:grid-cols-3">
                {showCumulative && (
                  <>
                    <ResultMetric
                      label={isEnglish ? "Cumulative GPA" : "المعدل التراكمي"}
                      value={
                        officialGpa !== null
                          ? `${officialGpa.toFixed(2)} / 4.00`
                          : resultDash
                      }
                    />
                    <ResultMetric
                      label={
                        isEnglish ? "Completed Credits" : "الساعات المكتملة"
                      }
                      value={academic?.completedCreditHours ?? resultDash}
                    />
                    <ResultMetric
                      label={
                        isEnglish
                          ? "Academic warnings"
                          : "عدد الإنذارات الأكاديمية"
                      }
                      value={academic?.academicWarnings ?? resultDash}
                    />
                    {officialGpaScale && (
                      <ResultMetric
                        label={isEnglish ? "Overall grade" : "التقدير التراكمي"}
                        value={`${officialGpaScale.letter} · ${isEnglish ? officialGpaScale.nameEn : officialGpaScale.nameAr}`}
                      />
                    )}
                  </>
                )}
                {showTotal && (
                  <>
                    <ResultMetric
                      label={isEnglish ? "Passed Courses" : "المواد الناجح بها"}
                      value={`${section.stats.passed} / ${section.stats.finalized}`}
                    />
                  </>
                )}
              </dl>
            )}
            <div className={cn(
              "m-3 overflow-x-auto rounded-xl border border-border bg-card @min-[640px]/results:m-0 @min-[640px]/results:rounded-none @min-[640px]/results:border-0 print:m-0",
              showFinal && "@max-[440px]/results:mx-1",
            )}>
              <table className={cn(
                "w-full border-collapse text-start text-xs",
                showFinal && [
                  "@max-[440px]/results:table-fixed @max-[440px]/results:[overflow-wrap:anywhere]",
                  "@max-[440px]/results:[&_th]:px-0.5 @max-[440px]/results:[&_th]:text-[11px] @max-[440px]/results:[&_th_svg]:hidden",
                  "@max-[440px]/results:[&_td]:px-0.5 @max-[440px]/results:[&_td_.font-mono]:px-0.5 @max-[440px]/results:[&_td_.font-mono]:text-[11px]",
                  "@max-[440px]/results:[&_td_span.border]:max-w-full @max-[440px]/results:[&_td_span.border]:px-1 @max-[440px]/results:[&_td_span.border]:text-[11px]",
                ],
              )}>
                <thead>
                  <tr className="border-b border-border/80 bg-secondary/20 text-muted-foreground font-bold text-start">
                    <th
                      scope="col"
                      className="px-2.5 py-2 text-start @min-[640px]/results:p-4 print:p-4"
                    >
                      <span className="flex items-center gap-1.5">
                        <BookOpen
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-primary"
                        />
                        {isEnglish ? "Course" : "المقرر"}
                      </span>
                    </th>
                    {showCoursework && (
                      <th className="p-2 text-center @min-[640px]/results:p-4">
                        {isEnglish ? "Coursework" : "أعمال السنة"}
                      </th>
                    )}
                    {showMidterm && (
                      <th
                        scope="col"
                        className="px-2 py-2 text-center @min-[640px]/results:w-auto @min-[640px]/results:p-4 print:w-auto print:p-4"
                      >
                        <span className="flex items-center justify-center gap-1.5">
                          <FileSpreadsheet
                            aria-hidden="true"
                            className="hidden size-3.5 shrink-0 text-muted-foreground @min-[640px]/results:block print:block"
                          />
                          {isEnglish ? (
                            <span>
                              Midterm
                              <span className="hidden @min-[640px]/results:inline print:inline">
                                {" "}
                                Exam
                              </span>
                            </span>
                          ) : (
                            "الميدترم"
                          )}
                        </span>
                      </th>
                    )}

                    {showFinal && (
                      <th className="p-2 text-center @min-[640px]/results:p-4">
                        <span className="flex items-center justify-center gap-1.5">
                          <GraduationCap className="hidden size-3.5 text-muted-foreground @min-[640px]/results:block" />
                          {isEnglish ? "Final Exam" : "الامتحان النهائي"}
                        </span>
                      </th>
                    )}
                    <th
                      className={cn(
                        "p-2 text-end @min-[640px]/results:p-4",
                        midtermOnly &&
                          "hidden @min-[640px]/results:table-cell print:table-cell",
                      )}
                    >
                      <span className="flex items-center justify-end gap-1.5">
                        <Award className="w-3.5 h-3.5 text-primary" />
                        {isEnglish ? "Grade & Status" : "التقدير والحالة"}
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {rows.map((row) => {
                    const {
                      course,
                      outcome,
                      statusText,
                      statusBadgeClass,
                      letter,
                      letterLabel,
                      letterColor,
                    } = row;
                    return (
                      <tr
                        key={`${course.academicYear}:${course.semester}:${course.courseCode}`}
                        className="hover:bg-muted/40 transition-colors text-foreground"
                      >
                        <td className="px-2.5 py-2 text-start @min-[640px]/results:p-4 print:p-4">
                          <span className="block text-xs leading-snug font-bold text-foreground [overflow-wrap:anywhere] @min-[400px]/results:text-sm">
                            {course.courseName}
                          </span>
                          <div className="mt-1 flex flex-wrap items-center gap-2 @max-[440px]/results:gap-1">
                            <bdi className="max-w-full rounded border border-border/50 bg-muted/60 px-1.5 font-mono text-[11px] font-semibold text-muted-foreground [overflow-wrap:anywhere] @min-[640px]/results:py-0.5 print:py-0.5">
                              {course.courseCode}
                            </bdi>
                            {outcome &&
                              typeof course.creditHours === "number" && (
                                <span className="text-[10px] text-muted-foreground">
                                  {course.creditHours}{" "}
                                  {isEnglish ? "hrs" : "ساعات"}
                                </span>
                              )}
                          </div>
                        </td>
                        {showCoursework && (
                          <td className="p-2 text-center @min-[640px]/results:p-4">
                            {course.coursework?.status === "present"
                              ? formatRecordedMark(course.coursework)
                              : course.coursework
                                ? tControl(`states.${course.coursework.status}`)
                                : resultDash}
                          </td>
                        )}
                        {showMidterm && (
                          <td className="px-2 py-2 text-center @min-[640px]/results:p-4 print:p-4">
                            {course.midterm ? (
                              course.midterm.status === "present" ? (
                                <bdi
                                  dir="ltr"
                                  className="inline-block max-w-full rounded-squircle border border-primary/15 bg-primary/10 px-2 py-1 font-mono text-xs font-bold text-primary tabular-nums [overflow-wrap:anywhere] @min-[640px]/results:border-border/60 @min-[640px]/results:bg-muted/50 @min-[640px]/results:px-2.5 @min-[640px]/results:text-foreground"
                                >
                                  {formatRecordedMark(course.midterm)}
                                </bdi>
                              ) : (
                                <span className="inline-block max-w-full rounded-squircle border border-rose-500/20 bg-rose-500/10 px-2 py-0.5 text-xs font-bold text-rose-600 [overflow-wrap:anywhere] dark:text-rose-400 @min-[640px]/results:text-[10px]">
                                  {tControl(`states.${course.midterm.status}`)}
                                </span>
                              )
                            ) : (
                              <span className="text-muted-foreground font-mono">
                                —
                              </span>
                            )}
                          </td>
                        )}

                        {showFinal && (
                          <td className="p-2 text-center @min-[640px]/results:p-4">
                            {course.final ? (
                              course.final.status === "present" ? (
                                <span className="inline-flex items-center justify-center @min-[440px]/results:whitespace-nowrap font-mono font-bold text-xs text-foreground px-2.5 py-1 rounded-squircle bg-muted/50 border border-border/60">
                                  <bdi dir="ltr">{formatRecordedMark(course.final)}</bdi>
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-squircle text-[10px] font-bold bg-rose-500/10 text-rose-600 border border-rose-500/20">
                                  {tControl(`states.${course.final.status}`)}
                                </span>
                              )
                            ) : (
                              <span className="text-muted-foreground font-mono">
                                —
                              </span>
                            )}
                          </td>
                        )}
                        <td
                          className={cn(
                            "p-2 text-end @min-[640px]/results:p-4",
                            midtermOnly &&
                              "hidden @min-[640px]/results:table-cell print:table-cell",
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            {letter && (
                              <span
                                title={letterLabel}
                                className={`font-mono text-xs px-2.5 py-1 rounded-squircle border shadow-xs ${letterColor}`}
                              >
                                {letter}
                              </span>
                            )}
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-squircle text-xs font-bold border shadow-xs ${statusBadgeClass}`}
                            >
                              {statusText}
                            </span>
                          </div>
                          {outcome && (
                            <GradePoints
                              outcome={outcome}
                              isEnglish={isEnglish}
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function GradePoints({
  outcome,
  isEnglish,
}: {
  outcome: NonNullable<ReturnType<typeof officialCourseOutcome>>;
  isEnglish: boolean;
}) {
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      {isEnglish ? "Points" : "النقاط"}{" "}
      <bdi className="font-mono">
        {outcome.gradePoints ?? (outcome.passed ? "—" : 0)}
      </bdi>
    </p>
  );
}

function ResultMetric({
  label,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border border-border bg-card/60 p-3">
      <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-bold">
        <bdi>{value}</bdi>
      </dd>
    </div>
  );
}
