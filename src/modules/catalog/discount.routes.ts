import { Router, Request, Response } from 'express';
import { authorizeRoles, STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { DiscountService, listDiscountTargets, listServiceOptions } from './discount.service';

/** Mounted at /catalog/discounts (after `authenticate`). Discount rules are managed by staff only. */
const router = Router();
router.use(authorizeRoles(...STAFF_ROLES));

router.get('/options', asyncHandler(async (_req: Request, res: Response) => {
  const [services, targets] = await Promise.all([listServiceOptions(), listDiscountTargets()]);
  return ApiResponse.success(res, 200, 'Discount options', { services, ...targets });
}));
router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const { data, meta } = await DiscountService.list(req.query);
  return ApiResponse.success(res, 200, 'Discounts retrieved', data, meta);
}));
router.post('/', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 201, 'Discount created', await DiscountService.create(req.body))));
router.patch('/:id', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 200, 'Discount updated', await DiscountService.update(String(req.params.id), req.body))));
router.delete('/:id', asyncHandler(async (req: Request, res: Response) => {
  await DiscountService.remove(String(req.params.id));
  return ApiResponse.success(res, 200, 'Discount deleted');
}));

export default router;
