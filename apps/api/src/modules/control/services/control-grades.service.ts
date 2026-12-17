import { controlImportWorkflow } from '../utils/control-import-workflow.util';
import { IC_CARRIED_LOCKED_MESSAGE } from '../utils/attempt-errors.util';
import {
  StudentProfile,
  StudentProfileDocument,
} from '../../students/schemas/student-profile.schema';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { createHash } from 'node:crypto';
import { controlRegistrations } from '../../registrations/utils/control-withdrawal.util';
import { RealtimeBus } from '../../../core/realtime/realtime-bus.service';
import {
  CONTROL_RESTRICTED_STATES,
  CONTROL_MIDTERM_STATES,
  CONTROL_PARTIAL_REENTRY_STATUSES,
  CONTROL_SCORELESS_STATES,
  PERMISSIONS,
  calculateGradeScale,
  validateMark,
  type ControlSchemeComponent,
  type GradeStatus,
} from '@student-portal/shared';
import type { AuthenticatedUser } from '../../auth/types/authenticated-request';
import { Course, CourseDocument } from '../../courses/schemas/course.schema';
import { Grade, GradeDocument } from '../../grades/schemas/grade.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  ControlSheet,
  ControlSheetDocument,
} from '../schemas/control-sheet.schema';
import {
  GradeAuditLog,
  GradeAuditLogDocument,
  type GradeAuditAction,
  type GradeAuditSnapshot,
} from '../schemas/grade-audit-log.schema';
import type {
  ControlImportProvenance,
  ControlImportRowReference,
} from '../schemas/control-import.schema';
import type { ApplyChangesDto, GradeChangeDto } from '../dto/control.dto';
import {
  ControlAccessService,
  isFacultyGradeEntry,
} from './control-access.service';
import { ControlSheetsService } from './control-sheets.service';
import { GradingSchemeService } from './grading-scheme.service';
import {
  numericControlEntry,
  toControlEntry,
  type ControlEntry,
} from '../utils/control-entry.util';

export type ChangeResultCode = 'ok' | 'invalid' | 'conflict' | 'forbidden';

export interface ChangeResult {
  opId: string;
  studentId: string;
  result: ChangeResultCode;
  /** Machine-readable reason for non-ok results. */
  code?: string;
  message?: string;
  /** True when the same opId was already applied and nothing changed. */
  duplicate?: boolean;
  /** The cell's state after this call (null when cleared). */
  entry?: ControlEntry | null;
  /** On conflict: the value currently stored, for "theirs / yours" resolution. */
  current?: ControlEntry | null;
}

const RESTRICTED = CONTROL_RESTRICTED_STATES as readonly string[];
const SCORELESS = CONTROL_SCORELESS_STATES as readonly string[];
const round2 = (n: number) => Math.round(n * 100) / 100;

type GradeLean = Grade & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

type ExistingMark = Pick<
  GradeLean,
  | 'grade'
  | 'status'
  | 'rev'
  | 'cleared'
  | 'isPublished'
  | 'controlApprovedRev'
  | 'controlApprovedStatus'
  | 'createdAt'
  | 'updatedAt'
  | 'attendanceMark'
  | 'quizzesMark'
> & {
  studentId: Types.ObjectId | string;
  carriedFrom?: ControlEntry['carriedFrom'];
};

interface ImportReceipt {
  results: ChangeResult[];
  summary: Record<ChangeResultCode, number>;
  previousRevision: number;
  revision: number;
  confirmedBy: string;
  confirmedAt: string;
}

@Injectable()
export class ControlGradesService {
  constructor(
    @InjectModel(Grade.name) private readonly gradeModel: Model<GradeDocument>,
    @InjectModel(Course.name)
    private readonly courseModel: Model<CourseDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(ControlSheet.name)
    private readonly sheetModel: Model<ControlSheetDocument>,
    @InjectModel(GradeAuditLog.name)
    private readonly auditModel: Model<GradeAuditLogDocument>,
    private readonly access: ControlAccessService,
    private readonly sheets: ControlSheetsService,
    private readonly schemes: GradingSchemeService,
    @InjectModel(StudentProfile.name)
    private readonly profiles: Model<StudentProfileDocument>,
    @Optional() private readonly realtime?: RealtimeBus,
  ) {}

