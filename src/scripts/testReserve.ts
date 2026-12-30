/**
 * Stock held by open orders (inventory.reserve.ts), against the database in .env. It creates one throwaway directional item and a few
 * orders for it, then removes them again. No payment, no email:
 *   npx ts-node src/scripts/testReserve.ts
 */
import '../modules/tenant/script';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { OrderService } from '../modules/order/order.service';
import { Inventory } from '../modules/inventory/inventory.model';
import { InventoryService } from '../modules/inventory/inventory.service';
import { stockLinesOf } from '../modules/inventory/inventory.reserve';
import { isSerialised, stockLevelOf } from '../modules/inventory/inventory.stock';
import { ClientInvoice } from '../modules/invoice/invoice.model';
import { Notification } from '../modules/notification/notification.model';

let failed = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failed++;
};
const ADDRESS = 'guardtest reserve 1 Test St';

(async () => {
  const onHand = '507f1f77bcf86cd799439011';
  check(stockLinesOf({ type: 'For Sale Directionals', specifications: { signs: { directional: { id: onHand, quantity: 5 } } } }).get(onHand) === 5, 'A directional order needs its quantity');
  check(stockLinesOf({ type: 'Removal', specifications: { signs: { directional: { id: onHand, quantity: 5 } }, postSetups: [{ postId: onHand }] } }).size === 0, 'A removal holds nothing');
  const mixed = stockLinesOf({ type: 'Installation', specifications: { postSetups: [{ postId: onHand, slots: { main: { id: onHand }, top1: { id: 'custom', custom: true } } }], lockbox: { id: onHand } } });
  check(mixed.get(onHand) === 3 && mixed.size === 1, 'An install counts post, panel and lockbox once each and skips custom pieces');

  check(stockLevelOf(1, isSerialised({ itemType: 'Lockbox' })) === 'In Stock' && stockLevelOf(0, true) === 'Out of Stock' && stockLevelOf(1) === 'Critically Low', 'Lockboxes are only In Stock / Out of Stock; other items keep the low-stock levels');
  await connectDatabase();
  const admin: any = await User.findOne({ role: 'Admin', status: 'active' });
  const agent: any = await User.findOne({ role: 'Agent', status: 'active' });
  if (!admin || !agent) throw new Error('needs an active Admin and an active Agent');
  const item: any = await Inventory.create({ product: 'guardtest directional', itemId: 'GT-0003', itemType: 'Directional', size: 'Standard', available: 10, installed: 0, total: 10, owner: 'Instapost LLC', location: 'Warehouse-GT' });
  const id = String(item._id);
  const row = async () => ((await InventoryService.getInventory({ search: 'GT-0003' }, admin)) as any[])[0];
  const place = (qty: number) =>
    OrderService.createOrder({ type: 'For Sale Directionals', address: ADDRESS, agentId: String(agent._id), agentName: agent.name, totalAmount: 10, dueDate: 'ASAP', paymentStatus: 'Unpaid', specifications: { lat: 1, lng: 1, signs: { directional: { id, name: item.product, quantity: qty } } } }, admin);
  const refused = async (qty: number) => {
    try {
      await place(qty);
      return 0;
    } catch (e: any) {
      return e?.statusCode || -1;
    }
  };

  try {
    const a = await place(5);
    let r = await row();
    check(r.available === 10 && r.reserved === 5 && r.availableToOrder === 5, 'After an order for 5 of 10, 5 are reserved and 5 are left to order (on hand stays 10)');
    const hist = async () => (((await Inventory.findById(id).lean()) as any).history || []) as any[];
    let h = await hist();
    check(h[0]?.status === 'Reserved' && h[0].address === ADDRESS && String(h[0].notes).includes(`#${a.id}`), 'Placing an order writes Reserved to the item history with the order number and property address');
    check((await refused(6)) === 409, 'The next order for 6 is refused');
    const b = await place(5);
    r = await row();
    check(r.reserved === 10 && r.availableToOrder === 0 && r.stockLevel === 'Out of Stock' && r.displayStatus === 'Out of Stock', 'A second order for the last 5 is accepted and nothing is left (and the item reads Out of Stock, not In Stock)');
    check((await refused(1)) === 409, 'Any further order is refused');

    await OrderService.updateOrder(a.id, { status: 'Cancelled' }, admin);
    r = await row();
    check(r.reserved === 5 && r.availableToOrder === 5, 'Cancelling an order gives its stock back');
    h = await hist();
    check(h[0]?.status === 'Released' && h[0].address === ADDRESS, 'Cancelling writes Released to the item history');
    await Order.updateOne({ _id: b._id }, { $set: { status: 'Installed' } }); // staff cannot set Installed through the API; the technician does
    r = await row();
    check(r.reserved === 0 && r.availableToOrder === 10, 'An installed order no longer holds stock (the warehouse counts it out by hand)');

    const c = await place(4);
    r = await row();
    check(r.reserved === 4, 'A new order holds again');
    await Order.deleteOne({ _id: c._id });
    r = await row();
    check(r.reserved === 0 && r.availableToOrder === 10, 'Deleting an order gives its stock back');
    check(((await Inventory.findById(id).lean()) as any).available === 10, 'The stock row itself was never changed');
  } finally {
    const orders = await Order.find({ address: ADDRESS }).select('orderNumber').lean();
    const numbers = orders.map((o: any) => o.orderNumber);
    await Order.deleteMany({ address: ADDRESS });
    await ClientInvoice.deleteMany({ orderId: { $in: numbers } });
    await Notification.deleteMany({ referenceId: { $in: numbers } });
    await Inventory.deleteMany({ itemId: 'GT-0003' });
    await mongoose.disconnect();
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll reserve checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
