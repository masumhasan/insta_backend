import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export interface IMaterialDocument extends Document {
  name: string;
  price: number;
  /** Legacy fixed category (Sign Post, Main Panel, ...). No longer chosen; kept so old materials still read. */
  category: string;
  /** Sign types (names of `sign_type` items) this material can be printed on. Empty = old material, offered for every sign type. */
  signTypes: string[];
  vendorName: string;
  purchaseDate: string;
  receivedDate: string;
  unitCost: number;
  /** Position in the Printing > Materials list (set by the move up / down arrows). */
  sortOrder?: number;
  createdAt: Date;
  updatedAt: Date;
}

const materialSchema = new Schema<IMaterialDocument>(
  {
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, default: 0 },
    category: { type: String, default: '', trim: true },
    signTypes: { type: [String], default: [] },
    vendorName: { type: String, default: '' },
    purchaseDate: { type: String, default: () => new Date().toISOString().split('T')[0] },
    receivedDate: { type: String, default: () => new Date().toISOString().split('T')[0] },
    unitCost: { type: Number, default: 0 },
    sortOrder: { type: Number },
  },
  { timestamps: true }
);

materialSchema.plugin(tenantScoped);
export const Material = mongoose.model<IMaterialDocument>('Material', materialSchema);