  /**
   * The single write path for Control. Rows succeed or fail independently so a
   * bad cell never loses the others; every applied change gets an audit row.
   */
  async applyChanges(
    user: AuthenticatedUser,
    sheetId: string,
    dto: ApplyChangesDto,
    source: 'GRID' | 'XLSX' = 'GRID',
    importContext?: {
      batchId: string;
      revision: number;
      schemeVersion: number;
      workflow?: string;
      provenance?: ControlImportProvenance;
      rows?: ControlImportRowReference[];
    },
  ) {
    if (
      !Types.ObjectId.isValid(sheetId) ||
      String(new Types.ObjectId(sheetId)) !== sheetId
    ) {
      const { sheet } = await this.sheets.requireSheetInScope(user, sheetId);
      sheetId = String(sheet._id);
    }
    const session = await this.gradeModel.db.startSession();
    try {
      const committed = await session.withTransaction(async () => {
        if (importContext) {
          const completed = await this.gradeModel.db
            .collection<{ result?: ImportReceipt }>('control_import_batches')
            .findOne(
              {
                _id: new Types.ObjectId(importContext.batchId),
                sheetId: new Types.ObjectId(sheetId),
                actorId: new Types.ObjectId(user._id),
                result: { $exists: true },
              },
              { session, projection: { result: 1 } },
            );
          if (completed?.result)
            return { result: completed.result, changed: false };
          const sheet = await this.sheetModel
            .findById(sheetId)
            .session(session)
            .lean();
          const scheme = sheet
            ? await this.schemes.getScheme(
                String(sheet.courseId),
                sheet.academicYear,
                sheet.semester,
                session,
              )
            : null;
          if (
            !sheet ||
            (importContext.workflow
              ? controlImportWorkflow(sheet) !== importContext.workflow
              : (sheet.revision ?? 0) !== importContext.revision) ||
            scheme?.version !== importContext.schemeVersion
          )
            throw new ConflictException('PREVIEW_STALE');
        }
        const result = await this.applyInTransaction(
          user,
          sheetId,
          dto,
          source,
          session,
          importContext,
        );
        const changed = result.revision !== result.previousRevision;
        if (importContext) {
          const receipt = {
            ...result,
            confirmedBy: user.name,
            confirmedAt: new Date().toISOString(),
          };
          await this.gradeModel.db
            .collection('control_import_batches')
            .updateOne(
              { _id: new Types.ObjectId(importContext.batchId) },
              { $set: { result: receipt } },
              { session },
            );
          return { result: receipt, changed };
        }
        return { result, changed };
      });
      if (committed.changed) this.realtime?.publish(`control-sheet:${sheetId}`);
      return committed.result;
    } finally {
      await session.endSession();
    }
  }

