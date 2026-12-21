import { Router, Request, Response } from 'express';
import { authenticate } from '../../middlewares/auth.middleware';
import { authorizeRoles, STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import { LeadService } from './lead.service';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();
router.use(authenticate, authorizeRoles(...STAFF_ROLES));

const actorOf = (req: Request) => (req as any).user;
const idOf = (req: Request) => String(req.params.id);

router.get('/', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 200, 'Leads retrieved', await LeadService.list(actorOf(req)))));
router.post('/', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 201, 'Lead added', await LeadService.create(req.body, actorOf(req)))));
router.patch('/:id', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 200, 'Lead updated', await LeadService.update(idOf(req), req.body, actorOf(req)))));
router.post('/:id/notes', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 201, 'Note added', await LeadService.addNote(idOf(req), req.body, actorOf(req)))));
router.delete('/:id', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 200, 'Lead deleted', await LeadService.remove(idOf(req), actorOf(req)))));
router.post('/:id/convert', asyncHandler(async (req: Request, res: Response) => ApiResponse.success(res, 200, 'Lead converted', await LeadService.convert(idOf(req), actorOf(req)))));

export const leadRoutes = router;
