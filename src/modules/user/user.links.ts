import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { SERVICE_TYPES } from '../order/order.revenueBreakdown';

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
/** Accounts an assistant can work for. */
const LINKABLE_ROLES = ['Agent', 'Team Lead', 'Office Manager'];

/** Every agent/office an assistant works for: the main one (`parentAgentId`) plus the extra links staff added. */
export const linkedAgentIds = (u: any): string[] =>
  Array.from(new Set([u?.parentAgentId, ...(u?.linkedAgentIds || [])].map((v) => String(v || '')).filter((v) => OBJECT_ID.test(v))));

const cleanList = (raw: unknown) => Array.from(new Set((Array.isArray(raw) ? raw : []).map((v) => String(v ?? '').trim()).filter(Boolean)));

/**
 * Staff-only links on a profile (caller has already passed assertCanManage):
 * - `agentIds` (assistants): the agents/offices the assistant works for; the first is the main one (`parentAgentId`);
 * - `officeServices` (agents, and offices as the default for their agents): the order types the office pays for when it
 *   pays for the agent; empty = all of them (an agent with an empty list follows the office's list).
 */
export async function applyLinks(user: any, payload: any) {
  if (payload.agentIds !== undefined) {
    if (user.role !== 'Assistant') throw new AppError('Only assistants can be linked to agents or offices.', 400);
    const ids = cleanList(payload.agentIds);
    if (ids.some((id) => !OBJECT_ID.test(id)) || (ids.length && (await User.countDocuments({ _id: { $in: ids }, role: { $in: LINKABLE_ROLES } })) !== ids.length)) {
      throw new AppError('Choose agents or offices only.', 400);
    }
    user.parentAgentId = ids[0] || '';
    user.linkedAgentIds = ids;
  }
  if (payload.officeServices !== undefined) {
    // An office's list is the default for its agents; an agent's own list (when not empty) replaces it.
    if (!['Agent', 'Team Lead', 'Office Manager'].includes(user.role)) throw new AppError('Only agents and offices have services paid by the office.', 400);
    const types = cleanList(payload.officeServices);
    if (types.some((t) => !SERVICE_TYPES.includes(t))) throw new AppError(`Services must be from: ${SERVICE_TYPES.join(', ')}.`, 400);
    user.officeServices = types;
  }
}