  private async applyInTransaction(
    user: AuthenticatedUser,
    sheetId: string,
    dto: ApplyChangesDto,
    source: 'GRID' | 'XLSX',
    session: ClientSession,
    importContext?: {
      provenance?: ControlImportProvenance;
      rows?: ControlImportRowReference[];
    },
  ) {
    const caps = this.access.getCapabilities(user);

    const sheet = await this.sheetModel
      .findById(sheetId)
      .session(session)
      .lean();
    if (!sheet) throw new NotFoundException('Sheet not found');
    if (sheet.courseworkRunId)
      throw new ConflictException('COURSEWORK_RUN_ACTIVE');
    const numericOnly = isFacultyGradeEntry(user, sheet);
    const isPartialOpen = sheet.workflowState === 'PARTIAL_OPEN';
    const partialPhase = sheet.partialCycle?.phase;
    // A withdrawal request never mutates marks or reopens a published sheet.
    const approvedWithdrawal =
      source === 'GRID' &&
      sheet.component === 'final' &&
      sheet.workflowState === 'APPROVED' &&
      dto.changes.length > 0 &&
      dto.changes.every((change) => change.withdrawalRequested === true);
    this.access.assertPermission(
      user,
      approvedWithdrawal ||
        sheet.workflowState === 'IN_REVIEW' ||
        (isPartialOpen && partialPhase === 'IN_REVIEW')
        ? PERMISSIONS.CONTROL_GRADES_REVIEW_EDIT
        : PERMISSIONS.CONTROL_GRADES_ENTER,
    );
    const course = await this.courseModel.findById(sheet.courseId).lean();
    if (!course) throw new NotFoundException('Course not found');
    await this.access.assertCourseScope(
      user,
      course,
      sheet.academicYear,
      sheet.semester,
    );
    await this.access.assertCourseGradeWrite(user, sheet.courseId, sheet);
    if (isPartialOpen) {
      if (
        sheet.locked ||
        !sheet.partialCycle ||
        !['EDITING', 'RETURNED', 'IN_REVIEW'].includes(sheet.partialCycle.phase)
      ) {
        throw new ConflictException({
          code: 'PARTIAL_PENDING_APPROVAL',
          message:
            'Partial entry is awaiting approval and cannot be edited / الرصد الجزئي بانتظار الاعتماد أو مقفل',
        });
      }
    } else if (
      sheet.locked ||
      (!approvedWithdrawal &&
        !['DRAFT', 'RETURNED', 'IN_REVIEW'].includes(
          sheet.workflowState ?? 'DRAFT',
        ))
    ) {
      throw new ConflictException({
        code: 'SHEET_LOCKED',
        message: 'Sheet is locked and cannot be edited',
      });
    }
    const rules = await this.schemes.requireEnabledComponent(
      String(sheet.courseId),
      sheet.academicYear,
      sheet.semester,
      sheet.component,
      session,
    );

    const studentObjectIds = [
      ...new Set(dto.changes.map((c) => c.studentId)),
    ].map((id) => new Types.ObjectId(id));
    const baseFilter = {
      courseId: sheet.courseId,
      academicYear: sheet.academicYear,
      semester: sheet.semester,
      examType: sheet.component,
    };

    // A MongoDB session must not execute concurrent operations inside a transaction.
    const students = await this.userModel
      .find({ _id: { $in: studentObjectIds }, role: 'student' })
      .select('studentCode')
      .lean();
    const existingDocs = await this.gradeModel
      .find({ ...baseFilter, studentId: { $in: studentObjectIds } })
      .session(session)
      .lean<GradeLean[]>();
    const rosterIds = await this.sheets.getRosterStudentIds(
      course.code,
      sheet.academicYear,
      sheet.semester,
      studentObjectIds,
      session,
    );
    const heldProfiles = await this.profiles
      .find({ userId: { $in: studentObjectIds }, isBlocked: true })
      .select('userId')
      .session(session)
      .lean();
    const heldIds = new Set(
      heldProfiles.map((profile) => String(profile.userId)),
    );
    const priorOps = await this.auditModel
      .find({ opId: { $in: dto.changes.map((c) => c.opId) } })
      .select('opId payloadHash actorId sheetId')
      .session(session)
      .lean();
    const activeScheme =
      dto.expectedSchemeVersion !== undefined
        ? await this.schemes.getScheme(
            String(sheet.courseId),
            sheet.academicYear,
            sheet.semester,
            session,
          )
        : null;
    if (
      dto.expectedSchemeVersion !== undefined &&
      activeScheme?.version !== dto.expectedSchemeVersion
    ) {
      throw new ConflictException({
        code: 'SCHEME_CHANGED',
        message:
          'The grading scheme changed; refresh and review your draft before retrying',
      });
    }

    const studentById = new Map(students.map((s) => [String(s._id), s]));
    const docByStudent = new Map(
      existingDocs.map((d) => [String(d.studentId), d]),
    );
    const appliedOps = new Map(priorOps.map((o) => [o.opId, o]));
    const seenStudents = new Set<string>();
    const seenOperations = new Set<string>();
    const withdrawalRegistrations =
      sheet.component === 'final'
        ? await controlRegistrations(this.gradeModel.db)
            .find(
              {
                studentId: { $in: studentObjectIds },
                academicYear: sheet.academicYear,
                semester: sheet.semester,
                status: 'approved',
              },
              {
                session,
                projection: { studentId: 1, courses: 1, controlWithdrawals: 1 },
              },
            )
            .toArray()
        : [];
    const registrationByStudent = new Map(
      withdrawalRegistrations.map((registration) => [
        String(registration.studentId),
        registration,
      ]),
    );
    let requestedWithdrawal = false;
    const partialAllowedSet = isPartialOpen
      ? new Set(sheet.partialCycle?.allowedStudentIds ?? [])
      : null;

    const results: ChangeResult[] = [];
    const auditRows: Array<Record<string, unknown>> = [];
    const importRowsByOperation = new Map(
      importContext?.rows?.map((row) => [row.opId, row]),
    );

    for (const change of dto.changes) {
      const base = { opId: change.opId, studentId: change.studentId };
      if (seenOperations.has(change.opId)) {
        results.push({
          ...base,
          result: 'invalid',
          code: 'duplicate_operation_id',
          message: 'Operation IDs must be unique within a batch',
        });
        continue;
      }
      seenOperations.add(change.opId);

      const payloadHash = createHash('sha256')
        .update(
          JSON.stringify({
            sheetId,
            actorId: user._id,
            source,
            studentId: change.studentId,
            score: change.score ?? null,
            status: change.status ?? null,
            ...(change.withdrawalRequested
              ? {
                  withdrawalRequested: true,
                  ...(change.withdrawalKind === 'military'
                    ? { withdrawalKind: 'military' }
                    : {}),
                }
              : {}),
            expectedRev: change.expectedRev,
            attendanceMark: change.attendanceMark ?? null,
            quizzesMark: change.quizzesMark ?? null,
            reason: change.reason ?? dto.reason,
          }),
        )
        .digest('hex');
      const prior = appliedOps.get(change.opId);
      if (
        prior &&
        (prior.payloadHash !== payloadHash ||
          String(prior.actorId) !== user._id ||
          String(prior.sheetId) !== sheetId)
      ) {
        results.push({
          ...base,
          result: 'invalid',
          code: 'op_id_reused',
          message: 'Operation ID belongs to a different request',
        });
        continue;
      }
      if (prior) {
        results.push({
          ...base,
          result: 'ok',
          duplicate: true,
          entry: toControlEntry(docByStudent.get(change.studentId)),
        });
        continue;
      }
      if (seenStudents.has(change.studentId)) {
        results.push({
          ...base,
          result: 'invalid',
          code: 'duplicate_student_in_batch',
          message: 'Student appears more than once in the same batch',
        });
        continue;
      }
      seenStudents.add(change.studentId);

      const student = studentById.get(change.studentId);
      const existing = docByStudent.get(change.studentId);
      const registration = registrationByStudent.get(change.studentId);
      const withdrawals = registration?.controlWithdrawals ?? [];
      const pending = withdrawals.some(
        (request) =>
          request.courseId.equals(sheet.courseId) &&
          request.state === 'pending',
      );
      if (change.withdrawalKind && !change.withdrawalRequested) {
        results.push({
          ...base,
          result: 'invalid',
          code: 'withdrawal_not_allowed',
          message: 'The withdrawal kind requires a withdrawal request',
        });
        continue;
      }
      if (change.withdrawalRequested) {
        const priorWithdrawal = withdrawals.find(
          (request) => request.operationId === change.opId,
        );
        if (priorWithdrawal) {
          results.push(
            priorWithdrawal.courseId.equals(sheet.courseId) &&
              priorWithdrawal.requestedBy.toString() === user._id &&
              (priorWithdrawal.kind ?? 'standard') ===
                (change.withdrawalKind ?? 'standard')
              ? {
                  ...base,
                  result: 'ok',
                  duplicate: true,
                  entry: toControlEntry(existing),
                }
              : {
                  ...base,
                  result: 'invalid',
                  code: 'op_id_reused',
                  message: 'Operation ID belongs to a different request',
                },
          );
          continue;
        }
        if (
          sheet.component !== 'final' ||
          numericOnly ||
          !caps.canManageStates ||
          isPartialOpen
        ) {
          results.push({
            ...base,
            result: 'forbidden',
            code: 'withdrawal_not_allowed',
            message:
              'Withdrawal requests require an editable final sheet and state management permission',
          });
          continue;
        }
        if (
          change.score != null ||
          change.status != null ||
          change.attendanceMark != null ||
          change.quizzesMark != null
        ) {
          results.push({
            ...base,
            result: 'invalid',
            code: 'score_not_allowed',
            message: 'A withdrawal request carries no mark',
          });
          continue;
        }
        if (
          !registration ||
          !student ||
          !rosterIds.has(change.studentId) ||
          pending ||
          (existing?.rev ?? 0) !== change.expectedRev
        ) {
          results.push({
            ...base,
            result: 'conflict',
            code: 'withdrawal_stale',
            message:
              'Refresh the registration and the final mark before requesting withdrawal',
          });
          continue;
        }
        const requestedAt = new Date();
        const update = await controlRegistrations(this.gradeModel.db).updateOne(
          { _id: registration._id, courses: registration.courses },
          {
            $push: {
              controlWithdrawals: {
                requestId: new Types.ObjectId(),
                courseId: sheet.courseId,
                courseCode: course.code,
                courseName: course.name,
                studentCode: student.studentCode ?? '',
                creditHours: course.creditHours || 3,
                state: 'pending',
                kind: change.withdrawalKind ?? 'standard',
                operationId: change.opId,
                requestedBy: new Types.ObjectId(user._id),
                requestedAt,
                reason: (change.reason ?? dto.reason)?.trim() || undefined,
              },
            },
            $set: { lastEditedAt: requestedAt },
          },
          { session },
        );
        if (!update.matchedCount)
          throw new ConflictException('REGISTRATION_CHANGED');
        requestedWithdrawal = true;
        results.push({
          ...base,
          result: 'ok',
          entry: toControlEntry(existing),
        });
        continue;
      }
      if (pending) {
        results.push({
          ...base,
          result: 'conflict',
          code: 'withdrawal_pending',
          message: 'This student has a pending withdrawal request',
        });
        continue;
      }
      const plan = planControlEntry(change, dto.reason, {
        rules,
        caps,
        existing,
        inRoster: rosterIds.has(change.studentId),
        studentExists: Boolean(student),
        tuitionBlocked: heldIds.has(change.studentId),
        partialAllowed: partialAllowedSet?.has(change.studentId) ?? null,
        numericOnly,
        protectApproved: source === 'XLSX',
        previousApprovalAt: sheet.approvedAt,
      });
      if (plan.kind === 'reject') {
        results.push({ ...base, ...plan.result });
        continue;
      }
      if (plan.kind === 'noop') {
        results.push({
          ...base,
          result: 'ok',
          entry: toControlEntry(existing),
        });
        continue;
      }

      const filter = { ...baseFilter, studentId: student!._id };
      const outcome = await this.persist({
        plan,
        change,
        filter,
        studentCode: student!.studentCode ?? '',
        course,
        rules,
        actorId: user._id,
        hasExisting: Boolean(existing),
        approvedStatus:
          existing?.controlApprovedStatus ??
          (typeof existing?.controlApprovedRev === 'number'
            ? existing.status
            : undefined),
        session,
      });

      if (outcome.kind === 'conflict') {
        const current = await this.gradeModel.findOne(filter).lean<GradeLean>();
        results.push({
          ...base,
          result: 'conflict',
          code: 'rev_mismatch',
          message: 'The value was changed by someone else',
          current: toControlEntry(current),
        });
        continue;
      }

      const action: GradeAuditAction = plan.clear
        ? 'CLEAR'
        : existing
          ? 'UPDATE'
          : 'CREATE';
      const after = outcome.doc;
      auditRows.push({
        sheetId: sheet._id,
        gradeId: existing?._id ?? after?._id,
        studentId: student!._id,
        courseId: sheet.courseId,
        academicYear: sheet.academicYear,
        semester: sheet.semester,
        component: sheet.component,
        action,
        source,
        oldValue: this.snapshot(existing),
        newValue: this.snapshot(after),
        actorId: new Types.ObjectId(user._id),
        reason: plan.reason,
        opId: change.opId,
        payloadHash,
        ...(importContext?.provenance
          ? {
              importSource: {
                ...importContext.provenance,
                sourceRow: importRowsByOperation.get(change.opId)?.sourceRow,
              },
            }
          : {}),
        at: new Date(),
      });
      results.push({ ...base, result: 'ok', entry: toControlEntry(after) });
    }

    if (auditRows.length > 0 || requestedWithdrawal) {
      // Every edit and transition writes the same sheet document. Concurrent
      // lock/review/entry transactions therefore conflict instead of passing a stale check.
      const sheetUpdateFilter = isPartialOpen
        ? {
            _id: sheet._id,
            locked: false,
            workflowState: 'PARTIAL_OPEN' as const,
            'partialCycle.cycleId': sheet.partialCycle!.cycleId,
            'partialCycle.phase': partialPhase,
          }
        : {
            _id: sheet._id,
            locked: false,
            $or: [
              { workflowState: sheet.workflowState ?? 'DRAFT' },
              { workflowState: { $exists: false } },
            ],
          };
      const sheetIncrement = isPartialOpen
        ? { $inc: { revision: 1, 'partialCycle.revision': 1 } }
        : { $inc: { revision: 1 } };
      const touched = await this.sheetModel.updateOne(
        sheetUpdateFilter,
        sheetIncrement,
        { session },
      );
      if (touched.matchedCount !== 1)
        throw new ConflictException('SHEET_NOT_EDITABLE');
      if (auditRows.length) {
        await this.auditModel.insertMany(auditRows, { session, ordered: true });
        await this.schemes.freeze(
          String(sheet.courseId),
          sheet.academicYear,
          sheet.semester,
          session,
        );
      }
    }
    const summary = { ok: 0, invalid: 0, conflict: 0, forbidden: 0 };
    for (const r of results) summary[r.result] += 1;
    const previousRevision = sheet.revision ?? 0;
    return {
      results:
        numericOnly || sheet.component === 'coursework'
          ? results.map((result) => ({
              ...result,
              ...(result.entry
                ? { entry: numericControlEntry(result.entry) }
                : {}),
              ...(result.current
                ? { current: numericControlEntry(result.current) }
                : {}),
            }))
          : results,
      summary,
      previousRevision,
      revision:
        previousRevision + Number(auditRows.length > 0 || requestedWithdrawal),
    };
  }

