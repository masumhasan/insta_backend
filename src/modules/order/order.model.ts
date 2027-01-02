import mongoose, { Document, Schema } from 'mongoose';
import { stampStatusDates } from './order.dates';
import { pendingStatusFor, scheduledStatusFor } from './order.workflow';
import { tenantScoped } from '../tenant/plugin';
import { currentCompany } from '../tenant/context';
import { SignCompany } from '../tenant/signCompany.model';

export interface IOrderPhoto {
  imageUrl: string;
  publicId: string;
  /** 'order' = the customer's property overview photo from the order form; 'field' = proof uploaded by staff/technician. */
  source?: 'order' | 'field';
  /** Photo tag chosen at upload ("Installed Sign", "Lockbox / Gate", ...), file name and who/when uploaded it. */
  category?: string;
  name?: string;
  uploadedBy?: string;
  uploadedAt?: string;
}

/** Customer approval of custom printed pieces (see order.designApproval.ts). Absent on orders that need none. */
export interface IDesignApproval {
  required: boolean;
  status: 'pending' | 'approved' | 'changes_requested';
  requestedAt?: Date;
  respondedAt?: Date;
  respondedBy?: string;
  respondedById?: string;
  note?: string;
  proofs?: { imageUrl: string; publicId: string; note: string; uploadedBy: string; at: Date }[];
  productionCompletedAt?: Date;
  productionCompletedBy?: string;
  /** Inventory rows created for the custom pieces on "Ready to Install" (also kept on each customItem). */
  inventoryIds?: string[];
  /** Short lock while those rows are created, so two clicks never create them twice. */
  lockedAt?: Date | null;
  history?: { action: string; by: string; byId: string; role: string; note: string; at: Date }[];
}

export interface IOrderDocument extends Document {
  orderNumber: string;
  type: string;
  address: string;
  agent: string;
  agentId?: string;
  parentAgentId?: string;
  orderDate: string;
  dueDate: string;
  price: string;
  status: string;
  paymentMethod?: string;
  paymentStatus?: string;
  poNumber?: string;
  subtotal?: number;
  discountAmount?: number;
  rushFee?: number;
  travelFee?: number;
  taxAmount?: number;
  totalAmount?: number;
  appointmentTime?: string;
  onsiteDuration?: number;
  notes?: string;
  /** Internal staff notes and status notes with @mentions (see order.notes.ts); never shown to customers. */
  noteLog?: Array<{ id: string; text: string; status?: string; mentions: string[]; author: string; authorId: string; createdAt: Date }>;
  installerName?: string;
  installerEmail?: string;
  installerId?: string;
  photos?: IOrderPhoto[];
  missingItems?: string[];
  dueDateRequest?: {
    requestedDate?: string;
    reason?: string;
    status?: 'none' | 'pending' | 'approved' | 'rejected';
    requestedBy?: string;
  };
  /** A customer's ask to cancel (order.cancelRequest.ts); cleared when staff cancel or decline it. */
  cancelRequest?: { status: 'requested'; reason: string; requestedBy: string; requestedById: string; requestedAt: Date; insideBuffer?: boolean };
  /** How staff charged or waived the cancellation fee (order.cancel.ts). */
  cancelFee?: { type: 'none' | 'fixed' | 'percent'; value: number; amount: number; by: string; at: Date };
  /** Set when the Sign Company scheduled the order unpaid as Invoice Later: who approved it and when. */
  paymentOverride?: { by: string; byId: string; role: string; at: Date };
  /** How the Sign Company settled the missing-items replacement fee of a removal (order.replacementFee.ts). */
  replacementFee?: { status: 'Charged' | 'Waived'; amount: number; owed: number; reason: string; by: string; byId: string; at: Date };
  printProgress?: Record<string, { printed: number; checked: boolean }>;
  routeStop?: { status: string; due: string; installer: string };
  routeActivity?: { at: Date; by: string; from?: string; to: string; note?: string }[];
  /** Set when every pull-list item is verified and the order is marked Ready for Install. */
  pullReadyAt?: Date;
  pullReadyBy?: string;
  /** Status timestamps, stamped by the pre-save hook (see order.dates.ts). */
  installedAt?: Date;
  removedAt?: Date;
  completedAt?: Date;
  pullList?: {
    id: string;
    product: string;
    itemId?: string;
    barcode?: string;
    checkedAt?: string;
    checkedBy?: string;
    /** Pull-list verification (before transit). `checked` is the on-site checklist tick; the two are separate. Older rows have no `pulled` and count as pulled when checked. */
    pulled?: boolean;
    pulledAt?: string;
    pulledBy?: string;
    quantity: number;
    owner: string;
    location: string;
    checked: boolean;
    instruction: string;
    /** Sign posts only: the hardware to check (Top Cap, End Caps...) with missing / replacement cost flags. */
    hardware?: { name: string; qty: number; checked: boolean; missing: boolean; cost: number; reason: string }[];
    imageUrl?: string;
    publicId?: string;
    /** Checklist layout (order.checklist.ts): what kind of line it is, the card it sits under, and its condition / fee when recovered. */
    kind?: string;
    group?: string;
    groupImage?: string;
    groupNote?: string;
    note?: string;
    /** Written by the Sign Company only (kept by order.checklist.ts lockStaffNotes); shown read-only to the installer and warehouse. */
    staffNote?: string;
    condition?: string;
    cost?: number;
    unitCode?: string;
    /** The unit code was set by scanning that exact unit at pull time. */
    unitScanned?: boolean;
    /** A New Item the technician added on site: the id of its return in the New Item queue. */
    returnId?: string;
  }[];
  specifications?: any;
  platformFeeRule?: { type: 'flat' | 'percent'; value: number };
  platformFeeCents?: number;
  refunds?: {
    id: string;
    type: 'full' | 'partial';
    amount: number;
    reason: string;
    createdAt: string;
  }[];
  /** Staff-added extra charges (order.extraCharge.ts). Already included in totalAmount. */
  extraCharges?: { id: string; label: string; amount: number; addedBy: string; addedById: string; addedAt: Date }[];
  /** Part of totalAmount already collected before an extra charge was added; a card charge only asks for the rest. */
  amountSettled?: number;
  events?: { type: string; at: Date }[];
  designApproval?: IDesignApproval;
  /** Stripe card charges. `attempts` grows after a decline or a successful charge, so a retried attempt reuses its idempotency key. */
  payment?: {
    /** Customer who placed and pays for the order (e.g. a Team Lead ordering for an agent). */
    payerId?: string;
    attempts?: number;
    lockedAt?: Date | null;
    intentId?: string;
    paidAt?: Date;
    card?: { brand?: string; last4?: string };
    lastError?: { message?: string; code?: string; at?: Date };
  };
  /** Sign post auto-renewal charges, one per post + renewal number (payment/renewal.service.ts). Never charged twice. */
  renewalCharges?: {
    postId: string;
    postName: string;
    number: number;
    amount: number;
    status: 'pending' | 'succeeded' | 'failed' | 'not_charged' | 'review';
    attempts: number;
    intentId?: string;
    note?: string;
    createdAt: Date;
    lastAttemptAt?: Date;
    chargedAt?: Date;
  }[];
  createdAt: Date;
  updatedAt: Date;
}

