// Run: npx ts-node src/scripts/testReturnQueue.ts
// Item & Review Queue decisions through the real app: send to repair, restore (once), decommission, new item linking and the
// Admin-only reversal (stock back to exactly where it was, history kept). Uses throwaway "guardtest" records and removes them.
import '../modules/tenant/script';
import assert from 'node:assert/strict';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { Inventory } from '../modules/inventory/inventory.model';
import { ReturnRecord } from '../modules/inventory/return.model';
import { Notification } from '../modules/notification/notification.model';

(async () => {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const inst1: any = await User.findOne({ role: 'Installer', status: 'active' });
  const warehouse: any = await User.findOne({ role: 'Warehouse manager', status: 'active' });
  const admin: any = await User.findOne({ role: 'Admin', status: 'active' });
  assert.ok(inst1 && warehouse && admin, 'needs an active installer, warehouse manager and admin');
  const call = async (u: any, method: string, path: string, body?: any) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.generateAccessToken()}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const gtInv: any = await Inventory.create({ product: 'guardtest stock item', itemId: 'GT-0002', size: 'Standard', available: 5, installed: 0, total: 5, owner: 'Instapost LLC', location: 'Warehouse-GT' });
  const stock = async () => ((await Inventory.findById(gtInv._id).lean()) as any).available;
  const ok: string[] = [];
  const step = (name: string) => ok.push(name);
  const patch = (id: string, body: any) => call(warehouse, 'PATCH', `/inventory/returns/${id}`, body);
  const reverse = (id: string, body: any, who = admin) => call(who, 'POST', `/inventory/returns/${id}/reverse`, body);

  try {
    const dmg = await call(inst1, 'POST', '/inventory/returns', { itemName: gtInv.product, inventoryId: String(gtInv._id), quantity: 1, condition: 'damaged', notes: 'guardtest return' });
    const id = dmg.body.data.id;
    const row = (await call(warehouse, 'GET', '/inventory/returns')).body.data.records.find((r: any) => r.id === id);
    assert.equal(row.warehouse, 'Warehouse-GT'); assert.equal(row.barcode, 'GT-0002'); assert.equal(row.owner, 'Instapost LLC'); step('queue rows carry the item barcode, owner and its real warehouse');

    const toRepair = await patch(id, { status: 'In Repair Queue', condition: 'repair', notes: 'send to shop' });
    assert.equal(toRepair.status, 200, JSON.stringify(toRepair.body)); assert.equal(toRepair.body.data.queueType, 'repair'); assert.equal(toRepair.body.data.status, 'Pending Review'); step('Send to Repair works and moves the item to the repair tab');
    assert.equal((await patch(id, { status: 'Restored & Added to Inventory', condition: 'reusable', notes: 'fixed', repairCost: 15 })).status, 200); assert.equal(await stock(), 6); step('a repaired item is restored once (+1 on the linked item)');
    assert.equal((await patch(id, { status: 'Permanently Decommissioned' })).status, 409); step('a decided item cannot be decided again');
    assert.equal((await reverse(id, { reason: 'oops' }, warehouse)).status, 403); step('only an Admin can reverse a decision');
    assert.equal((await reverse(id, {})).status, 400); step('a reason is required to reverse');
    const rev = await reverse(id, { reason: 'restored by mistake' });
    assert.equal(rev.status, 200, JSON.stringify(rev.body)); assert.equal(rev.body.data.status, 'Pending Review'); assert.equal(rev.body.data.queueType, 'repair'); assert.equal(await stock(), 5); step('reversal puts the item back and takes exactly that stock out again');
    assert.equal((await reverse(id, { reason: 'again' })).status, 409); assert.equal(await stock(), 5); step('reversing twice does nothing');
    assert.equal((await patch(id, { status: 'Permanently Decommissioned', condition: 'scrap' })).status, 200); assert.equal(await stock(), 5); step('decommissioning changes no stock');
    assert.equal((await reverse(id, { reason: 'decommissioned by mistake' })).body.data.status, 'Pending Review'); assert.equal(await stock(), 5); step('a decommission can be reversed');
    const after = (await call(admin, 'GET', '/inventory/returns')).body.data.records.find((r: any) => r.id === id);
    assert.equal(after.history.length, 5); step('every decision and reversal is kept in the history');

    const newItem = await call(inst1, 'POST', '/inventory/returns', { itemName: 'guardtest new thing', quantity: 1, condition: 'new', notes: 'guardtest return' });
    const nid = newItem.body.data.id;
    assert.equal((await patch(nid, { status: 'Restored & Added to Inventory', condition: 'reusable' })).status, 400); step('a new item cannot be restored before it is added to inventory');
    const linked = await patch(nid, { status: 'Processed', inventoryId: String(gtInv._id), addedQuantity: 1 });
    assert.equal(linked.status, 200); assert.equal(linked.body.data.inventoryId, String(gtInv._id)); step('a new item is linked to the inventory item created from it');
    assert.equal((await reverse(nid, { reason: 'wrong item' })).status, 200); assert.equal(await stock(), 4); step('reversing a new-item link takes its added stock back out');

    ok.forEach((s) => console.log('PASS  ' + s));
    console.log(`\n${ok.length} return-queue checks passed`);
  } finally {
    await Inventory.deleteMany({ itemId: 'GT-0002' });
    await ReturnRecord.deleteMany({ $or: [{ inspectionNotes: 'guardtest return' }, { itemName: 'guardtest new thing' }] });
    await Notification.deleteMany({ title: { $regex: '^Return Logged: guardtest' } });
    server.close();
    await mongoose.disconnect();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
