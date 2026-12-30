import mongoose, { Schema } from 'mongoose';

/** The route the Sign Company set for one technician: order numbers in driving order. */
const SavedRouteSchema = new Schema(
  {
    installerEmail: { type: String, required: true, unique: true, lowercase: true, trim: true },
    orderNumbers: { type: [String], default: [] },
    savedBy: { type: String, default: '' },
  },
  { timestamps: true }
);

export const SavedRoute = mongoose.model('SavedRoute', SavedRouteSchema);