  private snapshot(
    doc: GradeLean | null | undefined,
  ): GradeAuditSnapshot | null {
    const entry = toControlEntry(doc);
    if (!entry) return null;
    return {
      score: entry.score,
      status: entry.status,
      isPublished: entry.isPublished,
      rev: entry.rev,
      attendanceMark: doc?.attendanceMark,
      quizzesMark: doc?.quizzesMark,
    };
  }

  private async persist(args: {
    plan: {
      clear: boolean;
      status: GradeStatus | null;
      score: number | null;
      reason: string | undefined;
    };
    change: GradeChangeDto;
    filter: Record<string, unknown>;
    studentCode: string;
    course: {
      _id: Types.ObjectId;
      code: string;
      name: string;
      nameAr?: string;
      nameEn?: string;
    };
    rules: ControlSchemeComponent;
    actorId: string;
    hasExisting: boolean;
    approvedStatus?: GradeStatus;
    session: ClientSession;
  }): Promise<{ kind: 'ok'; doc: GradeLean | null } | { kind: 'conflict' }> {
    const { plan, change, filter, rules } = args;
    const revFilter =
      change.expectedRev === 0
        ? { rev: { $in: [0, null] } }
        : { rev: change.expectedRev };

    if (plan.clear) {
      const removed = await this.gradeModel
        .findOneAndUpdate(
          { ...filter, ...revFilter },
          {
            $set: {
              cleared: true,
              isPublished: false,
              ...(args.approvedStatus
                ? { controlApprovedStatus: args.approvedStatus }
                : {}),
              controlManaged: true,
              updatedBy: new Types.ObjectId(args.actorId),
            },
            $inc: { rev: 1 },
            $unset: {
              controlApprovedRev: '',
              attendanceMark: '',
              quizzesMark: '',
              grace: '',
              courseworkCalculation: '',
            },
          },
          { new: true, session: args.session },
        )
        .lean<GradeLean>();
      return removed ? { kind: 'ok', doc: removed } : { kind: 'conflict' };
    }

    const status = plan.status as GradeStatus;
    const grade = plan.score ?? 0;
    const percentage =
      rules.max > 0 && plan.score !== null
        ? round2((grade / rules.max) * 100)
        : 0;
    const scale = calculateGradeScale(percentage, status);
    const data = {
      studentId: filter.studentId,
      studentCode: args.studentCode,
      courseId: args.course._id,
      courseCode: args.course.code,
      courseName: args.course.name,
      courseNameAr: args.course.nameAr,
      courseNameEn: args.course.nameEn || args.course.name,
      examType: rules.key,
      grade,
      maxGrade: rules.max,
      percentage,
      letterGrade: scale.letter,
      gradePoints: scale.points,
      status,
      academicYear: filter.academicYear,
      semester: filter.semester,
      updatedBy: new Types.ObjectId(args.actorId),
      controlManaged: true,
      cleared: false,
      isPublished: false,
      ...(args.approvedStatus
        ? { controlApprovedStatus: args.approvedStatus }
        : {}),
    };

    try {
      const doc = await this.gradeModel
        .findOneAndUpdate(
          { ...filter, ...revFilter },
          {
            $set: data,
            $inc: { rev: 1 },
            // Control never publishes: new records stay hidden until the
            // existing Grades module publishes them.
            $unset: {
              controlApprovedRev: '',
              ...(rules.key === 'coursework'
                ? {
                    attendanceMark: '',
                    quizzesMark: '',
                    courseworkCalculation: '',
                  }
                : {}),
            },
          },
          {
            upsert: !args.hasExisting && change.expectedRev === 0,
            new: true,
            session: args.session,
          },
        )
        .lean<GradeLean>();
      return doc ? { kind: 'ok', doc } : { kind: 'conflict' };
    } catch (error) {
      // Upsert collided with the unique index: a record with a higher rev exists.
      if ((error as { code?: number })?.code === 11000) {
        throw new ConflictException(
          'Concurrent entry; refresh the sheet and retry',
        );
      }
      throw error;
    }
  }
}

