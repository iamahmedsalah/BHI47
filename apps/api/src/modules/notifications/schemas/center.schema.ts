import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

@Schema({ timestamps: true, collection: 'notification_settings' })
export class NotificationSettings {
  @Prop({ unique: true, default: 'global' }) key!: string;
  @Prop({ default: false }) enabled!: boolean;
  @Prop({ default: false }) manual!: boolean;
  @Prop({ default: false }) quiz!: boolean;
  @Prop({ type: Types.ObjectId }) updatedBy!: Types.ObjectId;
}
export const NotificationSettingsSchema =
  SchemaFactory.createForClass(NotificationSettings);

@Schema({ timestamps: true, collection: 'notification_audit' })
export class NotificationAudit {
  @Prop({ type: Types.ObjectId, required: true }) actor!: Types.ObjectId;
  @Prop({ required: true }) action!: string;
  @Prop({ type: Object }) details!: Record<string, unknown>;
}
export const NotificationAuditSchema =
  SchemaFactory.createForClass(NotificationAudit);

@Schema({ timestamps: true, collection: 'staff_notices' })
export class StaffNotice {
  @Prop({ type: Types.ObjectId, required: true }) sender!: Types.ObjectId;
  @Prop({ required: true }) senderName!: string;
  @Prop({ required: true }) title!: string;
  @Prop({ required: true }) body!: string;
  @Prop({ required: true }) audience!: string;
  @Prop({ type: [Types.ObjectId], select: false })
  recipients!: Types.ObjectId[];
  @Prop({ type: [Types.ObjectId], default: [], select: false })
  readers!: Types.ObjectId[];
}
export const StaffNoticeSchema = SchemaFactory.createForClass(StaffNotice);
StaffNoticeSchema.index({ recipients: 1, createdAt: -1 });
