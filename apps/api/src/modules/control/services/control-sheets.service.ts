import { controlImportWorkflow } from '../utils/control-import-workflow.util';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { StudentProfile } from '../../students/schemas/student-profile.schema';
import { getCancelledControlStudents } from '../utils/control-roster.util';
import { courseWithdrawalRequests } from '../../registrations/utils/control-withdrawal.util';
import { InjectModel } from '@nestjs/mongoose';
import { type QueryFilter, Model, Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import {
  CONTROL_ENABLED_COMPONENT_KEYS,
  DEFAULT_CONTROL_COMPONENTS,
  PERMISSIONS,
  approvedCourseCurricula,
  formatStaffDisplayName,
  type ControlComponentKey,
  type Semester,
  type WithdrawalKind,
} from '@student-portal/shared';
import {
  buildPaginationOptions,
  createPaginatedResult,
} from '../../../common/utils/pagination.util';
import type { AuthenticatedUser } from '../../auth/types/authenticated-request';
import { Course, CourseDocument } from '../../courses/schemas/course.schema';
import { Grade, GradeDocument } from '../../grades/schemas/grade.schema';
import { ControlReleaseStore } from '../../grades/control-release.store';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  CourseRegistration,
  CourseRegistrationDocument,
} from '../../registrations/schemas/course-registration.schema';
import {
  ControlSheet,
  ControlSheetDocument,
  buildControlSheetSlug,
  defaultPassThresholdForComponent,
  parseControlSheetSlug,
} from '../schemas/control-sheet.schema';
import {
  GradeAuditLog,
  GradeAuditLogDocument,
} from '../schemas/grade-audit-log.schema';
import type {
  ControlAuditQueryDto,
  ControlEntriesQueryDto,
  ControlTermQueryDto,
  OpenSheetDto,
} from '../dto/control.dto';
import {
  ControlAccessService,
  isFacultyGradeEntry,
} from './control-access.service';
import { GradingSchemeService } from './grading-scheme.service';
import { toControlEntry, type ControlEntry } from '../utils/control-entry.util';

export interface ControlRosterRow extends Partial<ControlEntry> {
  withdrawal?: 'pending' | 'approved';
  withdrawalKind?: WithdrawalKind;
  studentId: string;
  studentCode: string;
  name: string;
  nameAr: string | null;
  /** Has a mark but no approved registration for this course/term. */
  notRegistered: boolean;
  provisional?: boolean;
  score: number | null;
  status: string | null;
  rev: number;
  isPublished: boolean | null;
  updatedAt: string | null;
}

@Injectable()
export class ControlSheetsService {
  constructor(
    @InjectModel(ControlSheet.name)
    private readonly sheetModel: Model<ControlSheetDocument>,
    @InjectModel(Course.name)
    private readonly courseModel: Model<CourseDocument>,
    @InjectModel(Grade.name) private readonly gradeModel: Model<GradeDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(CourseRegistration.name)
    private readonly registrationModel: Model<CourseRegistrationDocument>,
    @InjectModel(GradeAuditLog.name)
    private readonly auditModel: Model<GradeAuditLogDocument>,
    private readonly access: ControlAccessService,
    private readonly schemes: GradingSchemeService,
  ) {}

