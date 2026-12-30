/** Offline check of on-site scanning: a unit counts once, an unlisted unit is refused, an item label does not pick a unit. */
import assert from 'assert';
import { Order } from '../modules/order/order.model';
import { Inventory } from '../modules/inventory/inventory.model';
import { OrderLifecycleService } from '../modules/order/order.lifecycle.service';

const unit = (n: number) => ({ unitId: `DIR-1-0${n}`, barcode: `DIR-1-0${n}`, status: 'Installed' });
const item = { _id: 'a'.repeat(24), itemId: 'DIR-1', barcode: 'DIR-1', product: 'Arrow', units: [unit(1), unit(2), unit(3)] };
const rows = (codes: string[]) => codes.map((unitCode, i) => ({ id: `r${i}`, product: 'Arrow', itemId: 'DIR-1', quantity: 1, kind: 'sign', unitCode, checked: false }));
let list: any[] = [];
(Order as any).findOne = async () => ({ _id: 'x', type: 'For Sale Directionals', pullList: list, markModified: () => {}, save: async () => {}, toObject: () => ({ pullList: list }) });
(Inventory as any).findOne = () => ({ lean: async () => item });
(Inventory as any).find = () => ({ select: () => ({ lean: async () => [] }) });

const scan = (code: string) => OrderLifecycleService.scanPullItem('T-1', code, undefined, 'checklist');
const ticked = () => list.map((r) => !!r.checked);

(async () => {
  list = rows(['DIR-1-01', 'DIR-1-02']);
  await scan('DIR-1-02');
  assert.deepEqual(ticked(), [false, true]); // the scanned unit, not the next line
  await assert.rejects(scan('DIR-1-02'), /already scanned/);
  await assert.rejects(scan('DIR-1-03'), /not one of the units/);
  await assert.rejects(scan('DIR-1'), /unit's own label/);
  assert.deepEqual(ticked(), [false, true]);

  list = rows(['', '']); // lines that name no unit yet: the label scanned is remembered
  await scan('DIR-1-01');
  await assert.rejects(scan('DIR-1-01'), /already scanned/);
  await scan('DIR-1');
  assert.deepEqual(ticked(), [true, true]);
  console.log('checklist scan: ok');
})().catch((e) => { console.error(e.message); process.exit(1); });
