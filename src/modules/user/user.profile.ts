import { User } from '../auth/user.model';
import { ServiceItem } from '../catalog/service.model';
import { AppError } from '../../utils/apiError';
import { applyLinks } from './user.links';
import { assertEmailFree, assertOwnLogin } from '../tenant/membership';

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/**
 * Profile fields only staff may change on someone else's account (the caller has already passed
 * assertCanManage): the login email and the linked brokerage (a "brokerage" catalog item, Settings > Brokerage).
 */
export async function applyStaffProfileFields(user: any, payload: any) {
  await applyLinks(user, payload);
  if (String(payload.email ?? '').trim()) {
    const email = String(payload.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('Enter a valid email address.', 400);
    if (email !== user.email) {
      await assertOwnLogin(user, 'email');
      await assertEmailFree(email, user._id);
      user.email = email;
    }
  }

  // Move an agent into an office (officeId = the office account id) or out to Independent (''). The payer choice
  // starts again from the office default. Unpaid orders stay with the agent: they were billed to them already.
  if (payload.officeId !== undefined) {
    const id = String(payload.officeId || '').trim();
    if (id) {
      const office: any = OBJECT_ID.test(id) ? await User.findOne({ _id: id, role: { $in: ['Team Lead', 'Office Manager'] } }).select('name office').lean() : null;
      if (!office) throw new AppError('Office not found.', 400);
      if (user.role !== 'Agent') throw new AppError('Only agents can be moved into an office.', 400);
      user.office = office.office || office.name;
    } else {
      user.office = '';
    }
    user.officeId = id;
    user.payer = '';
  }
  if (payload.payer !== undefined) {
    if (!['office', 'agent', ''].includes(payload.payer)) throw new AppError('Payer must be office or agent.', 400);
    if (user.role !== 'Agent') throw new AppError('Only agents have a payer.', 400);
    user.payer = payload.payer;
  }
  if (payload.officePays !== undefined) {
    if (!['Team Lead', 'Office Manager'].includes(user.role)) throw new AppError('Only an office can pay for its agents.', 400);
    user.officePays = payload.officePays === true || payload.officePays === 'true';
  }

  if (payload.brokerageId !== undefined) {
    const id = String(payload.brokerageId || '').trim();
    if (!id) {
      user.brokerageId = '';
      user.brokerage = '';
      return;
    }
    const item: any = OBJECT_ID.test(id) ? await ServiceItem.findOne({ _id: id, type: 'brokerage' }).select('name').lean() : null;
    if (!item) throw new AppError('Brokerage not found.', 400);
    user.brokerageId = id;
    user.brokerage = item.name;
  }
}