  private async findScopedCourses(
    user: AuthenticatedUser,
    query: ControlTermQueryDto,
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_VIEW);
    const scoped = await this.access.listScopedCourseIds(
      user,
      query.academicYear,
      query.semester,
    );
    const courses = await this.courseModel
      .find({
        isActive: { $ne: false },
        ...(scoped ? { _id: { $in: scoped } } : {}),
        ...(query.level ? { level: query.level } : {}),
      })
      .select(
        'code name nameAr nameEn level academicLevel semester offeredTerms curricula',
      )
      .sort({ code: 1 })
      .limit(501)
      .lean();
    if (courses.length > 500)
      throw new ConflictException('COURSE_LIMIT_EXCEEDED');
    return courses;
  }

  async listCourseStatuses(
    user: AuthenticatedUser,
    query: ControlTermQueryDto,
  ) {
    const courses = await this.findScopedCourses(user, query);
    const items = await this.sheetModel
      .find({
        courseId: { $in: courses.map((course) => course._id) },
        academicYear: query.academicYear,
        semester: query.semester,
        component: { $in: CONTROL_ENABLED_COMPONENT_KEYS },
      })
      .select('_id courseId component slug locked workflowState')
      .lean();
    return {
      courseIds: courses.map((course) => String(course._id)),
      items: items.map((sheet) => ({
        courseId: String(sheet.courseId),
        key: sheet.component,
        sheetId: String(sheet._id),
        slug: sheet.slug || null,
        locked: sheet.locked ?? false,
        workflowState: sheet.workflowState ?? 'DRAFT',
      })),
    };
  }

  readComponentVersions(
    sheet: Pick<ControlSheet, 'courseId' | 'academicYear' | 'semester'>,
  ) {
    return this.sheetModel
      .find({
        courseId: sheet.courseId,
        academicYear: sheet.academicYear,
        semester: sheet.semester,
        component: { $in: CONTROL_ENABLED_COMPONENT_KEYS },
      })
      .select('_id component revision workflowState locked partialCycle.phase')
      .lean();
  }

  async getSheetStatus(user: AuthenticatedUser, id: string) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_VIEW);
    const { sheet } = await this.requireSheetInScope(user, id);
    const components = await this.readComponentVersions(sheet);
    return {
      components: components.map((entry) => ({
        key: entry.component,
        sheetId: String(entry._id),
        revision: entry.revision ?? 0,
        workflowState: entry.workflowState ?? 'DRAFT',
        locked: entry.locked ?? false,
        partialPhase: entry.partialCycle?.phase,
      })),
    };
  }

  /** Courses the user may open for a term, with sheet/progress summaries. */
  async listCourses(user: AuthenticatedUser, query: ControlTermQueryDto) {
    const courses = await this.findScopedCourses(user, query);
    if (courses.length === 0) return { items: [] };

    const courseIds = courses.map((c) => c._id);
    const codes = courses.map((c) => String(c.code).toUpperCase());
    const examTypes = [...CONTROL_ENABLED_COMPONENT_KEYS];

    const defaultMaxByKey = new Map<ControlComponentKey, number>(
      DEFAULT_CONTROL_COMPONENTS.map((c) => [c.key, c.max]),
    );

    const [sheets, rosterCounts, activeReleases, schemeMaxMap] =
      await Promise.all([
        this.sheetModel
          .find({
            courseId: { $in: courseIds },
            academicYear: query.academicYear,
            semester: query.semester,
            component: { $in: examTypes },
          })
          .select(
            '_id courseId component slug locked workflowState passThreshold',
          )
          .lean(),
        this.registrationModel.aggregate<{ _id: string; n: number }>([
          {
            $match: {
              academicYear: query.academicYear,
              semester: query.semester,
              status: 'approved',
              courses: { $in: codes },
            },
          },
          { $unwind: '$courses' },
          { $match: { courses: { $in: codes } } },
          { $group: { _id: { $toUpper: '$courses' }, n: { $sum: 1 } } },
        ]),
        this.sheetModel.db
          .collection('control_release_pointers')
          .find({
            active: true,
            'scope.courseId': { $in: courseIds },
            'scope.academicYear': query.academicYear,
            'scope.semester': query.semester,
          })
          .toArray(),
        typeof this.schemes?.getComponentMaxMap === 'function'
          ? this.schemes.getComponentMaxMap(
              courseIds,
              query.academicYear,
              query.semester,
            )
          : Promise.resolve(
              new Map<string, Map<ControlComponentKey, number>>(),
            ),
      ]);

    const sheetByKey = new Map(
      sheets.map((s) => [`${String(s.courseId)}:${s.component}`, s]),
    );

    const thresholdByKey = new Map<string, number>();
    const customThresholdBranches: Array<{
      case: Record<string, unknown>;
      then: number;
    }> = [];

    for (const course of courses) {
      const courseIdStr = String(course._id);
      const schemeMax = schemeMaxMap.get(courseIdStr);
      for (const key of examTypes) {
        if (key === 'coursework') continue;
        const mapKey = `${courseIdStr}:${key}`;
        const sheet = sheetByKey.get(mapKey);
        const componentMax = schemeMax?.get(key) ?? defaultMaxByKey.get(key);
        const defaultForComponent = defaultPassThresholdForComponent(
          key,
          componentMax,
        );
        const rawThreshold = (sheet as { passThreshold?: number } | undefined)
          ?.passThreshold;
        const threshold =
          typeof rawThreshold === 'number' && Number.isFinite(rawThreshold)
            ? rawThreshold
            : defaultForComponent;
        thresholdByKey.set(mapKey, threshold);

        const baseDefault = key === 'midterm' ? 18 : 30;
        if (threshold !== baseDefault) {
          customThresholdBranches.push({
            case: {
              $and: [
                { $eq: ['$courseId', course._id] },
                { $eq: ['$examType', key] },
              ],
            },
            then: threshold,
          });
        }
      }
    }

    const defaultThresholdExpr = {
      $cond: [{ $eq: ['$examType', 'midterm'] }, 18, 30],
    };
    const thresholdExpr =
      customThresholdBranches.length > 0
        ? {
            $switch: {
              branches: customThresholdBranches,
              default: defaultThresholdExpr,
            },
          }
        : defaultThresholdExpr;

    const counts = await this.gradeModel.aggregate<{
      _id: { courseId: Types.ObjectId; examType: string };
      entered: number;
      published: number;
      presentCount?: number;
      bannedCount?: number;
      passed?: number;
    }>([
      {
        $match: {
          courseId: { $in: courseIds },
          academicYear: query.academicYear,
          semester: query.semester,
          examType: { $in: examTypes },
          cleared: { $ne: true },
        },
      },
      {
        $group: {
          _id: { courseId: '$courseId', examType: '$examType' },
          entered: { $sum: 1 },
          published: { $sum: { $cond: ['$isPublished', 1, 0] } },
          presentCount: {
            $sum: { $cond: [{ $eq: ['$status', 'present'] }, 1, 0] },
          },
          bannedCount: {
            $sum: { $cond: [{ $eq: ['$status', 'banned'] }, 1, 0] },
          },
          passed: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $in: ['$examType', ['midterm', 'final']] },
                    { $eq: ['$status', 'present'] },
                    { $ne: ['$grade', null] },
                    { $gte: ['$grade', thresholdExpr] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);

    const countByKey = new Map(
      counts.map((c) => [`${String(c._id.courseId)}:${c._id.examType}`, c]),
    );
    const rosterByCode = new Map(rosterCounts.map((r) => [r._id, r.n]));
    const releaseKeys = new Set(
      activeReleases.map(
        ({ scope }) => `${String(scope.courseId)}:${scope.component}`,
      ),
    );
    const activeCourseIds = new Set([
      ...counts.map(({ _id }) => String(_id.courseId)),
      ...activeReleases.map(({ scope }) => String(scope.courseId)),
      ...sheets
        .filter(
          (sheet) =>
            sheet.locked ||
            (sheet.workflowState && sheet.workflowState !== 'DRAFT'),
        )
        .map((sheet) => String(sheet.courseId)),
    ]);
    const termCourses = courses.filter((course) => {
      if (
        activeCourseIds.has(String(course._id)) ||
        rosterByCode.has(String(course.code).toUpperCase())
      ) {
        return true;
      }
      const curricula = course.curricula?.length
        ? course.curricula
        : approvedCourseCurricula(
            course.code,
            course.academicLevel ?? course.level,
          );
      if (curricula.length)
        return curricula.some(({ semester }) => semester === query.semester);
      return course.offeredTerms?.length
        ? course.offeredTerms.includes(query.semester)
        : course.semester === query.semester;
    });

    return {
      items: termCourses.map((course) => ({
        courseId: String(course._id),
        code: course.code,
        name: course.name,
        nameAr: course.nameAr ?? null,
        nameEn: course.nameEn ?? null,
        level: (course as { level?: string }).level ?? null,
        rosterCount: rosterByCode.get(String(course.code).toUpperCase()) ?? 0,
        components: examTypes.map((key) => {
          const mapKey = `${String(course._id)}:${key}`;
          const sheet = sheetByKey.get(mapKey);
          const count = countByKey.get(mapKey);
          const presentCount = count?.presentCount ?? 0;
          const bannedCount = count?.bannedCount ?? 0;
          const passed = count?.passed ?? 0;
          const eligibleTotal = presentCount + bannedCount;
          const passRate =
            key === 'coursework'
              ? null
              : {
                  passed,
                  total: eligibleTotal,
                  presentCount,
                  bannedCount,
                  ratio: eligibleTotal > 0 ? passed / eligibleTotal : 0,
                  threshold:
                    thresholdByKey.get(mapKey) ??
                    defaultPassThresholdForComponent(key),
                };
          return {
            key,
            sheetId: sheet ? String(sheet._id) : null,
            slug: sheet
              ? sheet.slug ||
                buildControlSheetSlug({
                  courseCode: course.code,
                  component: key,
                  academicYear: query.academicYear,
                  semester: query.semester,
                })
              : null,
            locked: sheet?.locked ?? false,
            workflowState: sheet?.workflowState ?? 'DRAFT',
            releaseActive: releaseKeys.has(mapKey),
            entered: count?.entered ?? 0,
            published: count?.published ?? 0,
            passRate,
          };
        }),
      })),
    };
  }

  async dashboard(user: AuthenticatedUser, query: ControlTermQueryDto) {
    const { items } = await this.listCourses(user, query);
    const official = await new ControlReleaseStore(
      this.sheetModel.db,
    ).officialCourseCounts(
      query.academicYear,
      query.semester,
      items.map((item) => new Types.ObjectId(item.courseId)),
    );
    const byCourse = new Map(official.map((item) => [String(item._id), item]));
    return {
      items: items.flatMap(({ components, ...course }) => {
        const recorded = components.reduce(
          (total, item) => total + item.entered,
          0,
        );
        const results = byCourse.get(course.courseId);
        if (!recorded && !results && !course.rosterCount) return [];
        return [
          {
            ...course,
            recorded,
            recordedComponents: components.filter((item) => item.entered > 0)
              .length,
            exams: Object.fromEntries(
              components
                .filter(({ key }) => key === 'midterm' || key === 'final')
                .map(({ key, releaseActive, published, passRate }) => [
                  key,
                  { published: releaseActive || published > 0, passRate },
                ]),
            ),
            results: results?.results ?? 0,
            passed: results?.passed ?? 0,
          },
        ];
      }),
    };
  }

  /** Gets or creates the sheet for a course + term + component. */
  async openSheet(user: AuthenticatedUser, dto: OpenSheetDto) {
    const course = await this.requireCourse(dto.courseId);
    await this.access.assertCourseScope(
      user,
      course,
      dto.academicYear,
      dto.semester,
    );
    await this.schemes.requireEnabledComponent(
      dto.courseId,
      dto.academicYear,
      dto.semester,
      dto.component,
    );

    const filter = {
      academicYear: dto.academicYear,
      semester: dto.semester,
      courseId: course._id,
      component: dto.component,
    };
    const slug = buildControlSheetSlug({
      courseCode: course.code,
      component: dto.component,
      academicYear: dto.academicYear,
      semester: dto.semester,
    });
    const existing = await this.sheetModel.findOne(filter).lean();
    if (existing) {
      this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_VIEW);
      if (!existing.slug) {
        await this.sheetModel.updateOne(
          { _id: existing._id },
          { $set: { slug } },
        );
      }
      return this.getSheet(user, String(existing._id));
    }

    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_CREATE);
    if (typeof this.access.assertCourseGradeWrite === 'function') {
      await this.access.assertCourseGradeWrite(user, course._id, dto);
    }
    const sheet = await this.sheetModel.findOneAndUpdate(
      filter,
      {
        $set: { slug },
        $setOnInsert: {
          courseCode: String(course.code).toUpperCase(),
          locked: false,
          createdBy: new Types.ObjectId(user._id),
        },
      },
      { upsert: true, new: true },
    );
    return this.getSheet(user, String(sheet._id));
  }

  async getSheet(user: AuthenticatedUser, sheetId: string) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_VIEW);
    const { sheet, course } = await this.requireSheetInScope(user, sheetId);
    const rules = await this.schemes.requireEnabledComponent(
      String(sheet.courseId),
      sheet.academicYear,
      sheet.semester,
      sheet.component,
    );
    const caps = this.access.getCapabilities(user);
    const canWriteGrades = await this.access.canWriteCourseGrades(
      user,
      sheet.courseId,
      sheet,
    );
    const locker = sheet.lockedBy
      ? await this.userModel
          .findById(sheet.lockedBy)
          .select('name nameAr')
          .lean()
      : null;

    const slug =
      sheet.slug ||
      buildControlSheetSlug({
        courseCode: course.code,
        component: sheet.component,
        academicYear: sheet.academicYear,
        semester: sheet.semester,
      });

    const passThreshold =
      typeof sheet.passThreshold === 'number' &&
      Number.isFinite(sheet.passThreshold)
        ? sheet.passThreshold
        : defaultPassThresholdForComponent(sheet.component, rules.max);
    const workflowState = sheet.workflowState ?? 'DRAFT';
    const isPartialEditing =
      workflowState === 'PARTIAL_OPEN' &&
      Boolean(
        sheet.partialCycle &&
        ['EDITING', 'RETURNED'].includes(sheet.partialCycle.phase),
      );
    const isPartialPendingApproval =
      workflowState === 'PARTIAL_OPEN' &&
      sheet.partialCycle?.phase === 'PENDING_APPROVAL';
    const isPartialInReview =
      workflowState === 'PARTIAL_OPEN' &&
      sheet.partialCycle?.phase === 'IN_REVIEW';
    const canApproveComponent =
      sheet.component === 'final' ? caps.canApproveFinal : caps.canApprove;

    return {
      sheet: {
        id: String(sheet._id),
        slug,
        academicYear: sheet.academicYear,
        semester: sheet.semester,
        component: sheet.component,
        workflowState,
        revision: sheet.revision ?? 0,
        reviewReason: sheet.reviewReason ?? null,
        approvedAt: sheet.approvedAt ?? null,
        importWorkflow: controlImportWorkflow(sheet),
        partialCycle: sheet.partialCycle ?? null,
        grace: sheet.grace ?? null,
        passThreshold,
        locked: sheet.locked,
        lockedAt: sheet.lockedAt ?? null,
        lockReason: sheet.lockReason ?? null,
        lockedByName: locker ? (locker.nameAr ?? locker.name) : null,
      },
      course: {
        id: String(course._id),
        code: course.code,
        name: course.name,
        creditHours: course.creditHours || 3,
        nameAr: course.nameAr ?? null,
        nameEn: course.nameEn ?? null,
      },
      rules: {
        key: rules.key,
        nameAr: rules.nameAr,
        nameEn: rules.nameEn,
        max: rules.max,
        step: rules.step,
        passThreshold,
      },
      capabilities: {
        canPreviewCoursework:
          sheet.component === 'coursework' && caps.canPreviewCoursework,
        canApplyCoursework:
          sheet.component === 'coursework' &&
          caps.canApplyCoursework &&
          canWriteGrades,
        canGrace: caps.canGrace && canWriteGrades,
        canManagePassThreshold: caps.canManagePassThreshold,
        canEdit:
          canWriteGrades &&
          !sheet.locked &&
          !sheet.courseworkRunId &&
          (isPartialEditing
            ? caps.canEnter
            : workflowState === 'IN_REVIEW' || isPartialInReview
              ? caps.canEditReview
              : caps.canEnter && ['DRAFT', 'RETURNED'].includes(workflowState)),
        canCarryIc: sheet.component === 'final' && caps.canReview && caps.canEnter,
        canEditReview: caps.canEditReview && canWriteGrades,
        canSubmit: caps.canSubmit,
        canReview: caps.canReview,
        canReturn: caps.canReturn,
        canSubmitApproval: caps.canSubmitApproval,
        canReopen: caps.canReopen && !sheet.locked,
        canOpenPartial:
          sheet.component === 'midterm' &&
          caps.canOpenPartial &&
          workflowState === 'APPROVED' &&
          !sheet.locked,
        canSubmitPartial:
          caps.canSubmit && canWriteGrades && isPartialEditing && !sheet.locked,
        canSubmitPartialApproval:
          caps.canSubmitApproval &&
          canWriteGrades &&
          isPartialInReview &&
          !sheet.locked,
        canReturnPartial:
          caps.canReturn &&
          (isPartialInReview || isPartialPendingApproval) &&
          !sheet.locked,
        canApprovePartial:
          canApproveComponent && isPartialPendingApproval && !sheet.locked,
        canCreatePetitions: caps.canCreatePetitions,
        canApprovePetitions: caps.canApprovePetitions,
        canApprove: canApproveComponent,
        canApproveFinal: caps.canApproveFinal,
        canImport: caps.canImport && canWriteGrades,
        canExport: caps.canExport,
        canEditPublished: caps.canEditPublished && canWriteGrades,
        canManageStates:
          caps.canManageStates &&
          canWriteGrades &&
          sheet.component !== 'coursework' &&
          !isFacultyGradeEntry(user, sheet),
        numericOnly:
          sheet.component === 'coursework' || isFacultyGradeEntry(user, sheet),
        canLock: caps.canLock && !sheet.locked,
        canUnlock: caps.canUnlock && sheet.locked,
        canManageSchemes: caps.canManageSchemes,
        canViewAudit: caps.canViewAudit,
      },
    };
  }

  /** Roster students left-joined with their marks (no record = not entered). */
  async listEntries(
    user: AuthenticatedUser,
    sheetId: string,
    query: ControlEntriesQueryDto,
    includeWithdrawn = false,
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_VIEW);
    const { sheet, course } = await this.requireSheetInScope(user, sheetId);

    const [rosterIds, grades] = await Promise.all([
      this.getRosterStudentIds(
        course.code,
        sheet.academicYear,
        sheet.semester,
        undefined,
        undefined,
        true,
      ),
      this.gradeModel
        .find({
          courseId: sheet.courseId,
          academicYear: sheet.academicYear,
          semester: sheet.semester,
          examType: sheet.component,
        })
        .select(
          'studentId grade status rev controlApprovedRev cleared isPublished updatedAt',
        )
        .batchSize(500)
        .lean(),
    ]);
    const gradeByStudent = new Map(grades.map((g) => [String(g.studentId), g]));

    const withdrawals =
      includeWithdrawn ||
      (sheet.component === 'final' && !isFacultyGradeEntry(user, sheet)) ||
      grades.some((grade) => !rosterIds.has(String(grade.studentId)))
        ? await courseWithdrawalRequests(this.gradeModel.db, sheet)
        : [];
    const withdrawalByStudent = new Map(
      withdrawals.map((request) => [String(request.studentId), request]),
    );
    const allIds = new Set<string>([
      ...rosterIds,
      ...gradeByStudent.keys(),
      ...withdrawals.map((request) => String(request.studentId)),
    ]);
    for (const request of withdrawals) {
      if (request.state === 'approved' && !includeWithdrawn)
        allIds.delete(String(request.studentId));
      if (
        request.state === 'pending' &&
        (sheet.component !== 'final' || isFacultyGradeEntry(user, sheet))
      )
        withdrawalByStudent.delete(String(request.studentId));
    }
    const accountIds = [...allIds].map((id) => new Types.ObjectId(id));
    const statuses =
      (await this.registrationModel.db?.db
        ?.collection<StudentProfile>('student_profiles')
        .find(
          {
            userId: { $in: accountIds },
            officialEnrollmentStatus: { $in: ['PROVISIONAL', 'CANCELLED'] },
          },
          { projection: { userId: 1, officialEnrollmentStatus: 1 } },
        )
        .toArray()) ?? [];
    const enrollment = new Map(
      statuses.map((profile) => [
        String(profile.userId),
        profile.officialEnrollmentStatus,
      ]),
    );
    const users = await this.userModel
      .find({ _id: { $in: accountIds } })
      .select('name nameAr studentCode')
      .batchSize(500)
      .lean();

    const needle = query.search?.trim().toLowerCase();
    const rows: ControlRosterRow[] = [];
    for (const u of users) {
      const id = String(u._id);
      const entry = toControlEntry(gradeByStudent.get(id) ?? null);
      const row: ControlRosterRow = {
        studentId: id,
        studentCode: u.studentCode ?? '',
        name: u.name,
        nameAr: u.nameAr ?? null,
        notRegistered: !rosterIds.has(id) || enrollment.get(id) === 'CANCELLED',
        withdrawal: withdrawalByStudent.get(id)?.state,
        withdrawalKind: withdrawalByStudent.get(id)?.kind,
        ...(enrollment.get(id) === 'PROVISIONAL' ? { provisional: true } : {}),
        score: entry?.score ?? null,
        status:
          sheet.component === 'coursework' || isFacultyGradeEntry(user, sheet)
            ? entry?.score == null
              ? null
              : 'present'
            : (entry?.status ?? null),
        rev: entry?.rev ?? 0,
        isPublished: entry?.isPublished ?? null,
        updatedAt: entry?.updatedAt ?? null,
      };
      if (
        needle &&
        !`${row.studentCode} ${row.name} ${row.nameAr ?? ''}`
          .toLowerCase()
          .includes(needle)
      ) {
        continue;
      }
      rows.push(row);
    }
    rows.sort((a, b) => a.studentCode.localeCompare(b.studentCode));
    return { entries: rows, total: rows.length };
  }

  async lock(user: AuthenticatedUser, sheetId: string, reason?: string) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_LOCK);
    const { sheet } = await this.requireSheetInScope(user, sheetId);
    const session = await this.sheetModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const updated = await this.sheetModel.findOneAndUpdate(
          { _id: sheet._id, locked: false },
          {
            $set: {
              locked: true,
              lockedBy: new Types.ObjectId(user._id),
              lockedAt: new Date(),
              lockReason: reason?.trim() || undefined,
            },
            $inc: { revision: 1 },
          },
          { new: true, session },
        );
        if (!updated) throw new ConflictException('Sheet is already locked');
        await this.writeSheetAudit(sheet, 'LOCK', user._id, reason, session);
      });
    } finally {
      await session.endSession();
    }
    return this.getSheet(user, sheetId);
  }

  async unlock(user: AuthenticatedUser, sheetId: string, reason?: string) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_UNLOCK);
    const { sheet } = await this.requireSheetInScope(user, sheetId);
    const session = await this.sheetModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const updated = await this.sheetModel.findOneAndUpdate(
          { _id: sheet._id, locked: true },
          {
            $set: { locked: false },
            $inc: { revision: 1 },
            $unset: { lockedBy: '', lockedAt: '', lockReason: '' },
          },
          { new: true, session },
        );
        if (!updated) throw new ConflictException('Sheet is not locked');
        await this.writeSheetAudit(sheet, 'UNLOCK', user._id, reason, session);
      });
    } finally {
      await session.endSession();
    }
    return this.getSheet(user, sheetId);
  }

  async bulkLock(
    user: AuthenticatedUser,
    dto: {
      academicYear: string;
      semester: Semester;
      courseIds: string[];
      components: ControlComponentKey[];
      reason?: string;
    },
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_LOCK);
    return this.executeBulkLockChange(user, dto, true);
  }

  async bulkUnlock(
    user: AuthenticatedUser,
    dto: {
      academicYear: string;
      semester: Semester;
      courseIds: string[];
      components: ControlComponentKey[];
      reason?: string;
    },
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_UNLOCK);
    return this.executeBulkLockChange(user, dto, false);
  }

  private async executeBulkLockChange(
    user: AuthenticatedUser,
    dto: {
      academicYear: string;
      semester: Semester;
      courseIds: string[];
      components: ControlComponentKey[];
      reason?: string;
    },
    targetLocked: boolean,
  ) {
    const uniqueCourseIds = [...new Set(dto.courseIds)];
    const uniqueComponents = [...new Set(dto.components)];
    const courses = await this.courseModel
      .find({
        _id: { $in: uniqueCourseIds.map((id) => new Types.ObjectId(id)) },
      })
      .select('code name nameAr nameEn')
      .lean();
    if (courses.length !== uniqueCourseIds.length) {
      throw new NotFoundException('One or more courses were not found');
    }

    for (const course of courses) {
      await this.access.assertCourseScope(
        user,
        course,
        dto.academicYear,
        dto.semester,
      );
    }

    let affected = 0;
    let createdAndLocked = 0;
    let alreadyInState = 0;
    let skippedDisabled = 0;
    const trimmedReason = dto.reason?.trim() || undefined;

    const session = await this.sheetModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        for (const course of courses) {
          const scheme = await this.schemes.getScheme(
            String(course._id),
            dto.academicYear,
            dto.semester,
            session,
          );
          for (const component of uniqueComponents) {
            const compRule = scheme.components.find((c) => c.key === component);
            if (!compRule?.enabled) {
              skippedDisabled += 1;
              continue;
            }
            const filter = {
              academicYear: dto.academicYear,
              semester: dto.semester,
              courseId: course._id,
              component,
            };
            const existing = await this.sheetModel
              .findOne(filter)
              .session(session)
              .lean();

            if (targetLocked) {
              if (existing?.locked) {
                alreadyInState += 1;
                continue;
              }
              if (existing) {
                await this.sheetModel.updateOne(
                  { _id: existing._id },
                  {
                    $set: {
                      locked: true,
                      lockedBy: new Types.ObjectId(user._id),
                      lockedAt: new Date(),
                      lockReason: trimmedReason,
                    },
                    $inc: { revision: 1 },
                  },
                  { session },
                );
                affected += 1;
                await this.writeSheetAudit(
                  existing,
                  'LOCK',
                  user._id,
                  trimmedReason,
                  session,
                );
              } else {
                const slug = buildControlSheetSlug({
                  courseCode: course.code,
                  component,
                  academicYear: dto.academicYear,
                  semester: dto.semester,
                });
                const [created] = await this.sheetModel.create(
                  [
                    {
                      academicYear: dto.academicYear,
                      semester: dto.semester,
                      courseId: course._id,
                      courseCode: String(course.code).toUpperCase(),
                      slug,
                      component,
                      workflowState: 'DRAFT',
                      revision: 1,
                      locked: true,
                      lockedBy: new Types.ObjectId(user._id),
                      lockedAt: new Date(),
                      lockReason: trimmedReason,
                      createdBy: new Types.ObjectId(user._id),
                    },
                  ],
                  { session },
                );
                affected += 1;
                createdAndLocked += 1;
                await this.writeSheetAudit(
                  created,
                  'LOCK',
                  user._id,
                  trimmedReason,
                  session,
                );
              }
            } else {
              if (!existing || !existing.locked) {
                alreadyInState += 1;
                continue;
              }
              await this.sheetModel.updateOne(
                { _id: existing._id },
                {
                  $set: { locked: false },
                  $inc: { revision: 1 },
                  $unset: { lockedBy: '', lockedAt: '', lockReason: '' },
                },
                { session },
              );
              affected += 1;
              await this.writeSheetAudit(
                existing,
                'UNLOCK',
                user._id,
                trimmedReason,
                session,
              );
            }
          }
        }
      });
    } finally {
      await session.endSession();
    }

    return {
      locked: targetLocked,
      affected,
      createdAndLocked,
      alreadyInState,
      skippedDisabled,
    };
  }

  async updatePassThreshold(
    user: AuthenticatedUser,
    sheetId: string,
    passThreshold: number,
  ) {
    this.access.assertPermission(
      user,
      PERMISSIONS.CONTROL_SHEETS_PASS_THRESHOLD,
    );

    const { sheet } = await this.requireSheetInScope(user, sheetId);
    const rules = await this.schemes.requireEnabledComponent(
      String(sheet.courseId),
      sheet.academicYear,
      sheet.semester,
      sheet.component,
    );

    if (
      !Number.isFinite(passThreshold) ||
      passThreshold < 0 ||
      passThreshold > rules.max ||
      Math.abs(Math.round(passThreshold * 100) - passThreshold * 100) > 1e-6
    ) {
      throw new BadRequestException(
        `Pass threshold must be between 0 and ${rules.max}`,
      );
    }

    const updated = await this.sheetModel.updateOne(
      { _id: sheet._id, locked: { $ne: true } },
      { $set: { passThreshold } },
    );
    if (updated.matchedCount === 0) {
      throw new ConflictException({
        code: 'SHEET_LOCKED',
        message: 'Sheet is locked and cannot be edited',
      });
    }

    return this.getSheet(user, String(sheet._id));
  }

  async listAudit(
    user: AuthenticatedUser,
    sheetId: string,
    query: ControlAuditQueryDto,
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_AUDIT_VIEW);
    const { sheet } = await this.requireSheetInScope(user, sheetId);
    const { page, limit, skip } = buildPaginationOptions(query);
    const filter: Record<string, unknown> = {
      courseId: sheet.courseId,
      academicYear: sheet.academicYear,
      semester: sheet.semester,
    };
    if (query.studentId) filter.studentId = new Types.ObjectId(query.studentId);

    const [rows, total] = await Promise.all([
      this.auditModel
        .find(filter)
        .sort({ at: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.auditModel.countDocuments(filter),
    ]);
    const userIds = new Set<string>();
    for (const r of rows) {
      userIds.add(String(r.actorId));
      if (r.studentId) userIds.add(String(r.studentId));
    }
    const users = userIds.size
      ? await this.userModel
          .find({
            _id: { $in: [...userIds].map((i) => new Types.ObjectId(i)) },
          })
          .select('name nameAr role staffType titlePrefix studentCode')
          .lean()
      : [];
    const byId = new Map(users.map((u) => [String(u._id), u]));

    return createPaginatedResult(
      rows.map((r) => {
        const actor = byId.get(String(r.actorId));
        const student = r.studentId ? byId.get(String(r.studentId)) : undefined;
        return {
          id: String(r._id),
          action: r.action,
          source: r.source,
          importSource: r.importSource ?? null,
          component: r.component,
          oldValue: r.oldValue ?? null,
          newValue: r.newValue ?? null,
          reason: r.reason ?? null,
          at: r.at,
          actorName: actor ? (actor.nameAr ?? actor.name) : null,
          actorNameAr: actor ? formatStaffDisplayName(actor, 'ar') : undefined,
          actorNameEn: actor ? formatStaffDisplayName(actor, 'en') : undefined,
          studentCode: student?.studentCode ?? null,
          studentName: student ? (student.nameAr ?? student.name) : null,
        };
      }),
      total,
      page,
      limit,
    );
  }

  /** Sheet-level workflow stages and actor timeline for the Control table dialog. */
  async getWorkflowHistory(user: AuthenticatedUser, sheetId: string) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_AUDIT_VIEW);
    const { sheet, course } = await this.requireSheetInScope(user, sheetId);

    const workflowActions = [
      'SUBMIT',
      'SUBMIT_APPROVAL',
      'APPROVE',
      'RETURN',
      'REOPEN',
      'LOCK',
      'UNLOCK',
      'PUBLISH',
      'HIDE',
      'GRACE',
      'PETITION_APPROVE',
      'PETITION_REJECT',
      'PARTIAL_OPEN',
      'PARTIAL_ELIGIBILITY_SYNC',
      'PARTIAL_SUBMIT',
      'PARTIAL_SUBMIT_REVIEW',
      'PARTIAL_RETURN',
      'PARTIAL_APPROVE',
      'PARTIAL_CLOSE',
    ] as const;

    const [auditRows, firstEntryRow] = await Promise.all([
      this.auditModel
        .find({
          courseId: sheet.courseId,
          academicYear: sheet.academicYear,
          semester: sheet.semester,
          component: sheet.component,
          action: { $in: workflowActions },
        })
        .sort({ at: -1 })
        .limit(100)
        .lean(),
      this.auditModel
        .findOne({
          courseId: sheet.courseId,
          academicYear: sheet.academicYear,
          semester: sheet.semester,
          component: sheet.component,
          action: { $in: ['CREATE', 'UPDATE'] },
        })
        .sort({ at: -1 })
        .select('actorId at')
        .lean(),
    ]);

    const actorIds = new Set<string>();
    const toIdString = (
      value: string | Types.ObjectId | null | undefined,
    ): string | null => {
      if (!value) return null;
      return typeof value === 'string' ? value : value.toHexString();
    };
    const collectId = (value: string | Types.ObjectId | null | undefined) => {
      const str = toIdString(value);
      if (str && Types.ObjectId.isValid(str)) actorIds.add(str);
    };

    collectId(sheet.createdBy);
    collectId(sheet.submission?.submittedBy);
    collectId(sheet.reviewSubmission?.submittedBy);
    collectId(sheet.approvedBy);
    collectId(sheet.lockedBy);
    collectId(firstEntryRow?.actorId);
    for (const row of auditRows) collectId(row.actorId);

    const users = actorIds.size
      ? await this.userModel
          .find({
            _id: { $in: [...actorIds].map((id) => new Types.ObjectId(id)) },
          })
          .select('name nameAr role staffType titlePrefix')
          .lean()
      : [];

    const userById = new Map(users.map((u) => [String(u._id), u]));
    const formatActor = (value: string | Types.ObjectId | null | undefined) => {
      const str = toIdString(value);
      if (!str) return null;
      const u = userById.get(str);
      if (!u) return null;
      return {
        id: String(u._id),
        name: u.name ?? null,
        nameAr: (u as { nameAr?: string }).nameAr ?? null,
        role: (u as { role?: string }).role ?? null,
        staffType: (u as { staffType?: string }).staffType ?? null,
        titlePrefix: (u as { titlePrefix?: string }).titlePrefix ?? null,
      };
    };

    const latestByAction = new Map<string, (typeof auditRows)[number]>();
    for (const row of auditRows) {
      if (!latestByAction.has(row.action)) {
        latestByAction.set(row.action, row);
      }
    }

    const currentState = sheet.workflowState ?? 'DRAFT';
    const order: Record<string, number> = {
      DRAFT: 0,
      RETURNED: 0,
      IN_REVIEW: 1,
      PENDING_APPROVAL: 2,
      APPROVED: 3,
      PARTIAL_OPEN: 3,
    };
    const currentRank = order[currentState] ?? 0;

    const draftActor =
      formatActor(firstEntryRow?.actorId) ?? formatActor(sheet.createdBy);
    const draftAt =
      firstEntryRow?.at ?? (sheet as { createdAt?: Date }).createdAt ?? null;

    const submitAudit = latestByAction.get('SUBMIT');
    const reviewActor =
      formatActor(sheet.submission?.submittedBy) ??
      formatActor(submitAudit?.actorId);
    const reviewAt = sheet.submission?.submittedAt ?? submitAudit?.at ?? null;

    const approvalRequestAudit = latestByAction.get('SUBMIT_APPROVAL');
    const pendingApprovalActor =
      formatActor(sheet.reviewSubmission?.submittedBy) ??
      formatActor(approvalRequestAudit?.actorId);
    const pendingApprovalAt =
      sheet.reviewSubmission?.submittedAt ?? approvalRequestAudit?.at ?? null;

    const approveAudit = latestByAction.get('APPROVE');
    const approvedActor =
      formatActor(sheet.approvedBy) ?? formatActor(approveAudit?.actorId);
    const approvedAt = sheet.approvedAt ?? approveAudit?.at ?? null;

    const returnAudit = latestByAction.get('RETURN');

    const stages = [
      {
        key: 'DRAFT' as const,
        status:
          currentState === 'RETURNED'
            ? ('returned' as const)
            : currentRank > 0
              ? ('completed' as const)
              : ('active' as const),
        actor:
          currentState === 'RETURNED'
            ? (formatActor(returnAudit?.actorId) ?? draftActor)
            : draftActor,
        at:
          currentState === 'RETURNED'
            ? ((returnAudit?.at ?? draftAt)?.toISOString?.() ?? null)
            : draftAt
              ? new Date(draftAt).toISOString()
              : null,
        note:
          currentState === 'RETURNED'
            ? (sheet.reviewReason ?? returnAudit?.reason ?? null)
            : null,
      },
      {
        key: 'IN_REVIEW' as const,
        status:
          currentRank > 1
            ? ('completed' as const)
            : currentRank === 1
              ? ('active' as const)
              : ('pending' as const),
        actor: reviewActor,
        at: reviewAt ? new Date(reviewAt).toISOString() : null,
        note: submitAudit?.reason ?? null,
      },
      {
        key: 'PENDING_APPROVAL' as const,
        status:
          currentRank > 2
            ? ('completed' as const)
            : currentRank === 2
              ? ('active' as const)
              : ('pending' as const),
        actor: pendingApprovalActor,
        at: pendingApprovalAt
          ? new Date(pendingApprovalAt).toISOString()
          : null,
        note: approvalRequestAudit?.reason ?? null,
      },
      {
        key: 'APPROVED' as const,
        status:
          currentRank >= 3 ? ('completed' as const) : ('pending' as const),
        actor: approvedActor,
        at: approvedAt ? new Date(approvedAt).toISOString() : null,
        note: approveAudit?.reason ?? null,
      },
    ];

    const events: Array<{
      id: string;
      action: string;
      fromState: string | null;
      toState: string | null;
      actor: ReturnType<typeof formatActor>;
      reason: string | null;
      at: string;
    }> = auditRows.map((row) => {
      const oldVal = row.oldValue as { workflowState?: string } | null;
      const newVal = row.newValue as { workflowState?: string } | null;
      return {
        id: String(row._id),
        action: row.action,
        fromState: oldVal?.workflowState ?? null,
        toState: newVal?.workflowState ?? null,
        actor: formatActor(row.actorId),
        reason: row.reason ?? null,
        at: new Date(row.at).toISOString(),
      };
    });

    const createdAt = (sheet as { createdAt?: Date }).createdAt;
    if (sheet.createdBy && createdAt) {
      events.push({
        id: `opened-${String(sheet._id)}`,
        action: 'OPENED',
        fromState: null,
        toState: 'DRAFT',
        actor: formatActor(sheet.createdBy),
        reason: null,
        at: new Date(createdAt).toISOString(),
      });
    }

    return {
      sheetId: String(sheet._id),
      slug: sheet.slug ?? null,
      courseCode: course.code,
      courseName: course.name,
      courseNameAr: course.nameAr ?? null,
      courseNameEn: course.nameEn ?? null,
      component: sheet.component,
      academicYear: sheet.academicYear,
      semester: sheet.semester,
      workflowState: currentState,
      locked: Boolean(sheet.locked),
      lockedBy: formatActor(sheet.lockedBy),
      lockedAt: sheet.lockedAt ? new Date(sheet.lockedAt).toISOString() : null,
      lockReason: sheet.lockReason ?? null,
      reviewReason: sheet.reviewReason ?? null,
      stages,
      events,
    };
  }

  /** Students with an approved registration containing the course for the term. */
  async getRosterStudentIds(
    courseCode: string,
    academicYear: string,
    semester: string,
    studentIds?: Types.ObjectId[],
    session?: ClientSession,
    includeArchived = false,
  ): Promise<Set<string>> {
    const code = String(courseCode).toUpperCase();
    const rows = await this.registrationModel
      .find({
        academicYear,
        semester,
        status: 'approved',
        courses: { $in: [code, courseCode] },
        ...(studentIds ? { studentId: { $in: studentIds } } : {}),
      } as QueryFilter<CourseRegistrationDocument>)
      .select('studentId -_id')
      .session(session ?? null)
      .batchSize(500)
      .lean();
    const roster = new Set(rows.map((r) => String(r.studentId)));
    if (!includeArchived && roster.size) {
      const cancelled = await getCancelledControlStudents(
        this.registrationModel.db,
        rows.map(({ studentId }) => studentId),
        session,
      );
      for (const id of cancelled) roster.delete(id);
    }
    return roster;
  }

  async requireSheetInScope(user: AuthenticatedUser, idOrSlug: string) {
    let sheet = Types.ObjectId.isValid(idOrSlug)
      ? await this.sheetModel.findById(idOrSlug).lean()
      : null;
    if (!sheet) {
      const parsed = parseControlSheetSlug(idOrSlug);
      sheet = await this.sheetModel
        .findOne(
          parsed
            ? {
                $or: [
                  { slug: idOrSlug.toLowerCase() },
                  {
                    courseCode: parsed.courseCode,
                    component: parsed.component,
                    academicYear: parsed.academicYear,
                    semester: parsed.semester,
                  },
                ],
              }
            : { slug: idOrSlug.toLowerCase() },
        )
        .lean();
    }
    if (!sheet) throw new NotFoundException('Sheet not found');
    const course = await this.requireCourse(String(sheet.courseId));
    await this.access.assertCourseScope(
      user,
      course,
      sheet.academicYear,
      sheet.semester,
    );
    return { sheet, course };
  }

  private async requireCourse(courseId: string) {
    const course = await this.courseModel.findById(courseId).lean();
    if (!course) throw new NotFoundException('Course not found');
    return course;
  }

  private async writeSheetAudit(
    sheet: {
      _id: Types.ObjectId;
      courseId: Types.ObjectId;
      academicYear: string;
      semester: string;
      component: string;
    },
    action: 'LOCK' | 'UNLOCK',
    actorId: string,
    reason?: string,
    session?: ClientSession,
  ) {
    await this.auditModel.create(
      [
        {
          sheetId: sheet._id,
          courseId: sheet.courseId,
          academicYear: sheet.academicYear,
          semester: sheet.semester,
          component: sheet.component,
          action,
          source: 'GRID',
          actorId: new Types.ObjectId(actorId),
          reason: reason?.trim() || undefined,
        },
      ],
      { session },
    );
  }
}
