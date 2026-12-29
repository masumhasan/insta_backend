/** Read-only check of `groupRemovals=1` against the database in .env: no order is listed twice or lost. */
import assert from 'assert';
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { OrderService } from '../modules/order/order.service';

const all = async (extra: object) => {
  const out: any[] = [];
  for (let page = 1; ; page++) {
    const r = await OrderService.getOrders({ ...extra, page: String(page), limit: '200' } as any, { role: 'Admin' });
    out.push(...r.orders);
    if (page >= r.meta.totalPages) return out;
  }
};
const idOf = (o: any) => String(o._id || o.id);

(async () => {
  await connectDatabase();
  for (const status of ['open', 'completed', 'all']) {
    const flat = await all({ status });
    const rows = await all({ status, groupRemovals: '1' });
    const nested = rows.flatMap((r) => r.removals || []);
    const shown = [...rows, ...nested].map(idOf);
    assert.strictEqual(new Set(shown).size, shown.length, `${status}: an order is listed twice`);
    assert.ok(flat.every((o) => shown.includes(idOf(o))), `${status}: an order disappeared`);
    console.log(`${status}: ${flat.length} rows -> ${rows.length} entries, ${nested.length} removals nested`);
  }
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
