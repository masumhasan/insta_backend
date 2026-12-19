import { Router } from 'express';
import { authenticate, AuthRequest } from '../../middlewares/auth.middleware';
import { authorizeRoles, STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import {
  getInventory,
  getInventoryItem,
  createInventoryItem,
  updateInventoryItem,
  deleteInventoryItem,
  adjustStock,
  importInventoryCsv,
  getReturns,
  getExpectedReturns,
  createReturn,
  deleteNewItemReturn,
  processQueueItem,
  reverseQueueDecision,
  getInventoryQr,
  getInventoryQrSvg,
  getInventoryLabelPdf,
  generateInventoryUnits,
  updateInventoryUnit,
} from './inventory.controller';

const router = Router();

// Every inventory route needs a signed-in user; stock changes are limited to staff and the warehouse team.
const stockWriters = authorizeRoles(...STAFF_ROLES, 'Warehouse manager');
const fieldTeam = authorizeRoles(...STAFF_ROLES, 'Warehouse manager', 'Installer', 'Photographer');

router.use(authenticate);
router.get('/', getInventory);
router.get('/returns', fieldTeam, getReturns);
router.get('/returns/expected', fieldTeam, getExpectedReturns);
router.post('/returns', fieldTeam, createReturn);
router.patch('/returns/:id', stockWriters, processQueueItem);
router.delete('/returns/:id', fieldTeam, deleteNewItemReturn);
// Only the platform Admin (also while acting as a Sign Company) can undo a queue decision made in error.
router.post('/returns/:id/reverse', (req: AuthRequest, res, next) => (req.impersonatedBy ? next() : authorizeRoles('Admin')(req, res, next)), reverseQueueDecision);
router.post('/import-csv', stockWriters, importInventoryCsv);
router.post('/', stockWriters, createInventoryItem);
router.get('/:id', getInventoryItem);
router.get('/:id/qr', getInventoryQr);
router.get('/:id/qr-svg', getInventoryQrSvg);
router.get('/:id/label-pdf', getInventoryLabelPdf);
router.patch('/:id', stockWriters, updateInventoryItem);
// Only the platform Admin (also while acting as a Sign Company) can delete an item for good; the Sign Company and warehouse mark it Inactive instead.
router.delete('/:id', (req: AuthRequest, res, next) => (req.impersonatedBy ? next() : authorizeRoles('Admin')(req, res, next)), deleteInventoryItem);
router.patch('/:id/adjust', stockWriters, adjustStock);
router.post('/:id/units', stockWriters, generateInventoryUnits);
router.patch('/:id/units/:unit', fieldTeam, updateInventoryUnit);

export const inventoryRoutes = router;
