import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/env';
import { AppError } from '../utils/apiError';
import { User, IUserDocument } from '../modules/auth/user.model';
import { signInState, SIGN_IN_REFUSED } from '../modules/auth/account.status';
import { runAsPlatform, setRequestCompany } from '../modules/tenant/context';
import { companyOfRequest } from '../modules/tenant/companies';
import { enforceSections } from './sectionAccess';

/** A token names one account, whichever company it belongs to. */
const accountById = (id: string) => runAsPlatform(() => User.findById(id));

/** Points the rest of the request at the account's company (an Admin may choose one with X-Sign-Company). */
const useCompanyOf = async (req: AuthRequest, user: IUserDocument) => {
  const chosen = req.headers['x-sign-company'];
  const companyId = await companyOfRequest(user, typeof chosen === 'string' ? chosen : undefined);
  setRequestCompany(companyId, String(user._id));
};

export interface AuthRequest extends Request {
  user?: IUserDocument;
  /** Real Admin id when this request comes from an "act as a Sign Company" session. */
  impersonatedBy?: string;
  /** When the session token was issued (seconds). */
  tokenIssuedAt?: number;
}

export const authenticate = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let token = '';

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (authHeader) {
      token = authHeader;
    } else if (req.cookies && req.cookies.token) {
      token = req.cookies.token;
    }

    if (!token) {
      return next(new AppError('Authentication required. Please sign in.', 401));
    }

    const decoded = jwt.verify(token, config.jwt.secret) as { id: string; imp?: string; iat?: number; purpose?: string };
    if (decoded.purpose) return next(new AppError('Authentication required. Please sign in.', 401));
    req.tokenIssuedAt = decoded.iat;
    const user = await accountById(decoded.id);

    if (!user) {
      return next(new AppError('User belonging to this token no longer exists.', 401));
    }

    const state = signInState(user.status);
    if (state !== 'active') return next(new AppError(SIGN_IN_REFUSED[state], 403));

    // "User Access" toggles live on Admin accounts; an acting Admin keeps their own limits.
    let limits = user.role === 'Admin' ? user.permissions : undefined;
    if (decoded.imp) {
      const admin = await accountById(decoded.imp);
      if (!admin || admin.role !== 'Admin' || admin.status === 'blocked') {
        return next(new AppError('The acting session is no longer valid.', 401));
      }
      req.impersonatedBy = decoded.imp;
      limits = admin.permissions;
    }

    await useCompanyOf(req, user);
    user.$locals.limits = limits;
    req.user = user;
    enforceSections(req, res);
    next();
  } catch (error: any) {
    if (error instanceof AppError) return next(error);
    if (error.name === 'TokenExpiredError') {
      return next(new AppError('Session expired. Please sign in again.', 401));
    }
    return next(new AppError('Invalid authentication token.', 401));
  }
};

/** While `mustChangePassword` is set, only these routes work (change the password, read the session, sign out, refresh). */
const PASSWORD_CHANGE_OK = /^(\/api\/v1)?\/auth\/(me|change-password|logout|refresh-token|login)$/;
export const enforcePasswordChange = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  if (!req.user?.mustChangePassword || req.impersonatedBy || req.method === 'OPTIONS' || PASSWORD_CHANGE_OK.test(req.path)) return next();
  next(new AppError('Please choose a new password before continuing.', 403));
};

/**
 * Populates req.user when a valid token is present without failing unauthenticated requests.
 */
export const optionalAuthenticate = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.split(' ')[1]
        : authHeader || req.cookies?.token || '';
    if (token) {
      const decoded = jwt.verify(token, config.jwt.secret) as { id: string; imp?: string; purpose?: string };
      const user = await accountById(decoded.id);
      if (user && !decoded.purpose && signInState(user.status) === 'active') {
        await useCompanyOf(req, user);
        req.user = user;
        if (decoded.imp) {
          const admin = await accountById(decoded.imp);
          if (admin && admin.role === 'Admin' && admin.status !== 'blocked') req.impersonatedBy = decoded.imp;
        }
      }
    }
  } catch {
    // Ignore optional auth failures; downstream handlers treat req.user as anonymous
  }
  next();
};

