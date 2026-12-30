/**
 * Prepaid balance + Invoice Later checks against the database in .env (restores everything it touches):
 *   npx ts-node src/scripts/testPrepaid.ts
 */
import '../modules/tenant/script';
import mongoose from 'mongoose';
import { config } from '../config/env';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { OrderService } from '../modules/order/order.service';
import { ClientInvoice } from '../modules/invoice/invoice.model';
import { Notification } from '../modules/notification/notification.model';
import { ServiceItem } from '../modules/catalog/service.model';
import { PrepaidEntry } from '../modules/payment/prepaid.model';
import { billingAccountId, billingOptions, topUpPrepaid, updateBillingAccount } from '../modules/payment/prepaid.service';

let failed = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failed++;
};
const rejects = async (p: Promise<unknown>, status: number) => {
  try {
    await p;
    return false;
  } catch (e: any) {
    return e?.statusCode === status;
  }
};

(async () => {
  await mongoose.connect(config.mongodbUri);
  const agent: any = await User.findOne({ role: 'Agent', status: 'active' });
  if (!agent) throw new Error('No active Agent in the database.');
  const before = { prepaidEnabled: agent.prepaidEnabled, cents: agent.prepaidBalanceCents, pref: agent.paymentMethodPreference };
  const staff: any = { _id: new mongoose.Types.ObjectId(), name: 'Prepaid Test Staff', role: 'Sign company' };
  const orderIds: string[] = [];
  const place = async (paymentMethod: string, extra: Record<string, unknown> = {}) => {
    const res: any = await OrderService.createOrder(
      { type: 'Other Services', address: '1 Prepaid Test Rd, Dallas, TX', subtotal: 100, paymentMethod, dueDate: 'Standard', ...extra },
      agent
    );
    orderIds.push(res._id);
    return res;
  };

  try {
    await updateBillingAccount(String(agent._id), { prepaidEnabled: false, invoiceLater: false });
    await User.updateOne({ _id: agent._id }, { $set: { prepaidBalanceCents: 0 } });

    check(await rejects(place('prepaid'), 403), 'Prepaid is refused while it is not activated');
    check(await rejects(place('invoice'), 403), 'Invoice Later is refused until the sign company approves it');
    check(await rejects(topUpPrepaid(String(agent._id), 50, '', staff), 400), 'Money cannot be added before prepaid is activated');

    await updateBillingAccount(String(agent._id), { prepaidEnabled: true, invoiceLater: true });
    await topUpPrepaid(String(agent._id), 500, 'test', staff);
    let opts = await billingOptions(await billingAccountId(agent));
    check(opts.prepaidEnabled && opts.prepaidBalance === 500 && opts.invoiceLater, 'Flags and balance are read back for the customer');

    const ok = await place('prepaid');
    const placed: any = await Order.findById(ok._id).lean();
    opts = await billingOptions(String(agent._id));
    check(placed.paymentStatus === 'Paid' && placed.paymentMethod === 'prepaid', 'A prepaid order is stored as Paid / prepaid');
    check(opts.prepaidBalance === Number((500 - placed.totalAmount).toFixed(2)), `Balance went from 500 to ${opts.prepaidBalance} (order total ${placed.totalAmount}, no card fee)`);

    const held = await place('prepaid', { status: 'On Hold' });
    const heldDoc: any = await Order.findById(held._id).lean();
    check(heldDoc.paymentStatus === 'Unpaid' && (await billingOptions(String(agent._id))).prepaidBalance === opts.prepaidBalance, 'A held prepaid order is not charged');

    await updateBillingAccount(String(agent._id), { prepaidEnabled: true });
    await User.updateOne({ _id: agent._id }, { $set: { prepaidBalanceCents: 1000 } });
    check(await rejects(place('prepaid', { subtotal: 5000 }), 402), 'An order bigger than the balance is refused');
    check((await billingOptions(String(agent._id))).prepaidBalance === 10, 'The balance is unchanged after a refused order');

    const inv = await place('invoice');
    check(!!inv._id, 'Invoice Later works once approved');

    const svc: any = await ServiceItem.findOne({ type: 'service', 'options.orderType': 'other_services', price: { $gt: 0 } }).lean();
    if (svc) {
      const other = await place('invoice', { type: 'Other Services', subtotal: 1, specifications: { services: [{ id: String(svc._id), price: 1 }] } });
      const doc: any = await Order.findById(other._id).lean();
      check(doc.subtotal === svc.price && doc.specifications.services[0].price === svc.price, `Other Services price comes from the add-on catalog (${svc.name}: ${svc.price}, client sent 1)`);
    }
  } finally {
    const nums = (await Order.find({ _id: { $in: orderIds } }).lean()).map((o: any) => o.orderNumber);
    await Order.deleteMany({ _id: { $in: orderIds } });
    await ClientInvoice.deleteMany({ orderId: { $in: nums } }).catch(() => undefined);
    await Notification.deleteMany({ referenceId: { $in: nums } }).catch(() => undefined);
    await PrepaidEntry.deleteMany({ userId: String(agent._id) });
    await User.updateOne(
      { _id: agent._id },
      { $set: { prepaidEnabled: !!before.prepaidEnabled, prepaidBalanceCents: before.cents || 0, paymentMethodPreference: before.pref || '' } }
    );
    await mongoose.disconnect();
  }
  console.log(failed ? `${failed} check(s) failed` : 'All prepaid checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
