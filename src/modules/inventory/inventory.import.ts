import { Inventory } from './inventory.model';
import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { canonicalItemType } from './inventory.categories';
import { Bin } from './bin.model';
import { warehouseCode } from './bin.service';
import { WarehouseService } from '../catalog/warehouse.service';

const MAX_ROWS = 1000;
const text = (v: unknown) => String(v ?? '').trim();

/**
 * Turns one CSV row into the payload `createInventoryItem` takes. Columns (the downloadable template lists them all):
 * product, itemType, size, ownerType (Agent | Office | Sign company), ownerEmail, postType ("Hanging Post|Slider Post"),
 * available, installed, unitPrice, rentalPrice, installPrice, removalPrice, swapPrice, replacementCost, location, office,
 * barcode, color, material, notes, riderSlots, imageUrl (required: every new item needs a photo, as an https link),
 * bin (optional Home BIN code in that row's warehouse).
 * Older files with name / type / qty / agent still work.
 */
const rowPayload = async (r: any) => {
  const ownerType = text(r.ownerType) || 'Sign company';
  const email = text(r.ownerEmail || r.owneremail).toLowerCase();
  let ownerId = '';
  if (ownerType.toLowerCase() !== 'sign company') {
    if (!email) throw new AppError(`Add the owner's email for an ${ownerType.toLowerCase()} item.`, 400);
    const user = await User.findOne({ email }).select('_id').lean();
    if (!user) throw new AppError(`No user with the email ${email}.`, 404);
    ownerId = String(user._id);
  }
  const text2 = (key: string, ...alts: string[]) => [key, ...alts].map((k) => text(r[k])).find(Boolean) || '';
  // Same rule as adding an item by hand: no photo, no item.
  const imageUrl = text2('imageUrl', 'image', 'photo');
  if (!/^https:\/\/\S+$/i.test(imageUrl)) throw new AppError('Add a photo link in the imageUrl column (an https image link)', 400);
  const payload: Record<string, any> = {
    imageUrl,
    product: text2('product', 'name'),
    itemType: canonicalItemType(text2('itemType', 'type') || 'Sign Post'),
    size: text2('size') || 'Standard',
    ownerType,
    ownerId,
    ownerName: text2('owner', 'agent'),
    compatiblePostTypes: text2('postType', 'compatiblePostTypes'),
    available: Number(r.available ?? r.qty ?? r.quantity ?? 1) || 0,
    installed: Number(r.installed ?? 0) || 0,
    customBarcode: text(r.barcode),
  };
  // Riders: allowed visualizer slots, e.g. "Top Rider 1|Bottom Rider 2" (empty = from the mount type).
  if (text(r.riderSlots)) payload.riderSlots = text(r.riderSlots);
  for (const k of ['unitPrice', 'rentalPrice', 'installPrice', 'removalPrice', 'swapPrice', 'replacementCost', 'location', 'office', 'color', 'material', 'notes', 'ply']) {
    if (text(r[k])) payload[k] = text(r[k]);
  }
  return payload;
};

/** The Home BIN named in a row (with or without the warehouse prefix), or null when the cell is empty. */
const rowBin = async (r: any, location: string) => {
  const typed = text(r.bin).toUpperCase();
  if (!typed) return null;
  const warehouse = location || (await WarehouseService.defaultWarehouseName());
  const bin = await Bin.findOne({ warehouse, kind: 'storage', active: true, code: { $in: [typed, `${warehouseCode(warehouse)}-${typed}`] } }).lean();
  if (!bin) throw new AppError(`There is no shelf BIN ${typed} in ${warehouse}`, 400);
  return bin;
};

/**
 * Imports CSV rows as inventory items, all or nothing: when a row is wrong, the rows already added are removed again
 * and the error names the row, so the file can be fixed and uploaded again without duplicates.
 */
export async function importInventoryRows(rows: any[], create: (payload: any) => Promise<any>) {
  if (!Array.isArray(rows) || rows.length === 0) throw new AppError('No inventory rows provided.', 400);
  if (rows.length > MAX_ROWS) throw new AppError(`Import at most ${MAX_ROWS} items at a time.`, 400);
  const valid = rows.map((r, i) => ({ r, line: i + 2 })).filter(({ r }) => r?.product || r?.name);
  if (!valid.length) throw new AppError('No row has a product name.', 400);
  const created: string[] = [];
  for (const { r, line } of valid) {
    try {
      const payload = await rowPayload(r);
      const bin = await rowBin(r, text(payload.location));
      const id = (await create(payload))._id;
      created.push(id);
      if (bin) await Inventory.updateOne({ _id: id }, { $set: { homeBinId: String(bin._id), homeBinCode: bin.code, shelveNo: bin.code } });
    } catch (err: any) {
      if (created.length) await Inventory.deleteMany({ _id: { $in: created } });
      throw new AppError(`Row ${line}: ${String(err?.message || 'could not be imported').replace(/\.$/, '')}. Nothing was imported.`, err?.statusCode || 400);
    }
  }
  return { importedCount: created.length };
}
