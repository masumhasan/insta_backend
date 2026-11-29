import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middlewares/auth.middleware';
import { AppError } from '../../utils/apiError';

/** Settings only some roles may save (everyone signed in can still read them). Other keys stay open to all staff. */
const SETTING_WRITERS: Record<string, string[]> = {
  terms_condition: ['Admin'], // Terms shown to Agents, Offices and Assistants (and on the public site).
  terms_condition_sign_company: ['Admin'], // Terms specific to Sign Companies.
  terms_pricing: ['Admin', 'Sign company'], // Written by the Sign Company, read-only for Agents/Assistants/Offices.
};

export const guardSettingWrite = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  const allowed = SETTING_WRITERS[String(req.params.key)];
  if (allowed && !allowed.includes(String(req.user?.role))) {
    return next(new AppError(`Only ${allowed.join(' / ')} can edit this setting.`, 403));
  }
  next();
};
