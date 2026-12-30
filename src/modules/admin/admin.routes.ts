import { Router, Response, NextFunction } from 'express';
import { getAdmins, createAdmin, updateAdmin, deleteAdmin, getDashboardStats, sendAdminReset } from './admin.controller';
import { authenticate, AuthRequest } from '../../middlewares/auth.middleware';
import { AppError } from '../../utils/apiError';
import { currentCompany, DEFAULT_COMPANY, setRequestCompany } from '../tenant/context';
import { authorizeRoles, STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import { requirePermission } from '../../middlewares/permission.middleware';
import { startImpersonation, listImpersonationLog } from './impersonation.controller';
import { getSignCompanies, postSignCompany, patchSignCompany, getPlatformFees } from '../tenant/company.controller';

const router = Router();

router.use(authenticate);

// Endpoints matching adminApi.ts. Business revenue and order counts are for staff only.
// ?granularity=daily|monthly|yearly picks the Revenue / Orders Trend buckets (default monthly).
router.get('/dashboard-stats', authorizeRoles(...STAFF_ROLES), getDashboardStats);

// Managing admins (and their per-section permissions) — Sign company / Admin only,
// and Admin staff additionally need the "Make Admin" permission.
// An Admin can open every sign company, so another company's staff must never create or change one.
const platformAccounts = (req: AuthRequest, _res: Response, next: NextFunction) => {
  if (req.user!.role !== 'Admin' && currentCompany() !== DEFAULT_COMPANY) return next(new AppError('Only the platform can manage Admin accounts.', 403));
  setRequestCompany(DEFAULT_COMPANY, String(req.user!._id)); // Admin accounts are kept with the first company
  next();
};
const manageAdmins = [authorizeRoles('Admin', 'Sign company'), platformAccounts, requirePermission('settings.make-admin', 'make-admin')];
router.get('/get-admins', ...manageAdmins, getAdmins);
router.post('/create-admin', ...manageAdmins, createAdmin);
router.patch('/update-admin/:id', ...manageAdmins, updateAdmin);
router.post('/send-reset/:id', ...manageAdmins, sendAdminReset);
router.delete('/delete-admin/:id', ...manageAdmins, deleteAdmin);

// "Act as" a Sign Company (Clients area): Platform Admin only. The Sign Company portal swaps the code at POST /auth/impersonation/exchange.
router.post('/impersonate', authorizeRoles('Admin'), requirePermission('clients'), startImpersonation);
router.get('/impersonation-log', authorizeRoles('Admin'), requirePermission('clients'), listImpersonationLog);

// Sign companies using the platform: Platform Admin only.
const manageCompanies = [authorizeRoles('Admin'), requirePermission('clients')];
router.get('/companies', ...manageCompanies, getSignCompanies);
router.post('/companies', ...manageCompanies, postSignCompany);
router.patch('/companies/:id', ...manageCompanies, patchSignCompany);
router.get('/companies/:id/fees', ...manageCompanies, getPlatformFees);

export const adminRoutes = router;
