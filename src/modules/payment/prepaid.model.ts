import mongoose, { Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

/** One line of a customer's prepaid balance history (top-ups, orders paid from the balance, refunds, corrections). */
const prepaidEntrySchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    type: { type: String, enum: ['top_up', 'order', 'refund', 'adjustment'], required: true },
    /** Signed cents: positive adds to the balance, negative takes from it. */
    amountCents: { type: Number, required: true },
    balanceAfterCents: { type: Number, required: true },
    orderNumber: { type: String, default: '' },
    note: { type: String, default: '' },
    by: { type: String, default: '' },
  },
  { timestamps: true }
);

prepaidEntrySchema.plugin(tenantScoped);
export const PrepaidEntry = mongoose.models.PrepaidEntry || mongoose.model('PrepaidEntry', prepaidEntrySchema);
