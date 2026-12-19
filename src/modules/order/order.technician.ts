import { AppError } from '../../utils/apiError';
import { User } from '../auth/user.model';

/**
 * A Photographer only does Media Services orders, unless staff switched on "does all services" for them. (An Installer
 * keeps every other type.) Checked wherever a technician is put on an order.
 */
export async function assertTechnicianFits(orderType: string, who: { id?: string; email?: string }) {
  const id = String(who.id || '');
  const email = String(who.email || '').trim().toLowerCase();
  const user: any = /^[0-9a-fA-F]{24}$/.test(id) ? await User.findById(id).select('role name doesAllServices').lean() : email ? await User.findOne({ email }).select('role name doesAllServices').lean() : null;
  if (user?.role === 'Photographer' && !user.doesAllServices && orderType !== 'Media Services') {
    throw new AppError(`${user.name || 'This technician'} is a photographer and can only be assigned to Media Services orders.`, 409);
  }
}
