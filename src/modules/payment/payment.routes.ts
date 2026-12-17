import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware';
import { authorizeAdmin, authorizeRoles, STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import { UserRole } from '../auth/user.model';
import {
  deleteCard,
  getCards,
  getAccount,
  getBilling,
  getOrderCards,
  getPaymentConfig,
  patchAccount,
  patchDefaultCard,
  postChargeOrder,
  postTopUp,
  deleteTopUp,
  postWithdraw,
  postSetupIntent,
  runRenewalJob,
} from './payment.controller';

/** Roles that pay for orders (customers) or take payment for them (staff). Field and warehouse roles have no access. */
const PAYER_ROLES: UserRole[] = [...STAFF_ROLES, 'Agent', 'Assistant', 'Team Lead'];

const router = Router();

// Daily renewal job (Vercel cron calls GET). Authorised by CRON_SECRET inside the handler, so it sits above `authenticate`.
router.get('/renewals/run', runRenewalJob);
router.post('/renewals/run', runRenewalJob);

router.use(authenticate);
router.use(authorizeRoles(...PAYER_ROLES));

router.get('/config', getPaymentConfig);
// Own cards; staff may pass ?userId= to read a customer's cards.
router.get('/cards', getCards);
// Adding, removing and choosing the default card are always on the caller's own account.
router.post('/cards/setup-intent', postSetupIntent);
router.patch('/cards/:paymentMethodId/default', patchDefaultCard);
router.delete('/cards/:paymentMethodId', deleteCard);
// Cards that can pay an order, and charging it (amount comes from the order on the server).
router.get('/orders/:id/cards', getOrderCards);
router.post('/orders/:id/charge', postChargeOrder);

// Checkout options (Prepaid tab with balance, Invoice Later tab) for the customer paying.
router.get('/billing', getBilling);
// Staff only: activate prepaid / approve Invoice Later for a customer, add money, read the balance history.
router.get('/accounts/:userId', authorizeRoles(...STAFF_ROLES), getAccount);
router.patch('/accounts/:userId', authorizeRoles(...STAFF_ROLES), patchAccount);
router.post('/accounts/:userId/top-up', authorizeRoles(...STAFF_ROLES), postTopUp);
router.post('/accounts/:userId/withdraw', authorizeRoles(...STAFF_ROLES), postWithdraw);
// Platform Admin only (also while acting inside a Sign Company): remove a balance line that was entered by mistake (the balance is corrected).
router.delete('/accounts/:userId/entries/:entryId', authorizeAdmin, deleteTopUp);

export const paymentRoutes = router;
