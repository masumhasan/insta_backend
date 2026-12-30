// Run: npx ts-node src/scripts/testStockCycle.ts
// Walks the automatic stock cycle (inventory.cycle.ts) on throwaway "guardtest" records and removes them at the end:
// install takes stock out, a sign change swaps a piece, a removal brings it back (damaged goes to the Returns queue),
// and a return logged for an already-recycled item does not add it twice.
import '../modules/tenant/script';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { Inventory } from '../modules/inventory/inventory.model';
import { ReturnRecord } from '../modules/inventory/return.model';
import { runStockCycle } from '../modules/inventory/inventory.cycle';
import { processQueueItem } from '../modules/inventory/return.decision';

(async () => {
  await connectDatabase();
  const agent: any = await User.findOne({ role: 'Agent', status: 'active' });
  const mk = (product: string, available: number, units = 0) =>
    Inventory.create({ product, size: 'Standard', owner: 'Instapost LLC', available, installed: 0, total: available, units: Array.from({ length: units }, (_, i) => ({ unitId: `GTC-${product}-${i + 1}`, barcode: `GTC-${product}-${i + 1}`, status: 'Available' })) });
  const post: any = await mk('guardtest cycle post', 5);
  const panel: any = await mk('guardtest cycle panel', 3, 3);
  const panel2: any = await mk('guardtest cycle panel 2', 2);
  const orders: any[] = [];
  const mkOrder = async (n: string, type: string, specifications: any, extra: any = {}) => {
    const o: any = await Order.create({ orderNumber: `#GTC-${n}`, type, address: '9 Cycle Test Rd, Dallas, TX', agent: agent.name, agentId: String(agent._id), dueDate: 'Rush', status: 'Scheduled', specifications, ...extra });
    orders.push(o);
    return o;
  };
  const setStatus = async (o: any, status: string) => { await Order.updateOne({ _id: o._id }, { $set: { status } }); await runStockCycle(await Order.findById(o._id)); };
  const stock = async (i: any) => { const d: any = await Inventory.findById(i._id).lean(); return `${d.available}/${d.installed}/${d.total}`; };
  const ok: string[] = [];
  const step = (s: string) => ok.push(s);

  try {
    const install = await mkOrder('1', 'Installation', { postSetups: [{ postId: String(post._id), slots: { main: { id: String(panel._id) } } }] });
    await setStatus(install, 'Installed');
    assert.equal(await stock(post), '4/1/5'); assert.equal(await stock(panel), '2/1/3'); step('Installed takes the items out of stock into the field');
    const units = ((await Inventory.findById(panel._id).lean()) as any).units.map((u: any) => u.status);
    assert.deepEqual(units, ['Installed', 'Available', 'Available']); step('one unit barcode is marked Installed');
    await runStockCycle(await Order.findById(install._id));
    assert.equal(await stock(post), '4/1/5'); step('running it again changes nothing');

    const change = await mkOrder('2', 'Sign Change', { existingOrderId: String(install._id), changePieces: [{ post: 1, slot: 'main', to: { id: String(panel2._id), name: 'p2' } }] });
    await setStatus(change, 'Completed');
    assert.equal(await stock(panel), '3/0/3'); assert.equal(await stock(panel2), '1/1/2'); step('a sign change sends the new piece out and brings the old one back');

    const removal = await mkOrder('3', 'Removal', { existingOrderId: String(install._id) }, { pullList: [{ id: `rm-post1-main-${panel2._id}`, kind: 'item', condition: 'damaged', quantity: 1 }] });
    await setStatus(removal, 'Removed');
    assert.equal(await stock(post), '5/0/5'); step('a removal puts the post back in stock');
    assert.equal(await stock(panel2), '1/0/1'); step('a damaged piece is not recycled straight into stock');
    const queued: any = await ReturnRecord.findOne({ orderId: '#GTC-3', inventoryId: String(panel2._id) });
    assert.ok(queued && queued.status === 'Pending Review' && queued.queueType === 'damaged'); step('the damaged piece waits in the Returns queue');
    await processQueueItem(String(queued._id), { status: 'Restored & Added to Inventory' });
    assert.equal(await stock(panel2), '2/0/2'); step('the warehouse restoring it brings the count back');
    await runStockCycle(await Order.findById(removal._id));
    assert.equal(await stock(post), '5/0/5'); step('finishing the removal twice does not add stock twice');

    const install2 = await mkOrder('4', 'Installation', { postSetups: [{ postId: String(post._id), slots: {} }] });
    await setStatus(install2, 'Installed');
    const removal2 = await mkOrder('5', 'Removal', { existingOrderId: String(install2._id) });
    await setStatus(removal2, 'Removed');
    assert.equal(await stock(post), '5/0/5');
    const ret: any = await ReturnRecord.create({ inventoryId: String(post._id), itemName: post.product, orderId: '#GTC-5', quantity: 1, condition: 'reusable', queueType: 'reusable', status: 'Pending Review' });
    await processQueueItem(String(ret._id), { status: 'Restored & Added to Inventory' });
    assert.equal(await stock(post), '5/0/5'); step('a return for an already-recycled item is not counted twice');
    const ret2: any = await ReturnRecord.create({ inventoryId: String(post._id), itemName: post.product, orderId: '#GTC-5', quantity: 1, condition: 'reusable', queueType: 'reusable', status: 'Pending Review' });
    await processQueueItem(String(ret2._id), { status: 'Restored & Added to Inventory' });
    assert.equal(await stock(post), '6/0/6'); step('an extra item found on site is still added');

    // The exact unit scanned at pull time is the one that goes out and the one that comes back.
    const unitStates = async () => ((await Inventory.findById(panel._id).lean()) as any).units.map((u: any) => u.status);
    const install3 = await mkOrder('6', 'Installation', { postSetups: [{ postId: String(post._id), slots: { main: { id: String(panel._id) } } }] }, { pullList: [{ id: `post1-main-${panel._id}`, product: 'panel', kind: 'item', pulled: true, unitCode: 'GTC-guardtest cycle panel-3' }] });
    await setStatus(install3, 'Installed');
    assert.deepEqual(await unitStates(), ['Available', 'Available', 'Installed']); step('the scanned unit (not the first one) is marked Installed');
    const removal3 = await mkOrder('7', 'Removal', { existingOrderId: String(install3._id) });
    await setStatus(removal3, 'Removed');
    assert.deepEqual(await unitStates(), ['Available', 'Available', 'Available']); step('the same unit comes back on the shelf at removal');
    await ReturnRecord.deleteMany({ _id: { $in: [ret._id, ret2._id] } });
  } finally {
    await Order.deleteMany({ orderNumber: /^#GTC-/ });
    await ReturnRecord.deleteMany({ orderId: /^#GTC-/ });
    await Inventory.deleteMany({ _id: { $in: [post._id, panel._id, panel2._id] } });
    await mongoose.disconnect();
  }
  console.log(ok.map((s) => `ok  ${s}`).join('\n'));
  console.log(`\n${ok.length} checks passed`);
})().catch(async (e) => {
  console.error(e);
  await Order.deleteMany({ orderNumber: /^#GTC-/ }).catch(() => undefined);
  process.exit(1);
});
