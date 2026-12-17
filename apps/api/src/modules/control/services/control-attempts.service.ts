import type { IcTransfersQueryDto } from '../dto/control.dto';
import {
  attemptOrder,
  type AttemptMark,
} from '../utils/attempt-comparison.util';
import { attemptConflict } from '../utils/attempt-errors.util';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import {
  PERMISSIONS,
  validateMark,
  CONTROL_SCORELESS_STATES,
} from '@student-portal/shared';
import type { AuthenticatedUser } from '../../auth/types/authenticated-request';
import { Grade, type GradeDocument } from '../../grades/schemas/grade.schema';
import { ControlAccessService } from './control-access.service';
import { ControlSheetsService } from './control-sheets.service';
import { GradingSchemeService } from './grading-scheme.service';
import { ControlAttemptStore } from '../control-attempt.store';
import type { ControlSheet } from '../schemas/control-sheet.schema';

@Injectable()
export class ControlAttemptsService {
  constructor(
    @InjectModel(Grade.name) private readonly grades: Model<GradeDocument>,
    private readonly access: ControlAccessService,
    private readonly sheets: ControlSheetsService,
    private readonly schemes: GradingSchemeService,
  ) {}
  private get store() {
    return new ControlAttemptStore(this.grades.db);
  }
  approve(
    scope: ControlSheet,
    sheetId: Types.ObjectId,
    actorId: string,
    digest: string | undefined,
    keep: string[],
    session: ClientSession,
  ) {
    return this.store.approve(scope, sheetId, actorId, digest, keep, session);
  }
  async requiresApprovalReview(scope: ControlSheet, session: ClientSession) {
    return (await this.store.preview(scope, session)).comparisons.length > 0;
  }

