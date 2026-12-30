// One-off: npx ts-node src/scripts/backfillCompletedAt.ts
// Stamps completedAt (= last update) on orders that reached Installed / Removed / Completed before completedAt existed,
// so the Completed Date column and the completed-date sort agree. Safe to run twice.
import '../modules/tenant/script';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { Order } from '../modules/order/order.model';
import { completedAtOf } from '../modules/order/order.dates';

(async () => {
  await connectDatabase();
  let fixed = 0;
  for (const o of await Order.find({ completedAt: { $exists: false }, status: { $in: ['Installed', 'Removed', 'Completed'] } }).lean()) {
    const at = completedAtOf(o);
    if (!at) continue;
    await Order.updateOne({ _id: o._id }, { $set: { completedAt: at } });
    fixed++;
  }
  console.log(`[Backfill] completedAt set on ${fixed} order(s).`);
  await disconnectDatabase();
})();
