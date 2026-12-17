import {
  IsBoolean,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { STAFF_TYPE_VALUES } from '@student-portal/shared';

export class CenterSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsBoolean() manual!: boolean;
  @IsBoolean() quiz!: boolean;
}
export class AudienceDto {
  @IsIn(['student', 'level', 'course', 'all', 'staff', 'staffType', 'staffAll'])
  targetType!:
    'student' | 'level' | 'course' | 'all' | 'staff' | 'staffType' | 'staffAll';
  @IsOptional() @IsString() @MaxLength(40) targetStudentCode?: string;
  @IsOptional() @IsString() @MaxLength(12) targetLevel?: string;
  @IsOptional() @IsMongoId() courseId?: string;
  @IsOptional() @Matches(/^\d{4}-\d{4}$/) academicYear?: string;
  @IsOptional() @IsIn(['first', 'second', 'summer']) semester?: string;
  @IsOptional() @IsMongoId() staffId?: string;
  @IsOptional() @IsIn([...STAFF_TYPE_VALUES]) staffType?: string;
}
export class ComposeDto extends AudienceDto {
  @IsString() @Matches(/^[^\r\n]*\S[^\r\n]*$/) @MaxLength(180) title!: string;
  @IsString() @Matches(/\S/) @MaxLength(4000) body!: string;
  @IsOptional() @IsBoolean() portal?: boolean;
  @IsOptional() @IsBoolean() push?: boolean;
  @IsOptional() @IsBoolean() email?: boolean;
  @IsOptional() @IsIn(['ar', 'en']) language?: 'ar' | 'en';
}
