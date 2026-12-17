import {
  NotificationSettings,
  NotificationSettingsSchema,
} from './schemas/center.schema';
import {
  NotificationAudit,
  NotificationAuditSchema,
} from './schemas/center.schema';
import { StaffNotice, StaffNoticeSchema } from './schemas/center.schema';
import {
  CourseRegistration,
  CourseRegistrationSchema,
} from '../registrations/schemas/course-registration.schema';
import {
  RegistrationTerm,
  RegistrationTermSchema,
} from '../registrations/schemas/registration-term.schema';
import {
  AcademicEmail,
  AcademicEmailSchema,
} from '../academic-emails/schemas/academic-email.schema';
import { EmailLog, EmailLogSchema } from '../emails/schemas/email-log.schema';
import { Course, CourseSchema } from '../courses/schemas/course.schema';
import { Quiz, QuizSchema } from '../quizzes/schemas/quiz.schema';
import { CenterService } from './center.service';
import { AudienceService } from './audience.service';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  Notification,
  NotificationSchema,
} from './schemas/notification.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  StudentProfile,
  StudentProfileSchema,
} from '../students/schemas/student-profile.schema';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: NotificationSettings.name, schema: NotificationSettingsSchema },
      { name: NotificationAudit.name, schema: NotificationAuditSchema },
      { name: StaffNotice.name, schema: StaffNoticeSchema },
      { name: CourseRegistration.name, schema: CourseRegistrationSchema },
      { name: RegistrationTerm.name, schema: RegistrationTermSchema },
      { name: AcademicEmail.name, schema: AcademicEmailSchema },
      { name: EmailLog.name, schema: EmailLogSchema },
      { name: Course.name, schema: CourseSchema },
      { name: Quiz.name, schema: QuizSchema },
      { name: Notification.name, schema: NotificationSchema },
      { name: User.name, schema: UserSchema },
      { name: StudentProfile.name, schema: StudentProfileSchema },
    ]),
  ],
  controllers: [NotificationsController],
  providers: [NotificationsService, CenterService, AudienceService],
  exports: [NotificationsService, CenterService],
})
export class NotificationsModule {}
