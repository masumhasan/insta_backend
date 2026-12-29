import mongoose, { Document, Schema, Types } from 'mongoose';

/** One-time handoff code: the Admin portal gets it, the Sign Company portal swaps it for a short session. */
export interface IImpersonationCode extends Document {
  codeHash: string;
  adminId: Types.ObjectId;
  targetId: Types.ObjectId;
  expiresAt: Date;
  usedAt?: Date;
}

const codeSchema = new Schema<IImpersonationCode>({
  codeHash: { type: String, required: true, unique: true },
  adminId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  targetId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  usedAt: { type: Date },
});

export const ImpersonationCode = mongoose.model<IImpersonationCode>('ImpersonationCode', codeSchema);

/** Audit trail: who (real Admin) acted as whom, when it started/ended, and every change made while acting. */
export interface IImpersonationLog extends Document {
  adminId: Types.ObjectId;
  adminName: string;
  targetId: Types.ObjectId;
  targetName: string;
  event: 'start' | 'exchange' | 'action' | 'end';
  method?: string;
  path?: string;
  statusCode?: number;
  ip?: string;
}

const logSchema = new Schema<IImpersonationLog>(
  {
    adminId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    adminName: { type: String, default: '' },
    targetId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    targetName: { type: String, default: '' },
    event: { type: String, enum: ['start', 'exchange', 'action', 'end'], required: true },
    method: { type: String, default: '' },
    path: { type: String, default: '' },
    statusCode: { type: Number },
    ip: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

logSchema.index({ createdAt: -1, _id: -1 }); // newest-first paging of the change log

export const ImpersonationLog = mongoose.model<IImpersonationLog>('ImpersonationLog', logSchema);
