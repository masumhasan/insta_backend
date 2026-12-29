import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middlewares/auth.middleware';
import { AppError } from '../../utils/apiError';

/** Settings only some roles may save (everyone signed in can still read them). Other keys stay open to all staff. */
const SETTING_WRITERS: Record<string, string[]> = {
  terms_condition: ['Admin'], // Terms shown to Agents, Offices and Assistants (and on the public site).
  terms_condition_sign_company: ['Admin'], // Terms specific to Sign Companies.
  terms_pricing: ['Admin', 'Sign company'], // Written by the Sign Company, read-only for Agents/Assistants/Offices.
  business_days: ['Admin', 'Sign company'], // Weekdays the business is closed; read by every order form.
  print_lead_time: ['Admin', 'Sign company'], // Business days a printed sign needs; read by every print order form.
  change_request_price: ['Admin', 'Sign company'], // Base fee of a Change Request; read by every change request form.
  removal_billing: ['Admin', 'Sign company'], // How removals are billed (by item or flat fee); read by every removal order form.
  invoicing_settings: ['Admin', 'Sign company'], // Rush, card fee and sales tax rules read by every order price.
  pricing: ['Admin', 'Sign company'],
  technician_invoicing: ['Admin', 'Sign company'], // How often installers are invoiced (weekly / bi-weekly / monthly).
  invoice_email_state: [], // Written only by the invoice email job (nobody through the API).
  company_info: ['Admin'], // Company profile: Admin only, or an Admin acting as the Sign Company (below).
};

export const guardSettingWrite = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  const key = String(req.params.key);
  const allowed = SETTING_WRITERS[key];
  if (key === 'company_info' && req.impersonatedBy) return next();
  if (allowed && !allowed.includes(String(req.user?.role))) {
    return next(new AppError(`Only ${allowed.join(' / ')} can edit this setting.`, 403));
  }
  next();
};
