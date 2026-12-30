import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export interface IWarehouseDocument extends Document {
  name: string;
  location: string;
  lat?: number;
  lng?: number;
  /** How exactly the address was matched: address | street | area (area = only the ZIP / city was found, the pin is approximate). */
  geoPrecision?: string;
  /** The address string lat/lng were resolved from (re-geocoded when the location changes) */
  geoFor?: string;
  /** New inventory items land in the default warehouse (Settings > Warehouses). Only one is the default. */
  isDefault?: boolean;
  assignedStaff: {
    userId: string;
    name: string;
    designation: string;
  }[];
  createdAt: Date;
  updatedAt: Date;
}

const warehouseSchema = new Schema<IWarehouseDocument>(
  {
    name: { type: String, required: true, trim: true },
    location: { type: String, required: true, trim: true },
    lat: { type: Number },
    lng: { type: Number },
    geoPrecision: { type: String, default: '' },
    geoFor: { type: String, default: '' },
    isDefault: { type: Boolean, default: false },
    assignedStaff: [
      {
        userId: { type: String, required: true },
        name: { type: String, required: true },
        designation: { type: String, required: true },
      },
    ],
  },
  { timestamps: true }
);

warehouseSchema.plugin(tenantScoped);
export const Warehouse = mongoose.model<IWarehouseDocument>('Warehouse', warehouseSchema);

