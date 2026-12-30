import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

/** One decision on a queue item (or its reversal). `applied` is exactly the stock change that decision made, so a reversal can undo it. */
export interface IReturnHistoryEntry {
  at: Date;
  by: string;
  role: string;
  action: 'decision' | 'reversed';
  fromStatus: string;
  toStatus: string;
  fromCondition: string;
  toCondition: string;
  fromQueueType: string;
  notes?: string;
  applied?: any;
}

export interface IReturnRecordDocument extends Document {
  inventoryId?: string;
  itemName: string;
  imageUrl?: string;
  itemType?: string;
  owner?: string;
  barcode?: string;
  serialNo?: string;
  warehouse?: string;
  orderId?: string;
  quantity: number;
  condition: 'reusable' | 'repair' | 'damaged' | 'scrap' | 'new_item';
  queueType: 'new_item' | 'repair' | 'damaged' | 'reusable';
  status: 'Pending Review' | 'Processed' | 'Restored & Added to Inventory' | 'Permanently Decommissioned';
  agent?: string;
  office?: string;
  recoveredFrom?: string;
  recoveredBy?: string;
  inspectionNotes?: string;
  decisionNotes?: string;
  repairCost?: number;
  shelfLocation?: string;
  /** Shelf check-in: the warehouse scanned the item, then the BIN it was put in. */
  checkIn?: { at: Date; by: string; itemCode: string; binCode: string } | null;
  /** Stock change made by the decision that is currently in force (null = none). */
  applied?: { inventoryId: string; available: number; installed?: number } | null;
  history: IReturnHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const historySchema = new Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: String, default: '' },
    role: { type: String, default: '' },
    action: { type: String, enum: ['decision', 'reversed'], required: true },
    fromStatus: { type: String, default: '' },
    toStatus: { type: String, default: '' },
    fromCondition: { type: String, default: '' },
    toCondition: { type: String, default: '' },
    fromQueueType: { type: String, default: '' },
    notes: { type: String, default: '' },
    applied: { type: Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const returnRecordSchema = new Schema<IReturnRecordDocument>(
  {
    inventoryId: { type: String, default: '' },
    itemName: { type: String, required: true, trim: true },
    imageUrl: { type: String, default: '' },
    itemType: { type: String, default: '' },
    owner: { type: String, default: '' },
    barcode: { type: String, default: '' },
    serialNo: { type: String, default: '' },
    warehouse: { type: String, default: '' },
    orderId: { type: String, default: '' },
    quantity: { type: Number, default: 1 },
    condition: {
      type: String,
      enum: ['reusable', 'repair', 'damaged', 'scrap', 'new_item'],
      default: 'reusable',
    },
    queueType: {
      type: String,
      enum: ['new_item', 'repair', 'damaged', 'reusable'],
      default: 'reusable',
    },
    status: {
      type: String,
      enum: ['Pending Review', 'Processed', 'Restored & Added to Inventory', 'Permanently Decommissioned'],
      default: 'Pending Review',
      index: true,
    },
    agent: { type: String, default: 'Instapost LLC' },
    office: { type: String, default: 'Main Office' },
    recoveredFrom: { type: String, default: '' },
    recoveredBy: { type: String, default: '' },
    inspectionNotes: { type: String, default: '' },
    decisionNotes: { type: String, default: '' },
    repairCost: { type: Number, default: 0 },
    shelfLocation: { type: String, default: '' },
    checkIn: { type: Schema.Types.Mixed, default: null },
    applied: { type: Schema.Types.Mixed, default: null },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true }
);

returnRecordSchema.plugin(tenantScoped);
export const ReturnRecord = mongoose.model<IReturnRecordDocument>('ReturnRecord', returnRecordSchema);
