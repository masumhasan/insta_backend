import mongoose, { Schema } from 'mongoose';
import { tenantScoped } from '../tenant/plugin';

/** The route the Sign Company set for one technician: order numbers in driving order. */
const SavedRouteSchema = new Schema(
  {
    installerEmail: { type: String, required: true, lowercase: true, trim: true },
    orderNumbers: { type: [String], default: [] },
    savedBy: { type: String, default: '' },
  },
  { timestamps: true }
);

SavedRouteSchema.index({ installerEmail: 1, signCompanyId: 1 }, { unique: true });
SavedRouteSchema.plugin(tenantScoped);
export const SavedRoute = mongoose.model('SavedRoute', SavedRouteSchema);
