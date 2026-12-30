import { Schema, model, Document } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export const LEAD_TYPES = ['Agent', 'Office', 'Sign Company'] as const;
/** 'admin' = the platform Admin's CRM (sign companies being recruited); 'sign_company' = each sign company team's CRM. */
export const LEAD_SCOPES = ['admin', 'sign_company'] as const;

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
  /** CRM Details (same fields as an agent's CRM details: contact type, agent value, social links...). */
  crm: Record<string, string>;
  /** Internal CRM notes, newest first. */
  notes: { id: string; text: string; author: string; initials: string; createdAt: string; mentions: string[] }[];
  scope: (typeof LEAD_SCOPES)[number];
  status: 'open' | 'converted';
  convertedUserId: string;
  convertedAt?: Date;
  createdBy: string;
}

/** A potential client added by hand in the CRM. It has no login until it is converted into an Agent or an Office (or, in the Admin CRM, a Sign company). */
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
    crm: { type: Schema.Types.Mixed, default: {} },
    notes: { type: [{ _id: false, id: String, text: String, author: String, initials: String, createdAt: String, mentions: [String] }], default: [] },
    scope: { type: String, enum: LEAD_SCOPES, default: 'sign_company', index: true },
    status: { type: String, enum: ['open', 'converted'], default: 'open', index: true },
    convertedUserId: { type: String, default: '' },
    convertedAt: { type: Date },
    createdBy: { type: String, default: '' },
  },
  { timestamps: true }
);

leadSchema.plugin(tenantScoped);
export const Lead = model<ILeadDocument>('Lead', leadSchema);
