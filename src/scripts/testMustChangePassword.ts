// Run: npx ts-node src/scripts/testMustChangePassword.ts
// Real database (backend/.env). Creates one "guardtest+pw" user, walks the forced password change, then deletes it.
import '../modules/tenant/script';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { resetUserPassword } from '../modules/user/user.password';

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const email = `guardtest+pw${Date.now()}@example.com`;
  let failed = 0;
  const check = (ok: boolean, name: string) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };
  const api = async (method: string, path: string, token?: string, body?: any) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  try {
    const admin = await User.findOne({ role: 'Admin' });
    if (!admin) throw new Error('needs an Admin user in the database');
    const user = await User.create({ name: 'guardtest', email, password: 'OldPass#1234', role: 'Agent' });
    check(!user.mustChangePassword, 'a normal user is not forced');
    await resetUserPassword(String(user._id), undefined, admin);
    check(!!(await User.findById(user._id))?.mustChangePassword, 'staff reset sets the flag');
    await resetUserPassword(String(user._id), 'TempPass#1234', admin);
    check(!!(await User.findById(user._id))?.mustChangePassword, 'staff-chosen password sets the flag');

    const login = await api('POST', '/auth/login', undefined, { email, password: 'TempPass#1234' });
    const token = login.json?.data?.accessToken;
    check(login.status === 200 && login.json?.data?.user?.mustChangePassword === true, 'login returns mustChangePassword: true');
    check((await api('GET', '/orders', token)).status === 403, 'other routes are refused (403)');
    const me = await api('GET', '/auth/me', token);
    check(me.status === 200 && me.json?.data?.user?.mustChangePassword === true, '/auth/me still works and shows the flag');
    check((await api('POST', '/auth/change-password', token, { currentPassword: 'TempPass#1234', newPassword: 'TempPass#1234' })).status === 400, 'same password is refused');
    check((await api('POST', '/auth/change-password', token, { currentPassword: 'TempPass#1234', newPassword: 'NewOwn#98765' })).status === 200, 'change-password works');
    check((await api('GET', '/orders', token)).status === 200, 'everything works after the change');
    check((await api('GET', '/auth/me', token)).json?.data?.user?.mustChangePassword === false, 'flag is cleared');
  } finally {
    await User.deleteMany({ email: /^guardtest\+pw/ });
    server.close();
    await mongoose.disconnect();
  }
  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
