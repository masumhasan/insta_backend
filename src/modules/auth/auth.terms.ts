import { Response } from 'express';
import { AuthRequest } from '../../middlewares/auth.middleware';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { AppError } from '../../utils/apiError';
import { AppSetting } from '../ops/ops.model';
import { User } from './user.model';

/** Roles that must acknowledge the Terms & Conditions pop-up before using their portal. */
const ACK_ROLES = ['Sign company', 'Office Manager', 'Agent', 'Assistant', 'Team Lead'];

/** Roles that must also acknowledge the Sign Company's Terms & Pricing (`?kind=pricing`). */
const PRICING_ROLES = ['Agent', 'Assistant', 'Team Lead'];

/** Sign Company users read their own terms; Agents, Offices and Assistants read the general ones. */
const settingKeyFor = (role: string) =>
  role === 'Sign company' || role === 'Office Manager' ? 'terms_condition_sign_company' : 'terms_condition';

// Shown until an Admin saves their own text in Settings > Terms & Conditions.
const DEFAULT_TERMS = `<h2>Terms &amp; Conditions</h2>
<p>Welcome to InstaSign Tracker. By accessing or using our platform you agree to comply with and be bound by the following terms.</p>
<h3>Service Execution &amp; Dispatch</h3>
<p>Sign installation orders, removals, directional placements, and media shoots are fulfilled in accordance with client-selected turnaround options and property access permissions.</p>
<h3>Billing &amp; Subscriptions</h3>
<p>Invoices are generated based on published service rates, agreed package pricing, or trip charge formulas. Accounts past due may be subject to operational holds.</p>`;

async function loadTerms(role: string, pricing = false) {
  const doc = await AppSetting.findOne({ key: pricing ? 'terms_pricing' : settingKeyFor(role) }).lean();
  const raw: any = doc?.value;
  const text = typeof raw === 'string' ? raw : typeof raw?.content === 'string' ? raw.content : '';
  const content = text.trim() ? text : pricing ? '' : DEFAULT_TERMS;
  // Version = when the Admin last saved the text ("default" until then).
  const version = text.trim() && (doc as any)?.updatedAt ? new Date((doc as any).updatedAt).toISOString() : 'default';
  return { content, version };
}

// An Admin acting as a company never accepts terms on its behalf, so nothing is required in that session.
// Terms & Pricing is only required once the Sign Company published text, and again whenever that text is re-saved (new version).
const state = (user: any, version: string, acting = false, pricing = false, content = '') => {
  const at = pricing ? user.pricingTermsAcceptedAt : user.termsAcceptedAt;
  const acceptedVersion = (pricing ? user.pricingTermsVersion : user.termsVersion) || '';
  return {
    version,
    required: !acting && (pricing ? PRICING_ROLES.includes(user.role) && !!content : ACK_ROLES.includes(user.role)),
    accepted: !!at && (!pricing || acceptedVersion === version),
    acceptedAt: at || null,
    acceptedVersion,
  };
};

const isPricing = (req: AuthRequest) => (req.query.kind || req.body?.kind) === 'pricing';

/** GET /auth/terms: the text this user must acknowledge, plus whether they already did. */
export const getTerms = asyncHandler(async (req: AuthRequest, res: Response) => {
  const pricing = isPricing(req);
  const { content, version } = await loadTerms(req.user!.role, pricing);
  return ApiResponse.success(res, 200, 'Terms retrieved', { content, ...state(req.user, version, !!req.impersonatedBy, pricing, content) });
});

/** POST /auth/accept-terms: records who accepted and which version of the text they saw. */
export const acceptTerms = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  if (req.impersonatedBy) throw new AppError('Terms must be accepted by the account holder.', 403);
  const pricing = isPricing(req);
  if (!(pricing ? PRICING_ROLES : ACK_ROLES).includes(user.role)) throw new AppError('Terms acknowledgement is not required for this account.', 400);
  const { content, version } = await loadTerms(user.role, pricing);
  const set = pricing ? { pricingTermsAcceptedAt: new Date(), pricingTermsVersion: version } : { termsAcceptedAt: new Date(), termsVersion: version };
  const updated = await User.findByIdAndUpdate(user._id, { $set: set }, { new: true });
  return ApiResponse.success(res, 200, 'Terms accepted', state(updated, version, false, pricing, content));
});
