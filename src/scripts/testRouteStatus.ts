// Run: npx ts-node src/scripts/testRouteStatus.ts
// Who may set which route status, and what is saved. Uses one throwaway order and removes it (and its notifications).
import '../modules/tenant/script';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { Order } from '../modules/order/order.model';
import { Notification } from '../modules/notification/notification.model';
import { changeRouteStatus } from '../modules/order/order.routeStatus';
import { routeStatusOf } from '../modules/order/route.status';

const NUMBER = '#guardtest-route';
const fails = (p: Promise<unknown>, status: number) => assert.rejects(p, (e: any) => e.statusCode === status);

(async () => {
  await connectDatabase();
  const tech = { role: 'Installer', name: 'Test Tech', email: 'guardtest-tech@example.com', _id: 'guardtest' };
  const staff = { role: 'Sign company', name: 'Test SC' };
  try {
    await Order.create({ orderNumber: NUMBER, type: 'Installation', address: '1 Test Rd', agent: 'guardtest', status: 'Scheduled', installerEmail: tech.email, dueDate: '2027-01-05' });
    const read = async () => (await Order.findOne({ orderNumber: NUMBER }).lean()) as any;

    await fails(changeRouteStatus(NUMBER, { status: 'Arrived' }, { ...tech, email: 'someone@else.com', _id: 'x' }), 404);
    await fails(changeRouteStatus(NUMBER, { status: 'Canceled' }, tech), 400);
    await fails(changeRouteStatus(NUMBER, { status: 'Completed' }, staff), 400);
    await fails(changeRouteStatus(NUMBER, { status: 'Unable to Complete Service' }, tech), 400);
    await changeRouteStatus(NUMBER, { status: 'En Route' }, tech);
    await changeRouteStatus(NUMBER, { status: 'Unable to Complete Service', note: 'Gate locked' }, tech);
    await changeRouteStatus(NUMBER, { status: 'Rescheduled' }, staff);
    await fails(changeRouteStatus(NUMBER, { status: 'Arrived' }, tech), 409);
    const saved = await read();
    assert.equal(routeStatusOf(saved), 'Rescheduled');
    assert.equal(saved.status, 'Scheduled', 'the order status is not touched');
    assert.deepEqual(saved.routeActivity.map((a: any) => a.to), ['En Route', 'Unable to Complete Service', 'Rescheduled']);
    assert.equal(await Notification.countDocuments({ referenceId: NUMBER }), 2, 'staff told about Unable, technician told about Rescheduled');
    console.log('route status ok');
  } finally {
    await Order.deleteMany({ orderNumber: NUMBER });
    await Notification.deleteMany({ referenceId: NUMBER });
    await mongoose.disconnect();
  }
})().catch((e) => {
  console.error('FAILED:', e.message || e);
  process.exit(1);
});
