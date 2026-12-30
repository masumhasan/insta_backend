import '../modules/tenant/script';
import assert from 'node:assert/strict';
import { missingLines } from '../modules/order/order.replacementFee';

// Offline check of the missing-items sums (same rules as the portals' removal summary). Run: npx ts-node src/scripts/testReplacementFee.ts
const list = [
  { product: 'Hanging Post 6ft', condition: 'reusable', cost: 40, hardware: [{ name: 'Top Cap', qty: 1, missing: true, cost: 4 }, { name: 'End Caps', qty: 2, missing: false, cost: 6 }, { name: 'Metal Stake', qty: 1, missing: true, cost: 7.5 }] },
  { product: 'Lockbox', condition: 'missing', cost: 25 },
  { product: 'Rider', condition: 'missing' },
  { product: 'Panel', condition: 'damaged', cost: 30 },
];
const lines = missingLines(list);
assert.equal(lines.length, 4);
assert.equal(lines.reduce((s, l) => s + l.fee, 0), 36.5); // 4 + 7.5 + 25 + 0 (no cost set); reusable / damaged lines are not charged
assert.deepEqual(missingLines(undefined), []);
console.log('replacement fee sums ok');

// Database part (uses .env; creates one Removal order and its invoice, then deletes them): charge once, waive needs a reason, no double decision.
import mongoose from 'mongoose';
import { config } from '../config/env';
import { Order } from '../modules/order/order.model';
import { ClientInvoice } from '../modules/invoice/invoice.model';
import { decideReplacementFee } from '../modules/order/order.replacementFee';

const call = (id: string, body: any) =>
  new Promise<{ code: number; data?: any }>((resolve) => {
    const res: any = { status: (c: number) => ({ json: (j: any) => resolve({ code: c, data: j.data }) }) };
    decideReplacementFee({ params: { id }, body, user: { _id: new mongoose.Types.ObjectId(), name: 'Fee Test Staff' } } as any, res, (e: any) => resolve({ code: e?.statusCode || 500 }));
  });

(async () => {
  await mongoose.connect(config.mongodbUri);
  const mk = (n: string) => Order.create({ orderNumber: `FEE-TEST-${n}-${Date.now()}`, type: 'Removal', address: '1 Fee Test Rd, Dallas, TX', agent: 'Fee Test', orderDate: '2026-12-14', dueDate: '2026-12-15', price: '$50.00', totalAmount: 50, paymentStatus: 'Paid', status: 'Removed', pullList: [{ id: 'a', product: 'Lockbox', condition: 'missing', cost: 25, quantity: 1 }, { id: 'b', product: 'Post', kind: 'post', condition: 'reusable', hardware: [{ name: 'Top Cap', qty: 1, missing: true, cost: 4 }] }] } as any);
  const a: any = await mk('A');
  const b: any = await mk('B');
  try {
    assert.equal((await call(String(a._id), { decision: 'waive' })).code, 400); // reason needed
    assert.equal((await call(String(a._id), { decision: 'charge', amount: 30 })).code, 400); // more than the $29 owed
    assert.equal((await call(String(a._id), { decision: 'charge', amount: 20 })).code, 200);
    assert.equal((await call(String(a._id), { decision: 'charge' })).code, 409); // already decided
    const after: any = await Order.findById(a._id).lean();
    assert.equal(after.totalAmount, 70);
    assert.equal(after.paymentStatus, 'Unpaid'); // the $50 already paid stays settled; only the fee is due
    assert.equal(after.amountSettled, 50);
    assert.equal(after.replacementFee.status, 'Charged');
    assert.equal((after.extraCharges || []).length, 1);
    assert.equal((await call(String(b._id), { decision: 'waive', reason: 'Our installer lost it' })).code, 200);
    const waived: any = await Order.findById(b._id).lean();
    assert.equal(waived.totalAmount, 50); // waiving bills nothing
    assert.equal(waived.replacementFee.status, 'Waived');
    console.log('replacement fee charge / waive ok');
  } finally {
    await ClientInvoice.deleteMany({ orderId: { $in: [a.orderNumber, b.orderNumber] } });
    await Order.deleteMany({ _id: { $in: [a._id, b._id] } });
    await mongoose.disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
