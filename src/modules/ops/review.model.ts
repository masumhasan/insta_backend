import mongoose, { Document, Schema, Types } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

export const REVIEWER_TYPES = ['agent', 'sign_company', 'office'] as const;

/** A testimonial shown in the landing page reviews strip, managed by staff. */
export interface IReviewDocument extends Document {
  reviewerName: string;
  reviewerTitle?: string;
  /** Agent reviews show a round photo; Sign Company and Office reviews show the full logo. */
  reviewerType: 'agent' | 'sign_company' | 'office';
  city?: string;
  state?: string;
  /** Set when an Agent submitted the review from their own portal (needs approval before it is published). */
  submittedBy?: Types.ObjectId | null;
  imageUrl?: string;
  publicId?: string;
  rating: number;
  text: string;
  taggedUser?: Types.ObjectId | null;
  displayOrder: number;
  published: boolean;
  createdBy?: string;
}

const reviewSchema = new Schema<IReviewDocument>(
  {
    reviewerName: { type: String, required: true, trim: true, maxlength: 120 },
    reviewerTitle: { type: String, default: '', trim: true, maxlength: 120 },
    reviewerType: { type: String, enum: REVIEWER_TYPES, default: 'agent' },
    city: { type: String, default: '', trim: true, maxlength: 80 },
    state: { type: String, default: '', trim: true, maxlength: 40 },
    submittedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    imageUrl: { type: String, default: '' },
    publicId: { type: String, default: '' },
    rating: { type: Number, required: true, min: 1, max: 5, default: 5 },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    taggedUser: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    displayOrder: { type: Number, default: 0, index: true },
    published: { type: Boolean, default: false, index: true },
    createdBy: { type: String, default: '' },
  },
  { timestamps: true }
);

reviewSchema.plugin(tenantScoped);
export const Review = mongoose.model<IReviewDocument>('Review', reviewSchema);
