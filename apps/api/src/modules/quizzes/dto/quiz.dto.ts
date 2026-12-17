import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsArray,
  IsNumber,
  IsObject,
  IsBoolean,
  IsEnum,
  IsIn,
  Min,
  Max,
  ValidateNested,
  ValidateIf,
  IsDateString,
  IsMongoId,
  MaxLength,
  ArrayMaxSize,
  ArrayMinSize,
  IsUUID,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  QUIZ_RELEASE_MODES,
  QUIZ_QUESTION_MARKS,
  QUIZ_ACTIVITY_BATCH_SIZE,
  QUIZ_ACTIVITY_KINDS,
  QUIZ_INSTRUCTIONS_MAX_ELAPSED_MS,
  type QuizActivityKind,
  type QuizQuestionMarkDefaults,
  type QuizReleaseMode,
} from '@student-portal/shared';

export class QuizQuestionMarkDefaultsDto implements QuizQuestionMarkDefaults {
  @Type(() => Object)
  @IsIn(QUIZ_QUESTION_MARKS)
  mcq!: number;

  @Type(() => Object)
  @IsIn(QUIZ_QUESTION_MARKS)
  true_false!: number;
}

export class QuizDeliveryQuotaDto {
  @IsIn(['mcq', 'true_false'])
  type!: 'mcq' | 'true_false';

  @IsIn(QUIZ_QUESTION_MARKS)
  points!: number;

  @IsInt()
  @Min(0)
  @Max(50)
  count!: number;
}

export class QuizOptionImageDto {
  @IsInt()
  @Min(0)
  @Max(3)
  optionIndex!: number;

  @IsMongoId()
  imageId!: string;
}

