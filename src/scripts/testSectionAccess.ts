// Run: npx ts-node src/scripts/testSectionAccess.ts
// "User Access" toggles (middlewares/sectionAccess.ts). Creates temporary Admin accounts ("sectiontest"), reads the real
// database in backend/.env, attempts only writes that MUST be refused, and removes everything it made.
import '../modules/tenant/script';
import http from 'http';
import { randomBytes } from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../app';
import { config } from '../config/env';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { ImpersonationLog } from '../modules/admin/impersonation.model';

const RUN = `sectiontest-${Date.now()}`;
const OFF_KEYS = [
  'users.agents', 'users.approvals', 'users.assistants', 'users.offices', 'users.subscribers', 'users.installers', 'users.warehouse-managers',
  'orders.all-orders', 'orders.create-order', 'dispatch-board', 'routing', 'inventory', 'media.task-manager', 'media.media-delivery', 'media.calendars', 'media.times',
  'printing.delivery-methods', 'printing.materials', 'printing.options', 'printing.sign-type', 'printing.size', 'invoice.client', 'invoice.technician', 'revenue', 'procurement',
  'items-pricing.add-on-services', 'items-pricing.categories', 'items-pricing.coupons', 'items-pricing.discounts', 'items-pricing.packages', 'items-pricing.service-areas',
  'items-pricing.service-categories', 'items-pricing.services', 'items-pricing.trip-charge', 'items-pricing.variants', 'clients', 'manage-warehouse',
  'settings.invoicing', 'settings.make-admin', 'settings.photographer', 'settings.reviews', 'settings.technician-charge',
];
const toggles = (...on: string[]) => Object.fromEntries(OFF_KEYS.map((k) => [k, on.includes(k)]));

