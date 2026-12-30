import mongoose, { Schema } from 'mongoose';

/** The sign companies using the platform. Not itself filtered by company. `_id` is what records store in `signCompanyId`. */
const feeSchema = new Schema({ type: { type: String, enum: ['flat', 'percent'], required: true }, value: { type: Number, min: 0, required: true } }, { _id: false });

const signCompanySchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    status: { type: String, enum: ['active', 'disabled'], default: 'active' },
    /** Platform fee per order type (Admin only); a type with no entry is free. */
    fees: { type: Map, of: feeSchema, default: {} },
    /** Stripe connected account; empty = card payments not set up (the first company charges the platform account). */
    stripeAccountId: { type: String, default: '' },
    createdBy: { type: String, default: '' },
  },
  { timestamps: true }
);

export const SignCompany = mongoose.model('SignCompany', signCompanySchema);
