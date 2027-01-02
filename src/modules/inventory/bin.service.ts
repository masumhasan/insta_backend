import { Bin, BinKind } from './bin.model';
import { Inventory } from './inventory.model';
import { ReturnRecord } from './return.model';
import { Warehouse } from '../catalog/warehouse.model';
import { AppError } from '../../utils/apiError';
import { buildInventoryLabelPdf } from './inventory.qr';

const OID = /^[0-9a-fA-F]{24}$/;
const AREA_CODE: Record<string, string> = { repair: 'REPAIR', damaged: 'DAMAGED' };
/** Who may change an item's Home BIN (the client asked for Sign Company and Warehouse Manager; Admin acts as the Sign Company). */
const HOME_BIN_EDITORS = ['Admin', 'Sign company', 'Warehouse manager'];
const clean = (v: any, max = 20) => String(v ?? '').trim().toUpperCase().slice(0, max);

/** BIN code prefix: first three letters of the warehouse (of the part in brackets if any), keeping its number: "Warehouse-2 (MAD 2)" -> "MAD2". */
export const warehouseCode = (name: string) => {
  const s = (/\(([^)]+)\)/.exec(name)?.[1] || name.replace(/warehouse/gi, '')).toUpperCase();
  return s.replace(/[^A-Z]/g, '').slice(0, 3) + s.replace(/\D/g, '') || 'WH';
};

const view = (b: any) => ({ id: String(b._id), warehouse: b.warehouse, rack: b.rack, shelf: b.shelf, bin: b.bin, code: b.code, barcode: b.barcode, kind: b.kind, active: b.active });

export class BinService {
  /** The repair and damaged areas exist once per warehouse; they are created the first time they are needed. */
  static async ensureAreas(warehouse: string) {
    for (const kind of ['repair', 'damaged'] as BinKind[]) {
      if (await Bin.exists({ warehouse, kind })) continue;
      const b = new Bin({ warehouse, kind, code: `${warehouseCode(warehouse)}-${AREA_CODE[kind]}`, barcode: 'tmp' });
      b.barcode = `BIN-${String(b._id).slice(-8).toUpperCase()}`;
      await b.save().catch((e: any) => { if (e?.code !== 11000) throw e; });
    }
  }

  static async list(query: { warehouse?: string; kind?: string } = {}) {
    const filter: any = {};
    if (query.warehouse) {
      filter.warehouse = String(query.warehouse);
      await this.ensureAreas(filter.warehouse);
    }
    if (query.kind) filter.kind = String(query.kind);
    const bins = await Bin.find(filter).sort({ warehouse: 1, kind: 1, rack: 1, shelf: 1, bin: 1 }).lean();
    const counts = await Inventory.aggregate([{ $match: { homeBinId: { $ne: '' } } }, { $group: { _id: '$homeBinId', items: { $sum: 1 } } }]);
    const byId = new Map(counts.map((c: any) => [String(c._id), c.items]));
    return bins.map((b) => ({ ...view(b), items: byId.get(String(b._id)) || 0 }));
  }

  /** Rack, shelf and bin are letters/numbers; a bin number is padded to two digits (4 -> 04) so labels sort. */
  static async create(payload: any) {
    const warehouse = String(payload.warehouse || '').trim();
    if (!warehouse || !(await Warehouse.exists({ name: warehouse }))) throw new AppError('Choose a warehouse that exists.', 400);
    const rack = clean(payload.rack);
    let shelf = clean(payload.shelf);
    let bin = clean(payload.bin);
    if (!rack || !shelf || !bin) throw new AppError('Rack, shelf and bin are all required.', 400);
    if (!/^[A-Z0-9]+$/.test(rack + shelf + bin)) throw new AppError('Use only letters and numbers for rack, shelf and bin.', 400);
    if (/^\d$/.test(shelf)) shelf = `0${shelf}`;
    if (/^\d$/.test(bin)) bin = `0${bin}`;
    const code = `${warehouseCode(warehouse)}-${rack}-${shelf}-${bin}`;
    if (await Bin.exists({ warehouse, code })) throw new AppError(`BIN ${code} already exists in ${warehouse}.`, 409);
    const b = new Bin({ warehouse, rack, shelf, bin, code, kind: 'storage', barcode: 'tmp' });
    b.barcode = `BIN-${String(b._id).slice(-8).toUpperCase()}`;
    await b.save();
    return view(b);
  }

  static async setActive(id: string, active: boolean) {
    const b = OID.test(id) ? await Bin.findById(id) : null;
    if (!b) throw new AppError('BIN not found.', 404);
    if (!active && b.kind === 'storage' && (await Inventory.exists({ homeBinId: String(b._id) }))) throw new AppError('Items still have this BIN as their Home BIN. Move them first.', 409);
    b.active = active;
    await b.save();
    return view(b);
  }

  /** Finds a BIN from what a scanner reads: the label barcode or the printed code (case-insensitive). */
  static async findByScan(code: string, warehouse?: string) {
    const v = String(code || '').trim();
    if (!v) throw new AppError('Scan or enter a BIN code.', 400);
    const bin = await Bin.findOne({ $or: [{ barcode: v.toUpperCase() }, { barcode: v }, ...(warehouse ? [{ warehouse, code: v.toUpperCase() }, { warehouse, code: `${warehouseCode(warehouse)}-${v.toUpperCase()}` }] : [])] }).lean();
    if (!bin) throw new AppError(`BIN ${v} was not found.`, 404);
    return view(bin);
  }

