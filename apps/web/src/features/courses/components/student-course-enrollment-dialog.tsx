"use client";

import { useAuth } from "@/providers/auth-provider";
import { PERMISSIONS } from "@student-portal/shared";
import { AcademicYearSelect } from "@/components/ui/academic-year-select";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  BookOpen,
  ClipboardList,
  GraduationCap,
  Loader2,
  MoreVertical,
  Search,
  UserRound,
  UserSearch,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  COURSE_LEVEL_VALUES,
  CURRICULUM_DEPARTMENTS,
  curriculumDepartmentLabel,
  type CourseCurriculumDepartment,
  type CourseLevel,
} from "@student-portal/shared";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getApiErrorMessage } from "@/lib/api";
import {
  addSelectedStudentCourses,
  changeStudentEnrollment,
  decideEnrollmentWithdrawal,
  enrollmentKeys,
  getStudentEnrollment,
  searchEnrollmentCourses,
  searchEnrollmentStudents,
  type EnrollmentCourse,
  type EnrollmentStudent,
  type StudentEnrollmentDetail,
  type EnrollmentWithdrawalRequest,
} from "../student-enrollment-api";

type SelectedCourse = EnrollmentCourse & { _id: string };
type Confirmation = { expectedVersion: string } & (
  | { action: "add"; courses: SelectedCourse[] }
  | { action: "withdraw"; course: EnrollmentCourse }
  | {
      action: "decide";
      request: EnrollmentWithdrawalRequest;
      decision: "approve" | "reject";
      rejectionReason?: string;
    }
);
const maxSelectedCourses = 50;

