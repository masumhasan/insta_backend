// Run: npx ts-node src/scripts/testPagingCatalog.ts
// Starts the real app and checks opt-in paging of coupons, discounts, media delivery and reviews.
// GET requests only, against the database in backend/.env: nothing is written.
import '../modules/tenant/script';
import http from 'http';
import assert from 'assert';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';

const LISTS: { path: string; textOf: (row: any) => string }[] = [
  { path: '/catalog/coupons', textOf: (r) => r.code },
  { path: '/catalog/discounts', textOf: (r) => r.serviceLabel },
  { path: '/ops/media-delivery', textOf: (r) => r.address },
  { path: '/ops/reviews', textOf: (r) => r.reviewerName },
];

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    // Sign company first: an Admin may lack the settings.reviews permission.
    const staff: any = (await User.findOne({ role: 'Sign company', status: 'active' })) || (await User.findOne({ role: 'Admin', status: 'active' }));
    assert(staff, 'Needs an active Sign company or Admin user.');
    const headers = { Authorization: `Bearer ${staff.generateAccessToken()}` };
    const get = async (path: string) => {
      const res = await fetch(base + path, { headers });
      assert.strictEqual(res.status, 200, `GET ${path} -> ${res.status}`);
      return (await res.json()) as any;
    };

    for (const { path, textOf } of LISTS) {
      assert.strictEqual((await fetch(base + path)).status, 401, `${path} signed out`);
      const all = await get(path);
      assert(Array.isArray(all.data) && !all.meta, `${path} without page returns the whole list`);
      const ids = all.data.map((r: any) => r.id);
      const limit = Math.max(1, Math.min(100, Math.ceil(ids.length / 3)));
      const pages = Math.ceil(ids.length / limit) || 1;
      const walked: string[] = [];
      for (let page = 1; page <= pages; page++) {
        const res = await get(`${path}?page=${page}&limit=${limit}`);
        assert(res.data.length <= limit, `${path} page ${page} is too long`);
        assert.deepStrictEqual(res.meta, { page, limit, total: ids.length, totalPages: pages }, `${path} meta`);
        walked.push(...res.data.map((r: any) => r.id));
      }
      assert.deepStrictEqual(walked, ids, `${path} pages add up to the whole list, in order`);
      assert.strictEqual((await get(`${path}?page=1`)).meta.limit, 10, `${path} default page size`);
      assert.strictEqual((await get(`${path}?page=${pages + 1}&limit=${limit}`)).data.length, 0, `${path} past the end`);

      // search runs on the server over the whole set; brackets must not break the pattern
      assert.strictEqual((await get(`${path}?page=1&search=${encodeURIComponent('no(such[row')}`)).meta.total, 0, `${path} no match`);
      const last = all.data[all.data.length - 1];
      if (last && textOf(last)) {
        const hit = await get(`${path}?page=1&limit=100&search=${encodeURIComponent(textOf(last))}`);
        assert(hit.data.some((r: any) => r.id === last.id) && hit.meta.total <= ids.length, `${path} search finds a row from the last page`);
      }
      console.log(`PASS  ${path}: ${ids.length} rows, ${pages} page(s) of ${limit}`);
    }
  } finally {
    server.close();
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
