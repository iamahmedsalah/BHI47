import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import type { WithdrawalKind } from '@student-portal/shared';

export type RegistrationSource = 'student' | 'advisor' | 'system';
export type RegistrationStatus = 'pending' | 'approved' | 'rejected';

export type CourseRegistrationDocument = CourseRegistration & Document;

export interface ControlWithdrawalRequest {
  kind?: WithdrawalKind;
  requestId: Types.ObjectId;
  courseId: Types.ObjectId;
  courseCode: string;
  courseName: string;
  studentCode: string;
  creditHours: number;
  state: 'pending' | 'approved' | 'rejected';
  operationId: string;
  requestedBy: Types.ObjectId;
  requestedAt: Date;
  reason?: string;
  decidedBy?: Types.ObjectId;
  decidedAt?: Date;
  rejectionReason?: string;
  removedMarks?: Array<{
    component: string;
    score: number;
    status: string;
    revision: number;
  }>;
}

@Schema({
  collection: 'course_registrations',
  timestamps: true,
})
export class CourseRegistration {
  @Prop({ type: [Object], default: undefined, select: false })
  controlWithdrawals?: ControlWithdrawalRequest[];

  @Prop({
    type: [
      {
        _id: false,
        action: { type: String, enum: ['add', 'withdraw'], required: true },
        courseCode: { type: String, required: true },
        actorId: { type: Types.ObjectId, required: true },
        at: { type: Date, required: true },
      },
    ],
    default: [],
    select: false,
  })
  administrativeChanges?: Array<{
    action: 'add' | 'withdraw';
    courseCode: string;
    actorId: Types.ObjectId;
    at: Date;
  }>;
  @Prop({
    type: [
      {
        _id: false,
        actorId: { type: Types.ObjectId, ref: 'User', required: true },
        reason: { type: String, required: true, maxlength: 500 },
        courseCode: { type: String, required: true },
        createdAt: { type: Date, required: true },
        currentCourseCount: { type: Number, required: true },
        proposedCourseCount: { type: Number, required: true },
        currentCreditHours: { type: Number, required: true },
        proposedCreditHours: { type: Number, required: true },
        maxCourses: { type: Number, required: true },
        maxCreditHours: { type: Number, required: true },
      },
    ],
    default: [],
    select: false,
  })
  administrativeLimitOverrides?: Array<
    import('@student-portal/shared').CourseEnrollmentLimitDetails & {
      actorId: Types.ObjectId;
      reason: string;
      courseCode: string;
      createdAt: Date;
    }
  >;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  studentId!: Types.ObjectId;

  @Prop({ type: [String], default: [] })
  courses!: string[];

  @Prop({ type: Types.ObjectId, ref: 'AdvisingPlan' })
  academicPlanId?: Types.ObjectId;

  @Prop({ required: true, default: '2026-2027' })
  academicYear!: string;

  @Prop({
    required: true,
    enum: ['first', 'second', 'summer'],
    default: 'first',
  })
  semester!: 'first' | 'second' | 'summer';

  @Prop({ required: true, min: 0 })
  totalCreditHours!: number;

  @Prop({
    type: String,
    required: true,
    enum: ['student', 'advisor', 'system'],
  })
  source!: RegistrationSource;

  @Prop({
    type: String,
    required: true,
    enum: ['pending', 'approved', 'rejected'],
    default: 'pending',
  })
  status!: RegistrationStatus;

  @Prop()
  advisorNotes?: string;

  @Prop({ type: Types.ObjectId, ref: 'User' })
  approvedBy?: Types.ObjectId;

  @Prop()
  approvedAt?: Date;

  @Prop()
  printableFormUrl?: string;

  @Prop({ default: 0 })
  editCount!: number;

  @Prop({ type: Types.ObjectId, ref: 'User' })
  lastEditedBy?: Types.ObjectId;

  @Prop()
  lastEditedAt?: Date;
}

export const CourseRegistrationSchema =
  SchemaFactory.createForClass(CourseRegistration);

CourseRegistrationSchema.index({ studentId: 1, createdAt: -1 });
CourseRegistrationSchema.index(
  { studentId: 1, academicYear: 1, semester: 1 },
  { unique: true },
);
CourseRegistrationSchema.index({ status: 1 });
// Control reads approved course rosters by term; include studentId so the
// identity-only roster query does not fetch every registration document.
CourseRegistrationSchema.index({
  academicYear: 1,
  semester: 1,
  status: 1,
  courses: 1,
  studentId: 1,
});
CourseRegistrationSchema.index({ studentId: 1, status: 1, createdAt: -1 });
CourseRegistrationSchema.index(
  { academicYear: 1, semester: 1, 'controlWithdrawals.courseId': 1 },
  {
    partialFilterExpression: {
      'controlWithdrawals.courseId': { $exists: true },
    },
  },
);