  private matchesScheme(
    marks: AttemptMark[],
    scheme: Awaited<ReturnType<GradingSchemeService['getScheme']>>,
  ) {
    return !marks.some((mark) => {
      const rule = scheme.components.find((c) => c.key === mark.component);
      return (
        !rule ||
        rule.max !== mark.maxGrade ||
        (!(CONTROL_SCORELESS_STATES as readonly string[]).includes(
          mark.status,
        ) &&
          Boolean(validateMark(mark.grade, rule)))
      );
    });
  }
  async icTransfers(user: AuthenticatedUser, query: IcTransfersQueryDto) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_GRADES_ENTER);
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_REVIEW);
    const courses = await this.sheets.findScopedCourses(user, query);
    const candidates = courses.length
      ? await this.store.icCandidates(
          courses.map((c) => c._id),
          query,
          query.after,
        )
      : [];
    const page = candidates.slice(0, 250);
    const last = page.at(-1);
    const next =
      candidates.length > 250 && last
        ? String(last.courseId) + ':' + String(last.studentId)
        : null;
    const batches = new Map<string, Types.ObjectId[]>();
    for (const pair of page) {
      const id = String(pair.courseId);
      const ids = batches.get(id) ?? [];
      ids.push(pair.studentId);
      batches.set(id, ids);
    }
    const canCreate = this.access.getCapabilities(user).canCreateSheets;
    const term = { academicYear: query.academicYear, semester: query.semester };
    const scoped = courses.filter((c) => batches.has(String(c._id)));
    const load = async (course: (typeof scoped)[number]) => {
      const courseId = String(course._id);
      const scope = { ...term, courseId: course._id, courseCode: course.code };
      if (!(await this.access.canWriteCourseGrades(user, course._id, term)))
        return [];
      const preview = await this.store.preview(
        scope,
        undefined,
        batches.get(courseId) ?? [],
      );
      if (!preview.icSources.length) return [];
      const targets = await this.grades.db
        .collection(
          this.grades.db.models.ControlSheet?.collection.name ??
            'control_sheets',
        )
        .find(
          {
            ...term,
            courseId: course._id,
            component: { $in: ['final', 'coursework', 'midterm'] },
          },
          {
            projection: {
              component: 1,
              locked: 1,
              workflowState: 1,
            },
          },
        )
        .limit(3)
        .toArray();
      const locked = targets.some(
        (sheet) =>
          sheet.locked || !['DRAFT', 'RETURNED'].includes(sheet.workflowState),
      );
      const scheme = await this.schemes.getScheme(
        courseId,
        query.academicYear,
        query.semester,
      );
      const rows = [];
      const permissions = new Map<string, boolean>();
      for (const row of preview.icSources) {
        const source = row.source;
        const key = attemptOrder(source);
        if (!permissions.has(key))
          permissions.set(
            key,
            await this.access.hasCourseScope(
              user,
              course,
              source.academicYear,
              source.semester,
            ),
          );
        if (!permissions.get(key)) continue;
        const marks = preview.currentMarks.filter(
          (m) => String(m.studentId) === row.studentId,
        );
        const state =
          marks.filter((m) => m.carriedFrom?.fingerprint === source.fingerprint)
            .length === 2
            ? 'carried'
            : !row.registered
              ? 'registration'
              : marks.some(
                    (m) =>
                      m.examType !== 'final' ||
                      m.isPublished ||
                      m.controlApprovedRev !== undefined,
                  )
                ? 'occupied'
                : locked
                  ? 'locked'
                  : !canCreate && targets.length < 3
                    ? 'create'
                    : !['coursework', 'midterm', 'final'].every((k) =>
                          source.marks.some((m) => m.component === k),
                        )
                      ? 'missing'
                      : !this.matchesScheme(source.marks, scheme)
                        ? 'scheme'
                        : 'ready';
        rows.push({
          courseId,
          courseCode: course.code,
          courseName: course.name,
          courseNameAr: course.nameAr,
          courseNameEn: course.nameEn,
          courseLevel: course.level ?? 'unassigned',
          studentId: row.studentId,
          studentCode: row.studentCode,
          name: row.name,
          nameAr: row.nameAr,
          state,
          source: {
            semester: source.semester,
            academicYear: source.academicYear,
            fingerprint: source.fingerprint,
            finalId: source.marks.find((m) => m.component === 'final')?.id,
            marks: source.marks
              .filter((m) => m.component !== 'final')
              .map(({ component, status, grade, maxGrade }) => ({
                component,
                status,
                grade,
                maxGrade,
              })),
          },
        });
      }
      return rows;
    };
    const items = [];
    for (let i = 0; i < scoped.length; i += 4) {
      items.push(
        ...(await Promise.all(scoped.slice(i, i + 4).map(load))).flat(),
      );
    }
    return { items, next };
  }

  async preview(
    user: AuthenticatedUser,
    sheetId: string,
    page: number,
    icSourceSheetId?: string,
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_VIEW);
    const capabilities = this.access.getCapabilities(user);
    if (!capabilities.canReview && !capabilities.canApproveFinal)
      throw new ForbiddenException(
        'Review permission required / \u0635\u0644\u0627\u062d\u064a\u0629 \u0645\u0631\u0627\u062c\u0639\u0629 \u0627\u0644\u062f\u0631\u062c\u0627\u062a \u0645\u0637\u0644\u0648\u0628\u0629',
      );
    const { sheet } = await this.sheets.requireSheetInScope(user, sheetId);
    const origin = icSourceSheetId
      ? (await this.sheets.requireSheetInScope(user, icSourceSheetId)).sheet
      : undefined;
    if (
      origin &&
      (origin.component !== 'final' ||
        sheet.component !== 'final' ||
        !origin.courseId.equals(sheet.courseId) ||
        attemptOrder(origin) >= attemptOrder(sheet))
    )
      throw attemptConflict('IC_INVALID_TARGET');
    const preview = await this.store.preview(sheet);
    // Filter before pagination so an outgoing transfer sees only this original exam.
    const sources = origin
      ? preview.icSources.filter(
          ({ source }) =>
            source.academicYear === origin.academicYear &&
            source.semester === origin.semester,
        )
      : preview.icSources;
    const occupied = new Set(
      preview.currentMarks
        .filter(
          (mark) =>
            mark.examType !== 'final' ||
            mark.isPublished ||
            mark.controlApprovedRev !== undefined,
        )
        .map((mark) => String(mark.studentId)),
    );
    const carried = [
      ...new Map(
        preview.currentMarks
          .filter((mark) => mark.carriedFrom)
          .map((mark) => [
            String(mark.studentId),
            {
              studentId: String(mark.studentId),
              studentCode: mark.studentCode,
              ...mark.carriedFrom!,
            },
          ]),
      ).values(),
    ];
    const carriedKeys = new Set(
      carried.map((entry) => `${entry.studentId}|${entry.fingerprint}`),
    );
    return {
      semester: sheet.semester,
      carriedTotal: carried.length,
      carried: carried.slice((page - 1) * 50, page * 50),
      digest: preview.digest,
      total: preview.comparisons.length,
      comparisons: preview.comparisons.slice((page - 1) * 50, page * 50),
      icSources: sources.slice((page - 1) * 50, page * 50).map((row) => ({
        ...row,
        hasTargetMarks: occupied.has(row.studentId),
        alreadyCarried: carriedKeys.has(
          `${row.studentId}|${row.source.fingerprint}`,
        ),
      })),
      icTotal: sources.length,
      page,
      limit: 50,
    };
  }
  async undoCarry(
    user: AuthenticatedUser,
    sheetId: string,
    studentId: string,
    fingerprint: string,
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_GRADES_ENTER);
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_REVIEW);
    const { sheet } = await this.sheets.requireSheetInScope(user, sheetId);
    await this.access.assertCourseGradeWrite(user, sheet.courseId, sheet);
    const session = await this.grades.db.startSession();
    try {
      await session.withTransaction(async () => {
        const scope = {
          courseId: sheet.courseId,
          academicYear: sheet.academicYear,
          semester: sheet.semester,
        };
        const marks = await this.grades
          .find({ ...scope, studentId: new Types.ObjectId(studentId) })
          .session(session)
          .lean();
        if (
          marks.some(
            (mark) => mark.isPublished || mark.controlApprovedRev !== undefined,
          )
        )
          throw attemptConflict('SHEET_LOCKED');
        const copies = marks.filter(
          (mark) =>
            mark.carriedFrom?.fingerprint === fingerprint &&
            mark.examType !== 'final',
        );
        if (!copies.length) return;
        const sheets = this.grades.db.collection(
          this.grades.db.models.ControlSheet?.collection.name ??
            'control_sheets',
        );
        const targets = await sheets
          .find(
            {
              ...scope,
              component: { $in: copies.map((mark) => mark.examType) },
            },
            { session },
          )
          .toArray();
        if (
          targets.some(
            (target) =>
              target.locked ||
              !['DRAFT', 'RETURNED'].includes(String(target.workflowState)),
          )
        )
          throw attemptConflict('SHEET_LOCKED');
        await this.grades
          .deleteMany({ _id: { $in: copies.map((mark) => mark._id) } })
          .session(session);
        await sheets.updateMany(
          { _id: { $in: targets.map((target) => target._id) } },
          { $inc: { revision: 1 } },
          { session },
        );
        await this.grades.db
          .collection(
            this.grades.db.models.GradeAuditLog?.collection.name ??
              'grade_audit_logs',
          )
          .insertMany(
            copies.map((mark) => ({
              ...scope,
              gradeId: mark._id,
              studentId: mark.studentId,
              sheetId: targets.find(
                (target) => target.component === mark.examType,
              )?._id,
              component: mark.examType,
              action: 'CLEAR',
              source: 'SYSTEM',
              actorId: new Types.ObjectId(user._id),
              at: new Date(),
              reason:
                'Undo IC carry-forward / \u0625\u0644\u063a\u0627\u0621 \u062a\u0631\u062d\u064a\u0644 IC',
              oldValue: {
                score: mark.grade,
                status: mark.status,
                carriedFrom: mark.carriedFrom,
              },
              newValue: null,
            })),
            { session },
          );
      });
    } finally {
      await session.endSession();
    }
    return { success: true };
  }

  async carry(
    user: AuthenticatedUser,
    sheetId: string,
    sourceFinalId: string,
    fingerprint: string,
  ) {
    this.access.assertPermission(user, PERMISSIONS.CONTROL_GRADES_ENTER);
    this.access.assertPermission(user, PERMISSIONS.CONTROL_SHEETS_REVIEW);
    const { sheet } = await this.sheets.requireSheetInScope(user, sheetId);
    await this.access.assertCourseGradeWrite(user, sheet.courseId, sheet);
    if (sheet.component !== 'final') throw attemptConflict('IC_FINAL_ONLY');
    const source = (await this.store.preview(sheet)).icSources.find((row) =>
      row.source.marks.some(
        (mark) => mark.component === 'final' && mark.id === sourceFinalId,
      ),
    );
    if (!source || source.source.fingerprint !== fingerprint)
      throw attemptConflict('IC_SOURCE_CHANGED');
    if (
      !['coursework', 'midterm'].every((component) =>
        source.source.marks.some((mark) => mark.component === component),
      )
    )
      throw attemptConflict('HISTORICAL_ATTEMPT_INCOMPLETE');
    const scheme = await this.schemes.getScheme(
      String(sheet.courseId),
      sheet.academicYear,
      sheet.semester,
    );
    if (!this.matchesScheme(source.source.marks, scheme))
      throw new ConflictException({
        code: 'IC_SCHEME_MISMATCH',
        message:
          'Match the original grading maximums before carrying IC marks; no rescaling is allowed / اضبط توزيع درجات الترم ليتطابق مع الأصل دون تحويل الدرجات',
      });
    const targets: Awaited<ReturnType<ControlSheetsService['openSheet']>>[] =
      [];
    for (const component of ['coursework', 'midterm'] as const)
      targets.push(
        await this.sheets.openSheet(user, {
          courseId: String(sheet.courseId),
          academicYear: sheet.academicYear,
          semester: sheet.semester,
          component,
        }),
      );
    const session = await this.grades.db.startSession();
    try {
      await session.withTransaction(async () => {
        const fresh = (await this.store.preview(sheet, session)).icSources.find(
          (row) =>
            row.studentId === source.studentId &&
            row.source.fingerprint === fingerprint,
        );
        if (!fresh) throw attemptConflict('IC_SOURCE_CHANGED');
        const freshScheme = await this.schemes.getScheme(
          String(sheet.courseId),
          sheet.academicYear,
          sheet.semester,
          session,
        );
        if (freshScheme.version !== scheme.version)
          throw attemptConflict('IC_SCHEME_MISMATCH');
        const targetFilter = {
          courseId: sheet.courseId,
          studentId: new Types.ObjectId(source.studentId),
          academicYear: sheet.academicYear,
          semester: sheet.semester,
        };
        const existing = await this.grades
          .find(targetFilter)
          .session(session)
          .lean();
        if (
          existing.filter(
            (mark) => mark.carriedFrom?.fingerprint === fingerprint,
          ).length === 2
        )
          return;
        if (
          existing.some(
            (mark) =>
              mark.examType !== 'final' ||
              mark.isPublished ||
              mark.controlApprovedRev !== undefined,
          )
        )
          throw attemptConflict('IC_TARGET_ALREADY_ENTERED');
        // Serialize against a lock or a workflow change on the destination final.
        const writable = await this.grades.db
          .collection(
            this.grades.db.models.ControlSheet?.collection.name ??
              'control_sheets',
          )
          .updateOne(
            {
              _id: sheet._id,
              locked: { $ne: true },
              workflowState: { $in: ['DRAFT', 'RETURNED'] },
            },
            { $inc: { revision: 1 } },
            { session },
          );
        if (!writable.matchedCount) throw attemptConflict('SHEET_LOCKED');
        for (const target of targets) {
          const targetSheet = await this.grades.db
            .collection(
              this.grades.db.models.ControlSheet?.collection.name ??
                'control_sheets',
            )
            .findOne({ _id: new Types.ObjectId(target.sheet.id) }, { session });
          if (
            targetSheet?.locked ||
            !['DRAFT', 'RETURNED'].includes(
              String(targetSheet?.workflowState ?? 'DRAFT'),
            )
          )
            throw attemptConflict('SHEET_LOCKED');
          const mark = fresh.source.marks.find(
            (entry) => entry.component === target.sheet.component,
          )!;
          const carriedFrom = {
            academicYear: fresh.source.academicYear,
            semester: fresh.source.semester,
            sourceFinalId,
            fingerprint,
            actorId: user._id,
          };
          const [created] = await this.grades.create(
            [
              {
                ...targetFilter,
                studentCode: fresh.studentCode,
                courseCode: sheet.courseCode,
                courseName: target.course.name,
                courseNameAr: target.course.nameAr,
                courseNameEn: target.course.nameEn,
                examType: mark.component,
                grade: mark.grade,
                maxGrade: mark.maxGrade,
                status: mark.status as Grade['status'],
                attendanceMark: mark.attendanceMark,
                quizzesMark: mark.quizzesMark,
                controlManaged: true,
                rev: 1,
                isPublished: false,
                updatedBy: new Types.ObjectId(user._id),
                carriedFrom,
              },
            ],
            { session },
          );
          await this.schemes.freeze(
            String(sheet.courseId),
            sheet.academicYear,
            sheet.semester,
            session,
          );
          await this.grades.db
            .collection(
              this.grades.db.models.ControlSheet?.collection.name ??
                'control_sheets',
            )
            .updateOne(
              { _id: targetSheet!._id },
              { $inc: { revision: 1 } },
              { session },
            );
          await this.grades.db
            .collection(
              this.grades.db.models.GradeAuditLog?.collection.name ??
                'grade_audit_logs',
            )
            .insertOne(
              {
                sheetId: targetSheet!._id,
                gradeId: created._id,
                studentId: targetFilter.studentId,
                courseId: sheet.courseId,
                academicYear: sheet.academicYear,
                semester: sheet.semester,
                component: mark.component,
                action: 'CREATE',
                source: 'SYSTEM',
                actorId: new Types.ObjectId(user._id),
                at: new Date(),
                reason:
                  '\u0627\u0633\u062a\u0643\u0645\u0627\u0644 \u0646\u0647\u0627\u0626\u064a IC / IC final-only continuation',
                oldValue: null,
                newValue: {
                  score: mark.grade,
                  status: mark.status,
                  carriedFrom,
                },
              },
              { session },
            );
        }
      });
    } finally {
      await session.endSession();
    }
    return { success: true };
  }
}