const orderPhotoSchema = new Schema<IOrderPhoto>(
  {
    imageUrl: { type: String, required: true },
    publicId: { type: String, default: '' },
    source: { type: String, enum: ['order', 'field'] },
    category: { type: String, default: '' },
    name: { type: String, default: '' },
    uploadedBy: { type: String, default: '' },
    uploadedAt: { type: String, default: '' },
  },
  { _id: false }
);

const orderSchema = new Schema<IOrderDocument>(
  {
    orderNumber: { type: String, required: true },
    /** The platform fee rule in force when the order was placed, and what card charges have collected (tenant/platformFee.ts). */
    platformFeeRule: { type: Schema.Types.Mixed, immutable: true },
    platformFeeCents: { type: Number, default: 0 },
    type: { type: String, required: true, default: 'Installation' },
    address: { type: String, required: true },
    agent: { type: String, required: true },
    agentId: { type: String, index: true },
    parentAgentId: { type: String, index: true },
    orderDate: { type: String, default: () => new Date().toLocaleDateString('en-GB') },
    dueDate: { type: String, default: 'Standard' },
    price: { type: String, default: '$150.00' },
    status: { type: String, required: true, default: 'Pending Up', index: true },
    paymentMethod: { type: String, default: 'credit_card' },
    paymentStatus: { type: String, default: 'Paid' },
    poNumber: { type: String, default: '' },
    subtotal: { type: Number, default: 0 },
    discountAmount: { type: Number, default: 0 },
    rushFee: { type: Number, default: 0 },
    travelFee: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    totalAmount: { type: Number, default: 0 },
    appointmentTime: { type: String, default: '' },
    onsiteDuration: { type: Number, default: 60 },
    notes: { type: String, default: '' },
    noteLog: { type: [Schema.Types.Mixed], default: [] },
    installerName: { type: String, default: '', index: true },
    installerEmail: { type: String, default: '', index: true },
    installerId: { type: String, default: '', index: true },
    photos: [orderPhotoSchema],
    missingItems: [{ type: String }],
    dueDateRequest: { type: Schema.Types.Mixed, default: { status: 'none' } },
    cancelRequest: { type: Schema.Types.Mixed },
    cancelFee: { type: Schema.Types.Mixed },
    paymentOverride: { type: Schema.Types.Mixed },
    replacementFee: { type: Schema.Types.Mixed },
    /** Route status of the stop and its timeline (route.status.ts); separate from the order status. */
    /** Print checklist ticks: { <item key>: { printed, checked } } (order.printJob.ts). */
    printProgress: { type: Schema.Types.Mixed },
    routeStop: { type: Schema.Types.Mixed },
    routeActivity: { type: [Schema.Types.Mixed], default: [] },
    pullReadyAt: { type: Date },
    pullReadyBy: { type: String, default: '' },
    installedAt: { type: Date },
    removedAt: { type: Date },
    completedAt: { type: Date, index: true },
    pullList: [
      {
        id: { type: String },
        product: { type: String },
        itemId: { type: String, default: '' },
        barcode: { type: String, default: '' },
        checkedAt: { type: String, default: '' },
        checkedBy: { type: String, default: '' },
        pulled: { type: Boolean },
        pulledAt: { type: String, default: '' },
        pulledBy: { type: String, default: '' },
        quantity: { type: Number, default: 1 },
        owner: { type: String },
        location: { type: String },
        checked: { type: Boolean, default: false },
        instruction: { type: String, default: '' },
        hardware: { type: Schema.Types.Mixed, default: [] },
        imageUrl: { type: String, default: '' },
        publicId: { type: String, default: '' },
        kind: { type: String, default: '' },
        group: { type: String, default: '' },
        groupImage: { type: String, default: '' },
        groupNote: { type: String, default: '' },
        note: { type: String, default: '' },
        staffNote: { type: String, default: '' },
        condition: { type: String, default: '' },
        cost: { type: Number, default: 0 },
        unitCode: { type: String, default: '' },
        unitScanned: { type: Boolean, default: false },
        returnId: { type: String, default: '' },
      },
    ],
    specifications: { type: Schema.Types.Mixed, default: {} },
    refunds: [
      {
        id: { type: String },
        type: { type: String, enum: ['full', 'partial'] },
        amount: { type: Number },
        reason: { type: String },
        createdAt: { type: String },
      },
    ],
    extraCharges: { type: [Schema.Types.Mixed], default: [] },
    amountSettled: { type: Number, default: 0 },
    events: [
      {
        type: { type: String },
        at: { type: Date, default: Date.now },
        _id: false,
      },
    ],
    payment: { type: Schema.Types.Mixed, default: undefined },
    renewalCharges: { type: [Schema.Types.Mixed], default: undefined },
    designApproval: { type: Schema.Types.Mixed, default: undefined },
  },
  { timestamps: true }
);

