import '../modules/tenant/script';
import http from 'http';
import assert from 'assert';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { runForCompany } from '../modules/tenant/context';
import { feeForCharge, feeForRenewal, orderFeeCents } from '../modules/tenant/platformFee';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { companyStripeAccount } from '../modules/payment/stripe.client';

/**
 * The Platform Admin's sign company screens: add, rename, fees, the monthly fee report, and turning an Admin lead
 * into a company. Needs a database moved with migrateSignCompanies.ts.
 */
const NAME = 'Guardtest Signs';
const stamp = Date.now();

async function cleanup() {
  const db = mongoose.connection.db!;
  const rows = await db.collection('signcompanies').find({ name: /^Guardtest/ }).toArray();
  for (const { _id } of rows) {
    for (const model of mongoose.modelNames().map((n) => mongoose.model(n)).filter((m) => m.schema.path('signCompanyId'))) {
      await model.collection.deleteMany({ signCompanyId: String(_id) });
    }
    await db.collection('counters').deleteMany({ _id: { $regex: `^${String(_id)}:` } as any });
    await db.collection('signcompanies').deleteOne({ _id });
  }
  await db.collection('leads').deleteMany({ email: /^guardtest\+/ });
}

function feeMaths() {
  const order = { subtotal: 100, rushFee: 25, travelFee: 0, discountAmount: 5, taxAmount: 9.9, totalAmount: 133.5 };
  assert.strictEqual(orderFeeCents(order), 0, 'no rule, no fee');
  assert.strictEqual(orderFeeCents({ ...order, platformFeeRule: { type: 'flat', value: 1 } }), 100);
  const percent = { ...order, platformFeeRule: { type: 'percent', value: 3 } };
  assert.strictEqual(orderFeeCents(percent), 360, '3% of the 120.00 before tax and card fee');
  assert.strictEqual(feeForCharge(percent, 13350), 360);
  assert.strictEqual(feeForCharge({ ...percent, platformFeeCents: 360 }, 1000), 0, 'never collected twice');
  assert.strictEqual(feeForCharge({ ...percent, platformFeeCents: 300 }, 40), 40, 'never more than the charge');
  assert.strictEqual(feeForRenewal(percent, 2000), 60);
  assert.strictEqual(feeForRenewal({ platformFeeRule: { type: 'flat', value: 1 } }, 2000), 0);
}

async function main() {
  feeMaths();
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };

  try {
    await cleanup();
    const admin: any = await User.findOne({ role: 'Admin', status: 'active' });
    const staff: any = await User.findOne({ role: 'Sign company', status: 'active' });
    const t = { admin: admin.generateAccessToken(), staff: staff.generateAccessToken() };

    assert.strictEqual((await call(t.staff, 'GET', '/admin/companies')).status, 403, 'only the Platform Admin manages companies');
    assert.strictEqual((await call(t.staff, 'POST', '/admin/companies', { name: NAME, email: `guardtest+a${stamp}@example.com` })).status, 403);

    let r = await call(t.admin, 'POST', '/admin/companies', { name: NAME, email: `guardtest+a${stamp}@example.com`, phone: '555-0100' });
    assert.strictEqual(r.status, 201, `add company (${JSON.stringify(r.body)})`);
    const { id, temporaryPassword, owner } = r.body.data;
    assert.strictEqual(id, 'guardtest-signs');
    r = await call('', 'POST', '/auth/login', { email: owner.email, password: temporaryPassword });
    assert.strictEqual(r.status, 200, 'the first login works');
    assert.strictEqual(r.body.data.user.signCompanyId, id);
    assert.strictEqual(r.body.data.user.mustChangePassword, true);
    assert.strictEqual((await call(t.admin, 'POST', '/admin/companies', { name: NAME.toUpperCase(), email: `guardtest+b${stamp}@example.com` })).status, 409);
    assert.strictEqual((await call(t.admin, 'POST', '/admin/companies', { name: 'Guardtest Two', email: owner.email })).status, 409);

    // ---- Fees are copied onto each order as it is placed ----
    assert.strictEqual((await call(t.admin, 'PATCH', `/admin/companies/${id}`, { fees: { Nonsense: { type: 'flat', value: 1 } } })).status, 400);
    assert.strictEqual((await call(t.admin, 'PATCH', `/admin/companies/${id}`, { fees: { Installation: { type: 'percent', value: 101 } } })).status, 400);
    r = await call(t.admin, 'PATCH', `/admin/companies/${id}`, { fees: { Installation: { type: 'flat', value: 1 } } });
    assert.strictEqual(r.status, 200, `fees (${JSON.stringify(r.body)})`);
    await runForCompany(id, () => Order.create({ orderNumber: '#g1', address: '1 Fee St', agent: 'x', platformFeeRule: { type: 'flat', value: 0 } }));
    await call(t.admin, 'PATCH', `/admin/companies/${id}`, { fees: { Installation: { type: 'flat', value: 2 } } });
    await runForCompany(id, () => Order.create({ orderNumber: '#g2', address: '2 Fee St', agent: 'x', platformFeeCents: 999 }));
    r = await call(t.admin, 'GET', `/admin/companies/${id}/fees?month=${new Date().toISOString().slice(0, 7)}`);
    assert.strictEqual(r.status, 200, `report (${JSON.stringify(r.body)})`);
    assert.deepStrictEqual(r.body.data.rows.map((row: any) => row.fee), [1, 2], 'an order keeps the fee it was placed with, whatever the request said');
    assert.deepStrictEqual(r.body.data.totals, { fee: 3, collected: 0, owed: 3 });
    assert.strictEqual((await call(t.admin, 'GET', `/admin/companies/${id}/fees?month=soon`)).status, 400);

    // ---- Card payments wait for the company's own Stripe account ----
    assert.strictEqual(await runForCompany(id, companyStripeAccount), null, 'never the platform account');
    assert.strictEqual(await runForCompany('instapost', companyStripeAccount), '');
    assert.strictEqual((await call(t.admin, 'PATCH', `/admin/companies/${id}`, { stripeAccountId: 'not-an-account' })).status, 400);

    // ---- Rename, switch off ----
    r = await call(t.admin, 'PATCH', `/admin/companies/${id}`, { name: 'Guardtest Signs Co', status: 'disabled' });
    assert.strictEqual(r.body.data?.name, 'Guardtest Signs Co');
    assert.strictEqual(r.body.data?.status, 'disabled');
    assert.strictEqual((await call(t.admin, 'PATCH', '/admin/companies/instapost', { status: 'disabled' })).status, 400);
    r = await call(t.admin, 'GET', '/admin/companies');
    const listed = r.body.data.companies;
    assert.strictEqual(listed[0].id, 'instapost');
    assert.strictEqual(listed.find((c: any) => c.id === id).orders, 2);

    // ---- An Admin lead becomes its own company, never a login inside an existing one ----
    r = await call(t.admin, 'POST', '/leads', { name: 'Guardtest Lead', company: 'Guardtest Lead Co', email: `guardtest+l${stamp}@example.com` });
    assert.strictEqual(r.status, 201, `lead (${JSON.stringify(r.body)})`);
    const leadId = r.body.data.id || r.body.data._id;
    r = await call(t.admin, 'POST', `/leads/${leadId}/convert`);
    assert.ok(r.status < 300, `convert (${JSON.stringify(r.body)})`);
    const made: any = await runForCompany('guardtest-lead-co', () => User.findOne({ email: `guardtest+l${stamp}@example.com` }));
    assert.strictEqual(made?.role, 'Sign company');
    assert.strictEqual(made?.crm?.contactType, 'Client');

    console.log('sign company admin checks passed');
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
