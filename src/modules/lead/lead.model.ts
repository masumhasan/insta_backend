import { Schema, model, Document } from 'mongoose';

export const LEAD_TYPES = ['Agent', 'Office'] as const;

export interface ILeadDocument extends Document {
  name: string;
  email: string;
  phone: string;
  company: string;
  type: (typeof LEAD_TYPES)[number];
  leadSource: string;
  contactNote: string;
  lastContactDate: string;
  nextContactDate: string;
  status: 'open' | 'converted';
  convertedUserId: string;
  convertedAt?: Date;
  createdBy: string;
}

/** A potential client added by hand in the CRM. It has no login until it is converted into an Agent or an Office. */
const leadSchema = new Schema<ILeadDocument>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, default: '', trim: true, lowercase: true },
    phone: { type: String, default: '' },
    company: { type: String, default: '' },
    type: { type: String, enum: LEAD_TYPES, default: 'Agent' },
    leadSource: { type: String, default: '' },
    contactNote: { type: String, default: '' },
    lastContactDate: { type: String, default: '' },
    nextContactDate: { type: String, default: '' },
    status: { type: String, enum: ['open', 'converted'], default: 'open', index: true },
    convertedUserId: { type: String, default: '' },
    convertedAt: { type: Date },
    createdBy: { type: String, default: '' },
  },
  { timestamps: true }
);

export const Lead = model<ILeadDocument>('Lead', leadSchema);
