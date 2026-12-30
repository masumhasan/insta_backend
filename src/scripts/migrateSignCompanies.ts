/**
 * One-time move to several sign companies: every existing record goes to the first company (Instapost), and the
 * platform-wide unique rules (email, order number, ...) become per-company ones. Safe to run again.
 *
 *   npx ts-node -T src/scripts/migrateSignCompanies.ts                      # dry run: reports, changes nothing
 *   npx ts-node -T src/scripts/migrateSignCompanies.ts --apply --db=<name>  # changes the database named <name>
 *
 * Deploy the new backend first, then run this, then add sign companies.
 */
import mongoose from 'mongoose';
import { config } from '../config/env';
import { DEFAULT_COMPANY, setScriptCompany } from '../modules/tenant/context';

async function main() {
  const apply = process.argv.includes('--apply');
  const confirmed = process.argv.find((a) => a.startsWith('--db='))?.slice(5);
  // No automatic index or collection creation: a dry run must not write anything.
  await mongoose.connect(config.mongodbUri, { autoIndex: false, autoCreate: false });
  const dbName = mongoose.connection.db!.databaseName;
  if (apply && confirmed !== dbName) throw new Error(`Add --db=${dbName} to confirm which database is changed.`);
  console.log(`${apply ? 'Moving' : 'Dry run on'} database "${dbName}"`);

  setScriptCompany(DEFAULT_COMPANY);
  await import('../app'); // registers every model
  const { SignCompany } = await import('../modules/tenant/signCompany.model');

  for (const model of Object.values(mongoose.models).filter((m) => m.schema.path('signCompanyId'))) {
    const table = model.collection;
    const unmarked = await table.countDocuments({ signCompanyId: null });
    const indexes = await table.indexes().catch(() => []); // no collection yet
    const platformWide = indexes.filter((i) => i.unique && !('signCompanyId' in i.key)).map((i) => i.name as string);
    if (unmarked || platformWide.length) {
      console.log(`${table.collectionName}: ${unmarked} record(s) to mark${platformWide.length ? `, replace unique index ${platformWide.join(', ')}` : ''}`);
    }
    if (!apply) continue;
    if (unmarked) await table.updateMany({ signCompanyId: null }, { $set: { signCompanyId: DEFAULT_COMPANY } });
    await model.createIndexes(); // the per-company rule exists before the old one goes
    for (const name of platformWide) await table.dropIndex(name);
  }

  if (!(await SignCompany.exists({ _id: DEFAULT_COMPANY }))) {
    const profile: any = await mongoose.connection.db!.collection('appsettings').findOne({ key: 'company_info' });
    const name = String(profile?.value?.name || '').trim() || 'Instapost';
    console.log(`Add sign company "${name}" (${DEFAULT_COMPANY})`);
    if (apply) await SignCompany.create({ _id: DEFAULT_COMPANY, name });
  }
  console.log(apply ? 'Done.' : 'Nothing was changed.');
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message || error);
  await mongoose.disconnect();
  process.exit(1);
});