export function planControlEntry(
  change: GradeChangeDto,
  batchReason: string | undefined,
  ctx: {
    rules: ControlSchemeComponent;
    caps: ReturnType<ControlAccessService['getCapabilities']>;
    existing: ExistingMark | undefined;
    studentExists: boolean;
    tuitionBlocked: boolean;
    partialAllowed: boolean | null;
    numericOnly?: boolean;
    protectApproved: boolean;
    previousApprovalAt?: Date | null;
    inRoster: boolean;
  },
):
  | { kind: 'reject'; result: Omit<ChangeResult, 'opId' | 'studentId'> }
  | { kind: 'noop' }
  | {
      kind: 'write';
      clear: boolean;
      status: GradeStatus | null;
      score: number | null;
      reason: string | undefined;
    } {
  const reject = (result: ChangeResultCode, code: string, message: string) => ({
    kind: 'reject' as const,
    result: { result, code, message },
  });
  const { rules, caps, existing } = ctx;
  const canReenter = Boolean(
    ctx.partialAllowed &&
    existing &&
    !existing.cleared &&
    CONTROL_PARTIAL_REENTRY_STATUSES.includes(existing.status),
  );
  if (ctx.protectApproved) {
    if (ctx.tuitionBlocked)
      return reject(
        'forbidden',
        'tuition_blocked',
        'Grade entry is locked while the student has a tuition hold',
      );
    const approvedStatus =
      existing?.controlApprovedStatus ??
      (existing && typeof existing.controlApprovedRev === 'number'
        ? existing.status
        : undefined);
    // Older reopened sheets can have an approval date but no approval revision on the mark.
    const predatesApproval = Boolean(
      existing &&
      !existing.cleared &&
      ctx.previousApprovalAt &&
      (!existing.createdAt || existing.createdAt <= ctx.previousApprovalAt),
    );
    const partialException =
      ctx.partialAllowed &&
      (approvedStatus
        ? CONTROL_PARTIAL_REENTRY_STATUSES.includes(approvedStatus)
        : canReenter);
    if (
      (approvedStatus || predatesApproval || existing?.isPublished) &&
      !partialException
    )
      return reject(
        'forbidden',
        'approved_mark_requires_petition',
        existing?.controlApprovedRev === (existing?.rev ?? 0)
          ? 'This grade was approved. Submit a grade petition to change it.'
          : 'This grade was previously approved. Submit a grade petition once the sheet is approved.',
      );
  }

  if (ctx.partialAllowed === false)
    return reject(
      'forbidden',
      'not_in_partial_cycle',
      'Student is not included in the active partial entry cycle',
    );
  if (
    ctx.partialAllowed &&
    existing &&
    !existing.cleared &&
    typeof existing.controlApprovedRev === 'number' &&
    existing.controlApprovedRev === (existing.rev ?? 0) &&
    !canReenter
  )
    return reject(
      'forbidden',
      'grade_already_approved',
      'Approved grades cannot be edited during partial entry',
    );
  if (ctx.tuitionBlocked)
    return reject(
      'forbidden',
      'tuition_blocked',
      'Grade entry is locked while the student has a tuition hold',
    );
  if ((existing?.rev ?? 0) !== change.expectedRev)
    return {
      kind: 'reject',
      result: {
        result: 'conflict',
        code: 'rev_mismatch',
        current: toControlEntry(existing),
      },
    };
  if (!ctx.studentExists)
    return reject('invalid', 'student_not_found', 'Student not found');

  if (existing?.carriedFrom && rules.key !== 'final')
    return reject('forbidden', 'ic_carried_locked', IC_CARRIED_LOCKED_MESSAGE);
  const hasScore = change.score !== undefined && change.score !== null;
  const status: GradeStatus | null =
    change.status ?? (hasScore ? 'present' : null);
  const reason = (change.reason ?? batchReason)?.trim() || undefined;
  if (status === 'withdrawn')
    return reject(
      'invalid',
      'final_status',
      'Submit a withdrawal request from the final sheet',
    );
  if (
    (rules.key === 'coursework' || ctx.numericOnly) &&
    status !== null &&
    status !== 'present'
  )
    return reject(
      'forbidden',
      'numeric_grade_only',
      'This sheet only accepts numeric grades',
    );

  if (
    rules.key === 'midterm' &&
    status &&
    !(CONTROL_MIDTERM_STATES as readonly string[]).includes(status)
  ) {
    return reject(
      'invalid',
      'midterm_status',
      'Midterm accepts present, absent, banned or excused only',
    );
  }

  if (
    rules.key === 'final' &&
    status === 'excused' &&
    existing?.status !== 'excused'
  )
    return reject(
      'invalid',
      'final_status',
      'Use the final withdrawal request to withdraw from the course',
    );

  if (status === null) {
    if (!existing) return { kind: 'noop' };
  } else if (SCORELESS.includes(status)) {
    if (hasScore) {
      return reject(
        'invalid',
        'score_not_allowed',
        'This state carries no mark',
      );
    }
  } else {
    // present / withheld need a valid mark.
    if (!hasScore) {
      return reject('invalid', 'score_required', 'A mark is required');
    }
    const error = validateMark(change.score as number, rules);
    if (error) {
      return reject('invalid', error, `Invalid mark: ${error}`);
    }
  }

  if (
    (status && RESTRICTED.includes(status)) ||
    (existing?.status && RESTRICTED.includes(existing.status))
  ) {
    const completesPartialExam =
      ctx.numericOnly &&
      ctx.partialAllowed &&
      canReenter &&
      (existing?.status === 'absent' ||
        (rules.key === 'midterm' && existing?.status === 'excused')) &&
      status === 'present' &&
      hasScore;
    if ((ctx.numericOnly || !caps.canManageStates) && !completesPartialExam) {
      return reject(
        'forbidden',
        'states_permission',
        'Setting this state requires control.states.manage',
      );
    }
  }

  if (existing?.isPublished && !canReenter) {
    return reject(
      'forbidden',
      'unpublish_required',
      'Hide results on the Grades page and reopen the sheet before editing published marks',
    );
  }
  if (status !== null && !ctx.inRoster) {
    return reject(
      'invalid',
      'not_in_roster',
      'Student has no approved registration for this course and term',
    );
  }

  const score =
    status && !SCORELESS.includes(status)
      ? round2(change.score as number)
      : null;
  if (
    existing &&
    !existing.cleared &&
    status !== null &&
    existing.status === status &&
    (SCORELESS.includes(status) || existing.grade === score)
  ) {
    return { kind: 'noop' };
  }

  return { kind: 'write', clear: status === null, status, score, reason };
}
