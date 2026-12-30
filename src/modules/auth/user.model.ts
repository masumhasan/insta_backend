import mongoose, { Document, Schema, Model } from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../../config/env';
import { tenantScoped } from '../tenant/plugin';
import { isFirstCompany } from '../tenant/brand';

export const USER_ROLES = [
  'Admin',
  'Sign company',
  'Assistant',
  'Installer',
  'Photographer',
  'Warehouse manager',
  'Agent',
  'Team Lead',
  'Office Manager',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface IUserDocument extends Document {
  name: string;
  email: string;
  password?: string;
  /** Sessions started before this cannot renew themselves or switch company. */
  passwordChangedAt?: Date;
  phone?: string;
  address?: string;
  role: UserRole;
  company?: string;
  office?: string;
  /** Agent only: the office (Team Lead / Office Manager account) the agent was moved into by staff; '' = independent. */
  officeId?: string;
  /** Agent only: who pays this agent's orders. '' follows the office's `officePays`. */
  payer?: 'office' | 'agent' | '';
  /** Office only: default for its agents, true = orders of its agents draw from the office prepaid balance. */
  officePays?: boolean;
  brokerage?: string;
  /** Brokerage catalog item (ServiceItem type "brokerage") the agent is linked to; `brokerage` holds its name. */
  brokerageId?: string;
  howDidYouHear?: string;
  imageUrl?: string;
  publicId?: string;
  staffRole?: string;
  /** Assistant only: the main agent/office they work for. */
  parentAgentId?: string;
  /** Assistant only: every agent/office they work for (includes the main one); set by staff. */
  linkedAgentIds?: string[];
  /** Agent only: order types the office pays for when it pays for this agent; empty = all of them. */
  officeServices?: string[];
  /** 'invoice_later' = the sign company approved this customer for Invoice Later (the checkout shows that tab only then). */
  paymentMethodPreference?: 'credit_card' | 'invoice_later' | '';
  /** Prepaid account: staff activate it and add money; orders are deducted from the balance (kept in cents). */
  /** Staff switch: this customer may book a media shoot for today (off by default). */
  allowSameDayMedia?: boolean;
  /** Photographer who may also be put on installs and other order types (staff switch). */
  doesAllServices?: boolean;
  prepaidEnabled?: boolean;
  prepaidBalanceCents?: number;
  /** When the user acknowledged the Terms & Conditions pop-up, and which version of the text it was. */
  termsAcceptedAt?: Date;
  termsVersion?: string;
  /** Same record for the Sign Company's Terms & Pricing pop-up (version = when that text was last saved). */
  pricingTermsAcceptedAt?: Date;
  pricingTermsVersion?: string;
  /** Stripe customer that holds this user's saved cards (set on first card setup). */
  stripeCustomerId?: string;
  teamLeadApplication?: {
    status: 'none' | 'pending' | 'approved' | 'rejected';
    companyOffice?: string;
    title?: string;
    streetAddress?: string;
    city?: string;
    state?: string;
    zipCode?: string;
    submittedAt?: string;
    decidedAt?: string;
    decidedBy?: string;
    reason?: string;
  };
  crm?: Record<string, any>;
  lastContactDate?: string;
  nextContactDate?: string;
  contactNote?: string;
  activityNotes?: Array<{
    id: string;
    text: string;
    date: string;
    author?: string;
    initials?: string;
    /** Users @mentioned in the note. */
    mentions?: string[];
  }>;
  permissions?: Record<string, boolean>;
  /** Set when staff set/reset the password; the user must choose their own before using the portal. */
  mustChangePassword?: boolean;
  status: 'active' | 'blocked' | 'pending_approval' | 'pending' | 'rejected';
  failedLoginAttempts: number;
  lockUntil?: Date;
  otp?: string;
  otpExpiry?: Date;
  otpAttempts: number;
  refreshToken?: string;
  joinDate: string;
  /** Sign company this account belongs to; empty = the first one. Added by tenantScoped. */
  signCompanyId?: string;
  createdAt: Date;
  updatedAt: Date;
  comparePassword(candidate: string): Promise<boolean>;
  isLocked(): boolean;
  generateAccessToken(): string;
  generateRefreshToken(): string;
}

const userSchema = new Schema<IUserDocument>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },
    passwordChangedAt: { type: Date },
    phone: { type: String, default: '' },
    address: { type: String, default: '' },
    role: { type: String, enum: USER_ROLES, default: 'Agent', index: true },
    company: { type: String, default: () => (isFirstCompany() ? 'Instapost' : '') },
    office: { type: String, default: '' },
    officeId: { type: String, default: '', index: true },
    payer: { type: String, enum: ['office', 'agent', ''], default: '' },
    officePays: { type: Boolean, default: false },
    brokerage: { type: String, default: '' },
    brokerageId: { type: String, default: '' },
    howDidYouHear: { type: String, default: '', trim: true },
    imageUrl: { type: String, default: '' },
    publicId: { type: String, default: '' },
    staffRole: { type: String, default: '' },
    parentAgentId: { type: String, default: '', index: true },
    linkedAgentIds: { type: [String], default: [], index: true },
    officeServices: { type: [String], default: [] },
    paymentMethodPreference: {
      type: String,
      enum: ['credit_card', 'invoice_later', ''],
      default: '',
    },
    allowSameDayMedia: { type: Boolean, default: false },
    doesAllServices: { type: Boolean, default: false },
    prepaidEnabled: { type: Boolean, default: false },
    prepaidBalanceCents: { type: Number, default: 0, min: 0 },
    stripeCustomerId: { type: String, default: '', select: false },
    termsAcceptedAt: { type: Date },
    termsVersion: { type: String, default: '' },
    pricingTermsAcceptedAt: { type: Date },
    pricingTermsVersion: { type: String, default: '' },
    teamLeadApplication: { type: Schema.Types.Mixed, default: { status: 'none' } },
    crm: { type: Schema.Types.Mixed, default: {} },
    lastContactDate: { type: String, default: '' },
    nextContactDate: { type: String, default: '' },
    contactNote: { type: String, default: '' },
    activityNotes: {
      type: [
        {
          id: { type: String },
          text: { type: String, required: true },
          date: { type: String },
          author: { type: String, default: 'Current User' },
          initials: { type: String, default: 'CU' },
          mentions: { type: [String], default: undefined },
        },
      ],
      default: [],
    },
    permissions: { type: Schema.Types.Mixed, default: {} },
    mustChangePassword: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['active', 'blocked', 'pending_approval', 'pending', 'rejected'],
      default: 'active',
      index: true,
    },
    failedLoginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date },
    otp: { type: String, select: false },
    otpExpiry: { type: Date, select: false },
    otpAttempts: { type: Number, default: 0, select: false },
    refreshToken: { type: String, select: false },
    joinDate: {
      type: String,
      default: () =>
        new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }),
    },
  },
  { timestamps: true }
);

userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  this.password = await bcrypt.hash(this.password, 10);
  if (!this.isNew) this.passwordChangedAt = new Date();
  next();
});

userSchema.methods.comparePassword = async function (candidate: string): Promise<boolean> {
  if (!this.password) return false;
  return bcrypt.compare(candidate, this.password);
};

userSchema.methods.isLocked = function (): boolean {
  return !!(this.lockUntil && this.lockUntil.getTime() > Date.now());
};

userSchema.methods.generateAccessToken = function (): string {
  return jwt.sign(
    { id: this._id, email: this.email, role: this.role, name: this.name, company: this.company },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn as any }
  );
};

userSchema.methods.generateRefreshToken = function (): string {
  return jwt.sign({ id: this._id }, config.jwt.refreshSecret, {
    expiresIn: config.jwt.refreshExpiresIn as any,
  });
};

userSchema.index({ email: 1, signCompanyId: 1 }, { unique: true });
userSchema.plugin(tenantScoped, { selfAccess: true });
export const User: Model<IUserDocument> = mongoose.model<IUserDocument>('User', userSchema);
