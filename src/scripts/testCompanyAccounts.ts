import '../modules/tenant/script';
import http from 'http';
import assert from 'assert';
import { createHash } from 'crypto';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { runForCompany } from '../modules/tenant/context';
import { SignCompany } from '../modules/tenant/signCompany.model';
import { User } from '../modules/auth/user.model';

/**
 * One login, several sign companies: asking to join, approval, switching, and the rules that stop one company's
 * staff from reaching another company's account. Needs a database moved with migrateSignCompanies.ts.
 */
const GUARD = 'guardco';
const stamp = Date.now();
const email = `guardtest+multi${stamp}@example.com`;
const first = 'first-password-1';
const second = 'second-password-2';
const third = 'third-password-3';

async function cleanup() {
  const db = mongoose.connection.db!;
  for (const name of mongoose.modelNames()) {
    const model = mongoose.model(name);
    if (model.schema.path('signCompanyId')) await model.collection.deleteMany({ signCompanyId: GUARD });
  }
  await db.collection('signcompanies').deleteOne({ _id: GUARD as any });
  await db.collection('users').deleteMany({ email: /^guardtest\+/ });
  await db.collection('notifications').deleteMany({ message: /guardtest\+/ });
}

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (method: string, path: string, token = '', body?: unknown, extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extra };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const login = (password: string) => call('POST', '/auth/login', '', { email, password });
  const raw = () => mongoose.connection.db!.collection('users');

  try {
    await cleanup();
    await SignCompany.create({ _id: GUARD, name: 'Guard Co' });
    const guardStaff = await runForCompany(GUARD, () => User.create({ name: 'Guard Staff', email: `guardtest+staff${stamp}@example.com`, password: first, role: 'Sign company' }));
    const staff: any = await User.findOne({ role: 'Sign company', status: 'active' });
    const installer: any = await User.findOne({ role: 'Installer', status: 'active' });
    const agent = await User.create({ name: 'Guardtest Multi', email, password: first, role: 'Agent', status: 'active', prepaidBalanceCents: 500 });
    const t = { staff: staff.generateAccessToken(), guard: guardStaff.generateAccessToken(), installer: installer.generateAccessToken() };

    // ---- Join: a request the other company approves ----
    let r = await login(first);
    assert.strictEqual(r.status, 200);
    let token = r.body.data.accessToken as string;
    const oldRefresh = r.body.data.refreshToken as string;
    r = await call('POST', '/auth/reset-password', '', { newPassword: third }, { 'x-reset-token': token });
    assert.strictEqual(r.status, 401, 'a session token is not a password reset token');
    r = await call('GET', '/auth/companies', token);
    const list = r.body.data as any[];
    assert.strictEqual(list.find((c) => c.id === 'instapost').membership, 'active');
    assert.strictEqual(list.find((c) => c.id === GUARD).membership, 'none');
    assert.strictEqual((await call('POST', `/auth/companies/${GUARD}/join`, t.installer)).status, 403, 'field staff belong to one company');
    r = await call('POST', `/auth/companies/${GUARD}/join`, token);
    assert.strictEqual(r.status, 201, `join request (${JSON.stringify(r.body)})`);
    assert.strictEqual((await call('POST', `/auth/companies/${GUARD}/join`, token)).status, 409);
    assert.strictEqual((await call('POST', '/auth/switch-company', token, { companyId: GUARD })).status, 403, 'not before approval');

    const sibling: any = await raw().findOne({ email, signCompanyId: GUARD });
    assert.strictEqual(sibling.status, 'pending_approval');
    assert.ok(!sibling.prepaidBalanceCents, 'balances are not carried to the other company');
    assert.strictEqual((await call('PATCH', `/users/${sibling._id}/approve`, t.staff, { approved: true })).status, 404, 'only that company can approve');
    r = await call('PATCH', `/users/${sibling._id}/approve`, t.guard, { approved: true });
    assert.strictEqual(r.status, 200, `approval (${JSON.stringify(r.body)})`);

    r = await call('POST', '/auth/switch-company', token, { companyId: GUARD });
    assert.strictEqual(r.status, 200, `switch (${JSON.stringify(r.body)})`);
    const guardToken = r.body.data.accessToken as string;
    r = await call('GET', '/auth/me', guardToken);
    assert.strictEqual(String(r.body.data.user._id), String(sibling._id));
    assert.strictEqual(r.body.data.user.signCompanyId, GUARD);

    // ---- A company's staff cannot switch off a platform Admin ----
    const admin = await User.create({ name: 'Guard Admin', email: `guardtest+admin${stamp}@example.com`, password: first, role: 'Admin', status: 'active' });
    r = await call('PATCH', `/users/${admin._id}/approve`, t.staff, { approved: false });
    assert.strictEqual(r.status, 403, `staff must not reject an Admin (${r.status})`);

    // ---- Neither company's staff can take over the shared login ----
    for (const [who, id] of [[t.staff, agent._id], [t.guard, sibling._id]] as const) {
      assert.strictEqual((await call('POST', `/users/${id}/reset-password`, who, { password: third })).status, 409, 'staff cannot set the password');
      assert.strictEqual((await call('POST', `/users/${id}/send-reset`, who)).status, 409);
      assert.strictEqual((await call('PATCH', `/users/${id}`, who, { email: `guardtest+other${stamp}@example.com` })).status, 409, 'staff cannot change the email');
    }
    r = await call('POST', '/users', t.guard, { name: 'x', email, role: 'Agent', password: third });
    assert.strictEqual(r.status, 409);
    r = await call('POST', '/auth/sign-up', '', { name: 'x', email, password: third });
    assert.strictEqual(r.status, 409);

    // ---- The owner's own password change reaches both accounts ----
    await new Promise((done) => setTimeout(done, 1100)); // token times are whole seconds
    r = await call('POST', '/auth/change-password', token, { currentPassword: first, newPassword: second });
    assert.strictEqual(r.status, 200, `change password (${JSON.stringify(r.body)})`);
    assert.strictEqual((await login(first)).status, 401);
    const hashes = (await raw().find({ email }).toArray()).map((u: any) => u.password);
    assert.ok(hashes.length === 2 && hashes[0] === hashes[1], 'both accounts have the new password');
    // Sessions from before the change stop at their own company: no switching, no new tokens.
    assert.strictEqual((await call('POST', '/auth/switch-company', token, { companyId: GUARD })).status, 403, 'old session cannot switch');
    assert.strictEqual((await call('POST', '/auth/refresh-token', '', { refreshToken: oldRefresh })).status, 401, 'old refresh token is dead');

    // ---- Accounts that stop sharing a password cannot switch into each other ----
    const shared = hashes[0];
    await raw().updateOne({ _id: sibling._id }, { $set: { password: '$2a$12$abcdefghijklmnopqrstuuWmMX0zG0X8o0vX8S0h1a1Z7Qb1qQ1aG' } });
    r = await login(second);
    token = r.body.data.accessToken;
    assert.strictEqual(r.body.data.user._id, String(agent._id), 'the password picks the account that has it');
    assert.strictEqual((await call('POST', '/auth/switch-company', token, { companyId: GUARD })).status, 403);
    await raw().updateOne({ _id: sibling._id }, { $set: { password: shared } });

    // ---- Email reset goes to both ----
    const code = '123456';
    await raw().updateOne({ _id: agent._id }, { $set: { otp: createHash('sha256').update(code).digest('hex'), otpExpiry: new Date(Date.now() + 60_000), otpAttempts: 0 } });
    r = await call('POST', '/auth/verify-otp', '', { email, otp: code });
    assert.strictEqual(r.status, 200);
    r = await call('POST', '/auth/reset-password', '', { newPassword: third }, { 'x-reset-token': r.body.data.resetToken });
    assert.strictEqual(r.status, 200);
    const after = (await raw().find({ email }).toArray()).map((u: any) => u.password);
    assert.ok(after[0] === after[1] && after[0] !== shared);

    // ---- A company that is switched off, and a blocked account, are skipped at sign-in ----
    await raw().updateOne({ _id: agent._id }, { $set: { status: 'blocked' } });
    r = await login(third);
    assert.strictEqual(r.body.data?.user?._id, String(sibling._id), 'blocked at one company, still able to use the other');
    await SignCompany.updateOne({ _id: GUARD }, { status: 'disabled' });
    assert.strictEqual((await login(third)).status, 403);
    await raw().updateOne({ _id: agent._id }, { $set: { status: 'active' } });
    r = await login(third);
    assert.strictEqual(r.body.data?.user?._id, String(agent._id));
    assert.strictEqual((await call('POST', '/auth/switch-company', r.body.data.accessToken, { companyId: GUARD })).status, 404);

    // ---- Five wrong passwords lock the whole login ----
    for (let i = 0; i < 5; i++) assert.strictEqual((await login('wrong-password')).status, 401);
    assert.strictEqual((await login(third)).status, 429);
    const locks = await raw().find({ email }).toArray();
    assert.ok(locks.every((u: any) => u.lockUntil), 'every account is locked');

    console.log('cross-company sign-in checks passed');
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
