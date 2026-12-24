import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware';
import { authorizeRoles, STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import {
  getUsers,
  createUser,
  updateUser,
  deleteUser,
  approveUser,
  requestTeamLead,
  decideTeamLead,
  addCrmNote,
  getUserStats,
  getMyAgents,
  resetPassword,
  sendReset,
} from './user.controller';

const router = Router();

// Every user route needs a signed-in user. Fine-grained rules (who may manage whom) live in user.policy.ts.
router.use(authenticate);

router.get('/', getUsers);
router.get('/my-agents', getMyAgents);
router.get('/:id/stats', authorizeRoles(...STAFF_ROLES), getUserStats);
router.post('/', createUser);
router.patch('/:id', updateUser);
router.patch('/:id/approve', authorizeRoles(...STAFF_ROLES), approveUser);
router.post('/:id/team-lead-request', requestTeamLead);
router.patch('/:id/team-lead-decision', authorizeRoles(...STAFF_ROLES), decideTeamLead);
router.post('/:id/crm-notes', authorizeRoles(...STAFF_ROLES), addCrmNote);
router.post('/:id/reset-password', resetPassword);
router.post('/:id/send-reset', sendReset);
router.delete('/:id', deleteUser);

export const userRoutes = router;

