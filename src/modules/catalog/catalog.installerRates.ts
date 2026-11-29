import { ServiceItem } from './service.model';
import { AppError } from '../../utils/apiError';

/**
 * Technician Charge rows (`installer_charge` items) say what an installer is paid for one service.
 * `options.serviceKey` is `type:<order type>` or `addon:<add-on id>`; each service has at most one rate.
 * Payouts are read in modules/invoice/technicianPayout.service.ts.
 */
const KEY = /^(type:[A-Za-z ]{3,40}|addon:[0-9a-fA-F]{24})$/;

export async function assertInstallerRate(data: any, selfId?: string) {
  const key = String(data?.options?.serviceKey || '');
  if (!KEY.test(key)) throw new AppError('Choose the service this technician charge is for.', 400);
  if (!(Number(data.price) >= 0)) throw new AppError('The technician payout must be zero or more.', 400);
  const clash = await ServiceItem.findOne({ type: 'installer_charge', 'options.serviceKey': key, ...(selfId ? { _id: { $ne: selfId } } : {}) }).select('_id').lean();
  if (clash) throw new AppError('A technician charge already exists for this service. Edit it instead.', 409);
}
