import { Request, Response, NextFunction } from 'express';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { AppError } from '../../utils/apiError';
import { ImpersonationService } from './impersonation.service';
import { AuthRequest } from '../../middlewares/auth.middleware';

export const startImpersonation = asyncHandler(async (req: Request, res: Response) => {
  const data = await ImpersonationService.start((req as AuthRequest).user!._id.toString(), String(req.body?.userId || ''), req.ip);
  return ApiResponse.success(res, 200, 'Handoff code created', data);
});

export const exchangeImpersonation = asyncHandler(async (req: Request, res: Response) => {
  const data = await ImpersonationService.exchange(String(req.body?.code || ''), req.ip);
  return ApiResponse.success(res, 200, 'Acting session started', data);
});

export const endImpersonation = asyncHandler(async (req: Request, res: Response) => {
  const r = req as AuthRequest;
  if (!r.impersonatedBy) throw new AppError('This is not an acting session.', 400);
  await ImpersonationService.record({ adminId: r.impersonatedBy, targetId: r.user!._id.toString(), event: 'end', ip: req.ip });
  return ApiResponse.success(res, 200, 'Acting session ended');
});

export const listImpersonationLog = asyncHandler(async (req: Request, res: Response) => {
  const { targetId, page, limit } = req.query;
  const { rows, meta } = await ImpersonationService.list({ targetId: targetId as string | undefined, page, limit });
  return ApiResponse.success(res, 200, 'Audit log retrieved', rows, meta);
});

/**
 * While an Admin is acting as a company, every change (POST/PUT/PATCH/DELETE) is written to the audit log
 * before it runs, so the entry exists even if the serverless function stops right after answering.
 */
export const auditImpersonatedActions = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  if (req.impersonatedBy && req.user && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.path.endsWith('/impersonation/end')) {
    try {
      await ImpersonationService.record({
        adminId: req.impersonatedBy, targetId: req.user._id.toString(), event: 'action',
        method: req.method, path: req.originalUrl.split('?')[0], ip: req.ip,
      });
    } catch (err) {
      return next(err);
    }
  }
  next();
};

/** Refuses the few actions an acting Admin must not do on a company's behalf. */
export const blockWhenImpersonating = (what: string) => (req: AuthRequest, _res: Response, next: NextFunction) =>
  req.impersonatedBy ? next(new AppError(`You cannot ${what} while acting as another account.`, 403)) : next();
