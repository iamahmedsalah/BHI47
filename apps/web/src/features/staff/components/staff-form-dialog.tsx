"use client";

import { RetryState } from "@/components/ui/retry-state";
import { AcademicYearSelect } from "@/components/ui/academic-year-select";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Checkbox } from "@/components/ui/checkbox";
import {
  getStaffCourseChoices,
  getStaffFormCourses,
  getStaffGradeEntryCourseIds,
} from "../api";
import { StaffPermissionFields } from "./staff-permission-fields";
import { zodResolver } from "@hookform/resolvers/zod";
import { useWatch, useForm } from "react-hook-form";
import {
  Loader2,
  Lock,
  Sparkles,
  Unlock,
  User,
  Mail,
  Shield,
  Phone,
  KeyRound,
  AtSign,
  GraduationCap,
  ListChecks,
  ListX,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  CONTROL_COURSE_ENTRY_PERMISSIONS,
  STAFF_TYPE_VALUES,
  PERMISSIONS,
  STAFF_TYPE_DEFAULT_PERMISSIONS,
  DOCTOR_PREFIX_VALUES,
  inferDoctorPrefix,
  SEMESTER_VALUES,
  type Semester,
  isSupportingAcademicStaff,
  stripStaffTitlePrefix,
  type StaffType,
  type DoctorPrefix,
  type Permission,
} from "@student-portal/shared";
import { useAuth } from "@/providers/auth-provider";
import { getApiErrorDetails } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createStaffFormSchema, type StaffFormValues } from "../schema";
import { staffFormError } from "../form-errors";
import type { StaffMember } from "../types";

interface Props {
  open: boolean;
  staff: StaffMember | null;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: StaffFormValues) => Promise<void>;
}

export function StaffFormDialog(props: Props) {
  return <StaffFormDialogState key={`${props.open}:${props.staff?._id ?? "new"}`} {...props} />;
}