export class QuizQuestionDto {
  @ApiProperty({ example: 'q1' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  id!: string;

  @ApiProperty({ example: 'ما هو تعريف المتغير في لغات البرمجة؟' })
  @IsString()
  @MaxLength(4000)
  text!: string;

  @ApiProperty({ enum: ['mcq', 'true_false'], default: 'mcq' })
  @IsEnum(['mcq', 'true_false'])
  type!: 'mcq' | 'true_false';

  @ApiProperty({
    example: ['مساحة في الذاكرة لتخزين قيمة', 'أمر تشغيلي', 'ملف نظام'],
  })
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  options!: string[];

  @ApiProperty({ example: 0, description: '0-based index of correct option' })
  @IsInt()
  @Min(-1)
  correctOptionIndex!: number;

  @ApiProperty({ example: 2, default: 1 })
  @IsNumber()
  @Min(0.25)
  points!: number;

  @ApiPropertyOptional({
    example: 'المتغير هو موقع في الذاكرة يحمل اسماً وقيمة',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  explanation?: string;

  @IsOptional()
  @IsMongoId()
  bankQuestionId?: string;

  @IsOptional()
  @IsIn(['manual', 'excel'])
  source?: 'manual' | 'excel';

  @IsOptional()
  @IsMongoId()
  imageId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => QuizOptionImageDto)
  optionImages?: QuizOptionImageDto[];
}

export class CreateQuizDto {
  @IsOptional() @IsBoolean() emailOnStart?: boolean;
  @IsOptional() @IsIn(['ar', 'en']) notificationLanguage?: string;
  @ApiPropertyOptional({ type: QuizQuestionMarkDefaultsDto })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => QuizQuestionMarkDefaultsDto)
  questionMarkDefaults?: QuizQuestionMarkDefaultsDto;

  @IsOptional()
  @IsIn([2])
  presentationVersion?: 2;

  @IsOptional()
  @IsUUID('4')
  draftKey?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(QUIZ_QUESTION_MARKS.length * 2)
  @ValidateNested({ each: true })
  @Type(() => QuizDeliveryQuotaDto)
  deliveryQuotas?: QuizDeliveryQuotaDto[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  randomizeQuestions?: boolean;

  @ApiPropertyOptional({ default: 5 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  mcqCount?: number;

  @ApiPropertyOptional({ default: 5 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  trueFalseCount?: number;

  @ApiProperty({ example: 'كويز الأسبوع الرابع - البرمجة الشيئية' })
  @IsString()
  @MaxLength(250)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  titleAr?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ example: '507f1f77bcf86cd799439011' })
  @IsString()
  @IsNotEmpty()
  courseId!: string;

  @ApiPropertyOptional({ example: '2026-2027' })
  @IsOptional()
  @IsString()
  academicYear?: string;

  @ApiPropertyOptional({ example: 'first' })
  @IsOptional()
  @IsString()
  semester?: string;

  @ApiProperty({ example: 20, description: 'Duration in minutes' })
  @IsNumber()
  @Min(1)
  @Max(180)
  durationMinutes!: number;

  @ApiPropertyOptional({ example: '2026-10-15T09:00:00Z' })
  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @ApiPropertyOptional({ example: '2026-10-15T23:59:59Z' })
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  allowReview?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  allowResume?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  publishResults?: boolean;

  @ApiPropertyOptional({ enum: QUIZ_RELEASE_MODES, default: 'after_close' })
  @IsOptional()
  @IsIn(QUIZ_RELEASE_MODES)
  resultsReleaseMode?: QuizReleaseMode;

  @ApiPropertyOptional({ enum: QUIZ_RELEASE_MODES, default: 'manual' })
  @IsOptional()
  @IsIn(QUIZ_RELEASE_MODES)
  reviewReleaseMode?: QuizReleaseMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  open_at?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  close_at?: string;

  @ApiProperty({ type: [QuizQuestionDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuizQuestionDto)
  questions!: QuizQuestionDto[];
}

export class UpdateQuizDto {
  @IsOptional() @IsBoolean() emailOnStart?: boolean;
  @IsOptional() @IsIn(['ar', 'en']) notificationLanguage?: string;
  @IsOptional() @IsString() academicYear?: string;
  @IsOptional() @IsIn(['first', 'second', 'summer']) semester?: string;
  @ApiPropertyOptional({ type: QuizQuestionMarkDefaultsDto })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => QuizQuestionMarkDefaultsDto)
  questionMarkDefaults?: QuizQuestionMarkDefaultsDto;

  @IsOptional()
  @IsInt()
  @Min(0)
  revision?: number;

  @IsOptional()
  @IsBoolean()
  returnToDraft?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(QUIZ_QUESTION_MARKS.length * 2)
  @ValidateNested({ each: true })
  @Type(() => QuizDeliveryQuotaDto)
  deliveryQuotas?: QuizDeliveryQuotaDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  randomizeQuestions?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  mcqCount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  trueFalseCount?: number;

  @ApiPropertyOptional({
    description: 'Target course ID (immutable after creation)',
  })
  @IsOptional()
  @IsString()
  courseId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  titleAr?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(180)
  durationMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowReview?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  allowResume?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  publishResults?: boolean;

  @ApiPropertyOptional({ enum: QUIZ_RELEASE_MODES })
  @IsOptional()
  @IsIn(QUIZ_RELEASE_MODES)
  resultsReleaseMode?: QuizReleaseMode;

  @ApiPropertyOptional({ enum: QUIZ_RELEASE_MODES })
  @IsOptional()
  @IsIn(QUIZ_RELEASE_MODES)
  reviewReleaseMode?: QuizReleaseMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  open_at?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  close_at?: string;

  @ApiPropertyOptional({ type: [QuizQuestionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuizQuestionDto)
  questions?: QuizQuestionDto[];
}

export class SubmitQuizAnswerDto {
  @ApiProperty({ example: 'q1' })
  @IsString()
  @IsNotEmpty()
  questionId!: string;

  @ApiProperty({ example: 1 })
  @IsNumber()
  selectedOptionIndex!: number;
}

export class QuizAttemptClientDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  clientId?: string;
}

export class DeleteQuizDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  attempts?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  submissions?: number;
}

export class StartQuizAttemptDto extends QuizAttemptClientDto {
  @IsOptional()
  @IsIn([2])
  attemptProtocol?: 2;
}

export class QuizInstructionsTimingDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(QUIZ_INSTRUCTIONS_MAX_ELAPSED_MS)
  instructionsElapsedMs?: number;
}

class QuizActivityEventDto {
  @IsUUID('4')
  id!: string;

  @IsIn(QUIZ_ACTIVITY_KINDS)
  kind!: QuizActivityKind;
}

export class RecordQuizActivityDto {
  @IsMongoId()
  attemptId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(QUIZ_ACTIVITY_BATCH_SIZE)
  @ValidateNested({ each: true })
  @Type(() => QuizActivityEventDto)
  events!: QuizActivityEventDto[];
}

class QuizAttemptAnswersDto extends QuizAttemptClientDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  draftRevision?: number;
}

export class SaveQuizDraftDto extends QuizAttemptAnswersDto {
  @ApiProperty({ type: [SubmitQuizAnswerDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SubmitQuizAnswerDto)
  answers!: SubmitQuizAnswerDto[];
}

export class ExitQuizAttemptDto extends QuizAttemptAnswersDto {
  @ApiPropertyOptional({ type: [SubmitQuizAnswerDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SubmitQuizAnswerDto)
  answers?: SubmitQuizAnswerDto[];

  @ApiPropertyOptional({ example: 'visibilitychange' })
  @IsOptional()
  @IsString()
  reason?: string;
}

export class SubmitQuizDto extends QuizAttemptAnswersDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  durationSeconds?: number;

  @ApiProperty({ type: [SubmitQuizAnswerDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SubmitQuizAnswerDto)
  answers!: SubmitQuizAnswerDto[];
}

export class QueryQuizDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  courseId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  isPublished?: boolean;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  limit?: number;
}
