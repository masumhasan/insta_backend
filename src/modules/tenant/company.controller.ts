import { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler';
import { ApiResponse } from '../../utils/apiResponse';
import { createSignCompany, FEE_ORDER_TYPES, listSignCompanies, platformFeeReport, updateSignCompany } from './company.service';

export const getSignCompanies = asyncHandler(async (_req: Request, res: Response) => {
  ApiResponse.success(res, 200, 'Sign companies retrieved', { companies: await listSignCompanies(), feeOrderTypes: FEE_ORDER_TYPES });
});

export const postSignCompany = asyncHandler(async (req: Request, res: Response) => {
  ApiResponse.success(res, 201, 'Sign company added', await createSignCompany(req.body || {}, (req as any).user?.name));
});

export const getPlatformFees = asyncHandler(async (req: Request, res: Response) => {
  ApiResponse.success(res, 200, 'Platform fees retrieved', await platformFeeReport(String(req.params.id), String(req.query.month || '')));
});

export const patchSignCompany = asyncHandler(async (req: Request, res: Response) => {
  ApiResponse.success(res, 200, 'Sign company updated', await updateSignCompany(String(req.params.id), req.body || {}));
});
