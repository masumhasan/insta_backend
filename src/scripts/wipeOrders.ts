/**
 * Deletes every order and the records that hang off them, and puts installed stock back on the shelf.
 * Keeps users, inventory items, catalog, settings, warehouses, bins, packages and coupons.
 *
 *   npx ts-node src/scripts/wipeOrders.ts             dry run: counts only
 *   npx ts-node src/scripts/wipeOrders.ts --confirm   backs up to ../backups/, then deletes (not reversible without the backup)
 */
import '../modules/tenant/script';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';

// Order numbers restart at #8001 afterwards, so anything keyed by order number must go or it would attach to a new order.
const DELETE: Record<string, object> = {
  orders: {},
  clientinvoices: {},
  technicianinvoices: {},
  returnrecords: {},
  mediatasks: {},
  mediadeliveries: {},
  notifications: { referenceId: /^#\d+/ },
  prepaidentries: { orderNumber: { $gt: '' } },
};
const STOCK = { $or: [{ installed: { $gt: 0 } }, { 'units.status': 'Installed' }] };

(async () => {
  const confirm = process.argv.includes('--confirm');
  await connectDatabase();
  const db = mongoose.connection.db!;

  for (const [name, filter] of Object.entries(DELETE)) {
    console.log(`${name}: ${await db.collection(name).countDocuments(filter)} of ${await db.collection(name).countDocuments()} to delete`);
  }
  console.log(`inventories: ${await db.collection('inventories').countDocuments(STOCK)} items to move from installed back to available`);
  if (!confirm) {
    console.log('Dry run. Nothing changed. Add --confirm to back up and delete.');
    return mongoose.disconnect();
  }

  const dir = path.resolve(__dirname, '../../../backups', `wipe-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of [...Object.keys(DELETE), 'inventories', 'users']) {
    const docs = await db.collection(name).find().toArray();
    fs.writeFileSync(path.join(dir, `${name}.json`), mongoose.mongo.BSON.EJSON.stringify(docs, { relaxed: false }));
  }
  console.log(`Backup written to ${dir}`);

  for (const [name, filter] of Object.entries(DELETE)) {
    console.log(`${name}: deleted ${(await db.collection(name).deleteMany(filter)).deletedCount}`);
  }
  for (const item of await db.collection('inventories').find(STOCK).toArray()) {
    const units = (item.units || []).map((u: any) => (u.status === 'Installed' ? { ...u, status: 'Available' } : u));
    await db.collection('inventories').updateOne(
      { _id: item._id },
      { $set: { available: (item.available || 0) + (item.installed || 0), installed: 0, ...(item.units ? { units } : {}), ...(item.status === 'Installed' ? { status: 'In Stock' } : {}) } }
    );
  }
  console.log('Installed stock returned to available.');
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