let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${line}`);
};
const MONEY_KEY = /"(price|totalAmount|subtotal|unitPrice|rentalPrice|installPrice|removalPrice|swapPrice|unitCost|rushFee|taxAmount)":/;

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const made: string[] = [];

  const makeAdmin = async (name: string, permissions: Record<string, boolean>) => {
    const u: any = await User.create({ name: 'sectiontest', email: `${RUN}-${name}@example.invalid`, password: randomBytes(12).toString('base64url'), role: 'Admin', status: 'active', permissions });
    made.push(String(u._id));
    return { id: String(u._id), token: u.generateAccessToken() as string };
  };
  const call = async (token: string, method: string, path: string, body?: any) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const json: any = await res.json().catch(() => ({}));
    return { status: res.status, data: json.data };
  };
  const expect = async (who: { token: string }, label: string, method: string, path: string, status: number, body?: any) => {
    const r = await call(who.token, method, path, body);
    check(r.status === status, `${label}: ${method} ${path} -> ${r.status} (expected ${status})`);
    return r.data;
  };

  try {
    const noteTaker = await makeAdmin('none', toggles());
    const desk = await makeAdmin('desk', toggles('orders.all-orders', 'orders.create-order'));
    const dispatch = await makeAdmin('dispatch', toggles('dispatch-board'));
    const open = await makeAdmin('open', {});
    const allOn = await makeAdmin('allon', toggles(...OFF_KEYS));
    const nobody = '000000000000000000000000';

    for (const path of [
      '/orders', '/orders/revenue', '/invoices/client', '/api/v1/invoices/technicians', '/catalog/procurement/summary', '/catalog/items/installer_charge',
      '/CATALOG/Items/installer_charge/', '/catalog/items/service?type=installer_charge', '/catalog/items?type=service&type=installer_charge', '/catalog/items/subscriber',
      `/payments/accounts/${nobody}`, '/catalog/coupons', '/inventory/returns', '/admin/get-admins', '/admin/companies', '/ops/reviews', '/ops/media-tasks',
    ]) await expect(noteTaker, 'no toggles', 'GET', path, 403);

    for (const [method, path, body] of [
      ['POST', '/users', { name: 'sectiontest', email: `${RUN}-a@example.invalid`, role: 'Agent' }],
      ['POST', '/admin/users', { name: 'sectiontest', email: `${RUN}-b@example.invalid`, role: 'Admin' }],
      ['PATCH', `/users/${noteTaker.id}`, { role: 'Sign company' }],
      ['POST', `/users/${open.id}/reset-password`, {}],
      ['POST', '/admin/create-admin', { name: 'sectiontest', email: `${RUN}-c@example.invalid`, password: 'sectiontest-pass' }],
      ['POST', '/catalog/items', { type: 'service', name: 'sectiontest', price: 1 }],
      ['POST', '/orders', {}],
      ['PATCH', `/orders/${nobody}`, {}],
      ['PUT', '/ops/settings/invoicing_settings', { value: {} }],
    ] as Array<[string, string, any]>) await expect(noteTaker, 'no toggles', method, path, 403, body);
    await expect(desk, 'order desk', 'POST', '/users', 403, { name: 'sectiontest', email: `${RUN}-d@example.invalid`, role: 'Agent' });
    await expect(desk, 'order desk', 'POST', '/catalog/items', 403, { type: 'service', name: 'sectiontest', price: 1 });

    // Lookups: answered, but only what a picker reads.
    const people: any[] = (await expect(noteTaker, 'lookup', 'GET', '/users?limit=500&status=all', 200)) || [];
    check(people.length > 0 && people.every((u) => u.name && u.role && u.phone === undefined && u.address === undefined && u.crm === undefined && (u.email === undefined || ['Installer', 'Photographer'].includes(u.role))), `people trimmed to lookup fields (${people.length} rows)`);
    for (const path of ['/inventory', '/catalog/items/service', '/catalog/warehouses', '/catalog/materials', '/catalog/packages', '/catalog/add-ons?orderType=other_services']) {
      const data = await expect(noteTaker, 'lookup', 'GET', path, 200);
      check(!MONEY_KEY.test(JSON.stringify(data)), `no money in ${path} (${Array.isArray(data) ? data.length : 0} rows)`);
    }
    const dash: any = await expect(noteTaker, 'dashboard', 'GET', '/admin/dashboard-stats', 200);
    check(dash.monthlyRevenue === null && dash.metrics.monthlyNetIncome === null && dash.metrics.todaysDeposit === null && dash.metrics.unpaidInvoices === null && dash.metrics.trends.points.every((p: any) => p.revenue === null) && dash.activities.length === 0, 'dashboard money and activity removed');

    // A section that is on works in full.
    const deskServices: any = await expect(desk, 'order desk', 'GET', '/catalog/items/service', 200);
    check(!deskServices.length || deskServices.every((s: any) => s.price !== undefined), `order desk sees prices for the order form (${deskServices.length} services)`);
    await expect(desk, 'order desk', 'GET', '/orders', 200);
    await expect(desk, 'order desk', 'GET', '/orders/revenue', 403);
    await expect(desk, 'order desk', 'GET', '/invoices/client', 403);
    const dispatchOrders: any = await expect(dispatch, 'dispatch only', 'GET', '/orders?limit=50', 200);
    check(!MONEY_KEY.test(JSON.stringify(dispatchOrders)), `dispatch only: orders without money (${dispatchOrders?.length ?? 0} rows)`);

    // Nothing switched off = exactly as before.
    for (const path of ['/users?limit=100', '/admin/dashboard-stats', '/orders?limit=20', '/orders/revenue', '/invoices/client', '/catalog/items/service', '/catalog/items/installer_charge', '/inventory', '/catalog/procurement/summary']) {
      const [a, b] = [await call(open.token, 'GET', path), await call(allOn.token, 'GET', path)];
      check(a.status === 200 && b.status === 200 && JSON.stringify(a.data) === JSON.stringify(b.data), `unrestricted unchanged: ${path} -> ${a.status}/${b.status}`);
    }
    const full: any = await call(open.token, 'GET', '/users?limit=100');
    check((full.data || []).some((u: any) => u.email), 'unrestricted still sees emails');

    // An acting Admin keeps their own limits.
    const company: any = await User.findOne({ role: 'Sign company', status: 'active' });
    if (company) {
      const acting = (imp: string) => ({ token: jwt.sign({ id: String(company._id), role: company.role, imp }, config.jwt.secret, { expiresIn: '5m' }) });
      await expect(acting(noteTaker.id), 'acting, no toggles', 'GET', '/orders/revenue', 403);
      await expect(acting(noteTaker.id), 'acting, no toggles', 'GET', '/invoices/client', 403);
      await expect(acting(open.id), 'acting, unrestricted', 'GET', '/orders/revenue', 200);
      await expect({ token: company.generateAccessToken() }, 'sign company itself', 'GET', '/orders/revenue', 200);
    } else console.log('SKIP  no active Sign company account for the acting checks');
  } finally {
    await User.deleteMany({ $or: [{ _id: { $in: made } }, { email: new RegExp(`^${RUN}`) }] });
    await ImpersonationLog.deleteMany({ adminId: { $in: made } });
    server.close();
    await mongoose.disconnect();
  }
  console.log(failed ? `\n${failed} FAILED` : '\nAll section access checks passed.');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
