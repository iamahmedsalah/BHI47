import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  COURSE_LEVEL_VALUES,
  CURRICULUM_DEPARTMENTS,
  type CourseCurriculumDepartment,
  type CourseLevel,
} from '@student-portal/shared';
export class EnrollmentSearchDto {
  @IsString() @MinLength(2) @MaxLength(100) search!: string;
}
export class StudentEnrollmentTermDto {
  @IsString() @Matches(/^\d{4}-\d{4}$/) academicYear!: string;
  @IsIn(['first', 'second', 'summer']) semester!: 'first' | 'second' | 'summer';
}
export class StudentEnrollmentCourseQueryDto extends StudentEnrollmentTermDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(COURSE_LEVEL_VALUES) level?: CourseLevel;
  @IsOptional()
  @IsIn(CURRICULUM_DEPARTMENTS)
  department?: CourseCurriculumDepartment;
}
class StudentEnrollmentVersionDto extends StudentEnrollmentTermDto {
  @IsString() @Matches(/^[a-f0-9]{64}$/) expectedVersion!: string;
}
export class StudentEnrollmentMutationDto extends StudentEnrollmentVersionDto {
  @IsMongoId() courseId!: string;
}
export class WithdrawalQueueDto {
  @IsOptional() @IsMongoId() courseId?: string;
  @IsOptional() @IsMongoId() requestId?: string;
  @IsOptional() @IsIn(['mine']) view?: 'mine';
  @IsOptional() @IsIn(['standard', 'military']) kind?: 'standard' | 'military';
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{4}$/) academicYear?: string;
  @IsOptional() @IsIn(['first', 'second', 'summer']) semester?: string;
  @IsOptional() @IsIn(COURSE_LEVEL_VALUES) level?: CourseLevel;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsString() @MaxLength(100) course?: string;
  @IsOptional() @IsIn(['pending', 'approved', 'rejected']) state?:
    'pending' | 'approved' | 'rejected';
  @IsOptional() @Matches(/^[1-9]\d{0,5}$/) page?: string;
}
export class DecideControlWithdrawalDto extends StudentEnrollmentVersionDto {
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';
  @IsOptional() @IsString() @MaxLength(500) rejectionReason?: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  markVersion!: string;
}
export class StudentEnrollmentBatchDto extends StudentEnrollmentVersionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique((id) => (typeof id === 'string' ? id.toLowerCase() : id))
  @IsMongoId({ each: true })
  courseIds!: string[];
}
