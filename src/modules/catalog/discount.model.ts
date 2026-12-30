import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

/**
 * A standing discount for some agents or offices on one kind of service (Items & Pricing > Discounts).
 * Unlike a coupon code it applies by itself when a matching customer orders; the server prices it
 * (modules/order/order.discounts.ts), clients never send the amount.
 * `serviceKey`: `all`, `type:<order type>`, `post:<sign post name>`, `package:<package id>` or `service:<service id>`.
 */
export const DISCOUNT_TARGET_TYPES = ['agent', 'office', 'all'] as const;

export interface IDiscountRuleDocument extends Document {
  name: string;
  targetType: (typeof DISCOUNT_TARGET_TYPES)[number];
  /** Agent user ids (targetType agent) or office names (targetType office). */
  targets: string[];
  targetLabels: string[];
  serviceKey: string;
  serviceLabel: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  validUntil?: Date;
  status: 'active' | 'inactive';
  createdAt: Date;
  updatedAt: Date;
}

const discountRuleSchema = new Schema<IDiscountRuleDocument>(
  {
    name: { type: String, default: '', trim: true },
    targetType: { type: String, enum: DISCOUNT_TARGET_TYPES, default: 'agent' },
    targets: [{ type: String }],
    targetLabels: [{ type: String }],
    serviceKey: { type: String, required: true, default: 'all', index: true },
    serviceLabel: { type: String, default: '' },
    discountType: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
    discountValue: { type: Number, required: true, min: 0 },
    validUntil: { type: Date },
    status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
  },
  { timestamps: true }
);

discountRuleSchema.plugin(tenantScoped);
export const DiscountRule = mongoose.model<IDiscountRuleDocument>('DiscountRule', discountRuleSchema);
