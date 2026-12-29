import { AppError } from '../../utils/apiError';
import { Package } from './package.model';
import { Inventory } from '../inventory/inventory.model';

const whole = (v: unknown) => Math.max(0, Math.floor(Number(v)) || 0);

/** Whole numbers for the package's min / max signs (0 = no limit); the maximum cannot be below the minimum. `existing` fills in a side the edit leaves out. */
export function cleanPackageQuantity(data: any, existing?: { minQuantity?: number; maxQuantity?: number }) {
  if (data.minQuantity === undefined && data.maxQuantity === undefined) return;
  const min = whole(data.minQuantity ?? existing?.minQuantity);
  const max = whole(data.maxQuantity ?? existing?.maxQuantity);
  if (max > 0 && min > max) throw new AppError('The maximum number of signs cannot be lower than the minimum.', 400);
  data.minQuantity = min;
  data.maxQuantity = max;
}

/**
 * For Sale / Open House order that names a package: the directional quantity must sit inside the package's min..max, and (the stock
 * check of `assertStockAvailable` aside) a package that needs N signs cannot be ordered when fewer are on hand. Packages with no limits pass.
 */
export async function assertPackageQuantity(specs: any): Promise<void> {
  const packageId = String(specs?.package?.id || '');
  if (!/^[0-9a-f]{24}$/i.test(packageId)) return;
  const pkg: any = await Package.findById(packageId).select('title minQuantity maxQuantity').lean();
  const min = Math.max(1, Number(pkg?.minQuantity) || 1);
  const max = Number(pkg?.maxQuantity) || 0;
  const pick = specs?.signs?.directional;
  if (!pkg || !pick || (!pkg.minQuantity && !max)) return;
  const qty = Math.max(1, Math.floor(Number(pick.quantity)) || 1);
  if (qty < min) throw new AppError(`"${pkg.title}" needs at least ${min} ${min === 1 ? 'sign' : 'signs'}.`, 400);
  if (max && qty > max) throw new AppError(`"${pkg.title}" allows at most ${max} ${max === 1 ? 'sign' : 'signs'}.`, 400);
  const item: any = /^[0-9a-f]{24}$/i.test(String(pick.id || '')) ? await Inventory.findById(pick.id).select('available').lean() : null;
  if (item && qty > (Number(item.available) || 0)) throw new AppError(`Only ${Number(item.available) || 0} of this sign are in inventory.`, 409);
}
