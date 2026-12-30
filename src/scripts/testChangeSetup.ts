import '../modules/tenant/script';
import assert from 'node:assert/strict';
import { applyChanges } from '../modules/order/order.checklist';

// Offline check: a removal expects the setup as it stands after completed change orders. Run: npx ts-node src/scripts/testChangeSetup.ts
const A = 'a'.repeat(24);
const install = [
  { id: `post1-${A}`, product: 'Hanging Post', owner: 'Sarah', imageUrl: 'p.png' },
  { id: `post1-main-${'b'.repeat(24)}`, product: 'Standard Panel 24x30 (Main Panel)', owner: 'Sarah', imageUrl: 'm.png' },
  { id: `post1-top1-${'c'.repeat(24)}`, product: 'SOLD Rider (Top Rider 1)', owner: 'Sarah', imageUrl: 'r.png' },
  { id: `lockbox-${'d'.repeat(24)}`, product: 'Old Lockbox', owner: 'Sarah', imageUrl: 'l.png' },
];
const swapMain = { specifications: { changePieces: [{ post: 1, slot: 'main', to: { id: 'e'.repeat(24), name: 'Luxury Panel', image: 'n.png', owner: 'Sarah' } }] } };
const swapRiderAndBox = { specifications: { changePieces: [{ post: 1, slot: 'top1', to: { id: 'f'.repeat(24), name: 'Open House Rider' } }], newLockbox: { id: '9'.repeat(24), name: 'New Lockbox' } } };

assert.deepEqual(applyChanges(install, []).map((r) => r.product), install.map((r) => r.product)); // no change order: the original install
const one = applyChanges(install, [swapMain]);
assert.equal(one[1].product, 'Luxury Panel (Main Panel)');
assert.equal(one[1].imageUrl, 'n.png');
assert.equal(one[2].product, 'SOLD Rider (Top Rider 1)'); // untouched pieces stay
const two = applyChanges(install, [swapMain, swapRiderAndBox]);
assert.equal(two[1].product, 'Luxury Panel (Main Panel)'); // older change still applies
assert.equal(two[2].product, 'Open House Rider (Top Rider 1)');
assert.equal(two[3].product, 'New Lockbox'); // the new lockbox replaces the old one
assert.equal(two.length, install.length);
assert.equal(install[1].product, 'Standard Panel 24x30 (Main Panel)'); // input is not changed
const noBox = applyChanges(install.slice(0, 3), [swapRiderAndBox]);
assert.equal(noBox[noBox.length - 1].product, 'New Lockbox'); // an install without a lockbox gets one
assert.equal(applyChanges(install, [{ specifications: { changePieces: [{ post: 1, slot: 'main' }] } }])[1].product, install[1].product); // a piece with no chosen replacement stays as installed
console.log('change setup ok');

// Database part (uses .env; creates an install, a completed and a pending change, and a removal, then deletes them).
import mongoose from 'mongoose';
import { config } from '../config/env';
import { Order } from '../modules/order/order.model';
import { withChecklists } from '../modules/order/order.checklist';

(async () => {
  await mongoose.connect(config.mongodbUri);
  const t = Date.now();
  const mk = (extra: any) => Order.create({ address: '1 Change Test Rd, Dallas, TX', agent: 'Change Test', orderDate: '2026-12-14', dueDate: '2026-12-15', price: '$1.00', ...extra } as any) as any;
  const made: any[] = [];
  try {
    const inst = await mk({ orderNumber: `CHG-I-${t}`, type: 'Installation', status: 'Installed', pullList: install.map((r) => ({ ...r, quantity: 1 })) });
    made.push(inst);
    made.push(await mk({ orderNumber: `CHG-C1-${t}`, type: 'Sign Change', status: 'Completed', specifications: { existingOrderId: String(inst._id), ...swapMain.specifications } }));
    // A change that is still pending must not change what the removal expects.
    made.push(await mk({ orderNumber: `CHG-C2-${t}`, type: 'Sign Change', status: 'Scheduled', specifications: { existingOrderId: String(inst._id), ...swapRiderAndBox.specifications } }));
    const [removal]: any[] = await withChecklists([{ type: 'Removal', specifications: { existingOrderId: String(inst._id) }, pullList: [] }]);
    const names = removal.pullList.map((r: any) => String(r.product));
    assert.ok(names.some((n: string) => n.startsWith('Luxury Panel')), 'completed change shows');
    assert.ok(!names.some((n: string) => n.startsWith('Standard Panel')), 'old panel is gone');
    assert.ok(names.some((n: string) => n.startsWith('SOLD Rider')), 'pending change is not applied');
    assert.ok(names.some((n: string) => n.startsWith('Old Lockbox')), 'pending lockbox change is not applied');
    console.log('removal checklist uses the latest completed change ok');
  } finally {
    await Order.deleteMany({ _id: { $in: made.map((o) => o._id) } });
    await mongoose.disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
