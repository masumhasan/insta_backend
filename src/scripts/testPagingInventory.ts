// Run: npx ts-node src/scripts/testPagingInventory.ts
// Read-only (GET requests only, real database from backend/.env): the paged inventory, group, return, replacement-fee
// and BIN lists must add up to what the unpaged lists return, without showing anyone more than before.
import '../modules/tenant/script';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { Inventory } from '../modules/inventory/inventory.model';

let failed = 0;
const check = (label: string, ok: boolean, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? ` (${detail})` : ''}`);
};
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const idsOf = (list: any[]) => list.map((i) => String(i._id || i.id));

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const get = async (user: any, path: string) => {
    const res = await fetch(base + path, { headers: user ? { Authorization: `Bearer ${user.generateAccessToken()}` } : {} });
    return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
  };
  /** Every row of a paged list, following `totalPages`. */
  const walk = async (user: any, path: string, pick = (d: any) => d) => {
    const rows: any[] = [];
    let meta: any;
    let biggest = 0;
    for (let page = 1; page === 1 || page <= meta.totalPages; page++) {
      const res = await get(user, `${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=10`);
      if (res.status !== 200) throw new Error(`${path} -> ${res.status} ${res.message}`);
      meta = res.meta;
      biggest = Math.max(biggest, pick(res.data).length);
      rows.push(...pick(res.data));
    }
    return { rows, meta, biggest };
  };

  const find = (role: string) => User.findOne({ role, status: 'active' });
  // Prefer an agent who owns items, so the owner scope has something to hide and something to show.
  const ownerIds = (await Inventory.distinct('ownerId', { ownerType: 'Agent' })).filter(Boolean);
  const [admin, anyAgent, owningAgent, assistant, installer]: any[] = await Promise.all([
    find('Admin'),
    find('Agent'),
    User.findOne({ _id: { $in: ownerIds }, role: 'Agent', status: 'active' }),
    find('Assistant'),
    find('Installer'),
  ]);
  if (!admin) throw new Error('Needs an active Admin.');
  const agent = owningAgent || anyAgent;

  // --- item lists: same rows as the unpaged list, for staff and for owner-scoped roles
  const scopes: [string, any, string][] = [
    ['Admin', admin, ''],
    ['Agent', agent, '?ownedOnly=true'],
    ['Agent (order forms)', agent, ''],
    ['Assistant', assistant, '?ownedOnly=true'],
  ];
  for (const [who, user, qs] of scopes) {
    if (!user) continue;
    const all: any[] = (await get(user, `/inventory${qs}`)).data;
    const paged = await walk(user, `/inventory${qs}`);
    check(`${who}: pages add up to the ${all.length} items`, same(idsOf(paged.rows), idsOf(all)) && paged.meta.total === all.length, `${paged.rows.length}/${paged.meta.total}`);
    check(`${who}: at most 10 per page`, paged.biggest <= 10);
    check(`${who}: type list covers the set`, same(paged.meta.types, Array.from(new Set(all.map((i) => i.itemType)))));

    const sample = all[0];
    if (sample) {
      const amp = qs ? '&' : '?';
      for (const [name, param, expected] of [
        ['type filter', `type=${encodeURIComponent(sample.itemType)}`, all.filter((i) => i.itemType === sample.itemType)],
        ['status filter', `status=${encodeURIComponent(sample.displayStatus)}`, all.filter((i) => i.displayStatus === sample.displayStatus)],
        ['search by item id', `search=${encodeURIComponent(sample.itemId)}`, all.filter((i) => JSON.stringify([i.itemId, i.barcode, i.product, i.units.map((u: any) => u.barcode)]).toLowerCase().includes(sample.itemId.toLowerCase()))],
      ] as [string, string, any[]][]) {
        const got = await walk(user, `/inventory${qs}${amp}${param}`);
        check(`${who}: ${name}`, same(idsOf(got.rows), idsOf(expected)), `${got.rows.length} != ${expected.length}`);
      }
    }

    for (const by of ['agent', 'office', 'type', 'warehouse']) {
      const amp = qs ? '&' : '?';
      const groups = await walk(user, `/inventory/groups${qs}${amp}by=${by}`);
      const members = all.filter((i) => by !== 'office' || i.ownerType === 'Office' || i.office);
      const total = (f: (g: any) => number) => groups.rows.reduce((s, g) => s + f(g), 0);
      check(`${who}: ${by} cards count every item`, total((g) => g.count) === members.length, `${total((g) => g.count)} != ${members.length}`);
      check(`${who}: ${by} card totals`, total((g) => g.totalQty) === members.reduce((s, i) => s + i.total, 0) && total((g) => g.checkedOut) === members.reduce((s, i) => s + i.installed, 0));
      const first = groups.rows.find((g) => g.count > 0);
      if (first) {
        const inside = await walk(user, `/inventory${qs}${amp}by=${by}&group=${encodeURIComponent(first.id)}`);
        check(`${who}: ${by} card items match its count`, inside.rows.length === first.count, `${inside.rows.length} != ${first.count}`);
        check(`${who}: ${by} card items are visible ones`, idsOf(inside.rows).every((id) => idsOf(all).includes(id)));
      }
    }
  }

  // --- returns: whole-set totals, one page of records
  const open = (r: any) => !['Processed', 'Restored & Added to Inventory', 'Permanently Decommissioned'].includes(r.status);
  for (const [who, user] of [['Admin', admin], ['Installer', installer]] as [string, any][]) {
    if (!user) continue;
    const all = (await get(user, '/inventory/returns')).data;
    const paged = await walk(user, '/inventory/returns', (d) => d.records);
    check(`${who}: return pages add up to ${all.records.length}`, same(idsOf(paged.rows), idsOf(all.records)) && paged.meta.total === all.stats.total && paged.biggest <= 10);
    const filtered = (await get(user, '/inventory/returns?page=1&queue=processed&search=zzzz-no-match')).data;
    check(`${who}: return totals ignore the filters`, JSON.stringify(filtered.stats) === JSON.stringify(all.stats) && filtered.records.length === 0);
    const unresolved = await walk(user, '/inventory/returns?resolved=false', (d) => d.records);
    check(`${who}: unresolved queue`, unresolved.rows.length === all.records.filter(open).length && all.stats.unresolved === unresolved.rows.length);
    const done = await walk(user, '/inventory/returns?queue=processed', (d) => d.records);
    check(`${who}: resolved tab`, done.rows.length === all.stats.queue.processed);
    if (who === 'Installer') check('Installer: only their own returns', paged.rows.every((r) => r.recoveredBy === user.name));
  }

  // --- replacement fees and BINs
  const fees: any[] = (await get(admin, '/orders/replacement-fees')).data;
  const pending = await walk(admin, '/orders/replacement-fees?tab=pending');
  const decided = await walk(admin, '/orders/replacement-fees?tab=decided');
  if (fees.length < 300) check(`replacement fees: pending + decided = ${fees.length}`, pending.rows.length + decided.rows.length === fees.length && pending.meta.pending === pending.rows.length && pending.meta.decided === decided.rows.length);
  const bins: any[] = (await get(admin, '/inventory/bins')).data;
  const binPages = await walk(admin, '/inventory/bins');
  check(`BIN pages add up to ${bins.length}`, same(idsOf(binPages.rows), idsOf(bins)));

  // --- guards unchanged
  check('signed out: groups refused', (await get(null, '/inventory/groups?by=agent')).status === 401);
  if (agent) {
    check('Agent: returns still refused', (await get(agent, '/inventory/returns?page=1')).status === 403);
    check('Agent: replacement fees still refused', (await get(agent, '/orders/replacement-fees?page=1')).status === 403);
  }

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll paging checks passed');
  server.close();
  await mongoose.disconnect();
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect();
  process.exit(1);
});
