import { Response, NextFunction } from 'express';
import { isValidObjectId } from 'mongoose';
import { AuthRequest } from '../../middlewares/auth.middleware';
import { AppError } from '../../utils/apiError';
import { assertSectionForItems } from '../../middlewares/sectionAccess';
import { ServiceItem } from './service.model';

/** Item types only some roles may create, edit or delete. Everyone signed in can still read them. */
const TYPE_WRITERS: Record<string, string[]> = {
  academy: ['Admin'], // Academy is authored in the Admin portal and only viewed elsewhere.
  academy_category: ['Admin'],
  terms_pricing: ['Admin', 'Sign company'], // Terms & Pricing is written by the Sign Company; Agents/Assistants/Offices only read it.
};

/** Runs after staffOnly on POST/PATCH/DELETE /catalog/items: checks the item's type against TYPE_WRITERS. */
export const guardItemType = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  try {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const existing = id && isValidObjectId(id) ? await ServiceItem.findById(id).select('type').lean() : null;
    const types = [existing?.type, typeof req.body?.type === 'string' ? req.body.type : ''].filter(Boolean) as string[];
    for (const type of types) {
      const allowed = TYPE_WRITERS[type];
      if (allowed && !allowed.includes(String(req.user?.role))) {
        return next(new AppError(`Only ${allowed.join(' / ')} can change ${type.replace('_', ' ')} items.`, 403));
      }
    }
    assertSectionForItems(req.user, types);
    next();
  } catch (err) {
    next(err);
  }
};