function StaffFormDialogState({
  open,
  staff,
  pending,
  onOpenChange,
  onSubmit,
}: Props) {
  const t = useTranslations("staff");
  const locale = useLocale();
  const isAr = locale === "ar";
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [courseSearch, setCourseSearch] = useState("");
  const [courseLevel, setCourseLevel] = useState("all");
  const [courseSemester, setCourseSemester] = useState("all");
  const [controlYear, setControlYear] = useState("");
  const [showTermAssignments, setShowTermAssignments] = useState(false);
  const canManageStaff =
    isAdmin ||
    (user?.role === "staff" &&
      user.permissions?.includes(PERMISSIONS.STAFF_CREATE_ACADEMIC) === true);
  const allowedStaffTypes = useMemo<StaffType[]>(
    () =>
      isAdmin
        ? (STAFF_TYPE_VALUES as unknown as StaffType[])
        : ["doctor", "teaching_assistant", "assistant_lecturer"],
    [isAdmin],
  );

  const schema = useMemo(
    () => createStaffFormSchema((key) => t(`validation.${key}`)),
    [t],
  );
  const form = useForm<StaffFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      nameAr: "",
      email: "",
      username: "",
      phone: "",
      password: "",
      role: "staff",
      staffType: "doctor",
      titlePrefix: "dr",
      isCreate: true,
    },
  });
  const watchedForm = useWatch({ control: form.control });

  const explicitTitle = useRef(false);
  const selectedRole = (watchedForm.role ?? '');
  const selectedType = (watchedForm.staffType ?? '');
  const selectedCourses = watchedForm.courseIds ?? [];
  const selectedScopes = useWatch({ control: form.control, name: "controlCourseScopes" }) ?? [];
  const selectedGradeEntryCourses = watchedForm.gradeEntryCourseIds ?? [];
  const teaching =
    selectedRole === "staff" &&
    (isAdmin || selectedType !== "doctor") &&
    ["doctor", "teaching_assistant", "assistant_lecturer"].includes(
      selectedType,
    );
  const managingControlScope = isAdmin && selectedRole === "staff" &&
    (!teaching || showTermAssignments);
  const isSupportingAcademic =
    selectedRole === "staff" && isSupportingAcademicStaff(selectedType);
  const courseChoices = useQuery({
    queryKey: ["staff-course-choices"],
    queryFn: getStaffCourseChoices,
    enabled: open && canManageStaff && selectedRole === "staff",
  });
  const assignments = useQuery({
    queryKey: ["staff-form-courses", staff?._id],
    queryFn: () => getStaffFormCourses(staff!._id),
    enabled: open && canManageStaff && Boolean(staff && staff.role === "staff"),
    staleTime: 0,
  });
  const gradeEntryAssignments = useQuery({
    queryKey: ["staff-grade-entry-courses", staff?._id],
    queryFn: () => getStaffGradeEntryCourseIds(staff!._id),
    enabled:
      open &&
      isAdmin &&
      Boolean(
        staff &&
          staff.role === "staff" &&
          isSupportingAcademicStaff(staff.staffType),
      ),
    staleTime: 0,
  });
  const visibleCourses = (courseChoices.data ?? []).filter((course) =>
    (!managingControlScope || course.isActive !== false) &&
    (course.curricula?.length ? course.curricula : [{
      academicLevel: course.academicLevel ?? course.level,
      semester: course.semester,
    }]).some((placement) =>
      (courseLevel === "all" || placement.academicLevel === courseLevel) &&
      (courseSemester === "all" || placement.semester === courseSemester),
    ) &&
    [course.code, course.name, course.nameAr, course.nameEn].some((value) =>
      value?.toLocaleLowerCase().includes(courseSearch.trim().toLocaleLowerCase()),
    ),
  );

  const assignedInYear = new Set(
    selectedScopes.filter((scope) => scope.academicYear === controlYear)
      .map((scope) => `${scope.courseId}:${scope.semester}`),
  );
  const controlChoices = managingControlScope ? visibleCourses.map((course) => {
    const placements = course.curricula?.length ? course.curricula : [{
      academicLevel: course.academicLevel ?? course.level,
      semester: course.semester,
    }];
    const semesters = SEMESTER_VALUES.filter((semester) =>
      (courseSemester === "all" || courseSemester === semester) &&
      placements.some((placement) => placement.semester === semester &&
        (courseLevel === "all" || placement.academicLevel === courseLevel)),
    );
    return { course, semesters };
  }) : [];
  const unassignedVisibleScopes = controlChoices.flatMap(({ course, semesters }) =>
    semesters.filter((semester) => !assignedInYear.has(`${course._id}:${semester}`))
      .map((semester) => ({ courseId: course._id, academicYear: controlYear, semester })),
  );
  const semesterLabel = (semester: Semester) => ({
    first: isAr ? "الترم الأول" : "First semester",
    second: isAr ? "الترم الثاني" : "Second semester",
    summer: isAr ? "الترم الصيفي" : "Summer semester",
  })[semester];

  useEffect(() => {
    if (!open) return;
    const initialStaffType =
      (staff?.staffType as StaffType) ?? allowedStaffTypes[0] ?? "doctor";
    const initialTitlePrefix =
      (staff?.titlePrefix as DoctorPrefix) ||
      inferDoctorPrefix(staff?.nameAr) ||
      inferDoctorPrefix(staff?.name) ||
      (initialStaffType === "doctor" ? "dr" : undefined);

    explicitTitle.current = Boolean(staff?.titlePrefix);
    form.reset({
      name: staff?.name ?? "",
      nameAr: staff?.nameAr ?? "",
      email: staff?.email ?? "",
      username: staff?.username ?? "",
      phone: staff?.phone ?? "",
      password: "",
      role: staff?.role ?? "staff",
      staffType: initialStaffType,
      titlePrefix: initialTitlePrefix,
      isCreate: !staff,
      courseIds: staff ? undefined : [],
      gradeEntryCourseIds: staff ? undefined : [],
      controlCourseScopes: staff?.controlCourseScopes ?? [],
      permissions: staff
        ? staff.permissions.filter((permission) => permission !== PERMISSIONS.CONTROL_COURSEWORK_RULES)
        : [...STAFF_TYPE_DEFAULT_PERMISSIONS[initialStaffType]],
    });
  }, [form, open, staff, allowedStaffTypes]);

  useEffect(() => {
    if (
      open &&
      staff &&
      assignments.data &&
      !form.getFieldState("courseIds").isDirty
    )
      form.setValue(
        "courseIds",
        assignments.data.map((course) => course._id),
      );
  }, [open, staff, assignments.data, form]);

  useEffect(() => {
    if (
      open &&
      staff &&
      gradeEntryAssignments.data &&
      !form.getFieldState("gradeEntryCourseIds").isDirty
    ) {
      form.setValue("gradeEntryCourseIds", gradeEntryAssignments.data);
    }
  }, [open, staff, gradeEntryAssignments.data, form]);

  const save = async (values: StaffFormValues) => {
    form.clearErrors("root");
    try {
      await onSubmit({
        ...values,
        permissions: !staff || form.getFieldState("permissions").isDirty
          ? values.permissions
          : undefined,
        titlePrefix:
          values.staffType === "doctor"
            ? values.titlePrefix || "dr"
            : values.staffType === "dean"
              ? values.titlePrefix || undefined
              : undefined,
        courseIds: teaching ? values.courseIds : [],
        ...(isAdmin && isSupportingAcademicStaff(values.staffType) &&
          (!staff || form.getFieldState("gradeEntryCourseIds").isDirty)
          ? {
              gradeEntryCourseIds: values.gradeEntryCourseIds ?? [],
            }
          : { gradeEntryCourseIds: undefined }),
        controlCourseScopes: isAdmin && values.role === "staff"
          && (!staff || form.getFieldState("controlCourseScopes").isDirty)
          ? values.controlCourseScopes ?? [] : undefined,
      });
    } catch (error) {
      const failure = staffFormError(getApiErrorDetails(error));
      let first = true;
      for (const [field, key] of Object.entries(failure.fields)) {
        form.setError(
          field as keyof StaffFormValues,
          { type: "server", message: t(`validation.${key}`) },
          { shouldFocus: first },
        );
        first = false;
      }
      const message = t(`validation.${failure.message}`);
      form.setError("root.server", { type: "server", message });
      toast.error(message, { id: "staff-profile-save" });
    }
  };

  const generateRandomPassword = () => {
    const chars =
      "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$";
    let pwd = "BHI@";
    for (let i = 0; i < 6; i++) {
      pwd += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    pwd += "2026";
    form.setValue("password", pwd, { shouldValidate: true });
    toast.info(t("toasts.passwordGenerated"));
  };

  const handleEmailBlur = (emailVal: string) => {
    if (staff) return;
    const currentUsername = form.getValues("username");
    if (!currentUsername && emailVal.includes("@")) {
      const suggested = emailVal
        .split("@")[0]
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, "");
      if (suggested.length >= 3) {
        form.setValue("username", suggested, { shouldValidate: true });
      }
    }
  };

  const handleNameBlur = (fieldName: "name" | "nameAr", rawValue: string) => {
    if (!rawValue) return;
    const detectedPrefix = inferDoctorPrefix(rawValue);
    if (
      detectedPrefix &&
      !explicitTitle.current &&
      (form.getValues("staffType") === "doctor" ||
        form.getValues("staffType") === "dean")
    ) {
      form.setValue("titlePrefix", detectedPrefix, {
        shouldValidate: true,
        shouldDirty: true,
      });
    }
    const cleaned = stripStaffTitlePrefix(rawValue);
    if (cleaned !== rawValue) {
      form.setValue(fieldName, cleaned, {
        shouldValidate: true,
        shouldDirty: true,
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dir={isAr ? "rtl" : "ltr"}
        flush
        className="max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-bold text-foreground">
            <User className="h-5 w-5 text-primary" />
            <span>{staff ? t("editTitle") : t("createTitle")}</span>
          </DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form
            noValidate
            onSubmit={form.handleSubmit(save)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <DialogBody>
              {form.formState.errors.root?.server?.message && (
                <div
                  role="alert"
                  className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger"
                >
                  {form.formState.errors.root.server.message}
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                {/* Arabic Name */}
                <FormField
                  control={form.control}
                  name="nameAr"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                        <User className="h-3.5 w-3.5 text-primary" />
                        {t("fields.nameAr")}
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t("placeholders.nameAr")}
                          className="rounded-squircle border-white/15 bg-background/60 text-sm"
                          dir="rtl"
                          {...field}
                          onBlur={(e) => {
                            field.onBlur();
                            handleNameBlur("nameAr", e.target.value);
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Full Name */}
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                        <User className="h-3.5 w-3.5 text-primary" />
                        {t("fields.name")}
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t("placeholders.name")}
                          className="rounded-squircle border-white/15 bg-background/60 text-sm"
                          {...field}
                          onBlur={(e) => {
                            field.onBlur();
                            handleNameBlur("name", e.target.value);
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Account Role (Only selectable by Admin during creation) */}
                {isAdmin && !staff && (
                  <FormField
                    control={form.control}
                    name="role"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                          <Shield className="h-3.5 w-3.5 text-primary" />
                          {isAr ? "نوع الحساب" : "Account Role"}
                        </FormLabel>
                        <Select
                          value={field.value}
                          onValueChange={field.onChange}
                        >
                          <FormControl>
                            <SelectTrigger className="rounded-squircle border-white/15 bg-background/60 text-sm">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent dir={isAr ? "rtl" : "ltr"}>
                            <SelectItem value="staff">
                              {isAr
                                ? "حساب كادر (أكاديمي / إداري)"
                                : "Staff Account"}
                            </SelectItem>
                            <SelectItem value="admin">
                              {isAr
                                ? "مدير نظام (Administrator)"
                                : "System Administrator"}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {/* Staff Type (Only when role is staff) */}
                {selectedRole !== "admin" && (
                  <FormField
                    control={form.control}
                    name="staffType"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                          <Shield className="h-3.5 w-3.5 text-primary" />
                          {t("fields.staffType")}
                        </FormLabel>
                        <Select
                          value={field.value}
                          onValueChange={(value) => {
                            field.onChange(value);
                            if (
                              value === "doctor" &&
                              !form.getValues("titlePrefix")
                            ) {
                              form.setValue("titlePrefix", "dr");
                            } else if (value === "dean" && !explicitTitle.current) {
                              form.setValue("titlePrefix", "prof");
                            }
                            if (!isSupportingAcademicStaff(value)) {
                              form.setValue("gradeEntryCourseIds", []);
                            }
                            if (!staff)
                              form.setValue("permissions", [
                                ...STAFF_TYPE_DEFAULT_PERMISSIONS[
                                  value as StaffType
                                ],
                              ]);
                          }}
                        >
                          <FormControl>
                            <SelectTrigger aria-label={t("fields.staffType")} className="rounded-squircle border-white/15 bg-background/60 text-sm">
                              <SelectValue
                                placeholder={t("fields.selectStaffType")}
                              />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent dir={isAr ? "rtl" : "ltr"}>
                            {allowedStaffTypes.map((type) => (
                              <SelectItem key={type} value={type}>
                                {t(`types.${type}`)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {/* Academic Title Prefix (Doctor required, Dean optional) */}
                {selectedRole !== "admin" &&
                  (selectedType === "doctor" || selectedType === "dean") && (
                  <FormField
                    control={form.control}
                    name="titlePrefix"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                          <Sparkles className="h-3.5 w-3.5 text-primary" />
                          {t("fields.titlePrefix")}
                        </FormLabel>
                        <Select
                          value={
                            field.value ||
                            (selectedType === "doctor" ? "dr" : "none")
                          }
                          onValueChange={(value) => {
                            explicitTitle.current = true;
                            field.onChange(value === "none" ? null : value);
                          }}
                        >
                          <FormControl>
                            <SelectTrigger aria-label={t("fields.titlePrefix")} className="rounded-squircle border-white/15 bg-background/60 text-sm">
                              <SelectValue
                                placeholder={t("fields.selectTitlePrefix")}
                              />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent dir={isAr ? "rtl" : "ltr"}>
                            {selectedType === "dean" && (
                              <SelectItem value="none">
                                {isAr ? "بدون لقب أكاديمي" : "No academic prefix"}
                              </SelectItem>
                            )}
                            {DOCTOR_PREFIX_VALUES.map((prefix) => (
                              <SelectItem key={prefix} value={prefix}>
                                {t(`doctorPrefixes.${prefix}`)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {/* Email Address */}
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                        <Mail className="h-3.5 w-3.5 text-primary" />
                        {t("fields.email")}
                      </FormLabel>
                      <FormControl>
                        <Input
                          type="email"
                          dir="ltr"
                          placeholder={t("placeholders.email")}
                          className="rounded-squircle border-white/15 bg-background/60 text-sm text-left"
                          {...field}
                          onBlur={(e) => {
                            field.onBlur();
                            handleEmailBlur(e.target.value);
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Username (Primary for login) */}
                <FormField
                  control={form.control}
                  name="username"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center justify-between text-xs font-semibold">
                        <span className="flex items-center gap-1.5">
                          <AtSign className="h-3.5 w-3.5 text-primary" />
                          {t("fields.username")}
                        </span>
                        <span className="text-[10px] text-muted-foreground font-normal">
                          {t("fields.primaryLoginHint")}
                        </span>
                      </FormLabel>
                      <FormControl>
                        <Input
                          dir="ltr"
                          placeholder={t("placeholders.username")}
                          className="rounded-squircle border-white/15 bg-background/60 text-sm font-mono text-left"
                          {...field}
                        />
                      </FormControl>
                      <p className="text-[11px] text-muted-foreground">
                        {t("fields.usernameHelp")}
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Phone */}
                <FormField
                  control={form.control}
                  name="phone"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                        <Phone className="h-3.5 w-3.5 text-primary" />
                        {t("fields.phone")}
                      </FormLabel>
                      <FormControl>
                        <Input
                          dir="ltr"
                          placeholder={t("placeholders.phone")}
                          className="rounded-squircle border-white/15 bg-background/60 text-sm text-left"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Password (for creation) */}
              {!staff && (
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem className="rounded-xl border border-white/10 bg-secondary/30 p-3.5">
                      <div className="flex items-center justify-between pb-1">
                        <FormLabel className="flex items-center gap-1.5 text-xs font-semibold">
                          <KeyRound className="h-3.5 w-3.5 text-primary" />
                          {t("fields.temporaryPassword")}
                        </FormLabel>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={generateRandomPassword}
                          className="h-7 text-xs text-primary hover:bg-primary/10 gap-1 rounded-squircle"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{t("fields.generatePassword")}</span>
                        </Button>
                      </div>
                      <FormControl>
                        <PasswordInput
                          dir="ltr"
                          autoComplete="new-password"
                          placeholder="••••••••••••"
                          className="rounded-squircle border-white/15 bg-background/60 text-sm font-mono text-left"
                          {...field}
                        />
                      </FormControl>
                      <p className="text-[11px] text-muted-foreground pt-1">
                        {t("fields.passwordHelp")}
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              {canManageStaff && selectedRole === "staff" && (
                <>
                  {(teaching || managingControlScope) && (
                    <fieldset className="space-y-3 rounded-xl border border-border/80 bg-card/60 p-4">
                      <legend className="flex items-center gap-1.5 px-1.5 text-sm font-bold text-foreground">
                        <GraduationCap className="h-4 w-4 text-primary" />
                        <span>{managingControlScope ? (isAr ? "المقررات المسندة للدرجات والكنترول" : "Course scope for grades and Control") : t("details.assignedCoursesTitle")}</span>
                      </legend>
                      {isAdmin && teaching && (
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" size="sm" variant={showTermAssignments ? "outline" : "secondary"}
                            aria-pressed={!showTermAssignments} onClick={() => setShowTermAssignments(false)}>
                            {isAr ? "إسناد التدريس" : "Teaching assignments"}
                          </Button>
                          <Button type="button" size="sm" variant={showTermAssignments ? "secondary" : "outline"}
                            aria-pressed={showTermAssignments} onClick={() => setShowTermAssignments(true)}>
                            {isAr ? "إسناد حسب السنة والترم" : "Assignments by year and term"}
                          </Button>
                        </div>
                      )}
                      {managingControlScope ? (
                        <AcademicYearSelect value={controlYear} onChange={setControlYear} defaultToCurrent />
                      ) : <>                    <p className="text-xs text-muted-foreground">
                        {t("details.assignedCoursesDescription")}
                        {' '}{isAr ? 'اختيار المقررات اختياري، ويمكن تعيين حتى 3 دكاترة لكل مقرر.' : 'Course selection is optional. Each course can have up to 3 doctors.'}
                      </p>
                      {isAdmin && (
                        <div className="rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-muted-foreground leading-relaxed">
                          {selectedType === "doctor"
                            ? isAr
                              ? "الإسناد يحدد المقررات المتاحة للدكتور. صلاحيات الرصد تُضبط من القائمة أدناه."
                              : "Teaching assignments determine the courses a doctor can access. Set grade entry permissions below."
                            : isAr
                              ? "افتح الرصد في المقررات المطلوبة وحدد صلاحيات الرصد من القائمة أدناه."
                              : "Enable entry for the courses they should grade and set their grade entry permissions below."}
                        </div>
                      )}
  </>}
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)]">
                        <Input aria-label={isAr ? "البحث عن مقرر" : "Search courses"} placeholder={isAr ? "ابحث بالاسم أو الكود" : "Search by name or code"} value={courseSearch} onChange={(event) => setCourseSearch(event.target.value)} className="col-span-2 min-w-0 rounded-squircle sm:col-span-1" />
                        <Select value={courseLevel} onValueChange={setCourseLevel}>
                          <SelectTrigger aria-label={isAr ? "المستوى" : "Level"} className="w-full min-w-0 rounded-squircle"><SelectValue /></SelectTrigger>
                          <SelectContent dir={isAr ? "rtl" : "ltr"}>
                            <SelectItem value="all">{isAr ? "كل المستويات" : "All levels"}</SelectItem>
                            {Array.from(new Set((courseChoices.data ?? []).flatMap((course) => course.curricula?.length ? course.curricula.map(({ academicLevel }) => academicLevel) : [course.academicLevel ?? course.level]).filter((level): level is string => Boolean(level)))).sort().map((level) => <SelectItem key={level} value={level}>{isAr ? `المستوى ${level}` : `Level ${level}`}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        <Select value={courseSemester} onValueChange={setCourseSemester}>
                          <SelectTrigger aria-label={isAr ? "الترم" : "Semester"} className="w-full min-w-0 rounded-squircle"><SelectValue /></SelectTrigger>
                          <SelectContent dir={isAr ? "rtl" : "ltr"}>
                            <SelectItem value="all">{isAr ? "كل الترمات" : "All semesters"}</SelectItem>
                            <SelectItem value="first">{isAr ? "الترم الأول" : "First semester"}</SelectItem>
                            <SelectItem value="second">{isAr ? "الترم الثاني" : "Second semester"}</SelectItem>
                            {managingControlScope && <SelectItem value="summer">{isAr ? "الترم الصيفي" : "Summer semester"}</SelectItem>}
                          </SelectContent>
                        </Select>
                      </div>
                      {managingControlScope && !courseChoices.isLoading && !courseChoices.isError ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span>{isAr ? `المقررات المسندة (${selectedScopes.length})` : `Assigned courses (${selectedScopes.length})`}</span>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!controlYear || unassignedVisibleScopes.length === 0}
                                onClick={() => {
                                  form.setValue("controlCourseScopes", [...selectedScopes, ...unassignedVisibleScopes], {
                                    shouldDirty: true,
                                    shouldValidate: true,
                                  });
                                }}
                              >
                                <ListChecks aria-hidden="true" />
                                {isAr ? "تحديد الكل" : "Select all"}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                disabled={selectedScopes.length === 0}
                                onClick={() => form.setValue("controlCourseScopes", [], {
                                  shouldDirty: true,
                                  shouldValidate: true,
                                })}
                              >
                                <ListX aria-hidden="true" />
                                {isAr ? "إلغاء الكل" : "Clear all"}
                              </Button>
                            </div>
                          </div>
                          {!controlYear && <p className="text-xs text-muted-foreground">
                            {isAr ? "اختَر السنة الدراسية لإسناد المقررات." : "Choose the academic year to assign courses."}
                          </p>}
                          <div className="max-h-48 space-y-2 overflow-y-auto">
                            {controlChoices.filter(({ semesters }) => semesters.length > 0).map(({ course, semesters }) => (
                              <div key={course._id} className="space-y-2 rounded-lg border p-2 text-sm">
                                <div className="flex flex-wrap gap-2">
                                  <bdi>{course.code}</bdi>
                                  <span>{(isAr ? course.nameAr : course.nameEn) || course.name}</span>
                                </div>
                                <div className="flex flex-wrap gap-3">
                                  {semesters.map((semester) => {
                                    const assigned = assignedInYear.has(`${course._id}:${semester}`);
                                    return (
                                      <label key={semester} className="flex items-center gap-2">
                                        <Checkbox
                                          checked={assigned}
                                          disabled={!controlYear}
                                          onCheckedChange={(checked) => {
                                            const next = checked === true
                                              ? [...selectedScopes, { courseId: course._id, academicYear: controlYear, semester }]
                                              : selectedScopes.filter((scope) => !(scope.courseId === course._id &&
                                                scope.academicYear === controlYear && scope.semester === semester));
                                            form.setValue("controlCourseScopes", next, { shouldDirty: true, shouldValidate: true });
                                          }}
                                        />
                                        {semesterLabel(semester)}
                                      </label>
                                    );
                                  })}
                                </div>
                              </div>
                            ))}
                          </div>
                          {selectedScopes.length > 0 && <ul className="max-h-32 space-y-1 overflow-y-auto text-xs">
                            {selectedScopes.map((scope, index) => {
                              const course = courseChoices.data?.find(({ _id }) => _id === scope.courseId);
                              return <li key={[scope.courseId, scope.academicYear, scope.semester].join(":")} className="flex items-center justify-between gap-2">
                                <span><bdi>{course?.code || scope.courseId}</bdi> · <bdi>{scope.academicYear}</bdi> · {scope.semester === "first" ? (isAr ? "الترم الأول" : "First semester") : scope.semester === "second" ? (isAr ? "الترم الثاني" : "Second semester") : (isAr ? "الترم الصيفي" : "Summer semester")}</span>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="size-8 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                  aria-label={isAr ? "حذف إسناد المقرر" : "Delete course assignment"}
                                  title={isAr ? "حذف إسناد المقرر" : "Delete course assignment"}
                                  onClick={() =>
                                    form.setValue("controlCourseScopes", selectedScopes.filter((_, position) => position !== index),
                                      { shouldDirty: true, shouldValidate: true })
                                  }
                                >
                                  <Trash2 className="size-4" aria-hidden="true" />
                                </Button>
                              </li>;
                            })}
                          </ul>}
                          {form.formState.errors.controlCourseScopes && <p role="alert" className="text-xs text-danger">
                            {isAr ? "راجع الإسناد. الحد الأقصى 500 مقرر وفترة." : "Review assignments. Up to 500 course and term combinations are allowed."}
                          </p>}
                        </>
                      ) : courseChoices.isLoading ||
                      (staff && assignments.isLoading) ? (
                        <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      ) : courseChoices.isError ||
                        (staff && assignments.isError) ? (
                        <RetryState
                          compact
                          message={t("toasts.failed")}
                          error={courseChoices.error ?? assignments.error}
                          retrying={courseChoices.isFetching || assignments.isFetching}
                          onRetry={() =>
                            Promise.all([courseChoices.refetch(), staff && assignments.refetch()])
                          }
                        />
                      ) : (
                        <div className="max-h-56 space-y-2 overflow-y-auto pe-1">
                          {visibleCourses.map((course) => {
                            const isSelected = selectedCourses.includes(
                              course._id,
                            );
                            const isGradeEntryAllowed =
                              selectedGradeEntryCourses.includes(course._id);
                            return (
                              <label
                                key={course._id}
                                className={`flex cursor-pointer items-center gap-2.5 rounded-squircle border p-2.5 text-xs transition-all select-none ${
                                  isSelected
                                    ? "border-primary/50 bg-primary/10 text-foreground shadow-xs"
                                    : "border-border/60 bg-background/40 hover:border-border hover:bg-secondary/30 text-muted-foreground"
                                }`}
                              >
                                <Checkbox
                                  disabled={pending}
                                  checked={isSelected}
                                  onCheckedChange={(checked) => {
                                    const nextCourses =
                                      checked === true
                                        ? [...selectedCourses, course._id]
                                        : selectedCourses.filter(
                                            (id) => id !== course._id,
                                          );
                                    form.setValue("courseIds", nextCourses, {
                                      shouldDirty: true,
                                      shouldValidate: true,
                                    });
                                    if (checked !== true && isGradeEntryAllowed) {
                                      const nextEntry =
                                        selectedGradeEntryCourses.filter(
                                          (id) => id !== course._id,
                                        );
                                      form.setValue(
                                        "gradeEntryCourseIds",
                                        nextEntry,
                                        { shouldDirty: true },
                                      );
                                      const currentPerms = (form.getValues(
                                        "permissions",
                                      ) ?? []) as Permission[];
                                      if (
                                        nextEntry.length === 0 &&
                                        !currentPerms.includes(
                                          PERMISSIONS.CONTROL_SCOPE_ALL,
                                        )
                                      ) {
                                        form.setValue(
                                          "permissions",
                                          currentPerms.filter(
                                            (p) =>
                                              !(
                                                CONTROL_COURSE_ENTRY_PERMISSIONS as readonly string[]
                                              ).includes(p),
                                          ),
                                          { shouldDirty: true },
                                        );
                                      }
                                    }
                                  }}
                                />
                                <bdi className="font-mono text-xs font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-squircle border border-primary/20">
                                  {course.code}
                                </bdi>
                                <span className="font-medium flex-1 truncate">
                                  {isAr
                                    ? course.nameAr || course.name
                                    : course.nameEn || course.name}
                                </span>
                                {isAdmin && isSupportingAcademic && isSelected && (
                                  <button
                                    type="button"
                                    disabled={pending}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      const nextEntry = isGradeEntryAllowed
                                        ? selectedGradeEntryCourses.filter(
                                            (id) => id !== course._id,
                                          )
                                        : [
                                            ...selectedGradeEntryCourses,
                                            course._id,
                                          ];
                                      form.setValue(
                                        "gradeEntryCourseIds",
                                        nextEntry,
                                        {
                                          shouldDirty: true,
                                          shouldValidate: true,
                                        },
                                      );
                                      const currentPerms = (form.getValues(
                                        "permissions",
                                      ) ?? []) as Permission[];
                                      if (nextEntry.length > 0) {
                                        form.setValue(
                                          "permissions",
                                          Array.from(
                                            new Set([
                                              ...currentPerms,
                                              ...CONTROL_COURSE_ENTRY_PERMISSIONS,
                                            ]),
                                          ) as Permission[],
                                          { shouldDirty: true },
                                        );
                                      } else if (
                                        !currentPerms.includes(
                                          PERMISSIONS.CONTROL_SCOPE_ALL,
                                        )
                                      ) {
                                        form.setValue(
                                          "permissions",
                                          currentPerms.filter(
                                            (p) =>
                                              !(
                                                CONTROL_COURSE_ENTRY_PERMISSIONS as readonly string[]
                                              ).includes(p),
                                          ),
                                          { shouldDirty: true },
                                        );
                                      }
                                    }}
                                    className={`inline-flex items-center gap-1 rounded-squircle border px-2 py-1 text-[10px] font-semibold transition-all cursor-pointer shrink-0 ${
                                      isGradeEntryAllowed
                                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                        : "border-border/70 bg-background/80 text-muted-foreground hover:border-primary/40 hover:text-foreground"
                                    }`}
                                  >
                                    {isGradeEntryAllowed ? (
                                      <>
                                        <Unlock className="h-3 w-3" />
                                        <span>
                                          {isAr ? "الرصد مفتوح" : "Entry Open"}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <Lock className="h-3 w-3" />
                                        <span>
                                          {isAr ? "فتح الرصد" : "Enable Entry"}
                                        </span>
                                      </>
                                    )}
                                  </button>
                                )}
                              </label>
                            );
                          })}
                          {visibleCourses.length === 0 && (
                            <p className="text-sm text-muted-foreground">
                              {t("details.noCourses")}
                            </p>
                          )}
                        </div>
                      )}
                      <FormMessage>
                        {form.formState.errors.courseIds?.message}
                      </FormMessage>
                    </fieldset>
                  )}
                  {isAdmin && <StaffPermissionFields
                    value={(watchedForm.permissions ?? []) as Permission[]}
                    onChange={(value) =>
                      form.setValue("permissions", value, { shouldDirty: true })
                    }
                    disabled={pending}
                  />}
                </>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                className="rounded-squircle"
              >
                {t("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={
                  pending ||
                  (canManageStaff &&
                    teaching &&
                    (courseChoices.isPending ||
                      courseChoices.isError ||
                      Boolean(
                        staff &&
                          (assignments.isPending ||
                            assignments.isError ||
                            (isAdmin &&
                              isSupportingAcademicStaff(staff.staffType) &&
                              (gradeEntryAssignments.isPending ||
                                gradeEntryAssignments.isError))),
                      )))
                }
                className="rounded-squircle gap-2 rtl:order-first bg-primary font-semibold text-white hover:bg-primary-hover"
              >
                {pending && <Loader2 className="h-4 w-4 animate-spin" />}
                {staff ? t("save") : t("create")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
