// Run: npx ts-node src/scripts/testRemovalCancel.ts
// Cancelling or deleting a removal puts its install back to Installed (unless another removal is still open). Throwaway "#RC-" orders, removed at the end.
import '../modules/tenant/script';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { Order } from '../modules/order/order.model';
import { syncInstallFromRemoval } from '../modules/order/order.service';

(async () => {
  await connectDatabase();
  const made: any[] = [];
  const mk = async (n: string, type: string, status: string, specifications: any = {}) => {
    const o: any = await Order.create({ orderNumber: `#RC-${n}`, type, address: '9 Removal Test Rd, Dallas, TX', agent: 'RC Test', agentId: '', dueDate: 'Standard', status, specifications });
    made.push(o);
    return o;
  };
  const statusOf = async (o: any) => ((await Order.findById(o._id).lean()) as any).status;
  try {
    const install = await mk('I', 'Installation', 'Installed');
    const r1 = await mk('R1', 'Removal', 'Pending Down', { existingOrderId: String(install._id) });
    await syncInstallFromRemoval(r1);
    assert.equal(await statusOf(install), 'Pending Down');
    const r2 = await mk('R2', 'Removal', 'Pending Down', { existingOrderNumber: install.orderNumber });
    await Order.updateOne({ _id: r1._id }, { status: 'Cancelled' });
    await syncInstallFromRemoval(await Order.findById(r1._id));
    assert.equal(await statusOf(install), 'Pending Down', 'another removal is still open');
    await Order.updateOne({ _id: r2._id }, { status: 'Cancelled' });
    await syncInstallFromRemoval(await Order.findById(r2._id));
    assert.equal(await statusOf(install), 'Installed');
    await Order.updateOne({ _id: install._id }, { status: 'Removed' });
    await syncInstallFromRemoval(await Order.findById(r2._id));
    assert.equal(await statusOf(install), 'Removed', 'a removed install is left alone');
    // Directionals / Open House installs behave the same; a removal tied to nothing (or to a service order) changes nothing.
    for (const type of ['For Sale Directionals', 'Open House Services']) {
      const other = await mk(`X-${type[0]}`, type, 'Installed');
      const rm = await mk(`XR-${type[0]}`, 'Removal', 'Pending Down', { existingOrderId: String(other._id) });
      await syncInstallFromRemoval(rm);
      assert.equal(await statusOf(other), 'Pending Down');
      await Order.updateOne({ _id: rm._id }, { status: 'Cancelled' });
      await syncInstallFromRemoval(await Order.findById(rm._id));
      assert.equal(await statusOf(other), 'Installed', type);
    }
    const svc = await mk('S', 'Other Services', 'Installed');
    await syncInstallFromRemoval(await mk('SR', 'Removal', 'Cancelled', { existingOrderId: String(svc._id) }));
    await syncInstallFromRemoval(await mk('NR', 'Removal', 'Cancelled', {}));
    assert.equal(await statusOf(svc), 'Installed', 'service orders are never touched');
    console.log('removal cancel OK');
  } finally {
    await Order.deleteMany({ _id: { $in: made.map((m) => m._id) } });
    await mongoose.disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
