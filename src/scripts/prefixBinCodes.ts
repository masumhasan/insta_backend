// Puts the warehouse prefix on BIN codes made before it existed (A-01-01 -> MAD-A-01-01). Label barcodes do not change.
// Dry run: npx ts-node src/scripts/prefixBinCodes.ts      Write: add --apply      Take the prefix off again: --undo --apply
import '../modules/tenant/script';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { Bin } from '../modules/inventory/bin.model';
import { Inventory } from '../modules/inventory/inventory.model';
import { Warehouse } from '../modules/catalog/warehouse.model';
import { warehouseCode } from '../modules/inventory/bin.service';

(async () => {
  await connectDatabase();
  const apply = process.argv.includes('--apply');
  const undo = process.argv.includes('--undo');
  let changed = 0;
  let items = 0;
  // Only warehouses that still exist: BINs left behind under an old warehouse name are not touched.
  const names = (await Warehouse.find().select('name').lean()).map((w: any) => w.name);
  for (const bin of await Bin.find({ warehouse: { $in: names } })) {
    const prefix = `${warehouseCode(bin.warehouse)}-`;
    if (bin.code.startsWith(prefix) !== undo) continue;
    const old = bin.code;
    const code = undo ? old.slice(prefix.length) : prefix + old;
    changed++;
    if (changed <= 5) console.log(`${bin.warehouse}: ${old} -> ${code}`);
    if (!apply) continue;
    bin.code = code;
    await bin.save();
    const held = await Inventory.updateMany({ homeBinId: String(bin._id) }, { $set: { homeBinCode: code, shelveNo: code } });
    items += held.modifiedCount;
  }
  console.log(apply ? `Renamed ${changed} BINs, updated ${items} items.` : `Dry run: ${changed} BINs would be renamed. Add --apply to write.`);
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