// Records dashboard events (scheduled / confirmed / cancelled / rescheduled / schedule_cancelled)
// whenever an order is saved with a changed status or date.
orderSchema.pre('save', async function (next) {
  try {
    if (this.isNew) {
      stampStatusDates(this);
      return next();
    }

    // Automatic status progression (an explicit status change always wins). "Scheduled" means a technician is selected;
    // an appointment time on its own no longer changes the status.
    if (!this.isModified('status')) {
      const cur = String(this.status || '');
      const hasInstaller = !!String(this.installerName || '').trim();
      const isHold = /^(on hold|waiting on payment)$/i.test(cur);
      const isEarly = /^(pending|scheduled|assigned|ready to install)/i.test(cur);
      if (isHold && this.isModified('paymentStatus') && this.paymentStatus === 'Paid') {
        // Payment processed -> release the hold into the right stage of the pipeline.
        this.status = hasInstaller ? scheduledStatusFor(this.type) : pendingStatusFor(this.type);
      } else if (isEarly && this.isModified('installerName') && hasInstaller) {
        this.status = scheduledStatusFor(this.type);
      }
    }

    const statusChanged = this.isModified('status');
    if (statusChanged) stampStatusDates(this);
    const dateChanged = this.isModified('dueDate') || this.isModified('appointmentTime');
    if (!statusChanged && !dateChanged) return next();

    const now = new Date();
    const add = (type: string) => this.events!.push({ type, at: now });
    const cur = String(this.status || '');
    if (statusChanged) {
      const prevDoc = await mongoose.model('Order').findById(this._id).select('status').lean<{ status?: string }>();
      const prev = String(prevDoc?.status || '');
      if (/^cancelled$/i.test(cur)) add('cancelled');
      else if (/^scheduled/i.test(cur)) {
        add('scheduled');
        add('confirmed'); // dashboard "confirmed": a technician is booked
      }
      if (/^(scheduled|assigned)/i.test(prev) && /^pending/i.test(cur)) add('schedule_cancelled');
    } else if (/^(scheduled|assigned)/i.test(cur)) {
      add('rescheduled');
    }
    next();
  } catch (e) {
    next(e as Error);
  }
});

orderSchema.index({ orderNumber: 1, signCompanyId: 1 }, { unique: true });
orderSchema.pre('save', async function (this: any) {
  if (!this.isNew) return;
  const company: any = await SignCompany.findById(currentCompany()).select('fees').lean();
  this.platformFeeRule = company?.fees?.[this.type]; // never taken from the request
  this.platformFeeCents = 0;
});
orderSchema.plugin(tenantScoped);
export const Order = mongoose.model<IOrderDocument>('Order', orderSchema);
