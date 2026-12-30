import http from 'http';
import assert from 'assert';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { runForCompany } from '../modules/tenant/context';
import { SignCompany } from '../modules/tenant/signCompany.model';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { Coupon } from '../modules/catalog/coupon.model';
import { AppSetting } from '../modules/ops/ops.model';
import { nextSequence } from '../modules/inventory/counter.model';
import { CloudinaryService, sanitizeFolder } from '../utils/cloudinary.service';

/**
 * One sign company can never see or change another's records. Needs a database already moved with
 * migrateSignCompanies.ts. Deliberately does not import tenant/script: a query without a company must fail.
 */
const GUARD = 'guardco';
const GLOBAL_MODELS = ['SignCompany', 'ImpersonationCode', 'ImpersonationLog', 'Counter'];
const inGuard = <T>(fn: () => PromiseLike<T> | T) => runForCompany(GUARD, fn);
const inFirst = <T>(fn: () => PromiseLike<T> | T) => runForCompany('instapost', fn);
const password = 'tenant-check-password';

async function cleanup() {
  const db = mongoose.connection.db!;
  for (const name of mongoose.modelNames()) {
    const model = mongoose.model(name);
    if (model.schema.path('signCompanyId')) await model.collection.deleteMany({ signCompanyId: GUARD });
  }
  await db.collection('signcompanies').deleteOne({ _id: GUARD as any });
  await db.collection('counters').deleteMany({ _id: { $regex: /^guardco:/ } as any });
  await db.collection('orders').deleteMany({ orderNumber: '#guard-1' });
  await db.collection('coupons').deleteMany({ code: 'GUARDCODE' });
  await db.collection('appsettings').deleteMany({ key: 'guard_setting' });
}

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (token: string, method: string, path: string, body?: unknown, company?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    if (company) headers['X-Sign-Company'] = company;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const ids = (r: { body: any }) => (r.body.data || []).map((u: any) => String(u.id || u._id));

  try {
    await cleanup();
    for (const name of mongoose.modelNames()) {
      assert.ok(mongoose.model(name).schema.path('signCompanyId') || GLOBAL_MODELS.includes(name), `${name} is neither per company nor listed as global`);
    }
    await assert.rejects(async () => await User.countDocuments(), /No sign company context/, 'a query with no company is refused');

    await SignCompany.create({ _id: GUARD, name: 'Guard Co' });
    const [guardStaff, guardAgent] = await inGuard(async () => [
      await User.create({ name: 'Guard Staff', email: `guard.staff.${Date.now()}@example.com`, password, role: 'Sign company' }),
      await User.create({ name: 'Guard Agent', email: `guard.agent.${Date.now()}@example.com`, password, role: 'Agent' }),
    ]);
    const [admin, staff, agent] = await inFirst(async () => [
      await User.findOne({ role: 'Admin', status: 'active' }),
      await User.findOne({ role: 'Sign company', status: 'active' }),
      await User.findOne({ role: 'Agent', status: 'active' }),
    ]);
    assert.ok(admin && staff && agent, 'the database needs an Admin, a Sign company and an Agent');
    const t = { guard: guardStaff.generateAccessToken(), staff: staff.generateAccessToken(), admin: admin.generateAccessToken() };
    const guardIds = [String(guardStaff._id), String(guardAgent._id)].sort();

    // ---- The same order number, coupon code and setting can exist in both ----
    const make = (who: string) => async () => {
      await Coupon.create({ code: 'GUARDCODE', title: who, discountType: 'fixed', discountValue: 1 });
      await AppSetting.findOneAndUpdate({ key: 'guard_setting' }, { $set: { value: who } }, { upsert: true });
      return Order.create({ orderNumber: '#guard-1', address: '1 Guard St', agent: who });
    };
    const firstOrder: any = await inFirst(make('first'));
    const guardOrder: any = await inGuard(make('guard'));
    assert.strictEqual((await inFirst(() => AppSetting.findOne({ key: 'guard_setting' })))?.value, 'first');
    assert.strictEqual((await inGuard(() => AppSetting.findOne({ key: 'guard_setting' })))?.value, 'guard');
    assert.strictEqual(await inGuard(() => nextSequence('technician-invoice')), 1, 'numbering starts afresh for a new company');

    // ---- Direct database calls ----
    await inGuard(async () => {
      assert.strictEqual(await Order.countDocuments(), 1);
      assert.strictEqual(await Order.findById(firstOrder._id), null);
      assert.strictEqual((await Order.updateOne({ _id: firstOrder._id }, { agent: 'taken' })).matchedCount, 0);
      assert.strictEqual((await Order.deleteMany({ _id: firstOrder._id })).deletedCount, 0);
      assert.strictEqual((await Order.aggregate([{ $count: 'n' }]))[0].n, 1);
      assert.deepStrictEqual(await User.distinct('signCompanyId'), [GUARD]);
      const moved: any = await Order.findOneAndUpdate({ _id: guardOrder._id }, { signCompanyId: 'instapost' }, { new: true });
      assert.strictEqual(moved.signCompanyId, GUARD, 'an update cannot move a record to another company');
      // No update operator, and no pipeline, moves a record either.
      await Order.updateOne({ _id: guardOrder._id }, { $max: { signCompanyId: 'zzz' } } as any);
      await Order.updateOne({ _id: guardOrder._id }, { $min: { signCompanyId: 'aaa' } } as any);
      await assert.rejects(async () => await Order.updateOne({ _id: guardOrder._id }, { $rename: { agent: 'signCompanyId' } } as any), /cannot be changed/);
      await assert.rejects(async () => await Order.updateOne({ _id: guardOrder._id }, [{ $set: { signCompanyId: 'instapost' } }]), /Unsupported update/);
      assert.strictEqual((await mongoose.connection.db!.collection('orders').findOne({ _id: guardOrder._id as any }))?.signCompanyId, GUARD);
      const write = await Order.bulkWrite([{ updateOne: { filter: { _id: firstOrder._id }, update: { $set: { agent: 'taken' } } } }]);
      assert.strictEqual(write.matchedCount, 0, 'bulk writes are limited too');
      const [inserted] = await Coupon.insertMany([{ code: 'GUARD-MANY', title: 'x', discountType: 'fixed', discountValue: 1, signCompanyId: 'instapost' }]);
      assert.strictEqual((inserted as any).signCompanyId, GUARD, 'the caller cannot choose the company');
      firstOrder.agent = 'taken';
      await assert.rejects(async () => await firstOrder.save(), /another sign company/);
    });
    assert.strictEqual(((await inFirst(() => Order.findById(firstOrder._id))) as any).agent, 'first');

    // ---- Over the API ----
    let r = await call(t.guard, 'GET', '/users?limit=100');
    assert.deepStrictEqual(ids(r).sort(), guardIds, 'a company lists only its own users');
    r = await call(t.staff, 'GET', '/users?limit=100');
    assert.ok(!ids(r).some((id: string) => guardIds.includes(id)), 'the first company does not see the new one');
    for (const path of ['/inventory', '/invoices/client', '/notifications', '/inventory/returns']) {
      r = await call(t.guard, 'GET', path);
      const rows = r.body.data?.records || r.body.data || [];
      assert.ok(r.status === 200 && rows.length === 0, `${path} is empty for a new company (${r.status}, ${rows.length})`);
    }
    // Signed out, only the FAQ is readable, whatever the address says.
    r = await call('', 'GET', '/catalog/items/faq?type=installer_charge');
    assert.strictEqual(r.status, 401, `catalog is not public (${r.status})`);

    // Files are per company: one company cannot delete another's.
    assert.strictEqual(await inGuard(() => sanitizeFolder('orders')), 'instapost/c/guardco/orders');
    assert.strictEqual(await inFirst(() => sanitizeFolder('orders')), 'instapost/orders');
    assert.strictEqual(await inGuard(() => CloudinaryService.deleteAsset('instapost/orders/guard-none')), false);
    assert.strictEqual(await inFirst(() => CloudinaryService.deleteAsset('instapost/c/guardco/orders/guard-none')), false);

    // Imported open work pays the platform fee like any other order; imported history does not.
    await SignCompany.updateOne({ _id: GUARD }, { fees: { Installation: { type: 'flat', value: 1 } } });
    r = await call(t.guard, 'POST', '/orders/import-csv', { rows: [{ address: '1 Guard Open St', status: 'Pending' }, { address: '2 Guard Done St', status: 'Installed' }] });
    assert.ok(r.status < 300, `import (${r.status} ${JSON.stringify(r.body)})`);
    const imported = await mongoose.connection.db!.collection('orders').find({ signCompanyId: GUARD, address: /Guard (Open|Done) St/ }).sort({ address: 1 }).toArray();
    assert.deepStrictEqual(imported.map((o: any) => o.platformFeeRule?.value), [1, undefined]);

    r = await call(t.guard, 'GET', `/orders/${firstOrder._id}`);
    assert.strictEqual(r.status, 404, 'another company\'s order is not found');
    r = await call(t.guard, 'PATCH', `/users/${agent._id}`, { phone: '000' });
    assert.strictEqual(r.status, 404, 'another company\'s user cannot be edited');
    r = await call(t.guard, 'DELETE', `/users/${agent._id}`);
    assert.strictEqual(r.status, 404);
    r = await call(t.guard, 'POST', `/users/${agent._id}/reset-password`, {});
    assert.strictEqual(r.status, 404);

    // ---- Only an Admin chooses the company ----
    r = await call(t.admin, 'GET', '/users?limit=100', undefined, GUARD);
    assert.deepStrictEqual(ids(r).sort(), guardIds, 'an Admin can open another company');
    r = await call(t.staff, 'GET', '/users?limit=100', undefined, GUARD);
    assert.ok(!ids(r).some((id: string) => guardIds.includes(id)), 'the header is ignored for everyone else');
    r = await call(t.guard, 'GET', '/users?limit=100', undefined, 'instapost');
    assert.deepStrictEqual(ids(r).sort(), guardIds);
    r = await call(t.admin, 'GET', '/users', undefined, 'no-such-company');
    assert.strictEqual(r.status, 404);

    // ---- A new company cannot reach Admin accounts ----
    r = await call(t.guard, 'POST', '/admin/create-admin', { name: 'x', email: `guard.admin.${Date.now()}@example.com`, password });
    assert.strictEqual(r.status, 403, 'another company cannot create a platform Admin');
    r = await call(t.guard, 'GET', '/admin/get-admins');
    assert.strictEqual(r.status, 403);

    // ---- A switched-off company cannot be used ----
    await SignCompany.updateOne({ _id: GUARD }, { status: 'disabled' });
    r = await call(t.guard, 'GET', '/users');
    assert.strictEqual(r.status, 403);

    console.log('company separation checks passed');
  } finally {
    await cleanup();
    server.close();
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
