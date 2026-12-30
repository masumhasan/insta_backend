/**
 * Cancellation refund maths (offline), the Admin removal of prepaid balance records and a prepaid order cancelled with a
 * fee (database in .env; deletes only what it creates and restores the customer's balance). No card is charged or refunded:
 *   npx ts-node src/scripts/testCancelRefund.ts
 */
import '../modules/tenant/script';
import mongoose from 'mongoose';
import { config } from '../config/env';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { OrderService } from '../modules/order/order.service';
import { ClientInvoice } from '../modules/invoice/invoice.model';
import { Notification } from '../modules/notification/notification.model';
import { PrepaidEntry } from '../modules/payment/prepaid.model';
import { cancelRefundCents, resolveCancelFee } from '../modules/order/order.cancel';
import { billingOptions, deductPrepaid, recordOrderDeduction, removePrepaidEntry, topUpPrepaid, updateBillingAccount } from '../modules/payment/prepaid.service';

let failed = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failed++;
};
const status = async (p: Promise<unknown>) => {
  try {
    await p;
    return 0;
  } catch (e: any) {
    return e?.statusCode || -1;
  }
};

(async () => {
  const r = cancelRefundCents(10000, 25);
  check(r.refundCents === 7500 && r.feeCents === 2500, 'Refund is what was paid minus the fee');
  check(cancelRefundCents(10000, undefined).refundCents === 10000 && cancelRefundCents(10000, '').feeCents === 0, 'No fee means a full refund');
  check(cancelRefundCents(10000, 100).refundCents === 0, 'A fee equal to the payment leaves no refund');
  check((await status(Promise.resolve().then(() => cancelRefundCents(10000, 100.01)))) === 400, 'A fee above the payment is refused');
  check((await status(Promise.resolve().then(() => cancelRefundCents(10000, -1)))) === 400, 'A negative fee is refused');

  check(resolveCancelFee({ type: 'none', value: 50 }, 20000).feeDollars === 0, 'Waived fee is zero whatever the value');
  check(resolveCancelFee({ type: 'percent', value: 15 }, 20000).feeDollars === 30, 'A percentage is taken from the order total');
  check(resolveCancelFee({ type: 'fixed', value: 12.5 }, 20000).feeDollars === 12.5, 'A fixed fee is the typed dollar amount');
  check(resolveCancelFee(10, 20000).type === 'fixed' && resolveCancelFee('', 20000).type === 'none', 'A bare number is fixed and blank is waived');
  check((await status(Promise.resolve().then(() => resolveCancelFee({ type: 'percent', value: 101 }, 100)))) === 400, 'A percentage above 100 is refused');
  check((await status(Promise.resolve().then(() => resolveCancelFee({ type: 'fixed' }, 100)))) === 400, 'A fixed fee needs an amount');

  await mongoose.connect(config.mongodbUri);
  const agent: any = await User.findOne({ role: 'Agent', status: 'active' });
  if (!agent) throw new Error('No active Agent in the database.');
  const id = String(agent._id);
  const before = { prepaidEnabled: agent.prepaidEnabled, cents: agent.prepaidBalanceCents };
  const staff: any = { _id: new mongoose.Types.ObjectId(), name: 'Cancel Test Staff', role: 'Sign company' };
  const startedAt = new Date();
  const orderIds: string[] = [];
  const balance = async () => (await billingOptions(id)).prepaidBalance;

  try {
    await updateBillingAccount(id, { prepaidEnabled: true });
    await User.updateOne({ _id: agent._id }, { $set: { prepaidBalanceCents: 0 } });

    // --- Admin removes prepaid records entered by mistake ---
    await topUpPrepaid(id, 100, 'test one', staff);
    await topUpPrepaid(id, 50, 'test two', staff);
    const [two, one]: any[] = await PrepaidEntry.find({ userId: id, createdAt: { $gte: startedAt } }).sort({ createdAt: -1 }).lean();
    const removed: any = await removePrepaidEntry(id, String(one._id));
    check((await balance()) === 50 && !removed.history.some((h: any) => h.id === String(one._id)), 'Removing a top-up takes it out of the balance');
    check(removed.history[0].balanceAfter === 50, 'The later lines show the corrected running balance');
    check((await status(removePrepaidEntry(id, String(one._id)))) === 404, 'Removing the same record twice is refused (404)');
    await deductPrepaid(id, 40);
    check((await status(removePrepaidEntry(id, String(two._id)))) === 409 && (await balance()) === 10, 'A top-up that was already spent cannot be removed (409), balance unchanged');
    await recordOrderDeduction(id, 1, 900, 'TEST-0', 'test');
    const orderLine: any = await PrepaidEntry.findOne({ userId: id, type: 'order', orderNumber: 'TEST-0' }).lean();
    check((await status(removePrepaidEntry(id, String(orderLine._id)))) === 409, 'An order line cannot be removed (409)');

    // --- A prepaid order cancelled with a fee goes back on the balance minus the fee ---
    await User.updateOne({ _id: agent._id }, { $set: { prepaidBalanceCents: 100000 } });
    const placed: any = await OrderService.createOrder({ type: 'Other Services', address: '1 Cancel Test Rd, Dallas, TX', subtotal: 100, paymentMethod: 'prepaid', dueDate: 'Standard' }, agent);
    orderIds.push(placed._id);
    const paid: any = await Order.findById(placed._id).lean();
    const afterOrder = await balance();
    check(paid.paymentStatus === 'Paid' && afterOrder === Number((1000 - paid.totalAmount).toFixed(2)), 'The prepaid order was paid from the balance');
    check((await status(OrderService.updateOrder(placed._id, { status: 'Cancelled', cancellationFee: paid.totalAmount + 1 }, staff))) === 400, 'A fee above the amount paid refuses the cancel');
    check((await Order.findById(placed._id).lean<any>())?.status !== 'Cancelled', 'Nothing was cancelled after the refused fee');
    const res: any = await OrderService.updateOrder(placed._id, { status: 'Cancelled', cancellationFee: 10 }, staff);
    const expected = Number((paid.totalAmount - 10).toFixed(2));
    check(res.cancellation?.via === 'prepaid' && res.cancellation.refunded === expected && res.cancellation.fee === 10, `Cancel result: refunded ${expected}, fee 10`);
    check((await balance()) === Number((afterOrder + expected).toFixed(2)), 'The refund (minus the fee) is back on the prepaid balance');
    const cancelled: any = await Order.findById(placed._id).lean();
    check(cancelled.status === 'Cancelled' && cancelled.paymentStatus === 'Partially Refunded' && cancelled.refunds?.length === 1, 'Order is Cancelled / Partially Refunded with one refund line');
    await OrderService.updateOrder(placed._id, { status: 'Cancelled', cancellationFee: 0 }, staff);
    check((await balance()) === Number((afterOrder + expected).toFixed(2)), 'Cancelling again does not refund twice');
  } finally {
    const nums = (await Order.find({ _id: { $in: orderIds } }).lean()).map((o: any) => o.orderNumber);
    await Order.deleteMany({ _id: { $in: orderIds } });
    await ClientInvoice.deleteMany({ orderId: { $in: nums } }).catch(() => undefined);
    await Notification.deleteMany({ referenceId: { $in: nums } }).catch(() => undefined);
    await PrepaidEntry.deleteMany({ userId: id, createdAt: { $gte: startedAt } });
    await User.updateOne({ _id: agent._id }, { $set: { prepaidEnabled: !!before.prepaidEnabled, prepaidBalanceCents: before.cents || 0 } });
    await mongoose.disconnect();
  }
  console.log(failed ? `${failed} check(s) failed` : 'All cancel/refund checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
