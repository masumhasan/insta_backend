import '../modules/tenant/script';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { AppSetting } from '../modules/ops/ops.model';
import { DEFAULT_PLY_RULES, PLY_RULES_KEY } from '../modules/inventory/inventory.plyRules';

/**
 * Seeds the `ply_rules` setting with the client's answer (Hanging Post: Top Rider 1 single or double, Top Rider 2 /
 * Bottom Rider 1 / Bottom Rider 2 double; Slider Post: Top Rider 1 double; Metal Frame: Bottom Rider 1 single).
 * Idempotent: does nothing when the setting already exists, so staff edits are never overwritten.
 * Run: npx ts-node src/scripts/seedPlyRules.ts
 */
async function seedPlyRules() {
  await connectDatabase();
  const res = await AppSetting.updateOne(
    { key: PLY_RULES_KEY },
    { $setOnInsert: { key: PLY_RULES_KEY, value: DEFAULT_PLY_RULES, updatedBy: 'seed' } },
    { upsert: true },
  );
  console.log(res.upsertedCount ? 'ply_rules created.' : 'ply_rules already exists, left as is.');
  await disconnectDatabase();
}

seedPlyRules().catch((e) => {
  console.error(e);
  process.exit(1);
});
