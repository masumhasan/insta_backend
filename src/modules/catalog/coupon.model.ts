import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export interface ICouponDocument extends Document {
  code: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  minOrderAmount?: number;
  validUntil?: Date;
  status: 'active' | 'inactive' | 'expired' | 'disabled';
  usageLimit?: number;
  usageCount?: number;
  description?: string;
  createdAt: Date;
  updatedAt: Date;
}

const couponSchema = new Schema<ICouponDocument>(
  {
    code: { type: String, required: true, uppercase: true, trim: true },
    discountType: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
    discountValue: { type: Number, required: true, default: 0 },
    minOrderAmount: { type: Number, default: 0 },
    validUntil: { type: Date },
    status: { type: String, enum: ['active', 'inactive', 'expired', 'disabled'], default: 'active' },
    usageLimit: { type: Number, default: 100 },
    usageCount: { type: Number, default: 0 },
    description: { type: String, default: 'Promotional Discount Coupon' },
  },
  { timestamps: true }
);

couponSchema.index({ code: 1, signCompanyId: 1 }, { unique: true });
couponSchema.plugin(tenantScoped);
export const Coupon = mongoose.model<ICouponDocument>('Coupon', couponSchema);

