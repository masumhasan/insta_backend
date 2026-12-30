import '../modules/tenant/script';
import http from 'http';
import assert from 'assert';
import { createHash } from 'crypto';
import app from '../app';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';

/** A login token is not a reset token, only the FAQ is public, and only an Admin may reject an Admin. */
async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const stamp = Date.now();
  const password = 'secfix-check-password';
  const changed = 'secfix-changed-password';
  const make = (name: string, role: string) => User.create({ name, email: `secfix.check.${name}.${stamp}@example.com`, password, role, status: 'active' });

  try {
    const [agent, staff, admin] = [await make('agent', 'Agent'), await make('staff', 'Sign company'), await make('admin', 'Admin')];
    const { email } = agent;

    // ---- Password reset ----
    const session: any = (await call('POST', '/auth/login', { email, password })).body.data;
    let r = await call('POST', '/auth/reset-password', { newPassword: changed }, { 'x-reset-token': session.accessToken });
    assert.strictEqual(r.status, 401, 'a login token cannot reset the password');
    await User.updateOne({ _id: agent._id }, { otp: createHash('sha256').update('123456').digest('hex'), otpExpiry: new Date(Date.now() + 60_000), otpAttempts: 0 });
    const reset: string = (await call('POST', '/auth/verify-otp', { email, otp: '123456' })).body.data.resetToken;
    assert.strictEqual((await call('GET', '/auth/me', undefined, bearer(reset))).status, 401, 'a reset token is not a session');
    r = await call('POST', '/auth/reset-password', { newPassword: changed }, { 'x-reset-token': reset });
    assert.strictEqual(r.status, 200, 'the emailed code still resets the password');

    // ---- Public catalog ----
    assert.strictEqual((await call('GET', '/catalog/items/faq')).status, 200);
    assert.strictEqual((await call('GET', '/catalog/items/faq?type=installer_charge')).status, 401, 'only the FAQ is public');

    // ---- Admin accounts ----
    r = await call('PATCH', `/users/${admin._id}/approve`, { approved: false }, bearer(staff.generateAccessToken()));
    assert.strictEqual(r.status, 403, 'staff cannot reject an Admin');
    console.log('security fix checks passed');
  } finally {
    await User.deleteMany({ email: new RegExp(`^secfix\\.check\\..*\\.${stamp}@example\\.com$`) });
    server.close();
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
