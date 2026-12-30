import mongoose, { Document, Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export interface IServiceItemDocument extends Document {
  type:
    | 'service'
    | 'sign_type'
    | 'size'
    | 'delivery_method'
    | 'installer_charge'
    | 'trip_charge'
    | 'variant'
    | 'option'
    | 'brokerage'
    | 'announcement'
    | 'settings_service'
    | 'category'
    | 'service_category'
    | 'faq'
    | 'service_area'
    | 'auto_renew'
    | 'subscriber'
    | 'task_builder'
    | 'terms_pricing'
    | 'academy'
    | 'academy_category'
    | 'entry_method'
    | 'info_popup'
    | 'print_template'
    | 'post_type';
  name: string;
  category?: string;
  price: number;
  description?: string;
  imageUrl?: string;
  publicId?: string;
  options?: any;
  /** Position in a Printing list (Sizes, Sign Types, Options, Delivery/Pickup Methods), set by the move up / down arrows. */
  sortOrder?: number;
  createdAt: Date;
  updatedAt: Date;
}

const serviceItemSchema = new Schema<IServiceItemDocument>(
  {
    type: {
      type: String,
      required: true,
      enum: [
        'service',
        'sign_type',
        'size',
        'delivery_method',
        'installer_charge',
        'trip_charge',
        'variant',
        'option',
        'brokerage',
        'announcement',
        'settings_service',
        'category',
        'service_category',
        'faq',
        'service_area',
        'auto_renew',
        'subscriber',
        'task_builder',
        'terms_pricing',
        'academy',
        'academy_category',
        'entry_method',
        'info_popup',
        'print_template',
        'post_type',
      ],
      index: true,
    },
    name: { type: String, required: true, trim: true },
    category: { type: String, default: '' },
    price: { type: Number, required: true, default: 0 },
    description: { type: String, default: '' },
    imageUrl: { type: String, default: '' },
    publicId: { type: String, default: '' },
    options: { type: Schema.Types.Mixed, default: {} },
    sortOrder: { type: Number },
  },
  { timestamps: true }
);

serviceItemSchema.plugin(tenantScoped);
export const ServiceItem = mongoose.model<IServiceItemDocument>('ServiceItem', serviceItemSchema);
