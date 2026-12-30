import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export interface INotificationDocument extends Document {
  recipientUserId?: string;
  recipientEmail?: string;
  recipientRole?: string;
  title: string;
  message: string;
  type: 'mention' | 'order' | 'approval' | 'team_lead' | 'due_date' | 'system';
  referenceId?: string;
  /** Path of the related record in the staff portals (e.g. /users/agents/<id>). */
  link?: string;
  read: boolean;
  /** Unique marker so a generated notification (e.g. a CRM reminder) is only ever created once. */
  dedupeKey?: string;
  createdBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotificationDocument>(
  {
    recipientUserId: { type: String, default: '', index: true },
    recipientEmail: { type: String, default: '', index: true },
    recipientRole: { type: String, default: '', index: true },
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ['mention', 'order', 'approval', 'team_lead', 'due_date', 'system'],
      default: 'system',
    },
    referenceId: { type: String, default: '' },
    link: { type: String, default: '' },
    read: { type: Boolean, default: false, index: true },
    dedupeKey: { type: String },
    createdBy: { type: String, default: 'System' },
  },
  { timestamps: true }
);

notificationSchema.index({ dedupeKey: 1, signCompanyId: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
notificationSchema.plugin(tenantScoped);
export const Notification = mongoose.model<INotificationDocument>('Notification', notificationSchema);

