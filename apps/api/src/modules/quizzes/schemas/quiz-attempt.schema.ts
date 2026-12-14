import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import type { QuizQuestion } from './quiz.schema';
import {
  QUIZ_ACTIVITY_KINDS,
  type QuizActivityEvent,
} from '@student-portal/shared';

export type QuizAttemptDocument = QuizAttempt & Document;

export type QuizAttemptStatus =
  'in_progress' | 'submitted' | 'terminated_by_exit' | 'timed_out';

export type QuizAttemptDevice = 'phone' | 'tablet' | 'computer' | 'unknown';

export class DraftAnswer {
  @Prop({ required: true })
  questionId!: string;

  @Prop({ type: Number, required: true })
  selectedOptionIndex!: number;
}

export type FinalQuizStatus = Exclude<QuizAttemptStatus, 'in_progress'>;

@Schema({ _id: false })
export class QuizFinalization {
  @Prop({ type: String, required: true })
  status!: FinalQuizStatus;

  @Prop({ type: [DraftAnswer], required: true })
  answers!: DraftAnswer[];

  @Prop({ type: Date, required: true })
  receivedAt!: Date;
}

@Schema({ _id: false })
class QuizAttemptActivity implements QuizActivityEvent {
  @Prop({ type: String, required: true })
  id!: string;

  @Prop({ type: String, enum: QUIZ_ACTIVITY_KINDS, required: true })
  kind!: QuizActivityEvent['kind'];
}

@Schema({
  collection: 'quiz_attempts',
  timestamps: true,
})
export class QuizAttempt {
  @Prop({ type: Array, default: undefined })
  assignedQuestions?: QuizQuestion[];

  @Prop({ type: Types.ObjectId, ref: 'Quiz', required: true })
  quizId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  studentId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Course', required: true })
  courseId!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  startedAt!: Date;

  @Prop({ type: Date })
  instructionsOpenedAt?: Date;

  @Prop({ type: Number })
  activityReopens?: number;

  @Prop({
    type: [SchemaFactory.createForClass(QuizAttemptActivity)],
    default: undefined,
  })
  activityEvents?: QuizActivityEvent[];

  @Prop({ type: Date, required: true })
  expiresAt!: Date;

  @Prop({
    type: String,
    enum: ['in_progress', 'submitted', 'terminated_by_exit', 'timed_out'],
    default: 'in_progress',
    index: true,
  })
  status!: QuizAttemptStatus;

  @Prop({ type: Boolean, default: false })
  allowResume!: boolean;

  @Prop({ type: String })
  activeClientId?: string;

  @Prop({ type: String })
  activeDevice?: QuizAttemptDevice;

  @Prop({ type: Number })
  draftRevision?: number;

  @Prop({ type: Number })
  strictExitLimit?: number;

  @Prop({ type: Number, default: 0 })
  exitCount!: number;

  @Prop({ type: [DraftAnswer], default: [] })
  draftAnswers!: DraftAnswer[];

  @Prop({ type: Date, default: Date.now })
  lastActiveAt!: Date;

  @Prop({ type: Date })
  submittedAt?: Date;

  @Prop({
    type: SchemaFactory.createForClass(QuizFinalization),
    default: undefined,
  })
  finalization?: QuizFinalization;
}

export const QuizAttemptSchema = SchemaFactory.createForClass(QuizAttempt);
QuizAttemptSchema.index({ quizId: 1, studentId: 1 }, { unique: true });
QuizAttemptSchema.index({ studentId: 1, status: 1 });
QuizAttemptSchema.index({ studentId: 1, status: 1, quizId: 1 });
QuizAttemptSchema.index({ quizId: 1, status: 1 });

QuizAttemptSchema.index({ status: 1, expiresAt: 1 });
