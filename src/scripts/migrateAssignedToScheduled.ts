// One-off: renames the old "Assigned ..." order statuses to "Scheduled ..." (the status flow is now Pending -> Scheduled).
//   Dry run (default, writes nothing):  npx ts-node src/scripts/migrateAssignedToScheduled.ts
//   Apply:                              npx ts-node src/scripts/migrateAssignedToScheduled.ts --apply
// The API already reads "Assigned ..." as "Scheduled ..." and the field workflow accepts both, so this is optional
// tidying of the stored data. Safe to run twice.
import '../modules/tenant/script';
import mongoose from 'mongoose';
import { config } from '../config/env';
import { Order } from '../modules/order/order.model';

const RENAMES: Record<string, string> = { 'Assigned Up': 'Scheduled Up', 'Assigned Down': 'Scheduled Down', Assigned: 'Scheduled' };

(async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(config.mongodbUri);
  for (const [from, to] of Object.entries(RENAMES)) {
    const count = await Order.countDocuments({ status: from });
    // updateMany skips the save hook on purpose: only the status text changes, no events or dates are stamped.
    if (apply && count) await Order.updateMany({ status: from }, { $set: { status: to } });
    console.log(`${apply ? 'renamed' : 'would rename'} ${count} order(s): "${from}" -> "${to}"`);
  }
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
