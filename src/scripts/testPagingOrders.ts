// Run: npx ts-node src/scripts/testPagingOrders.ts
// Starts the real app and checks the paged order lists (Dispatch Board, Pull List, Revenue, Technician Invoices) and the
// dashboard counts against the unpaged data. Real database from backend/.env: only GET requests, and the two writes a GET
// can trigger (map pins, installer payout refresh) are switched off below, so nothing is changed.
import '../modules/tenant/script';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { Warehouse } from '../modules/catalog/warehouse.model';
import { TechnicianInvoice } from '../modules/invoice/invoice.model';

(Order as any).updateOne = async () => ({});
(Warehouse as any).updateOne = async () => ({});
(TechnicianInvoice as any).prototype.save = async function save() { return this; };

let failed = 0;
const check = (label: string, ok: boolean, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
};
const same = (a: any[], b: any[]) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const [admin, installers]: any[] = await Promise.all([
    User.findOne({ role: 'Admin', status: 'active' }),
    User.find({ role: 'Installer', status: 'active' }),
  ]);
  if (!admin) throw new Error('Needs an active Admin user in the database.');

  const as = (user: any) => {
    const token = user.generateAccessToken() as string;
    return async (path: string) => {
      const res = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`GET ${path} -> ${res.status} ${await res.text()}`);
      return (await res.json()) as any;
    };
  };
  const get = as(admin);
  /** Every page of a paged list, checking no page is over 10. */
  const walk = async (first: any, page: (n: number) => Promise<any>, rows: (r: any) => any[], pages: number) => {
    const all: any[] = [...rows(first)];
    let fits = rows(first).length <= 10;
    for (let n = 2; n <= pages; n++) {
      const r = rows(await page(n));
      fits = fits && r.length <= 10;
      all.push(...r);
    }
    return { all, fits };
  };

  // --- dashboard counts
  const names = ['pending', 'scheduled', 'assigned', 'in progress'];
  const counted = await get(`/orders?statusIn=${encodeURIComponent(names.join(','))}&limit=1`);
  const inDb = await Order.countDocuments({ status: { $regex: `^(${names.join('|')})$`, $options: 'i' } });
  check('statusIn counts every order', counted.meta.total === inDb, `${counted.meta.total} of ${inDb}`);

  // --- Dispatch Board: pages in route-plan order
  const scheduled = await get('/orders?status=scheduled&limit=200');
  const busiest = scheduled.data.find((o: any) => o.installerName)?.installerName;
  for (const tech of ['', busiest].filter((t) => t !== undefined)) {
    const q = `status=scheduled${tech ? `&installerName=${encodeURIComponent(tech)}` : ''}`;
    const [whole, plan] = await Promise.all([get(`/orders?${q}&limit=200`), get(`/orders/route-plan?installer=${encodeURIComponent(tech || 'all')}&mode=saved`)]);
    const stop = new Map<string, number>();
    plan.data.waypoints.filter((w: any) => w.type === 'stop').forEach((w: any, i: number) => stop.set(String(w.orderNumber), i));
    const expected = [...whole.data].sort((a: any, b: any) => (stop.get(a.id) ?? 1e9) - (stop.get(b.id) ?? 1e9)).map((o: any) => o.id);
    const page = (n: number) => get(`/orders?${q}&sortBy=route&page=${n}&limit=10`);
    const first = await page(1);
    const { all, fits } = await walk(first, page, (r) => r.data, first.meta.totalPages);
    const label = `dispatch board ${tech ? 'technician tab' : 'All tab'}`;
    check(`${label}: 10 a page, total over every order`, fits && first.meta.total === whole.meta.total && all.length === whole.meta.total, `${first.meta.total} orders, ${first.meta.totalPages} pages`);
    if (whole.meta.total <= 200) check(`${label}: route-plan order`, same(all.map((o: any) => o.id), expected));
  }

  // --- Revenue
  const full = (await get('/orders/revenue')).data;
  const revPage = (n: number) => get(`/orders/revenue?page=${n}&limit=10`);
  const rev1 = await revPage(1);
  const rev = await walk(rev1, revPage, (r) => r.data.records, rev1.data.meta.totalPages);
  check('revenue: pages add up to the whole list', rev.fits && same(rev.all.map((r) => r.id), full.records.map((r: any) => r.id)), `${full.records.length} rows`);
  check('revenue: total covers every page', rev1.data.totalRevenue === full.totalRevenue && rev1.data.meta.total === full.records.length && rev1.data.totalNet <= full.totalRevenue);
  if (full.records.length) {
    const { agent, date } = full.records[0];
    const found = (await get(`/orders/revenue?page=1&search=${encodeURIComponent(agent)}&startDate=${date}&endDate=${date}`)).data;
    const want = full.records.filter((r: any) => r.date === date && [r.serviceName, r.agent, r.orderId].some((v) => v.toLowerCase().includes(agent.toLowerCase())));
    check('revenue: search and dates apply before paging', found.meta.total === want.length && want.length > 0);
  }

  // --- Technician invoices
  const techFull = (await get('/invoices/technicians')).data;
  for (const status of ['pending', 'paid']) {
    const want = techFull.invoices.filter((i: any) => i.status === status).map((i: any) => i.id);
    const page = (n: number) => get(`/invoices/technicians?status=${status}&page=${n}&limit=10`);
    const first = await page(1);
    const { all, fits } = await walk(first, page, (r) => r.data.invoices, first.data.meta.totalPages);
    check(`technician invoices ${status}: paged rows, whole-list summary`, fits && first.data.meta.total === want.length && same(all.map((i) => i.id), want) && same(first.data.summary, techFull.summary), `${want.length} rows`);
  }

  // --- Installer Pull List (the installer with the most to show)
  let best: { user: any; active: any[] } | null = null;
  for (const user of installers) {
    const rows = (await as(user)('/orders?limit=200')).data;
    const active = rows.filter((o: any) => o.type !== 'Removal' && o.pullList.length && !['Installed', 'Removed', 'Completed', 'Cancelled', 'Delayed by Weather'].includes(o.status));
    if (!best || active.length > best.active.length) best = { user, active };
  }
  if (best) {
    const call = as(best.user);
    for (const tab of ['to-pull', 'ready', 'all']) {
      const want = best.active.filter((o) => tab === 'all' || (tab === 'ready') === o.readyForInstall).map((o) => o.id);
      const page = (n: number) => call(`/orders/pulls?tab=${tab}&page=${n}&limit=10`);
      const first = await page(1);
      const { all, fits } = await walk(first, page, (r) => r.data.orders, first.meta.totalPages);
      check(`pull list ${tab}: paged, same orders`, fits && same(all.map((o) => o.id), want) && first.data.counts[tab] === want.length && first.data.scanOrders.length === want.length, `${want.length} orders`);
    }
    if (best.active.length) {
      const hit = await call(`/orders/pulls?tab=all&search=${encodeURIComponent(best.active[0].id)}`);
      check('pull list: search', hit.data.orders.some((o: any) => o.id === best!.active[0].id));
    }
  } else console.log('SKIP  pull list: no active installer user');

  // --- Staff watching one technician (sign company "Technician Pull Lists")
  if (best) {
    const mine = `installerEmail=${encodeURIComponent(best.user.email)}`;
    const want = (await get(`/orders?${mine}&status=open&limit=200`)).data.filter((o: any) => o.pullList.length).map((o: any) => o.id);
    const page = (n: number) => get(`/orders/pulls?${mine}&tab=all&page=${n}&limit=10`);
    const first = await page(1);
    const { all, fits } = await walk(first, page, (r) => r.data.orders, first.meta.totalPages);
    check('technician pull lists: paged, same orders', fits && same(all.map((o) => o.id), want), `${want.length} orders`);
    const other = installers.find((u: any) => String(u._id) !== String(best!.user._id));
    if (other) {
      const own = (await as(other)('/orders/pulls?tab=all')).meta.total;
      const tried = (await as(other)(`/orders/pulls?${mine}&tab=all`)).meta.total;
      check('technician pull lists: an installer cannot pick another technician', tried === own);
    }
  }

  server.close();
  await mongoose.disconnect();
  console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
