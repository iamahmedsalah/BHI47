import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isEmail } from 'class-validator';
import { CourseRegistration } from '../registrations/schemas/course-registration.schema';
import { Course } from '../courses/schemas/course.schema';
import { StudentProfile } from '../students/schemas/student-profile.schema';
import { User } from '../users/schemas/user.schema';
import { AcademicEmail } from '../academic-emails/schemas/academic-email.schema';
import { AudienceDto } from './dto/center.dto';

export function trustedAddress(
  record?: Pick<
    AcademicEmail,
    | 'status'
    | 'academicEmail'
    | 'confirmedAt'
    | 'confirmedSource'
    | 'confirmedAddress'
  >,
) {
  const address = record?.academicEmail?.trim().toLowerCase();
  return address &&
    isEmail(address) &&
    record?.status === 'active' &&
    record.confirmedAt &&
    ['admin', 'import'].includes(record.confirmedSource ?? '') &&
    address === record.confirmedAddress
    ? address
    : undefined;
}
export function courseRoster(
  code: string,
  input: Pick<AudienceDto, 'courseId' | 'academicYear' | 'semester'>,
) {
  if (!input.courseId || !input.academicYear || !input.semester)
    throw new BadRequestException('Course and term required');
  return {
    courses: {
      $in: [code, code.toUpperCase(), code.toLowerCase(), input.courseId],
    },
    status: 'approved' as const,
    academicYear: input.academicYear,
    semester: input.semester as CourseRegistration['semester'],
  };
}
@Injectable()
export class AudienceService {
  constructor(
    @InjectModel(User.name) private users: Model<User>,
    @InjectModel(StudentProfile.name) private profiles: Model<StudentProfile>,
    @InjectModel(Course.name) private courses: Model<Course>,
    @InjectModel(CourseRegistration.name)
    private registrations: Model<CourseRegistration>,
    @InjectModel(AcademicEmail.name) private addresses: Model<AcademicEmail>,
  ) {}
  async choices(staff: boolean, search: string) {
    const re = new RegExp(
      search.slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      'i',
    );
    if (staff)
      return this.users
        .find({
          role: 'staff',
          isActive: true,
          $or: [{ name: re }, { nameAr: re }, { userCode: re }],
        })
        .select('name nameAr userCode')
        .sort({ name: 1 })
        .limit(50)
        .lean();
    return this.courses
      .find({
        isActive: true,
        $or: [{ code: re }, { name: re }, { nameAr: re }],
      })
      .select('code name nameAr')
      .sort({ code: 1 })
      .limit(50)
      .lean();
  }
  async resolve(dto: AudienceDto, language = 'ar', skipInactive = false) {
    const staff = dto.targetType.startsWith('staff');
    const query: Record<string, unknown> = {
      role: staff ? 'staff' : 'student',
      isActive: true,
    };
    let label = '';
    switch (dto.targetType) {
      case 'staff':
        if (!dto.staffId)
          throw new BadRequestException('Select a staff member');
        query._id = dto.staffId;
        break;
      case 'staffType':
        if (!dto.staffType)
          throw new BadRequestException('Select a staff type');
        query.staffType = dto.staffType;
        break;
      case 'student':
        if (!dto.targetStudentCode?.trim())
          throw new BadRequestException('Student code required');
        query.studentCode = dto.targetStudentCode.trim();
        break;
      case 'level':
        if (!dto.targetLevel) throw new BadRequestException('Level required');
        query._id = {
          $in: await this.profiles.distinct('userId', {
            level: dto.targetLevel,
          }),
        };
        break;
      case 'course': {
        if (!dto.courseId) throw new BadRequestException('Course required');
        const course = await this.courses
          .findOne({ _id: dto.courseId, isActive: true })
          .select('code name nameAr nameEn')
          .lean();
        if (!course && skipInactive) return { ids: [], staff, label };
        if (!course)
          throw new BadRequestException('Inactive or missing course');
        label =
          course.code +
          ' · ' +
          (language === 'en'
            ? course.nameEn || course.name
            : course.nameAr || course.name);
        query._id = {
          $in: await this.registrations.distinct(
            'studentId',
            courseRoster(course.code, dto),
          ),
        };
        break;
      }
      case 'all':
      case 'staffAll':
        break;
      default:
        throw new BadRequestException('Invalid audience');
    }
    const ids = (await this.users.find(query).select('_id').lean()).map(
      (u) => u._id,
    );
    return { ids, staff, label };
  }
  async confirmed(ids: Types.ObjectId[]) {
    const map = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await this.addresses
        .find({ studentId: { $in: ids.slice(i, i + 500) }, status: 'active' })
        .lean();
      for (const row of rows) {
        const address = trustedAddress(row);
        if (address) map.set(String(row.studentId), address);
      }
    }
    return map;
  }
  async preview(dto: AudienceDto, includeMail: boolean) {
    const { ids, staff, label } = await this.resolve(dto);
    if (staff || !includeMail) return { total: ids.length, label };
    const confirmed = (await this.confirmed(ids)).size;
    const active = await this.addresses.countDocuments({
      studentId: { $in: ids },
      status: 'active',
    });
    return {
      total: ids.length,
      label,
      confirmed,
      unconfirmed: active - confirmed,
      missing: ids.length - active,
    };
  }
}
