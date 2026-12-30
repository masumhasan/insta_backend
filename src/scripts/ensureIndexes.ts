import '../modules/tenant/script';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { Order } from '../modules/order/order.model';
import { User } from '../modules/auth/user.model';

/**
 * Production runs with autoIndex off, so indexes declared in a schema are never built there.
 * This builds the ones the schemas declare (additive only: it never drops an index). Safe to re-run.
 * Usage: npx ts-node src/scripts/ensureIndexes.ts
 */
async function main() {
  await connectDatabase();
  for (const model of [Order, User]) {
    await model.createIndexes();
    const names = (await model.collection.indexes()).map((i) => i.name);
    console.log(`[Indexes] ${model.collection.name}: ${names.join(', ')}`);
  }
  await disconnectDatabase();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
