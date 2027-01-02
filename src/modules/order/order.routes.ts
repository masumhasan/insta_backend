import { Router } from 'express';
import {
  getOrders,
  getRoutePlan,
  saveRoutePlan,
  getRevenue,
  getOrderById,
  createOrder,
  importCsvOrders,
  updateOrder,
  assignInstaller,
  addPhoto,
  removePhoto,
  refundOrder,
  processOrderPayment,
  requestDueDateChange,
  rescheduleOrderDueDate,
  updateOrderPullList,
  scanPullItem,
  getPricing,
  previewCoupon,
  previewTravelFee,
} from './order.controller';
import { uploadImage } from '../../middlewares/upload.middleware';
import { authenticate } from '../../middlewares/auth.middleware';
import { authorizeRoles, STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import { getOrderNotes, addOrderNote } from './order.notes';
import { addExtraCharge } from './order.extraCharge';
import { deleteOrder } from './order.delete';
import { listReplacementFees, decideReplacementFee } from './order.replacementFee';
import { requestCancellation, declineCancellation } from './order.cancelRequest';
import { getPulls } from './order.pulls';
import { addPhotoTag, getPhotoTags, setPhotoCategory } from './order.photoTags';
import { transferInstalledOrders } from './order.transfer';
import { checkAddress } from './order.addressCheck';
import { setRouteStatus } from './order.routeStatus';
import { setPrintProgress } from './order.printProgress';
import { markProductionComplete, respondDesignApproval, uploadDesignProof } from './order.designApproval.controller';

const router = Router();

router.use(authenticate);

router.get('/', getOrders);
// Staff plan every installer's day; installers/photographers get only their own stops (scoped in the service). Everyone else has no routing.
router.get('/route-plan', authorizeRoles(...STAFF_ROLES, 'Installer', 'Photographer'), getRoutePlan);
// The Sign Company sets each technician's route; technicians only view it.
router.put('/route-plan', authorizeRoles(...STAFF_ROLES), saveRoutePlan);
// The installer portal's Pull List, one page at a time (order.pulls.ts).
router.get('/pulls', authorizeRoles(...STAFF_ROLES, 'Installer', 'Photographer'), getPulls);
router.get('/pricing', getPricing);
router.get('/coupon-preview', previewCoupon);
router.get('/travel-fee', previewTravelFee);
router.get('/address-check', authorizeRoles(...STAFF_ROLES), checkAddress);
// Photo tags are shared by every portal; the field roles that upload photos can add new ones.
const photoRoles = authorizeRoles('Admin', 'Sign company', 'Installer', 'Photographer', 'Office Manager');
router.get('/photo-tags', getPhotoTags);
router.post('/photo-tags', photoRoles, addPhotoTag);
router.get('/revenue', authorizeRoles('Admin', 'Sign company', 'Office Manager'), getRevenue);
router.post('/import-csv', authorizeRoles('Admin', 'Sign company', 'Office Manager'), importCsvOrders);
// Move installed properties between offices / agents (staff only; see order.transfer.ts).
router.post('/transfer-ownership', authorizeRoles(...STAFF_ROLES), transferInstalledOrders);
router.post('/', createOrder);
// Missing-items replacement fees on removals: the Sign Company charges or waives each one (order.replacementFee.ts).
router.get('/replacement-fees', authorizeRoles(...STAFF_ROLES), listReplacementFees);
router.get('/:id', getOrderById);
router.patch('/:id', updateOrder);
// Route status of a stop: the technician on their own stops, staff on any (order.routeStatus.ts).
router.patch('/:id/route-status', authorizeRoles(...STAFF_ROLES, 'Installer', 'Photographer'), setRouteStatus);
router.delete('/:id', authorizeRoles('Admin', 'Sign company'), deleteOrder);
// Customers cannot cancel; they ask, and staff cancel (with or without a fee) or decline (order.cancelRequest.ts).
router.post('/:id/cancel-request', authorizeRoles('Agent', 'Assistant', 'Team Lead'), requestCancellation);
router.post('/:id/cancel-request/decline', authorizeRoles(...STAFF_ROLES), declineCancellation);
// Custom design approval (order.designApproval.ts): the customer answers, staff send proofs and finish production.
router.post('/:id/design-approval', authorizeRoles('Agent', 'Assistant', 'Team Lead'), respondDesignApproval);
router.post('/:id/design-proof', authorizeRoles(...STAFF_ROLES), uploadDesignProof);
router.patch('/:id/print-progress', authorizeRoles(...STAFF_ROLES), setPrintProgress);
router.patch('/:id/production-complete', authorizeRoles(...STAFF_ROLES), markProductionComplete);
// Internal notes with @mentions (staff only; see order.notes.ts).
router.get('/:id/notes', authorizeRoles(...STAFF_ROLES), getOrderNotes);
router.post('/:id/notes', authorizeRoles(...STAFF_ROLES), addOrderNote);
// Flat extra charge before the order goes into the field (staff only; see order.extraCharge.ts).
router.post('/:id/replacement-fee', authorizeRoles(...STAFF_ROLES), decideReplacementFee);
router.post('/:id/extra-charges', authorizeRoles(...STAFF_ROLES), addExtraCharge);
router.patch(
  '/:id/assign',
  authorizeRoles('Admin', 'Sign company', 'Office Manager'),
  assignInstaller
);
router.patch('/:id/due-date-request', requestDueDateChange);
router.patch('/:id/reschedule', authorizeRoles('Agent', 'Assistant', 'Team Lead'), rescheduleOrderDueDate);
router.patch(
  '/:id/pull-list',
  authorizeRoles('Admin', 'Sign company', 'Installer', 'Photographer', 'Office Manager'),
  updateOrderPullList
);
router.post(
  '/:id/pull-list/scan',
  authorizeRoles('Admin', 'Sign company', 'Installer', 'Photographer', 'Office Manager'),
  scanPullItem
);
router.post('/:id/refund', authorizeRoles('Admin', 'Sign company', 'Office Manager'), refundOrder);
router.post('/:id/process-payment', authorizeRoles('Admin', 'Sign company', 'Office Manager'), processOrderPayment);
router.post(
  '/:id/photo',
  authorizeRoles('Admin', 'Sign company', 'Installer', 'Photographer', 'Office Manager'),
  uploadImage.any(),
  addPhoto
);
router.patch('/:id/photo', photoRoles, setPhotoCategory);
router.delete(
  '/:id/photo',
  authorizeRoles('Admin', 'Sign company', 'Installer', 'Photographer', 'Office Manager'),
  removePhoto
);

export const orderRoutes = router;
