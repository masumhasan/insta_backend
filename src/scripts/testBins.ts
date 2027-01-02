// Run: npx ts-node src/scripts/testBins.ts
// Shelf BINs: create, guarded Home BIN change with history, and the return check-in (scan item, then BIN). Uses throwaway
// "guardtest" records on a throwaway warehouse and removes them at the end.
import '../modules/tenant/script';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { Warehouse } from '../modules/catalog/warehouse.model';
import { Inventory } from '../modules/inventory/inventory.model';
import { ReturnRecord } from '../modules/inventory/return.model';
import { Bin } from '../modules/inventory/bin.model';
import { BinService, warehouseCode } from '../modules/inventory/bin.service';

const fails = async (p: Promise<any>, status: number, re?: RegExp) => {
  try { await p; } catch (e: any) { assert.equal(e.statusCode ?? e.status, status, e.message); if (re) assert.match(e.message, re); return; }
  assert.fail(`expected ${status}`);
};

(async () => {
  await connectDatabase();
  const WH = 'guardtest warehouse';
  const wh: any = await Warehouse.create({ name: WH, location: '1 Test Rd, Dallas, TX' });
  const item: any = await Inventory.create({ product: 'guardtest bin post', size: 'Standard', owner: 'Instapost LLC', available: 1, installed: 0, total: 1, location: WH, barcode: 'GTB-1' });
  const sc = { role: 'Sign company', name: 'Test SC' };
  const ids: string[] = [];
  const ok: string[] = [];
  const step = (s: string) => ok.push(s);

  try {
    const a = await BinService.create({ warehouse: WH, rack: 'a', shelf: '2', bin: '4' });
    const b = await BinService.create({ warehouse: WH, rack: 'A', shelf: '2', bin: '05' });
    ids.push(a.id, b.id);
    assert.equal(a.code, 'GUA-A-02-04'); step('a BIN is named Warehouse-Rack-Shelf-Bin (GUA-A-02-04)');
    assert.equal(warehouseCode('Warehouse-2 (MAD 2)'), 'MAD2'); assert.equal(warehouseCode('Houston'), 'HOU'); assert.equal(warehouseCode('Warehouse - Madison'), 'MAD'); step('the prefix comes from the warehouse name');
    await fails(BinService.create({ warehouse: WH, rack: 'A', shelf: '2', bin: '4' }), 409); step('a duplicate BIN is refused');
    await fails(BinService.create({ warehouse: 'nowhere', rack: 'A', shelf: '1', bin: '1' }), 400); step('an unknown warehouse is refused');
    const list = await BinService.list({ warehouse: WH });
    assert.deepEqual(list.filter((x) => x.kind !== 'storage').map((x) => x.code).sort(), ['GUA-DAMAGED', 'GUA-REPAIR']); step('repair and damaged areas exist once per warehouse');
    assert.ok((await BinService.labelPdf(a.id)).buffer.length > 200); step('a BIN has a printable label');

    await fails(BinService.changeHomeBin(String(item._id), { binId: a.id }, { role: 'Agent', name: 'x' }), 403); step('only Sign Company / Warehouse Manager can set a Home BIN');
    await BinService.changeHomeBin(String(item._id), { binId: a.id }, sc);
    let d: any = await Inventory.findById(item._id).lean();
    assert.equal(d.homeBinCode, 'GUA-A-02-04'); assert.equal(d.shelveNo, 'GUA-A-02-04'); step('the first Home BIN is set without a reason and shows as the shelf location');
    await fails(BinService.changeHomeBin(String(item._id), { binId: b.id }, sc), 409); step('changing it needs a confirmation');
    await fails(BinService.changeHomeBin(String(item._id), { binId: b.id, confirm: true }, sc), 400, /reason/); step('and a reason');
    await BinService.changeHomeBin(String(item._id), { binId: b.id, confirm: true, reason: 'Rack moved' }, sc);
    d = await Inventory.findById(item._id).lean();
    assert.equal(d.homeBinCode, 'GUA-A-02-05'); assert.deepEqual([d.binHistory[1].from, d.binHistory[1].to, d.binHistory[1].by], ['GUA-A-02-04', 'GUA-A-02-05', 'Test SC']); step('the change is logged: who, old BIN, new BIN');

    const rec: any = await ReturnRecord.create({ inventoryId: String(item._id), itemName: item.product, condition: 'reusable', queueType: 'reusable', status: 'Pending Review' });
    await fails(BinService.checkInReturn(String(rec._id), { itemCode: 'WRONG', binCode: b.barcode }, sc), 400); step('check-in refuses a barcode that is not the item');
    await fails(BinService.checkInReturn(String(rec._id), { itemCode: 'GTB-1', binCode: a.barcode }, sc), 409, /GUA-A-02-05/); step('check-in refuses the wrong shelf and says the right one');
    await BinService.checkInReturn(String(rec._id), { itemCode: 'gtb-1', binCode: b.barcode }, sc);
    assert.equal(((await ReturnRecord.findById(rec._id).lean()) as any).checkIn.binCode, 'GUA-A-02-05'); step('scanning the item then its Home BIN checks it in');
    await fails(BinService.checkInReturn(String(rec._id), { itemCode: 'GTB-1', binCode: b.barcode }, sc), 409); step('it cannot be checked in twice');

    const rec2: any = await ReturnRecord.create({ inventoryId: String(item._id), itemName: item.product, condition: 'repair', queueType: 'repair', status: 'Pending Review' });
    const repair = list.find((x) => x.kind === 'repair')!;
    await BinService.checkInReturn(String(rec2._id), { itemCode: 'GTB-1', binCode: repair.barcode }, sc);
    step('a repair item is checked in to the warehouse repair area');
    await ReturnRecord.deleteMany({ inventoryId: String(item._id) });
  } finally {
    await ReturnRecord.deleteMany({ itemName: 'guardtest bin post' });
    await Inventory.deleteOne({ _id: item._id });
    await Bin.deleteMany({ warehouse: WH });
    await Warehouse.deleteOne({ _id: wh._id });
  }
  console.log(ok.map((s) => `  ok  ${s}`).join('\n'));
  await mongoose.disconnect();
})().catch(async (e) => { console.error('FAILED:', e); await mongoose.disconnect(); process.exit(1); });
