import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth.middleware';
import { AppError } from '../utils/apiError';
import { UserRole } from '../modules/auth/user.model';

/** Roles that run the business: they may edit catalog, settings, prices, invoices and any user. */
export const STAFF_ROLES: UserRole[] = ['Admin', 'Sign company', 'Office Manager'];
export const isStaff = (user?: { role?: string }) =>
  !!user?.role && STAFF_ROLES.some((r) => r.toLowerCase() === String(user.role).trim().toLowerCase());

/** Platform Admin only. An Admin acting inside a Sign Company (token with `imp`, checked in `authenticate`) counts: the request then carries the Sign Company role plus `impersonatedBy`. */
export const authorizeAdmin = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  if (!req.user) return next(new AppError('Unauthorized. Please authenticate first.', 401));
  if (req.user.role === 'Admin' || req.impersonatedBy) return next();
  next(new AppError(`Access forbidden: Role '${req.user.role}' does not have permission to perform this action.`, 403));
};

export const authorizeRoles = (...roles: UserRole[]) => {
  return (req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError('Unauthorized. Please authenticate first.', 401));
    }

    if (!roles.includes(req.user.role)) {
      return next(
        new AppError(
          `Access forbidden: Role '${req.user.role}' does not have permission to perform this action.`,
          403
        )
      );
    }

    next();
  };
};

