import { AppError } from '../../utils/apiError';
import { User } from '../auth/user.model';

/**
 * A Photographer only does Media Services orders. (An Installer keeps every other type; there is no "does both" flag on a
 * technician yet.) Checked wherever a technician is put on an order.
 */
export async function assertTechnicianFits(orderType: string, who: { id?: string; email?: string }) {
  const id = String(who.id || '');
  const email = String(who.email || '').trim().toLowerCase();
  const user: any = /^[0-9a-fA-F]{24}$/.test(id) ? await User.findById(id).select('role name').lean() : email ? await User.findOne({ email }).select('role name').lean() : null;
  if (user?.role === 'Photographer' && orderType !== 'Media Services') {
    throw new AppError(`${user.name || 'This technician'} is a photographer and can only be assigned to Media Services orders.`, 409);
  }
}
