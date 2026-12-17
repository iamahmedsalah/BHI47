import { ControlAttemptsService } from '../../src/modules/control/services/control-attempts.service';
import { ControlCourseworkService } from '../../src/modules/control/services/control-coursework.service';
import {
  ControlEditorCheckpointSchema,
  type ControlEditorCheckpoint,
} from '../../src/modules/control/schemas/control-editor-checkpoint.schema';
import { ControlEditorCheckpointService } from '../../src/modules/control/services/control-editor-checkpoint.service';
import { StudentProfileSchema } from '../../src/modules/students/schemas/student-profile.schema';
import type { Row as ExcelRow } from 'exceljs';
import { ControlReportsService } from '../../src/modules/control/services/control-reports.service';
import { EXAM_TYPE_VALUES, PERMISSIONS } from '@student-portal/shared';
import { SystemSettingsSchema } from '../../src/modules/complaints/schemas/system-settings.schema';
import { StudentAcademicProfileSchema } from '../../src/modules/registrations/schemas/student-academic-profile.schema';
import mongoose, { Types } from 'mongoose';
import type { Connection } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ControlSheetSchema } from '../../src/modules/control/schemas/control-sheet.schema';
import { GradingSchemeSchema } from '../../src/modules/control/schemas/grading-scheme.schema';
import {
  GradeAuditLogSchema,
  type GradeAuditLogDocument,
} from '../../src/modules/control/schemas/grade-audit-log.schema';
import { ControlImportSchema } from '../../src/modules/control/schemas/control-import.schema';
import { ControlImportFileBatchSchema } from '../../src/modules/control/schemas/control-import-file-batch.schema';
import {
  GradeSchema,
  type GradeDocument,
} from '../../src/modules/grades/schemas/grade.schema';
import { CourseSchema } from '../../src/modules/courses/schemas/course.schema';
import { CourseQuizSchema } from '../../src/modules/grades/schemas/course-quiz.schema';
import { UserSchema } from '../../src/modules/users/schemas/user.schema';
import { CourseRegistrationSchema } from '../../src/modules/registrations/schemas/course-registration.schema';
import { CourseStaffAssignmentSchema } from '../../src/modules/attendance/schemas/course-staff-assignment.schema';
import { ControlAccessService } from '../../src/modules/control/services/control-access.service';
import { ControlSheetsService } from '../../src/modules/control/services/control-sheets.service';
import { ControlGradesService } from '../../src/modules/control/services/control-grades.service';
import { GradingSchemeService } from '../../src/modules/control/services/grading-scheme.service';
import { ControlWorkbookService } from '../../src/modules/control/services/control-workbook.service';
import { ControlGraceService } from '../../src/modules/control/services/control-grace.service';
import { GradesService } from '../../src/modules/grades/grades.service';
import { OfficialScaleRegradeService } from '../../src/modules/grades/official-scale-regrade.service';
import { publishedLegacyOutcomes } from '../../src/modules/grades/utils/published-legacy-outcomes.util';
import { ControlReleaseStore } from '../../src/modules/grades/control-release.store';
import { StudentEnrollmentService } from '../../src/modules/courses/student-enrollment.service';
import type { ControlSheet } from '../../src/modules/control/schemas/control-sheet.schema';
import type { AuthenticatedUser } from '../../src/modules/auth/types/authenticated-request';