  static async labelPdf(id: string) {
    const b = OID.test(id) ? await Bin.findById(id).lean() : null;
    if (!b) throw new AppError('BIN not found.', 404);
    const kind = b.kind === 'storage' ? 'BIN' : `${b.kind.toUpperCase()} AREA`;
    return { filename: `bin-${b.code}.pdf`, buffer: buildInventoryLabelPdf({ name: b.code, type: `${kind} - ${b.warehouse}`, barcode: b.code }) };
  }

  /**
   * Home BIN: the first assignment is free; a change needs `confirm: true` and a reason, and keeps who / when / old / new.
   * The BIN code is mirrored to `shelveNo`, which the pull list and return screens already show as the shelf location.
   */
  static async changeHomeBin(itemId: string, payload: { binId?: string; reason?: string; confirm?: boolean }, user?: any) {
    if (!HOME_BIN_EDITORS.includes(user?.role)) throw new AppError('Only the Sign Company or Warehouse Manager can change a Home BIN.', 403);
    const item: any = OID.test(itemId) ? await Inventory.findById(itemId) : null;
    if (!item) throw new AppError('Inventory item not found.', 404);
    const bin: any = OID.test(String(payload.binId || '')) ? await Bin.findById(payload.binId) : null;
    if (!bin || !bin.active) throw new AppError('Choose an active BIN.', 400);
    if (bin.kind !== 'storage') throw new AppError('A Home BIN must be a shelf BIN, not the repair or damaged area.', 400);
    if (bin.warehouse !== item.location) throw new AppError(`This item is stored in ${item.location}. Pick a BIN in that warehouse.`, 400);
    if (item.homeBinId === String(bin._id)) return { id: String(item._id), homeBinId: item.homeBinId, homeBinCode: item.homeBinCode };

    const reason = String(payload.reason || '').trim().slice(0, 200);
    if (item.homeBinId) {
      if (payload.confirm !== true) throw new AppError(`This item's Home BIN is ${item.homeBinCode}. Confirm to change it.`, 409);
      if (!reason) throw new AppError('Give a reason for changing the Home BIN.', 400);
    }
    item.binHistory = [...(item.binHistory || []), { at: new Date(), by: user?.name || '', from: item.homeBinCode || '', to: bin.code, reason }];
    item.homeBinId = String(bin._id);
    item.homeBinCode = bin.code;
    item.shelveNo = bin.code;
    await item.save();
    return { id: String(item._id), homeBinId: item.homeBinId, homeBinCode: item.homeBinCode, binHistory: item.binHistory };
  }

  /** Where a returned item must be put: its Home BIN when it is usable, else the repair or damaged area of its warehouse. */
  static async expectedBin(record: any, item: any) {
    if (!item) return null;
    const kind = record.condition === 'repair' ? 'repair' : ['damaged', 'scrap'].includes(record.condition) ? 'damaged' : 'storage';
    if (kind === 'storage') return item.homeBinId && OID.test(item.homeBinId) ? Bin.findById(item.homeBinId).lean() : null;
    await this.ensureAreas(item.location);
    return Bin.findOne({ warehouse: item.location, kind }).lean();
  }

  /** The warehouse scans the item, then the BIN it was put in; the BIN must be the expected one. */
  static async checkInReturn(returnId: string, payload: { itemCode?: string; binCode?: string }, user?: any) {
    const record: any = OID.test(returnId) ? await ReturnRecord.findById(returnId) : null;
    if (!record) throw new AppError('Return not found.', 404);
    const item: any = OID.test(String(record.inventoryId || '')) ? await Inventory.findById(record.inventoryId) : null;
    if (!item) throw new AppError('This is a New Item that is not in inventory yet. Add it to inventory first, then check it in.', 400);
    if (record.checkIn) throw new AppError(`Already checked in to ${record.checkIn.binCode}.`, 409);

    const code = String(payload.itemCode || '').trim().toLowerCase();
    if (!code) throw new AppError('Scan the item barcode first.', 400);
    const own = [item.barcode, item.customBarcode, item.itemId, ...(item.legacyCodes || []), ...(item.units || []).flatMap((u: any) => [u.barcode, u.customBarcode])];
    if (!own.some((c: any) => c && String(c).toLowerCase() === code)) throw new AppError('That barcode is not this item.', 400);

    const scanned = await this.findByScan(String(payload.binCode || ''), item.location);
    const expected: any = await this.expectedBin(record, item);
    if (!expected) throw new AppError(record.condition === 'reusable' ? 'This item has no Home BIN yet. Set one on the inventory item first.' : 'No BIN is set up for this condition.', 400);
    if (scanned.id !== String(expected._id)) throw new AppError(`Wrong shelf. This item belongs in ${expected.code} (${expected.warehouse}), you scanned ${scanned.code}.`, 409);

    record.checkIn = { at: new Date(), by: user?.name || '', itemCode: String(payload.itemCode).trim(), binCode: scanned.code };
    record.shelfLocation = scanned.code;
    record.markModified('checkIn');
    await record.save();
    return { id: String(record._id), checkIn: record.checkIn };
  }
}
