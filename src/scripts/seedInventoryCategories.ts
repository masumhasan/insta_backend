// Run: npx ts-node src/scripts/seedInventoryCategories.ts
// Idempotent. Pure label changes, nothing is deleted:
//  1. Inventory items saved as "Sign post" become "Sign Post", and "Hardware / Stakes" becomes "Hardware".
//  2. Items & Pricing > Categories gets the standard item types (Sign Post, Main Panel, Rider, Lockbox, Brochure Box,
//     Directional, Hardware) when they are missing; an old "Sign post" / "Hardware / Stakes" category is renamed.
import '../modules/tenant/script';
import mongoose from 'mongoose';
import { config } from '../config/env';
import { Inventory } from '../modules/inventory/inventory.model';
import { ServiceItem } from '../modules/catalog/service.model';
import { BUILT_IN_CATEGORIES, canonicalItemType } from '../modules/inventory/inventory.categories';

const exactCi = (name: string) => new RegExp(`^\s*${name.replace(/[.*+?^${}()|[\]\/]/g, '\$&')}\s*$`, 'i');

(async () => {
  await mongoose.connect(config.mongodbUri);

  for (const [from, to] of [['Sign post', 'Sign Post'], ['Hardware / Stakes', 'Hardware'], ['Hardware/Stakes', 'Hardware']]) {
    const r = await Inventory.updateMany({ itemType: exactCi(from), $expr: { $ne: ['$itemType', to] } }, { $set: { itemType: to } });
    console.log(`inventory "${from}" -> "${to}": ${r.modifiedCount} item(s)`);
  }

  const existing = await ServiceItem.find({ type: 'category' });
  for (const cat of existing) {
    const next = canonicalItemType(cat.name);
    if (next !== cat.name) {
      cat.name = next;
      await cat.save();
      console.log(`category renamed to "${next}"`);
    }
  }
  const have = new Set((await ServiceItem.find({ type: 'category' }).select('name').lean()).map((c) => c.name.trim().toLowerCase()));
  for (const name of BUILT_IN_CATEGORIES) {
    if (have.has(name.toLowerCase())) continue;
    await ServiceItem.create({ type: 'category', name, price: 0 });
    console.log(`category added: ${name}`);
  }
  console.log('done');
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