describe('Control real replica-set persistence, approval and Grades visibility', () => {
  let connection: Connection;
  let coursework: ControlCourseworkService;
  let checkpoints: ControlEditorCheckpointService;
  let marks: ControlGradesService,
    sheets: ControlSheetsService,
    workbook: ControlWorkbookService,
    grades: GradesService;
  const prefix = `control_${randomUUID().replaceAll('-', '')}`;
  const actor: AuthenticatedUser = {
    _id: String(new Types.ObjectId()),
    role: 'admin',
    name: 'Synthetic submitter',
    permissions: [],
    mustChangePassword: false,
    tokenVersion: 0,
  };
  const reviewer: AuthenticatedUser = {
    ...actor,
    _id: String(new Types.ObjectId()),
    name: 'Synthetic reviewer',
  };
  const year = '2098-2099';
  const studentId = new Types.ObjectId(),
    courseId = new Types.ObjectId();
  const pmStudentId = new Types.ObjectId();
  const pmPeerId = new Types.ObjectId();
  const regradeJobIds: string[] = [];
  let gradeModel: mongoose.Model<GradeDocument>,
    auditModel: mongoose.Model<GradeAuditLogDocument>;
  const ownedCollections: string[] = [];
  let windowOpen = false;
  let publishedReleasePreview: Awaited<
    ReturnType<GradesService['previewControlRelease']>
  >;
  let academicSyncSpy: { mockRestore: () => void };
  beforeAll(
    async () => {
      const uri = process.env.MONGODB_URI || '';
      const url = new URL(uri);
      if (
        url.protocol !== 'mongodb:' ||
        !['localhost', '127.0.0.1'].includes(url.hostname) ||
        !/[-_]e2e$/.test(url.pathname) ||
        url.username ||
        url.password ||
        url.search
      )
        throw new Error(
          'Credential-free isolated localhost E2E database required',
        );
      connection = await mongoose
        .createConnection(uri, {
          maxPoolSize: 10,
          monitorCommands: true,
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 3000,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (!hello.setName)
        throw new Error('Control integration requires a replica set');
      const model = <T>(name: string, schema: mongoose.Schema<T>) => {
        const collection = `${prefix}_${name}`;
        ownedCollections.push(collection);
        return connection.model<T>(
          name,
          schema,
          collection,
        ) as unknown as mongoose.Model<T & mongoose.Document>;
      };
      const userModel = model('User', UserSchema),
        courseModel = model('Course', CourseSchema),
        registrationModel = model(
          'CourseRegistration',
          CourseRegistrationSchema,
        ),
        assignmentModel = model(
          'CourseStaffAssignment',
          CourseStaffAssignmentSchema,
        );
      const studentProfile = model('StudentProfile', StudentProfileSchema);
      const checkpointCollection = `${prefix}_ControlEditorCheckpoint`;
      ownedCollections.push(checkpointCollection);
      // Preserve the schema's string _id instead of adding Document's ObjectId.
      const checkpointModel = connection.model<ControlEditorCheckpoint>(
        'ControlEditorCheckpoint',
        ControlEditorCheckpointSchema,
        checkpointCollection,
      );
      const settingsModel = model('SystemSettings', SystemSettingsSchema);
      const academicProfile = model(
        'StudentAcademicProfile',
        StudentAcademicProfileSchema,
      );
      const sheetModel = model('ControlSheet', ControlSheetSchema),
        schemeModel = model('GradingScheme', GradingSchemeSchema);
      const grade = model('Grade', GradeSchema),
        audit = model('GradeAuditLog', GradeAuditLogSchema);
      gradeModel = grade;
      auditModel = audit;
      // The mutation transaction updates the batch receipt in its canonical collection.
      const batches = connection.model(
        'ControlImport',
        ControlImportSchema,
        'control_import_batches',
      );
      await Promise.all(
        [
          userModel,
          studentProfile,
          settingsModel,
          academicProfile,
          courseModel,
          registrationModel,
          assignmentModel,
          sheetModel,
          schemeModel,
          grade,
          audit,
          batches,
        ].map((model) => model.createCollection()),
      );
      await Promise.all(
        [grade, sheetModel, schemeModel, audit, batches].map((model) =>
          model.createIndexes(),
        ),
      );
      await userModel.collection.insertOne({
        _id: studentId,
        role: 'student',
        studentCode: 'SYNTH260001',
        name: 'Synthetic student',
        nameAr: 'طالب تجريبي',
      });
      await courseModel.collection.insertOne({
        _id: courseId,
        code: 'SYNTH101',
        name: 'Synthetic course',
        // Historical course: no isActive field yet.
        creditHours: 3,
      });
      await registrationModel.collection.insertOne({
        studentId,
        academicYear: year,
        semester: 'first',
        courses: ['SYNTH101'],
        status: 'approved',
      });
      await academicProfile.collection.insertOne({
        studentId,
        academicLevel: '1',
        semester: 'first',
        gpa: 0,
        completedCourses: [],
        failedCourses: [],
        lowGradeCourses: [],
        academicWarnings: 0,
        completedCreditHours: 0,
      });
      await studentProfile.collection.insertOne({
        userId: studentId,
        studentCode: 'SYNTH260001',
        fullName: 'Synthetic student',
        academicYear: year,
        level: '1',
        semester: 'first',
        academicWarnings: 0,
      });
      const access = new ControlAccessService(
        courseModel as never,
        assignmentModel as never,
      );
      const schemeService = new GradingSchemeService(
        schemeModel as never,
        grade as never,
        audit as never,
      );
      sheets = new ControlSheetsService(
        sheetModel as never,
        courseModel as never,
        grade as never,
        userModel as never,
        registrationModel as never,
        audit as never,
        access,
        schemeService,
      );
      coursework = new ControlCourseworkService(
        grade,
        sheets,
        access,
        schemeService,
      );
      checkpoints = new ControlEditorCheckpointService(
        checkpointModel,
        access,
        sheets,
      );
      grades = new GradesService(
        grade as never,
        model('CourseQuiz', CourseQuizSchema) as never,
        userModel as never,
        courseModel as never,
        studentProfile as never,
        academicProfile as never,
        settingsModel as never,
        sheetModel as never,
        {} as never,
        audit as never,
        access,
      );
      // Production responds after commit; this fixture explicitly drains durable
      // work before assertions about academic effects and notifications.
      jest
        .spyOn(grades, 'scheduleControlReleases')
        .mockReturnValue({ scheduled: true });
      const publish = grades.publishGrades.bind(grades);
      jest
        .spyOn(grades, 'publishGrades')
        .mockImplementation(async (...args) => {
          const result = await publish(...args);
          await grades.processControlReleases();
          return result;
        });
      academicSyncSpy = jest
        .spyOn(grades, 'syncPublishedAcademicProgress')
        .mockResolvedValue([]);
      jest
        .spyOn(grades, 'getStudentResultsStatus')
        .mockImplementation(() =>
          Promise.resolve({ isOpen: windowOpen } as never),
        );
      marks = new ControlGradesService(
        grade as never,
        courseModel as never,
        userModel as never,
        sheetModel as never,
        audit as never,
        access,
        sheets,
        schemeService,
        studentProfile as never,
      );
      workbook = new ControlWorkbookService(
        grade as never,
        sheetModel as never,
        audit as never,
        batches as never,
        access,
        sheets,
        marks,
        schemeService,
        new ControlAttemptsService(
          grade as never,
          access,
          sheets,
          schemeService,
        ),
        connection.model('StudentProfile') as never,
        model('ControlImportFileBatch', ControlImportFileBatchSchema) as never,
      );
    },
    Number(process.env.CONTROL_TEST_FIXTURE_TIMEOUT_MS) || 120000,
  );
  afterAll(async () => {
    if (connection) {
      const releaseIds = (
        await connection
          .db!.collection('control_releases')
          .find({ 'scope.courseId': courseId })
          .toArray()
      ).map((r) => r._id);
      await connection
        .db!.collection('control_release_outbox')
        .deleteMany({ releaseId: { $in: releaseIds } });
      await connection
        .db!.collection('notifications')
        .deleteMany({ targetStudentId: studentId });
      await connection
        .db!.collection('control_releases')
        .deleteMany({ 'scope.courseId': courseId });
      await connection
        .db!.collection('control_release_pointers')
        .deleteMany({ 'scope.courseId': courseId });
      await connection
        .db!.collection('control_result_policies')
        .deleteMany({ actorId: { $in: [actor._id, reviewer._id] } });
      await connection
        .db!.collection('control_academic_baselines')
        .deleteMany({ _id: { $in: [studentId, pmStudentId, pmPeerId] } });
      await connection
        .collection('control_import_batches')
        .deleteMany({ actorId: new Types.ObjectId(actor._id) });
      if (regradeJobIds.length) {
        await connection
          .db!.collection('official_scale_regrade_tasks')
          .deleteMany({ jobId: { $in: regradeJobIds } });
        await connection
          .db!.collection<{ _id: string }>('official_scale_regrade_jobs')
          .deleteMany({ _id: { $in: regradeJobIds } });
      }
      await Promise.all(
        ownedCollections.map((name) =>
          connection
            .collection(name)
            .drop()
            .catch(() => undefined),
        ),
      );
      await connection.close();
    }
  }, 120000);

  async function open(
    component: 'midterm' | 'coursework' | 'final' = 'midterm',
  ) {
    return sheets.openSheet(actor, {
      courseId: String(courseId),
      academicYear: year,
      semester: 'first',
      component,
    });
  }
  const change = (extra: Record<string, unknown> = {}) => ({
    studentId: String(studentId),
    score: 15,
    expectedRev: 0,
    opId: randomUUID(),
    ...extra,
  });

  it('isolates resume positions by actor and sheet and clears them without changing grades', async () => {
    const midterm = await open();
    const final = await open('final');
    const position = {
      expectedActorId: actor._id,
      studentId: studentId.toHexString(),
      field: 'raw',
      sort: 'code',
      descending: true,
      filter: 'all',
      onlyMissing: false,
      search: '',
    } as const;
    const gradeCount = await gradeModel.countDocuments();
    await checkpoints.save(actor, midterm.sheet.id, position);
    expect(await checkpoints.get(actor, midterm.sheet.slug)).toMatchObject({
      studentId: position.studentId,
      descending: true,
    });
    expect(await checkpoints.get(reviewer, midterm.sheet.id)).toBeNull();
    expect(await checkpoints.get(actor, final.sheet.id)).toBeNull();
    await expect(
      checkpoints.save(reviewer, midterm.sheet.id, position),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      checkpoints.get(
        {
          ...reviewer,
          role: 'staff',
          permissions: [
            PERMISSIONS.CONTROL_ACCESS,
            PERMISSIONS.CONTROL_SHEETS_VIEW,
          ],
        },
        midterm.sheet.id,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await checkpoints.save(actor, midterm.sheet.id, {
      ...position,
      studentId: null,
    });
    expect(await checkpoints.get(actor, midterm.sheet.id)).toMatchObject({
      studentId: null,
    });
    expect(await gradeModel.countDocuments()).toBe(gradeCount);
  });

  it('rolls mark changes back when audit insertion fails, then applies/retries idempotently', async () => {
    const detail = await open();
    const request = { changes: [change()] };
    const failing = jest
      .spyOn(auditModel, 'insertMany')
      .mockRejectedValueOnce(new Error('Synthetic audit outage'));
    await expect(
      marks.applyChanges(actor, detail.sheet.id, request),
    ).rejects.toThrow('Synthetic audit outage');
    failing.mockRestore();
    expect(await gradeModel.countDocuments({ examType: 'midterm' })).toBe(0);
    await marks.applyChanges(actor, detail.sheet.id, request);
    const retry = await marks.applyChanges(actor, detail.sheet.id, request);
    expect(retry.results[0]).toMatchObject({ result: 'ok', duplicate: true });
    expect(
      await auditModel.countDocuments({ opId: request.changes[0].opId }),
    ).toBe(1);
  });

  it('allows only one of two concurrent edits based on the same revision', async () => {
    const detail = await open();
    const keys = { academicYear: year, semester: 'first' as const };
    const initial = await sheets.getSheetStatus(actor, detail.sheet.id);
    const results = await Promise.all([
      marks.applyChanges(reviewer, detail.sheet.id, {
        changes: [change({ score: 16, expectedRev: 1 })],
      }),
      marks.applyChanges(actor, detail.sheet.id, {
        changes: [change({ score: 17, expectedRev: 1 })],
      }),
    ]);
    expect(
      results
        .flatMap((r) => r.results)
        .map((r) => r.result)
        .sort(),
    ).toEqual(['conflict', 'ok']);
    const current = await sheets.getSheetStatus(reviewer, detail.sheet.id);
    const oldMidterm = initial.components.find(({ key }) => key === 'midterm')!;
    const newMidterm = current.components.find(({ key }) => key === 'midterm')!;
    expect(newMidterm.revision).toBe(oldMidterm.revision + 1);
    expect(
      (await workbook.workbook(actor, detail.sheet.id)).componentVersions,
    ).toContainEqual(newMidterm);
    expect(
      (await sheets.listCourseStatuses(reviewer, keys)).items,
    ).toContainEqual(
      expect.objectContaining({
        courseId: String(courseId),
        sheetId: detail.sheet.id,
        workflowState: 'DRAFT',
        locked: false,
      }),
    );
    await expect(
      sheets.getSheetStatus(
        { ...reviewer, role: 'staff', permissions: [] },
        detail.sheet.id,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('versions result policies and rejects stale policy updates', async () => {
    const policySheet = await open();
    const initialPolicy = await grades.getControlPolicy(policySheet.sheet.id);
    expect(initialPolicy.rules).toMatchObject({
      passPercentage: 50,
      finalMinimumPercentage: 0,
      retake: 'best',
    });
    const updatedPolicy = await grades.updateControlPolicy(
      policySheet.sheet.id,
      { ...initialPolicy.rules, version: initialPolicy.version },
      reviewer._id,
    );
    await grades.updateControlPolicy(
      policySheet.sheet.id,
      { ...updatedPolicy.rules, version: updatedPolicy.version },
      reviewer._id,
    );
    await expect(
      grades.updateControlPolicy(
        policySheet.sheet.id,
        { ...initialPolicy.rules, version: initialPolicy.version },
        reviewer._id,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('requires independent approval, keeps drafts hidden, and honors the Grades open/close window', async () => {
    let detail = await open();
    await expect(
      grades.publishGrades(
        {
          academicYear: year,
          semester: 'first',
          examType: 'midterm',
          isPublished: true,
        },
        actor._id,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    detail = await workbook.review(actor, detail.sheet.id, {
      action: 'SUBMIT',
      expectedRevision: detail.sheet.revision,
      reason: 'Office checked',
    });
    const doctor: AuthenticatedUser = {
      ...actor,
      role: 'staff',
      permissions: [
        PERMISSIONS.CONTROL_ACCESS,
        PERMISSIONS.CONTROL_SHEETS_VIEW,
        PERMISSIONS.CONTROL_SCOPE_ALL,
        PERMISSIONS.CONTROL_GRADES_ENTER,
      ],
    };
    const control: AuthenticatedUser = {
      ...reviewer,
      role: 'staff',
      permissions: [
        PERMISSIONS.CONTROL_ACCESS,
        PERMISSIONS.CONTROL_SHEETS_VIEW,
        PERMISSIONS.CONTROL_SCOPE_ALL,
        PERMISSIONS.CONTROL_GRADES_REVIEW_EDIT,
        PERMISSIONS.CONTROL_SHEETS_REVIEW,
      ],
    };
    expect(
      (await sheets.getSheet(doctor, detail.sheet.id)).capabilities.canEdit,
    ).toBe(false);
    expect(
      (await sheets.getSheet(control, detail.sheet.id)).capabilities.canEdit,
    ).toBe(true);
    const beforeCorrection = await gradeModel
      .findOne({
        courseId,
        studentId,
        academicYear: year,
        examType: 'midterm',
        cleared: { $ne: true },
      })
      .lean();
    expect(beforeCorrection).not.toBeNull();
    await expect(
      marks.applyChanges(doctor, detail.sheet.id, {
        changes: [
          change({
            score: 12,
            status: 'present',
            expectedRev: beforeCorrection!.rev ?? 0,
          }),
        ],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const corrected = await marks.applyChanges(control, detail.sheet.id, {
      changes: [
        change({
          score: 12,
          status: 'present',
          expectedRev: beforeCorrection!.rev ?? 0,
        }),
      ],
    });
    expect(corrected.summary.ok).toBe(1);
    const restored = await marks.applyChanges(control, detail.sheet.id, {
      changes: [
        change({
          score: ['absent', 'banned', 'excused', 'incomplete'].includes(
            beforeCorrection!.status,
          )
            ? null
            : beforeCorrection!.grade,
          status: beforeCorrection!.status,
          expectedRev: corrected.results[0].entry!.rev,
        }),
      ],
    });
    expect(restored.summary.ok).toBe(1);
    detail = await sheets.getSheet(actor, detail.sheet.id);
    detail = await workbook.review(actor, detail.sheet.id, {
      action: 'SUBMIT_APPROVAL',
      expectedRevision: detail.sheet.revision,
      reason: 'Control review complete',
    });
    expect(detail.sheet.workflowState).toBe('PENDING_APPROVAL');
    await expect(
      marks.applyChanges(actor, detail.sheet.id, {
        changes: [
          change({ score: 12, expectedRev: restored.results[0].entry!.rev }),
        ],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      workbook.review(
        {
          ...actor,
          role: 'staff',
          permissions: [
            PERMISSIONS.CONTROL_ACCESS,
            PERMISSIONS.CONTROL_SHEETS_VIEW,
            PERMISSIONS.CONTROL_SCOPE_ALL,
            PERMISSIONS.CONTROL_SHEETS_APPROVE,
          ],
        },
        detail.sheet.id,
        {
          action: 'APPROVE',
          expectedRevision: detail.sheet.revision,
          reason: 'Self approve',
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const reviewOnlyTA: AuthenticatedUser = {
      ...reviewer,
      role: 'staff',
      permissions: [
        PERMISSIONS.CONTROL_ACCESS,
        PERMISSIONS.CONTROL_SHEETS_VIEW,
        PERMISSIONS.CONTROL_SCOPE_ALL,
        PERMISSIONS.CONTROL_SHEETS_REVIEW,
      ],
    };
    await expect(
      workbook.review(reviewOnlyTA, detail.sheet.id, {
        action: 'APPROVE',
        expectedRevision: detail.sheet.revision,
        reason: 'Unauthorized TA approval',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const independentApprover = {
      ...reviewOnlyTA,
      permissions: [
        ...reviewOnlyTA.permissions,
        PERMISSIONS.CONTROL_SHEETS_APPROVE,
      ],
    };
    const selection = {
      academicYear: year,
      semester: 'first' as const,
      courseIds: [String(courseId)],
      components: ['midterm' as const],
    };
    const preview = await workbook.previewBulkApproval(
      independentApprover,
      selection,
    );
    expect(preview.rows).toMatchObject([
      {
        courseId: String(courseId),
        component: 'midterm',
        sheetId: detail.sheet.id,
        expectedRevision: detail.sheet.revision,
      },
    ]);
    expect(
      (await sheets.getSheet(actor, detail.sheet.id)).sheet.workflowState,
    ).toBe('PENDING_APPROVAL');
    const approval = await workbook.bulkApprove(independentApprover, {
      sheets: [
        { sheetId: detail.sheet.id, expectedRevision: detail.sheet.revision },
      ],
      reason: 'Independent approval',
    });
    expect(approval.results).toMatchObject([
      { sheetId: detail.sheet.id, approved: true },
    ]);
    windowOpen = true;
    expect(await grades.findStudentResults(String(studentId))).toHaveLength(0);
    // Avoid external notifications: this test verifies the same publication transaction with hiding,
    // then sets the flag through the approved publication path with notification delivery stubbed.
    (
      grades as unknown as { notificationsService: unknown }
    ).notificationsService = {
      sendNotification: jest.fn().mockResolvedValue(undefined),
    };
    await grades.publishGrades(
      {
        academicYear: year,
        semester: 'first',
        examType: 'midterm',
        isPublished: true,
      },
      reviewer._id,
    );
    expect(await grades.findStudentResults(String(studentId))).toHaveLength(1);
    windowOpen = false;
    expect(await grades.findStudentResults(String(studentId))).toHaveLength(0);
    expect(await auditModel.countDocuments({ action: 'PUBLISH' })).toBe(1);
  });

  it('persists component visibility and a matching student/course exception', async () => {
    windowOpen = true;
    try {
      await grades.updateGradesSettings({
        gradesPublishedExamTypes: ['final'],
      });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        0,
      );
      await grades.updateGradesSettings({
        gradesVisibilityRules: [
          {
            courseCode: 'SYNTH101',
            studentCode: 'SYNTH260001',
            examType: 'midterm',
            isVisible: true,
          },
        ],
      });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        1,
      );
    } finally {
      await grades.updateGradesSettings({
        gradesPublishedExamTypes: [...EXAM_TYPE_VALUES],
        gradesVisibilityRules: [],
      });
      windowOpen = false;
    }
  });

  it('persists course-level visibility for an enrolled higher-level student', async () => {
    windowOpen = true;
    const profiles = connection.collection(`${prefix}_StudentProfile`);
    const courses = connection.collection(`${prefix}_Course`);
    try {
      await profiles.updateOne({ userId: studentId }, { $set: { level: '3' } });
      await courses.updateOne(
        { _id: courseId },
        { $set: { academicLevel: '1' } },
      );
      await grades.updateGradesSettings({
        gradesLevelBasis: 'student',
        gradesPublishedLevels: ['1'],
      });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        0,
      );
      await grades.updateGradesSettings({ gradesLevelBasis: 'course' });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        1,
      );
    } finally {
      await profiles.updateOne({ userId: studentId }, { $set: { level: '1' } });
      await courses.updateOne(
        { _id: courseId },
        { $unset: { academicLevel: '' } },
      );
      await grades.updateGradesSettings({
        gradesLevelBasis: 'student',
        gradesPublishedLevels: ['1', '2', '3', '4'],
      });
      windowOpen = false;
    }
  });

  it('withholds published results during a tuition hold and restores them after removal', async () => {
    windowOpen = true;
    const profiles = connection.collection(`${prefix}_StudentProfile`);
    const quizzes = connection.collection(`${prefix}_CourseQuiz`);
    try {
      await quizzes.insertOne({
        studentId,
        courseId,
        courseCode: 'SYNTH101',
        academicYear: '2097-2098',
        isPublished: true,
        quizzes: [],
      });
      await profiles.updateOne(
        { userId: studentId },
        { $set: { isBlocked: true, tuitionFeesStatus: 'unpaid' } },
      );
      const blocked =
        await GradesService.prototype.getStudentResultsStatus.call(
          grades,
          String(studentId),
        );
      expect(blocked).toMatchObject({
        isOpen: false,
        reason: 'tuition_blocked',
      });
      expect(await grades.findStudentResults(String(studentId))).toEqual([]);
      expect(await grades.findStudentQuizzes(String(studentId))).toEqual([]);
      await profiles.updateOne(
        { userId: studentId },
        { $set: { isBlocked: false, tuitionFeesStatus: 'paid' } },
      );
      const restored =
        await GradesService.prototype.getStudentResultsStatus.call(
          grades,
          String(studentId),
        );
      expect(restored.isOpen).toBe(true);
      expect(restored.visibilityVersion).not.toBe(blocked.visibilityVersion);
      expect(await grades.findStudentQuizzes(String(studentId))).toHaveLength(
        1,
      );
      expect(
        await grades.publishGrades(
          {
            academicYear: '2097-2098',
            isPublished: false,
          },
          actor._id,
        ),
      ).toEqual({ count: 0 });
      expect(await quizzes.findOne({ studentId })).toMatchObject({
        isPublished: true,
      });
      await grades.updateGradesSettings({
        gradesSystemOpen: false,
        gradesPublishedLevels: [],
        gradesPublishedExamTypes: [],
        gradesOpenAt: '2099-01-01T00:00:00Z',
      });
      expect(await grades.findStudentQuizzes(String(studentId))).toHaveLength(
        1,
      );
      await quizzes.updateOne({ studentId }, { $set: { isPublished: false } });
      expect(await grades.findStudentQuizzes(String(studentId))).toEqual([]);
      await grades.updateGradesSettings({
        gradesSystemOpen: true,
        gradesPublishedLevels: ['1', '2', '3', '4'],
        gradesPublishedExamTypes: ['coursework', 'midterm', 'final'],
        gradesOpenAt: null,
      });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        1,
      );
    } finally {
      await quizzes.deleteMany({ studentId });
      await grades.updateGradesSettings({
        gradesSystemOpen: true,
        gradesPublishedLevels: ['1', '2', '3', '4'],
        gradesPublishedExamTypes: ['coursework', 'midterm', 'final'],
        gradesOpenAt: null,
      });
      await profiles.updateOne(
        { userId: studentId },
        { $set: { isBlocked: false, tuitionFeesStatus: 'paid' } },
      );
      windowOpen = false;
    }
  });

  it('persists the master override without changing release evidence', async () => {
    windowOpen = true;
    try {
      await grades.updateGradesSettings({ gradesSystemOpen: false });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        0,
      );
      expect(await auditModel.countDocuments({ action: 'PUBLISH' })).toBe(1);
    } finally {
      await grades.updateGradesSettings({ gradesSystemOpen: true });
      windowOpen = false;
    }
  });

  it('persists and clears a validated Cairo-compatible publication window', async () => {
    windowOpen = true;
    try {
      await grades.updateGradesSettings({
        gradesOpenAt: '2098-01-01T00:00:00Z',
        gradesCloseAt: '2099-01-01T00:00:00Z',
      });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        0,
      );
      await expect(
        grades.updateGradesSettings({ gradesOpenAt: '2100-01-01T00:00:00Z' }),
      ).rejects.toThrow('Closing time must be after opening time');
      await grades.updateGradesSettings({
        gradesOpenAt: null,
        gradesCloseAt: null,
      });
      expect(await grades.getGradesSettings()).toMatchObject({
        gradesOpenAt: undefined,
        gradesCloseAt: undefined,
      });
      expect(await grades.findStudentResults(String(studentId))).toHaveLength(
        1,
      );
    } finally {
      await grades.updateGradesSettings({
        gradesOpenAt: null,
        gradesCloseAt: null,
      });
      windowOpen = false;
    }
  });

  it('records one coursework score and preserves the real XLSX commit receipt on retry', async () => {
    const detail = await open('coursework');
    const preview = await workbook.preview(actor, detail.sheet.id, [
      {
        studentId: String(studentId),
        studentCode: 'SYNTH260001',
        score: 17,
        expectedRev: 0,
      },
    ]);
    expect(preview.valid).toBe(1);
    await workbook.commit(actor, detail.sheet.id, preview.previewId);
    const second = await workbook.commit(
      actor,
      detail.sheet.id,
      preview.previewId,
    );
    expect(second).toMatchObject({ summary: { ok: 1 } });
    expect(await auditModel.countDocuments({ source: 'XLSX' })).toBe(1);
    const bytes = await workbook.export(actor, detail.sheet.id);
    expect(Buffer.from(bytes).subarray(0, 2).toString()).toBe('PK');
    const imported = await workbook.previewFile(
      actor,
      detail.sheet.id,
      Buffer.from(bytes),
    );
    expect(imported).toMatchObject({ valid: 0, skipped: 1, errors: [] });
    expect(await auditModel.countDocuments({ source: 'XLSX' })).toBe(1);
    const view = await workbook.workbook(actor, detail.sheet.id);
    expect(view.rows[0].components.coursework).toMatchObject({
      score: 17,
      attendanceMark: null,
      quizzesMark: null,
    });
    expect(view.rows[0].result.total).toBeNull();
  });

  it('hides and reopens through the office workflow, preserving revisions when clearing', async () => {
    await grades.publishGrades(
      {
        academicYear: year,
        semester: 'first',
        examType: 'midterm',
        isPublished: false,
      },
      reviewer._id,
    );
    let detail = await open();
    detail = await workbook.review(reviewer, detail.sheet.id, {
      action: 'REOPEN',
      expectedRevision: detail.sheet.revision,
      reason: 'Correct a draft mark',
    });
    const rows = await sheets.listEntries(actor, detail.sheet.id, {});
    const rev = rows.entries[0].rev;
    const cleared = await marks.applyChanges(actor, detail.sheet.id, {
      changes: [change({ score: null, expectedRev: rev })],
    });
    expect(cleared.results[0].entry).toMatchObject({
      score: null,
      status: null,
      rev: rev + 1,
    });
    const stale = await marks.applyChanges(actor, detail.sheet.id, {
      changes: [change({ score: 19, expectedRev: rev })],
    });
    expect(stale.results[0].result).toBe('conflict');
    windowOpen = true;
    expect(await grades.findStudentResults(String(studentId))).toHaveLength(0);
  });

  it('rejects the conflicting Excel row after a newer coursework edit', async () => {
    const detail = await open('coursework');
    const mark = (await workbook.workbook(actor, detail.sheet.id)).rows[0]
      .components.coursework;
    if (!mark) {
      await expect(
        marks.applyChanges(actor, detail.sheet.id, {
          changes: [change({ score: 17, attendanceMark: 4, quizzesMark: 13 })],
        }),
      ).resolves.toMatchObject({ summary: { ok: 1 } });
    }
    await expect(
      marks.applyChanges(actor, detail.sheet.id, {
        expectedSchemeVersion: 999,
        changes: [
          change({
            score: 17.5,
            attendanceMark: 5,
            quizzesMark: 12.5,
            expectedRev: 1,
          }),
        ],
      }),
    ).rejects.toMatchObject({ response: { code: 'SCHEME_CHANGED' } });
    const preview = await workbook.preview(actor, detail.sheet.id, [
      {
        studentId: String(studentId),
        studentCode: 'SYNTH260001',
        score: 18,
        attendanceMark: 4,
        quizzesMark: 14,
        expectedRev: 1,
      },
    ]);
    const newerEdit = await marks.applyChanges(actor, detail.sheet.id, {
      changes: [
        change({
          score: 19,
          attendanceMark: 5,
          quizzesMark: 14,
          expectedRev: 1,
        }),
      ],
    });
    expect(newerEdit.summary).toMatchObject({ ok: 1, invalid: 0, conflict: 0 });
    expect(newerEdit.results[0].entry).toMatchObject({ score: 19, rev: 2 });
    await expect(
      workbook.commit(actor, detail.sheet.id, preview.previewId),
    ).resolves.toMatchObject({
      summary: { ok: 0, conflict: 1 },
      results: [{ code: 'rev_mismatch', current: { score: 19, rev: 2 } }],
    });
    expect(
      (await workbook.workbook(actor, detail.sheet.id)).rows[0].components
        .coursework?.score,
    ).toBe(19);
  });

  it('serializes a lock against a concurrent final draft write', async () => {
    const detail = await open('final');
    const op = change();
    const results = await Promise.allSettled([
      marks.applyChanges(actor, detail.sheet.id, { changes: [op] }),
      sheets.lock(reviewer, detail.sheet.id, 'Stop final entry'),
    ]);
    const saved =
      results[0].status === 'fulfilled' &&
      results[0].value.results[0].result === 'ok';
    expect(await auditModel.countDocuments({ opId: op.opId })).toBe(
      saved ? 1 : 0,
    );
    expect((await sheets.getSheet(actor, detail.sheet.id)).sheet.locked).toBe(
      true,
    );
    await expect(
      marks.applyChanges(actor, detail.sheet.id, { changes: [change()] }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('discovers a legacy course without an active flag for the administrator', async () => {
    const courses = await sheets.listCourses(actor, {
      academicYear: year,
      semester: 'first',
    });
    expect(
      courses.items.find((c) => c.courseId === String(courseId)),
    ).toMatchObject({ code: 'SYNTH101', rosterCount: 1 });
  });
  it('preserves previously published Control marks until their scope is explicitly migrated to snapshots', async () => {
    const id = new Types.ObjectId();
    await gradeModel.collection.insertOne({
      _id: id,
      studentId,
      studentCode: 'SYNTH260001',
      courseId: new Types.ObjectId(),
      courseCode: 'LEGACY-SAFE',
      courseName: 'Synthetic historical result',
      examType: 'midterm',
      grade: 14,
      maxGrade: 20,
      status: 'present',
      academicYear: year,
      semester: 'first',
      isPublished: true,
      controlManaged: true,
      rev: 1,
      controlApprovedRev: 1,
    });
    const previousWindow = windowOpen;
    windowOpen = true;
    try {
      expect(
        (await grades.findStudentResults(String(studentId))).find(
          (g) => g.courseCode === 'LEGACY-SAFE',
        ),
      ).toMatchObject({ grade: 14, isPublished: true });
    } finally {
      windowOpen = previousWindow;
      await gradeModel.deleteOne({ _id: id });
    }
  });

  it('releases an official 80/100 result, reconciles once, corrects with continuity and withdraws', async () => {
    academicSyncSpy.mockRestore();
    // An old stored coursework maximum must use the same /20 normalization as
    // grading-scheme reads and entry, without rescaling any awarded marks.
    await connection.models.GradingScheme.updateOne(
      { courseId, academicYear: year, semester: 'first' },
      { $set: { 'components.$[coursework].max': 40 } },
      { arrayFilters: [{ 'coursework.key': 'coursework' }] },
    );
    for (const [component, score] of [
      ['coursework', 17],
      ['midterm', 15],
      ['final', 48],
    ] as const) {
      let detail = await open(component);
      if (detail.sheet.locked)
        detail = await sheets.unlock(
          reviewer,
          detail.sheet.id,
          'Synthetic final release',
        );
      const view = await workbook.workbook(actor, detail.sheet.id);
      const current = view.rows[0].components[component];
      const saved = await marks.applyChanges(actor, detail.sheet.id, {
        changes: [
          change({
            score,
            expectedRev: current?.rev ?? 0,
            ...(component === 'coursework'
              ? { attendanceMark: 4, quizzesMark: 13 }
              : {}),
          }),
        ],
      });
      expect(saved.results[0].result).toBe('ok');
      detail = await sheets.getSheet(actor, detail.sheet.id);
      detail = await workbook.review(actor, detail.sheet.id, {
        action: 'SUBMIT',
        expectedRevision: detail.sheet.revision,
        reason: 'Synthetic complete result',
      });
      detail = await workbook.review(actor, detail.sheet.id, {
        action: 'SUBMIT_APPROVAL',
        expectedRevision: detail.sheet.revision,
        reason: 'Control review complete',
      });
      await workbook.review(reviewer, detail.sheet.id, {
        action: 'APPROVE',
        expectedRevision: detail.sheet.revision,
        reason: 'Synthetic independent review',
      });
    }
    const scope = {
      academicYear: year,
      semester: 'first' as const,
      courseCode: 'SYNTH101',
      examType: 'final' as const,
      isPublished: true,
    };
    const preview = await grades.previewControlRelease(scope);
    publishedReleasePreview = preview;
    const approved = await sheets.listCourses(actor, {
      academicYear: year,
      semester: 'first',
    });
    const finalBefore = approved.items
      .find((entry) => entry.code === 'SYNTH101')
      ?.components.find((entry) => entry.key === 'final');
    expect(finalBefore).toMatchObject({
      workflowState: 'APPROVED',
      releaseActive: false,
    });
    const dashboard = async () =>
      (
        await sheets.dashboard(actor, { academicYear: year, semester: 'first' })
      ).items.find((entry) => entry.code === 'SYNTH101');
    expect(await dashboard()).toMatchObject({
      recordedComponents: 3,
      results: 0,
      passed: 0,
    });
    expect(
      (await workbook.workbook(actor, finalBefore!.sheetId!)).componentStates,
    ).toEqual({
      coursework: 'APPROVED',
      midterm: 'APPROVED',
      final: 'APPROVED',
    });
    const beforePreview =
      await connection.models.StudentAcademicProfile.findOne({
        studentId,
      }).lean();
    const previousWindow = windowOpen;
    windowOpen = true;
    try {
      const studentPreview = await grades.previewStudentRelease({
        academicYear: scope.academicYear,
        semester: scope.semester,
        courseCode: scope.courseCode,
        examType: scope.examType,
        studentCode: 'SYNTH260001',
        releaseDigests: preview.releaseDigests,
      });
      expect(
        studentPreview.grades.find((grade) => grade.examType === 'final'),
      ).toMatchObject({ officialResult: { official: true, total: 80 } });
      expect(studentPreview.academic.completedCreditHours).toBe(3);
      expect(
        (await grades.findStudentResults(String(studentId))).some(
          (grade) => grade.examType === 'final',
        ),
      ).toBe(false);
      expect(
        await connection.models.StudentAcademicProfile.findOne({
          studentId,
        }).lean(),
      ).toEqual(beforePreview);
    } finally {
      windowOpen = previousWindow;
    }
    await grades.publishGrades(
      { ...scope, releaseDigests: preview.releaseDigests },
      reviewer._id,
    );
    windowOpen = true;
    const published = await sheets.listCourses(actor, {
      academicYear: year,
      semester: 'first',
    });
    expect(
      published.items
        .find((entry) => entry.code === 'SYNTH101')
        ?.components.find((entry) => entry.key === 'final'),
    ).toMatchObject({ releaseActive: true });
    expect(await dashboard()).toMatchObject({
      recordedComponents: 3,
      results: 1,
      passed: 1,
    });
    const unassigned = await sheets.dashboard(
      {
        ...actor,
        _id: new Types.ObjectId().toHexString(),
        role: 'staff',
        permissions: [
          PERMISSIONS.CONTROL_ACCESS,
          PERMISSIONS.CONTROL_SHEETS_VIEW,
        ],
      },
      { academicYear: year, semester: 'first' },
    );
    expect(unassigned.items).toEqual([]);
    const result = await grades.findStudentResults(String(studentId));
    expect(result).toHaveLength(2);
    expect(result.some((grade) => grade.examType === 'coursework')).toBe(false);
    expect(result.find((g) => g.examType === 'final')).toMatchObject({
      officialResult: {
        official: true,
        total: 80,
        totalMax: 100,
        passed: true,
      },
    });
    const academic = await connection
      .db!.collection(connection.models.StudentAcademicProfile.collection.name)
      .findOne({ studentId });
    expect(academic).toMatchObject({
      completedCourses: ['SYNTH101'],
      failedCourses: [],
      completedCreditHours: 3,
    });
    const firstGpa = academic!.gpa;
    expect(
      await connection
        .db!.collection('control_release_outbox')
        .countDocuments({ studentId, delivered: { $ne: true } }),
    ).toBe(0);
    const again = await grades.previewControlRelease(scope);
    await grades.publishGrades(
      { ...scope, releaseDigests: again.releaseDigests },
      reviewer._id,
    );
    expect(
      await connection.db!.collection('control_releases').countDocuments({
        'scope.courseId': courseId,
        'scope.component': 'final',
      }),
    ).toBe(1);
    expect(
      (await connection
        .db!.collection(
          connection.models.StudentAcademicProfile.collection.name,
        )
        .findOne({ studentId }))!.gpa,
    ).toBe(firstGpa);
  });

  it('keeps the previous result visible during correction and reverses academic effects on withdrawal', async () => {
    const scope = {
      academicYear: year,
      semester: 'first' as const,
      courseCode: 'SYNTH101',
      examType: 'final' as const,
      isPublished: true,
    };
    const preview = publishedReleasePreview;
    let detail = await open('final');
    detail = await workbook.review(reviewer, detail.sheet.id, {
      action: 'REOPEN',
      expectedRevision: detail.sheet.revision,
      reason: 'Synthetic correction with snapshot continuity',
    });
    const view = await workbook.workbook(actor, detail.sheet.id);
    await marks.applyChanges(actor, detail.sheet.id, {
      changes: [
        change({ score: 0, expectedRev: view.rows[0].components.final.rev }),
      ],
    });
    expect(
      (await grades.findStudentResults(String(studentId))).find(
        (g) => g.examType === 'final',
      ),
    ).toMatchObject({ grade: 48 });
    await expect(
      grades.publishGrades(
        { ...scope, releaseDigests: preview.releaseDigests },
        reviewer._id,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    detail = await sheets.getSheet(actor, detail.sheet.id);
    detail = await workbook.review(actor, detail.sheet.id, {
      action: 'SUBMIT',
      expectedRevision: detail.sheet.revision,
      reason: 'Synthetic corrected result',
    });
    detail = await workbook.review(actor, detail.sheet.id, {
      action: 'SUBMIT_APPROVAL',
      expectedRevision: detail.sheet.revision,
      reason: 'Control review complete',
    });
    await workbook.review(reviewer, detail.sheet.id, {
      action: 'APPROVE',
      expectedRevision: detail.sheet.revision,
      reason: 'Synthetic reviewed correction',
    });
    const replacement = await grades.previewControlRelease(scope);
    await expect(
      grades.publishGrades(
        { ...scope, releaseDigests: preview.releaseDigests },
        reviewer._id,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await grades.publishGrades(
      { ...scope, releaseDigests: replacement.releaseDigests },
      reviewer._id,
    );
    const academic = await connection
      .db!.collection(connection.models.StudentAcademicProfile.collection.name)
      .findOne({ studentId });
    expect(academic).toMatchObject({
      completedCourses: [],
      failedCourses: ['SYNTH101'],
      completedCreditHours: 0,
      gpa: 0,
      academicWarnings: 1,
    });
    await grades.publishGrades({ ...scope, isPublished: false }, reviewer._id);
    expect(
      (
        await sheets.dashboard(actor, { academicYear: year, semester: 'first' })
      ).items.find((entry) => entry.code === scope.courseCode),
    ).toMatchObject({ results: 0, passed: 0 });
    expect(await grades.findStudentResults(String(studentId))).toHaveLength(0);
    expect(
      await connection
        .db!.collection(
          connection.models.StudentAcademicProfile.collection.name,
        )
        .findOne({ studentId }),
    ).toMatchObject({
      completedCourses: [],
      failedCourses: [],
      completedCreditHours: 0,
      gpa: 0,
      academicWarnings: 0,
    });
    expect(
      await connection
        .db!.collection('control_release_outbox')
        .countDocuments({ studentId, delivered: { $ne: true } }),
    ).toBe(0);
  });

  it('reactivates a withdrawn release and retries without duplicating notifications', async () => {
    const scope = {
      academicYear: year,
      semester: 'first' as const,
      courseCode: 'SYNTH101',
      examType: 'final' as const,
      isPublished: true,
    };
    const detail = await open('final');
    const reactivate = await grades.previewControlRelease(scope);
    await grades.publishGrades(
      { ...scope, releaseDigests: reactivate.releaseDigests },
      reviewer._id,
    );
    expect(
      await connection
        .db!.collection(
          connection.models.StudentAcademicProfile.collection.name,
        )
        .findOne({ studentId }),
    ).toMatchObject({ failedCourses: ['SYNTH101'], academicWarnings: 1 });
    const notifications = await connection
      .db!.collection('notifications')
      .countDocuments({ targetStudentId: studentId });
    const repeat = await grades.previewControlRelease(scope);
    await grades.publishGrades(
      { ...scope, releaseDigests: repeat.releaseDigests },
      reviewer._id,
    );
    expect(
      await connection
        .db!.collection('notifications')
        .countDocuments({ targetStudentId: studentId }),
    ).toBe(notifications);
    expect(
      await connection.db!.collection('control_releases').countDocuments({
        'scope.courseId': courseId,
        'scope.component': 'final',
      }),
    ).toBe(2);
    await expect(
      grades.updateControlPolicy(
        detail.sheet.id,
        {
          passPercentage: 60,
          finalMinimumPercentage: 0,
          retake: 'latest',
          version: 2,
        },
        reviewer._id,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('publishes only ready selected courses and rolls back the entire batch on a stale digest', async () => {
    const fixtures = ['BATCH-A', 'BATCH-B', 'BATCH-C'].map((code) => ({
      _id: new Types.ObjectId(),
      code,
      studentId: new Types.ObjectId(),
      sheetId: new Types.ObjectId(),
    }));
    const term = { academicYear: '2097-2098', semester: 'first' as const };
    await connection.models.Course.collection.insertMany(
      fixtures.map(({ _id, code }) => ({
        _id,
        code,
        name: code,
        isActive: true,
        level: '2',
        semester: 'first',
        department: 'BIS',
      })),
    );
    await connection.models.CourseRegistration.collection.insertMany(
      fixtures.map(({ studentId, code }) => ({
        ...term,
        studentId,
        courses: [code],
        status: 'approved',
      })),
    );
    await connection.models.ControlSheet.collection.insertMany(
      fixtures.map(({ _id, code, sheetId }, index) => ({
        ...term,
        _id: sheetId,
        courseId: _id,
        courseCode: code,
        component: 'midterm',
        workflowState: index === 2 ? 'DRAFT' : 'APPROVED',
        revision: 1,
      })),
    );
    await gradeModel.collection.insertMany(
      fixtures.map(({ _id, code, studentId }) => ({
        ...term,
        courseId: _id,
        courseCode: code,
        studentId,
        studentCode: code,
        examType: 'midterm',
        grade: 18,
        maxGrade: 30,
        status: 'present',
        rev: 1,
        controlApprovedRev: 1,
        controlManaged: true,
        isPublished: false,
      })),
    );
    const courseObjectIds = fixtures.map(({ _id }) => _id);
    const courseIds = courseObjectIds.map(String);
    const scope = { ...term, examType: 'midterm' as const, isPublished: true };
    const addBatchStudent = async () => {
      const studentId = new Types.ObjectId();
      await connection.models.CourseRegistration.collection.insertOne({
        ...term,
        studentId,
        courses: ['BATCH-A'],
        status: 'approved',
      });
      await gradeModel.collection.insertOne({
        ...term,
        studentId,
        studentCode: String(studentId),
        courseId: fixtures[0]._id,
        courseCode: 'BATCH-A',
        examType: 'midterm',
        grade: 19,
        maxGrade: 30,
        status: 'present',
        rev: 1,
        controlApprovedRev: 1,
        controlManaged: true,
      });
      return studentId;
    };
    const removedStudentId = await addBatchStudent();
    const preview = await grades.previewControlRelease(
      { ...scope, courseIds },
      actor,
    );
    expect(preview).toHaveProperty('blocked', [
      expect.objectContaining({ courseCode: 'BATCH-C', reason: 'unapproved' }),
    ]);
    expect(preview.sheets).toHaveLength(2);
    expect(
      preview.sheets.find(({ courseCode }) => courseCode === 'BATCH-A'),
    ).toMatchObject({
      publication: {
        state: 'first',
        baseline: 'none',
        changes: { added: 2, changed: 0, removed: 0 },
      },
    });
    const ready = { ...scope, courseIds: courseIds.slice(0, 2) };
    const pointers = connection.db!.collection('control_release_pointers');
    const pointerFilter = {
      _id: { $in: fixtures.map(({ sheetId }) => sheetId) },
      active: true,
    };
    await expect(
      grades.publishSelectedControlReleases(
        {
          ...ready,
          releaseDigests: {
            ...preview.releaseDigests,
            [String(fixtures[1].sheetId)]: '0'.repeat(64),
          },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await pointers.countDocuments(pointerFilter)).toBe(0);
    expect(
      await gradeModel.countDocuments({
        courseId: { $in: courseObjectIds },
        isPublished: true,
      }),
    ).toBe(0);
    const initial = await grades.publishSelectedControlReleases(
      {
        ...ready,
        releaseDigests: preview.releaseDigests,
        releaseBaselines: Object.fromEntries(
          fixtures.slice(0, 2).map(({ sheetId }) => [String(sheetId), 'none']),
        ),
      },
      actor,
    );
    expect(initial.published).toHaveLength(2);
    expect(await pointers.countDocuments(pointerFilter)).toBe(2);
    expect(
      await gradeModel.countDocuments({
        courseId: { $in: courseObjectIds },
        isPublished: true,
      }),
    ).toBe(3);
    await connection.models.ControlSheet.updateOne(
      { _id: fixtures[2].sheetId },
      { $set: { workflowState: 'APPROVED' } },
    );
    await gradeModel.updateOne(
      { courseId: fixtures[0]._id, studentId: fixtures[0].studentId },
      { $set: { grade: 0, status: 'absent', rev: 2, controlApprovedRev: 2 } },
    );
    await connection.models.CourseRegistration.collection.deleteOne({
      ...term,
      studentId: removedStudentId,
    });
    await addBatchStudent();
    const mixed = await grades.previewControlRelease(
      { ...scope, courseIds },
      actor,
    );
    expect(mixed.sheets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          courseCode: 'BATCH-A',
          publication: expect.objectContaining({
            state: 'replacement',
            changes: { added: 1, changed: 1, removed: 1 },
          }),
        }),
        expect.objectContaining({
          courseCode: 'BATCH-B',
          publication: expect.objectContaining({ state: 'unchanged' }),
        }),
        expect.objectContaining({
          courseCode: 'BATCH-C',
          publication: expect.objectContaining({ state: 'first' }),
        }),
      ]),
    );
    const remaining = { ...scope, courseIds: courseIds.slice(2) };
    const next = await grades.previewControlRelease(remaining, actor);
    expect(next.sheets).toHaveLength(1);
    await grades.publishSelectedControlReleases(
      { ...remaining, releaseDigests: next.releaseDigests },
      actor,
    );
    expect(await pointers.countDocuments(pointerFilter)).toBe(3);
    const firstSheetId = String(fixtures[0].sheetId);
    const firstRelease = initial.published.find(
      ({ courseCode }) => courseCode === 'BATCH-A',
    )!;
    const firstCourse = { ...scope, courseIds: courseIds.slice(0, 1) };
    const publishFirst = {
      ...firstCourse,
      releaseDigests: { [firstSheetId]: mixed.releaseDigests[firstSheetId] },
      releaseBaselines: { [firstSheetId]: `active:${firstRelease.releaseId}` },
    };
    await grades.publishGrades(
      { ...scope, courseCode: 'BATCH-A', isPublished: false },
      actor._id,
    );
    await expect(
      grades.publishSelectedControlReleases(publishFirst, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    const withdrawn = await grades.previewControlRelease(firstCourse, actor);
    expect(withdrawn.sheets[0]).toMatchObject({
      publication: {
        state: 'withdrawn',
        baseline: `withdrawn:${firstRelease.releaseId}`,
      },
    });
    await connection.models.User.collection.insertOne({
      _id: new Types.ObjectId(reviewer._id),
      name: reviewer.name,
      role: 'admin',
    });
    const resumed = await grades.publishSelectedControlReleases(
      {
        ...publishFirst,
        releaseDigests: withdrawn.releaseDigests,
        releaseBaselines: {
          [firstSheetId]: `withdrawn:${firstRelease.releaseId}`,
        },
      },
      reviewer,
    );
    const reactivated = resumed.published[0];
    expect(reactivated.releaseId).not.toBe(firstRelease.releaseId);
    expect(reactivated.publishedBy).toBe(reviewer.name);
    expect(await grades.controlReleaseHistory(firstSheetId)).toMatchObject({
      activeReleaseId: reactivated.releaseId,
      releases: expect.arrayContaining([
        expect.objectContaining({
          _id: reactivated.releaseId,
          activatedAt: reactivated.activatedAt,
          publishedBy: { ar: reviewer.name, en: reviewer.name },
        }),
      ]),
    });
    await grades.publishGrades(
      { ...scope, courseCode: 'BATCH-A', isPublished: false },
      reviewer._id,
    );
    const republish = await grades.previewControlRelease(firstCourse, actor);
    await connection.models.User.collection.insertOne({
      _id: new Types.ObjectId(actor._id),
      name: actor.name,
      role: 'admin',
    });
    const repeated = await grades.publishSelectedControlReleases(
      {
        ...firstCourse,
        releaseDigests: republish.releaseDigests,
        releaseBaselines: {
          [firstSheetId]: `withdrawn:${reactivated.releaseId}`,
        },
      },
      actor,
    );
    expect(repeated.published[0].releaseId).toBe(reactivated.releaseId);
    expect(await grades.controlReleaseHistory(firstSheetId)).toMatchObject({
      activeReleaseId: reactivated.releaseId,
      releases: expect.arrayContaining([
        expect.objectContaining({
          _id: reactivated.releaseId,
          activatedAt: repeated.published[0].activatedAt,
          publishedBy: { ar: actor.name, en: actor.name },
        }),
      ]),
    });
  });

  it.each([true, false])(
    'approves confirmed blank exams and publishes complete registered students (financial hold: %s)',
    async (financialHold) => {
      const id = new Types.ObjectId();
      const code = 'HOLD-' + randomUUID().slice(0, 8).toUpperCase();
      const entered = new Types.ObjectId(),
        held = new Types.ObjectId(),
        cancelled = new Types.ObjectId();
      await connection.models.Course.collection.insertOne({
        _id: id,
        code,
        name: 'Financial deferral fixture',
        isActive: true,
        department: 'BIS',
        level: '1',
        semester: 'first',
        creditHours: 3,
      });
      await connection.models.User.collection.insertMany(
        [entered, held, cancelled].map((studentId, i) => ({
          _id: studentId,
          name: 'Hold fixture ' + i,
          studentCode: code + i,
          role: 'student',
          isActive: true,
        })),
      );
      await connection.models.CourseRegistration.collection.insertMany(
        [entered, held, cancelled].map((studentId) => ({
          studentId,
          courses: [code],
          academicYear: year,
          semester: 'first',
          status: 'approved',
        })),
      );
      await connection.models.StudentProfile.collection.insertMany([
        {
          userId: held,
          isBlocked: financialHold,
          tuitionFeesStatus: financialHold ? 'unpaid' : 'paid',
        },
        { userId: cancelled, officialEnrollmentStatus: 'CANCELLED' },
      ]);
      await gradeModel.collection.insertMany(
        (['coursework', 'midterm', 'final'] as const).flatMap((component) =>
          [entered, held]
            .filter(
              (studentId) =>
                studentId === entered || component === 'coursework',
            )
            .map((studentId) => ({
              studentId,
              studentCode: code + (studentId === entered ? 0 : 1),
              courseId: id,
              courseCode: code,
              academicYear: year,
              semester: 'first',
              examType: component,
              grade:
                component === 'coursework'
                  ? 17
                  : component === 'midterm'
                    ? 25
                    : 38,
              maxGrade:
                component === 'coursework'
                  ? 20
                  : component === 'midterm'
                    ? 30
                    : 50,
              status: 'present',
              rev: 1,
              controlManaged: true,
              isPublished: false,
              ...(component === 'coursework'
                ? { attendanceMark: 4, quizzesMark: 13 }
                : {}),
            })),
        ),
      );
      await gradeModel.collection.insertOne({
        studentId: cancelled,
        studentCode: code + '2',
        courseId: id,
        courseCode: code,
        academicYear: year,
        semester: 'first',
        examType: 'midterm',
        grade: 25,
        maxGrade: 30,
        status: 'present',
        rev: 1,
        controlManaged: true,
        isPublished: false,
      });
      for (const component of ['coursework', 'midterm', 'final'] as const) {
        let detail = await sheets.openSheet(actor, {
          courseId: String(id),
          academicYear: year,
          semester: 'first',
          component,
        });
        for (const action of ['SUBMIT', 'SUBMIT_APPROVAL'] as const) {
          const reviewed = await workbook.review(actor, detail.sheet.id, {
            action,
            expectedRevision: detail.sheet.revision,
            allowMissing: true,
          });
          expect(reviewed.reviewSummary?.excludedCount).toBe(
            component === 'midterm' ? 1 : 0,
          );
          detail = reviewed;
        }
        const selection = {
          academicYear: year,
          semester: 'first' as const,
          courseIds: [String(id)],
          components: [component],
        };
        if (!financialHold && component === 'midterm') {
          const blocked = await workbook.previewBulkApproval(actor, selection);
          expect(blocked.rows[0]).toMatchObject({
            reason: 'RESULT_INCOMPLETE',
            reviewSummary: { missingCount: 1, excludedCount: 1 },
          });
        }
        const ready = await workbook.previewBulkApproval(actor, {
          ...selection,
          allowMissing: true,
        });
        expect(ready.rows[0]).toMatchObject({ sheetId: detail.sheet.id });
        const bulk = await workbook.bulkApprove(actor, {
          sheets: [
            {
              sheetId: detail.sheet.id,
              expectedRevision: detail.sheet.revision,
            },
          ],
          allowMissing: true,
        });
        expect(bulk.results[0]).toMatchObject({ approved: true });
        const snapshot = await connection.models.ControlSheet.findById(
          detail.sheet.id,
        ).lean<{
          tuitionDeferredStudentIds: string[];
          unenteredStudentIds: string[];
        }>();
        expect(snapshot?.tuitionDeferredStudentIds).toEqual(
          component === 'coursework' || !financialHold ? [] : [String(held)],
        );
        expect(snapshot?.unenteredStudentIds).toEqual(
          component === 'coursework' ? [] : [String(held)],
        );
      }
      const scope = {
        academicYear: year,
        semester: 'first' as const,
        courseCode: code,
        examType: 'final' as const,
        isPublished: true,
      };
      const preview = await grades.previewControlRelease(scope);
      expect(preview.sheets[0].students).toBe(1);
      await grades.publishGrades(
        { ...scope, releaseDigests: preview.releaseDigests },
        actor._id,
      );
      // Removing the financial hold does not fabricate a grade or a new result.
      await connection.models.StudentProfile.updateOne(
        { userId: held },
        { $set: { isBlocked: false, tuitionFeesStatus: 'paid' } },
      );
      expect(
        await gradeModel.countDocuments({
          courseId: id,
          studentId: held,
          examType: { $in: ['midterm', 'final'] },
        }),
      ).toBe(0);
      const release = await connection
        .db!.collection('control_releases')
        .findOne({ 'scope.courseId': id, 'scope.component': 'final' });
      expect(release?.results).toHaveLength(1);
      expect(String(release?.results[0].studentId)).toBe(String(entered));
      expect(release?.results[0].result.total).toBe(80);
      expect(
        release?.marks.every(
          (mark: { studentId: Types.ObjectId }) =>
            String(mark.studentId) !== String(cancelled),
        ),
      ).toBe(true);
      const excludedMark = await gradeModel
        .findOne({ courseId: id, studentId: cancelled })
        .lean();
      expect(excludedMark).toMatchObject({ grade: 25, isPublished: false });
      expect(excludedMark?.controlApprovedRev).toBeUndefined();
      expect(
        (await grades.previewControlRelease(scope)).sheets[0].students,
      ).toBe(1);
    },
  );
  it('applies midterm grace once, caps marks and safely retries concurrent requests', async () => {
    const id = new Types.ObjectId();
    const code = 'GRACE-' + randomUUID().slice(0, 8).toUpperCase();
    const students = Array.from({ length: 8 }, () => new Types.ObjectId());
    await connection.models.Course.collection.insertOne({
      _id: id,
      code,
      name: 'Grace fixture',
      isActive: true,
      department: 'BIS',
      level: '1',
      semester: 'first',
      creditHours: 3,
    });
    await connection.models.User.collection.insertMany(
      students.map((_id, i) => ({
        _id,
        studentCode: code + i,
        name: 'Grace student ' + i,
        role: 'student',
        isActive: true,
      })),
    );
    await connection.models.CourseRegistration.collection.insertMany(
      students.map((studentId) => ({
        studentId,
        courses: [code],
        academicYear: year,
        semester: 'first',
        status: 'approved',
      })),
    );
    await connection.models.StudentProfile.collection.insertOne({
      userId: students[6],
      isBlocked: true,
      tuitionFeesStatus: 'unpaid',
    });
    await gradeModel.collection.insertMany(
      [0, 1, 28, 30, 0, 0, 10].map((grade, i) => ({
        studentId: students[i],
        studentCode: code + i,
        courseId: id,
        courseCode: code,
        academicYear: year,
        semester: 'first',
        examType: 'midterm',
        grade,
        maxGrade: 30,
        status: i === 4 ? 'absent' : i === 5 ? 'banned' : 'present',
        rev: 1,
        isPublished: false,
      })),
    );
    const detail = await sheets.openSheet(actor, {
      courseId: String(id),
      academicYear: year,
      semester: 'first',
      component: 'midterm',
    });
    const grace = new ControlGraceService(
      connection.models.ControlSheet as never,
      gradeModel,
      connection.models.StudentProfile as never,
      auditModel,
      new ControlAccessService(
        connection.models.Course as never,
        connection.models.CourseStaffAssignment as never,
      ),
      sheets,
      new GradingSchemeService(
        connection.models.GradingScheme as never,
        gradeModel,
        auditModel,
      ),
    );
    const preview = await grace.preview(actor, detail.sheet.id, {
      amount: 5,
      expectedRevision: detail.sheet.revision,
    });
    expect(preview.counts).toMatchObject({
      changed: 3,
      capped: 1,
      absentOrBanned: 2,
      held: 1,
      unentered: 1,
    });
    const dto = {
      amount: 5,
      expectedRevision: detail.sheet.revision,
      digest: preview.digest,
      operationId: randomUUID(),
    };
    const [first, retry] = await Promise.all([
      grace.apply(actor, detail.sheet.id, dto),
      grace.apply(actor, detail.sheet.id, dto),
    ]);
    expect(first).toEqual(retry);
    const stored = await gradeModel
      .find({ courseId: id })
      .sort({ studentCode: 1 })
      .lean();
    expect(stored.map((mark) => mark.grade)).toEqual([5, 6, 30, 30, 0, 0, 10]);
    expect(stored.map((mark) => mark.rev)).toEqual([2, 2, 2, 1, 1, 1, 1]);
    expect(
      await gradeModel.countDocuments({ courseId: id, studentId: students[7] }),
    ).toBe(0);
    expect(
      await auditModel.countDocuments({ courseId: id, action: 'GRACE' }),
    ).toBe(4);
    await expect(
      grace.apply(actor, detail.sheet.id, {
        ...dto,
        operationId: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      (await sheets.getSheet(actor, detail.sheet.id)).sheet.grace,
    ).toMatchObject({ amount: 5, changed: 3 });
  });
  it('loads, independently reviews and previews a full 3001-student course without truncating any component', async () => {
    const largeCourse = new Types.ObjectId();
    const code = 'SCALE-' + randomUUID().slice(0, 8).toUpperCase();
    const count = 3001;
    const students = Array.from({ length: count }, (_, i) => ({
      _id: new Types.ObjectId(),
      name: 'Synthetic scale ' + i,
      studentCode: 'SCALE' + String(i).padStart(5, '0'),
      email: code + '-' + i + '@example.invalid',
      role: 'student',
      isActive: true,
    }));
    await connection.models.Course.collection.insertOne({
      _id: largeCourse,
      code,
      name: 'Synthetic scale course',
      isActive: true,
      department: 'BIS',
      level: '1',
      semester: 'first',
      creditHours: 3,
    });
    await connection.models.User.collection.insertMany(students);
    await connection.models.CourseRegistration.collection.insertMany(
      students.map((student) => ({
        studentId: student._id,
        courses: [code],
        academicYear: year,
        semester: 'first',
        status: 'approved',
      })),
    );
    await gradeModel.collection.insertMany(
      students.flatMap((student) =>
        (['coursework', 'midterm', 'final'] as const).map((component) => ({
          studentId: student._id,
          studentCode: student.studentCode,
          courseId: largeCourse,
          courseCode: code,
          academicYear: year,
          semester: 'first',
          examType: component,
          grade:
            component === 'coursework' ? 17 : component === 'midterm' ? 15 : 48,
          maxGrade:
            component === 'final' ? 50 : component === 'midterm' ? 30 : 20,
          status: 'present',
          rev: 1,
          controlManaged: true,
          isPublished: false,
          ...(component === 'coursework'
            ? { attendanceMark: 4, quizzesMark: 13 }
            : {}),
        })),
      ),
    );
    const times: Record<string, number> = {};
    for (const component of ['coursework', 'midterm', 'final'] as const) {
      const detail = await sheets.openSheet(actor, {
        courseId: String(largeCourse),
        academicYear: year,
        semester: 'first',
        component,
      });
      const started = performance.now();
      const view = await workbook.workbook(actor, detail.sheet.id);
      times[component + 'WorkbookMs'] = performance.now() - started;
      expect(view.rows).toHaveLength(count);
      expect(new Set(view.rows.map((row) => row.studentId)).size).toBe(count);
      expect(view.rows[0].components.final?.score).toBe(48);
      expect(view.rows.at(-1)?.studentCode).toBe('SCALE03000');
      let submitted = await workbook.review(actor, detail.sheet.id, {
        action: 'SUBMIT',
        expectedRevision: view.revision,
        reason: 'Synthetic scale submission',
      });
      submitted = await workbook.review(actor, detail.sheet.id, {
        action: 'SUBMIT_APPROVAL',
        expectedRevision: submitted.sheet.revision,
        reason: 'Control scale review complete',
      });
      await workbook.review(reviewer, detail.sheet.id, {
        action: 'APPROVE',
        expectedRevision: submitted.sheet.revision,
        reason: 'Independent scale review',
      });
    }
    const started = performance.now();
    const preview = await grades.previewControlRelease({
      courseCode: code,
      academicYear: year,
      semester: 'first',
      examType: 'final',
      isPublished: true,
    });
    times.finalPreviewMs = performance.now() - started;
    expect(preview.sheets).toHaveLength(1);
    expect(preview.sheets[0].students).toBe(count);
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { resolve } = await import('node:path');
    const output = fileURLToPath(
      new URL('../../../../outputs/control-scale/', import.meta.url),
    );
    await mkdir(output, { recursive: true });
    await writeFile(
      resolve(output, '3001-students.json'),
      JSON.stringify(
        {
          students: count,
          marks: count * 3,
          times,
          environment:
            'isolated localhost replica set; synthetic records; single request measurements, not p95 or production SLA',
          verified: [
            'all roster identities',
            'all component marks',
            'independent approval',
            'full official release preview count',
          ],
        },
        null,
        2,
      ),
    );
  }, 120000);
  it('commits a 501-row XLSX in two idempotent batches without changing the default scheme version', async () => {
    const largeCourse = new Types.ObjectId();
    const code = 'BATCH-' + randomUUID().slice(0, 8).toUpperCase();
    const students = Array.from({ length: 501 }, (_, i) => ({
      _id: new Types.ObjectId(),
      name: 'Synthetic batch ' + i,
      studentCode: code + '-' + String(i).padStart(4, '0'),
      email: code + '-' + i + '@example.invalid',
      role: 'student',
      isActive: true,
    }));
    await connection.models.Course.collection.insertOne({
      _id: largeCourse,
      code,
      name: 'Synthetic import course',
      isActive: true,
      department: 'BIS',
      level: '1',
      semester: 'first',
      creditHours: 3,
    });
    await connection.models.User.collection.insertMany(students);
    await connection.models.CourseRegistration.collection.insertMany(
      students.map((student) => ({
        studentId: student._id,
        courses: [code],
        academicYear: year,
        semester: 'first',
        status: 'approved',
      })),
    );
    const detail = await sheets.openSheet(actor, {
      courseId: String(largeCourse),
      academicYear: year,
      semester: 'first',
      component: 'midterm',
    });
    const { default: ExcelJS } = await import('exceljs');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      await workbook.template(actor, detail.sheet.id, 'midterm'),
    );
    expect(book.worksheets).toHaveLength(1);
    const page = book.worksheets[0];
    for (let row = 2; row <= 502; row++) page.getCell('C' + row).value = 15;
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    const fileName = 'درجات الميدترم.xlsx';
    const first = await workbook.previewFile(
      actor,
      detail.sheet.id,
      bytes,
      0,
      Buffer.from(fileName, 'utf8').toString('latin1'),
    );
    const initialSecond = await workbook.previewFileBatch(
      actor,
      detail.sheet.id,
      first.remainingBatchIds[0],
    );
    expect(first.valid).toBe(500);
    expect(initialSecond.valid).toBe(1);
    const firstResult = await workbook.commit(
      actor,
      detail.sheet.id,
      first.previewId,
    );
    expect(firstResult).toMatchObject({ summary: { ok: 500 } });
    await expect(
      workbook.commit(actor, detail.sheet.id, first.previewId),
    ).resolves.toEqual(firstResult);
    const result = await workbook.commit(
      actor,
      detail.sheet.id,
      initialSecond.previewId,
    );
    expect(result).toMatchObject({ summary: { ok: 1 } });
    expect(await gradeModel.countDocuments({ courseId: largeCourse })).toBe(
      501,
    );
    expect(
      await auditModel.countDocuments({
        courseId: largeCourse,
        source: 'XLSX',
      }),
    ).toBe(501);
    expect(
      await auditModel
        .findOne({ courseId: largeCourse, 'importSource.batchNumber': 2 })
        .lean(),
    ).toMatchObject({
      actorId: new Types.ObjectId(actor._id),
      importSource: {
        fileName,
        sourceRow: 502,
        uploadId: first.provenance?.uploadId,
      },
    });
    const report = new ExcelJS.Workbook();
    await report.xlsx.load(
      await workbook.exportErrors(
        actor,
        detail.sheet.id,
        initialSecond.previewId,
      ),
    );
    const reviewPage = report.getWorksheet('Import review');
    expect(reviewPage?.getCell('B1').text).toBe(fileName);
    expect(reviewPage?.getCell('B2').text).toBe(actor.name);
    expect(reviewPage?.getCell('B5').text).toBe(actor.name);
    expect(reviewPage?.getCell('A10').value).toBe(502);
    expect(
      (await workbook.workbook(actor, detail.sheet.id)).rows.filter(
        (row) => row.score === 15,
      ),
    ).toHaveLength(501);
  }, 120000);
  it.each(['absent', 'excused'] as const)('partial %s', async (state) => {
    const course = new Types.ObjectId();
    const code = 'PARTIAL-' + randomUUID().slice(0, 6).toUpperCase();
    const learners = Array.from({ length: 4 }, (_, i) => ({
      _id: new Types.ObjectId(),
      role: 'student',
      name: 'Synthetic partial learner ' + i,
      studentCode: code + '-' + i,
    }));
    await connection.models.Course.collection.insertOne({
      _id: course,
      code,
      name: 'Synthetic partial course',
      isActive: true,
      department: 'BIS',
      level: '1',
      semester: 'first',
      creditHours: 3,
    });
    await connection.models.User.collection.insertMany(learners);
    await connection.models.CourseRegistration.collection.insertMany(
      learners.map((learner) => ({
        studentId: learner._id,
        courses: [code],
        academicYear: year,
        semester: 'first',
        status: 'approved',
      })),
    );
    const { sheet } = await sheets.openSheet(actor, {
      courseId: String(course),
      academicYear: year,
      semester: 'first',
      component: 'midterm',
    });
    const [approved, returning, held, outside] = learners;
    await marks.applyChanges(actor, sheet.id, {
      changes: [
        change({ studentId: String(approved._id), score: 18 }),
        change({
          studentId: String(returning._id),
          score: null,
          status: state,
        }),
      ],
    });
    await gradeModel.updateMany(
      { courseId: course },
      { $set: { controlApprovedRev: 1, isPublished: true } },
    );
    await connection.models.ControlSheet.collection.updateOne(
      { _id: new Types.ObjectId(sheet.id) },
      {
        $set: {
          workflowState: 'PARTIAL_OPEN',
          approvedAt: new Date(),
          partialCycle: {
            phase: 'EDITING',
            cycleId: randomUUID(),
            revision: 0,
            openedBy: actor._id,
            openedAt: new Date(),
            allowedStudentIds: [String(returning._id), String(held._id)],
            includeExcused: state === 'excused',
          },
        },
      },
    );
    const { default: ExcelJS } = await import('exceljs');
    const template = await workbook.template(actor, sheet.id, 'midterm');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(template);
    expect([
      book.worksheets[0].getCell('A2').text,
      book.worksheets[0].getCell('A3').text,
    ]).toEqual([returning.studentCode, held.studentCode]);
    expect(book.worksheets[0].rowCount).toBe(3);

    const rows = learners.map((learner, i) => ({
      studentCode: learner.studentCode,
      score: 21,
      status: 'present',
      expectedRev: i < 2 ? 1 : 0,
    }));
    const preview = await workbook.preview(actor, sheet.id, rows);
    expect(preview.changes.map((row) => row.studentId)).toEqual([
      String(returning._id),
      String(held._id),
    ]);
    expect(preview.errors).toEqual([
      expect.stringContaining('Submit a grade petition'),
      expect.stringContaining('not included in the active partial entry cycle'),
    ]);
    await connection.models.StudentProfile.collection.insertOne({
      userId: held._id,
      isBlocked: true,
      tuitionFeesStatus: 'unpaid',
    });
    const receipt = await workbook.commit(actor, sheet.id, preview.previewId);
    expect(receipt).toMatchObject({
      summary: { ok: 1, forbidden: 1 },
      confirmedBy: actor.name,
    });
    expect(
      await gradeModel
        .findOne({ courseId: course, studentId: approved._id })
        .lean(),
    ).toMatchObject({ grade: 18, rev: 1 });
    expect(
      await gradeModel.countDocuments({
        courseId: course,
        studentId: { $in: [held._id, outside._id] },
      }),
    ).toBe(0);

    const retry = await workbook.preview(actor, sheet.id, [
      { ...rows[1], score: 22, expectedRev: 2 },
    ]);
    expect(retry.valid).toBe(1);
    await connection.models.ControlSheet.collection.updateOne(
      { _id: new Types.ObjectId(sheet.id) },
      { $set: { 'partialCycle.phase': 'PENDING_APPROVAL' } },
    );
    await expect(
      workbook.commit(actor, sheet.id, retry.previewId),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      await gradeModel
        .findOne({ courseId: course, studentId: returning._id })
        .lean(),
    ).toMatchObject({ grade: 21, rev: 2 });
  });

  it.each(['absent', 'banned', 'incomplete'] as const)(
    'publishes a %s final with retained contributions and no student coursework payload',
    async (status) => {
      const learner = new Types.ObjectId(),
        course = new Types.ObjectId();
      const code = `SYNTH-${status.toUpperCase()}`;
      await connection.models.User.collection.insertOne({
        _id: learner,
        role: 'student',
        studentCode: code,
        name: 'Synthetic status learner',
      });
      await connection.models.Course.collection.insertOne({
        _id: course,
        code,
        name: 'Synthetic exam status',
        creditHours: 3,
        academicLevel: '1',
        isActive: true,
      });
      await connection.models.StudentProfile.collection.insertOne({
        userId: learner,
        studentCode: code,
        fullName: 'Synthetic status learner',
        academicYear: year,
        semester: 'first',
        level: '1',
        isBlocked: false,
      });
      await connection.models.CourseRegistration.collection.insertOne({
        studentId: learner,
        academicYear: year,
        semester: 'first',
        courses: [code],
        status: 'approved',
      });
      await connection.models.StudentAcademicProfile.collection.insertOne({
        studentId: learner,
        academicLevel: '1',
        semester: 'first',
        gpa: 0,
        completedCourses: [],
        failedCourses: [],
        lowGradeCourses: [],
        academicWarnings: 0,
        completedCreditHours: 0,
      });
      for (const component of ['coursework', 'midterm', 'final'] as const) {
        let detail = await sheets.openSheet(actor, {
          courseId: String(course),
          academicYear: year,
          semester: 'first',
          component,
        });
        const saved = await marks.applyChanges(actor, detail.sheet.id, {
          changes: [
            {
              studentId: String(learner),
              score:
                component === 'final'
                  ? null
                  : component === 'midterm'
                    ? 15
                    : 17,
              status: component === 'final' ? status : 'present',
              expectedRev: 0,
              opId: randomUUID(),
              ...(component === 'coursework'
                ? { attendanceMark: 4, quizzesMark: 13 }
                : {}),
            },
          ],
        });
        expect(saved.results[0].result).toBe('ok');
        detail = await sheets.getSheet(actor, detail.sheet.id);
        detail = await workbook.review(actor, detail.sheet.id, {
          action: 'SUBMIT',
          expectedRevision: detail.sheet.revision,
          reason: 'Synthetic status submission',
        });
        detail = await workbook.review(actor, detail.sheet.id, {
          action: 'SUBMIT_APPROVAL',
          expectedRevision: detail.sheet.revision,
          reason: 'Control review complete',
        });
        await workbook.review(actor, detail.sheet.id, {
          action: 'APPROVE',
          expectedRevision: detail.sheet.revision,
          reason: 'Synthetic admin self approval',
        });
      }
      const scope = {
        academicYear: year,
        semester: 'first' as const,
        courseCode: code,
        examType: 'final' as const,
        isPublished: true,
      };
      const preview = await grades.previewControlRelease(scope);
      await grades.publishGrades(
        { ...scope, releaseDigests: preview.releaseDigests },
        actor._id,
      );
      await grades.updateGradesSettings({
        gradesSystemOpen: true,
        gradesLevelBasis: 'course',
        gradesPublishedLevels: ['1'],
        gradesPublishedExamTypes: ['midterm', 'final'],
        gradesOpenAt: null,
        gradesCloseAt: null,
      });
      windowOpen = true;
      try {
        const visible = await grades.findStudentResults(String(learner));
        expect(visible).toHaveLength(2);
        expect(visible.some((grade) => grade.examType === 'coursework')).toBe(
          false,
        );
        expect(
          visible.find((grade) => grade.examType === 'midterm'),
        ).toMatchObject({ grade: 15, status: 'present' });
        const final = visible.find((grade) => grade.examType === 'final');
        expect(final).toMatchObject({
          grade: 0,
          status,
          officialResult: {
            official: status !== 'incomplete',
            total: status === 'incomplete' ? null : 32,
            totalMax: 100,
            passed: false,
            gradePoints: status === 'incomplete' ? null : 0,
            letterGrade:
              status === 'incomplete' ? 'IC' : status === 'banned' ? 'FX' : 'F',
          },
        });
        expect(final).not.toHaveProperty('officialResult.components');
        expect(
          (
            await sheets.dashboard(actor, {
              academicYear: year,
              semester: 'first',
            })
          ).items.find((entry) => entry.code === code),
        ).toMatchObject({
          results: status === 'incomplete' ? 0 : 1,
          passed: 0,
        });
      } finally {
        windowOpen = false;
      }
    },
    60000,
  );
  it('resets only one course/term, keeps enrolments and audit, and withdraws snapshots', async () => {
    const dto = {
      courseCode: 'SYNTH-INCOMPLETE',
      academicYear: year,
      semester: 'first' as const,
      confirmation: 'SYNTH-INCOMPLETE',
      reason: 'Remove synthetic course test marks',
    };
    await expect(
      grades.resetControlCourse({ ...dto, confirmation: 'WRONG' }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    const course = await connection.models.Course.findOne({
      code: dto.courseCode,
    })
      .select('_id')
      .lean<{ _id: Types.ObjectId }>();
    if (!course) throw new Error('Synthetic reset course fixture is missing');
    const before = await gradeModel.countDocuments({
      courseCode: 'SYNTH101',
      cleared: { $ne: true },
    });
    const historyCount = await connection
      .db!.collection('control_releases')
      .countDocuments({ 'scope.courseId': course._id });
    const leaseId = new Types.ObjectId('0000000000000000000000c1');
    await connection.db!.collection('control_reconciliation_leases').updateOne(
      { _id: leaseId },
      {
        $set: {
          token: 'synthetic-busy-reset',
          expiresAt: new Date(Date.now() + 60000),
        },
      },
      { upsert: true },
    );
    try {
      await expect(grades.resetControlCourse(dto, actor)).rejects.toMatchObject(
        { response: { code: 'CONTROL_RESET_BUSY' } },
      );
      expect(
        await gradeModel.countDocuments({
          courseCode: dto.courseCode,
          cleared: { $ne: true },
        }),
      ).toBe(3);
    } finally {
      await connection
        .db!.collection('control_reconciliation_leases')
        .deleteOne({ _id: leaseId, token: 'synthetic-busy-reset' });
    }
    const result = await grades.resetControlCourse(dto, actor);
    expect(result.cleared).toBe(3);
    expect(
      await gradeModel.countDocuments({
        courseCode: dto.courseCode,
        cleared: { $ne: true },
      }),
    ).toBe(0);
    expect(
      await gradeModel.countDocuments({
        courseCode: 'SYNTH101',
        cleared: { $ne: true },
      }),
    ).toBe(before);
    expect(
      await connection
        .db!.collection('control_release_pointers')
        .countDocuments({ 'scope.courseId': course._id, active: true }),
    ).toBe(0);
    expect(
      await connection
        .db!.collection('control_releases')
        .countDocuments({ 'scope.courseId': course._id }),
    ).toBe(historyCount);
    const summary = await sheets.listCourses(actor, {
      academicYear: year,
      semester: 'first',
    });
    expect(
      summary.items
        .find((entry) => entry.code === dto.courseCode)
        ?.components.every(
          (entry) =>
            entry.workflowState === 'DRAFT' &&
            !entry.releaseActive &&
            entry.entered === 0,
        ),
    ).toBe(true);
    expect(
      await auditModel.countDocuments({
        courseId: course._id,
        action: 'CLEAR',
        reason: dto.reason,
      }),
    ).toBe(3);
    expect(
      await connection.models.CourseRegistration.countDocuments({
        courses: dto.courseCode,
      }),
    ).toBe(1);
    await grades.processControlReleases();
  });
  it('exports real course and level reports with fees and missing registration', async () => {
    const reportCourse = new Types.ObjectId();
    const code = 'REPORT-' + randomUUID().slice(0, 8).toUpperCase();
    const enrolled = new Types.ObjectId(),
      unregistered = new Types.ObjectId();
    await connection.models.Course.collection.insertOne({
      _id: reportCourse,
      code,
      name: 'Report course',
      isActive: true,
      level: '4',
      academicLevel: '4',
      semester: 'second',
      creditHours: 3,
    });
    await connection.models.User.collection.insertMany(
      [enrolled, unregistered].map((_id, index) => ({
        _id,
        role: 'student',
        studentCode: `${code}-${index}`,
        name: 'Report student',
      })),
    );
    await connection.models.StudentProfile.collection.insertMany(
      [enrolled, unregistered].map((userId, index) => ({
        userId,
        studentCode: `${code}-${index}`,
        fullName: 'Report student',
        level: '4',
        academicYear: year,
        semester: 'second',
        tuitionFeesStatus: index === 0 ? 'unpaid' : 'paid',
        isBlocked: index === 0,
      })),
    );
    await connection.models.CourseRegistration.collection.insertOne({
      studentId: enrolled,
      courses: [code],
      academicYear: year,
      semester: 'second',
      status: 'approved',
    });
    await gradeModel.collection.insertOne({
      studentId: enrolled,
      courseId: reportCourse,
      courseCode: code,
      examType: 'midterm',
      grade: 15,
      maxGrade: 20,
      status: 'present',
      academicYear: year,
      semester: 'second',
      rev: 1,
      isPublished: false,
    });
    const detail = await sheets.openSheet(actor, {
      courseId: String(reportCourse),
      component: 'midterm',
      academicYear: year,
      semester: 'second',
    });
    const access = new ControlAccessService(
      connection.models.Course as never,
      connection.models.CourseStaffAssignment as never,
    );
    const reports = new ControlReportsService(
      access,
      sheets,
      workbook,
      connection.models.Course as never,
      connection.models.StudentProfile as never,
      gradeModel,
      connection.models.CourseRegistration as never,
    );
    const { default: ExcelJS } = await import('exceljs');
    const courseBook = new ExcelJS.Workbook();
    await courseBook.xlsx.load(
      await reports.export(actor, detail.sheet.id, {
        type: 'course',
        academicYear: year,
        semester: 'second',
      }),
    );
    expect(courseBook.worksheets).toHaveLength(2);
    expect(courseBook.worksheets[0].getCell('F2').value).toBe(15);
    expect(courseBook.worksheets[0].getCell('L2').value).toBe('غير مسدد');
    const table = new ExcelJS.Workbook();
    await table.xlsx.load(
      await reports.export(actor, detail.sheet.id, {
        type: 'round-table',
        level: '4',
        academicYear: year,
        semester: 'second',
      }),
    );
    const page = table.worksheets[0];
    const dataRows: ExcelRow[] = [];
    page.eachRow((row, index) => {
      if (index > 1) dataRows.push(row);
    });
    expect(
      dataRows.find((row) => row.getCell(1).text === `${code}-0`)?.getCell(5)
        .text,
    ).toBe('مسجل');
    expect(
      dataRows.find((row) => row.getCell(1).text === `${code}-1`)?.getCell(5)
        .text,
    ).toBe('غير مسجل');
  });

  it('confirms Excel military withdrawals and publishes peers while registration reviews the withdrawal', async () => {
    academicSyncSpy.mockRestore();
    const term = { academicYear: '2097-2098', semester: 'second' as const };
    const registration = connection.model('CourseRegistration');
    const profiles = connection.model('StudentProfile');
    await connection.model('User').collection.insertMany([
      {
        _id: pmStudentId,
        role: 'student',
        studentCode: 'PM0001',
        name: 'Withdrawal student',
      },
      {
        _id: pmPeerId,
        role: 'student',
        studentCode: 'PM0002',
        name: 'Classmate',
      },
    ]);
    await registration.collection.insertMany(
      [pmStudentId, pmPeerId].map((id) => ({
        studentId: id,
        ...term,
        status: 'approved',
        courses: ['SYNTH101'],
        totalCreditHours: 3,
      })),
    );
    await profiles.collection.insertOne({
      userId: pmStudentId,
      studentCode: 'PM0001',
      fullName: 'Withdrawal student',
    });

    let finalId = '';
    for (const component of ['coursework', 'midterm', 'final'] as const) {
      const detail = await sheets.openSheet(actor, {
        courseId: String(courseId),
        ...term,
        component,
      });
      const saved = await marks.applyChanges(actor, detail.sheet.id, {
        changes: [pmStudentId, pmPeerId].map((id) =>
          change({
            studentId: String(id),
            ...(component === 'final' && id.equals(pmPeerId)
              ? { score: 50 }
              : {}),
          }),
        ),
      });
      expect(saved.summary.ok).toBe(2);
      if (component === 'final') {
        finalId = detail.sheet.id;
        continue;
      }
      await gradeModel.updateMany(
        { courseId, ...term, examType: component },
        { $set: { controlApprovedRev: 1 } },
      );
      await connection
        .model('ControlSheet')
        .updateOne(
          { _id: detail.sheet.id },
          { $set: { workflowState: 'APPROVED' } },
        );
    }

    const enrollment = new StudentEnrollmentService(
      profiles as never,
      connection.model('Course') as never,
      registration as never,
      {} as never,
      { delPattern: async () => {} } as never,
      {} as never,
      new ControlAccessService(
        connection.model('Course') as never,
        {} as never,
      ),
      grades,
    );
    const request = change({
      studentId: String(pmStudentId),
      score: undefined,
      expectedRev: 1,
      withdrawalRequested: true,
    });
    expect(
      (await marks.applyChanges(actor, finalId, { changes: [request] })).summary
        .ok,
    ).toBe(1);
    expect(
      (await marks.applyChanges(actor, finalId, { changes: [request] }))
        .results[0],
    ).toMatchObject({ duplicate: true });
    const enrollmentBefore = await enrollment.detail(String(pmStudentId), term);
    expect(enrollmentBefore).toMatchObject({
      totalCreditHours: 3,
      withdrawalRequests: [{ state: 'pending' }],
    });
    await enrollment.decideWithdrawal(
      reviewer,
      String(pmStudentId),
      request.opId,
      {
        ...term,
        expectedVersion: enrollmentBefore.version,
        markVersion: enrollmentBefore.withdrawalRequests[0].markVersion,
        rejectionReason: 'Review supporting documents',
        decision: 'reject',
      },
    );

    const excel = new (await import('exceljs')).default.Workbook();
    await excel.xlsx.load(await workbook.template(actor, finalId, 'final'));
    const sheet = excel.worksheets[0];
    const row = sheet
      .getRows(2, sheet.rowCount - 1)!
      .find((value) => value.getCell(1).text === 'PM0001')!;
    row.getCell(3).value = null;
    row.getCell(4).value = 'MW';
    const preview = await workbook.previewFile(
      actor,
      finalId,
      Buffer.from(await excel.xlsx.writeBuffer()),
    );
    expect(preview).toMatchObject({ valid: 1, withdrawalCount: 1 });
    await expect(
      workbook.commit(actor, finalId, preview.previewId),
    ).rejects.toThrow('Confirm the withdrawal');
    await expect(
      workbook.commit(actor, finalId, preview.previewId, true),
    ).resolves.toMatchObject({ summary: { ok: 1 } });
    expect(
      await gradeModel.countDocuments({
        courseId,
        studentId: pmStudentId,
        ...term,
        cleared: { $ne: true },
      }),
    ).toBe(3);

    for (const action of ['SUBMIT', 'SUBMIT_APPROVAL', 'APPROVE'] as const) {
      const detail = await sheets.getSheet(actor, finalId);
      await workbook.review(action === 'APPROVE' ? reviewer : actor, finalId, {
        action,
        expectedRevision: detail.sheet.revision,
      });
    }
    const releases = new ControlReleaseStore(connection);
    const activate = async () => {
      const final = await connection
        .model('ControlSheet')
        .findById(finalId)
        .lean<ControlSheet & { _id: Types.ObjectId }>();
      const session = await connection.startSession();
      try {
        return await session.withTransaction(() =>
          releases.activate(final!, reviewer._id, session),
        );
      } finally {
        await session.endSession();
      }
    };
    const initial = await activate();
    expect(initial.results.map(({ studentId: id }) => String(id))).toEqual([
      String(pmPeerId),
    ]);
    expect(await releases.studentMarks(pmStudentId)).toHaveLength(0);
    const current = await enrollment.detail(String(pmStudentId), term);
    for (const person of [actor, reviewer]) {
      await connection
        .model('User')
        .collection.updateOne(
          { _id: new Types.ObjectId(person._id) },
          { $set: { name: person.name, nameAr: person.name + ' AR' } },
          { upsert: true },
        );
    }
    const withdrawalQueue = await enrollment.listWithdrawals(reviewer, {
      ...term,
      state: 'pending',
      search: 'PM0001',
    });
    const pending = current.withdrawalRequests[0];
    expect(withdrawalQueue.items).toEqual([
      expect.objectContaining({
        id: pending.id,
        expectedVersion: current.version,
        markVersion: pending.markVersion,
      }),
    ]);
    expect(withdrawalQueue.groups).toEqual([
      expect.objectContaining({
        courseId,
        total: 1,
        pending: 1,
      }),
    ]);
    expect(withdrawalQueue.items[0]).toMatchObject({
      requester: actor.name,
      requesterAr: actor.name + ' AR',
    });
    expect(
      (await enrollment.listWithdrawals(reviewer, { ...term, view: 'mine' }))
        .total,
    ).toBe(0);
    expect(
      (
        await enrollment.listWithdrawals(actor, {
          ...term,
          view: 'mine',
          kind: 'military',
          courseId: String(courseId),
        })
      ).total,
    ).toBe(1);
    expect(pending.kind).toBe('military');
    const decision = {
      ...term,
      expectedVersion: current.version,
      markVersion: pending.markVersion,
      decision: 'approve' as const,
    };
    await expect(
      enrollment.decideWithdrawal(reviewer, String(pmStudentId), pending.id, {
        ...decision,
        markVersion: '0'.repeat(64),
      }),
    ).rejects.toThrow('CONTROL_WITHDRAWAL_MARKS_CHANGED');
    await enrollment.decideWithdrawal(
      reviewer,
      String(pmStudentId),
      pending.id,
      decision,
    );
    await enrollment.decideWithdrawal(
      reviewer,
      String(pmStudentId),
      pending.id,
      decision,
    );
    expect(await enrollment.detail(String(pmStudentId), term)).toMatchObject({
      courses: [],
      totalCreditHours: 0,
    });
    expect(
      await gradeModel.countDocuments({
        courseId,
        studentId: pmStudentId,
        ...term,
        cleared: true,
      }),
    ).toBe(3);
    expect(
      (await releases.studentMarks(pmPeerId)).find(
        (mark) => mark.examType === 'final',
      )?.officialResult,
    ).toMatchObject({
      official: true,
      total: 80,
      letterGrade: 'B+',
      gradePoints: 3.3,
    });
    const reviewed = await enrollment.listWithdrawals(reviewer, {
      requestId: withdrawalQueue.items[0].requestId,
    });
    expect(reviewed.items[0]).toMatchObject({
      state: 'approved',
      reviewer: reviewer.name,
      reviewerAr: reviewer.name + ' AR',
    });
    const activeWorkbook = await workbook.workbook(actor, finalId);
    expect(activeWorkbook.rows.map((row) => row.studentId)).not.toContain(
      String(pmStudentId),
    );
    const report = await workbook.workbook(actor, finalId, 'report');
    expect(report.rows).toContainEqual(
      expect.objectContaining({
        studentId: String(pmStudentId),
        withdrawal: 'approved',
      }),
    );
    const published = await activate();
    expect(await releases.studentMarks(pmStudentId)).toMatchObject([
      {
        status: 'withdrawn',
        officialResult: {
          letterGrade: 'MW',
          official: false,
          total: null,
          gradePoints: null,
        },
      },
    ]);

    const oldOutcomes = published.results.map((outcome) =>
      outcome.studentId.equals(pmPeerId)
        ? {
            ...outcome,
            result: { ...outcome.result, letterGrade: 'B', gradePoints: 3 },
          }
        : outcome,
    );
    await connection
      .db!.collection('control_releases')
      .updateOne({ _id: published._id }, { $set: { results: oldOutcomes } });
    const regrades = new OfficialScaleRegradeService(gradeModel, grades);
    const correction = await regrades.preview(term, 1);
    expect(correction).toMatchObject({
      controlChanges: 1,
      affectedStudents: 1,
    });
    const job = await regrades.start(term, correction.digest, actor._id);
    regradeJobIds.push(job.id);
    await expect(regrades.process(job.id)).resolves.toMatchObject({
      complete: true,
      stale: 0,
    });
    await expect(regrades.process(job.id)).resolves.toMatchObject({
      complete: true,
      done: 1,
    });
    expect(
      (await releases.studentMarks(pmPeerId)).find(
        (mark) => mark.examType === 'final',
      )?.officialResult,
    ).toMatchObject({ total: 80, letterGrade: 'B+', gradePoints: 3.3 });
    expect(
      (
        await connection
          .db!.collection('control_releases')
          .findOne({ _id: published._id })
      )?.results,
    ).toMatchObject(oldOutcomes);

    // The peer already has a published B+ in this course. Keep four A
    // results and verify the new GPA before any further publication.
    const others = ['OTHER1', 'OTHER2', 'OTHER3', 'OTHER4'];
    await registration.collection.updateOne(
      { studentId: pmPeerId, ...term },
      { $set: { courses: ['SYNTH101', ...others], totalCreditHours: 15 } },
    );
    await connection.models.StudentAcademicProfile.collection.insertOne({
      studentId: pmPeerId,
      academicLevel: '1',
      semester: 'second',
      completedCreditHours: 0,
      gpa: 0,
    });
    for (const code of others) {
      const otherId = new Types.ObjectId();
      await connection.models.Course.collection.insertOne({
        _id: otherId,
        code,
        name: code,
        creditHours: 3,
      });
      await gradeModel.create({
        ...term,
        studentId: pmPeerId,
        studentCode: 'PM0002',
        courseId: otherId,
        courseName: code,
        courseCode: code,
        examType: 'final',
        grade: 100,
        maxGrade: 100,
        status: 'present',
        isPublished: true,
      });
    }
    await grades.syncPublishedAcademicProgress([pmPeerId]);
    const peerProgress = () =>
      connection.models.StudentAcademicProfile.findOne({
        studentId: pmPeerId,
      }).lean();
    expect(await peerProgress()).toMatchObject({
      gpa: 3.86,
      completedCreditHours: 15,
    });
    const afterPublication = await marks.applyChanges(actor, finalId, {
      changes: [
        change({
          studentId: String(pmPeerId),
          expectedRev: 1,
          score: undefined,
          withdrawalRequested: true,
        }),
      ],
    });
    expect(afterPublication.summary.ok).toBe(1);
    const [peerRequest] = (
      await enrollment.listWithdrawals(reviewer, {
        ...term,
        state: 'pending',
        search: 'PM0002',
      })
    ).items;
    expect(await releases.studentMarks(pmPeerId)).toHaveLength(3);
    await enrollment.decideWithdrawal(
      reviewer,
      String(pmPeerId),
      peerRequest.id,
      {
        ...term,
        expectedVersion: peerRequest.expectedVersion,
        markVersion: peerRequest.markVersion,
        decision: 'approve',
      },
    );
    expect(
      await registration.findOne({ studentId: pmPeerId, ...term }).lean(),
    ).toMatchObject({ courses: others, totalCreditHours: 12 });
    expect(await releases.studentMarks(pmPeerId)).toHaveLength(0);
    expect(await peerProgress()).toMatchObject({
      gpa: 4,
      completedCreditHours: 12,
    });
  }, 90000);

  it('regrades historical Excel by exact term and rejects marks changed after preview', async () => {
    const scope = { academicYear: '2094-2095', semester: 'first' as const };
    const makeAttempt = async (semester: 'first' | 'second', total: number) =>
      gradeModel.create({
        ...scope,
        semester,
        studentId,
        studentCode: 'SYNTH1',
        courseId,
        courseCode: 'SYNTH101',
        courseName: 'Synthetic course',
        examType: 'final',
        grade: total,
        maxGrade: 100,
        status: 'present',
        historicalImport: true,
        isPublished: true,
        officialPointsScaleVersion: 1,
      });
    const target = await makeAttempt('first', 67);
    const other = await makeAttempt('second', 67);
    const service = new OfficialScaleRegradeService(gradeModel, grades);
    const before = await service.preview(scope, 1);
    expect(before).toMatchObject({ historicalChanges: 1, affectedStudents: 1 });
    await gradeModel.updateOne({ _id: target._id }, { $set: { grade: 68 } });
    await expect(
      service.start(scope, before.digest, actor._id),
    ).rejects.toThrow('SCALE_PREVIEW_STALE');
    const next = await service.preview(scope, 1);
    const job = await service.start(scope, next.digest, actor._id);
    regradeJobIds.push(job.id);
    await expect(service.process(job.id)).resolves.toMatchObject({
      complete: true,
      stale: 0,
    });
    const results = publishedLegacyOutcomes(
      await gradeModel.find({ _id: { $in: [target._id, other._id] } }).lean(),
    );
    expect(
      results.map(({ semester, officialResult }) => [
        semester,
        officialResult.total,
        officialResult.gradePoints,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['first', 68, 2.4],
        ['second', 67, 2.3],
      ]),
    );
  }, 30000);

  it('previews and applies 3,001 coursework rows in batches with stable results and protected manual marks', async () => {
    const courseId = new Types.ObjectId();
    const code = 'AUTO-' + randomUUID().slice(0, 8).toUpperCase();
    const term = { academicYear: year, semester: 'first' as const };
    const scope = { courseId, ...term };
    const operator = { ...actor, _id: String(new Types.ObjectId()) };
    const denied = {
      ...actor,
      _id: String(new Types.ObjectId()),
      role: 'staff' as const,
    };
    const users = Array.from({ length: 3001 }, (_, index) => ({
      _id: new Types.ObjectId(),
      role: 'student',
      name: 'Coursework fixture',
      studentCode: code + String(index).padStart(4, '0'),
      isActive: true,
    }));
    await connection.models.Course.collection.insertOne({
      _id: courseId,
      code,
      name: 'Coursework fixture',
      isActive: true,
    });
    await connection.models.User.collection.insertMany([
      ...users,
      {
        _id: new Types.ObjectId(operator._id),
        role: 'admin',
        name: operator.name,
        isActive: true,
      },
    ]);
    await connection.models.CourseRegistration.collection.insertMany(
      users.map(({ _id }) => ({
        studentId: _id,
        courses: [code],
        ...term,
        status: 'approved',
      })),
    );
    await gradeModel.collection.insertMany(
      users.flatMap((student) =>
        (['midterm', 'final'] as const).map((component) => ({
          ...scope,
          studentId: student._id,
          studentCode: student.studentCode,
          courseCode: code,
          examType: component,
          grade: component === 'midterm' ? 24 : 29,
          maxGrade: component === 'midterm' ? 30 : 50,
          status: 'present',
          rev: 1,
          controlManaged: true,
        })),
      ),
    );
    await gradeModel.collection.insertOne({
      ...scope,
      studentId: users[0]._id,
      studentCode: users[0].studentCode,
      courseCode: code,
      examType: 'coursework',
      grade: 11,
      maxGrade: 20,
      status: 'present',
      rev: 1,
      controlManaged: true,
    });
    const [target] = await Promise.all(
      (['coursework', 'midterm', 'final'] as const).map((component) =>
        sheets.openSheet(actor, {
          courseId: String(courseId),
          ...term,
          component,
        }),
      ),
    );
    const id = target.sheet.id;
    const initial = await coursework.settings(operator, id);
    expect(initial).toMatchObject({
      enabled: true,
      lowIc: false,
      eligible: true,
      midtermReviewBelow: 15,
      lowIcRange: [7, 8],
    });
    await expect(coursework.preview(denied, id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(coursework.configure(denied, initial)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    const bulk = jest.spyOn(gradeModel, 'bulkWrite');
    const savedRuns: string[] = [];
    let markReads = 0;
    const countMarkReads: Parameters<
      ReturnType<Connection['getClient']>['on']
    >[1] = (event) => {
      if (
        event.commandName === 'find' &&
        event.command?.find === gradeModel.collection.name
      )
        markReads++;
    };
    connection.getClient().on('commandStarted', countMarkReads);
    try {
      const firstPreview = await coursework.preview(operator, id);
      savedRuns.push(firstPreview.runId);
      const off = await coursework.configure(operator, {
        enabled: false,
        lowIc: false,
        version: initial.version,
      });
      await expect(coursework.preview(operator, id)).rejects.toThrow(
        'COURSEWORK_RULES_DISABLED',
      );
      await expect(
        coursework.enqueue(operator, id, firstPreview.runId),
      ).rejects.toThrow('COURSEWORK_RULES_DISABLED');
      const on = await coursework.configure(operator, {
        enabled: true,
        lowIc: true,
        version: off.version,
      });
      await expect(
        coursework.configure(operator, {
          enabled: true,
          lowIc: false,
          version: off.version,
        }),
      ).rejects.toThrow('COURSEWORK_SETTINGS_CHANGED');
      await expect(
        coursework.enqueue(operator, id, firstPreview.runId),
      ).rejects.toThrow('COURSEWORK_PREVIEW_STALE');
      markReads = 0;
      const started = performance.now();
      const preview = await coursework.preview(operator, id);
      const previewMs = performance.now() - started;
      savedRuns.push(preview.runId);
      expect(preview).toMatchObject({
        pages: 61,
        totalBatches: 13,
        counts: { change: 3000, protected: 1 },
      });
      expect(markReads).toBe(13);
      const last = await coursework.status(operator, id, preview.runId, 0, {
        search: users[3000].studentCode.toLowerCase(),
        status: 'change',
      });
      expect(last).toMatchObject({
        filteredCount: 1,
        pages: 1,
        rows: [{ studentCode: users[3000].studentCode }],
      });
      const protectedMarks = await coursework.status(
        operator,
        id,
        preview.runId,
        0,
        { status: 'protected' },
      );
      expect(protectedMarks.rows.map(({ studentCode }) => studentCode)).toEqual(
        [users[0].studentCode],
      );
      expect(
        preview.rows.find((row) => row.studentId.equals(users[2]._id))
          ?.calculation,
      ).toMatchObject({
        base: 18,
        score: 18,
        upgrade: 0,
        total: 71,
        letterGrade: 'C+',
        explanation: {
          initialTotal: 71,
          boost: { reason: 'already_passing', threshold: 50 },
          upgrade: { reason: 'grade_gap', required: 4, targetGrade: 'B' },
        },
      });
      await gradeModel.updateOne(
        { ...scope, studentId: users[1]._id, examType: 'final' },
        { $set: { grade: 28 }, $inc: { rev: 1 } },
      );
      const queued = await coursework.enqueue(operator, id, preview.runId);
      expect(queued.state).toBe('queued');
      await coursework.configure(operator, {
        enabled: true,
        lowIc: false,
        version: on.version,
      });
      const applyStarted = performance.now();
      markReads = 0;
      await coursework.processQueued();
      expect(
        await coursework.status(operator, id, preview.runId, 0),
      ).toMatchObject({ state: 'queued', processedBatches: 8 });
      await coursework.processQueued();
      const applyMs = performance.now() - applyStarted;
      expect(
        await coursework.status(operator, id, preview.runId, 0),
      ).toMatchObject({
        state: 'applied',
        applied: 2999,
        stale: 1,
        processedBatches: 13,
      });
      expect(
        await coursework.status(operator, id, preview.runId, 0, {
          status: 'stale',
        }),
      ).toMatchObject({
        filteredCount: 1,
        rows: [{ studentCode: users[1].studentCode, displayStatus: 'stale' }],
      });
      expect(
        await coursework.status(operator, id, preview.runId, 0, {
          status: 'saved',
        }),
      ).toMatchObject({ filteredCount: 2999 });
      expect(bulk).toHaveBeenCalledTimes(13);
      expect(markReads).toBe(13);
      expect(
        await gradeModel.countDocuments({
          ...scope,
          examType: 'coursework',
          'courseworkCalculation.runId': preview.runId,
        }),
      ).toBe(2999);
      expect(
        await gradeModel.findOne({
          ...scope,
          examType: 'coursework',
          studentId: users[0]._id,
        }),
      ).toMatchObject({ grade: 11, rev: 1 });
      expect(
        await gradeModel.countDocuments({
          ...scope,
          examType: 'coursework',
          isPublished: true,
        }),
      ).toBe(0);
      expect(
        await auditModel.countDocuments({
          ...scope,
          reason: 'Automatic coursework',
        }),
      ).toBe(2999);
      const retry = await coursework.enqueue(operator, id, preview.runId);
      expect(retry.state).toBe('applied');
      const refreshed = await coursework.preview(operator, id);
      savedRuns.push(refreshed.runId);
      expect(refreshed.counts).toMatchObject({
        unchanged: 2999,
        change: 1,
        protected: 1,
      });
      await coursework.enqueue(operator, id, refreshed.runId);
      await coursework.processQueued();
      await coursework.processQueued();
      await gradeModel.collection.updateMany(scope, [
        { $set: { controlApprovedRev: '$rev' } },
      ]);
      await connection.models.ControlSheet.collection.updateMany(scope, {
        $set: { workflowState: 'APPROVED' },
      });
      const final = await connection
        .model('ControlSheet')
        .findOne({ ...scope, component: 'final' })
        .lean<ControlSheet & { _id: Types.ObjectId }>();
      const store = new ControlReleaseStore(connection);
      const result = await store.preview(final!);
      expect(
        result.results.find((entry) => entry.studentId.equals(users[2]._id))
          ?.result,
      ).toMatchObject({
        official: true,
        total: 71,
        letterGrade: 'C+',
        gradePoints: 2.7,
      });
      await gradeModel.updateOne(
        { ...scope, studentId: users[2]._id, examType: 'final' },
        { $set: { grade: 28 }, $inc: { rev: 1, controlApprovedRev: 1 } },
      );
      await expect(store.preview(final!)).rejects.toThrow(
        'COURSEWORK_RECALCULATION_REQUIRED',
      );
      console.info(
        `Coursework 3001: preview ${Math.round(previewMs)} ms / 13 mark reads; apply ${Math.round(applyMs)} ms / 13 mark reads and write batches (local fixture)`,
      );
    } finally {
      connection.getClient().removeListener('commandStarted', countMarkReads);
      bulk.mockRestore();
      const ids = savedRuns.map((runId) => new Types.ObjectId(runId));
      await connection
        .db!.collection('control_coursework_batches')
        .deleteMany({ runId: { $in: ids } });
      await connection
        .db!.collection('control_coursework_runs')
        .deleteMany({ _id: { $in: ids } });
      await connection
        .db!.collection('control_coursework_settings')
        .deleteOne({ updatedBy: new Types.ObjectId(operator._id) });
    }
  }, 120000);
});
