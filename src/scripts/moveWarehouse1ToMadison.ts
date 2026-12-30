/**
 * Moves every inventory item stored at "Warehouse-1" (also "Warehouse-1 (Bin 4)") into the saved Madison
 * warehouse and makes Madison the default warehouse. Safe to run again: items already moved no longer match.
 *
 *   npx ts-node src/scripts/moveWarehouse1ToMadison.ts          (do it)
 *   npx ts-node src/scripts/moveWarehouse1ToMadison.ts --dry    (only show what would change)
 */
import '../modules/tenant/script';
import mongoose from 'mongoose';
import { config } from '../config/env';
import { Inventory } from '../modules/inventory/inventory.model';
import { Warehouse } from '../modules/catalog/warehouse.model';

const LEGACY = /^\s*warehouse-?\s*1\b/i;

async function run() {
  const dry = process.argv.includes('--dry');
  await mongoose.connect(config.mongodbUri);

  const madison = await Warehouse.findOne({ name: /madison/i }).sort({ createdAt: 1 });
  if (!madison) throw new Error('No saved warehouse named Madison. Add it in Settings > Warehouses first.');

  const items = await Inventory.find({ location: LEGACY }).select('location').lean();
  console.log(`[Warehouse] ${items.length} item(s) at Warehouse-1 -> ${madison.name}${dry ? ' (dry run)' : ''}`);

  if (!dry) {
    if (items.length) {
      await Inventory.bulkWrite(
        items.map((it: any) => ({
          updateOne: {
            filter: { _id: it._id },
            // Keep any bin / aisle detail: "Warehouse-1 (Bin 4)" -> "Madison (Bin 4)".
            update: { $set: { location: String(it.location).replace(LEGACY, madison.name) } },
          },
        }))
      );
    }
    await Warehouse.updateMany({ _id: { $ne: madison._id }, isDefault: true }, { $set: { isDefault: false } });
    await Warehouse.updateOne({ _id: madison._id }, { $set: { isDefault: true } });
    console.log(`[Warehouse] ${madison.name} is now the default warehouse.`);
  }
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
