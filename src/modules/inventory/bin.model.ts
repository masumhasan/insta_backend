import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export const BIN_KINDS = ['storage', 'repair', 'damaged'] as const;
export type BinKind = (typeof BIN_KINDS)[number];

/** One shelf BIN in a warehouse (Warehouse > Rack > Shelf > Bin). Repair and damaged areas are one BIN each per warehouse. */
export interface IBinDocument extends Document {
  warehouse: string; // warehouse name, the same text inventory.location holds
  rack: string;
  shelf: string;
  bin: string;
  /** Printed name, e.g. A-2-04 (storage) or REPAIR / DAMAGED (areas). Unique per warehouse. */
  code: string;
  /** The value encoded in the label barcode; unique across the platform. */
  barcode: string;
  kind: BinKind;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const binSchema = new Schema<IBinDocument>(
  {
    warehouse: { type: String, required: true, trim: true, index: true },
    rack: { type: String, default: '', trim: true, uppercase: true },
    shelf: { type: String, default: '', trim: true, uppercase: true },
    bin: { type: String, default: '', trim: true, uppercase: true },
    code: { type: String, required: true, trim: true, uppercase: true },
    barcode: { type: String, required: true },
    kind: { type: String, enum: BIN_KINDS, default: 'storage' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

binSchema.index({ barcode: 1, signCompanyId: 1 }, { unique: true });
binSchema.index({ warehouse: 1, code: 1, signCompanyId: 1 }, { unique: true });
binSchema.plugin(tenantScoped);
export const Bin = mongoose.model<IBinDocument>('Bin', binSchema);
