// Run: npx ts-node src/scripts/testPrintJob.ts  (offline)
// The print checklist, the client's status wording, and that nothing unfinished can be marked Ready or sent to a technician.
import assert from 'node:assert/strict';
import { printItemsOf, printLeft, printStatusLabel } from '../modules/order/order.printJob';
import { assertStaffStatusChange, assertDispatchAllowed } from '../modules/order/order.workflow';

const order: any = { type: 'Sign Printing', status: 'Pending', specifications: { quantity: '3', signType: 'Rider', size: '6x24', material: 'Aluminum' } };
assert.deepEqual([printItemsOf(order)[0].quantity, printLeft(order)], [3, 1]);
assert.equal(printStatusLabel(order), 'Order Received');

const fails = (fn: () => void, status: number) => assert.throws(fn, (e: any) => e.statusCode === status);
fails(() => assertStaffStatusChange(order, { status: 'Ready' }), 409);
fails(() => assertDispatchAllowed(order), 409);
assert.equal(assertStaffStatusChange(order, { status: 'In Production' }), '');
assert.equal(assertStaffStatusChange(order, { status: 'Quality Check' }), '');

order.printProgress = { print: { printed: 3, checked: false } };
assert.equal(printLeft(order), 1, 'printed but not inspected is not done');
order.printProgress = { print: { printed: 3, checked: true } };
assert.equal(printLeft(order), 0);
assertStaffStatusChange(order, { status: 'Ready for Pickup / Delivery' });
assertDispatchAllowed(order);

const install: any = { type: 'Installation', status: 'Pending Up', designApproval: { required: true, status: 'approved' }, specifications: { customItems: [{ name: 'Custom rider: SOLD', size: '6x24' }] } };
assert.equal(printStatusLabel(install), 'Waiting on Print Job');
assert.equal(printItemsOf(install).length, 1);
fails(() => assertDispatchAllowed(install), 409);
assert.equal(printStatusLabel({ ...install, designApproval: { ...install.designApproval, productionCompletedAt: new Date() } }), undefined);
console.log('print job rules ok');
