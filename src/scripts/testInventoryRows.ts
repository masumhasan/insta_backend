// Run: npx ts-node src/scripts/testInventoryRows.ts
// Read-only: the inventory screens load only ROW_FIELDS, so a row built from them must equal the row built from the whole item.
import '../modules/tenant/script';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { Inventory } from '../modules/inventory/inventory.model';
import { ownerNameLookup } from '../modules/inventory/inventory.ownerName';
import { ROW_FIELDS, toRow } from '../modules/inventory/inventory.paging';
import { reservedByItem } from '../modules/inventory/inventory.reserve';

async function main() {
  await connectDatabase();
  const [full, slim, held]: any[] = await Promise.all([
    Inventory.find().sort({ _id: 1 }).lean(),
    Inventory.find().sort({ _id: 1 }).select(ROW_FIELDS).lean(),
    reservedByItem(),
  ]);
  const ownerOf = await ownerNameLookup(full);
  assert.equal(slim.length, full.length);
  full.forEach((doc: any, i: number) => assert.deepEqual(toRow(slim[i], ownerOf, held), toRow(doc, ownerOf, held), `item ${doc._id}`));
  const kb = (docs: any[]) => Math.round(JSON.stringify(docs).length / 1024);
  console.log(`row checks passed: ${full.length} items, ${kb(slim)} KB read instead of ${kb(full)} KB`);
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e.message);
  await mongoose.disconnect();
  process.exit(1);
});