function useSearch(value: string) {
  const [search, setSearch] = useState(value.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSearch(value.trim()), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return search;
}

export function StudentCourseEnrollmentDialog({
  locale,
  principalId,
  onClose,
}: {
  locale: string;
  principalId: string;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const canDecide = user?.role === "admin" || (user?.permissions?.includes(PERMISSIONS.CONTROL_ACCESS) && user?.permissions?.includes(PERMISSIONS.CONTROL_WITHDRAWALS_APPROVE));
  const ar = locale === "ar";
  const text = (arabic: string, english: string) => (ar ? arabic : english);
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const studentSearch = useSearch(search);
  const [student, setStudent] = useState<EnrollmentStudent | null>(null);
  const [academicYear, setAcademicYear] = useState("");
  const [semester, setSemester] = useState("first");
  const [courseSearch, setCourseSearch] = useState("");
  const courseTerm = useSearch(courseSearch);
  const [level, setLevel] = useState<CourseLevel | "all">("all");
  const [department, setDepartment] = useState<
    CourseCurriculumDepartment | "all"
  >("all");
  const [selected, setSelected] = useState<SelectedCourse[]>([]);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const resetSelection = () => {
    setSelected([]);
    setConfirmation(null);
    setError("");
  };
  const term = { academicYear, semester };
  const yearParts = /^(\d{4})-(\d{4})$/.exec(academicYear);
  const validTerm = Boolean(
    yearParts && Number(yearParts[2]) === Number(yearParts[1]) + 1,
  );
  const scope = [...enrollmentKeys.all, principalId];
  const detailKey = [...scope, student?.userId, academicYear, semester];
  const students = useQuery({
    queryKey: [...scope, "students", studentSearch],
    queryFn: ({ signal }) => searchEnrollmentStudents(studentSearch, signal),
    enabled: !student && studentSearch.length >= 2,
    staleTime: 15_000,
  });
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) =>
      getStudentEnrollment(student!.userId, term, signal),
    enabled: Boolean(student && validTerm),
    staleTime: 0,
  });
  const editable =
    detail.data?.status == null || detail.data?.status === "approved";
  const available = useQuery({
    queryKey: [
      ...scope,
      student?.userId,
      academicYear,
      semester,
      "available",
      courseTerm,
      level,
      department,
    ],
    queryFn: ({ signal }) =>
      searchEnrollmentCourses(
        student!.userId,
        term,
        courseTerm,
        {
          ...(level !== "all" ? { level } : {}),
          ...(department !== "all" ? { department } : {}),
        },
        signal,
      ),
    enabled: Boolean(student && validTerm && detail.isSuccess && editable),
    staleTime: 0,
  });
  const name = (item: EnrollmentStudent) =>
    ar ? item.fullNameAr || item.fullName : item.fullNameEn || item.fullName;
  const courseName = (course: EnrollmentCourse) =>
    ar
      ? course.nameAr || course.name || course.code
      : course.nameEn || course.name || course.code;
  const registered = new Set(
    detail.data?.courses.map((course) => course.code.toUpperCase()),
  );
  const selectedCourses = selected.filter(
    (course) => !registered.has(course.code.toUpperCase()),
  );
  const selectedHours = selectedCourses.reduce(
    (sum, course) => sum + (course.creditHours || 3),
    0,
  );
  const listed = (available.data?.items ?? []).filter(
    (course): course is SelectedCourse => Boolean(course._id),
  );
  const selectedIds = new Set(selectedCourses.map((course) => course._id));
  const listedIds = new Set(listed.map((course) => course._id));
  const shownSelected = listed.filter((course) =>
    selectedIds.has(course._id),
  ).length;
  const allShownSelected = listed.length > 0 && shownSelected === listed.length;
  const canSelectVisible =
    selectedCourses.length + listed.length - shownSelected <=
    maxSelectedCourses;
  const mutation = useMutation({
    mutationFn: async (change: Confirmation) => {
      if (!student) return;
      if (change.action === "add") {
        await addSelectedStudentCourses(
          student.userId,
          term,
          change.courses.map((course) => course._id),
          change.expectedVersion,
        );
      } else if (change.action === "decide") {
        await decideEnrollmentWithdrawal(
          student.userId,
          term,
          change.request,
          change.decision,
          change.expectedVersion,
          change.rejectionReason?.trim(),
        );
      } else if (change.course._id) {
        await changeStudentEnrollment(
          student.userId,
          "withdraw",
          term,
          change.course._id,
          change.expectedVersion,
        );
      }
    },
    onSuccess: async (_, change) => {
      toast.success(
        change.action === "withdraw"
          ? text(
              "تم سحب المادة من تسجيل الطالب",
              "Course withdrawn from the student registration",
            )
          : change.action === "decide"
            ? change.decision === "approve"
              ? text("تم اعتماد الانسحاب", "Withdrawal approved")
              : text("تم رفض طلب الانسحاب", "Withdrawal request rejected")
            : text(
                `تم تسجيل المقررات (${change.courses.length})`,
                `Courses enrolled (${change.courses.length})`,
              ),
      );
      if (change.action === "add") setSelected([]);
      setError("");
      await Promise.all([
        client.invalidateQueries({ queryKey: enrollmentKeys.all }),
        client.invalidateQueries({ queryKey: ["courses"] }),
        client.invalidateQueries({
          queryKey: ["admin-course-enrolled-students"],
        }),
        client.invalidateQueries({ queryKey: ["course-enrollments-count"] }),
        client.invalidateQueries({ queryKey: ["control"] }),
        client.invalidateQueries({ queryKey: ["registration"] }),
        client.invalidateQueries({ queryKey: ["grades"] }),
      ]);
    },
    onError: async (cause) => {
      const message = getApiErrorMessage(cause);
      setError(message);
      toast.error(message);
      await client.invalidateQueries({ queryKey: enrollmentKeys.all });
      const refreshed = client.getQueryData<StudentEnrollmentDetail>(detailKey);
      if (refreshed) {
        const enrolled = new Set(
          refreshed.courses.map((course) => course.code.toUpperCase()),
        );
        setSelected((current) =>
          current.filter((course) => !enrolled.has(course.code.toUpperCase())),
        );
      }
    },
  });
  const loading = (
    <p
      role="status"
      className="flex items-center gap-2 py-6 text-sm text-muted-foreground"
    >
      <Loader2 className="size-4 animate-spin" />
      {text("جارٍ التحميل…", "Loading…")}
    </p>
  );
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) onClose();
        }}
      >
        <DialogContent
          flush
          dir={ar ? "rtl" : "ltr"}
          className="flex max-h-[90dvh] w-[calc(100vw-2rem)] max-w-3xl flex-col overflow-hidden rounded-2xl"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-start">
              <UserSearch className="size-5 text-primary" />
              {text(
                "إدارة تسجيل مواد الطالب",
                "Manage student course enrollment",
              )}
            </DialogTitle>
            <DialogDescription className="text-start">
              {text(
                "ابحث عن الطالب لإدارة مواده في السنة والترم المحددين. السحب لا يحذف درجاته.",
                "Find a student to manage courses for a specific year and term. Withdrawal does not delete grades.",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="px-4 sm:px-6">
            {!student ? (
              <>
                <div className="relative">
                  <Search className="absolute start-3 top-3 size-4 text-muted-foreground" />
                  <Input
                    autoFocus
                    maxLength={100}
                    className="ps-9"
                    aria-label={text(
                      "بحث الطالب بالكود أو الاسم",
                      "Search student code or name",
                    )}
                    placeholder={text(
                      "كود الطالب أو اسمه…",
                      "Student code or name…",
                    )}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                {studentSearch.length < 2 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    {text(
                      "اكتب حرفين على الأقل للبحث.",
                      "Enter at least two characters to search.",
                    )}
                  </p>
                ) : students.isFetching ? (
                  loading
                ) : students.isError ? (
                  <p role="alert">{getApiErrorMessage(students.error)}</p>
                ) : (
                  <>
                    <div className="space-y-2">
                      {students.data?.items.map((item) => (
                        <Button
                          key={item.userId}
                          variant="outline"
                          className="h-auto w-full justify-start gap-3 rounded-xl p-3 text-start"
                          onClick={() => {
                            setStudent(item);
                            setAcademicYear(item.academicYear);
                            setSemester(
                              ["first", "second", "summer"].includes(
                                item.semester,
                              )
                                ? item.semester
                                : "first",
                            );
                          }}
                        >
                          <UserRound className="size-5 shrink-0 text-primary" />
                          <span className="min-w-0 flex-1 whitespace-normal">
                            <span className="block font-semibold">
                              {name(item)}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              <bdi>{item.studentCode}</bdi> ·{" "}
                              {text("المستوى", "Level")} {item.level}
                            </span>
                          </span>
                        </Button>
                      ))}
                    </div>
                    {!students.data?.items.length && (
                      <p className="py-6 text-center text-sm">
                        {text(
                          "لا يوجد طالب مطابق للبحث.",
                          "No matching student found.",
                        )}
                      </p>
                    )}
                    {students.data?.hasMore && (
                      <p className="text-xs text-muted-foreground">
                        {text(
                          "توجد نتائج أخرى؛ اكتب كودًا أو اسمًا أكثر تحديدًا.",
                          "More results exist; refine the code or name.",
                        )}
                      </p>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <div className="flex items-start justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3">
                  <div>
                    <p className="flex items-center gap-2 font-bold">
                      <GraduationCap className="size-5 text-primary" />
                      {name(student)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      <bdi>{student.studentCode}</bdi> ·{" "}
                      {text("المستوى", "Level")} {student.level} ·{" "}
                      {student.department}
                    </p>
                  </div>
                  <Button
                    disabled={mutation.isPending}
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setStudent(null);
                      setCourseSearch("");
                      setLevel("all");
                      setDepartment("all");
                      resetSelection();
                    }}
                  >
                    {text("تغيير الطالب", "Change student")}
                  </Button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <AcademicYearSelect
                    value={academicYear}
                    disabled={mutation.isPending}
                    defaultToCurrent
                    onChange={(year) => {
                      setAcademicYear(year);
                      resetSelection();
                    }}
                  />
                  <div className="space-y-1 text-xs">
                    <span>{text("الترم", "Semester")}</span>
                    <Select
                      value={semester}
                      disabled={mutation.isPending}
                      onValueChange={(value) => {
                        setSemester(value);
                        resetSelection();
                      }}
                    >
                      <SelectTrigger aria-label={text("الترم", "Semester")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent dir={ar ? "rtl" : "ltr"}>
                        {["first", "second", "summer"].map((value, index) => (
                          <SelectItem key={value} value={value}>
                            {
                              [
                                text("الأول", "First"),
                                text("الثاني", "Second"),
                                text("الصيفي", "Summer"),
                              ][index]
                            }
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {!validTerm ? (
                  <p role="alert" className="text-sm text-destructive">
                    {text(
                      "أدخل سنة دراسية صحيحة، مثل 2026-2027.",
                      "Enter a valid academic year, such as 2026-2027.",
                    )}
                  </p>
                ) : detail.isPending || detail.isFetching ? (
                  loading
                ) : detail.isError ? (
                  <p role="alert">{getApiErrorMessage(detail.error)}</p>
                ) : (
                  detail.data && (
                    <>
                      {!editable && (
                        <p
                          role="alert"
                          className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
                        >
                          {text(
                            "التسجيل الحالي قيد المراجعة أو مرفوض. أنهِ مراجعته من صفحة التسجيل قبل التعديل هنا.",
                            "This registration is pending or rejected. Resolve it on the Registration page before editing here.",
                          )}
                        </p>
                      )}
                      {!!detail.data.withdrawalRequests?.length && (
                        <section
                          className="space-y-2"
                          aria-label={text(
                            "طلبات الانسحاب",
                            "Withdrawal requests",
                          )}
                        >
                          <h3 className="text-sm font-bold">
                            {text("طلبات الانسحاب", "Withdrawal requests")}
                          </h3>
                          {detail.data.withdrawalRequests.map((request) => (
                            <div
                              key={request.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm"
                            >
                              <div>
                                {request.courseName} ·{" "}
                                <bdi>{request.courseCode}</bdi> ·{" "}
                                {request.creditHours}{" "}
                                {text("ساعة معتمدة", "credit hours")}
                                <p className="text-xs text-muted-foreground">
                                  {request.kind === "military"
                                    ? text("انسحاب لأداء الخدمة العسكرية (MW)", "Military withdrawal (MW)")
                                    : text("انسحاب (W)", "Withdrawal (W)")}
                                  {" · "}
                                  {request.state === "approved"
                                    ? text("معتمد", "Approved")
                                    : text("بانتظار الاعتماد", "Awaiting approval")}
                                </p>
                                {request.reason && (
                                  <p className="text-xs">{request.reason}</p>
                                )}
                              </div>
                              {canDecide && request.state === "pending" && (
                                <div className="flex gap-2">
                                  <Button
                                    size="sm"
                                    disabled={!editable || mutation.isPending}
                                    onClick={() =>
                                      setConfirmation({
                                        action: "decide",
                                        request,
                                        decision: "approve",
                                        expectedVersion: detail.data!.version,
                                      })
                                    }
                                  >
                                    {text("اعتماد", "Approve")}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={!editable || mutation.isPending}
                                    onClick={() =>
                                      setConfirmation({
                                        action: "decide",
                                        request,
                                        decision: "reject",
                                        expectedVersion: detail.data!.version,
                                      })
                                    }
                                  >
                                    {text("رفض", "Reject")}
                                  </Button>
                                </div>
                              )}
                            </div>
                          ))}
                        </section>
                      )}
                      <section
                        aria-label={text(
                          "المواد المسجلة",
                          "Registered courses",
                        )}
                        className="space-y-2"
                      >
                        <div className="flex flex-wrap justify-between gap-2">
                          <h3 className="flex items-center gap-2 text-sm font-bold">
                            <BookOpen className="size-4 text-primary" />
                            {text("المواد المسجلة", "Registered courses")} (
                            {detail.data.courses.length})
                          </h3>
                          <span className="text-xs text-muted-foreground">
                            {detail.data.totalCreditHours}{" "}
                            {text("ساعة معتمدة", "credit hours")}
                          </span>
                        </div>
                        {!detail.data.courses.length && (
                          <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">
                            {text(
                              "لا توجد مواد مسجلة في هذا الترم.",
                              "No courses registered for this term.",
                            )}
                          </p>
                        )}
                        <div className="grid gap-2 sm:grid-cols-2">
                          {detail.data.courses.map((course) => (
                            <div
                              key={course.code}
                              className="flex min-w-0 items-center justify-between gap-2 rounded-xl border p-3"
                            >
                              <div className="min-w-0">
                                <p className="break-words text-sm font-medium">
                                  {courseName(course)}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  <bdi>{course.code}</bdi> ·{" "}
                                  {course.creditHours ?? "—"}{" "}
                                  {text("ساعة", "credits")}
                                </p>
                              </div>
                              <Menu.Root dir={ar ? "rtl" : "ltr"}>
                                <Menu.Trigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    disabled={
                                      mutation.isPending ||
                                      !editable ||
                                      !course._id
                                    }
                                    aria-label={
                                      text(
                                        "إجراءات المادة ",
                                        "Course actions ",
                                      ) + course.code
                                    }
                                  >
                                    <MoreVertical className="size-4" />
                                  </Button>
                                </Menu.Trigger>
                                <Menu.Portal>
                                  <Menu.Content asChild>
                                    <div
                                      dir={ar ? "rtl" : "ltr"}
                                      className="z-[100] min-w-36 rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
                                    >
                                      <Menu.Item
                                        className="cursor-pointer rounded-lg p-2 text-sm text-destructive outline-none focus:bg-destructive/10"
                                        onSelect={() =>
                                          setConfirmation({
                                            action: "withdraw",
                                            course,
                                            expectedVersion:
                                              detail.data!.version,
                                          })
                                        }
                                      >
                                        {text("سحب المادة", "Withdraw course")}
                                      </Menu.Item>
                                    </div>
                                  </Menu.Content>
                                </Menu.Portal>
                              </Menu.Root>
                            </div>
                          ))}
                        </div>
                      </section>
                      {editable && (
                        <section
                          className="space-y-3 border-t pt-4"
                          aria-label={text(
                            "المقررات المتاحة للتسجيل",
                            "Courses available for enrollment",
                          )}
                        >
                          <h3 className="flex items-center gap-2 text-sm font-bold">
                            <ClipboardList
                              aria-hidden="true"
                              className="size-4 text-primary"
                            />
                            {text(
                              "المقررات المتاحة للتسجيل",
                              "Courses available for enrollment",
                            )}
                          </h3>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Select
                              value={level}
                              onValueChange={(value) =>
                                setLevel(value as typeof level)
                              }
                              disabled={mutation.isPending}
                            >
                              <SelectTrigger
                                aria-label={text(
                                  "مستوى المقرر",
                                  "Course level",
                                )}
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent dir={ar ? "rtl" : "ltr"}>
                                <SelectItem value="all">
                                  {text("كل المستويات", "All levels")}
                                </SelectItem>
                                {COURSE_LEVEL_VALUES.map((value) => (
                                  <SelectItem key={value} value={value}>
                                    {text("المستوى", "Level")} {value}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Select
                              value={department}
                              onValueChange={(value) =>
                                setDepartment(value as typeof department)
                              }
                              disabled={mutation.isPending}
                            >
                              <SelectTrigger
                                aria-label={text(
                                  "قسم المقرر",
                                  "Course department",
                                )}
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent dir={ar ? "rtl" : "ltr"}>
                                <SelectItem value="all">
                                  {text("كل الأقسام", "All departments")}
                                </SelectItem>
                                {CURRICULUM_DEPARTMENTS.map((value) => (
                                  <SelectItem key={value} value={value}>
                                    {curriculumDepartmentLabel(value, locale)}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="relative">
                            <Search
                              aria-hidden="true"
                              className="pointer-events-none absolute start-3 top-3 size-4 text-muted-foreground"
                            />
                            <Input
                              className="ps-9"
                              disabled={mutation.isPending}
                              value={courseSearch}
                              maxLength={100}
                              onChange={(event) =>
                                setCourseSearch(event.target.value)
                              }
                              aria-label={text(
                                "بحث المادة بالكود أو الاسم",
                                "Search course code or name",
                              )}
                              placeholder={text(
                                "ابحث بكود المادة أو اسمها…",
                                "Search course code or name…",
                              )}
                            />
                          </div>
                          {available.isFetching ? (
                            loading
                          ) : available.isError ? (
                            <p role="alert">
                              {getApiErrorMessage(available.error)}
                            </p>
                          ) : (
                            <div className="space-y-2">
                              {listed.length > 0 && (
                                <label className="flex items-center gap-2 text-sm">
                                  <Checkbox
                                    checked={
                                      allShownSelected
                                        ? true
                                        : shownSelected > 0
                                          ? "indeterminate"
                                          : false
                                    }
                                    disabled={
                                      mutation.isPending ||
                                      (!allShownSelected && !canSelectVisible)
                                    }
                                    onCheckedChange={() =>
                                      setSelected(
                                        allShownSelected
                                          ? selectedCourses.filter(
                                              (course) =>
                                                !listedIds.has(course._id),
                                            )
                                          : [
                                              ...selectedCourses,
                                              ...listed.filter(
                                                (course) =>
                                                  !selectedIds.has(course._id),
                                              ),
                                            ],
                                      )
                                    }
                                  />
                                  {text(
                                    "تحديد المقررات الظاهرة",
                                    "Select visible courses",
                                  )}
                                </label>
                              )}
                              {!canSelectVisible && (
                                <p className="text-xs text-muted-foreground">
                                  {text(
                                    "يمكن تحديد ٥٠ مقررًا في الدفعة الواحدة.",
                                    "Select up to 50 courses per batch.",
                                  )}
                                </p>
                              )}
                              <ul className="grid gap-2 sm:grid-cols-2">
                                {listed.map((course) => {
                                  const checked = selectedIds.has(course._id);
                                  return (
                                    <li key={course._id}>
                                      <label
                                        className={`flex h-full cursor-pointer items-start gap-3 rounded-xl border p-3 ${checked ? "border-primary/45 bg-primary/10" : "hover:bg-accent/30"}`}
                                      >
                                        <Checkbox
                                          className="mt-1"
                                          checked={checked}
                                          aria-label={`${text("تحديد المقرر", "Select course")} ${course.code}`}
                                          disabled={
                                            mutation.isPending ||
                                            (!checked &&
                                              selectedCourses.length >=
                                                maxSelectedCourses)
                                          }
                                          onCheckedChange={() =>
                                            setSelected(
                                              checked
                                                ? selectedCourses.filter(
                                                    (item) =>
                                                      course._id !== item._id,
                                                  )
                                                : [...selectedCourses, course],
                                            )
                                          }
                                        />
                                        <span className="min-w-0">
                                          <span className="block break-words text-sm font-medium">
                                            {courseName(course)}
                                          </span>
                                          <span className="block text-xs text-muted-foreground">
                                            <bdi>{course.code}</bdi> ·{" "}
                                            {text("المستوى", "Level")}{" "}
                                            {course.level} ·{" "}
                                            {course.creditHours || 3}{" "}
                                            {text("ساعة", "credits")}
                                            {course.department && (
                                              <>
                                                {" "}
                                                ·{" "}
                                                {curriculumDepartmentLabel(
                                                  course.department,
                                                  locale,
                                                )}
                                              </>
                                            )}
                                          </span>
                                        </span>
                                      </label>
                                    </li>
                                  );
                                })}
                              </ul>
                              {!listed.length && (
                                <p className="py-4 text-center text-sm text-muted-foreground">
                                  {text(
                                    "لا توجد مقررات متاحة تطابق الفلاتر.",
                                    "No available courses match these filters.",
                                  )}
                                </p>
                              )}
                              {available.data?.hasMore && (
                                <p className="text-xs text-muted-foreground">
                                  {text(
                                    "حدد البحث لعرض مواد أخرى.",
                                    "Refine your search to see other courses.",
                                  )}
                                </p>
                              )}
                            </div>
                          )}
                        </section>
                      )}
                    </>
                  )
                )}
                {error && (
                  <p
                    role="alert"
                    className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
                  >
                    {error}
                  </p>
                )}
              </>
            )}
          </DialogBody>
          <DialogFooter className="px-4 sm:flex-wrap sm:px-6">
            {student &&
              editable &&
              detail.data &&
              selectedCourses.length > 0 && (
                <>
                  <div
                    role="status"
                    className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground sm:me-auto"
                  >
                    <span>
                      {text(
                        `المقررات المحددة (${selectedCourses.length})`,
                        `Selected courses (${selectedCourses.length})`,
                      )}{" "}
                      · {selectedHours} {text("ساعة", "credits")}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={mutation.isPending}
                      onClick={resetSelection}
                    >
                      {text("إلغاء التحديد", "Clear selection")}
                    </Button>
                  </div>
                  <Button
                    disabled={mutation.isPending || detail.isFetching}
                    onClick={() =>
                      setConfirmation({
                        action: "add",
                        courses: selectedCourses,
                        expectedVersion: detail.data!.version,
                      })
                    }
                  >
                    <ClipboardList aria-hidden="true" />
                    {text("تسجيل المقررات المحددة", "Enroll selected courses")}
                  </Button>
                </>
              )}
            <Button
              variant="outline"
              disabled={mutation.isPending}
              onClick={onClose}
            >
              <X className="size-4" />
              {text("إغلاق", "Close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        dir={ar ? "rtl" : "ltr"}
        open={Boolean(confirmation)}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
        title={
          confirmation?.action === "withdraw"
            ? text("سحب المادة من الطالب؟", "Withdraw this course?")
            : confirmation?.action === "decide"
              ? confirmation.decision === "approve"
                ? text("اعتماد انسحاب الطالب؟", "Approve this withdrawal?")
                : text("رفض طلب الانسحاب؟", "Reject this withdrawal request?")
              : text(
                  `تأكيد تسجيل المقررات (${confirmation?.courses.length ?? 0})`,
                  `Confirm enrollment (${confirmation?.courses.length ?? 0} courses)`,
                )
        }
        description={
          <>
            {student && name(student)} · <bdi>{student?.studentCode}</bdi>
            <br />
            {confirmation?.action === "withdraw" && (
              <>
                {courseName(confirmation.course)} ·{" "}
                <bdi>{confirmation.course.code}</bdi>
                <br />
              </>
            )}
            {confirmation?.action === "add" && (
              <>
                <span
                  role="list"
                  className="my-2 block max-h-48 overflow-y-auto"
                >
                  {confirmation.courses.map((course) => (
                    <span role="listitem" className="block" key={course._id}>
                      {courseName(course)} · <bdi>{course.code}</bdi>
                    </span>
                  ))}
                </span>
                {text("إجمالي الساعات المضافة", "Total credits to add")} ·{" "}
                {confirmation.courses.reduce(
                  (sum, course) => sum + (course.creditHours || 3),
                  0,
                )}
                <br />
              </>
            )}
            {confirmation?.action === "decide" && (
              <>
                {confirmation.request.courseName} ·{" "}
                <bdi>{confirmation.request.courseCode}</bdi> ·{" "}
                {confirmation.request.creditHours}{" "}
                {text("ساعة معتمدة", "credit hours")}
                <br />
                {confirmation.decision === "reject" && (
                  <input
                    className="my-2 block w-full rounded-lg border bg-background p-2"
                    maxLength={500}
                    aria-label={text("سبب الرفض", "Reason for rejection")}
                    placeholder={text("سبب الرفض", "Reason for rejection")}
                    value={confirmation.rejectionReason ?? ""}
                    onChange={(event) =>
                      setConfirmation({ ...confirmation, rejectionReason: event.target.value })
                    }
                  />
                )}
                {confirmation.decision === "approve" &&
                  confirmation.request.marks.map((mark) => (
                    <span className="block" key={mark.component}>
                      {mark.component === "coursework"
                        ? text("أعمال السنة", "Coursework")
                        : mark.component === "midterm"
                          ? text("الميدتيرم", "Midterm")
                          : text("النهائي", "Final")}
                      {" · "}
                      {mark.status === "present" ? mark.score : "—"}
                    </span>
                  ))}
              </>
            )}
            <bdi>{academicYear}</bdi> ·{" "}
            {text("الترم المحدد أعلاه", "The semester selected above")}
            <br />
            {confirmation?.action === "withdraw"
              ? text(
                  "سيُلغى التسجيل في هذه المادة فقط. درجات الطالب ستظل محفوظة.",
                  "Only this course registration is removed. Student grades are preserved.",
                )
              : confirmation?.action === "decide"
                ? confirmation.decision === "approve"
                  ? text(
                      "سيُسحب تسجيل المادة وساعاتها ودرجاتها المرصودة.",
                      "The registration, credit hours, and recorded marks will be removed.",
                    )
                  : text(
                      "ستعود المادة لمسار نشر النتيجة المعتاد.",
                      "The course will return to the normal result publication flow.",
                    )
                : text(
                    "تُطبق قواعد التسجيل الحالية للقسم والترم والمتطلبات وحدود الساعات.",
                    "Existing department, term, prerequisite and credit-limit rules apply.",
                  )}
          </>
        }
        destructive={
          confirmation?.action === "withdraw" ||
          (confirmation?.action === "decide" &&
            confirmation.decision === "approve")
        }
        confirmLabel={text("تأكيد", "Confirm")}
        cancelLabel={text("إلغاء", "Cancel")}
        disabled={mutation.isPending || !detail.data || (confirmation?.action === "decide" && confirmation.decision === "reject" && !confirmation.rejectionReason?.trim())}
        onConfirm={() => {
          if (!confirmation || !detail.data || mutation.isPending) return;
          mutation.mutate(confirmation);
          setConfirmation(null);
        }}
      />
    </>
  );
}
